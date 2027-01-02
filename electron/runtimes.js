'use strict';
/**
 * Bundled agent runtimes + self-update.
 *
 * Akron Code ships the six CLI agents it can drive (Claude Code, Codex, Grok,
 * Gemini CLI, Antigravity CLI, Kimi Code CLI) inside the app bundle so a fresh
 * install works with no manual `npm i -g` step, hydrates them to
 * `userData/runtimes/<id>/current`, and keeps them current from upstream:
 *
 *   Claude Code      npm   @anthropic-ai/claude-code(-<platform>)  dist.integrity (sha512)
 *   Codex            npm   @openai/codex(-<platform>)              dist.integrity (sha512)
 *   Grok             x.ai  https://x.ai/cli/<channel> -> binary    sha256 sidecar / OS signature
 *   Gemini CLI       npm   @google/gemini-cli                      dist.integrity (sha512)
 *   Antigravity CLI  goog  antigravity-cli-auto-updater.../manifests sha512
 *   Kimi Code CLI    npm   @moonshot-ai/kimi-code                  dist.integrity (sha512)
 *   Cursor Agent     curs  cursor.com/install -> downloads.cursor.com  sha256 sidecar
 *
 * Cursor Agent (`cursor-agent`) is the exception to "shipped in the bundle": its
 * package is ~175 MB compressed / ~624 MB unpacked (its own Node + native
 * modules), so it is never vendored (`onDemand`). It is installed into the same
 * `<userData>/runtimes/` the first time the user signs in to Cursor or picks a
 * Cursor model, and from then on it is updated like every other runtime.
 *
 * Every package is built light (item 70 on Windows, item 80 on the Mac and
 * Linux): it ships Node, Git and Python but none of the agent CLIs, and lists
 * them in `runtimes/ON_DEMAND.json`; each is installed like Cursor Agent, the
 * first time it is used or from Settings, straight from its vendor
 * (`INSTALL_SOURCE`), never from Akron's own server.
 *
 * Resolution order, per runtime:
 *   1. `<userData>/runtimes/<id>/current`  (hydrated & self-updated)
 *   2. `<resources>/runtimes/<id>`         (shipped in the app bundle)
 *   3. `PATH`                              (system install)
 *
 * Downloads are HTTPS-only, host-allowlisted, size-capped, integrity-checked
 * where upstream publishes a hash, then the extracted binary is executed once
 * (`--version`) before it is promoted — a broken download can never displace a
 * working runtime.
 *
 * Pure Node (no electron import) so the whole thing is unit-testable.
 */

const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { Readable } = require('stream');
const cursorCli = require('./cursor-cli');

const NPM = 'https://registry.npmjs.org';
const GROK_POINTERS = [
  'https://x.ai/cli/stable',
  'https://storage.googleapis.com/grok-build-public-artifacts/cli/stable',
];
const AGY_MANIFEST_BASE = 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app';
const GITHUB_API = 'https://api.github.com';
const ALLOWED_HOSTS = new Set([
  'registry.npmjs.org',
  'x.ai',
  'storage.googleapis.com',
  'antigravity-cli-auto-updater-974169037036.us-central1.run.app',
  'api.github.com',
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
  'cursor.com',
  'downloads.cursor.com',
]);
const MAX_ARTIFACT_DEFAULT = 900 * 1024 * 1024;   // hard cap: a runtime tarball is ~100–400 MB
const MIN_ARTIFACT = 1024 * 1024;         // anything small is a redirect page / HTML error
const CHECK_TTL = 10 * 60 * 1000;         // in-memory metadata cache
const isVersionDir = (name) => /^\d+\.\d+\.\d+/.test(name) && !isOldDir(name);
const isOldDir = (name) => /\.old-[0-9a-f]{8}$/.test(name); // swapInVersion() put it aside; Windows may still hold it
const KEEP_VERSIONS = 2;                  // rollback depth on disk
const ROLLBACK_DAYS = 7;                  // the previous version is kept this long after an update

// ---------------------------------------------------------------- platform

function platformSuffix(platform, arch) {
  const map = {
    'darwin-arm64': 'darwin-arm64',
    'darwin-x64': 'darwin-x64',
    'linux-x64': 'linux-x64',
    'linux-arm64': 'linux-arm64',
    'win32-x64': 'win32-x64',
    'win32-arm64': 'win32-arm64',
  };
  const key = platform + '-' + arch;
  const suffix = map[key];
  if (!suffix) {
    const e = new Error('unsupported platform: ' + key);
    e.code = 'runtime_platform';
    throw e;
  }
  return suffix;
}

function vendorTriple(platform, arch) {
  // Codex unpacks its payload under a Rust target triple.
  if (platform === 'darwin') return arch === 'arm64' ? 'aarch64-apple-darwin' : 'x86_64-apple-darwin';
  if (platform === 'linux') return arch === 'arm64' ? 'aarch64-unknown-linux-gnu' : 'x86_64-unknown-linux-gnu';
  return arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
}

function agyPlatformKey(platform, arch) {
  const osKey = platform === 'darwin' ? 'darwin' : (platform === 'win32' ? 'windows' : (platform === 'linux' ? 'linux' : ''));
  const archKey = arch === 'arm64' ? 'arm64' : (arch === 'x64' ? 'amd64' : '');
  if (!osKey || !archKey) {
    const e = new Error('unsupported platform for agy: ' + platform + '-' + arch);
    e.code = 'runtime_platform';
    throw e;
  }
  return osKey + '_' + archKey;
}

// ---------------------------------------------------------------- descriptors

/**
 * `meta` returns { version, artifactVersion?, url, integrity?, kind }.
 * `stage` turns an extracted package root into `<dir>/bin/<bin>`.
 */
const DESCRIPTORS = [
  {
    id: 'claude-code',
    label: 'Claude Code',
    vendor: 'Anthropic',
    bin: 'claude',
    versionArgs: ['--version'],
    async meta(ctx) {
      const suffix = platformSuffix(ctx.platform, ctx.arch);
      const pkg = '@anthropic-ai/claude-code-' + suffix;
      const j = await ctx.json(ctx.npm + '/' + pkg + '/latest');
      const version = String(j.version || '');
      if (!version) throw new Error('claude-code: registry returned no version');
      return { version, url: j.dist && j.dist.tarball, integrity: j.dist && j.dist.integrity, kind: 'tgz' };
    },
    async stage(pkgRoot, dest, ctx) {
      // Layout moved between releases: older platform packages put the native
      // binary at `bin/claude` (package.json maps `bin.claude → bin/claude.exe`
      // even on macOS, and the postinstall overwrote that placeholder), while
      // 2.1.33x ships it at the package root as `claude`. Accept both.
      const names = ctx.platform === 'win32' ? ['claude.exe', 'claude'] : ['claude', 'claude.exe'];
      let src = '';
      for (const dir of ['bin', '.']) {
        for (const n of names) {
          const p = path.join(pkgRoot, dir, n);
          if (fs.existsSync(p) && fs.statSync(p).isFile()) { src = p; break; }
        }
        if (src) break;
      }
      if (!src) throw new Error('claude-code: the package does not contain a claude binary');
      await fsp.mkdir(path.join(dest, 'bin'), { recursive: true });
      await copyExecutable(src, path.join(dest, 'bin', ctx.platform === 'win32' ? 'claude.exe' : 'claude'));
      // The SDK type surface is useful for editor integrations; keep it when shipped.
      for (const extra of ['sdk-tools.d.ts']) {
        const p = path.join(pkgRoot, extra);
        if (fs.existsSync(p)) await fsp.copyFile(p, path.join(dest, extra));
      }
    },
    binPath: (dir, platform) => path.join(dir, 'bin', platform === 'win32' ? 'claude.exe' : 'claude'),
  },
  {
    id: 'codex',
    label: 'Codex',
    vendor: 'OpenAI',
    bin: 'codex',
    versionArgs: ['--version'],
    async meta(ctx) {
      const suffix = platformSuffix(ctx.platform, ctx.arch);
      const base = await ctx.json(ctx.npm + '/@openai/codex/latest');
      const version = String(base.version || '');
      const alias = String((base.optionalDependencies || {})['@openai/codex-' + suffix] || '');
      // `npm:@openai/codex@0.172.0-darwin-arm64` — the artifact version carries the suffix.
      const artifactVersion = alias.slice(alias.lastIndexOf('@') + 1) || version;
      const j = await ctx.json(ctx.npm + '/@openai/codex/' + artifactVersion);
      return { version, artifactVersion, url: j.dist && j.dist.tarball, integrity: j.dist && j.dist.integrity, kind: 'tgz' };
    },
    async stage(pkgRoot, dest, ctx) {
      let triple = vendorTriple(ctx.platform, ctx.arch);
      if (!fs.existsSync(path.join(pkgRoot, 'vendor', triple)) && ctx.platform === 'linux') {
        // Codex 0.172+ ships Linux as a static musl build.
        const musl = triple.replace(/-gnu$/, '-musl');
        if (fs.existsSync(path.join(pkgRoot, 'vendor', musl))) triple = musl;
      }
      const from = path.join(pkgRoot, 'vendor', triple);
      if (!fs.existsSync(from)) throw new Error('codex: this package does not contain vendor/' + triple);
      await fsp.mkdir(dest, { recursive: true });
      await copyTree(from, path.join(dest, 'vendor', triple));
      const exe = ctx.platform === 'win32' ? 'codex.exe' : 'codex';
      const bin = path.join(dest, 'bin', exe);
      await fsp.mkdir(path.dirname(bin), { recursive: true });
      await removeIfExists(bin);
      if (ctx.platform === 'win32') {
        const srcBin = fs.existsSync(path.join(dest, 'vendor', triple, 'bin', exe))
          ? path.join(dest, 'vendor', triple, 'bin', exe)
          : path.join(dest, 'vendor', triple, 'bin', 'codex');
        await fsp.copyFile(srcBin, bin);
        await fsp.writeFile(path.join(dest, 'bin', 'codex.cmd'), `@echo off\r\n"${bin}" %*\r\n`, 'utf8');
      } else {
        // Relative symlink so the tree stays valid wherever it is installed.
        await fsp.symlink(path.join('..', 'vendor', triple, 'bin', 'codex'), bin);
      }
      await linkCodexCompanions(dest, ctx.platform);
    },
    // A runtime staged before item 92 F12 lacks the companions in bin/: put them there in place.
    repair: (dir, platform) => linkCodexCompanions(dir, platform),
    binPath: (dir, platform) => path.join(dir, 'bin', platform === 'win32' ? 'codex.exe' : 'codex'),
  },
  {
    id: 'grok',
    label: 'Grok CLI',
    vendor: 'xAI',
    // xAI publishes no sha256 files (checked 12 Dec 2026: every .sha256 is 404). macOS builds are signed by
    // "Developer ID Application: X.AI Corporation (5Y6N3AJ54S)", so that team is required there. Linux builds
    // carry no OS signature: there, a download served over HTTPS from xAI's own bucket with a matching MD5 counts.
    expectedTeamId: '5Y6N3AJ54S',
    vendorOrigins: ['https://storage.googleapis.com/grok-build-public-artifacts/', 'https://x.ai/cli/'],
    bin: 'grok',
    versionArgs: ['--version'],
    async meta(ctx) {
      let pointer = '';
      let base = '';
      let lastErr = null;
      for (const url of (ctx.grokPointers || GROK_POINTERS)) {
        try {
          pointer = (await ctx.text(url)).trim().split(/\r?\n/)[0].trim();
          if (/^\d+\.\d+\.\d+(-[A-Za-z0-9._]+)?$/.test(pointer)) {
            const u = new URL(url);
            base = u.origin + u.pathname.replace(/[^/]*$/, '');
            break;
          }
          pointer = '';
        } catch (e) { lastErr = e; }
      }
      if (!pointer) throw lastErr || new Error('grok: could not read the release pointer');
      const suffix = ctx.platform === 'darwin'
        ? (ctx.arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64')
        : (ctx.platform === 'linux'
          ? (ctx.arch === 'arm64' ? 'linux-aarch64' : 'linux-x86_64')
          : 'windows-x86_64');
      const name = 'grok-' + pointer + '-' + suffix + (ctx.platform === 'win32' ? '.exe' : '');
      // Artifacts sit beside the pointer: …/cli/stable → …/cli/grok-<ver>-<platform>.
      // Deriving the base keeps the GCS mirror (and the test registry) working.
      const baseClean = String(base || 'https://x.ai/cli/').replace(/\/+$/, '');
      return {
        version: pointer,
        url: baseClean + '/' + name,
        sha256Url: baseClean + '/' + name + '.sha256',
        integrity: '',
        kind: 'bin',
      };
    },
    async stage(pkgRoot, dest, ctx) {
      await fsp.mkdir(path.join(dest, 'bin'), { recursive: true });
      const name = ctx.platform === 'win32' ? 'grok.exe' : 'grok';
      await copyExecutable(pkgRoot, path.join(dest, 'bin', name));
    },
    binPath: (dir, platform) => path.join(dir, 'bin', platform === 'win32' ? 'grok.exe' : 'grok'),
  },
  {
    id: 'gemini-cli',
    label: 'Gemini CLI',
    vendor: 'Google',
    bin: 'gemini',
    versionArgs: ['--version'],
    async meta(ctx) {
      const j = await ctx.json(ctx.npm + '/@google/gemini-cli/latest');
      const version = String(j.version || '');
      if (!version) throw new Error('gemini-cli: registry returned no version');
      return { version, url: j.dist && j.dist.tarball, integrity: j.dist && j.dist.integrity, kind: 'tgz' };
    },
    async stage(pkgRoot, dest, ctx) {
      const bundleSrc = path.join(pkgRoot, 'bundle');
      const entrySrc = path.join(bundleSrc, 'gemini.js');
      if (!fs.existsSync(entrySrc)) {
        throw new Error('gemini-cli: package does not contain bundle/gemini.js');
      }
      await fsp.mkdir(dest, { recursive: true });
      await copyTree(bundleSrc, path.join(dest, 'bundle'));
      const pkgJson = path.join(pkgRoot, 'package.json');
      if (fs.existsSync(pkgJson)) await fsp.copyFile(pkgJson, path.join(dest, 'package.json'));
      await fsp.mkdir(path.join(dest, 'bin'), { recursive: true });
      const entryDest = path.join(dest, 'bundle', 'gemini.js');
      if (ctx.platform === 'win32') {
        await fsp.writeFile(
          path.join(dest, 'bin', 'gemini.cmd'),
          '@echo off\r\nnode "%~dp0..\\bundle\\gemini.js" %*\r\n',
          'utf8',
        );
      } else {
        try { await fsp.chmod(entryDest, 0o755); } catch (_) {}
        const bin = path.join(dest, 'bin', 'gemini');
        await removeIfExists(bin);
        // Not a symlink: Node resolves the bundle's `./chunk-*.js` imports
        // from the symlink's own folder (bin/), so a symlinked launcher fails
        // with ERR_MODULE_NOT_FOUND. A wrapper runs the real file in place.
        await fsp.writeFile(bin, '#!/bin/sh\nd=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)\nexec "$d/bundle/gemini.js" "$@"\n', { mode: 0o755 });
      }
    },
    binPath: (dir, platform) => path.join(dir, 'bin', platform === 'win32' ? 'gemini.cmd' : 'gemini'),
  },
  {
    id: 'antigravity-cli',
    label: 'Antigravity CLI',
    vendor: 'Google',
    bin: 'agy',
    versionArgs: ['--version'],
    async meta(ctx) {
      const pKey = agyPlatformKey(ctx.platform, ctx.arch);
      const base = String(ctx.agyBase || AGY_MANIFEST_BASE).replace(/\/+$/, '');
      const j = await ctx.json(base + '/manifests/' + pKey + '.json');
      const version = String(j.version || '').trim();
      const url = String(j.url || '').trim();
      if (!version || !url) throw new Error('antigravity-cli: manifest missing version or url');
      let integrity = '';
      if (j.integrity && String(j.integrity).startsWith('sha512-')) {
        integrity = String(j.integrity);
      } else if (/^[0-9a-f]{128}$/i.test(String(j.sha512 || ''))) {
        integrity = 'sha512-' + Buffer.from(String(j.sha512), 'hex').toString('base64');
      }
      const kind = /\.tar\.gz(\?|$)|\.tgz(\?|$)/i.test(url) ? 'tgz' : 'bin';
      return { version, url, integrity, kind };
    },
    async stage(pkgRoot, dest, ctx) {
      await fsp.mkdir(path.join(dest, 'bin'), { recursive: true });
      const destBin = path.join(dest, 'bin', ctx.platform === 'win32' ? 'agy.exe' : 'agy');
      let src = '';
      try {
        if (fs.existsSync(pkgRoot) && fs.statSync(pkgRoot).isFile()) src = pkgRoot;
      } catch (_) {}
      if (!src) {
        const names = ctx.platform === 'win32'
          ? ['antigravity.exe', 'agy.exe', 'bin/agy.exe', 'bin/antigravity.exe']
          : ['antigravity', 'agy', 'bin/agy', 'bin/antigravity', 'agy.exe'];
        for (const rel of names) {
          const cand = path.join(pkgRoot, rel);
          try {
            if (fs.existsSync(cand) && fs.statSync(cand).isFile()) { src = cand; break; }
          } catch (_) {}
        }
      }
      if (!src) throw new Error('antigravity-cli: extracted package does not contain agy/antigravity binary');
      await copyExecutable(src, destBin);
      if (ctx.platform === 'darwin') {
        await run('xattr', ['-d', 'com.apple.quarantine', destBin], { timeout: 5000 }).catch(() => {});
      }
    },
    binPath: (dir, platform) => path.join(dir, 'bin', platform === 'win32' ? 'agy.exe' : 'agy'),
  },
  {
    id: 'kimi-code',
    label: 'Kimi Code CLI',
    vendor: 'Moonshot AI',
    bin: 'kimi',
    versionArgs: ['--version'],
    async meta(ctx) {
      const j = await ctx.json(ctx.npm + '/@moonshot-ai/kimi-code/latest');
      const version = String(j.version || '');
      if (!version) throw new Error('kimi-code: registry returned no version');
      return { version, url: j.dist && j.dist.tarball, integrity: j.dist && j.dist.integrity, kind: 'tgz' };
    },
    async stage(pkgRoot, dest, ctx) {
      const distSrc = path.join(pkgRoot, 'dist');
      const entrySrc = path.join(distSrc, 'main.mjs');
      if (!fs.existsSync(entrySrc)) {
        throw new Error('kimi-code: package does not contain dist/main.mjs');
      }
      await fsp.mkdir(dest, { recursive: true });
      await copyTree(distSrc, path.join(dest, 'dist'));
      for (const optDir of ['dist-web', 'native']) {
        const srcSub = path.join(pkgRoot, optDir);
        if (fs.existsSync(srcSub)) await copyTree(srcSub, path.join(dest, optDir));
      }
      const pkgJson = path.join(pkgRoot, 'package.json');
      if (fs.existsSync(pkgJson)) await fsp.copyFile(pkgJson, path.join(dest, 'package.json'));
      await fsp.mkdir(path.join(dest, 'bin'), { recursive: true });
      const entryDest = path.join(dest, 'dist', 'main.mjs');
      if (ctx.platform === 'win32') {
        await fsp.writeFile(
          path.join(dest, 'bin', 'kimi.cmd'),
          '@echo off\r\nnode "%~dp0..\\dist\\main.mjs" %*\r\n',
          'utf8',
        );
      } else {
        try { await fsp.chmod(entryDest, 0o755); } catch (_) {}
        const bin = path.join(dest, 'bin', 'kimi');
        await removeIfExists(bin);
        await fsp.symlink(path.join('..', 'dist', 'main.mjs'), bin);
      }
    },
    binPath: (dir, platform) => path.join(dir, 'bin', platform === 'win32' ? 'kimi.cmd' : 'kimi'),
  },
  {
    id: 'github-copilot',
    label: 'GitHub Copilot CLI',
    vendor: 'GitHub',
    bin: 'copilot',
    versionArgs: ['--version'],
    async meta(ctx) {
      const assets = {
        'darwin-arm64': { asset: 'copilot-darwin-arm64.tar.gz', kind: 'tgz' },
        'darwin-x64': { asset: 'copilot-darwin-x64.tar.gz', kind: 'tgz' },
        'linux-arm64': { asset: 'copilot-linux-arm64.tar.gz', kind: 'tgz' },
        'linux-x64': { asset: 'copilot-linux-x64.tar.gz', kind: 'tgz' },
        'win32-arm64': { asset: 'copilot-win32-arm64.zip', kind: 'zip' },
        'win32-x64': { asset: 'copilot-win32-x64.zip', kind: 'zip' },
      };
      const key = `${ctx.platform}-${ctx.arch}`;
      const spec = assets[key];
      if (!spec) {
        const e = new Error('unsupported platform for github-copilot: ' + key);
        e.code = 'runtime_platform';
        throw e;
      }
      const apiBase = String(ctx.githubApi || GITHUB_API).replace(/\/+$/, '');
      const j = await ctx.json(apiBase + '/repos/github/copilot-cli/releases/latest');
      const tag = String(j.tag_name || '').trim();
      const version = tag.replace(/^v/i, '') || String(j.name || '').trim();
      if (!version) throw new Error('github-copilot: release API returned no version');
      const relAssets = Array.isArray(j.assets) ? j.assets : [];
      const assetObj = relAssets.find((a) => a && a.name === spec.asset);
      const sumsObj = relAssets.find((a) => a && /^SHA256SUMS(?:\.txt)?$/i.test(String(a.name || '')));
      const dlBase = tag ? `https://github.com/github/copilot-cli/releases/download/${tag}` : '';
      const url = (assetObj && assetObj.browser_download_url) || (dlBase ? `${dlBase}/${spec.asset}` : '');
      const sha256Url = (sumsObj && sumsObj.browser_download_url) || (dlBase ? `${dlBase}/SHA256SUMS.txt` : '');
      if (!url) throw new Error('github-copilot: release missing asset ' + spec.asset);
      return { version, url, sha256Url, sha256AssetName: spec.asset, integrity: '', kind: spec.kind };
    },
    async stage(pkgRoot, dest, ctx) {
      await fsp.mkdir(path.join(dest, 'bin'), { recursive: true });
      const exe = ctx.platform === 'win32' ? 'copilot.exe' : 'copilot';
      const destBin = path.join(dest, 'bin', exe);
      let src = '';
      try {
        if (fs.existsSync(pkgRoot) && fs.statSync(pkgRoot).isFile()) src = pkgRoot;
      } catch (_) {}
      if (!src) {
        const names = ctx.platform === 'win32'
          ? ['copilot.exe', 'bin/copilot.exe', 'copilot', 'bin/copilot']
          : ['copilot', 'bin/copilot', 'copilot.exe'];
        for (const rel of names) {
          const cand = path.join(pkgRoot, rel);
          try {
            if (fs.existsSync(cand) && fs.statSync(cand).isFile()) { src = cand; break; }
          } catch (_) {}
        }
      }
      if (!src) throw new Error('github-copilot: extracted package does not contain copilot binary');
      await copyExecutable(src, destBin);
      if (ctx.platform === 'darwin') {
        await run('xattr', ['-d', 'com.apple.quarantine', destBin], { timeout: 5000 }).catch(() => {});
      }
    },
    binPath: (dir, platform) => path.join(dir, 'bin', platform === 'win32' ? 'copilot.exe' : 'copilot'),
  },
  {
    // Cursor's official agent CLI. Not vendored (see the header): `onDemand`
    // keeps updateAll() from downloading it for users who never use Cursor.
    id: 'cursor-agent',
    label: 'Cursor Agent CLI',
    vendor: 'Cursor',
    bin: 'cursor-agent',
    versionArgs: ['--version'],
    onDemand: true,
    async meta(ctx) {
      // The official installer script embeds the newest version.
      const script = await ctx.text(cursorCli.installerUrl(ctx.platform));
      const version = cursorCli.parseInstallerVersion(script);
      if (!version) throw new Error('cursor-agent: the installer script names no version');
      const u = cursorCli.packageUrls(version, ctx.platform, ctx.arch);
      return { version, url: u.url, sha256Url: u.sha256Url, sha256AssetName: u.sha256AssetName, integrity: '', kind: u.kind };
    },
    async stage(pkgRoot, dest, ctx) {
      // The archive has one top folder (tar --strip-components=1 in the
      // official installer; `dist-package` in the Windows zip). The launcher
      // finds its bundled Node next to itself, so keep the tree intact and
      // move it in one rename (~624 MB: never copy it).
      const launcher = ctx.platform === 'win32' ? ['cursor-agent.exe', 'cursor-agent.cmd', 'node.exe'] : ['cursor-agent'];
      let root = pkgRoot;
      if (!launcher.some((n) => fs.existsSync(path.join(root, n)))) {
        const sub = path.join(pkgRoot, 'dist-package');
        if (fs.existsSync(sub)) root = sub;
      }
      if (!launcher.some((n) => fs.existsSync(path.join(root, n)))) {
        throw new Error('cursor-agent: the package does not contain the cursor-agent launcher');
      }
      await fsp.mkdir(dest, { recursive: true });
      const pkgDest = path.join(dest, 'pkg');
      await removeIfExists(pkgDest);
      try { await fsp.rename(root, pkgDest); } catch (_) { await copyTree(root, pkgDest); }
      await fsp.mkdir(path.join(dest, 'bin'), { recursive: true });
      if (ctx.platform === 'win32') {
        // Akron's one-line shim form (see win-hide-console.js): run the real
        // exe directly when the package has one, else its Node + entry script.
        const body = fs.existsSync(path.join(pkgDest, 'cursor-agent.exe'))
          ? '@echo off\r\n"%~dp0..\\pkg\\cursor-agent.exe" %*\r\n'
          : (fs.existsSync(path.join(pkgDest, 'node.exe')) && fs.existsSync(path.join(pkgDest, 'index.js'))
            ? '@echo off\r\n"%~dp0..\\pkg\\node.exe" "%~dp0..\\pkg\\index.js" %*\r\n'
            : '@echo off\r\ncall "%~dp0..\\pkg\\cursor-agent.cmd" %*\r\n');
        await fsp.writeFile(path.join(dest, 'bin', 'cursor-agent.cmd'), body, 'utf8');
      } else {
        const entry = path.join(pkgDest, 'cursor-agent');
        try { await fsp.chmod(entry, 0o755); } catch (_) {}
        const bin = path.join(dest, 'bin', 'cursor-agent');
        await removeIfExists(bin);
        // The launcher resolves its own folder through realpath, so a
        // relative symlink works and keeps the tree relocatable.
        await fsp.symlink(path.join('..', 'pkg', 'cursor-agent'), bin);
        if (ctx.platform === 'darwin') {
          await run('xattr', ['-dr', 'com.apple.quarantine', pkgDest], { timeout: 20000 }).catch(() => {});
        }
      }
    },
    binPath: (dir, platform) => path.join(dir, 'bin', platform === 'win32' ? 'cursor-agent.cmd' : 'cursor-agent'),
  },
  {
    // OpenCode (owner, 2 Dec 20:09: "Orca has OpenCode… I will also add"). Official
    // builds from its GitHub releases (anomalyco/opencode). The release marked
    // "latest" (and npm's latest) is still the 1.x maintenance line; OpenCode 2 is
    // current (Homebrew ships it), so the newest stable release by version wins.
    // onDemand: downloaded when first used, like Cursor.
    id: 'opencode',
    label: 'OpenCode',
    vendor: 'OpenCode',
    bin: 'opencode',
    versionArgs: ['--version'],
    onDemand: true,
    async meta(ctx) {
      const assets = {
        'darwin-arm64': { asset: 'opencode-darwin-arm64.zip', kind: 'zip' },
        'darwin-x64': { asset: 'opencode-darwin-x64.zip', kind: 'zip' },
        'linux-arm64': { asset: 'opencode-linux-arm64.tar.gz', kind: 'tgz' },
        'linux-x64': { asset: 'opencode-linux-x64.tar.gz', kind: 'tgz' },
        'win32-arm64': { asset: 'opencode-windows-arm64.zip', kind: 'zip' },
        'win32-x64': { asset: 'opencode-windows-x64.zip', kind: 'zip' },
      };
      const key = `${ctx.platform}-${ctx.arch}`;
      const spec = assets[key];
      if (!spec) {
        const e = new Error('unsupported platform for opencode: ' + key);
        e.code = 'runtime_platform';
        throw e;
      }
      const apiBase = String(ctx.githubApi || GITHUB_API).replace(/\/+$/, '');
      const list = await ctx.json(apiBase + '/repos/anomalyco/opencode/releases?per_page=20');
      const stable = (Array.isArray(list) ? list : [])
        .filter((r) => r && !r.draft && !r.prerelease && /^v?\d+\.\d+\.\d+$/.test(String(r.tag_name || '').trim()))
        .filter((r) => Array.isArray(r.assets) && r.assets.some((a) => a && a.name === spec.asset));
      if (!stable.length) throw new Error('opencode: no stable release with ' + spec.asset);
      stable.sort((a, b) => compareVersions(String(b.tag_name).replace(/^v/i, ''), String(a.tag_name).replace(/^v/i, '')));
      const rel = stable[0];
      const tag = String(rel.tag_name).trim();
      const version = tag.replace(/^v/i, '');
      const assetObj = rel.assets.find((a) => a && a.name === spec.asset);
      const sumsObj = rel.assets.find((a) => a && /^SHA256SUMS(?:\.txt)?$/i.test(String(a.name || '')));
      const dlBase = `https://github.com/anomalyco/opencode/releases/download/${tag}`;
      return {
        version,
        url: (assetObj && assetObj.browser_download_url) || `${dlBase}/${spec.asset}`,
        sha256Url: (sumsObj && sumsObj.browser_download_url) || `${dlBase}/SHA256SUMS`,
        sha256AssetName: spec.asset,
        integrity: '',
        kind: spec.kind,
      };
    },
    async stage(pkgRoot, dest, ctx) {
      await fsp.mkdir(path.join(dest, 'bin'), { recursive: true });
      const exe = ctx.platform === 'win32' ? 'opencode.exe' : 'opencode';
      const destBin = path.join(dest, 'bin', exe);
      let src = '';
      for (const rel of [exe, path.join('bin', exe), path.join('opencode', exe), path.join('opencode', 'bin', exe)]) {
        const cand = path.join(pkgRoot, rel);
        try { if (fs.existsSync(cand) && fs.statSync(cand).isFile()) { src = cand; break; } } catch (_) {}
      }
      if (!src) throw new Error('opencode: the archive does not contain the opencode binary');
      await copyExecutable(src, destBin);
      if (ctx.platform === 'darwin') {
        await run('xattr', ['-d', 'com.apple.quarantine', destBin], { timeout: 5000 }).catch(() => {});
      }
    },
    binPath: (dir, platform) => path.join(dir, 'bin', platform === 'win32' ? 'opencode.exe' : 'opencode'),
  },
];

// ---------------------------------------------------------------- helpers

async function removeIfExists(p) {
  // Windows: a file another process just closed can stay locked for a moment (EBUSY/EPERM); retry a few times.
  try { await fsp.rm(p, { recursive: true, force: true, maxRetries: 4, retryDelay: 250 }); } catch (_) { /* ignore: tried again at next startup */ }
}

async function copyExecutable(from, to) {
  await fsp.copyFile(from, to);
  await fsp.chmod(to, 0o755);
}

/**
 * Item 92 F12 (5 Dec 2026): Codex 0.17x runs MCP tools through `codex-code-mode-host`, which it looks for
 * next to the path it was started from (`bin/codex`), not in vendor/<triple>/bin. Without it every Akron
 * tool call from Codex failed with "failed to spawn code-mode host … host executable was not found".
 * Put every companion of vendor/<triple>/bin beside bin/codex (a relative link; a copy on Windows, where
 * bin/codex.exe is a copy too). Never throws; does nothing when bin/ already has them.
 */
async function linkCodexCompanions(dir, platform) {
  const binDir = path.join(dir, 'bin');
  let vendorBins = [];
  try {
    for (const t of await fsp.readdir(path.join(dir, 'vendor'))) {
      const b = path.join(dir, 'vendor', t, 'bin');
      if (fs.existsSync(b)) vendorBins.push([t, b]);
    }
  } catch (_) { return []; }
  const placed = [];
  for (const [triple, b] of vendorBins) {
    let names = [];
    try { names = await fsp.readdir(b); } catch (_) { continue; }
    for (const name of names) {
      if (/^codex(\.exe|\.cmd)?$/i.test(name)) continue;
      const to = path.join(binDir, name);
      if (fs.existsSync(to)) continue;
      try {
        await fsp.mkdir(binDir, { recursive: true });
        if (platform === 'win32') await copyExecutable(path.join(b, name), to);
        else await fsp.symlink(path.join('..', 'vendor', triple, 'bin', name), to);
        placed.push(name);
      } catch (_) { /* a read-only bundle: nothing to do */ }
    }
  }
  return placed;
}

/**
 * Moves a freshly unpacked folder into place. Windows refuses the rename (EPERM / EACCES / EBUSY) while
 * antivirus is still scanning the new program, so "Update" failed every time for Grok on Windows 11
 * (hand test 12 Dec 2026: "EPERM: operation not permitted, rename …\\.tmp\\grok-…\\stage -> …\\grok\\1.0.106",
 * three half-finished downloads left in .tmp). Retry for about 15 s, then copy the folder instead.
 */
async function moveDir(from, to, { tries = 12, delayMs = 250, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  let last = null;
  for (let i = 0; i < tries; i += 1) {
    try { await fsp.rename(from, to); return 'renamed'; } catch (e) {
      last = e;
      if (!['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EXDEV'].includes(e && e.code)) throw e;
      if (e.code === 'EXDEV') break; // another drive: only a copy works
      await sleep(Math.min(delayMs * (i + 1), 2000));
    }
  }
  try {
    await copyTree(from, to);
  } catch (e) {
    await removeIfExists(to);
    throw last || e;
  }
  await removeIfExists(from);
  return 'copied';
}

/** Leftover downloads from an update that failed or was cut off (older than an hour). */
async function clearStaleWork(root, { now = Date.now(), maxAgeMs = 60 * 60 * 1000, busyIds = [] } = {}) {
  const tmp = path.join(root, '.tmp');
  let ents = [];
  try { ents = await fsp.readdir(tmp, { withFileTypes: true }); } catch (_) { return 0; }
  let n = 0;
  for (const e of ents) {
    const p = path.join(tmp, e.name);
    if (busyIds.some((id) => e.name.startsWith(id + '-'))) continue; // a slow download still running
    try {
      const st = await fsp.stat(p);
      if (now - st.mtimeMs < maxAgeMs) continue;
      await removeIfExists(p);
      n += 1;
    } catch (_) { /* gone already */ }
  }
  return n;
}

async function copyTree(from, to) {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  await fsp.cp(from, to, { recursive: true, dereference: false, force: true });
  // node's cp preserves mode; be explicit for binaries.
  await chmodTree(to);
}

async function chmodTree(root) {
  let entries = [];
  try { entries = await fsp.readdir(root, { withFileTypes: true }); } catch (_) { return; }
  for (const e of entries) {
    const p = path.join(root, e.name);
    if (e.isDirectory()) await chmodTree(p);
    else if (e.isFile()) {
      try {
        const st = await fsp.stat(p);
        if (st.mode & 0o111) await fsp.chmod(p, 0o755);
      } catch (_) { /* ignore */ }
    }
  }
}

/**
 * Is this binary signed by a real publisher? macOS: codesign must verify, must not be ad-hoc (anyone can ad-hoc sign),
 * and when the runtime names an expected Team ID it must match. Windows: Authenticode must be Valid, and when the runtime
 * names an expected publisher the signer subject must contain it. Other platforms: no OS signature to check.
 * `runFn` is the process runner (a fake in tests).
 */
async function verifyOsSignature(runFn, platform, bin, expect) {
  const want = expect || {};
  if (platform === 'darwin') {
    const cs = await runFn('codesign', ['--verify', '--strict', bin], { timeout: 10000 });
    if (!cs.ok) return { ok: false, reason: 'no valid code signature' };
    const info = await runFn('codesign', ['-dv', '--verbose=4', bin], { timeout: 10000 });
    const txt = String(info.err || '') + '\n' + String(info.out || '');
    if (!info.ok && !txt.trim()) return { ok: false, reason: 'the code signature could not be read' };
    if (/^Signature=adhoc\s*$/mi.test(txt) || /flags=[^\n]*\badhoc\b/i.test(txt)) return { ok: false, reason: 'only an ad-hoc signature (any publisher can make one)' };
    const team = (/^TeamIdentifier=(.+)$/m.exec(txt) || [])[1];
    const teamId = team && !/^not set$/i.test(team.trim()) ? team.trim() : '';
    if (want.teamId && teamId !== want.teamId) return { ok: false, reason: 'signed by a different team (' + (teamId || 'none') + ')' };
    return { ok: true, teamId };
  }
  if (platform === 'win32') {
    const q = "$s = Get-AuthenticodeSignature -LiteralPath '" + String(bin).replace(/'/g, "''") + "'; if ($s.Status -eq 'Valid') { 'VALID|' + $s.SignerCertificate.Subject } else { 'INVALID' }";
    const ps = await runFn('powershell.exe', ['-NoProfile', '-Command', q], { timeout: 10000 });
    const m = ps.ok && /^VALID\|(.*)$/m.exec(String(ps.out || ''));
    if (!m) return { ok: false, reason: 'no valid Authenticode signature' };
    const subject = String(m[1] || '').trim();
    if (want.publisher && !subject.toLowerCase().includes(String(want.publisher).toLowerCase())) return { ok: false, reason: 'signed by a different publisher (' + subject.slice(0, 80) + ')' };
    return { ok: true, subject };
  }
  return { ok: false, reason: 'no OS signature on this platform' };
}

// Windows: the thread that starts a program waits until the virus scanner has read the program. For an AI CLI that was
// just downloaded (190-390 MB) that is 5 to 9 seconds, once per file, and on the main thread every window stood still for
// that long (measured on Windows 11, hunt 65). So on Windows a short worker thread starts the upkeep programs. The program
// and its arguments go to CreateProcess as a list, as before: no shell, nothing to quote.
const OFF_THREAD = `
const { workerData: d, parentPort } = require('worker_threads');
const cp = require('child_process');
const os = require('os');
const flat = (e) => (e ? { message: String(e.message || e), code: e.code, signal: e.signal, killed: e.killed, name: e.name } : null);
try {
  if (d.startOnly) {
    const c = cp.spawn(d.file, d.args, { ...d.opts, stdio: 'ignore' });
    c.once('spawn', () => { parentPort.postMessage({ pid: c.pid }); c.kill(); });
    c.once('error', (e) => parentPort.postMessage({ err: flat(e) }));
  } else {
    const c = cp.execFile(d.file, d.args, d.opts, (e, stdout, stderr) => parentPort.postMessage({ err: flat(e), stdout, stderr }));
    try { if (d.low && c.pid) os.setPriority(c.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); } catch (_) {}
  }
} catch (e) { parentPort.postMessage({ err: flat(e), thrown: true }); }
`;
function offThread(data) {
  return new Promise((resolve, reject) => {
    const { Worker } = require('worker_threads');
    const w = new Worker(OFF_THREAD, { eval: true, workerData: data });
    w.once('message', resolve);
    w.once('error', reject);
    w.once('exit', () => reject(new Error('the worker ended without an answer')));
  });
}

/** A .cmd launcher as the program it stands for (win-hide-console.js does this for the main thread's own starts). */
function launchable(file, args, opts) {
  if (process.platform !== 'win32') return [file, args, opts];
  const { withCmdCompat, withHide } = require('./win-hide-console');
  return withHide(withCmdCompat([file, args, opts]));
}

/**
 * execFile with its own signature and answers, started away from the main thread on Windows. For a program that is
 * asked one question (a version, a list of models, plan usage). Returns nothing: there is no child to hold.
 * A question is no job: what the program lacks (Node for a CLI that is a script) is not fetched for it (parts.js).
 */
function execFileOffThread(file, args, opts, done, { worker = process.platform === 'win32', low = false } = {}) {
  opts = { ...opts, env: require('./parts').quiet(opts && opts.env) };
  const direct = () => { const child = execFile(file, args, opts, done); if (low) lowerPriority(child); };
  if (!worker) { direct(); return; }
  const [f, a, o] = launchable(file, args, opts);
  offThread({ file: f, args: a, opts: o, low }).then((m) => {
    const err = m.err ? Object.assign(new Error(m.err.message), { code: m.err.code, signal: m.err.signal, killed: m.err.killed }) : null;
    done(err, m.stdout || '', m.stderr || '');
  }, direct); // no worker thread to be had: as before
}

function run(file, args, opts) {
  return new Promise((resolve) => {
    // NODE_NO_WARNINGS: a newer system Node prints deprecation warnings (DEP0180) that buried the version (7 Dec 2026).
    execFileOffThread(file, args, { timeout: (opts && opts.timeout) || 20000, maxBuffer: 4 * 1024 * 1024, windowsHide: true, env: { ...process.env, NODE_NO_WARNINGS: '1' } }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        code: err ? (err.code || 1) : 0,
        signal: err && err.signal ? err.signal : '',
        msg: err && !stdout && !stderr ? String(err.message || '').slice(0, 200) : '',
        out: String(stdout || ''),
        err: String(stderr || ''),
      });
    }, { low: true, ...(opts && opts.worker !== undefined ? { worker: opts.worker } : {}) });
  });
}

// The chat itself, the model lists and the sign-in checks start a CLI from the main thread, because they talk to it. So
// before a CLI's path is handed out on Windows, its file is started once in a worker and ended at once: the scan is over
// then, and the real start takes about 10 ms. The file is known by its number on the disk, size and time, so a renamed
// folder stays known and a copied or updated file does not. The scanner may forget after a renewal of its virus list:
// the check is repeated now and then (some 50 ms when nothing has changed).
const STARTED_FOR_MS = 30 * 60 * 1000;
const FIRST_START_MAX_MS = 30 * 1000;
const started = new Map();
function fileKey(file) {
  try { const st = fs.statSync(file, { bigint: true }); return st.isFile() ? `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}` : ''; } catch (_) { return ''; }
}
function noteStarted(file, now = Date.now()) {
  const key = fileKey(file);
  if (key) started.set(key, { at: now, ready: Promise.resolve() });
}
/** Resolves when `file` has been started once since its last change (or after half a minute). Never throws. */
async function firstStart(file, args = [], { now = Date.now(), start = offThread, maxMs = FIRST_START_MAX_MS } = {}) {
  try {
    const [f, a, o] = launchable(file, args, { windowsHide: true, env: { ...process.env } });
    if (/(?:^|[\\/])cmd\.exe$/i.test(f)) return; // a launcher of the user's own: cmd.exe itself needs no scan
    const key = fileKey(f);
    if (!key) return;
    const had = started.get(key);
    const entry = had && now - had.at < STARTED_FOR_MS ? had : { at: now, ready: start({ file: f, args: a, opts: o, startOnly: true }).then(() => {}, () => {}) };
    if (entry !== had) started.set(key, entry);
    let timer;
    await Promise.race([entry.ready, new Promise((r) => { timer = setTimeout(r, maxMs); })]);
    clearTimeout(timer);
  } catch (_) { /* the real start says what is wrong */ }
}

/**
 * Version probes, unpacking and `npm install` are upkeep: below-normal priority (inherited by what
 * they start), so the window keeps the CPU. On a 4-core Windows PC the launch-time updates ran at
 * normal priority next to the window and every frame waited (owner, 9 Dec: "not smooth on windows").
 */
function lowerPriority(child, osImpl = require('os')) {
  try {
    if (!child || !child.pid) return false;
    osImpl.setPriority(child.pid, osImpl.constants.priority.PRIORITY_BELOW_NORMAL);
    return true;
  } catch (_) { return false; }
}

/** `2.1.154 (Claude Code)` / `codex-cli 0.135.0` / `grok 0.2.2 (c9b7d)` → version token. Node's own warning
 *  lines ("(node:12844) [DEP0180] DeprecationWarning: …", "(Use `node --trace-…") are not the CLI's output. */
function parseVersion(text) {
  const clean = String(text || '').split(/\r?\n/).filter((l) => !/^\s*\(node:\d+\)|^\s*\(Use `node --trace-/.test(l)).join('\n');
  // Never part of an address: Kimi Code 2.9.1 on Windows printed "127.0.0.1" before its version, so Akron
  // recorded "127.0.0", thought it newer than 2.10.0 and never updated it again (VM, 12 Dec 2026).
  const m = clean.match(/(?<![\d.])\d+\.\d+\.\d+(?![.:]\d)(?:-[A-Za-z0-9._]+)?/);
  return m ? m[0] : '';
}

/** "1.2.3-rc.1 (Claude Code)" → { nums: ['1','2','3'], pre: ['rc','1'] }; build metadata (+sha) is ignored. */
function splitVersion(v) {
  const m = /(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?/.exec(String(v || '').replace(/\+[0-9A-Za-z.-]*/g, ''));
  return { nums: m ? m[1].split('.') : [], pre: m && m[2] ? m[2].split('.').filter(Boolean) : [] };
}

/**
 * Compare dotted versions numerically ("2.1.332" > "2.1.154", "1.10.0" > "1.9.9"); unknown sorts lowest.
 * Semver prerelease rule (hunt 53): on the same numeric core a prerelease is OLDER than the release
 * (1.2.3-rc.1 < 1.2.3), and two prereleases compare identifier by identifier (numbers numerically and below
 * words, words in ASCII order, the shorter list first). The old digit-run compare read 1.2.3-rc.1 as
 * [1,2,3,1] > [1,2,3], so an installed prerelease never updated to its stable.
 */
function compareVersions(a, b) {
  const pa = splitVersion(a); const pb = splitVersion(b);
  for (let i = 0; i < Math.max(pa.nums.length, pb.nums.length); i++) {
    const x = Number(pa.nums[i] || 0); const y = Number(pb.nums[i] || 0);
    if (x !== y) return x > y ? 1 : -1;
  }
  if (!pa.pre.length || !pb.pre.length) return pa.pre.length ? -1 : (pb.pre.length ? 1 : 0);
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i]; const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xn = /^\d+$/.test(x); const yn = /^\d+$/.test(y);
    if (xn && yn) { if (Number(x) !== Number(y)) return Number(x) > Number(y) ? 1 : -1; continue; }
    if (xn !== yn) return xn ? -1 : 1;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function sanitizeVersion(v) {
  const s = String(v || '').trim();
  return /^[0-9A-Za-z._+-]{1,64}$/.test(s) ? s : '';
}

/**
 * @param {string} url
 * @param {{hosts?: Set<string>, insecure?: boolean}} [opts]
 *   `insecure` exists only for the test suite (a loopback registry); production
 *   callers never pass it, so HTTPS + host allowlisting stay the default.
 */
function assertHttps(url, opts) {
  const o = opts || {};
  const hosts = o.hosts || ALLOWED_HOSTS;
  let u;
  try { u = new URL(url); } catch (_) { throw new Error('runtime: malformed URL'); }
  if (u.protocol !== 'https:' && !o.insecure) throw new Error('runtime: refusing non-HTTPS download');
  if (!hosts.has(u.hostname)) throw new Error('runtime: host not allowlisted — ' + u.hostname);
  return u;
}

/**
 * Redirects are followed by fetch, so the host allowlist must also hold for where the bytes really came from
 * (res.url, the final URL). A response without a url (a fake) is checked as the URL that was asked for.
 */
function assertFinalUrl(res, opts) {
  const fin = res && res.url;
  if (fin) assertHttps(fin, opts);
  return res;
}

/**
 * A binary on PATH. On Windows a command is `claude.exe` / `gemini.cmd`, never a
 * bare `claude`, so each PATHEXT extension is tried (item 70: the old lookup
 * never found a system install on Windows and reported it "missing").
 */
function which(bin, platform = process.platform, env = process.env) {
  const win = platform === 'win32';
  const delim = win ? ';' : path.delimiter;
  const dirs = String(env.PATH || env.Path || '').split(delim).filter(Boolean);
  const exts = win
    ? [...String(env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean).map((e) => e.toLowerCase()), '']
    : [''];
  for (const d of dirs) {
    for (const e of exts) {
      const p = path.join(d, bin + e);
      try {
        if (win) { if (fs.statSync(p).isFile()) return p; } else { fs.accessSync(p, fs.constants.X_OK); return p; }
      } catch (_) { /* next */ }
    }
  }
  return '';
}

// Rough size on disk of each agent CLI (from the vendored copies, 5 Dec 2026),
// shown on the Install button of a build that installs them on first use.
const APPROX_MB = {
  'claude-code': 400,
  codex: 670,
  grok: 190,
  'gemini-cli': 95,
  'antigravity-cli': 255,
  'kimi-code': 50,
  'github-copilot': 225,
  'cursor-agent': 625,
};

// Where each CLI downloads from, in the words the UI shows: "Installing Claude
// Code… (from npm)". Always the vendor's own feed (see `meta` above).
const INSTALL_SOURCE = {
  'claude-code': 'npm',
  codex: 'npm',
  grok: 'x.ai',
  'gemini-cli': 'npm',
  'antigravity-cli': 'Google',
  'kimi-code': 'npm',
  'github-copilot': 'GitHub',
  'cursor-agent': 'cursor.com',
  opencode: 'GitHub',
};
const installSourceOf = (id) => INSTALL_SOURCE[id] || '';

// The download failed because this computer is offline (no DNS, no route, a
// refused or timed-out connection), as opposed to a vendor or disk problem.
const OFFLINE_CODES = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET']);
function isOfflineError(e) {
  for (let x = e, i = 0; x && i < 4; x = x.cause, i++) {
    if (OFFLINE_CODES.has(String(x.code || ''))) return true;
    if (x.name === 'TimeoutError') return true;
    if (/fetch failed|getaddrinfo|network (is )?(down|unreachable)|socket hang up|offline/i.test(String(x.message || ''))) return true;
  }
  return false;
}

/**
 * One plain sentence for a failed first-use install, ending in what to do
 * ("press Retry"), e.g. "Claude Code could not be installed: this computer
 * looks offline (npm did not answer). Connect to the internet and press Retry."
 */
function installFailureMessage(id, e) {
  const d = DESCRIPTORS.find((x) => x.id === id);
  const label = d ? d.label : String(id || 'The CLI');
  const from = installSourceOf(id) || 'its vendor';
  if (isOfflineError(e)) {
    return `${label} could not be installed: this computer looks offline (${from} did not answer). Connect to the internet and press Retry.`;
  }
  const why = String((e && e.message) || e || 'unknown error').replace(/^runtime:\s*/i, '').replace(/\s+/g, ' ').trim().slice(0, 80);
  return `${label} could not be installed from ${from} (${why}). Press Retry, or install it in Settings → Runtimes & Updates.`;
}

// A package built without the agent CLIs (every package since item 80)
// carries `runtimes/ON_DEMAND.json`: { "ids": [...] }. Those CLIs are installed
// the first time they are used (or from Settings), never all at once in the
// background, which is what keeps the light build light.
const ON_DEMAND_FILE = 'ON_DEMAND.json';
async function readOnDemandManifest(bundledDir) {
  if (!bundledDir) return [];
  try {
    const j = JSON.parse(await fsp.readFile(path.join(bundledDir, ON_DEMAND_FILE), 'utf8'));
    return Array.isArray(j && j.ids) ? j.ids.map(String) : [];
  } catch (_) { return []; }
}

// ---------------------------------------------------------------- fetch kit

/**
 * HTTPS fetch / verified download / archive extraction shared by the CLI
 * runtimes below and by other on-demand installers (electron/vscode-engine.js).
 * Same network policy: HTTPS + host allowlist unless a test passes `net.insecure`.
 *
 * @param {object} o
 * @param {{hosts?: Set<string>, insecure?: boolean}} [o.net]
 * @param {Function} [o.fetchImpl]
 * @param {Function} [o.emit]        progress events ({ id, phase, pct, message })
 * @param {number} [o.minArtifact]
 * @param {number} [o.maxArtifact]
 * @param {string} [o.platform]
 */
function createFetchKit(o) {
  const net = (o && o.net) || { hosts: ALLOWED_HOSTS, insecure: false };
  const fetchImpl = (o && o.fetchImpl) || ((...a) => fetch(...a));
  const emit = (o && typeof o.emit === 'function') ? o.emit : () => {};
  const minArtifact = o && Number.isFinite(o.minArtifact) ? Number(o.minArtifact) : MIN_ARTIFACT;
  const MAX_ARTIFACT = o && Number.isFinite(o.maxArtifact) ? Number(o.maxArtifact) : MAX_ARTIFACT_DEFAULT;
  // Only the test suite injects a write stream (a disk that fails mid-download); production writes with fs.
  const createWriteStream = o && typeof o.createWriteStream === 'function' ? o.createWriteStream : (f, wo) => fs.createWriteStream(f, wo);
  const platform = (o && o.platform) || process.platform;

  async function json(url) {
    const u = assertHttps(url, net);
    const headers = { accept: 'application/json' };
    // api.github.com allows 60 anonymous calls an hour per IP (shared CI runners hit it):
    // use a token when one is set (CI's GITHUB_TOKEN, or the user's GH_TOKEN).
    const ghTok = u.hostname === 'api.github.com' ? (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '') : '';
    if (ghTok) headers.authorization = 'Bearer ' + ghTok;
    const res = await fetchImpl(u.href, { headers, signal: AbortSignal.timeout(20000) });
    assertFinalUrl(res, net);
    if (!res.ok) {
      // Rate-limited without a token: read the latest tag from github.com's own
      // redirect instead of the API (asset URLs are then built from the tag).
      const m = u.hostname === 'api.github.com' && (res.status === 403 || res.status === 429) && /^\/repos\/([^/]+\/[^/]+)\/releases\/latest$/.exec(u.pathname);
      if (m) {
        try {
          // Follow the redirect and read the tag from the final URL (some fetch
          // wrappers hide the Location header of a manual redirect).
          const r2 = await fetchImpl(`https://github.com/${m[1]}/releases/latest`, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(20000) });
          const loc = String(r2.url || (r2.headers && r2.headers.get && r2.headers.get('location')) || '');
          const tag = (/\/releases\/tag\/([^/?#]+)/.exec(loc) || [])[1];
          if (tag) return { tag_name: decodeURIComponent(tag), name: decodeURIComponent(tag), assets: [] };
        } catch (_) {}
      }
      throw new Error('runtime: ' + u.hostname + ' answered ' + res.status);
    }
    return res.json();
  }

  async function text(url) {
    const u = assertHttps(url, net);
    const res = await fetchImpl(u.href, { signal: AbortSignal.timeout(20000) });
    assertFinalUrl(res, net);
    if (!res.ok) throw new Error('runtime: ' + u.hostname + ' answered ' + res.status);
    return res.text();
  }

  // -- download ------------------------------------------------------------

  async function sha256File(file) {
    const h = crypto.createHash('sha256');
    await new Promise((resolve, reject) => {
      fs.createReadStream(file).on('data', (c) => h.update(c)).on('error', reject).on('end', resolve);
    });
    return h.digest('hex');
  }

  /**
   * Fetch `url` to `destFile`, hashing what arrives and verifying what landed.
   *
   * Every chunk is copied before it is hashed or queued for the disk. The
   * response body is a Chromium/undici stream that recycles its buffers: a
   * chunk handed straight to `write()` can be rewritten while it sits in the
   * write queue, which lands mutated bytes on disk with the correct length
   * (measured in-app: 14 MB of a 190 MB binary differed, first diff ~240 KB in,
   * shifted runs — while the hash of the bytes as received was correct). Own
   * copies make the queued data unconditional. The hash-vs-disk check below is
   * kept as a last line of defence and repairs from a single buffer if it ever
   * trips.
   */
  async function download(url, destFile, expect) {
    const u = assertHttps(url, net);
    emit({ id: expect.id, phase: 'download', pct: 0, message: 'Downloading ' + expect.version });
    const res = await fetchImpl(u.href, { signal: AbortSignal.timeout(15 * 60 * 1000) });
    assertFinalUrl(res, net);
    if (!res.ok) throw new Error('runtime: download failed — HTTP ' + res.status);
    const len = Number(res.headers.get('content-length') || 0);
    if (len > MAX_ARTIFACT) throw new Error('runtime: artifact is implausibly large (' + len + ' bytes)');
    const body = res.body;
    if (!body) throw new Error('runtime: empty response body');
    await fsp.mkdir(path.dirname(destFile), { recursive: true });

    const hash = crypto.createHash('sha512');
    const hash256 = crypto.createHash('sha256');
    // Google Cloud Storage states the object's MD5 in `x-goog-hash` (x.ai's
    // CLI host serves the same bucket and passes it through). It comes in the same response as the bytes, so it
    // only proves the download was not corrupted in transit: it is integrity, never authenticity.
    const gcsMd5 = (/^https:\/\/(?:storage\.googleapis\.com|x\.ai)\//i.test(res.url || u.href)
      && /(?:^|[,\s])md5=([A-Za-z0-9+/=]+)/.exec(String(res.headers.get('x-goog-hash') || ''))) || null;
    const hashMd5 = gcsMd5 ? crypto.createHash('md5') : null;
    let written = 0;
    let lastPct = -1;

    const stream = typeof body.getReader === 'function' ? Readable.fromWeb(body) : body;
    const out = createWriteStream(destFile, { mode: 0o644 });
    // Hunt 53: the disk can fail at any byte of the download (ENOSPC, EACCES, an antivirus lock). The stream's
    // 'error' listener used to be attached only after the loop, so a mid-download failure was an unhandled
    // 'error' in the main process, or the loop waited forever on 'drain' (a destroyed stream never drains)
    // and `busy` kept a hung promise that every later install(id) returned. Listen from the first byte and
    // let every wait race the failure.
    let diskErr = null;
    const diskFailed = new Promise((_, fail) => {
      out.on('error', (e) => {
        diskErr = diskErr || Object.assign(new Error('runtime: could not write the download to disk — ' + String((e && e.message) || e)), { code: e && e.code, cause: e });
        fail(diskErr);
      });
      out.on('close', () => { if (!out.writableFinished) fail(diskErr || new Error('runtime: the download file closed before the download finished')); });
    });
    diskFailed.catch(() => { /* observed by the races below; never an unhandled rejection */ });
    const diskFailedOr = (ev) => Promise.race([diskFailed, new Promise((done) => out.once(ev, done))]);
    let since = Date.now();
    try {
      for await (const chunk of stream) {
        if (diskErr) throw diskErr;
        // Chunks that are there already come without a pause between them, and hashing them held the main thread for up
        // to half a second (Windows, hunt 65).
        if (Date.now() - since > 12) { await new Promise((r) => setImmediate(r)); since = Date.now(); }
        if (written + chunk.length > MAX_ARTIFACT) throw new Error('runtime: download exceeded the size cap');
        const buf = Buffer.from(chunk); // private copy - see note above
        hash.update(buf);
        hash256.update(buf);
        if (hashMd5) hashMd5.update(buf);
        written += buf.length;
        if (len) {
          const pct = Math.min(99, Math.floor((written / len) * 100));
          if (pct !== lastPct && pct % 5 === 0) {
            lastPct = pct;
            emit({ id: expect.id, phase: 'download', pct, message: written + '/' + len + ' bytes' });
          }
        }
        if (!out.write(buf)) await diskFailedOr('drain');
      }
      if (diskErr) throw diskErr;
      out.end();
      await diskFailedOr('finish');
    } catch (err) {
      out.destroy();
      try { await fsp.unlink(destFile); } catch (_) { /* ignore */ }
      throw diskErr || err;
    }

    if (written < minArtifact) throw new Error('runtime: artifact is too small to be real (' + written + ' bytes)');
    const sri = 'sha512-' + hash.digest('base64');
    const wireSha = hash256.digest('hex');
    let gcsMd5Verified = false; // transport integrity only; install never treats it as a publisher check
    if (hashMd5) {
      if (hashMd5.digest('base64') !== gcsMd5[1]) throw new Error('runtime: integrity mismatch — download does not match the server MD5');
      gcsMd5Verified = true;
    }

    // What landed must be what arrived. A mismatch is repaired once from a
    // single in-memory buffer, which is byte-exact, then re-verified.
    let diskSha = await sha256File(destFile);
    if (diskSha !== wireSha) {
      emit({ id: expect.id, phase: 'download', pct: 99, message: 'Repairing download' });
      const retry = await fetchImpl(u.href, { signal: AbortSignal.timeout(15 * 60 * 1000) });
      assertFinalUrl(retry, net);
      if (!retry.ok) throw new Error('runtime: download repair failed — HTTP ' + retry.status);
      const buf = Buffer.from(await retry.arrayBuffer());
      if (buf.length !== written) throw new Error('runtime: download changed length on retry (' + buf.length + ' != ' + written + ')');
      await fsp.writeFile(destFile, buf, { mode: 0o644 });
      diskSha = await sha256File(destFile);
      if (diskSha !== wireSha) {
        throw new Error('runtime: download is corrupt on disk (sha256 ' + diskSha.slice(0, 16) + ' != ' + wireSha.slice(0, 16) + ')');
      }
    }
    return { sri, sha256: wireSha, size: written, gcsMd5Verified, finalUrl: String(res.url || u.href) };
  }

  // Windows: GNU tar (Git Bash, often first on PATH) reads `C:\…` as a
  // remote host "C" and fails; the system bsdtar handles drive paths.
  function tarBin() {
    if (platform !== 'win32') return 'tar';
    const sys = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    return fs.existsSync(sys) ? sys : 'tar';
  }

  async function extractTgz(file, into) {
    await fsp.mkdir(into, { recursive: true });
    const res = await run(tarBin(), ['-xzf', file, '-C', into], { timeout: 5 * 60 * 1000 });
    if (!res.ok) throw new Error('runtime: could not extract archive — ' + (res.err || res.code));
    let entries = await fsp.readdir(into, { withFileTypes: true });
    // npm tarballs wrap everything in `package/`; tolerate other single roots.
    const dirs = entries.filter((e) => e.isDirectory());
    if (dirs.length === 1 && entries.length === 1) return path.join(into, dirs[0].name);
    if (dirs.some((e) => e.name === 'package')) return path.join(into, 'package');
    return into;
  }

  async function extractZip(file, into) {
    await fsp.mkdir(into, { recursive: true });
    let res;
    if (platform === 'win32') {
      res = await run(tarBin(), ['-xf', file, '-C', into], { timeout: 5 * 60 * 1000 });
      if (!res.ok) {
        const psCmd = `Expand-Archive -LiteralPath '${file.replace(/'/g, "''")}' -DestinationPath '${into.replace(/'/g, "''")}' -Force`;
        res = await run('powershell.exe', ['-NoProfile', '-Command', psCmd], { timeout: 5 * 60 * 1000 });
      }
    } else {
      res = await run('unzip', ['-q', '-o', file, '-d', into], { timeout: 5 * 60 * 1000 });
      if (!res.ok) res = await run('tar', ['-xf', file, '-C', into], { timeout: 5 * 60 * 1000 });
    }
    if (!res.ok) throw new Error('runtime: could not extract zip archive — ' + (res.err || res.code));
    const entries = await fsp.readdir(into, { withFileTypes: true });
    const dirs = entries.filter((e) => e.isDirectory());
    if (dirs.length === 1 && entries.length === 1) return path.join(into, dirs[0].name);
    if (dirs.some((e) => e.name === 'package')) return path.join(into, 'package');
    return into;
  }

  return { json, text, sha256File, download, extractTgz, extractZip };
}

// ---------------------------------------------------------------- manager

/**
 * @param {object} opts
 * @param {string} opts.userDir      writable root (app.getPath('userData'))
 * @param {string} opts.bundledDir   read-only bundled root (resources/runtimes)
 * @param {Function} [opts.fetchImpl]
 * @param {string} [opts.platform]
 * @param {string} [opts.arch]
 * @param {Function} [opts.onEvent]
 */
const runProcess = (...a) => run(...a);
function createRuntimes(opts) {
  const o = opts || {};
  const root = path.join(o.userDir || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'))), 'runtimes');
  const bundledDir = o.bundledDir || '';
  const platform = o.platform || process.platform;
  const arch = o.arch || process.arch;
  const fetchImpl = o.fetchImpl || ((...a) => fetch(...a));
  const run = typeof o.run === 'function' ? o.run : runProcess;
  const startFirst = typeof o.firstStart === 'function' ? o.firstStart : (process.platform === 'win32' && !o.run ? firstStart : null);
  const onEvent = typeof o.onEvent === 'function' ? o.onEvent : () => {};
  const metaCache = new Map();
  const busy = new Map();
  let state = null;
  let onDemandIds = Array.isArray(o.onDemandIds) ? new Set(o.onDemandIds.map(String)) : null;
  async function onDemandSet() {
    if (!onDemandIds) onDemandIds = new Set(await readOnDemandManifest(bundledDir));
    return onDemandIds;
  }
  /** Installed only when first used: Cursor/OpenCode always, the rest in a light build. */
  async function isOnDemand(id) {
    const d = DESCRIPTORS.find((x) => x.id === id);
    return !!((d && d.onDemand) || (await onDemandSet()).has(id));
  }

  // Network policy. `hosts`/`insecure` are only overridden by the test suite; a
  // shipped app always uses HTTPS to the vendor's own registry.
  const net = { hosts: o.allowHosts || ALLOWED_HOSTS, insecure: !!o.allowInsecure };
  const npmBase = String(o.npm || NPM).replace(/\/+$/, '');
  const grokPointers = Array.isArray(o.grokPointers) ? o.grokPointers : GROK_POINTERS;
  const agyBase = String(o.agyManifestBase || AGY_MANIFEST_BASE).replace(/\/+$/, '');
  const githubApi = String(o.githubApi || GITHUB_API).replace(/\/+$/, '');
  const minArtifact = Number.isFinite(o.minArtifact) ? Number(o.minArtifact) : MIN_ARTIFACT;

  const ctx = { platform, arch };
  const ctxNet = { ...ctx, npm: npmBase, grokPointers, agyBase, githubApi, ...net };

  function emit(ev) {
    // label + from let any screen say "Installing Claude Code… (from npm)" without its own tables.
    const d = ev && ev.id ? DESCRIPTORS.find((x) => x.id === ev.id) : null;
    try { onEvent(d ? { label: d.label, from: installSourceOf(d.id), ...ev } : ev); } catch (_) { /* never let a listener break an install */ }
  }

  const { json, text, sha256File, download, extractTgz, extractZip } = createFetchKit({ net, fetchImpl, emit, minArtifact, platform, createWriteStream: o.createWriteStream });
  // Hunt 53: a sha256 sidecar that does not answer (timeout, 404, offline) is fetched again with backoff; the
  // delays are only shortened by the test suite.
  const checksumRetryDelaysMs = Array.isArray(o.checksumRetryDelaysMs) ? o.checksumRetryDelaysMs : [500, 1500];

  const ctxNetFinal = { ...ctxNet, json, text };

  function descriptor(id) {
    const d = DESCRIPTORS.find((x) => x.id === id);
    if (!d) throw new Error('runtime: unknown runtime ' + id);
    return d;
  }

  // -- state file (auto-update preference, last check) ----------------------

  async function loadState() {
    if (state) return state;
    state = { autoUpdate: true, lastCheck: 0, updated: {}, pinned: {} };
    try {
      const raw = await fsp.readFile(path.join(root, 'state.json'), 'utf8');
      const j = JSON.parse(raw);
      state = {
        autoUpdate: j.autoUpdate !== false,
        lastCheck: Number(j.lastCheck) || 0,
        updated: j.updated && typeof j.updated === 'object' ? j.updated : {},
        pinned: j.pinned && typeof j.pinned === 'object' ? j.pinned : {},
      };
    } catch (_) { /* first run */ }
    return state;
  }

  async function saveState(patch) {
    const s = { ...(await loadState()), ...(patch || {}) };
    state = s;
    try {
      await fsp.mkdir(root, { recursive: true });
      const tmp = path.join(root, '.state.' + process.pid + '.json');
      await fsp.writeFile(tmp, JSON.stringify(s, null, 2));
      await fsp.rename(tmp, path.join(root, 'state.json'));
    } catch (_) { /* best effort */ }
    return s;
  }

  // -- discovery -----------------------------------------------------------

  async function readVersionFile(dir) {
    let v = '';
    try { v = (await fsp.readFile(path.join(dir, 'VERSION'), 'utf8')).trim(); } catch (_) { return ''; }
    // A version read wrongly from the CLI's output (see parseVersion) is replaced by the package's own:
    // a CLI never reports a different major version than the package it came in.
    try {
      const meta = JSON.parse(await fsp.readFile(path.join(dir, 'META.json'), 'utf8'));
      const art = String(meta.artifactVersion || '');
      const major = (x) => (String(x).match(/^\d+/) || [''])[0];
      if (art && v && v !== art && major(v) !== major(art) && compareVersions(v, art) > 0) return art;
    } catch (_) { /* no META: keep VERSION */ }
    return v;
  }

  async function currentLink(id) {
    const baseDir = path.join(root, id);
    const link = path.join(baseDir, 'current');
    // Owner, 7 Dec 2026 (Windows): "i click on update all but it is not updating". pointCurrent writes
    // current.ptr first and then swaps the `current` junction; on Windows a failed swap was ignored, and
    // the old junction won here, so the new version never ran. The pointer file is the record: read it first.
    try {
      const ptr = (await fsp.readFile(path.join(baseDir, 'current.ptr'), 'utf8')).trim();
      if (ptr) {
        const dir = path.isAbsolute(ptr) ? ptr : path.join(baseDir, ptr);
        const st = await fsp.stat(dir);
        if (st.isDirectory()) return dir;
      }
    } catch (_) { /* fall back to the link */ }
    try {
      const target = await fsp.readlink(link);
      const dir = path.isAbsolute(target) ? target : path.join(baseDir, target);
      const st = await fsp.stat(dir);
      if (st.isDirectory()) return dir;
    } catch (_) { /* ignore */ }
    return '';
  }

  /**
   * Put a staged version in place without ever leaving the CLI missing. The old folder (which `current` may point at,
   * on a Reinstall of the same version) is renamed aside first; if moving the new one in or repointing fails, the old
   * folder and the old link come back. Only after success is the old copy deleted.
   */
  async function swapInVersion(id, versionsDir, finalDir, stage, reported) {
    let old = '';
    let prevName = '';
    try { prevName = path.basename(await currentLink(id)); } catch (_) { /* nothing was current */ }
    if (fs.existsSync(finalDir)) {
      old = finalDir + '.old-' + crypto.randomBytes(4).toString('hex');
      await fsp.rename(finalDir, old);
    }
    try {
      await moveDir(stage, finalDir);
      await pointCurrent(versionsDir, reported);
    } catch (e) {
      if (old) {
        try { await removeIfExists(finalDir); } catch (_) { /* ignore */ }
        try { await fsp.rename(old, finalDir); } catch (_) { /* leave .old in place for the next clean-up */ }
        if (prevName) { try { await pointCurrent(versionsDir, prevName); } catch (_) { /* ignore */ } }
      }
      throw e;
    }
    if (old) { try { await removeIfExists(old); } catch (_) { /* a later clean-up gets it */ } }
  }

  async function pointCurrent(versionsDir, targetName) {
    const link = path.join(versionsDir, 'current');
    const tmpLink = path.join(versionsDir, '.current.' + process.pid);
    await fsp.writeFile(path.join(versionsDir, 'current.ptr'), targetName + '\n', 'utf8');
    await removeIfExists(tmpLink);
    try {
      if (platform === 'win32') {
        await fsp.symlink(path.join(versionsDir, targetName), tmpLink, 'junction');
        await removeIfExists(link);
        await fsp.rename(tmpLink, link);
      } else {
        await fsp.symlink(targetName, tmpLink);
        await fsp.rename(tmpLink, link);
      }
    } catch (_) {
      await removeIfExists(tmpLink);
      if (platform !== 'win32') throw _;
    }
  }

  /** Resolved runtime: self-updated → bundled → PATH. Never throws. */
  async function resolve(id) {
    const d = descriptor(id);
    const installedDir = await currentLink(id);
    if (installedDir) {
      const bin = d.binPath(installedDir, platform);
      if (fs.existsSync(bin)) {
        if (d.repair) await d.repair(installedDir, platform); // writable copy: fix it in place (item 92 F12)
        const version = await readVersionFile(installedDir);
        // A newer Akron ships newer CLIs: never keep running an older copy left
        // in the runtimes folder by a previous version (it can reject new models).
        const bDir = bundledDir ? path.join(bundledDir, id) : '';
        const bBin = bDir ? d.binPath(bDir, platform) : '';
        if (bBin && fs.existsSync(bBin)) {
          const bVer = await readVersionFile(bDir);
          if (compareVersions(bVer, version) > 0) {
            // Copy it out first: a CLI run from inside the signed app bundle may
            // write next to itself, which macOS blocks ("prevented from modifying apps").
            try {
              await hydrateOne(d);
              const fresh = await currentLink(id);
              const fBin = fresh ? d.binPath(fresh, platform) : '';
              if (fBin && fs.existsSync(fBin)) return { id, bin: fBin, dir: fresh, version: await readVersionFile(fresh), source: 'installed' };
            } catch (_) {}
            return { id, bin: bBin, dir: bDir, version: bVer, source: 'bundled' };
          }
        }
        return { id, bin, dir: installedDir, version, source: 'installed' };
      }
    }
    if (bundledDir) {
      const dir = path.join(bundledDir, id);
      const bin = d.binPath(dir, platform);
      if (fs.existsSync(bin)) {
        return { id, bin, dir, version: await readVersionFile(dir), source: 'bundled' };
      }
    }
    const sys = which(d.bin, platform);
    if (sys) return { id, bin: sys, dir: path.dirname(sys), version: '', source: 'system' };
    return { id, bin: '', dir: '', version: '', source: 'missing' };
  }

  // Right after hydrateBundled() Akron asks for every CLI at once, only to put their folders on PATH: that round starts
  // nothing, or the first minute of the app would wait for eight programs nobody has asked for.
  const pathRound = new Set();
  /** resolve() for a caller that will start the program: on Windows its first start is over when this answers. */
  async function resolveToStart(id) {
    const r = await resolve(id);
    if (!startFirst || !r.bin || pathRound.delete(id)) return r;
    await startFirst(r.bin, descriptor(id).versionArgs);
    return r;
  }

  async function systemVersion(runtime) {
    if (!runtime || runtime.source !== 'system' || !runtime.bin) return '';
    const d = descriptor(runtime.id);
    const res = await run(runtime.bin, d.versionArgs, { timeout: 8000 });
    return res.ok ? (parseVersion(res.out) || parseVersion(res.err)) : '';
  }

  // -- upstream metadata ---------------------------------------------------

  async function meta(id, force) {
    const hit = metaCache.get(id);
    if (!force && hit && Date.now() - hit.at < CHECK_TTL) return hit.meta;
    const m = await descriptor(id).meta(ctxNetFinal);
    if (!m.url) throw new Error('runtime: ' + id + ' has no download for ' + platform + '-' + arch);
    assertHttps(m.url, net);
    metaCache.set(id, { at: Date.now(), meta: m });
    return m;
  }


  function integrityOf(integrity, sri) {
    // npm publishes `sha512-<base64>`; compare algorithm-for-algorithm.
    if (!integrity) return { verified: false, reason: 'upstream publishes no checksum' };
    const algo = String(integrity).split('-')[0];
    if (algo !== 'sha512') return { verified: false, reason: 'unsupported integrity algorithm ' + algo };
    if (integrity !== sri) throw new Error('runtime: integrity mismatch — download rejected');
    return { verified: true, reason: '' };
  }


  // -- install -------------------------------------------------------------

  // A click on Update while the background auto-update is installing the same CLI waits for that
  // install instead of failing with "already updating" (the list then shows the new version).
  function install(id, wanted, opts) {
    const running = busy.get(id);
    if (running && typeof running.then === 'function') return running;
    const p = installNow(id, wanted, opts);
    busy.set(id, p);
    const clear = () => { if (busy.get(id) === p) busy.delete(id); };
    p.then(clear, clear);
    return p;
  }

  async function installNow(id, wanted, opts) {
    const d = descriptor(id);
    const work = path.join(root, '.tmp', id + '-' + Date.now().toString(36));
    try {
      const m = await meta(id, true);
      const version = sanitizeVersion(wanted || m.version);
      if (!version) throw new Error('runtime: invalid version');
      const current = await resolve(id);
      // `force` is the UI's Reinstall: same version, but replace the files.
      if (!(opts && opts.force) && current.source === 'installed' && current.version === version) {
        emit({ id, phase: 'done', pct: 100, message: d.label + ' is already ' + version, version });
        return { ok: true, version, unchanged: true };
      }
      await fsp.mkdir(work, { recursive: true });
      const artifact = path.join(work, m.kind === 'tgz' ? 'artifact.tgz' : (m.kind === 'zip' ? 'artifact.zip' : 'artifact.bin'));
      const got = await download(m.url, artifact, { id, version });
      const integ = integrityOf(m.integrity, got.sri);
      // Hunt 53: a sidecar fetch that failed (timeout, 404, offline) used to be swallowed; the install then
      // failed the OS-signature check with "no pinned checksum", hiding the real cause. The sidecar is
      // fetched again with backoff, the download is kept, and the final error names the checksum fetch.
      let checksumFetchError = '';
      if (!integ.verified && m.sha256Url) {
        try {
          let sumTxt = '';
          for (let attempt = 0; ; attempt++) {
            try { sumTxt = await text(m.sha256Url); break; } catch (fetchErr) {
              const cause = String((fetchErr && fetchErr.message) || fetchErr).replace(/^runtime: /, '');
              if (attempt >= checksumRetryDelaysMs.length) {
                throw Object.assign(new Error('runtime: could not fetch the checksum file: ' + cause), { code: 'CHECKSUM_FETCH', cause: fetchErr });
              }
              emit({ id, phase: 'verify', pct: 0, message: 'The checksum file did not answer (' + cause + '), trying again' });
              await new Promise((r) => setTimeout(r, Number(checksumRetryDelaysMs[attempt]) || 0));
            }
          }
          let expectedHex = '';
          if (m.sha256AssetName) {
            for (const line of String(sumTxt || '').split(/\r?\n/)) {
              const mm = /^\s*([0-9a-f]{64})\s+\*?([^\s]+)\s*$/i.exec(line);
              if (mm && path.basename(mm[2]) === m.sha256AssetName) {
                expectedHex = mm[1].toLowerCase();
                break;
              }
            }
          } else {
            const hexMatch = /\b([0-9a-f]{64})\b/i.exec(String(sumTxt || ''));
            if (hexMatch) expectedHex = hexMatch[1].toLowerCase();
          }
          if (expectedHex) {
            if (expectedHex !== String(got.sha256 || '').toLowerCase()) {
              throw new Error('runtime: integrity mismatch — sha256 sidecar rejected');
            }
            integ.verified = true;
            integ.reason = 'sha256 sidecar verified';
          }
        } catch (sumErr) {
          if (String(sumErr && sumErr.message).includes('integrity mismatch')) throw sumErr;
          if (sumErr && sumErr.code === 'CHECKSUM_FETCH') {
            checksumFetchError = String(sumErr.message).replace(/^runtime: /, '');
            integ.reason = checksumFetchError;
            emit({ id, phase: 'verify', pct: 0, message: checksumFetchError });
          }
        }
      }
      // got.gcsMd5Verified (the server's own MD5 of the same response) is deliberately NOT a pass: whoever can swap
      // the bytes can swap that header. Without a pinned sha256 / sha512, a publisher-checked signature is required.
      if (integ.verified) emit({ id, phase: 'verify', pct: 100, message: integ.reason || 'sha512 verified' });
      else emit({ id, phase: 'verify', pct: 100, message: integ.reason });

      emit({ id, phase: 'extract', pct: 0, message: 'Unpacking ' + version });
      const stage = path.join(work, 'stage');
      await fsp.mkdir(stage, { recursive: true });
      let pkgRoot = artifact;
      if (m.kind === 'tgz') pkgRoot = await extractTgz(artifact, path.join(work, 'unpacked'));
      else if (m.kind === 'zip') pkgRoot = await extractZip(artifact, path.join(work, 'unpacked'));
      await d.stage(pkgRoot, stage, ctx);

      const bin = d.binPath(stage, platform);
      if (!fs.existsSync(bin)) throw new Error('runtime: the archive did not contain ' + bin);

      if (!integ.verified && platform !== 'darwin' && Array.isArray(d.vendorOrigins) && got && got.gcsMd5Verified
        && d.vendorOrigins.some((o) => String(got.finalUrl || '').startsWith(o))) {
        // Only the vendor can write to its own bucket path; HTTPS + its MD5 is the strongest proof it publishes.
        const sig0 = platform === 'win32' ? await verifyOsSignature(run, platform, bin, { teamId: d.expectedTeamId, publisher: d.expectedPublisher }) : { ok: false };
        integ.verified = true;
        integ.reason = sig0.ok ? 'OS signature verified' : 'served by the vendor over HTTPS (MD5 matched)';
      }
      if (!integ.verified) {
        const sig = await verifyOsSignature(run, platform, bin, { teamId: d.expectedTeamId, publisher: d.expectedPublisher });
        if (sig.ok) {
          integ.verified = true;
          integ.reason = 'OS signature verified';
        } else if (!net.insecure) {
          // A checksum that exists but could not be fetched is never reported as "no pinned checksum".
          throw new Error('runtime: refusing to execute unverified ' + d.label + ' binary (' + (checksumFetchError || 'no pinned checksum') + ' and ' + (sig.reason || 'no valid publisher signature') + ')');
        }
      }

      emit({ id, phase: 'verify-bin', pct: 0, message: 'Smoke-testing the new binary' });
      // Gemini and Kimi are scripts for Node. On a computer without it they cannot be tried yet: their checksum has been
      // checked above, and Node comes with the first turn that uses them (cli-runner.js).
      const probe = require('./parts').lacks(bin) ? { ok: true, code: 0, out: version, err: '' } : await run(bin, d.versionArgs, { timeout: 30000 });
      // The downloaded version, when the CLI prints it anywhere, is the truth.
      let reported = `${probe.out || ''}\n${probe.err || ''}`.includes(version) ? version : (parseVersion(probe.out) || parseVersion(probe.err));
      // Owner's Windows 11, 7 Dec 2026: Gemini CLI and Kimi Code CLI ran (exit 0) through their .cmd launcher but
      // printed no version Akron could read, only Node's DEP0180 warning, so "Update all" failed every time. A
      // download that passed its checksum and starts cleanly runs: record the version that was downloaded.
      if (!reported && probe.ok && probe.code === 0) reported = version;
      if (!probe.ok || !reported) {
        // A silent failure here means a broken artifact or an unusable platform
        // build; a short, quotable reason beats a silently stale runtime.
        const bits = [];
        if (probe.code != null) bits.push('exit=' + probe.code);
        if (probe.signal) bits.push('signal=' + probe.signal);
        const said = String(probe.err || probe.out || probe.msg || '').trim().split('\n')[0];
        bits.push(said ? said.slice(0, 120) : 'no version in output');
        try { bits.push('size=' + (await fsp.stat(bin)).size); } catch (_) { /* ignore */ }
        throw new Error('runtime: the new ' + d.label + ' binary does not run (' + bits.join(', ') + ')');
      }

      await fsp.writeFile(path.join(stage, 'VERSION'), reported + '\n');
      await fsp.writeFile(path.join(stage, 'META.json'), JSON.stringify({
        id,
        version: reported,
        artifactVersion: m.artifactVersion || m.version,
        source: m.url,
        integrity: m.integrity || '',
        sha256: got.sha256,
        size: got.size,
        installedAt: new Date().toISOString(),
      }, null, 2));

      const versionsDir = path.join(root, id);
      await fsp.mkdir(versionsDir, { recursive: true });
      const finalDir = path.join(versionsDir, reported);
      await swapInVersion(id, versionsDir, finalDir, stage, reported);
      if (startFirst === firstStart && !/\.(?:cmd|bat)$/i.test(bin)) noteStarted(d.binPath(finalDir, platform)); // the smoke test was its first start

      await prune(id, reported);
      await saveState({ updated: { ...(await loadState()).updated, [id]: { version: reported, at: Date.now() } } });
      emit({ id, phase: 'done', pct: 100, message: d.label + ' ' + reported + ' installed', version: reported });
      return { ok: true, version: reported, previous: current.version || '', integrity: integ.verified, sha256: got.sha256 };
    } catch (e) {
      emit({ id, phase: 'error', pct: 0, message: String(e && e.message || e) });
      throw e;
    } finally {
      await removeIfExists(work);
    }
  }

  /**
   * Startup clean-up (owner's Windows 11 report, 9 Dec 2026: 4.4 GB of AI tools).
   * For every tool keep the version in use; keep the previous one for rollback
   * only while the current one is younger than ROLLBACK_DAYS. Folders a running
   * CLI still holds open on Windows are simply tried again next startup.
   */
  async function pruneAll({ now = Date.now(), rollbackDays = ROLLBACK_DAYS } = {}) {
    const removed = [];
    for (const d of DESCRIPTORS) {
      const cur = await currentLink(d.id).catch(() => '');
      if (!cur || busy.has(d.id)) continue; // an update cleans up after itself, and still needs what it put aside
      const keep = path.basename(cur);
      let curAge = 0;
      try { curAge = now - (await fsp.stat(cur)).mtimeMs; } catch (_) {}
      const before = await versionDirs(d.id);
      await prune(d.id, keep, { dropRollback: curAge > rollbackDays * 86400000 });
      const after = new Set(await versionDirs(d.id));
      for (const v of before) if (!after.has(v)) removed.push(d.id + '/' + v);
    }
    // Half-finished downloads a failed update left behind (the VM had three for Grok, 12 Dec).
    if (await clearStaleWork(root, { now, busyIds: [...busy.keys()] }) > 0) removed.push('.tmp');
    return removed;
  }

  async function versionDirs(id) {
    try {
      return (await fsp.readdir(path.join(root, id), { withFileTypes: true }))
        .filter((e) => e.isDirectory() && isVersionDir(e.name)).map((e) => e.name);
    } catch (_) { return []; }
  }

  async function prune(id, keep, { dropRollback = false } = {}) {
    const dir = path.join(root, id);
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    const versions = [];
    for (const e of entries) {
      if (!e.isDirectory() || e.name === '.tmp') continue;
      // Counted as a version, and the newest of them since files in it had just been deleted, it drove out the one to go back to (Windows, 1 Jan 2027).
      if (isOldDir(e.name)) { await removeIfExists(path.join(dir, e.name)); continue; }
      if (!isVersionDir(e.name)) continue;
      try {
        const st = await fsp.stat(path.join(dir, e.name));
        versions.push({ name: e.name, at: st.mtimeMs });
      } catch (_) { /* ignore */ }
    }
    versions.sort((a, b) => b.at - a.at);
    const stale = versions.filter((v) => v.name !== keep).slice(dropRollback ? 0 : KEEP_VERSIONS - 1);
    for (const v of stale) await removeIfExists(path.join(dir, v.name));
  }

  async function rollback(id) {
    // Only a known runtime id names a folder here (5 Dec 2026 audit: the IPC id was joined unchecked, so
    // `..` or `../x` repointed folders outside ~/.autobot/runtimes).
    if (typeof id !== 'string' || !DESCRIPTORS.some((x) => x.id === id)) return { ok: false, error: 'unknown runtime ' + String(id).slice(0, 60) };
    const dir = path.join(root, id);
    if (path.dirname(dir) !== root) return { ok: false, error: 'unknown runtime ' + id };
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return { ok: false, error: 'nothing to roll back to' }; }
    if (busy.has(id)) return { ok: false, error: 'busy: ' + id + ' is installing or updating; try again when it finishes' };
    const versions = [];
    for (const e of entries) {
      if (e.isDirectory() && isVersionDir(e.name)) versions.push({ name: e.name });
    }
    const cur = await currentLink(id);
    const curName = cur ? path.basename(cur) : '';
    // The highest version below the current one (never "newest folder", which toggles between two).
    const below = versions
      .filter((v) => v.name !== curName && (!curName || compareVersions(v.name, curName) < 0))
      .sort((a, b) => compareVersions(b.name, a.name));
    const prev = below[0];
    if (!prev) return { ok: false, error: 'no previous version on disk' };
    // Auto-update must not reinstall the version the user just left.
    if (curName) await saveState({ pinned: { ...((await loadState()).pinned || {}), [id]: curName } });
    await pointCurrent(dir, prev.name);
    const after = await resolve(id);
    return { ok: true, version: after.version };
  }

  // -- status --------------------------------------------------------------

  async function status(id, opts) {
    const d = descriptor(id);
    const force = !!(opts && opts.force);
    const s = await loadState();
    const runtime = await resolve(id);
    let version = runtime.version;
    if (!version && runtime.source === 'system') version = await systemVersion(runtime);
    let latest = '';
    let error = '';
    try { latest = (await meta(id, force)).version; } catch (e) { error = String(e && e.message || e); }
    // Only a newer release is an update: an installed copy newer than the registry's latest is never "downgraded".
    const updateAvailable = !!(latest && version && compareVersions(latest, version) > 0);
    let versionCount = 0;
    try {
      const ents = await fsp.readdir(path.join(root, id), { withFileTypes: true });
      versionCount = ents.filter((e) => e.isDirectory() && isVersionDir(e.name)).length;
    } catch (_) {}
    return {
      id,
      label: d.label,
      vendor: d.vendor,
      bin: d.bin,
      binPath: runtime.bin || '', // the resolved binary (item 63: the Terminal surface runs this one, not whatever PATH finds)
      version,
      latest,
      source: runtime.source,
      updateAvailable,
      outdated: updateAvailable,
      hasRollback: runtime.source === 'installed' && versionCount >= 2,
      onDemand: await isOnDemand(id),
      approxMB: APPROX_MB[id] || 0,
      installFrom: installSourceOf(id),
      autoUpdate: s.autoUpdate !== false,
      busy: !!busy.get(id),
      error,
      checkedAt: metaCache.get(id) ? metaCache.get(id).at : 0,
      lastInstalled: (s.updated || {})[id] || null,
    };
  }

  /** Copy one bundled runtime into the writable runtimes folder (when missing or older). */
  async function hydrateOne(d) {
    const srcDir = path.join(bundledDir, d.id);
    const srcBin = d.binPath(srcDir, platform);
    if (!fs.existsSync(srcBin)) return null;
    const ver = sanitizeVersion(await readVersionFile(srcDir)) || '0.0.0';
    // Hydrate on first launch, and again when this Akron bundles a newer CLI
    // than the one in the runtimes folder (e.g. after an app update).
    const cur = await currentLink(d.id);
    if (cur && compareVersions(ver, await readVersionFile(cur)) <= 0) return null;
    const versionsDir = path.join(root, d.id);
    const finalDir = path.join(versionsDir, ver);
    await fsp.mkdir(versionsDir, { recursive: true });
    await removeIfExists(finalDir);
    await fsp.cp(srcDir, finalDir, { recursive: true, dereference: false, force: true });
    const dstBin = d.binPath(finalDir, platform);
    if (platform !== 'win32' && fs.existsSync(dstBin)) {
      try { await fsp.chmod(dstBin, 0o755); } catch (_) {}
    }
    await fsp.writeFile(path.join(finalDir, 'VERSION'), ver + '\n');
    await pointCurrent(versionsDir, ver);
    return { id: d.id, version: ver };
  }

  /**
   * Hydrate any bundled runtime into writable `<userData>/runtimes/<id>/current`
   * on first launch so initial versions stay rollbackable and Resources stay read-only.
   */
  async function hydrateBundled() {
    const hydrated = [];
    if (startFirst) for (const d of DESCRIPTORS) pathRound.add(d.id);
    if (!bundledDir || !fs.existsSync(bundledDir)) return { ok: true, hydrated };
    for (const d of DESCRIPTORS) {
      try { const h = await hydrateOne(d); if (h) hydrated.push(h); } catch (_) {}
    }
    return { ok: true, hydrated };
  }

  async function list(opts) {
    const out = [];
    for (const d of DESCRIPTORS) {
      try {
        out.push(await status(d.id, opts));
      } catch (e) {
        out.push({ id: d.id, label: d.label, vendor: d.vendor, bin: '', version: '', latest: '', source: 'missing', updateAvailable: false, busy: !!busy.get(d.id), error: String(e && e.message || e), autoUpdate: true });
      }
    }
    return out;
  }

  async function checkAll(opts) {
    await saveState({ lastCheck: Date.now() });
    const rows = await list(opts);
    const updates = rows.filter((r) => r.updateAvailable).map((r) => ({ id: r.id, version: r.latest, from: r.version }));
    return { ok: true, runtimes: rows, updates };
  }

  /**
   * Install every available update. Runs sequentially so a 400 MB download does
   * not compete with the other two. A failure on one runtime never stops the rest.
   */
  async function updateAll() {
    const rows = await list();
    const results = [];
    for (const r of rows) {
      // A runtime that is not installed at all (a package built without it,
      // a deleted folder) is installed now, not left as "missing".
      const missing = r.source === 'missing' || (!r.bin && !r.version);
      // On-demand runtimes (Cursor Agent, ~624 MB) are installed only when the
      // user signs in or first uses them; once Akron has installed one it
      // updates as usual (a system install keeps its own updater).
      // A light build (items 70 and 80) treats every CLI it left out the same way.
      if ((await isOnDemand(r.id)) && r.source !== 'installed') continue;
      if (!r.updateAvailable && !missing) continue;
      // Rolled back from this exact version: stay put until a newer one ships.
      const pin = ((await loadState()).pinned || {})[r.id];
      if (!missing && pin && r.latest && compareVersions(String(r.latest), String(pin)) <= 0) continue;
      try {
        results.push({ id: r.id, installedMissing: missing, ...(await install(r.id, r.latest || undefined)) });
      } catch (e) {
        results.push({ id: r.id, ok: false, error: String(e && e.message || e) });
      }
    }
    // Every CLI that did not update is named, with its reason: "done" after nothing updated
    // left the owner guessing (7 Dec 2026, Windows).
    const failed = results.filter((x) => x && x.ok === false);
    const after = await list();
    const still = after.filter((r) => r.updateAvailable && results.some((x) => x && x.id === r.id && x.ok !== false));
    const label = (id) => { try { return descriptor(id).label; } catch (_) { return id; } };
    const errs = [...failed.map((x) => `${label(x.id)}: ${String(x.error || 'failed').split('\n')[0].slice(0, 200)}`), ...still.map((r) => `${r.label}: still ${r.version} after the update (latest ${r.latest})`)];
    return errs.length ? { ok: false, error: errs.join('; '), results, runtimes: after } : { ok: true, results, runtimes: after };
  }

  /** PATH additions for child processes: self-updated dirs, then bundled dirs. */
  async function envPath() {
    const dirs = [];
    for (const d of DESCRIPTORS) {
      const r = await resolve(d.id);
      if (r.bin) dirs.push(path.dirname(r.bin));
    }
    return dirs.join(path.delimiter);
  }

  /** Exported so the Bash tool can append the same dirs after the login shell's PATH. */
  async function shellPathSuffix() {
    const dirs = [];
    for (const d of DESCRIPTORS) {
      const r = await resolve(d.id);
      if (r.bin) dirs.push(path.dirname(r.bin));
    }
    return dirs.join(':');
  }

  return {
    DESCRIPTORS,
    resolve: resolveToStart,
    hydrateBundled,
    pruneAll,
    status,
    list,
    checkAll,
    updateAll,
    install,
    rollback,
    envPath,
    shellPathSuffix,
    loadState,
    saveState,
    setAutoUpdate: (on) => saveState({ autoUpdate: !!on }),
    isOnDemand,
    lightBuild: async () => (await onDemandSet()).size > 0,
    _paths: { root, bundledDir },
  };
}

module.exports = { compareVersions,
  moveDir,
  verifyOsSignature,
  assertFinalUrl,
  clearStaleWork,
  createFetchKit,
  createRuntimes,
  DESCRIPTORS,
  platformSuffix,
  vendorTriple,
  agyPlatformKey,
  parseVersion,
  lowerPriority,
  execFileOffThread,
  firstStart,
  sanitizeVersion,
  assertHttps,
  ALLOWED_HOSTS,
  APPROX_MB,
  INSTALL_SOURCE,
  installSourceOf,
  isOfflineError,
  installFailureMessage,
  ON_DEMAND_FILE,
  readOnDemandManifest,
  which,
};
