'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Roadmap Phase 4: verified completion runs the tests related to the files a coding turn changed
// (same-name tests, tests importing them), capped in files and time, and reports pass/fail.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vt = require('../electron/verify-tests');

function project(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-vt-')));
  for (const [rel, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), body);
  }
  return dir;
}
const NODE_TEST = "const test = require('node:test'); const assert = require('node:assert/strict');\n";

test('test files are recognised across languages', () => {
  for (const f of ['a/b.test.js', 'x.spec.ts', 'src/__tests__/y.jsx', 'tests/test_mod.py', 'mod_test.py', 'pkg/x_test.go', 'tests/it.rs']) assert.equal(vt.isTestFile(f), true, f);
  for (const f of ['src/parser.js', 'testing.js', 'contest.py', 'src/lib.rs']) assert.equal(vt.isTestFile(f), false, f);
});

test('related tests: the changed test itself, same-name tests, and tests that import the module', () => {
  const dir = project({
    'src/parser.js': 'module.exports = 1;',
    'src/parser.test.js': '',
    'test/parser.spec.js': '',
    'test/uses-parser.test.js': "const p = require('../src/parser');",
    'test/imports-esm.test.mjs': "import p from '../src/parser.js';",
    'test/unrelated.test.js': "const q = require('../src/other');",
    'src/other.test.js': '',
    'node_modules/pkg/parser.test.js': "require('../../src/parser')",
    'py/mod.py': 'x = 1',
    'py/tests/test_mod.py': 'from py import mod',
    'py/tests/test_users.py': 'from py.mod import thing',
  });
  try {
    const rel = (r) => r.map((x) => path.relative(dir, x.file).replace(/\\/g, '/'));
    const r = vt.relatedTestFiles([path.join(dir, 'src/parser.js'), path.join(dir, 'src/other.test.js')], dir);
    assert.deepEqual(rel(r).slice(0, 1), ['src/other.test.js'], 'a changed test runs first');
    assert.ok(rel(r).includes('src/parser.test.js') && rel(r).includes('test/parser.spec.js'));
    assert.ok(rel(r).includes('test/uses-parser.test.js') && rel(r).includes('test/imports-esm.test.mjs'));
    assert.ok(!rel(r).includes('test/unrelated.test.js'));
    assert.ok(!rel(r).some((f) => f.startsWith('node_modules')), 'node_modules is never scanned');
    assert.match(r.find((x) => x.file.endsWith('uses-parser.test.js')).why, /imports src\/parser\.js/);
    const py = rel(vt.relatedTestFiles([path.join(dir, 'py/mod.py')], dir));
    assert.ok(py.includes('py/tests/test_mod.py') && py.includes('py/tests/test_users.py'));
    assert.equal(vt.relatedTestFiles([path.join(dir, 'src/parser.js')], dir, { maxFiles: 2 }).length, 2, 'capped');
    assert.deepEqual(vt.relatedTestFiles([path.join(dir, 'README.md')], dir), [], 'not code: nothing');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('node:test files run with node --test and report passes and failures with names', async () => {
  const dir = project({
    'lib/sum.js': 'module.exports = (a, b) => a + b;',
    'lib/sum.test.js': NODE_TEST + "const sum = require('./sum');\ntest('adds', () => assert.equal(sum(1, 2), 3));\ntest('adds negatives', () => assert.equal(sum(-1, -2), -4));",
  });
  try {
    const r = await vt.runRelatedTests([path.join(dir, 'lib/sum.js')], dir, { budgetMs: 60000 });
    assert.equal(r.ran, 1);
    assert.equal(r.passed, 1);
    assert.equal(r.failed, 1);
    assert.equal(r.failures[0].name, 'adds negatives');
    assert.match(r.failures[0].message, /-3 !== -4|strictly equal/);
    assert.match(vt.testsNotice(r), /1 related test file: 1 failing/);
    const text = vt.formatTestFailures(r, dir);
    assert.match(text, /Related tests run: lib\/sum\.test\.js/);
    assert.match(text, /adds negatives/);
    fs.writeFileSync(path.join(dir, 'lib/sum.test.js'), NODE_TEST + "const sum = require('./sum');\ntest('adds', () => assert.equal(sum(1, 2), 3));");
    const ok = await vt.runRelatedTests([path.join(dir, 'lib/sum.js')], dir, { budgetMs: 60000 });
    assert.equal(ok.failed, 0);
    assert.equal(vt.testsNotice(ok), '1 related test file pass');
    assert.equal(vt.formatTestFailures(ok, dir), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the time budget is respected: a hanging test is stopped and later groups are skipped', async () => {
  const dir = project({ 'a.js': '', 'a.test.js': '', 'b.test.js': '' });
  try {
    let calls = 0;
    const runner = async (g, remaining) => {
      calls += 1;
      await new Promise((r) => setTimeout(r, Math.min(remaining, 400)));
      return { passed: 1, failed: 0, failures: [], timedOut: true };
    };
    // Two non-node groups (no node:test in the files) — the first one uses up the budget.
    const r = await vt.runRelatedTests([path.join(dir, 'a.test.js'), path.join(dir, 'b.test.js')], dir, { budgetMs: 3300, deps: { runner } });
    assert.equal(calls, 1);
    assert.equal(r.skipped.length, 1);
    assert.equal(r.timedOut, true);
    assert.match(vt.testsNotice(r), /time budget/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a real node --test that hangs is killed at the budget', async () => {
  const dir = project({ 'h.test.js': NODE_TEST + "test('hangs', () => new Promise(() => setInterval(() => {}, 1000)));" });
  try {
    const t0 = Date.now();
    const r = await vt.runNodeTests([path.join(dir, 'h.test.js')], dir, 1500);
    assert.equal(r.timedOut, true);
    assert.equal(r.ok, false);
    assert.ok(Date.now() - t0 < 10000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a file the runners cannot run is reported as skipped, not as a failure', async () => {
  const dir = project({ 'x.js': '', 'x.test.js': '' });
  try {
    const r = await vt.runRelatedTests([path.join(dir, 'x.js')], dir, { budgetMs: 20000 });
    assert.equal(r.ran, 0);
    assert.equal(r.failed, 0);
    assert.equal(r.skipped.length, 1);
    assert.equal(vt.testsNotice(r), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the verify gate runs the related tests, records quality and sends failures for one fix round', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /vtests\.runRelatedTests\(changed, vcwd/);
  assert.match(src, /getFeatures\(\)\.verifyTests !== false/);
  assert.match(src, /model-quality'\)\.record\(vmodel, [^)]*'verifyFail' : 'verifyPass'\)/);
  assert.match(src, /Akron ran the tests related to the files you changed and some fail/);
  assert.match(src, /verifyRounds < 1/, 'still one round');
});

test('exit 0 with no test lines is "could not run", never a pass; a real Node is used, not the app (hunt, 12 Dec 2026)', async () => {
  const { EventEmitter } = require('node:events');
  let used = null;
  const spawnImpl = (bin, args, opts) => {
    used = { bin, env: opts.env };
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.pid = 0;
    setImmediate(() => c.emit('close', 0));
    return c;
  };
  const r = await vt.runNodeTests(['/x/a.test.js'], '/x', 5000, { spawnImpl, env: {} });
  assert.equal(r.ok, false);
  assert.equal(r.skipped, true);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'verify-tests.js'), 'utf8');
  assert.match(src, /resolveNodeBinary\(\)/);
  assert.ok(used && used.bin);
});
