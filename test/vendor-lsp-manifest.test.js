require('./helpers/seal-home');
'use strict';
// scripts/vendor-lsp.js: the native language-server manifest (shape, per-platform
// selection, published checksums only), the skip rules, checksum-before-extract,
// and that loading the script touches no network. Nothing here downloads.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');

const SCRIPT = path.join(__dirname, '..', 'scripts', 'vendor-lsp.js');
const IS_WIN = process.platform === 'win32';

// Load the script with network and child processes trapped: requiring it must use neither.
function loadQuiet() {
  const https = require('https');
  const http = require('http');
  const cp = require('child_process');
  const calls = [];
  const saved = { hg: https.get, hr: https.request, g: http.get, r: http.request, ef: cp.execFileSync, es: cp.execSync, sp: cp.spawn, sps: cp.spawnSync };
  const trap = (name) => (...a) => { calls.push(name); throw new Error(`${name} called while loading`); };
  https.get = trap('https.get'); https.request = trap('https.request');
  http.get = trap('http.get'); http.request = trap('http.request');
  cp.execFileSync = trap('execFileSync'); cp.execSync = trap('execSync'); cp.spawn = trap('spawn'); cp.spawnSync = trap('spawnSync');
  try {
    delete require.cache[require.resolve(SCRIPT)];
    return { mod: require(SCRIPT), calls };
  } finally {
    https.get = saved.hg; https.request = saved.hr; http.get = saved.g; http.request = saved.r;
    cp.execFileSync = saved.ef; cp.execSync = saved.es; cp.spawn = saved.sp; cp.spawnSync = saved.sps;
  }
}

const { mod: V, calls: loadCalls } = loadQuiet();

test('requiring the script downloads and runs nothing', () => {
  assert.deepEqual(loadCalls, []);
  for (const k of ['PKGS', 'BINS', 'OUT', 'check']) assert.ok(k in V, k);
  assert.equal(typeof V.check, 'function');
});

test('npm set keeps the old servers and adds bash and yaml with their bins', () => {
  for (const p of ['typescript-language-server', 'typescript', 'pyright', 'vscode-langservers-extracted', 'bash-language-server', 'yaml-language-server']) {
    assert.match(V.PKGS[p] || '', /^\d+\.\d+\.\d+$/, `${p} pinned to an exact version`);
  }
  for (const [bin, pkg] of Object.entries(V.BINS)) assert.ok(V.PKGS[pkg], `${bin} comes from a pinned package`);
  for (const b of ['bash-language-server', 'yaml-language-server']) assert.ok(V.BINS[b], b);
});

test('a server whose licence forbids passing it on is neither packed nor a part, and comes from npm when a file needs it', () => {
  const ROOT = path.join(__dirname, '..');
  const { findServerById } = require('../electron/ide/lsp-registry');
  const parts = require('../electron/parts');
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron', 'parts.json'), 'utf8')).parts;
  assert.deepEqual(V.NOT_OURS, ['intelephense']);
  for (const name of V.NOT_OURS) {
    assert.ok(!V.PKGS[name] && !Object.values(V.BINS).includes(name), name);
    assert.equal(parts.idOfServer(name), '', `${name} is no part`);
    assert.ok(!JSON.stringify([list, require('../scripts/parts/pack').SERVERS]).includes(name));
  }
  const php = findServerById('intelephense');
  assert.deepEqual(php.installCmd, { kind: 'npm', packages: ['intelephense'] });
  assert.match(fs.readFileSync(path.join(ROOT, 'src', 'ide', 'lspClient.js'), 'utf8'), /res\.missing\.installable && res\.missing\.serverId && a\.ideLspInstall/, 'the editor installs it by itself');
});

test('no skill in the package has a licence that forbids passing it on', () => {
  const dir = path.join(__dirname, '..', 'resources', 'skills');
  for (const d of fs.readdirSync(dir)) {
    const own = path.join(dir, d);
    if (!fs.statSync(own).isDirectory()) continue;
    assert.doesNotMatch(fs.readFileSync(path.join(own, 'SKILL.md'), 'utf8').slice(0, 1500), /^license:.*proprietary/im, d);
    for (const f of fs.readdirSync(own).filter((n) => /^(licen[cs]e|notice|copying)/i.test(n))) {
      assert.doesNotMatch(fs.readFileSync(path.join(own, f), 'utf8').slice(0, 3000), /all rights reserved|may not:|retain copies/i, `${d}/${f}`);
    }
  }
});

test('every native entry is well formed', () => {
  const names = new Set();
  assert.deepEqual(V.PLATFORM_KEYS, ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64']);
  for (const e of V.NATIVE) {
    assert.ok(e.name && !names.has(e.name), 'unique name');
    names.add(e.name);
    assert.ok(e.version, `${e.name} version`);
    assert.ok(e.bin, `${e.name} bin`);
    assert.ok(!!e.assets !== !!e.toolchain, `${e.name}: archives or a toolchain, not both`);
    if (e.toolchain) {
      assert.ok(['go', 'dotnet', 'gem'].includes(e.toolchain.tool), e.name);
      assert.ok(e.toolchain.hint.includes(e.toolchain.tool), `${e.name} has an install hint`);
      continue;
    }
    for (const [key, a] of Object.entries(e.assets)) {
      assert.ok(V.PLATFORM_KEYS.includes(key), `${e.name}: valid platform key ${key}`);
      assert.match(a.url, /^https:\/\//, `${e.name} ${key} url`);
      assert.ok(a.url.includes(e.version), `${e.name} ${key}: url names the pinned version`);
      assert.ok(a.sha256 === null || /^[0-9a-f]{64}$/.test(a.sha256), `${e.name} ${key}: sha256 null or 64 hex`);
      assert.ok(['gz', 'zip', 'tar.gz'].includes(a.archive), `${e.name} ${key} archive type`);
      assert.ok(typeof a.binDir === 'string' && !path.isAbsolute(a.binDir) && !a.binDir.split('/').includes('..'), `${e.name} ${key} binDir stays inside`);
    }
  }
  for (const n of ['gopls', 'rust-analyzer', 'clangd', 'jdtls', 'csharp-ls', 'ruby-lsp']) assert.ok(names.has(n), n);
  // gopls has no prebuilt release: it must be a Go toolchain build.
  assert.equal(V.NATIVE.find((e) => e.name === 'gopls').toolchain.tool, 'go');
});

test('platform selection picks the right asset, and leaves out what has no build', () => {
  const linuxArm = V.nativeEntriesFor('linux', 'arm64');
  const byName = (list, n) => list.find((e) => e.name === n);
  assert.match(byName(linuxArm, 'rust-analyzer').url, /aarch64-unknown-linux-gnu\.gz$/);
  assert.equal(byName(linuxArm, 'clangd'), undefined, 'clangd ships no Linux arm64 build');
  const win = V.nativeEntriesFor('win32', 'x64');
  assert.equal(byName(win, 'rust-analyzer').archive, 'zip');
  assert.equal(byName(win, 'rust-analyzer').binDir, 'bin/rust-analyzer');
  assert.equal(byName(win, 'clangd').binDir, 'bin/clangd/clangd_' + byName(win, 'clangd').version + '/bin');
  assert.equal(byName(V.nativeEntriesFor('darwin', 'arm64'), 'jdtls').binDir, 'bin/jdtls/bin');
  assert.equal(byName(V.nativeEntriesFor('darwin', 'arm64'), 'gopls').kind, 'toolchain');
  assert.deepEqual(V.nativeEntriesFor('freebsd', 'x64').map((e) => e.kind), ['toolchain', 'toolchain', 'toolchain'], 'only toolchain builds on unknown platforms');
  assert.equal(V.platformKey('linux', 'x64'), 'linux-x64');
});

test('checksum verification', () => {
  const buf = Buffer.from('akron');
  const hash = crypto.createHash('sha256').update(buf).digest('hex');
  assert.equal(V.verifySha256(buf, hash), true);
  assert.equal(V.verifySha256(buf, hash.toUpperCase()), true);
  assert.equal(V.verifySha256(Buffer.from('akron!'), hash), false);
  assert.equal(V.verifySha256(buf, null), false, 'no hash never verifies');
  assert.equal(V.verifySha256(buf, 'abc'), false);
});

test('plan: skips missing toolchains, cross-only limits, unverified entries and missing builds', () => {
  const none = V.planInstall({ platform: 'linux', arch: 'arm64', hostPlatform: 'linux', hostArch: 'arm64', hasTool: () => false });
  const skipped = Object.fromEntries(none.skip.map((s) => [s.name, s.reason]));
  assert.match(skipped.gopls, /needs go on PATH.*go install golang\.org\/x\/tools\/gopls@/);
  assert.match(skipped['csharp-ls'], /needs dotnet/);
  assert.match(skipped['ruby-lsp'], /needs gem/);
  assert.match(skipped.clangd, /no prebuilt release for linux-arm64/);
  assert.deepEqual(none.install.map((e) => e.name).sort(), ['jdtls', 'rust-analyzer']);

  const all = () => true;
  const verifiedOnly = V.planInstall({ platform: 'darwin', arch: 'arm64', hostPlatform: 'darwin', hostArch: 'arm64', hasTool: all });
  assert.deepEqual(verifiedOnly.install.map((e) => e.name).sort(), ['clangd', 'gopls', 'jdtls', 'rust-analyzer']);
  assert.match(verifiedOnly.skip.find((s) => s.name === 'csharp-ls').reason, /--allow-unverified/);
  const loose = V.planInstall({ platform: 'darwin', arch: 'arm64', hostPlatform: 'darwin', hostArch: 'arm64', hasTool: all, allowUnverified: true });
  assert.equal(loose.install.length, 6);

  // Cross-building for Windows from a Mac: gopls cross-compiles, dotnet/gem tools do not.
  const cross = V.planInstall({ platform: 'win32', arch: 'x64', hostPlatform: 'darwin', hostArch: 'arm64', hasTool: all, allowUnverified: true });
  assert.ok(cross.install.some((e) => e.name === 'gopls'));
  assert.match(cross.skip.find((s) => s.name === 'ruby-lsp').reason, /only for this machine/);

  const only = V.planInstall({ platform: 'linux', arch: 'x64', hasTool: all, only: ['clangd'] });
  assert.deepEqual(only.install.map((e) => e.name), ['clangd']);
  assert.equal(only.skip.length, 0);
});

test('an archive entry with no checksum is refused unless --allow-unverified', () => {
  const orig = V.NATIVE.find((e) => e.name === 'rust-analyzer').assets['linux-x64'].sha256;
  V.NATIVE.find((e) => e.name === 'rust-analyzer').assets['linux-x64'].sha256 = null;
  try {
    const p = V.planInstall({ platform: 'linux', arch: 'x64', hasTool: () => false });
    assert.match(p.skip.find((s) => s.name === 'rust-analyzer').reason, /no published sha256/);
    const q = V.planInstall({ platform: 'linux', arch: 'x64', hasTool: () => false, allowUnverified: true });
    assert.ok(q.install.some((e) => e.name === 'rust-analyzer'));
  } finally {
    V.NATIVE.find((e) => e.name === 'rust-analyzer').assets['linux-x64'].sha256 = orig;
  }
});

test('parseArgs', () => {
  const a = V.parseArgs(['--platform', 'win32', '--arch=x64', '--allow-unverified', '--only', 'clangd,gopls']);
  assert.equal(a.platform, 'win32');
  assert.equal(a.arch, 'x64');
  assert.equal(a.allowUnverified, true);
  assert.deepEqual(a.only, ['clangd', 'gopls']);
  assert.equal(V.parseArgs(['--check']).check, true);
  assert.equal(V.parseArgs([]).platform, process.platform);
});

test('install checks the sha256 before extracting, offline via an injected download', { skip: IS_WIN ? 'gz path is the macOS/Linux layout' : false }, async () => {
  const out = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-vendor-lsp-')));
  try {
    const gz = zlib.gzipSync(Buffer.from('#!/bin/sh\necho ok\n'));
    const sha256 = crypto.createHash('sha256').update(gz).digest('hex');
    const entry = { name: 'fake-ls', version: '1.0.0', bin: 'fake-ls', kind: 'archive', dir: 'bin/fake-ls', binDir: 'bin/fake-ls', url: 'https://example.invalid/fake-ls.gz', sha256, archive: 'gz' };
    const fakeDownload = async (url, dest) => { fs.writeFileSync(dest, gz); };
    const rec = await V.installEntry(entry, { outDir: out, download: fakeDownload, platform: process.platform });
    const bin = path.join(out, 'bin', 'fake-ls', 'fake-ls');
    assert.equal(fs.readFileSync(bin, 'utf8'), '#!/bin/sh\necho ok\n');
    assert.ok(fs.statSync(bin).mode & 0o100, 'executable');
    assert.equal(rec.verified, true);
    assert.equal(rec.binDir, 'bin/fake-ls');

    // Tampered download: nothing extracted, the earlier install is left alone.
    const bad = { ...entry, dir: 'bin/bad-ls', binDir: 'bin/bad-ls', name: 'bad-ls', bin: 'bad-ls' };
    await assert.rejects(V.installEntry(bad, { outDir: out, download: async (u, d) => fs.writeFileSync(d, Buffer.from('evil')) }), /sha256 mismatch/);
    assert.equal(fs.existsSync(path.join(out, 'bin', 'bad-ls')), false);
    assert.equal(fs.existsSync(path.join(out, 'bin', 'bad-ls.tmp')), false);

    // No checksum: refused before downloading.
    let fetched = false;
    await assert.rejects(V.installEntry({ ...bad, sha256: null }, { outDir: out, download: async () => { fetched = true; } }), /no published sha256/);
    assert.equal(fetched, false);

    // checkNative reads manifest-installed.json and notices a missing binary.
    fs.writeFileSync(path.join(out, V.MANIFEST_INSTALLED), JSON.stringify({ platform: process.platform, arch: process.arch, native: [rec] }));
    assert.deepEqual(V.checkNative(out), []);
    fs.rmSync(bin);
    assert.match(V.checkNative(out)[0], /fake-ls/);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('the IDE finds a shipped native server through manifest-installed.json', () => {
  const registry = require('../electron/ide/lsp-registry');
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-native-ls-')));
  const prev = process.env.AKRON_BUNDLED_LSP_ROOT;
  try {
    const bundle = path.join(root, 'bundle');
    process.env.AKRON_BUNDLED_LSP_ROOT = bundle;
    const binDir = path.join(bundle, 'bin', 'clangd', 'clangd_23.1.0', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const exe = path.join(binDir, IS_WIN ? 'clangd.exe' : 'clangd');
    fs.writeFileSync(exe, '');
    if (!IS_WIN) fs.chmodSync(exe, 0o755);
    fs.writeFileSync(path.join(bundle, 'manifest-installed.json'), JSON.stringify({ native: [
      { name: 'clangd', binDir: 'bin/clangd/clangd_23.1.0/bin', bin: 'clangd' },
      { name: 'evil', binDir: '../../outside', bin: 'x' },
    ] }));
    assert.deepEqual(registry.bundledNativeBinDirs(), [binDir], 'paths outside the bundle are ignored');
    const opts = { env: { PATH: path.join(root, 'empty') }, lspRoot: path.join(root, 'lsp'), wellKnown: false };
    const r = registry.resolveServer('cpp', path.join(root, 'ws'), opts);
    assert.equal(r.server && r.server.id, 'clangd');
    assert.equal(r.binPath, exe);
    assert.equal(registry.resolveServer('cpp', path.join(root, 'ws'), { ...opts, bundled: false }).server, null);
  } finally {
    if (prev === undefined) delete process.env.AKRON_BUNDLED_LSP_ROOT; else process.env.AKRON_BUNDLED_LSP_ROOT = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
