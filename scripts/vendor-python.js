#!/usr/bin/env node
'use strict';
// Ships a standalone Python 3.12 with the packages the bundled Office skills
// need (scripts/python-requirements.txt), at resources/runtimes/python.
//
// A new Windows PC has no Python, and a Mac without the developer tools has
// only a stub at /usr/bin/python3 that opens an install dialog. The docx, pptx,
// xlsx and pdf skills run Python scripts that import lxml, defusedxml, pypdf,
// openpyxl and others. At start-up the app puts this Python first on PATH only
// when the computer's own cannot run (paths.ensurePython); an installed Python
// always wins.
//
// Download: astral-sh/python-build-standalone release assets on github.com,
// checked against the release's SHA256SUMS. Packages: binary wheels only.
//   node scripts/vendor-python.js            # host platform/arch
//   node scripts/vendor-python.js --check
//   AKRON_PY_TARGET=win32-x64 node scripts/vendor-python.js   (no packages when cross-building)

const fs = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const RELEASE = '20261110';
const PY = '3.12.16';
const ROOT = path.join(__dirname, '..');
const DEST = path.join(ROOT, 'vendor', 'runtimes', 'python');
const REQS = path.join(__dirname, 'python-requirements.txt');
const ALONG = path.join(__dirname, 'python-constraints.txt'); // the packages those bring along, one version each
const HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
// The oldest macOS the app runs on (docs/SYSTEM-REQUIREMENTS.md). pip takes what fits the computer it runs on, and the
// builders are newer: until 1.9.1 the Mac packages held a numpy for macOS 14, so pandas could fail on macOS 13.
const MACOS = '13.0';
const CHECK_IMPORTS = 'import lxml, defusedxml, pypdf, openpyxl, pptx, pdfplumber, PIL, pandas, reportlab, pypdfium2';

function target() {
  const t = String(process.env.AKRON_PY_TARGET || `${process.platform}-${process.arch}`);
  const [platform, arch] = t.split('-');
  if (!['darwin', 'linux', 'win32'].includes(platform) || !['x64', 'arm64'].includes(arch)) throw new Error('unsupported target ' + t);
  return { platform, arch };
}

function assetName({ platform, arch }) {
  const cpu = arch === 'arm64' ? 'aarch64' : 'x86_64';
  const triple = platform === 'darwin' ? 'apple-darwin' : platform === 'win32' ? 'pc-windows-msvc' : 'unknown-linux-gnu';
  return `cpython-${PY}+${RELEASE}-${cpu}-${triple}-install_only_stripped.tar.gz`;
}

function pyIn(dir, platform) { return platform === 'win32' ? path.join(dir, 'python.exe') : path.join(dir, 'bin', 'python3'); }

function stamp(t) { return `${PY}+${RELEASE} ${t.platform}-${t.arch}${t.platform === 'darwin' ? ` macos-${MACOS}` : ''} ${crypto.createHash('sha256').update(fs.readFileSync(REQS)).update(fs.readFileSync(ALONG)).digest('hex').slice(0, 12)}`; }

function ready(t = target()) {
  try { return fs.readFileSync(path.join(DEST, 'VERSION'), 'utf8').trim() === stamp(t) && fs.existsSync(pyIn(DEST, t.platform)); } catch (_) { return false; }
}

function get(url, redirects = 0) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) return reject(new Error('refusing ' + url));
    https.get(u, { headers: { 'user-agent': 'akron-code-build' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects < 5) {
        res.resume();
        return resolve(get(new URL(res.headers.location, url).href, redirects + 1));
      }
      if (res.statusCode !== 200) { res.resume(); return reject(new Error(`HTTP ${res.statusCode} for ${url}`)); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    }).on('error', reject);
  });
}

// The compiled files (.pyc) are made here once and never looked at again. As pip makes them they hold the time of
// their source, the packing gives every file another time (normalizeTimes in inject-mac-ext-folder.js), and Python
// would then write all of them anew into the installed app, which breaks the seal of its signature on a Mac.
function compileAll(python) {
  const at = execFileSync(python, ['-I', '-c', 'import sysconfig; print(sysconfig.get_path("stdlib"))'], { encoding: 'utf8' }).trim();
  // Exit 1 only says that some file cannot be compiled: lib2to3's tests and templates hold broken ones on purpose.
  try { execFileSync(python, ['-I', '-m', 'compileall', '-q', '-f', '-j', '0', '--invalidation-mode', 'unchecked-hash', at], { stdio: ['ignore', 'ignore', 'ignore'] }); } catch (e) { if (e.status !== 1) throw e; }
}

function compileOnce(dir, t) {
  const done = path.join(dir, 'COMPILED');
  if (fs.existsSync(done)) return;
  compileAll(pyIn(dir, t.platform));
  fs.writeFileSync(done, 'unchecked-hash\n');
}

/** Installs the packages; on a Mac the files made for MACOS or older, whatever this builder runs. */
function addPackages(python, t, tmp) {
  const pip = (...a) => execFileSync(python, ['-I', '-m', 'pip', ...a], { stdio: 'inherit' });
  const from = [];
  if (t.platform === 'darwin') {
    const wheels = path.join(tmp, 'wheels');
    pip('download', '--no-cache-dir', '--disable-pip-version-check', '--only-binary=:all:', '--platform', `macosx_${MACOS.replace('.', '_')}_${t.arch === 'x64' ? 'x86_64' : 'arm64'}`, '-d', wheels, '-r', REQS, '-c', ALONG);
    from.push('--no-index', '--find-links', wheels);
  }
  pip('install', '--no-cache-dir', '--disable-pip-version-check', '--only-binary=:all:', ...from, '-r', REQS, '-c', ALONG);
  // Nothing may come along that python-constraints.txt does not name.
  const named = new Set([REQS, ALONG].flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')).filter((l) => /^[\w.-]+==/.test(l)).map((l) => plain(l.split('==')[0])));
  const extra = JSON.parse(execFileSync(python, ['-I', '-m', 'pip', 'list', '--format', 'json', '--disable-pip-version-check'], { encoding: 'utf8' })).map((p) => plain(p.name)).filter((n) => !named.has(n) && !['pip', 'setuptools', 'wheel'].includes(n));
  if (extra.length) throw new Error(`add to scripts/python-constraints.txt: ${extra.join(', ')}`);
}
const plain = (name) => name.toLowerCase().replace(/[-_.]+/g, '-');

/** Programs and libraries below `dir` that need a newer macOS than `max`: [path, '14.0'] each (Mach-O, also one for both chips). */
function tooNew(dir, max = MACOS) {
  const [a, b] = max.split('.').map(Number); const out = [];
  const at = (fd, pos, n) => { const buf = Buffer.alloc(n); return fs.readSync(fd, buf, 0, n, pos) === n ? buf : null; };
  const needs = (fd, pos) => {
    const h = at(fd, pos, 32);
    if (!h || h.readUInt32LE(0) !== 0xfeedfacf) return 0;
    const cmds = at(fd, pos + 32, h.readUInt32LE(20));
    for (let i = 0, p = 0; cmds && i < h.readUInt32LE(16); i++, p += cmds.readUInt32LE(p + 4)) {
      const c = cmds.readUInt32LE(p); // LC_BUILD_VERSION, LC_VERSION_MIN_MACOSX
      if (c === 0x32) return cmds.readUInt32LE(p + 12);
      if (c === 0x24) return cmds.readUInt32LE(p + 8);
    }
    return 0;
  };
  const files = []; // links are not followed: one may lead out of the folder, or round in a circle
  for (const todo = [dir]; todo.length;) { const d = todo.pop(); for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (e.isDirectory()) todo.push(path.join(d, e.name)); else if (e.isFile()) files.push(path.join(d, e.name)); } }
  for (const file of files) {
    const fd = fs.openSync(file, 'r');
    try {
      const h = at(fd, 0, 8); if (!h) continue;
      const slices = h.readUInt32BE(0) === 0xcafebabe && h.readUInt32BE(4) < 20 ? Array.from({ length: h.readUInt32BE(4) }, (_, i) => { const s = at(fd, 8 + 20 * i, 20); return s ? s.readUInt32BE(8) : 0; }) : [0];
      const v = Math.max(...slices.map((pos) => needs(fd, pos)));
      if ((v >> 16) * 100 + ((v >> 8) & 255) > a * 100 + b) out.push([path.relative(dir, file), `${v >> 16}.${(v >> 8) & 255}`]);
    } finally { fs.closeSync(fd); }
  }
  return out;
}

async function main() {
  const t = target();
  const native = `${process.platform}-${process.arch}` === `${t.platform}-${t.arch}`;
  if (process.argv.includes('--check')) {
    if (!ready(t)) { console.error(`vendor/runtimes/python is not ${stamp(t)}`); process.exit(1); }
    if (native) execFileSync(pyIn(DEST, t.platform), ['-I', '-c', CHECK_IMPORTS], { stdio: 'inherit' });
    console.log(`vendor/runtimes/python ready: ${stamp(t)}`);
    return;
  }
  if (ready(t)) { if (native) compileOnce(DEST, t); console.log(`vendor/runtimes/python already ${stamp(t)}`); return; }
  const name = assetName(t);
  const base = `https://github.com/astral-sh/python-build-standalone/releases/download/${RELEASE}/`;
  console.log('Downloading ' + base + name);
  const sums = (await get(base + 'SHA256SUMS')).toString('utf8');
  const line = sums.split('\n').find((l) => l.trim().endsWith(' ' + name) || l.trim().endsWith('*' + name));
  if (!line) throw new Error('no checksum for ' + name);
  const want = line.trim().split(/\s+/)[0];
  const buf = await get(base + name);
  const got = crypto.createHash('sha256').update(buf).digest('hex');
  if (got !== want) throw new Error(`checksum mismatch for ${name}: ${got} != ${want}`);
  // Unpack next to the destination: on Windows CI the system temp folder is on
  // C: and the repository on D:, and a rename across drives fails (EXDEV, 1.7.19).
  fs.mkdirSync(path.dirname(DEST), { recursive: true });
  const tmp = fs.mkdtempSync(path.join(path.dirname(DEST), '.akron-py-'));
  const stage = DEST + '.staging';
  try {
    const file = path.join(tmp, name);
    fs.writeFileSync(file, buf);
    execFileSync(require('./lib/tar-bin').tarBin(), ['-xzf', file, '-C', tmp], { stdio: 'inherit' });
    fs.rmSync(stage, { recursive: true, force: true });
    require('./lib/tar-bin').moveSync(path.join(tmp, 'python'), stage);
    if (t.platform === 'win32') {
      // Skills and agents often type `python3`; Windows Python has only python.exe.
      try { fs.copyFileSync(path.join(stage, 'python.exe'), path.join(stage, 'python3.exe')); } catch (_) {}
    }
    if (native) {
      addPackages(pyIn(stage, t.platform), t, tmp);
      const late = t.platform === 'darwin' ? tooNew(stage) : [];
      if (late.length) throw new Error(`${late.length} files need a newer macOS than ${MACOS}: ${late.slice(0, 5).map((x) => x.join(' ')).join(', ')}`);
      execFileSync(pyIn(stage, t.platform), ['-I', '-c', CHECK_IMPORTS], { stdio: 'inherit' });
      compileOnce(stage, t);
    } else {
      console.warn('vendor-python: cross-target build, packages not installed');
    }
    fs.writeFileSync(path.join(stage, 'VERSION'), stamp(t) + '\n');
    fs.rmSync(DEST, { recursive: true, force: true });
    fs.renameSync(stage, DEST);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    fs.rmSync(stage, { recursive: true, force: true });
  }
  console.log(`vendor/runtimes/python ready: ${stamp(t)}`);
}

if (require.main === module) main().catch((e) => { console.error('vendor-python: ' + (e && e.message || e)); process.exit(1); });
module.exports = { RELEASE, PY, assetName, target, ready, DEST, pyIn, CHECK_IMPORTS, MACOS, compileAll, tooNew };
