'use strict';
/**
 * Verified completion, part two (roadmap Phase 4): after a coding turn changed files, run the tests
 * RELATED to those files, never the whole suite blindly.
 *
 * Related tests are:
 *   1. changed files that are tests themselves;
 *   2. same-name tests (parser.js → parser.test.js / parser.spec.ts / __tests__/parser.js /
 *      test/parser.test.js, foo.py → test_foo.py / foo_test.py, foo.go → foo_test.go);
 *   3. test files that import a changed module (require / import / from, resolved to the file).
 * Capped at MAX_FILES files and a total time budget. They run with the project's own runner: node:test
 * files with `node --test`, the rest through ide/test-runner.js (Vitest, Jest, pytest, go test, cargo).
 * The verify notice reports pass/fail; failures go back to the model for one fix round, like the
 * typecheck gate (agent-loop.js).
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const MAX_FILES = 8;
const BUDGET_MS = 90 * 1000;
const MAX_SCAN_FILES = 6000;
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt', 'target', 'vendor', '.venv', 'venv', '__pycache__', '.autobot', '.cache', 'release']);
const SOURCE_EXT = /\.(m?[jt]sx?|c[jt]s|py|go|rs)$/i;

function isTestFile(p) {
  const f = String(p || '').replace(/\\/g, '/');
  return /[._](test|spec)\.(m?[jt]sx?|c[jt]s)$/i.test(f)
    || /(^|\/)__tests__\/[^/]+\.(m?[jt]sx?|c[jt]s)$/i.test(f)
    || /(^|\/)test_[^/]+\.py$/i.test(f) || /_test\.(py|go)$/i.test(f)
    || /(^|\/)tests\/[^/]+\.rs$/i.test(f);
}

function exists(p) { try { return fs.statSync(p).isFile(); } catch (_) { return false; } }
function stem(file) { return path.basename(file).replace(/\.[^.]+$/, ''); }

/** Same-name test files that exist for one source file (pure apart from fs.exists). */
function sameNameTests(file, cwd) {
  const dir = path.dirname(file);
  const name = stem(file);
  const ext = path.extname(file).toLowerCase();
  const root = path.resolve(cwd || dir);
  const out = [];
  if (/^\.(m?[jt]sx?|c[jt]s)$/.test(ext)) {
    const exts = [...new Set([ext, '.js', '.ts', '.mjs', '.cjs', '.tsx', '.jsx'])];
    const dirs = [dir, path.join(dir, '__tests__'), path.join(dir, 'test'), path.join(dir, 'tests'), path.join(root, 'test'), path.join(root, 'tests'), path.join(root, '__tests__')];
    for (const d of dirs) for (const e of exts) for (const n of [`${name}.test${e}`, `${name}.spec${e}`]) out.push(path.join(d, n));
    out.push(path.join(dir, '__tests__', `${name}${ext}`));
  } else if (ext === '.py') {
    for (const d of [dir, path.join(dir, 'tests'), path.join(root, 'tests'), path.join(root, 'test')]) out.push(path.join(d, `test_${name}.py`), path.join(d, `${name}_test.py`));
  } else if (ext === '.go') {
    out.push(path.join(dir, `${name}_test.go`));
  } else if (ext === '.rs') {
    out.push(path.join(root, 'tests', `${name}.rs`));
  }
  return [...new Set(out)].filter(exists);
}

/** Test files under cwd (bounded walk, heavy folders skipped). */
function listTestFiles(cwd, { max = MAX_SCAN_FILES } = {}) {
  const out = [];
  let seen = 0;
  const walk = (dir, depth) => {
    if (depth > 8 || seen > max) return;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    for (const e of ents) {
      if (seen > max) return;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name) && !e.name.startsWith('.')) walk(path.join(dir, e.name), depth + 1); continue; }
      seen += 1;
      const p = path.join(dir, e.name);
      if (isTestFile(p)) out.push(p);
    }
  };
  walk(path.resolve(cwd), 0);
  return out;
}

const JS_SPEC_RE = /(?:require\(\s*|import\s*\(\s*|from\s+|import\s+)['"]([^'"\n]+)['"]/g;
/** Does this test file's source import one of the changed modules? Returns the matched changed file or ''. */
function importsChanged(testFile, src, changedNoExt, changedPyMods) {
  const dir = path.dirname(testFile);
  if (/\.py$/i.test(testFile)) {
    for (const [mod, file] of changedPyMods) {
      if (new RegExp(`(^|\\n)\\s*(from\\s+[\\w.]*\\b${mod}\\b|import\\s+[\\w.]*\\b${mod}\\b)`).test(src)) return file;
    }
    return '';
  }
  JS_SPEC_RE.lastIndex = 0;
  let m;
  while ((m = JS_SPEC_RE.exec(src))) {
    const spec = m[1];
    if (!spec.startsWith('.')) continue;
    const abs = path.resolve(dir, spec).replace(/\.(m?[jt]sx?|c[jt]s)$/i, '');
    const hit = changedNoExt.get(abs) || changedNoExt.get(path.join(abs, 'index'));
    if (hit) return hit;
  }
  return '';
}

/**
 * The related test files for a set of changed files, most direct first, at most `maxFiles`.
 * Returns [{ file, why }] (why: 'changed' | 'same-name' | 'imports <rel>').
 */
function relatedTestFiles(changedAbs, cwd, { maxFiles = MAX_FILES, listTests = listTestFiles } = {}) {
  const root = path.resolve(cwd || process.cwd());
  const changed = [...new Set((changedAbs || []).map((f) => path.resolve(root, String(f))))].filter((f) => SOURCE_EXT.test(f) && exists(f));
  const picked = new Map();
  const add = (file, why) => { if (picked.size < maxFiles && !picked.has(file) && exists(file)) picked.set(file, why); };
  for (const f of changed) if (isTestFile(f)) add(f, 'changed');
  const sources = changed.filter((f) => !isTestFile(f));
  for (const f of sources) for (const t of sameNameTests(f, root)) add(t, 'same-name');
  if (sources.length && picked.size < maxFiles) {
    const changedNoExt = new Map(sources.map((f) => [f.replace(/\.(m?[jt]sx?|c[jt]s)$/i, ''), f]));
    const changedPyMods = sources.filter((f) => /\.py$/i.test(f)).map((f) => [stem(f).replace(/[^\w]/g, ''), f]).filter(([m]) => m && m !== '__init__');
    for (const t of listTests(root)) {
      if (picked.size >= maxFiles) break;
      if (picked.has(t)) continue;
      let src = '';
      try { src = fs.readFileSync(t, 'utf8').slice(0, 256 * 1024); } catch (_) { continue; }
      const hit = importsChanged(t, src, changedNoExt, changedPyMods);
      if (hit) add(t, `imports ${path.relative(root, hit).replace(/\\/g, '/')}`);
    }
  }
  return [...picked.entries()].map(([file, why]) => ({ file, why }));
}

function isNodeTest(file) {
  if (!/\.(m?js|cjs)$/i.test(file)) return false;
  try { return /\bnode:test\b/.test(fs.readFileSync(file, 'utf8').slice(0, 64 * 1024)); } catch (_) { return false; }
}

/** `node --test --test-reporter=tap` output → { passed, failed, failures:[{name,message}] } (pure). */
function parseNodeTap(text) {
  const s = String(text || '');
  const num = (k) => { const m = new RegExp(`^# ${k} (\\d+)`, 'm').exec(s); return m ? Number(m[1]) : 0; };
  const failures = [];
  const lines = s.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*not ok \d+ - (.+)$/.exec(lines[i]);
    if (!m) continue;
    const name = m[1].replace(/\s+#.*$/, '').trim();
    let message = '';
    for (let j = i + 1; j < Math.min(lines.length, i + 60); j++) {
      if (/^\s*(not )?ok \d+ - /.test(lines[j]) || /^\s*\.\.\.\s*$/.test(lines[j])) break;
      const em = /^(\s+)error:\s*(.*)$/.exec(lines[j]);
      if (!em) continue;
      const v = em[2].trim();
      if (v === '|-' || v === '|' || v === '>-' || v === '') {
        const body = [];
        for (let k = j + 1; k < lines.length && body.length < 3; k++) {
          if (!lines[k].trim()) continue;
          if (!/^\s/.test(lines[k]) || lines[k].search(/\S/) <= em[1].length) break;
          if (lines[k].trim()) body.push(lines[k].trim());
        }
        message = body.join(' ');
      } else message = v.replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1');
      break;
    }
    if (/^\d+ subtests? failed$/.test(message)) continue; // the parent of a failed subtest
    failures.push({ name, message: message.slice(0, 300) });
  }
  return { passed: num('pass'), failed: failures.length || num('fail'), failures };
}

function nodeBin() {
  try {
    const b = require('./paths').resolveNodeBinary({ standIn: true });
    if (b && !/app\.asar(?:[/\\]|$)/i.test(b)) return { bin: b, env: {} };
  } catch (_) {}
  return { bin: process.execPath, env: process.versions && process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {} };
}

function runNodeTests(files, cwd, timeoutMs, { spawnImpl = spawn, env = process.env, signal = null } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let child;
    const started = Date.now();
    // NODE_TEST_CONTEXT (set when Akron itself runs under node --test) would make the child report to a
    // parent runner instead of printing TAP.
    // A real Node first: release builds turn the RunAsNode fuse off, so `Akron Code --test` boots a second
    // app copy that quits on the single-instance lock with code 0 and no TAP, which read as "tests pass"
    // (hunt round, 12 Dec 2026). Electron as Node is only the dev fallback.
    const nb = nodeBin();
    const childEnv = { ...env, ...nb.env, FORCE_COLOR: '0', NO_COLOR: '1', CI: env.CI || '1' };
    delete childEnv.NODE_TEST_CONTEXT;
    try {
      // Its own process group (POSIX), so a stop kills the per-file test processes too, not only the runner.
      child = spawnImpl(nb.bin, ['--test', '--test-reporter=tap', ...files], { cwd, env: childEnv, windowsHide: true, detached: process.platform !== 'win32' });
    } catch (e) { resolve({ ok: false, error: String((e && e.message) || e) }); return; }
    let timedOut = false;
    const killTree = () => {
      if (process.platform === 'win32' && child.pid) { try { spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }); } catch (_) {} return; }
      try { process.kill(-child.pid, 'SIGKILL'); } catch (_) { try { child.kill('SIGKILL'); } catch (__) {} }
    };
    const timer = setTimeout(() => { timedOut = true; killTree(); }, timeoutMs);
    if (timer.unref) timer.unref();
    const onAbort = () => killTree();
    if (signal) { if (signal.aborted) killTree(); else signal.addEventListener('abort', onAbort, { once: true }); }
    const take = (c) => { if (out.length < 2 * 1024 * 1024) out += c.toString('utf8'); };
    if (child.stdout) child.stdout.on('data', take);
    if (child.stderr) child.stderr.on('data', take);
    child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, error: String((e && e.message) || e) }); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (signal) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
      const r = parseNodeTap(out);
      // Exit 0 with no test lines at all: nothing ran (wrong binary, no tests found). Not a pass.
      if (!timedOut && code === 0 && !r.passed && !r.failed) { resolve({ ok: false, skipped: true, error: 'no test results were printed' }); return; }
      resolve({ ok: !timedOut && code === 0, timedOut, passed: r.passed, failed: r.failed || (code !== 0 && !timedOut && !r.passed ? 1 : 0), failures: r.failures, ms: Date.now() - started, output: out.slice(-4000) });
    });
  });
}

/**
 * Run the related tests within a time budget. Resolves to
 * { files:[{file,why}], ran, passed, failed, failures:[{file,name,message}], skipped:[{file,reason}], timedOut, ms }.
 * `deps.runner` (tests) replaces the real runners: (group) => result.
 */
async function runRelatedTests(changedAbs, cwd, { budgetMs = BUDGET_MS, maxFiles = MAX_FILES, deps = {}, signal = null } = {}) {
  const root = path.resolve(cwd || process.cwd());
  const started = Date.now();
  const files = relatedTestFiles(changedAbs, root, { maxFiles, listTests: deps.listTests || listTestFiles });
  // cutOff: files whose run the time budget killed before it finished (neither passed nor failed).
  const res = { files, ran: 0, passed: 0, failed: 0, failures: [], skipped: [], cutOff: [], timedOut: false, ms: 0 };
  if (!files.length) return res;
  await require('./parts').needAll([...(files.some((f) => /\.py$/.test(f.file)) ? ['python'] : []), ...(files.some((f) => /\.[cm]?[jt]sx?$/.test(f.file)) ? ['node'] : [])], { signal });
  const left = () => budgetMs - (Date.now() - started);
  const node = files.filter((f) => isNodeTest(f.file)).map((f) => f.file);
  const other = files.filter((f) => !node.includes(f.file)).map((f) => f.file);
  const groups = [];
  if (node.length) groups.push({ kind: 'node', files: node });
  for (const f of other) groups.push({ kind: 'runner', files: [f] });
  for (const g of groups) {
    const remaining = left();
    if (signal && signal.aborted) { for (const f of g.files) res.skipped.push({ file: f, reason: 'stopped' }); continue; }
    if (remaining < 3000) { for (const f of g.files) res.skipped.push({ file: f, reason: 'time budget used up' }); res.timedOut = true; continue; }
    let r;
    try {
      if (deps.runner) r = await deps.runner(g, remaining, root);
      else if (g.kind === 'node') r = await runNodeTests(g.files, root, remaining, { signal });
      else {
        const runner = require('./ide/test-runner');
        const runId = `verify-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const onAbort = () => runner.cancelTestRun(runId);
        if (signal) signal.addEventListener('abort', onAbort, { once: true });
        let tr;
        try { tr = await runner.runTests({ cwd: root, file: g.files[0], runId, timeoutMs: Math.max(5000, remaining) }); } finally { if (signal) signal.removeEventListener('abort', onAbort); }
        if (!tr.ok && tr.error && !(tr.tests || []).length) r = { ok: false, skipped: true, error: tr.error };
        else {
          const tests = tr.tests || [];
          r = {
            ok: tr.ok && !tests.some((t) => t.status === 'failed'),
            passed: tests.filter((t) => t.status === 'passed').length,
            failed: tests.filter((t) => t.status === 'failed').length + (tr.errors || []).length,
            failures: [...tests.filter((t) => t.status === 'failed').map((t) => ({ name: t.name, message: String(t.message || '').split('\n')[0] })), ...(tr.errors || []).map((e) => ({ name: 'error', message: String((e && e.message) || e).split('\n')[0] }))],
          };
        }
      }
    } catch (e) { r = { ok: false, skipped: true, error: String((e && e.message) || e) }; }
    if (r.skipped) { for (const f of g.files) res.skipped.push({ file: f, reason: String(r.error || 'could not run').split('\n')[0].slice(0, 160) }); continue; }
    res.ran += g.files.length;
    res.passed += Number(r.passed) || 0;
    res.failed += Number(r.failed) || 0;
    if (r.timedOut) { res.timedOut = true; res.cutOff.push(...g.files); }
    for (const f of r.failures || []) res.failures.push({ file: g.files.length === 1 ? g.files[0] : '', name: f.name, message: f.message });
  }
  res.ms = Date.now() - started;
  return res;
}

/** The short pass/fail phrase for the verify notice ('' when no related tests ran). */
function testsNotice(res) {
  if (!res || !res.ran) return '';
  const n = res.ran;
  const files = `${n} related test file${n === 1 ? '' : 's'}`;
  if (res.failed) return `${files}: ${res.failed} failing`;
  // A run the budget killed proved nothing: never call it a pass (11 Dec: a hung test read "1 related
  // test file pass (time budget reached…)" with 0 tests passed).
  const cut = (res.cutOff || []).length;
  if (cut && !res.passed) return `${files}: did not finish within the time budget, not verified`;
  if (cut) return `${files}: ${res.passed} passing, ${cut} file${cut === 1 ? '' : 's'} stopped at the time budget (not verified)`;
  return `${files} pass${res.timedOut ? ' (time budget reached, some skipped)' : ''}`;
}

/** Failures as text for the model's fix round (capped). */
function formatTestFailures(res, cwd, { maxLines = 30 } = {}) {
  if (!res || !res.failed) return '';
  const rel = (f) => (f ? path.relative(path.resolve(cwd || '.'), f).replace(/\\/g, '/') : '');
  const lines = res.failures.slice(0, maxLines).map((f) => `- ${rel(f.file) ? rel(f.file) + ' › ' : ''}${f.name}${f.message ? ': ' + f.message : ''}`);
  if (!lines.length) lines.push(`- ${res.failed} failing (see the test output)`);
  const ran = res.files.filter((f) => !res.skipped.some((s) => s.file === f.file)).map((f) => rel(f.file)).join(', ');
  return `Related tests run: ${ran}\n${lines.join('\n')}`;
}

module.exports = { relatedTestFiles, sameNameTests, isTestFile, listTestFiles, parseNodeTap, runNodeTests, runRelatedTests, testsNotice, formatTestFailures, MAX_FILES, BUDGET_MS };
