'use strict';
/**
 * Parts: what the app needs only for some jobs (Git, Python, Node, the language servers, the video tools, the speech
 * engine). They are not in the download. Something that needs one gets, in this order: the computer's own (paths.js), the one inside the
 * app (a build that still carries it), the one fetched before, or it is fetched now.
 *
 * parts.json names every file with its size and SHA-256, so what is fetched can only be what this app was built with.
 * A file is fetched into .downloads (a broken connection goes on where it stopped), checked, unpacked into a folder of
 * its own and then moved to <home>/parts/<id>/<version>: a folder there is always a whole one. <id>/current leads to
 * it, and ready/<id> names it for the stand-ins.
 * Nothing is ever written into the app's own folder (Apple's seal; the Microsoft Store copy cannot).
 *
 * Programs that Akron Code does not start itself (an agent's own shell, a terminal, a script inside a script) find a
 * small stand-in on PATH while a part is missing (bin/<id>/<command>): it leaves a file in ask/, waits until the part is
 * there and then becomes the real program.
 *
 * Nothing is fetched before a job needs it. What the app looks up on its own (which CLIs are there, who is signed in,
 * updates) runs with quiet(): a missing part is then simply missing, as on a computer that never had it.
 */
const fs = require('fs');
const fsp = fs.promises;
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const cp = require('child_process');

const HOSTS = new Set(['github.com', 'objects.githubusercontent.com', 'release-assets.githubusercontent.com']);
const TRIES = 3;
const STALL_MS = 30000;
const AGAIN_MS = 30000;
const MB = 1e6;
const events = new EventEmitter();
events.setMaxListeners(0);

/** What each part is called, which commands it brings and where they are in it. */
const KINDS = {
  git: { name: 'Git', commands: { git: ['bin/git', 'cmd/git.exe'] } },
  python: { name: 'Python', commands: { python3: ['bin/python3', 'python.exe'], python: ['bin/python3', 'python.exe'], pip3: ['bin/pip3', 'Scripts/pip3.exe'], pip: ['bin/pip3', 'Scripts/pip3.exe'] } },
  node: { name: 'Node.js', commands: { node: ['bin/node', 'node.exe'], npm: ['bin/npm', 'npm.cmd'], npx: ['bin/npx', 'npx.cmd'] } },
  ffmpeg: { name: 'the video tools', commands: { ffmpeg: ['ffmpeg', 'ffmpeg.exe'], ffprobe: ['ffprobe', 'ffprobe.exe'] } },
  speech: { name: 'the speech engine' }, // comes with the first speech model (voice/service.js)
  'lsp-typescript': { lang: 'TypeScript', name: 'the TypeScript language server', servers: ['typescript-language-server'] },
  'lsp-python': { lang: 'Python', name: 'the Python language server', servers: ['pyright'] },
  'lsp-web': { lang: 'HTML, CSS, JSON', name: 'the HTML, CSS and JSON language servers', servers: ['vscode-html-language-server', 'vscode-css-language-server', 'vscode-json-language-server'] },
  'lsp-bash': { lang: 'Shell', name: 'the shell script language server', servers: ['bash-language-server'] },
  'lsp-yaml': { lang: 'YAML', name: 'the YAML language server', servers: ['yaml-language-server'] },
  'lsp-php': { lang: 'PHP', name: 'the PHP language server', servers: ['intelephense'] },
};
const COMMANDS = new Map(Object.entries(KINDS).flatMap(([id, k]) => Object.keys(k.commands || {}).map((c) => [c, id])));

const isWin = () => process.platform === 'win32';
const root = () => process.env.AKRON_PARTS_DIR || path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'parts');
const at = (...p) => path.join(root(), ...p);
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } };
const isFile = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };
/**
 * The Node the Rust version brings for itself (paths.js appNode). It runs every script; only npm and npx are not in it.
 * Not on Windows: a program there looks for node.exe, which a stand-in cannot be.
 */
const appNode = () => { const p = isWin() ? '' : require('./paths').appNode(); return p && isFile(p) ? p : ''; };
/** What a job that only runs a script has to have: nothing where the app has a Node of its own. For npm it is ['node']. */
const forScripts = () => (appNode() ? [] : ['node']);
const nameOf = (id) => (KINDS[id] && KINDS[id].name) || id;
const capital = (s) => s.charAt(0).toUpperCase() + s.slice(1);

let manifest = null;
function list() {
  if (!manifest) { try { manifest = JSON.parse(fs.readFileSync(process.env.AKRON_PARTS_LIST || path.join(__dirname, 'parts.json'), 'utf8')); } catch (_) { manifest = {}; } }
  return manifest;
}

/** The file of a part for this computer: { id, version, file, size, sha256, unpacked }, or null when there is none. */
function entry(id, platform = process.platform, arch = process.arch) {
  const p = (list().parts || {})[id];
  const e = p && (p[`${platform}-${arch}`] || p.any);
  return e && /^[0-9a-f]{64}$/.test(e.sha256 || '') && /^[\w.+-]+$/.test(e.version || '') && /^[\w.+-]+$/.test(e.file || '') && e.size > 0 ? { id, ...e } : null;
}

/**
 * <id>/current is a link to the version in use: what is made with a part keeps its address (a Python environment names
 * the folder of its Python), and that must still be right when the part has a newer version.
 */
const leadsTo = (id, version) => { try { return path.resolve(at(id), fs.readlinkSync(at(id, 'current'))) === at(id, version); } catch (_) { return false; } };
async function point(id, version) {
  if (leadsTo(id, version)) return;
  const link = at(id, 'current');
  try {
    if (process.platform === 'win32') { await fsp.rm(link, { recursive: false, force: true }).catch(() => fsp.rmdir(link)); await fsp.symlink(at(id, version), link, 'junction'); return; }
    const tmp = at(id, `.link-${process.pid}`);
    await fsp.rm(tmp, { force: true });
    await fsp.symlink(version, tmp);
    await fsp.rename(tmp, link);
  } catch (_) {}
}

/** The folder of a fetched part, or ''. One of an earlier app version counts until the new one is there. */
function dirOf(id) {
  const e = entry(id);
  if (e && isDir(at(id, e.version))) return leadsTo(id, e.version) ? at(id, 'current') : at(id, e.version);
  try {
    const d = fs.readFileSync(at('ready', id), 'utf8').trim();
    return d && path.dirname(d) === at(id) && isDir(d) ? d : '';
  } catch (_) { return ''; }
}

/** Is there something to fetch for this id, and is it not here yet? */
const canFetch = (id) => Boolean(entry(id)) && !dirOf(id);

function writeWhole(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, mode ? { mode } : undefined);
  fs.renameSync(tmp, file);
}

const problem = (code, message, cause) => Object.assign(new Error(message), { code, cause });
const OFFLINE = new Set(['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'ENETUNREACH', 'ENETDOWN', 'EHOSTUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);
const causes = (e) => { const all = []; for (let x = e; x && all.length < 6; x = x.cause || (x.errors || [])[0]) all.push(x); return all; };
/** Nobody was reached at all: no name, no way there, or something on this computer or network refuses the connection. */
const looksOffline = (e) => causes(e).some((x) => OFFLINE.has(String(x.code || '')) || x.syscall === 'connect');
const reason = (e) => { const last = causes(e).at(-1); return String((last && (last.message || last.code)) || e).slice(0, 160); };

/** ' (47 MB)', what a part costs to fetch. */
const mb = (id) => { const e = entry(id); return e ? ` (${Math.max(1, Math.round(e.size / MB))} MB)` : ''; };

/** One plain sentence for a part that is not here and could not be fetched. */
function failure(id, e) {
  const many = /tools$|servers$/.test(nameOf(id));
  const it = many ? 'them' : 'it';
  const what = `${capital(nameOf(id))} ${many ? 'are' : 'is'} not on this computer`;
  if (e.code === 'off') return `${what}, and Akron Code may not fetch ${it}: ${e.message}`;
  if (e.code === 'none') return `${what}, and there is no download for this kind of computer. Please install ${it}.`;
  if (e.code === 'offline') return `${what}, and there is no internet connection to fetch ${it}${mb(id)}. Akron Code tries again the next time it is needed.`;
  if (e.code === 'ENOSPC') return `${what}, and the disk is too full to fetch ${it}${mb(id)}.`;
  return `${what}, and fetching ${it} did not work (${reason(e)}). Akron Code tries again the next time it is needed.`;
}

function baseUrl() { return String(process.env.AKRON_PARTS_URL || list().base || '').replace(/\/*$/, '/'); }

/** Https from GitHub only. Another address counts just for a test on this computer; the SHA-256 holds either way. */
function allowedUrl(url) {
  const u = new URL(url);
  if (u.protocol === 'https:' && HOSTS.has(u.hostname)) return u.href;
  if (process.env.AKRON_PARTS_URL && u.protocol === 'http:' && u.hostname === '127.0.0.1') return u.href;
  throw problem('host', `refusing to load from ${u.hostname}`);
}

async function hashOf(file) {
  const h = crypto.createHash('sha256');
  for await (const c of fs.createReadStream(file)) h.update(c);
  return h.digest('hex');
}

/** Loads the rest of `e.file` into `part`; the bytes that are there already are not loaded again. */
async function loadOnce(e, part, onBytes, get) {
  let have = 0;
  try { have = (await fsp.stat(part)).size; } catch (_) {}
  if (have > e.size) { await fsp.rm(part, { force: true }); have = 0; }
  if (have === e.size) return;
  const stop = new AbortController();
  let stalled = null;
  const alive = () => { clearTimeout(stalled); stalled = setTimeout(() => stop.abort(), Number(process.env.AKRON_PARTS_STALL_MS) || STALL_MS); };
  alive();
  let out = null;
  try {
    const r = await get(allowedUrl(baseUrl() + e.file), { headers: { 'user-agent': 'AkronCode', 'accept-encoding': 'identity', ...(have ? { range: `bytes=${have}-` } : {}) }, signal: stop.signal });
    if (r.url) allowedUrl(r.url);
    if (r.status !== 200 && r.status !== 206) throw problem(`http${r.status}`, `the server answered ${r.status}`);
    if (have && (r.status === 200 || !new RegExp(`^bytes ${have}-`).test(r.headers.get('content-range') || ''))) { if (r.status === 206) throw problem('range', 'the server sent another piece than asked for'); have = 0; }
    out = await fsp.open(part, have ? 'a' : 'w');
    const reader = r.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      alive();
      have += value.length;
      if (have > e.size) throw problem('size', 'the file is larger than it should be');
      await out.write(Buffer.from(value));
      onBytes(have);
    }
  } finally {
    clearTimeout(stalled);
    if (out) await out.close();
  }
  if (have < e.size) throw problem('short', 'the connection broke');
}

/** Goes on for as long as each try brings something; three that bring nothing are enough (two without any connection): a job waits. */
async function load(e, part, onBytes, get) {
  const size = async () => { try { return (await fsp.stat(part)).size; } catch (_) { return 0; } };
  let had = await size();
  for (let n = 1; ; n++) {
    try { await loadOnce(e, part, onBytes, get); break; } catch (err) {
      const have = await size();
      if (have > had) n = 1;
      had = Math.max(had, have);
      const fixed = ['host', 'size', 'ENOSPC', 'EACCES', 'EPERM', 'EROFS'].includes(err.code) || /^http4(?!08|29)/.test(err.code || '');
      if (fixed || n >= TRIES || (looksOffline(err) && n >= 2)) throw looksOffline(err) ? problem('offline', 'no connection', err) : err;
      await new Promise((r) => setTimeout(r, Math.min(8000, (Number(process.env.AKRON_PARTS_WAIT_MS) || 1000) * 2 ** (n - 1))));
    }
  }
  if (await hashOf(part) !== e.sha256) { await fsp.rm(part, { force: true }); throw problem('hash', 'the file was not the one Akron Code expects, and it was thrown away'); }
}

/** Windows: the system's own tar; Git Bash's reads C:\ as the name of another computer. */
function tarBin() {
  const own = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return isWin() && isFile(own) ? own : 'tar';
}

async function unpack(file, into) {
  await fsp.mkdir(into, { recursive: true });
  const zlib = require('zlib');
  const tar = cp.spawn(tarBin(), ['-xf', '-', '-C', into], { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
  let said = '';
  tar.stderr.on('data', (d) => { said = (said + d).slice(-400); });
  const ended = new Promise((ok, no) => { tar.on('error', no); tar.on('close', (code) => (code === 0 ? ok() : no(problem(/No space left/i.test(said) ? 'ENOSPC' : 'unpack', `unpacking failed: ${said.trim() || code}`)))); });
  const fed = require('stream/promises').pipeline(fs.createReadStream(file), zlib.createZstdDecompress({ params: { [zlib.constants.ZSTD_d_windowLogMax]: 27 } }), tar.stdin);
  const [a, b] = await Promise.allSettled([ended, fed]);
  if (a.status === 'rejected') throw a.reason;
  // tar stops reading at the end of the archive, and what fills up its last block then finds nobody: no failure.
  if (b.status === 'rejected' && !['EPIPE', 'ECONNRESET', 'EOF', 'ERR_STREAM_PREMATURE_CLOSE'].includes(b.reason && b.reason.code)) throw b.reason;
}

/** A virus scanner holds new files for a moment on Windows: the move is tried again. */
async function move(from, to) {
  for (let n = 0; ; n++) {
    try { return await fsp.rename(from, to); } catch (e) {
      if (isDir(to)) { await fsp.rm(from, { recursive: true, force: true }); return undefined; }
      if (n >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code)) throw e;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
}

const runs = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

/** The app and the `akron` command can want the same part at once: the second waits for the first. */
async function alone(e, work) {
  const lock = at('.downloads', `${e.sha256}.lock`);
  await fsp.mkdir(path.dirname(lock), { recursive: true });
  for (;;) {
    try { await fsp.writeFile(lock, String(process.pid), { flag: 'wx' }); break; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      let pid = 0; let age = 0;
      try { pid = Number(await fsp.readFile(lock, 'utf8')); age = Date.now() - (await fsp.stat(lock)).mtimeMs; } catch (_) { continue; }
      if (pid ? pid === process.pid || !runs(pid) : age > 5000) { await fsp.rm(lock, { force: true }); continue; }
      await new Promise((r) => setTimeout(r, 300));
      if (isDir(at(e.id, e.version))) return;
    }
  }
  try { if (!isDir(at(e.id, e.version))) await work(); } finally { await fsp.rm(lock, { force: true }); }
}

const jobs = new Map();
const failedAt = new Map();
let getter = null;
let allowed = null;
/** Tests: another fetch, another answer of Settings › Network & Privacy. */
function configure({ fetch: f, netAllowed } = {}) { if (f !== undefined) getter = f; if (netAllowed !== undefined) allowed = netAllowed; }

function mayFetch() {
  if (allowed) return allowed();
  const net = require('./net-policy');
  return net.allowed('parts') ? '' : net.offMessage('parts');
}

function tell(id, patch) {
  const e = entry(id);
  events.emit('part', { type: 'part', id, name: nameOf(id), lang: (KINDS[id] || {}).lang || '', size: e ? e.size : 0, received: 0, ...patch });
}

/** What the person added to the Python or Node before this one comes along (own-packages.js). True when all of it did. */
async function bring(id, fresh) {
  const own = require('./own-packages');
  if (!own.IDS.includes(id) || process.platform === 'win32') return false;
  await own.note(fresh, id);
  const old = dirOf(id);
  try {
    const shipped = old && await own.noted(old);
    if (shipped) await own.carry(old, fresh, id, shipped, at(id, 'current'));
    await own.carry(at('added', id), fresh, id, new Set(), at(id, 'current'));
    return true;
  } catch (e) {
    console.error(`packages added to ${nameOf(id)} stay where they were:`, String(e && e.message).slice(0, 200));
    if (old) await fsp.writeFile(path.join(old, '.keep'), '').catch(() => {});
    return false;
  }
}

/** A Mac refuses a program whose signature is broken, and so does this: such a part is not put in place. An Intel Mac runs unsigned ones. */
async function signed(id, dir) {
  if (process.platform !== 'darwin') return;
  for (const rel of new Set(Object.values(KINDS[id].commands || {}).map((c) => c[0]))) {
    const f = await fsp.realpath(path.join(dir, rel)).catch(() => '');
    if (!f || !(await isMachO(f))) continue;
    await new Promise((ok, no) => cp.execFile('/usr/bin/codesign', ['--verify', '--strict', '-a', process.arch === 'arm64' ? 'arm64' : 'x86_64', f], { timeout: 60000 }, (err, out, said) => (err && !(process.arch === 'x64' && /not signed at all/.test(said)) ? no(problem('signature', `the signature of ${path.basename(f)} is not valid`)) : ok())));
  }
}
async function isMachO(f) { const h = await fsp.open(f); try { const { buffer } = await h.read(Buffer.alloc(4), 0, 4, 0); return ['cffaedfe', 'cafebabe'].includes(buffer.toString('hex')); } finally { await h.close(); } }

async function fetchPart(id) {
  const e = entry(id);
  if (!e) throw problem('none', 'no download');
  const off = mayFetch();
  if (off) throw problem('off', off);
  const part = at('.downloads', `${e.sha256}.part`);
  const fresh = at(id, `.new-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
  tell(id, { state: 'fetching' });
  await alone(e, async () => {
    let told = 0;
    await load(e, part, (n) => { const now = Date.now(); if (now - told > 250 || n === e.size) { told = now; tell(id, { state: 'fetching', received: n }); } }, getter || ((...a) => globalThis.fetch(...a)));
    tell(id, { state: 'unpacking', received: e.size });
    try {
      await unpack(part, fresh);
      await signed(id, fresh);
      const brought = await bring(id, fresh);
      await move(fresh, at(id, e.version));
      if (brought) await fsp.rm(at('added', id), { recursive: true, force: true }).catch(() => {});
    } finally { await fsp.rm(fresh, { recursive: true, force: true }).catch(() => {}); }
    await fsp.rm(part, { force: true });
  });
  await point(id, e.version);
  writeWhole(at('ready', id), dirOf(id) + '\n');
  return dirOf(id);
}

/** One download per part, however many ask. `quietly`: an older version is in use meanwhile, so a failure is no news. */
function start(id, quietly) {
  if (process.env.AKRON_WHO) { try { fs.appendFileSync(process.env.AKRON_WHO, `${Date.now()} START ${id} ${root()} ${new Error().stack.split('\n').slice(2, 14).join(' <')}\n`); } catch (_) {} }
  if (!jobs.has(id)) {
    jobs.set(id, fetchPart(id).then((dir) => { failedAt.delete(id); return { ok: true, dir }; }, (err) => { const r = { ok: false, code: err.code || 'failed', error: failure(id, err) }; failedAt.set(id, { at: Date.now(), ...r }); return r; })
      .then((r) => { jobs.delete(id); tell(id, r.ok || quietly ? { state: 'ready' } : { state: 'failed', code: r.code, error: r.error }); return r; }));
  }
  return jobs.get(id);
}

/**
 * The part, fetched when it is not here: { ok, dir } or { ok: false, code, error }. Everyone who asks while it is being
 * fetched waits for the same download. onNote gets the one line to show; a signal ends the waiting, not the download.
 */
async function need(id, { onNote, signal } = {}) {
  const here = dirOf(id);
  if (here) {
    const e = entry(id);
    if (e && !isDir(at(id, e.version))) want(id);
    return { ok: true, dir: here };
  }
  const job = start(id);
  const show = (ev) => { if (ev.id === id && onNote) onNote(noteOf(ev)); };
  events.on('part', show);
  let onAbort = null;
  try {
    return await Promise.race([job, ...(signal ? [new Promise((ok) => { onAbort = () => ok({ ok: false, code: 'stopped', error: 'Stopped.' }); if (signal.aborted) onAbort(); else signal.addEventListener('abort', onAbort, { once: true }); })] : [])]);
  } finally {
    events.off('part', show);
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/** "Fetching Python, 12 of 53 MB" */
function noteOf(ev) {
  if (ev.state === 'fetching') return `Fetching ${ev.name}, ${Math.round(ev.received / MB)} of ${Math.max(1, Math.round(ev.size / MB))} MB`;
  return ev.state === 'unpacking' ? `Unpacking ${ev.name}` : '';
}

/** How the last try went wrong, for half a minute: { code, error }; then null, and it can be tried again. */
const busy = (id) => jobs.has(id);
const failed = (id) => { const f = failedAt.get(id); return f && Date.now() - f.at < AGAIN_MS ? f : null; };

/** Fetch it, nobody waits. After a failure not again for half a minute, so a page that asks Git every second is no storm. */
function want(id) {
  const e = entry(id);
  if (!e || isDir(at(id, e.version)) || jobs.has(id) || failed(id)) return;
  start(id, Boolean(dirOf(id)));
}

/** Before work in a folder starts: a repository on a computer without Git. */
async function needForFolder(cwd, opts) { return missing('git') && gitWanted(['status'], cwd) ? need('git', opts) : { ok: true }; }

/** All of `ids` that this computer does not have (missing() below), one after the other. The first that fails ends it. */
async function needAll(ids, opts) {
  for (const id of ids) {
    if (!missing(id)) continue;
    const r = await need(id, opts);
    if (!r.ok) return r;
  }
  return { ok: true };
}

// ---- what stands in on PATH ----

const standIns = new Set();
/** Is this id one that neither the computer nor the app has, and that can be fetched? Known since paths.ensureTools(). */
const missing = (id) => (KINDS[id] && KINDS[id].commands ? standIns.has(id) : canFetch(id));

const sq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The stand-in for Git: a question about a repository, asked in a folder that is none, has its answer without Git. */
const NO_REPO = [
  '  case "$1" in rev-parse|status|branch|log|show|remote|ls-files|rev-list|symbolic-ref|for-each-ref|describe|worktree|stash|tag|reflog|merge-base|cat-file|show-ref)',
  '    R="$PWD"; while [ ! -e "$R/.git" ] && [ -n "$R" ]; do R="${R%/*}"; done',
  '    if [ -z "$R" ] && [ ! -e /.git ] && [ -z "$GIT_DIR" ] && [ ! -d "$PWD/objects" ]; then echo "fatal: not a git repository (or any of the parent directories): .git" >&2; exit 128; fi;;',
  '  esac',
];

function shText(id, command, windows) {
  const rel = KINDS[id].commands[command][windows ? 1 : 0];
  const name = capital(nameOf(id));
  const own = command === 'node' && !windows ? appNode() : '';
  return [
    '#!/bin/sh',
    `# Akron Code: ${name}, fetched the first time something needs it (electron/parts.js).`,
    `P=${sq(root())}; I=${id}; A="$P/ask/$I.$$"`,
    'have() { D=""; [ -f "$P/ready/$I" ] && read -r D < "$P/ready/$I"; [ -n "$D" ] && [ -x "$D/' + rel + '" ]; }',
    ...(own ? [`O=${sq(own)}; if ! have && [ -x "$O" ]; then exec "$O" "$@"; fi`] : []), // the app's own Node runs a script; npm is fetched
    'if ! have; then',
    '  if [ -n "$AKRON_PARTS_NOREPO" ]; then echo "fatal: not a git repository (or any of the parent directories): .git" >&2; exit 128; fi',
    `  if [ -n "$AKRON_PARTS_NEVER" ]; then echo "${name} is not on this computer." >&2; exit 127; fi`,
    ...(id === 'git' ? NO_REPO : []),
    '  if [ -n "$AKRON_WHO" ]; then echo "$(date +%s) STAND $0 $* | home $P | cwd $PWD | parent $PPID: $(ps -o args= -p $PPID 2>/dev/null) | grand: $(ps -o args= -p $(ps -o ppid= -p $PPID 2>/dev/null) 2>/dev/null | cut -c1-200) | vars $(env | grep AKRON_PARTS | cut -c1-60 | tr \'\\n\' \' \')" >> "$AKRON_WHO"; fi',
    `  if ! echo "$$" > "$A" 2>/dev/null; then echo "${name} is not on this computer, and it cannot be fetched from here." >&2; exit 127; fi`,
    `  if [ -n "$AKRON_PARTS_NOWAIT" ]; then echo "Akron Code is fetching ${nameOf(id)}." >&2; exit 127; fi`,
    '  trap \'rm -f "$A" "$A.no" "$A.by"; exit 130\' INT TERM HUP',
    '  N=0',
    '  until have; do',
    '    if [ -f "$A.no" ]; then cat "$A.no" >&2; rm -f "$A.no" "$A.by"; exit 127; fi',
    '    N=$((N+1))',
    `    if [ $N -gt "\${AKRON_PARTS_PATIENCE:-20}" ] && [ -f "$A" ]; then rm -f "$A"; echo "${name} is not on this computer. Akron Code fetches it when it is running." >&2; exit 127; fi`,
    `    if [ -f "$A.by" ] && read -r B < "$A.by" && ! kill -0 "$B" 2>/dev/null; then rm -f "$A.by"; echo "Akron Code was closed before ${nameOf(id)} was here." >&2; exit 127; fi`,
    '    if [ $N -gt 7200 ]; then exit 127; fi',
    '    sleep 0.5',
    '  done',
    '  rm -f "$A.by"; trap - INT TERM HUP',
    'fi',
    ...(id === 'git' && !windows ? ['export GIT_EXEC_PATH="$D/libexec/git-core" GIT_TEMPLATE_DIR="$D/share/git-core/templates" GIT_CONFIG_SYSTEM="$D/etc/gitconfig" PREFIX="$D"', 'if [ -f "$D/ssl/cacert.pem" ]; then export GIT_SSL_CAINFO="$D/ssl/cacert.pem"; fi'] : []),
    ...(id === 'node' && !windows ? ['PATH="$D/bin:$PATH"; export PATH'] : []),
    `if [ "$0" -ef "$D/${rel}" ]; then exec "$0" "$@"; fi`, // called by a name that leads to the real one by now: a Python environment is known by it
    `exec "$D/${rel}" "$@"`,
    '',
  ].join('\n');
}

function cmdText(id, command) {
  const rel = KINDS[id].commands[command][1].replace(/\//g, '\\');
  const name = capital(nameOf(id));
  const look = ['set "D="', `if exist "%P%\\ready\\${id}" set /p D=<"%P%\\ready\\${id}"`, `if defined D if exist "%D%\\${rel}" goto go`];
  return [
    '@echo off',
    `rem Akron Code: ${name}, fetched the first time something needs it (electron/parts.js).`,
    'setlocal',
    'set "P=%~dp0..\\.."',
    ...look,
    'if defined AKRON_PARTS_NOREPO goto norepo',
    'if defined AKRON_PARTS_NEVER goto never',
    `set "A=%P%\\ask\\${id}.%RANDOM%%RANDOM%"`,
    '>"%A%" echo 1',
    'if defined AKRON_PARTS_NOWAIT exit /b 127',
    'set N=0',
    ':wait',
    '"%SystemRoot%\\System32\\ping.exe" -n 2 127.0.0.1 >nul',
    ...look,
    'if exist "%A%.no" goto no',
    'set /a N+=1',
    'if %N% GTR 3600 exit /b 127',
    'if %N% GTR 10 if exist "%A%" goto off',
    'goto wait',
    ':no',
    'type "%A%.no" 1>&2',
    'del "%A%.no"',
    'exit /b 127',
    ':off',
    'del "%A%"',
    `echo ${name} is not on this computer. Akron Code fetches it when it is running. 1>&2`,
    'exit /b 127',
    ':never',
    `echo ${name} is not on this computer. 1>&2`,
    'exit /b 127',
    ':norepo',
    'echo fatal: not a git repository ^(or any of the parent directories^): .git 1>&2',
    'exit /b 128',
    ':go',
    `${/\.cmd$/.test(rel) ? 'call ' : ''}"%D%\\${rel}" %*`,
    'exit /b %ERRORLEVEL%',
    '',
  ].join('\r\n');
}

/** Writes the stand-in commands of a part; returns their folder. */
function standInDir(id) {
  const dir = at('bin', id);
  for (const c of Object.keys(KINDS[id].commands)) {
    const files = [[path.join(dir, c), shText(id, c, isWin())], ...(isWin() ? [[path.join(dir, `${c}.cmd`), cmdText(id, c)]] : [])];
    for (const [f, text] of files) {
      let now = '';
      try { now = fs.readFileSync(f, 'utf8'); } catch (_) {}
      if (now !== text) { writeWhole(f, text, 0o755); if (!isWin()) fs.chmodSync(f, 0o755); }
    }
  }
  return dir;
}

/** paths.ensureTools() says for each part whether something has to stand in for it. Returns the folder for PATH, or ''. */
function standIn(id, on) {
  if (!on || !canFetch(id)) { standIns.delete(id); return ''; }
  try { const d = standInDir(id); standIns.add(id); listen(); return d; } catch (_) { standIns.delete(id); return ''; }
}

/** The stand-in for `node` as a program to start, for callers that start Node by its path. */
function standInFor(command) {
  const id = COMMANDS.get(command);
  return id && standIns.has(id) ? path.join(at('bin', id), command + (isWin() ? '.cmd' : '')) : '';
}

let watching = null;
/** Answers the stand-ins: a file in ask/ is a wish for a part. */
function listen() {
  if (watching || process.env.AKRON_PARTS_NO_LISTEN) return;
  fs.mkdirSync(at('ask'), { recursive: true, mode: 0o700 });
  const look = () => {
    let names = [];
    try { names = fs.readdirSync(at('ask')); } catch (_) {}
    for (const n of names) {
      const id = n.replace(/\.[^.]*$/, '');
      if (/\.(no|by)$/.test(n) || !KINDS[id]) continue;
      try { fs.unlinkSync(at('ask', n)); } catch (_) { continue; }
      try { fs.writeFileSync(at('ask', `${n}.by`), `${process.pid}\n`); } catch (_) {}
      need(id).then((r) => { if (!r.ok) writeWhole(at('ask', `${n}.no`), r.error + '\n'); }).catch(() => {}).finally(() => { try { fs.unlinkSync(at('ask', `${n}.by`)); } catch (_) {} });
    }
  };
  watching = { timer: setInterval(look, 1000), w: null };
  watching.timer.unref();
  try { watching.w = fs.watch(at('ask'), look); watching.w.unref(); watching.w.on('error', () => {}); } catch (_) {}
  look();
}

// ---- the app's own calls ----

/** The environment for a program that Akron Code starts on its own account: what it lacks is not fetched. */
const quiet = (env) => ({ ...(env || process.env), AKRON_PARTS_NEVER: '1' });

const PROBE = /^(-v|-V|--version|version)$/;
const OPTS = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Does this Git call need Git? Only inside a repository, or when it makes one: a folder without one is no reason to load. */
function gitWanted(args, cwd) {
  let dir = cwd || process.cwd();
  let i = 0;
  for (; i < args.length && /^-/.test(args[i]); i++) {
    if (/^--git-dir/.test(args[i])) return true;
    if (args[i] === '-C') { dir = path.resolve(dir, String(args[i + 1] || '')); i++; } else if (args[i] === '-c' || args[i] === '--work-tree') i++;
  }
  if (/^(init|clone|ls-remote)$/.test(args[i] || '')) return true;
  if (args[i] === 'config' || args[i] === undefined) return false;
  for (let d = path.resolve(String(dir)); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git')) || isFile(path.join(d, 'HEAD')) && isDir(path.join(d, 'objects'))) return true;
    if (d === path.dirname(d)) return false;
  }
}

/** 'go' (not about a part), 'wait' (start the stand-in), 'norepo', or 'absent' (as on a computer without the program). */
function plan(file, args, opts) {
  if (!standIns.size) return { how: 'go' };
  const f = String(file || '');
  const own = path.dirname(path.dirname(f)) === at('bin');
  const command = (own ? path.basename(f) : f).replace(/\.(exe|cmd)$/i, '');
  const id = COMMANDS.get(command);
  if (!id || !standIns.has(id) || (!own && f !== path.basename(f)) || (command === 'node' && appNode())) return { how: 'go' };
  if ((args.length === 1 && PROBE.test(args[0])) || (opts && opts.env && opts.env.AKRON_PARTS_NEVER)) return { how: 'absent', id, command };
  if (id === 'git' && !gitWanted(args.map(String), opts && opts.cwd)) return { how: 'norepo', id, command };
  return { how: 'wait', id, command };
}

const notThere = (what, command) => Object.assign(new Error(`${what} ${command} ENOENT`), { errno: -2, code: 'ENOENT', syscall: `${what} ${command}`, path: command });
const noRepo = 'fatal: not a git repository (or any of the parent directories): .git\n';

/**
 * The app's own calls of a missing command. One that can wait starts the stand-in. One that holds the whole app up until
 * it is answered (spawnSync, execFileSync) must not wait for a download that only the app itself can make: it is told
 * what it would hear on a computer without the program, and the part is on its way for the next time.
 */
function install(target = cp) {
  if (target.__akronParts) return;
  Object.defineProperty(target, '__akronParts', { value: true });
  const split = (a) => { const has = Array.isArray(a[1]); const args = has ? a[1] : []; const k = has || (a[1] == null && a.length > 2) ? 2 : 1; return { args, k, opts: OPTS(a[k]) ? a[k] : undefined }; };
  for (const name of ['spawn', 'execFile']) {
    const orig = target[name];
    const wrapped = function akronPart(...a) {
      const { args, k, opts } = split(a);
      if (opts && opts.shell) return orig.apply(this, a);
      const p = plan(a[0], args, opts);
      if (p.how === 'go') return orig.apply(this, a);
      if (p.how === 'absent') return orig.call(this, at('bin', p.id, `no-${p.command}`), ...a.slice(1));
      const next = [standInFor(p.command), args, { ...(opts || {}), ...(p.how === 'norepo' ? { env: { ...((opts && opts.env) || process.env), AKRON_PARTS_NOREPO: '1' } } : {}) }, ...a.slice(opts || a[k] === undefined ? k + 1 : k)];
      if (p.how === 'wait') want(p.id);
      return orig.apply(this, next);
    };
    const { custom } = require('util').promisify;
    const promised = orig[custom];
    if (promised) {
      wrapped[custom] = (...a) => {
        const { args, opts } = split(a);
        if ((opts && opts.shell) || plan(a[0], args, opts).how === 'go') return promised(...a);
        return new Promise((ok, no) => { wrapped(...a, (err, stdout, stderr) => (err ? no(Object.assign(err, { stdout, stderr })) : ok({ stdout, stderr }))); });
      };
    }
    target[name] = wrapped;
  }
  for (const name of ['spawnSync', 'execFileSync', 'execSync']) {
    const orig = target[name];
    target[name] = function akronPartSync(...a) {
      if (!standIns.size) return orig.apply(this, a);
      const { args, k, opts } = split(a);
      const p = name === 'execSync' || (opts && opts.shell) ? { how: 'go' } : plan(a[0], args, opts);
      if (p.how === 'go') return orig.call(this, ...a.slice(0, k), { ...(opts || {}), env: { ...((opts && opts.env) || process.env), AKRON_PARTS_NOWAIT: '1' } }, ...a.slice(k + 1));
      if (p.how === 'wait') want(p.id);
      const text = Boolean(opts && opts.encoding && opts.encoding !== 'buffer');
      const as = (s) => (text ? s : Buffer.from(s));
      const r = p.how === 'norepo' ? { pid: 0, status: 128, signal: null, stdout: as(''), stderr: as(noRepo), output: [null, as(''), as(noRepo)] } : { pid: 0, status: null, signal: null, stdout: null, stderr: null, output: null, error: notThere('spawnSync', p.command) };
      if (name === 'spawnSync') return r;
      throw r.error || Object.assign(new Error(`Command failed: git ${args.join(' ')}\n${noRepo}`), r);
    };
  }
}

// ---- which parts a command line or a script starts ----

const BEFORE = /^(sudo|env|time|nohup|exec|command|nice|xargs|then|do|else|if|while|until|!|\{|\()$/;

/** The parts named in command position: `cd x && python3 a.py | node b.js` → python, node. A word inside a text is none. */
function idsIn(command) {
  const out = new Set();
  let segs = [];
  try { segs = require('./permissions').splitCommand(String(command || '')); } catch (_) { segs = String(command || '').split(/&&|\|\||[;|\n]/); }
  for (const s of segs) {
    const words = s.trim().split(/\s+/);
    if (words[0] === 'command' && /^-[vV]$/.test(words[1] || '')) continue;
    while (words.length && (/^\w+=/.test(words[0]) || BEFORE.test(words[0]) || /^-/.test(words[0]))) words.shift();
    const w = String(words[0] || '').replace(/^["'({]+|["')}]+$/g, '').replace(/\.exe$/i, '');
    if (COMMANDS.has(w) && !(w === 'node' && appNode())) out.add(COMMANDS.get(w));
  }
  return [...out];
}

/** The part a script file runs on, from its first line (an npm command: node; a pip one: python). */
function idOfScript(file) {
  let head = '';
  try { const fd = fs.openSync(file, 'r'); try { const b = Buffer.alloc(512); head = b.toString('utf8', 0, fs.readSync(fd, b, 0, 512, 0)); } finally { fs.closeSync(fd); } } catch (_) { return ''; }
  if (/^#!.*\bnode\b/.test(head) || /^exec node /m.test(head) || /^@echo off\s+node "/i.test(head) || /%dp0%\\node\.exe/i.test(head)) return 'node';
  return /^#!.*\bpython3?\b/.test(head) ? 'python' : '';
}

/** The part this program file cannot run without and that is not here yet, or ''. */
function lacks(file) { if (!standIns.size) return ''; const id = idOfScript(file); return id && missing(id) && !(id === 'node' && appNode()) ? id : ''; }

/**
 * The parts that starting this one program takes. A program that is there under its full path is asked for nothing, whatever
 * its name: REA's daily upkeep started a Node of this computer, and the app's own was fetched for it as well (2 Jan 2027).
 * Only a script beside which there is no Node (npm, npx) still needs one.
 */
function idsOf(file) {
  const f = String(file || '');
  const ids = idsIn(path.basename(f).replace(/\.cmd$/i, ''));
  if (!ids.length || !path.isAbsolute(f) || path.dirname(path.dirname(f)) === at('bin') || !isFile(f)) return ids;
  return lacks(f) && !isFile(path.join(path.dirname(f), isWin() ? 'node.exe' : 'node')) ? ids : [];
}

/** The part with this language server (lsp-registry id), or ''. */
const idOfServer = (server) => Object.keys(KINDS).find((id) => (KINDS[id].servers || []).includes(server)) || '';
/** Folders of the language servers fetched so far, each laid out like an npm install. */
const serverRoots = () => Object.keys(KINDS).filter((id) => KINDS[id].servers).map(dirOf).filter(Boolean);

/** Half files and folders of a run that was cut off, and versions the app does not use any more. */
/** Packages kept from the Python or Node inside an earlier Akron Code: their owner uses it, so it is fetched without waiting for a job. Not when the owner took the part off (parts-store.js: .later). */
async function needOwn() { for (const id of require('./own-packages').IDS) if (isDir(at('added', id)) && !isFile(at('added', id, '.later')) && missing(id)) await need(id); }

async function tidy() {
  const old = async (dir, test) => { let names = []; try { names = await fsp.readdir(dir); } catch (_) {} for (const n of names) if (await test(n)) await fsp.rm(path.join(dir, n), { recursive: true, force: true }).catch(() => {}); };
  const age = async (f) => { try { return Date.now() - (await fsp.stat(f)).mtimeMs; } catch (_) { return 0; } };
  const wanted = new Set(Object.keys(KINDS).map((id) => (entry(id) || {}).sha256));
  await old(at('.downloads'), async (n) => !wanted.has(n.split('.')[0]) && await age(at('.downloads', n)) > 36e5);
  await old(at('ask'), async (n) => await age(at('ask', n)) > 36e5);
  for (const id of Object.keys(KINDS)) {
    const e = entry(id);
    if (e && isDir(at(id, e.version))) await point(id, e.version);
    await old(at(id), async (n) => (n.startsWith('.new-') ? !runs(Number(n.split('-')[1])) : Boolean(e) && n !== e.version && n !== 'current' && !fs.existsSync(at(id, n, '.keep')) && isDir(at(id, e.version))));
  }
}

module.exports = {
  KINDS, events, root, list, entry, dirOf, canFetch, missing, failed, busy, need, needAll, forScripts, needForFolder, off: mayFetch, want, configure, install, standIn, standInFor, standInDir, listen, plan, gitWanted,
  idsIn, idsOf, idOfScript, lacks, quiet, idOfServer, serverRoots, nameOf, noteOf, tidy, needOwn, _load: load, _reset() { manifest = null; standIns.clear(); jobs.clear(); failedAt.clear(); if (watching) { clearInterval(watching.timer); if (watching.w) watching.w.close(); watching = null; } },
};
