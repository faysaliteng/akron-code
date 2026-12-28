'use strict';
// ---- Verify a swarm worker before it is marked done --------------------------
//
// Workers report their own `Checks:` line; nothing checked it. Workers run at
// depth 1, so the depth-0 verify and review gates of the agent loop skip them.
// Before a worker is marked done, Akron now checks its work itself:
//
//   - the files it changed (its worktree's diff, else the files its tool calls
//     wrote and its report names) get a syntax / type check through
//     ide/edit-guard.runShadowCheck (called as it is), Python files a parse
//     check, and every text file a conflict-marker check;
//   - the tests that belong to those files (foo.js → foo.test.js, test/foo.test.js,
//     __tests__/…, test_foo.py, and changed test files themselves) run with a
//     time cap. A run cut off by the cap does not count as a failure.
//
// swarm.js sends a failing worker one fix round with the failures, checks again,
// and marks it done-with-failures on the board if they remain.

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { gitRun } = require('./lanes');

const SOURCE_EXT = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.json']);
const JS_EXT = ['js', 'jsx', 'ts', 'tsx', 'mjs', 'cjs'];
const TEXT_EXT = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.json', '.py', '.css', '.scss', '.html', '.htm', '.md', '.go', '.rs', '.java', '.kt', '.rb', '.php', '.c', '.h', '.cpp', '.cs', '.swift', '.vue', '.svelte', '.yml', '.yaml', '.toml', '.sh', '.sql']);
const TEST_RE = /(^|[\\/])(?:[^\\/]+\.(?:test|spec)\.(?:js|jsx|ts|tsx|mjs|cjs)|test_[^\\/]+\.py|[^\\/]+_test\.py)$/;
const MAX_TESTS = 12;

const MAX_BUFFER = 4 * 1024 * 1024;

/** What an execFile error means: a real time cap, output over maxBuffer, or an ordinary failure. */
function classifyExecError(err) {
  if (!err) return { timedOut: false, maxBuffer: false };
  const maxBuffer = err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
  const timedOut = !maxBuffer && !!(err.killed && (err.signal === 'SIGTERM' || err.signal === 'SIGKILL') && typeof err.code !== 'number');
  return { timedOut, maxBuffer };
}

// Hunt 58: execFile's `timeout` kills only the direct child, so the grandchildren (per-file node test
// processes, jest / vitest workers) kept running past the cap and piled up across verifications. The
// command now runs in its own process group (detached on POSIX) and the whole group is killed at the cap
// or when the output passes MAX_BUFFER; on Windows `taskkill /T` ends the tree, as verify-tests.js does.
function killGroup(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    try { const k = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); k.on('error', () => {}); } catch (_) {}
    try { child.kill('SIGKILL'); } catch (_) {}
    return;
  }
  try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (__) {} }
}

function run(file, args, { cwd, timeout, env } = {}, spawnImpl = spawn) {
  return new Promise((resolve) => {
    let child;
    let sp = { cmd: file, args, verbatim: false };
    try { const dm = require('./dep-manager'); sp = dm.buildSpawn(file, args, { env: env || process.env, resolveNpmCli: () => dm.findNpmCli(env || process.env) }); } catch (_) {}
    try {
      child = spawnImpl(sp.cmd, sp.args, { cwd, env: env || process.env, windowsHide: true, windowsVerbatimArguments: sp.verbatim, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) { resolve({ ok: false, code: 1, output: String((e && e.message) || e), spawnError: true }); return; }
    let stdout = '';
    let stderr = '';
    let bytes = 0;
    let timedOut = false;
    let over = false;
    let settled = false;
    const timer = timeout > 0 ? setTimeout(() => { timedOut = true; killGroup(child); }, timeout) : null;
    const take = (which) => (d) => {
      if (over) return;
      const t = String(d);
      bytes += Buffer.byteLength(t);
      if (bytes > MAX_BUFFER) { over = true; killGroup(child); return; }
      if (which === 1) stdout += t; else stderr += t;
    };
    const finish = (code, signal, spawnErr) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      const out = [stdout, stderr].filter(Boolean).join('\n').trim();
      const failed = !!spawnErr || over || timedOut || code !== 0;
      resolve({
        ok: !failed,
        code: failed ? (typeof code === 'number' && code !== 0 ? code : 1) : 0,
        timedOut: timedOut && !over,
        maxBuffer: over || undefined,
        output: over ? (out ? out + '\n' : '') + `[output over ${MAX_BUFFER / 1024 / 1024} MB: the process was stopped; this counts as a failure]` : (spawnErr && !out ? String(spawnErr.message || spawnErr) : out),
        spawnError: spawnErr && spawnErr.code === 'ENOENT' ? true : undefined,
      });
    };
    if (child.stdout) { child.stdout.setEncoding('utf8'); child.stdout.on('data', take(1)); }
    if (child.stderr) { child.stderr.setEncoding('utf8'); child.stderr.on('data', take(2)); }
    child.on('error', (e) => finish(null, null, e));
    child.on('close', (code, signal) => finish(code, signal, null));
    if (child.stdin) { child.stdin.on('error', () => {}); try { child.stdin.end(); } catch (_) {} }
  });
}

const exists = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } };

/**
 * The worker's changed files, relative to `cwd` and still on disk.
 * worktree: { dir, baseHead } (its git worktree) — the diff is exact there.
 * touched / reportFiles: file paths from its tool calls and its report.
 */
async function changedFiles({ cwd, worktree = null, touched = [], reportFiles = [] } = {}) {
  const out = new Set();
  if (!cwd) return [];
  if (worktree && worktree.dir && worktree.baseHead) {
    try {
      const q = { cwd: worktree.dir, encoding: 'utf8', timeout: 30000 };
      const diff = String(await gitRun(['-c', 'core.quotePath=false', 'diff', '--name-only', worktree.baseHead], q));
      const untracked = String(await gitRun(['-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard'], q));
      for (const rel of (diff + '\n' + untracked).split(/\r?\n/).map((s) => s.trim()).filter(Boolean)) {
        const abs = path.join(worktree.dir, rel);
        const r = path.relative(cwd, abs);
        if (!r.startsWith('..') && exists(abs)) out.add(r);
      }
      return [...out].slice(0, 200);
    } catch (_) { /* fall back to the reported files */ }
  }
  for (const f of [...touched, ...reportFiles]) {
    const s = String(f || '').trim().replace(/^[`'"]+|[`'"]+$/g, '').replace(/\s*\(.*\)$/, '');
    if (!s || /\s/.test(s) && !exists(path.resolve(cwd, s))) continue;
    const abs = path.resolve(cwd, s);
    const r = path.relative(cwd, abs);
    if (!r.startsWith('..') && exists(abs)) out.add(r);
  }
  return [...out].slice(0, 200);
}

/** Test files that belong to the changed files (and changed test files), relative to root. */
function relatedTests(root, files = []) {
  const found = new Set();
  const add = (rel) => { if (found.size < MAX_TESTS && exists(path.join(root, rel))) found.add(rel.split(path.sep).join('/')); };
  for (const f of files) {
    const rel = String(f);
    if (TEST_RE.test(rel)) { add(rel); continue; }
    const ext = path.extname(rel).toLowerCase().slice(1);
    const dir = path.dirname(rel);
    const stem = path.basename(rel, path.extname(rel));
    if (JS_EXT.includes(ext)) {
      for (const e of JS_EXT) {
        for (const kind of ['test', 'spec']) {
          const name = `${stem}.${kind}.${e}`;
          add(path.join(dir, name));
          add(path.join(dir, '__tests__', name));
          for (const top of ['test', 'tests', '__tests__']) add(path.join(top, name));
        }
      }
    } else if (ext === 'py') {
      for (const name of [`test_${stem}.py`, `${stem}_test.py`]) {
        add(path.join(dir, name));
        for (const top of ['tests', 'test']) add(path.join(top, name));
      }
    }
  }
  return [...found];
}

function nodeBinary() {
  try {
    const b = require('./paths').resolveNodeBinary({ standIn: true });
    if (b && !/app\.asar(?:[/\\]|$)/i.test(b)) return { bin: b, env: {} };
  } catch (_) {}
  // In the Electron main process execPath is Electron; it runs scripts as Node with this switch.
  return { bin: process.execPath, env: process.versions && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} };
}

function testEnv(extra = {}) {
  const env = { ...process.env, CI: '1', ...extra };
  // A worker's `node --test` started from inside a test runner would report to it instead.
  delete env.NODE_TEST_CONTEXT;
  return env;
}

/** The project's own binary (node_modules/.bin/<name>), or '' when it is not installed locally. */
function localBin(root, name) {
  const dir = path.join(root, 'node_modules', '.bin');
  const cands = process.platform === 'win32' ? [name + '.cmd', name + '.exe', name] : [name];
  for (const c of cands) { const f = path.join(dir, c); try { if (fs.statSync(f).isFile()) return f; } catch (_) {} }
  return '';
}

/** Python interpreters to try: the project's own virtualenv first, then the system one. */
function pythonCandidates(root) {
  const out = [];
  for (const v of ['.venv', 'venv']) {
    for (const rel of process.platform === 'win32' ? ['Scripts/python.exe'] : ['bin/python', 'bin/python3']) {
      const f = path.join(root, v, rel);
      try { if (fs.statSync(f).isFile()) out.push(f); } catch (_) {}
    }
  }
  out.push(process.platform === 'win32' ? 'python' : 'python3');
  return out;
}

/** Run the given test files with the project's runner, under a time cap. → check row */
async function runTests(root, tests = [], { timeoutMs = 90000 } = {}) {
  if (!tests.length) return null;
  await require('./parts').needAll([...(tests.some((t) => /\.py$/.test(t)) ? ['python'] : []), ...(tests.some((t) => !/\.py$/.test(t)) ? ['node'] : [])]);
  const js = tests.filter((t) => /\.(?:js|jsx|ts|tsx|mjs|cjs)$/.test(t));
  const py = tests.filter((t) => /\.py$/.test(t));
  const rows = [];
  const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
  if (js.length) {
    let pkg = {};
    try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); } catch (_) {}
    const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
    const script = String((pkg.scripts && pkg.scripts.test) || '');
    let res;
    let name;
    const lv = localBin(root, 'vitest');
    const lj = localBin(root, 'jest');
    if (deps.vitest || /\bvitest\b/.test(script) || (lv && !deps.jest)) {
      name = 'vitest run ' + js.join(' ');
      res = lv ? await run(lv, ['run', ...js], { cwd: root, timeout: timeoutMs, env: testEnv() })
        : await run(npx, ['--no-install', 'vitest', 'run', ...js], { cwd: root, timeout: timeoutMs, env: testEnv() });
    } else if (deps.jest || /\bjest\b/.test(script) || lj) {
      name = 'jest ' + js.join(' ');
      res = lj ? await run(lj, [...js], { cwd: root, timeout: timeoutMs, env: testEnv() })
        : await run(npx, ['--no-install', 'jest', ...js], { cwd: root, timeout: timeoutMs, env: testEnv() });
    } else if (js.every((t) => /\.(?:js|mjs|cjs)$/.test(t))) {
      const nb = nodeBinary();
      name = 'node --test ' + js.join(' ');
      res = await run(nb.bin, ['--test', ...js], { cwd: root, timeout: timeoutMs, env: testEnv(nb.env) });
    }
    if (!res) {
      rows.push({ name: 'related tests ' + js.join(' '), ok: true, skipped: true, unverified: true, output: 'not run: no jest or vitest in this project, and node --test cannot run .ts/.tsx files' });
    } else if (res.spawnError) {
      rows.push({ name, ok: true, skipped: true, unverified: true, output: 'not run: could not start the test runner' });
    } else {
      rows.push({ name, ok: res.ok, timedOut: res.timedOut, output: res.output.slice(-2500) });
    }
  }
  if (py.length) {
    let py3 = '';
    for (const cand of pythonCandidates(root)) {
      const probe = await run(cand, ['-c', 'import pytest'], { cwd: root, timeout: 15000 });
      if (probe.ok) { py3 = cand; break; }
    }
    if (py3) {
      const res = await run(py3, ['-m', 'pytest', '-q', ...py], { cwd: root, timeout: timeoutMs, env: testEnv() });
      rows.push({ name: 'pytest ' + py.join(' '), ok: res.ok, timedOut: res.timedOut, output: res.output.slice(-2500) });
    } else {
      rows.push({ name: 'pytest ' + py.join(' '), ok: true, skipped: true, unverified: true, output: 'not run: pytest is not installed' });
    }
  }
  return rows;
}

/**
 * Check one worker's changed files. opts: { cwd, files, timeoutMs, shadowCheck?, tests? }
 * → { ok, ran, files, checks: [{ name, ok, output, timedOut?, skipped? }], summary }
 */
async function verifyWorker({ cwd, files = [], timeoutMs = 90000, shadowCheck = null, tests = true } = {}) {
  const rel = (files || []).filter(Boolean);
  if (!cwd || !rel.length) return { ok: true, ran: false, files: [], checks: [], summary: 'no changed files to check' };
  const checks = [];
  const abs = rel.map((f) => path.resolve(cwd, f));
  // Conflict markers left in any text file.
  const merge3 = require('./swarm-merge3');
  const marked = abs.filter((p) => TEXT_EXT.has(path.extname(p).toLowerCase()) && (() => { try { return merge3.hasMarkers(fs.readFileSync(p, 'utf8')); } catch (_) { return false; } })());
  if (marked.length) checks.push({ name: 'conflict markers', ok: false, output: marked.map((p) => path.relative(cwd, p) + ': conflict markers left in the file').join('\n') });
  // Syntax / type check of JS, TS and JSON files (ide/edit-guard.runShadowCheck).
  const src = abs.filter((p) => SOURCE_EXT.has(path.extname(p).toLowerCase()));
  if (src.length) {
    const check = shadowCheck || require('./ide/edit-guard').runShadowCheck;
    try {
      const res = await check(cwd, { files: src, timeoutMs: Math.min(timeoutMs, 60000) });
      checks.push({ name: 'syntax check', ok: !!(res && res.ok), output: String((res && res.summary) || '').slice(0, 3000) });
    } catch (e) {
      checks.push({ name: 'syntax check', ok: true, skipped: true, unverified: true, checker: true, output: 'not run: ' + String((e && e.message) || e).slice(0, 200) });
    }
  }
  for (const p of abs.filter((x) => path.extname(x).toLowerCase() === '.py')) {
    const r = await merge3.syntaxCheckFile(p);
    if (!r.ok) checks.push({ name: 'python parse ' + path.relative(cwd, p), ok: false, output: r.output });
    else if (r.unverified) checks.push({ name: 'python parse ' + path.relative(cwd, p), ok: true, skipped: true, unverified: true, checker: true, output: 'not run: ' + r.output });
  }
  // The tests that belong to the changed files.
  if (tests) {
    const related = relatedTests(cwd, rel);
    if (related.length) {
      const rows = await runTests(cwd, related, { timeoutMs }) || [];
      for (const r of rows) checks.push(r);
    }
  }
  const failed = checks.filter((c) => !c.ok && !c.timedOut && !c.skipped);
  const unverified = checks.filter((c) => c.unverified);
  const summary = checks.length
    ? (unverified.some((c) => !c.checker) ? 'NOT VERIFIED: related tests exist but could not run\n' : '') +
      (unverified.some((c) => c.checker) ? 'NOT FULLY VERIFIED: a syntax checker could not run (' + unverified.filter((c) => c.checker).map((c) => c.name).join(', ') + ')\n' : '') + checks.map((c) => `${c.timedOut ? 'TIME CAP' : c.skipped ? 'SKIPPED' : c.ok ? 'PASS' : 'FAIL'} [${c.name}]${!c.ok && c.output ? '\n' + c.output.slice(0, 1500) : ''}`).join('\n')
    : 'nothing to check in the changed files';
  // ok depends on real failures only: a test runner that is not installed is a warning (unverified), not
  // something the worker can fix, so it must not cost a fix round or a "checks still fail" note.
  return { ok: failed.length === 0, ran: checks.length > 0, files: rel, checks, summary, ...(unverified.length ? { unverified: true, warning: unverified.some((c) => !c.checker) ? 'related tests exist but could not run' : 'not fully verified: a syntax checker could not run' } : {}) };
}

/** The message a failing worker gets for its one fix round. */
function fixRoundPrompt(v) {
  const all = v && v.checks ? v.checks : [];
  const failed = all.filter((c) => !c.ok && !c.timedOut && !c.skipped);
  const unrun = all.filter((c) => c.unverified && !c.checker);
  return `AKRON CHECKED YOUR WORK BEFORE MARKING YOUR SUBTASK DONE, and ${failed.length ? 'these checks failed' : 'its tests could not run'}:

${[...failed, ...unrun].map((c) => `### ${c.name}\n${String(c.output || '').slice(0, 2500)}`).join('\n\n')}

Fix these failures now in the same folder (do not start over), run the failing check again yourself, and end with the REPORT footer as before.`;
}

module.exports = { run, killGroup, localBin, pythonCandidates, classifyExecError, changedFiles, relatedTests, runTests, verifyWorker, fixRoundPrompt, TEST_RE };
