'use strict';
/**
 * No test finds or starts an AI program of the person who runs it (claude, codex, cursor-agent …). On 1 January 2027 a
 * test started one in its made-up home: it found no sign-in there and opened its maker's login page in that person's
 * browser, again and again. A made-up HOME hides ~/.local/bin, but PATH still led there, and the app looks into
 * /opt/homebrew/bin in any case. (The same idea as test/helpers/no-ai.js of SwoopDive.)
 *   1. They are not found: for the questions "is it there?" of the code under test they are not there, as on GitHub's machines.
 *   2. They are not started: in PATH a program of the same name that only refuses stands before them, and whoever starts
 *      one by its full path gets an error and a red test file.
 * It holds for the Node processes that a test starts too. A program of such a name in a temporary folder is the test's own.
 * seal-home.js loads this first. Nothing here starts a program.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');

const AIS = ['claude', 'codex', 'grok', 'agent', 'cursor-agent', 'copilot', 'kimi', 'opencode', 'gemini', 'agy', 'antigravity', 'zcode'];
const win = process.platform === 'win32';
const ROOT = path.join(__dirname, '..', '..');
const real = (f) => { try { return realpath(f); } catch (_) { return path.resolve(f); } };
const realpath = fs.realpathSync.native; const statSync = fs.statSync; const existsSync = fs.existsSync; const accessSync = fs.accessSync;
const inside = (f, d) => { const r = path.relative(d, f); return Boolean(r) && !r.startsWith('..') && !path.isAbsolute(r); };
const temps = () => [os.tmpdir(), ...first, ...(win ? [] : ['/tmp', '/private/tmp', '/var/folders', '/private/var/folders'])];
const first = [os.tmpdir(), real(os.tmpdir())];

/** The name of an AI program when this path ends in one, else ''. */
function aiOf(file) {
  const n = path.basename(String(file || '')).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, '');
  return AIS.includes(n) ? n : '';
}
/** Is it one that a test did not make? This repository can itself lie in a temporary folder. */
function theirs(file) {
  if (!aiOf(file)) return false;
  const f = path.resolve(String(file));
  if (inside(f, shelf) || (process.env.AKRON_NO_AI_ALSO && inside(f, process.env.AKRON_NO_AI_ALSO))) return true; // the second: for test/no-ai.test.js, whose "real" ones are made up too
  if (inside(f, ROOT)) return false;
  return !temps().some((d) => inside(f, d));
}

// The programs that only refuse. One folder for the whole run: a process that was started by a test takes it over.
const top = !process.env.AKRON_NO_AI;
const shelf = process.env.AKRON_NO_AI || path.join(real(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-no-ai-'))), 'bin');
const says = (n) => `A test may not start ${n} (test/helpers/no-ai.js).`;
if (top) {
  fs.mkdirSync(shelf, { recursive: true });
  for (const n of AIS) {
    if (win) fs.writeFileSync(path.join(shelf, `${n}.cmd`), `@echo ${says(n).replace(/[()]/g, '^$&')} 1>&2\r\n@exit /b 97\r\n`);
    else fs.writeFileSync(path.join(shelf, n), `#!/bin/sh\necho '${says(n)}' >&2\nexit 97\n`, { mode: 0o755 });
  }
  process.on('exit', () => { try { fs.rmSync(path.dirname(shelf), { recursive: true, force: true }); } catch (_) { /* in use */ } });
}

/** PATH with the shelf before the first folder that holds a real one, or behind everything (the app looks further after PATH). */
function withShelf(list) {
  const dirs = String(list || '').split(path.delimiter).filter((d) => d && d !== shelf);
  const at = dirs.findIndex((d) => path.isAbsolute(d) && AIS.some((n) => (win ? ['.exe', '.cmd', '.bat'] : ['']).some((e) => theirs(path.join(d, n + e)) && existsSync(path.join(d, n + e)))));
  dirs.splice(at < 0 ? dirs.length : at, 0, shelf);
  return dirs.join(path.delimiter);
}
const pathKey = (env) => Object.keys(env).find((k) => (win ? k.toUpperCase() === 'PATH' : k === 'PATH')) || 'PATH';
const LOAD = `--require ${JSON.stringify(__filename.replace(/\\/g, '/'))}`;
const isNode = (file) => /^node(?:\.exe)?$/i.test(path.basename(String(file || ''))) || String(file) === process.execPath;
/** The environment that a program of a test is started with. */
function kept(env, file) {
  const e = { ...env }; const k = pathKey(e);
  if (k in e) e[k] = withShelf(e[k]); // without a PATH the system has its own places, and no AI program lies there
  e.AKRON_NO_AI = shelf;
  if (isNode(file) && !String(e.NODE_OPTIONS || '').includes('no-ai.js')) e.NODE_OPTIONS = `${e.NODE_OPTIONS || ''} ${LOAD}`.trim();
  return e;
}

/* 1. Not found. */
const gone = (f, call) => Object.assign(new Error(`ENOENT: no such file or directory, ${call} '${f}'`), { code: 'ENOENT', errno: -2, syscall: call, path: String(f) });
const asPath = (f) => (typeof f === 'string' ? f : f instanceof URL && f.protocol === 'file:' ? require('url').fileURLToPath(f) : '');
fs.existsSync = function (f) { return theirs(asPath(f)) ? false : existsSync.call(this, f); };
fs.statSync = function (f, o) { if (theirs(asPath(f))) { if (o && o.throwIfNoEntry === false) return undefined; throw gone(f, 'stat'); } return statSync.call(this, f, o); };
fs.accessSync = function (f, m) { if (theirs(asPath(f))) throw gone(f, 'access'); return accessSync.call(this, f, m); };

/* 2. Not started. */
const tried = [];
/** The full path of the program that would run, or ''. */
function resolved(file, env) {
  const name = String(file || '').trim().replace(/^"([^"]+)".*$/s, '$1'); const plain = name.split(/\s+/)[0];
  const ai = aiOf(name) ? name : aiOf(plain) ? plain : ''; if (!ai) return '';
  if (/[\\/]/.test(ai)) return path.resolve(ai);
  const ext = win ? ['.exe', '.cmd', '.bat', ''] : [''];
  return String(env[pathKey(env)] || '').split(path.delimiter).filter((d) => path.isAbsolute(d)).flatMap((d) => ext.map((e) => path.join(d, ai + e))).find((f) => existsSync(f)) || '';
}
function refuse(file, env) {
  const f = resolved(file, env);
  if (!f || inside(f, shelf) || !theirs(f) || !existsSync(f)) return;
  const e = Object.assign(new Error(`${says(aiOf(f))} It lies at ${f}.`), { code: 'NO_AI' }); tried.push(e); throw e;
}
const isO = (x) => Boolean(x) && typeof x === 'object' && !Array.isArray(x);
for (const k of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  const was = cp[k];
  const now = function (file, ...rest) {
    const at = rest.findIndex(isO); const given = at >= 0 && rest[at].env ? rest[at].env : process.env;
    const env = kept(given, k === 'fork' ? process.execPath : file);
    if (k !== 'fork') refuse(file, env);
    if (at >= 0) rest[at] = { ...rest[at], env };
    else { const cb = rest.findIndex((x) => typeof x === 'function' || x === undefined || x === null); rest.splice(cb < 0 ? rest.length : cb, cb >= 0 && typeof rest[cb] !== 'function' ? 1 : 0, { env }); }
    return was.call(this, file, ...rest);
  };
  for (const s of Object.getOwnPropertySymbols(was)) { // util.promisify(execFile) goes its own way
    const d = Object.getOwnPropertyDescriptor(was, s);
    if (s === require('util').promisify.custom && typeof d.value === 'function') {
      d.value = (file, ...rest) => { let child; const p = new Promise((ok, no) => { child = now(file, ...rest, (err, stdout, stderr) => (err ? no(Object.assign(err, { stdout, stderr })) : ok({ stdout, stderr }))); }); p.child = child; return p; };
    }
    Object.defineProperty(now, s, d);
  }
  cp[k] = now;
}
require('module').syncBuiltinESMExports();
process.env[pathKey(process.env)] = withShelf(process.env[pathKey(process.env)]);
process.env.AKRON_NO_AI = shelf;
process.on('exit', () => { if (tried.length && process.env.NODE_TEST_CONTEXT && !process.exitCode) { console.error(tried[0].stack); process.exitCode = 1; } });

module.exports = { AIS, shelf, tried, theirs, withShelf };
