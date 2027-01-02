#!/usr/bin/env node
'use strict';
// Ships language servers inside the app, under resources/lsp-servers (npm comes
// with the bundled Node, scripts/vendor-node.js).
//
// Before 1.7.17 these were installed on first use with the computer's own npm,
// and launched through a `#!/usr/bin/env node` script. A new Mac or Windows PC
// has neither Node nor npm, so the IDE said "No Pyright found" and the install
// button failed. Bundled, they start at once, offline, on the bundled Node;
// and npm installs any other npm-based server the same way.
//
// Two sets:
//   1. npm servers (PKGS), one `npm install` into vendor/lsp-servers.
//   2. native servers (NATIVE), per platform-arch: a release archive whose
//      published sha256 is checked before anything is extracted, or a
//      toolchain build (go / dotnet / gem) when that tool is on PATH. They land
//      in vendor/lsp-servers/bin/<name>/, and manifest-installed.json records
//      where each binary is, for electron/ide/lsp-registry.js.
// A native server that has no build for this platform, fails to download, or
// needs a missing toolchain is skipped with a warning (exit 0): the IDE still
// offers its normal install for it. An entry with no trustworthy checksum is
// never installed unless `--allow-unverified` is given; no hash is invented.
//
// Versions are pinned (all at least two weeks old when chosen). The npm
// servers run on the bundled Node 22 (or the user's own Node, >= 20).
//
// Flags: --check (verify only), --platform <p> --arch <a> (target, default this
// machine), --allow-unverified, --with-native (or AKRON_LSP_NATIVE=1), --only <name,name>.
//
// Native servers (rust-analyzer, clangd, jdtls, gopls…) add ~250 MB per platform, so they are NOT
// bundled by default (light builds, items 70/79/80; installer size budget): the IDE installs them
// with one click on first use (lsp-registry installCmd). --with-native bundles them anyway.
// --skip-native is still accepted (it is the default).

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'vendor', 'lsp-servers');
const MANIFEST_INSTALLED = 'manifest-installed.json';
const PKGS = {
  'typescript-language-server': '5.3.0',
  typescript: '5.9.3',
  pyright: '1.1.414',
  'vscode-langservers-extracted': '4.10.0',
  'bash-language-server': '5.8.1', // engines node >= 20
  'yaml-language-server': '1.25.0', // 2.x needs node >= 22.13; the user's own Node may be 20
};
// Packages whose licence forbids passing them on: never in the app or its parts. The app gets Intelephense (PHP) from npm
// when the first PHP file is opened (src/ide/lspClient.js).
const NOT_OURS = ['intelephense'];
// The commands the IDE looks for, and the package that must provide each.
const BINS = {
  'typescript-language-server': 'typescript-language-server',
  'pyright-langserver': 'pyright',
  'vscode-html-language-server': 'vscode-langservers-extracted',
  'vscode-css-language-server': 'vscode-langservers-extracted',
  'vscode-json-language-server': 'vscode-langservers-extracted',
  'bash-language-server': 'bash-language-server',
  'yaml-language-server': 'yaml-language-server',
};

const PLATFORM_KEYS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win32-x64'];

// sha256 values are the ones the publisher states: GitHub's per-asset digest
// (release API `digest` field) for rust-analyzer and clangd, the .sha256 file
// next to the Eclipse tarball for jdtls. Never computed here from a download.
const RA = '2026-11-23';
const RA_URL = (f) => `https://github.com/rust-lang/rust-analyzer/releases/download/${RA}/${f}`;
const CLANGD = '23.1.0';
const CLANGD_URL = (f) => `https://github.com/clangd/clangd/releases/download/${CLANGD}/${f}`;
const JDTLS = '1.63.0';
const JDTLS_ASSET = {
  url: `https://download.eclipse.org/jdtls/milestones/${JDTLS}/jdt-language-server-${JDTLS}-202610191322.tar.gz`,
  sha256: 'b1f2abe0b3cccb462cf64fb4a5587c7d09df60cf8be7748b152cbd89d018bdc4',
  archive: 'tar.gz',
  binDir: 'bin',
};
const GOPLS = 'v0.24.0';

const NATIVE = [
  {
    name: 'rust-analyzer', version: RA, bin: 'rust-analyzer',
    assets: {
      'darwin-arm64': { url: RA_URL('rust-analyzer-aarch64-apple-darwin.gz'), sha256: '9d996784c9bc811642edd9d993c8c85e12c7111463a8e426d5e74c27da1bc0a5', archive: 'gz', binDir: '.' },
      'darwin-x64': { url: RA_URL('rust-analyzer-x86_64-apple-darwin.gz'), sha256: '4673e51749f937567b77813ef12621b6e11e6ba9c1b591c58f8a98fbbc9f5bac', archive: 'gz', binDir: '.' },
      'linux-x64': { url: RA_URL('rust-analyzer-x86_64-unknown-linux-gnu.gz'), sha256: '99748126069cc1360e2729e45ae7b563a2b885def41c0d600de8e5977a7adf13', archive: 'gz', binDir: '.' },
      'linux-arm64': { url: RA_URL('rust-analyzer-aarch64-unknown-linux-gnu.gz'), sha256: 'cf7e9c2cd34540da92473d47f0866c9515425da01116e7aaca988c9b19408285', archive: 'gz', binDir: '.' },
      'win32-x64': { url: RA_URL('rust-analyzer-x86_64-pc-windows-msvc.zip'), sha256: '6d0c3835155bb1fbee9d93d1eca4270251e08cb9a4621dbcadaf7450a6a4add2', archive: 'zip', binDir: '.' },
    },
    notes: 'Needs a Rust toolchain (cargo) in the project to be useful.',
  },
  {
    // The mac zip is a universal (x86_64 + arm64) build; there is no Linux arm64 build.
    name: 'clangd', version: CLANGD, bin: 'clangd',
    assets: {
      'darwin-arm64': { url: CLANGD_URL(`clangd-mac-${CLANGD}.zip`), sha256: '1082e6638223b785ca2daf0939f13afcd0bb95c84ee9a4bbaff4745365159253', archive: 'zip', binDir: `clangd_${CLANGD}/bin` },
      'darwin-x64': { url: CLANGD_URL(`clangd-mac-${CLANGD}.zip`), sha256: '1082e6638223b785ca2daf0939f13afcd0bb95c84ee9a4bbaff4745365159253', archive: 'zip', binDir: `clangd_${CLANGD}/bin` },
      'linux-x64': { url: CLANGD_URL(`clangd-linux-${CLANGD}.zip`), sha256: 'e53b1a96196095faedb7642cf64964f7fb9ad4a0c1f00dd2c172a3d9dcbafdfd', archive: 'zip', binDir: `clangd_${CLANGD}/bin` },
      'win32-x64': { url: CLANGD_URL(`clangd-windows-${CLANGD}.zip`), sha256: '23412a240756a162e7b98a282f36aa2a23a88db5ce16a0cbc4fef7253768c810', archive: 'zip', binDir: `clangd_${CLANGD}/bin` },
    },
    notes: 'Keeps lib/clang (builtin headers) next to bin/.',
  },
  {
    // One platform-independent tarball (config_mac, config_linux, config_win... inside).
    name: 'jdtls', version: JDTLS, bin: 'jdtls',
    assets: Object.fromEntries(PLATFORM_KEYS.map((k) => [k, JDTLS_ASSET])),
    notes: 'Needs Java 21+ at runtime, and Python 3 for the bin/jdtls launcher script.',
  },
  {
    // gopls publishes no prebuilt binaries; `go install` checks every module
    // against the Go checksum database (sum.golang.org), so it is verified.
    name: 'gopls', version: GOPLS, bin: 'gopls',
    toolchain: { tool: 'go', hint: `go install golang.org/x/tools/gopls@${GOPLS}`, verifiedBy: 'sum.golang.org', crossBuild: true },
  },
  {
    // A dotnet tool gets a host-native launcher, so only for this machine. Its
    // dependencies are not pinned by hash here, hence --allow-unverified.
    name: 'csharp-ls', version: '0.29.0', bin: 'csharp-ls',
    toolchain: { tool: 'dotnet', hint: 'dotnet tool install csharp-ls --version 0.29.0', verifiedBy: null, crossBuild: false },
    notes: 'Needs the .NET SDK at runtime.',
  },
  {
    // ruby-lsp pulls native gems (prism) built for this machine; the .gem
    // itself has a published sha256 but its dependencies do not, so
    // --allow-unverified.
    name: 'ruby-lsp', version: '0.26.11', bin: 'ruby-lsp',
    toolchain: { tool: 'gem', hint: 'gem install ruby-lsp -v 0.26.11', verifiedBy: null, crossBuild: false },
    notes: 'Needs Ruby at runtime; GEM_PATH points at bin/ruby-lsp/gems.',
  },
];

// ---- pure helpers (unit-tested, no I/O) ----

function platformKey(platform = process.platform, arch = process.arch) { return `${platform}-${arch}`; }

function isSha256(h) { return typeof h === 'string' && /^[0-9a-f]{64}$/.test(h); }

/** True only when `data` (Buffer/string) hashes to `hash`; a missing hash never verifies. */
function verifySha256(data, hash) {
  if (!isSha256(String(hash || '').toLowerCase())) return false;
  return crypto.createHash('sha256').update(data).digest('hex') === String(hash).toLowerCase();
}

/** The native entries that have something to install for this platform-arch (archive or toolchain). */
function nativeEntriesFor(platform = process.platform, arch = process.arch) {
  const key = platformKey(platform, arch);
  const out = [];
  for (const e of NATIVE) {
    const dir = path.posix.join('bin', e.name);
    if (e.toolchain) {
      out.push({ name: e.name, version: e.version, bin: e.bin, kind: 'toolchain', key, dir, binDir: dir, toolchain: e.toolchain, notes: e.notes || '' });
    } else if (e.assets && e.assets[key]) {
      const a = e.assets[key];
      out.push({ name: e.name, version: e.version, bin: e.bin, kind: 'archive', key, dir, binDir: path.posix.join(dir, a.binDir || '.'), url: a.url, sha256: a.sha256, archive: a.archive, notes: e.notes || '' });
    }
  }
  return out;
}

/**
 * What a run would do: { key, install: [entry], skip: [{ name, reason }] }.
 * hasTool(name) says whether a toolchain is on PATH; host* is the machine
 * running the build (toolchain builds that are not cross-buildable need it).
 */
function planInstall({ platform = process.platform, arch = process.arch, hasTool = () => false, allowUnverified = false,
  hostPlatform = process.platform, hostArch = process.arch, only = null } = {}) {
  const key = platformKey(platform, arch);
  const host = platformKey(hostPlatform, hostArch);
  const available = new Map(nativeEntriesFor(platform, arch).map((e) => [e.name, e]));
  const install = [];
  const skip = [];
  for (const e of NATIVE) {
    if (only && !only.includes(e.name)) continue;
    const entry = available.get(e.name);
    if (!entry) { skip.push({ name: e.name, reason: `no prebuilt release for ${key}` }); continue; }
    if (entry.kind === 'archive') {
      if (!isSha256(entry.sha256) && !allowUnverified) { skip.push({ name: e.name, reason: 'no published sha256; pass --allow-unverified to install anyway' }); continue; }
    } else {
      const t = entry.toolchain;
      if (!hasTool(t.tool)) { skip.push({ name: e.name, reason: `needs ${t.tool} on PATH (\`${t.hint}\`)` }); continue; }
      if (!t.crossBuild && key !== host) { skip.push({ name: e.name, reason: `${t.tool} builds only for this machine (${host}), not ${key}` }); continue; }
      if (!t.verifiedBy && !allowUnverified) { skip.push({ name: e.name, reason: `${t.tool} install is not checksum-pinned; pass --allow-unverified to install anyway` }); continue; }
    }
    install.push(entry);
  }
  return { key, install, skip };
}

function parseArgs(argv) {
  const val = (flag) => { const i = argv.indexOf(flag); if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]; const eq = argv.find((a) => a.startsWith(flag + '=')); return eq ? eq.slice(flag.length + 1) : null; };
  const only = val('--only');
  return {
    check: argv.includes('--check'),
    allowUnverified: argv.includes('--allow-unverified'),
    skipNative: !(argv.includes('--with-native') || process.env.AKRON_LSP_NATIVE === '1'),
    platform: val('--platform') || process.platform,
    arch: val('--arch') || process.arch,
    only: only ? only.split(',').map((s) => s.trim()).filter(Boolean) : null,
  };
}

// ---- npm set ----

function installedVersion(name) {
  try { return JSON.parse(fs.readFileSync(path.join(OUT, 'node_modules', name, 'package.json'), 'utf8')).version; } catch (_) { return ''; }
}

function check() {
  const problems = NOT_OURS.filter(installedVersion).map((name) => `${name} must not be packed: its licence forbids it`);
  for (const [name, ver] of Object.entries(PKGS)) {
    const have = installedVersion(name);
    if (have !== ver) problems.push(`${name}: want ${ver}, have ${have || 'nothing'}`);
  }
  for (const [bin, pkg] of Object.entries(BINS)) {
    const j = (() => { try { return JSON.parse(fs.readFileSync(path.join(OUT, 'node_modules', pkg, 'package.json'), 'utf8')); } catch (_) { return null; } })();
    const rel = j && (typeof j.bin === 'string' ? j.bin : (j.bin || {})[bin]);
    if (!rel || !fs.existsSync(path.join(OUT, 'node_modules', pkg, rel))) problems.push(`${bin}: entry missing in ${pkg}`);
  }
  return problems;
}

// ---- native set ----

function readInstalled(outDir = OUT) {
  try { return JSON.parse(fs.readFileSync(path.join(outDir, MANIFEST_INSTALLED), 'utf8')); } catch (_) { return null; }
}

function binFile(outDir, rec, platform) {
  const dir = path.join(outDir, rec.binDir);
  const names = platform === 'win32' ? [rec.bin + '.exe', rec.bin + '.cmd', rec.bin + '.bat', rec.bin] : [rec.bin];
  for (const n of names) { const f = path.join(dir, n); if (fs.existsSync(f)) return f; }
  return null;
}

/** Every native server recorded in manifest-installed.json must still be there. */
function checkNative(outDir = OUT) {
  const m = readInstalled(outDir);
  if (!m) return [];
  const problems = [];
  for (const rec of m.native || []) if (!binFile(outDir, rec, m.platform)) problems.push(`${rec.name}: ${rec.binDir}/${rec.bin} missing`);
  return problems;
}

function hasTool(tool) {
  try {
    execFileSync(process.platform === 'win32' ? 'where' : 'which', [tool], { stdio: 'ignore' });
    return true;
  } catch (_) { return false; }
}

/** Streams an https URL to `dest` (following redirects), resolving with its sha256. */
function download(url, dest, redirects = 0) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    if (!/^https:\/\//.test(url)) return reject(new Error(`refusing non-https URL ${url}`));
    const req = https.get(url, { headers: { 'User-Agent': 'akron-vendor-lsp' }, timeout: 60000 }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects > 5) return reject(new Error('too many redirects'));
        return resolve(download(new URL(res.headers.location, url).toString(), dest, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} for ${url}`)); }
      const hash = crypto.createHash('sha256');
      const file = fs.createWriteStream(dest);
      res.on('data', (c) => hash.update(c));
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(hash.digest('hex'))));
      file.on('error', reject);
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error(`timeout downloading ${url}`)));
    req.on('error', reject);
  });
}

function extract(file, archive, stage, entry, platform) {
  if (archive === 'gz') {
    // A single gzipped binary (rust-analyzer on macOS/Linux).
    const out = path.join(stage, entry.bin + (platform === 'win32' ? '.exe' : ''));
    fs.writeFileSync(out, zlib.gunzipSync(fs.readFileSync(file)));
    fs.chmodSync(out, 0o755);
  } else if (archive === 'zip') {
    // bsdtar (macOS, Windows 10+) reads zips; GNU tar on Linux does not, so unzip there.
    if (process.platform !== 'win32' && hasTool('unzip')) execFileSync('unzip', ['-q', '-o', file, '-d', stage], { stdio: 'inherit' });
    else execFileSync('tar', ['-xf', file, '-C', stage], { stdio: 'inherit' });
  } else if (archive === 'tar.gz') {
    execFileSync('tar', ['-xzf', file, '-C', stage], { stdio: 'inherit' });
  } else {
    throw new Error(`unknown archive type ${archive}`);
  }
}

function toolchainBuild(entry, stage, { platform, arch, allowUnverified }) {
  const t = entry.toolchain;
  if (t.tool === 'go') {
    // GOBIN cannot be set for a cross build, so build in a throwaway GOPATH and
    // copy the binary out (bin/ or bin/<goos>_<goarch>/).
    const gopath = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-gopls-'));
    const goarch = arch === 'x64' ? 'amd64' : arch;
    const goos = platform === 'win32' ? 'windows' : platform;
    const env = { ...process.env, GOPATH: gopath, GOOS: goos, GOARCH: goarch, CGO_ENABLED: '0', GOFLAGS: '-modcacherw' };
    delete env.GOBIN;
    if (!allowUnverified) Object.assign(env, { GOSUMDB: 'sum.golang.org', GONOSUMDB: '', GOPRIVATE: '', GOINSECURE: '' });
    try {
      execFileSync('go', ['install', `golang.org/x/tools/gopls@${entry.version}`], { env, stdio: 'inherit' });
      const exe = 'gopls' + (goos === 'windows' ? '.exe' : '');
      const built = [path.join(gopath, 'bin', exe), path.join(gopath, 'bin', `${goos}_${goarch}`, exe)].find((f) => fs.existsSync(f));
      if (!built) throw new Error('go install produced no gopls binary');
      fs.copyFileSync(built, path.join(stage, exe));
      fs.chmodSync(path.join(stage, exe), 0o755);
    } finally {
      fs.rmSync(gopath, { recursive: true, force: true });
    }
  } else if (t.tool === 'dotnet') {
    execFileSync('dotnet', ['tool', 'install', entry.name, '--version', entry.version, '--tool-path', stage], { stdio: 'inherit' });
  } else if (t.tool === 'gem') {
    execFileSync('gem', ['install', entry.name, '-v', entry.version, '--install-dir', path.join(stage, 'gems'), '--bindir', path.join(stage, 'bin'), '--no-document'], { stdio: 'inherit' });
  } else {
    throw new Error(`unknown toolchain ${t.tool}`);
  }
}

/**
 * Installs one planned entry into outDir/<entry.dir>. The archive's sha256 is
 * checked before extraction; nothing is extracted on a mismatch. Returns the
 * record for manifest-installed.json. opts.download is injectable for tests.
 */
async function installEntry(entry, opts = {}) {
  const outDir = opts.outDir || OUT;
  const platform = opts.platform || process.platform;
  const arch = opts.arch || process.arch;
  const dl = opts.download || download;
  const target = path.join(outDir, entry.dir);
  const stage = target + '.tmp';
  fs.rmSync(stage, { recursive: true, force: true });
  fs.mkdirSync(stage, { recursive: true });
  const rec = { name: entry.name, version: entry.version, kind: entry.kind, bin: entry.bin, dir: entry.dir, notes: entry.notes || '' };
  try {
    if (entry.kind === 'archive') {
      if (!isSha256(entry.sha256) && !opts.allowUnverified) throw new Error('no published sha256 (use --allow-unverified)');
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-lsp-dl-'));
      try {
        const file = path.join(tmp, path.basename(new URL(entry.url).pathname));
        const got = await dl(entry.url, file);
        const actual = got || crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
        if (isSha256(entry.sha256) && actual !== entry.sha256) throw new Error(`sha256 mismatch: want ${entry.sha256}, got ${actual}`);
        extract(file, entry.archive, stage, entry, platform);
      } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
      }
      Object.assign(rec, { url: entry.url, sha256: entry.sha256 || null, verified: isSha256(entry.sha256), binDir: entry.binDir });
    } else {
      toolchainBuild(entry, stage, { platform, arch, allowUnverified: opts.allowUnverified });
      const sub = entry.toolchain.tool === 'gem' ? 'bin' : '.';
      Object.assign(rec, { toolchain: entry.toolchain.tool, verified: !!entry.toolchain.verifiedBy, verifiedBy: entry.toolchain.verifiedBy || null, binDir: path.posix.join(entry.dir, sub) });
    }
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(stage, target);
    if (!binFile(outDir, rec, platform)) throw new Error(`${rec.binDir}/${rec.bin} not found after install`);
    return rec;
  } catch (e) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw e;
  }
}

async function installNative(args) {
  const prev = readInstalled() || {};
  const key = platformKey(args.platform, args.arch);
  // Built for another platform before: its binaries must not ship in this one.
  if (prev.platform && platformKey(prev.platform, prev.arch) !== key) {
    for (const rec of prev.native || []) fs.rmSync(path.join(OUT, rec.dir), { recursive: true, force: true });
    prev.native = [];
  }
  const plan = planInstall({ platform: args.platform, arch: args.arch, hasTool, allowUnverified: args.allowUnverified, only: args.only });
  const native = [];
  const skipped = [...plan.skip];
  for (const entry of plan.install) {
    const old = (prev.native || []).find((r) => r.name === entry.name && r.version === entry.version);
    if (old && binFile(OUT, old, args.platform)) { native.push(old); continue; }
    try {
      console.log(`Installing ${entry.name} ${entry.version} for ${key}…`);
      native.push(await installEntry(entry, { platform: args.platform, arch: args.arch, allowUnverified: args.allowUnverified }));
    } catch (e) {
      skipped.push({ name: entry.name, reason: e.message });
    }
  }
  for (const s of skipped) console.warn(`  skipped ${s.name}: ${s.reason}`);
  fs.writeFileSync(path.join(OUT, MANIFEST_INSTALLED), JSON.stringify({ platform: args.platform, arch: args.arch, npm: PKGS, native, skipped }, null, 2) + '\n');
  console.log(`Native language servers for ${key}: ${native.map((r) => `${r.name}@${r.version}`).join(', ') || 'none'}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let problems = check();
  if (args.check) {
    problems = problems.concat(checkNative());
    if (problems.length) { console.error('vendor/lsp-servers is not ready:\n  ' + problems.join('\n  ')); process.exit(1); }
    const m = readInstalled();
    console.log('vendor/lsp-servers ready: ' + Object.entries(PKGS).map(([n, v]) => `${n}@${v}`).join(', ') +
      (m && (m.native || []).length ? '; native: ' + m.native.map((r) => `${r.name}@${r.version}`).join(', ') : ''));
    return;
  }
  fs.mkdirSync(OUT, { recursive: true });
  if (problems.length) {
    fs.writeFileSync(path.join(OUT, 'package.json'), JSON.stringify({ name: 'akron-code-bundled-lsp', private: true, version: '1.0.0' }, null, 2) + '\n');
    const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const specs = Object.entries(PKGS).map(([n, v]) => `${n}@${v}`);
    console.log('Installing bundled language servers: ' + specs.join(' '));
    execFileSync(npmBin, ['install', '--no-audit', '--no-fund', '--omit=dev', '--ignore-scripts', '--prefix', OUT, ...specs], { cwd: OUT, stdio: 'inherit', shell: process.platform === 'win32' });
    problems = check();
    if (problems.length) { console.error('Bundled language servers incomplete:\n  ' + problems.join('\n  ')); process.exit(1); }
  }
  if (!args.skipNative) await installNative(args);
  console.log('vendor/lsp-servers ready.');
}

if (require.main === module) main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
module.exports = {
  PKGS, BINS, NOT_OURS, OUT, check,
  NATIVE, PLATFORM_KEYS, MANIFEST_INSTALLED,
  platformKey, isSha256, verifySha256, nativeEntriesFor, planInstall, parseArgs,
  installEntry, checkNative, readInstalled,
};
