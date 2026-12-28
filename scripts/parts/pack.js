#!/usr/bin/env node
'use strict';
/**
 * Makes the files that electron/parts.js fetches (Git, Python, Node, the language servers, the video tools, the speech
 * engine) out of what the vendor-*.js scripts and speech-engine.js have put into vendor/, and writes their size and SHA-256 into electron/parts.json.
 *
 *   node scripts/parts/pack.js [--platform darwin] [--arch arm64] [--vendor vendor] [--modules node_modules]
 *                              [--out release/parts] [--only git,python] [--write]
 *
 * Run it on (or for) each platform after the vendor scripts, once per release of the parts. It uploads nothing: the
 * files in --out go to the GitHub release that `base` in parts.json names, and only then may an app with this
 * parts.json be published. The same content always gives the same file (sorted names, one date, no owner).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');
const { pipeline } = require('stream/promises');

const ROOT = path.join(__dirname, '..', '..');
const LIST = path.join(ROOT, 'electron', 'parts.json');
const DATE = new Date('2026-01-01T00:00:00Z');
const SERVERS = {
  'lsp-typescript': { from: ['typescript-language-server', 'typescript'], bins: ['typescript-language-server', 'tsc', 'tsserver'] },
  'lsp-python': { from: ['pyright'], bins: ['pyright', 'pyright-langserver'] },
  'lsp-web': { from: ['vscode-langservers-extracted'], bins: ['vscode-html-language-server', 'vscode-css-language-server', 'vscode-json-language-server', 'vscode-eslint-language-server', 'vscode-markdown-language-server'] },
  'lsp-bash': { from: ['bash-language-server'], bins: ['bash-language-server'] },
  'lsp-yaml': { from: ['yaml-language-server'], bins: ['yaml-language-server'] },
  'lsp-php': { from: ['intelephense'], bins: ['intelephense'] },
};

const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const arg = (name, def = '') => { const i = process.argv.indexOf(`--${name}`); return i > 0 ? process.argv[i + 1] : def; };

/** The packages (lock file keys) a package needs, itself included, found the way Node finds them. */
function closure(lock, names) {
  const find = (from, name) => {
    for (let p = from; ; p = p.slice(0, Math.max(0, p.lastIndexOf('node_modules/') - 1))) {
      const k = `${p ? p + '/' : ''}node_modules/${name}`;
      if (lock[k]) return k;
      if (!p) return '';
    }
  };
  const seen = new Set();
  const todo = names.map((n) => { const k = find('', n); if (!k) throw new Error(`${n} is not in vendor/lsp-servers: run scripts/vendor-lsp.js`); return k; });
  while (todo.length) {
    const k = todo.pop();
    if (seen.has(k)) continue;
    seen.add(k);
    const e = lock[k];
    for (const d of Object.keys({ ...e.dependencies, ...e.optionalDependencies, ...e.peerDependencies })) { const f = find(k, d); if (f) todo.push(f); }
  }
  return [...seen].sort();
}

/** Copies a tree; links stay links. skip(relative path, dirent) leaves something out. */
function copy(from, to, skip = () => false, rel = '') {
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (skip(r, e)) continue;
    const a = path.join(from, e.name);
    const b = path.join(to, e.name);
    if (e.isDirectory()) copy(a, b, skip, r);
    else if (e.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(a), b);
    else { fs.copyFileSync(a, b, fs.constants.COPYFILE_FICLONE); fs.chmodSync(b, fs.statSync(a).mode & 0o111 ? 0o755 : 0o644); }
  }
}

/** pip writes the folder it ran in into the first line of its commands: they get one that finds the Python beside them. */
function freeScripts(bin) {
  let names = [];
  try { names = fs.readdirSync(bin); } catch (_) {}
  for (const n of names) {
    const f = path.join(bin, n);
    if (!fs.lstatSync(f).isFile()) continue;
    const head = fs.readFileSync(f).subarray(0, 400).toString('latin1');
    const m = /^#!(\S*\/python[\d.]*)\r?\n/.exec(head);
    if (!m || m[1].startsWith('/usr/bin/')) continue;
    const text = fs.readFileSync(f, 'utf8').slice(m[0].length);
    fs.writeFileSync(f, `#!/bin/sh\n'''exec' "$(dirname -- "$(realpath -- "$0")")/python3" "$0" "$@"\n' '''\n${text}`);
  }
}

const STAGE = {
  git: ({ vendor, to }) => copy(path.join(vendor, 'runtimes', 'git'), to),
  node: ({ vendor, to }) => copy(path.join(vendor, 'runtimes', 'node'), to),
  speech: ({ vendor, to, key }) => copy(path.join(vendor, 'speech-engine', key), to),
  python: ({ vendor, to }) => { copy(path.join(vendor, 'runtimes', 'python'), to, (r, e) => e.name === '__pycache__' || /\.pyc$/.test(e.name)); freeScripts(path.join(to, 'bin')); },
  ffmpeg: ({ modules, to, key }) => {
    const [platform, arch] = key.split('-');
    const exe = platform === 'win32' ? '.exe' : '';
    fs.mkdirSync(to, { recursive: true });
    for (const n of ['ffmpeg', 'ffprobe']) {
      const f = path.join(modules, `@${n}-installer`, `${platform}-${arch}`, n + exe);
      if (!fs.existsSync(f)) throw new Error(`no ${n} for ${key}`);
      fs.copyFileSync(f, path.join(to, n + exe));
      fs.chmodSync(path.join(to, n + exe), 0o755);
    }
  },
};
for (const [id, s] of Object.entries(SERVERS)) {
  STAGE[id] = ({ vendor, to, key }) => {
    const root = path.join(vendor, 'lsp-servers');
    const lock = read(path.join(root, 'package-lock.json')).packages;
    const have = closure(lock, s.from).filter((k) => fs.existsSync(path.join(root, k)));
    for (const k of have) copy(path.join(root, k), path.join(to, k), (r, e) => e.name === 'node_modules' && r === 'node_modules');
    const bin = path.join(to, 'node_modules', '.bin');
    fs.mkdirSync(bin, { recursive: true });
    for (const b of s.bins) for (const ext of key.startsWith('win32') ? ['', '.cmd'] : ['']) {
      const f = path.join(root, 'node_modules', '.bin', b + ext);
      if (key.startsWith('win32')) fs.copyFileSync(f, path.join(bin, b + ext)); else fs.symlinkSync(fs.readlinkSync(f), path.join(bin, b));
    }
  };
}

/** What the vendor scripts noted: the version, and that it was made for this platform. */
function versionOf(id, { vendor, modules, key }) {
  if (SERVERS[id]) return read(path.join(vendor, 'lsp-servers', 'package-lock.json')).packages[`node_modules/${SERVERS[id].from[0]}`].version;
  if (id === 'ffmpeg') return read(path.join(modules, '@ffmpeg-installer', 'ffmpeg', 'package.json')).version;
  if (id === 'speech') {
    const { nameFor } = require('../../electron/voice/engine');
    return read(path.join(vendor, 'speech-engine', key, nameFor(...key.split('-')), 'package.json')).version;
  }
  const [version, made] = fs.readFileSync(path.join(vendor, 'runtimes', id, 'VERSION'), 'utf8').trim().split(/\s+/);
  if (made !== key) throw new Error(`vendor/runtimes/${id} is for ${made}, not for ${key}`);
  return version.replace(/^v/, '');
}

/** Every path below dir, sorted; a folder before what is in it. */
function walk(dir, rel = '') {
  const out = [];
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    out.push(r);
    if (e.isDirectory()) out.push(...walk(dir, r));
  }
  return out;
}

async function archive(dir, file) {
  const names = walk(dir);
  let size = 0;
  for (const n of [...names].reverse()) {
    const f = path.join(dir, n);
    const st = fs.lstatSync(f);
    if (st.isFile()) size += st.size;
    if (st.isSymbolicLink()) fs.lutimesSync(f, DATE, DATE); else fs.utimesSync(f, DATE, DATE);
  }
  const listFile = `${dir}.names`;
  fs.writeFileSync(listFile, names.map((n) => `./${n}`).join('\n') + '\n');
  const bsd = process.platform !== 'linux';
  const tar = spawn('tar', ['-cf', '-', '--format', 'ustar', ...(bsd ? ['--uid', '0', '--gid', '0', '--uname', '', '--gname', '', ...(process.platform === 'darwin' ? ['--no-mac-metadata', '--no-xattrs'] : [])] : ['--owner=0', '--group=0', '--numeric-owner']), '--no-recursion', '-C', dir, '-T', listFile], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const done = new Promise((ok, no) => { tar.on('error', no); tar.on('close', (c) => (c ? no(new Error(`tar ended with ${c}`)) : ok())); });
  const C = zlib.constants;
  const press = zlib.createZstdCompress({ params: { [C.ZSTD_c_compressionLevel]: 19, [C.ZSTD_c_windowLog]: 27, [C.ZSTD_c_enableLongDistanceMatching]: 1, [C.ZSTD_c_checksumFlag]: 1 } });
  await Promise.all([pipeline(tar.stdout, press, fs.createWriteStream(file)), done]);
  fs.rmSync(listFile);
  return size;
}

async function sha256(file) {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(file)) h.update(c);
  return h.digest('hex');
}

/** One part: staged, packed, measured. Returns its entry for parts.json. */
async function pack(id, { key, vendor, modules, out }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-part-'));
  try {
    const dir = path.join(tmp, id);
    STAGE[id]({ vendor, modules, to: dir, key });
    const version = versionOf(id, { vendor, modules, key });
    fs.mkdirSync(out, { recursive: true });
    const fresh = path.join(out, `.${id}-${key}.new`);
    const unpacked = await archive(dir, fresh);
    const hash = await sha256(fresh);
    const file = `akron-${id}-${version}-${key}-${hash.slice(0, 8)}.tar.zst`.replace(/[^\w.-]/g, '-');
    fs.renameSync(fresh, path.join(out, file));
    return { version: `${version}-${hash.slice(0, 8)}`, file, size: fs.statSync(path.join(out, file)).size, sha256: hash, unpacked };
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

/** The lists of several computers (pack.js leaves one beside the files it made) become one. */
function merge(into, lists) {
  for (const l of lists) for (const [id, made] of Object.entries(l.parts)) into.parts[id] = { ...(into.parts[id] || {}), ...made };
  return into;
}

/** SHA256SUMS of every file in the folder, for the release (`shasum -a 256 -c SHA256SUMS`); the app itself reads parts.json. */
function sums(out) {
  const files = fs.readdirSync(out).filter((f) => f.endsWith('.tar.zst')).sort();
  fs.writeFileSync(path.join(out, 'SHA256SUMS'), files.map((f) => `${crypto.hash('sha256', fs.readFileSync(path.join(out, f)), 'hex')}  ${f}\n`).join(''));
}

async function main() {
  if (arg('sums')) return sums(path.resolve(arg('sums')));
  if (arg('merge')) {
    const all = path.resolve(arg('merge'));
    const lists = fs.readdirSync(all, { recursive: true }).filter((f) => path.basename(f) === 'parts.json').sort().map((f) => read(path.join(all, f)));
    fs.writeFileSync(LIST, JSON.stringify(merge(read(LIST), lists), null, 1) + '\n');
    return;
  }
  const key = `${arg('platform', process.platform)}-${arg('arch', process.arch)}`;
  const o = { key, vendor: path.resolve(arg('vendor', path.join(ROOT, 'vendor'))), modules: path.resolve(arg('modules', path.join(ROOT, 'node_modules'))), out: path.resolve(arg('out', path.join(ROOT, 'release', 'parts'))) };
  const ids = arg('only') ? arg('only').split(',') : Object.keys(STAGE);
  const mine = { parts: {} };
  for (const id of ids) {
    const e = await pack(id, o);
    mine.parts[id] = Object.fromEntries([key, ...(arg('also') ? [arg('also')] : [])].map((k) => [k, e]));
    console.log(`${id.padEnd(15)} ${e.version.padEnd(18)} ${(e.size / 1e6).toFixed(1).padStart(6)} MB  (${(e.unpacked / 1e6).toFixed(0)} MB unpacked)  ${e.file}`);
  }
  fs.writeFileSync(path.join(o.out, 'parts.json'), JSON.stringify(mine, null, 1) + '\n');
  sums(o.out);
  if (process.argv.includes('--write')) fs.writeFileSync(LIST, JSON.stringify(merge(read(LIST), [mine]), null, 1) + '\n');
}

module.exports = { closure, copy, freeScripts, merge, pack, STAGE, SERVERS };
if (require.main === module) main().catch((e) => { console.error(e.message); process.exit(1); });
