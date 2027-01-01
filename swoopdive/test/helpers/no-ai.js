'use strict';
/**
 * No test may find or start an AI program of the person who runs it (claude, codex, cursor-agent …). On 1 January 2027 one was started in the made-up home of the tests, had no login there, and opened the
 * maker's sign-in page in the browser of that person again and again: a made-up HOME hides ~/.local/bin, but the PATH still led there, and /opt/homebrew/bin is looked at in any case.
 *   1. They are not found: what looks for them (src/first-file.js) does not see them, and in the PATH stand programs of the same names first that only refuse.
 *   2. They are not started: whoever tries it all the same gets an error, and the test file is red.
 *   3. What a test file has started ends with it.
 * It holds for every Node process that a test starts, too, also when the test gives it a PATH or an environment of its own, or has changed its own after this was loaded. A program of such a name that a test has made itself, in a temporary folder, is none of theirs.
 * A script that is started by hand, by its name, may ask for one of them: SWOOPDIVE_REAL_AI=cursor-agent. For a test that counts nothing.
 */
const fs = require('fs'); const os = require('os'); const path = require('path'); const cp = require('child_process');
const AIS = ['claude', 'codex', 'grok', 'agent', 'cursor-agent', 'gemini', 'kimi', 'copilot', 'opencode'];
const test = !!process.env.NODE_TEST_CONTEXT; const wanted = new Set(test ? [] : String(process.env.SWOOPDIVE_REAL_AI || '').split(',').map((s) => s.trim()).filter(Boolean));
const real = (f) => { try { return fs.realpathSync(f); } catch (_) { return path.resolve(f); } };
const MADE = [...new Set([os.tmpdir(), real(os.tmpdir())])]; const inside = (f, d) => { const r = path.relative(d, f); return !!r && !r.startsWith('..') && !path.isAbsolute(r); };
/** The name of an AI program, when this file would be one; '' for everything else. */
const aiOf = (f) => { const n = path.basename(String(f || '').replace(/\\/g, '/')).toLowerCase().replace(/\.(?:exe|cmd|bat|ps1)$/, ''); return AIS.includes(n) && !wanted.has(n) ? n : ''; };
const top = !process.env.SWOOPDIVE_NO_AI; const shelf = process.env.SWOOPDIVE_NO_AI || path.join(real(fs.mkdtempSync(path.join(os.tmpdir(), 'swoopdive-no-ai-'))), 'bin');
/** Somebody's own, or one that only refuses? What a test made in a temporary folder is its own. */
const theirs = (f) => !!aiOf(f) && (inside(path.resolve(f), shelf) || !MADE.some((d) => inside(path.resolve(f), d)));

const LOADS = `--require "${__filename.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`; const PATHS = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'PATH';
if (top) {
  fs.mkdirSync(shelf); const says = (n) => `A test may not start ${n} (test/helpers/no-ai.js).`;
  for (const n of AIS.filter((x) => !wanted.has(x))) { fs.writeFileSync(path.join(shelf, n), `#!/bin/sh\necho '${says(n)}' >&2\nexit 97\n`, { mode: 0o755 }); if (process.platform === 'win32') fs.writeFileSync(path.join(shelf, `${n}.cmd`), `@echo ${says(n).replace(/[()]/g, '^$&')} 1>&2\r\n@exit /b 97\r\n`); }
  process.env.SWOOPDIVE_NO_AI = shelf; process.env[PATHS] = [shelf, process.env[PATHS]].filter(Boolean).join(path.delimiter);
  process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS || ''} ${LOADS}`.trim();
}

/* 1. Not found: whoever asks for the first of these files is asked without them. The real folders of editors, where copies lie too, are read through the same place. */
const at = require.resolve('../../src/first-file'); const first = require(at);
const hidden = (all) => first(all.filter((f) => !theirs(f))); hidden.sizes = first.sizes; hidden.namesIn = (d) => first.namesIn(d).filter((n) => !(/^(?:anthropic\.claude-code|openai\.chatgpt)-/i.test(n) && !MADE.some((m) => inside(path.resolve(d), m))));
require.cache[at].exports = hidden;

/* 2. Not started, 3. and ended. */
const tried = []; const alive = new Set();
function look(file, o) {
  const name = String(file || '').trim().replace(/^"([^"]+)".*$/s, '$1'); const plain = name.split(/\s+/)[0]; const ai = aiOf(name) ? name : aiOf(plain) ? plain : ''; if (!ai) return;
  let f = ai; if (!/[\\/]/.test(ai)) { const env = (o && o.env) || process.env; const list = String(env[Object.keys(env).find((k) => k.toLowerCase() === 'path')] || '').split(path.delimiter); f = list.filter((d) => path.isAbsolute(d)).flatMap((d) => ['', ...(process.platform === 'win32' ? ['.exe', '.cmd'] : [])].map((e) => path.join(d, ai + e))).find((x) => { try { return fs.statSync(x).isFile(); } catch (_) { return false; } }); if (!f) return; } // not there at all: then it is not started either
  if (!theirs(f) || !fs.existsSync(f)) return; const e = new Error(`A test may not start ${aiOf(f)} (${f}): see test/helpers/no-ai.js.`); e.code = 'NO_AI'; tried.push(e); throw e;
}
const isO = (x) => x && typeof x === 'object' && !Array.isArray(x);
/** What a program is started with: the folder of the refusing ones first, and for a Node process this file. Whatever the test has done to PATH and NODE_OPTIONS meanwhile. */
function kept(env) {
  const e = { ...env }; const k = Object.keys(e).find((x) => x.toLowerCase() === 'path') || 'PATH'; const all = String(e[k] || '').split(path.delimiter).filter((d) => d && d !== shelf); e[k] = [shelf, ...all].join(path.delimiter); e.SWOOPDIVE_NO_AI = shelf;
  if (!String(e.NODE_OPTIONS || '').includes('no-ai.js')) e.NODE_OPTIONS = `${e.NODE_OPTIONS || ''} ${LOADS}`.trim(); return e;
}
const raw = { spawn: cp.spawn, spawnSync: cp.spawnSync }; // for the test of this file, with programs of its own
for (const k of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  const was = cp[k]; const now = function (file, ...rest) { if (k !== 'fork') look(file, rest.find(isO)); const i = rest.findIndex(isO); const env = kept((i >= 0 && rest[i].env) || process.env); if (i >= 0) rest[i] = { ...rest[i], env }; else { const f = rest.findIndex((x) => typeof x === 'function'); const at1 = f >= 0 ? f : rest.length; if (rest[at1 - 1] == null && at1 > 0 && !(k.startsWith('exec') && !/File/.test(k))) rest[at1 - 1] = { env }; else rest.splice(at1, 0, { env }); } const c = was.call(this, file, ...rest); if (c && typeof c.kill === 'function' && typeof c.on === 'function') { alive.add(c); c.on('exit', () => alive.delete(c)); c.on('error', () => { if (!c.pid) alive.delete(c); }); } return c; };
  for (const s of Object.getOwnPropertySymbols(was)) Object.defineProperty(now, s, Object.getOwnPropertyDescriptor(was, s)); cp[k] = now; // util.promisify(execFile) has a way of its own
}
require('module').syncBuiltinESMExports();
process.on('exit', () => {
  for (const c of alive) { try { c.kill('SIGKILL'); } catch (_) { /* gone */ } }
  if (top) { try { fs.rmSync(path.dirname(shelf), { recursive: true, force: true }); } catch (_) { /* in use */ } }
  if (tried.length && test && !process.exitCode) { console.error(tried[0].stack); process.exitCode = 1; }
});
if (top && test) for (const s of ['SIGTERM', 'SIGHUP']) process.once(s, () => process.exit(143)); // a test file that takes too long is ended this way, and what it started would stay
module.exports = { AIS, theirs, shelf, tried, alive, raw };
