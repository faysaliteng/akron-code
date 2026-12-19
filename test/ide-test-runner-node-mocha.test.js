require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// IDE test runner: node:test (node --test) and mocha support — detection, command building, the
// NDJSON / TAP / mocha JSON parsers with captured sample outputs, gutter mapping, and real local runs
// (node:test with this Node binary, mocha through a fake project-local binary). No network.
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const tr = require(path.join(ROOT, 'electron', 'ide', 'test-runner.js'));

function loadEsm(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const out = esbuild.transformSync(src, { loader: 'js', format: 'cjs', target: 'node20' });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', out.code)(require, mod, mod.exports);
  return mod.exports;
}
const D = loadEsm('src/ide/tests/testDiscovery.js');

const tmpDirs = [];
function tmpProject(files) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-trnm-')));
  tmpDirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}
test.after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

// node:test source used by the samples (line numbers matter).
const NODE_SRC = `const test = require('node:test');
const { describe, it } = test;
const assert = require('assert');

test('adds', () => {
  assert.strictEqual(1 + 1, 2);
});

test('adds badly', () => {
  assert.strictEqual(1 + 1, 3);
});

describe('suite one', () => {
  it('inner pass', () => {});
  it('inner fail', () => {
    throw new Error('boom');
  });
  it.skip('skipped one', () => {});
  it.todo('todo one');
  describe('deeper', () => {
    it('deep pass', () => {});
  });
});

test('parent', async (t) => {
  await t.test('sub a', () => {});
});
`;

// mocha source used by the samples.
const MOCHA_SRC = `const assert = require('assert');

describe('calc', function () {
  it('adds', function () {
    assert.strictEqual(1 + 1, 2);
  });

  it('adds badly', function () {
    assert.strictEqual(1 + 1, 3);
  });

  it.skip('skipped one', function () {});
  it('pending no fn');

  context('nested', function () {
    it('deep', function () {});
  });
});

describe('hooks', function () {
  before(function () { throw new Error('hook blew'); });
  it('never runs', function () {});
});
`;

// Captured from `node --test --test-reporter=tap test/math.test.js` (Node 26), trimmed stacks.
const TAP_SAMPLE = `TAP version 13
# Subtest: adds
ok 1 - adds
  ---
  duration_ms: 0.2445
  type: 'test'
  ...
# Subtest: adds badly
not ok 2 - adds badly
  ---
  duration_ms: 0.340125
  type: 'test'
  location: '<ROOT>/test/math.test.js:9:1'
  failureType: 'testCodeFailure'
  error: |-
    Expected values to be strictly equal:

    2 !== 3

  code: 'ERR_ASSERTION'
  name: 'AssertionError'
  expected: 3
  actual: 2
  operator: 'strictEqual'
  stack: |-
    TestContext.<anonymous> (<ROOT>/test/math.test.js:10:10)
    Test.runInAsyncScope (node:internal/test_runner/test:897:14)
  ...
# Subtest: suite one
    # Subtest: inner pass
    ok 1 - inner pass
      ---
      duration_ms: 0.042042
      type: 'test'
      ...
    # Subtest: inner fail
    not ok 2 - inner fail
      ---
      duration_ms: 0.03025
      type: 'test'
      location: '<ROOT>/test/math.test.js:15:3'
      failureType: 'testCodeFailure'
      error: 'boom'
      code: 'ERR_TEST_FAILURE'
      stack: |-
        TestContext.<anonymous> (<ROOT>/test/math.test.js:16:11)
        Test.runInAsyncScope (node:internal/test_runner/test:897:14)
      ...
    # Subtest: skipped one
    ok 3 - skipped one # SKIP
      ---
      duration_ms: 0.018375
      type: 'test'
      ...
    # Subtest: todo one
    ok 4 - todo one # TODO
      ---
      duration_ms: 0.021584
      type: 'test'
      ...
    # Subtest: deeper
        # Subtest: deep pass
        ok 1 - deep pass
          ---
          duration_ms: 0.030917
          type: 'test'
          ...
        1..1
    ok 5 - deeper
      ---
      duration_ms: 0.072875
      type: 'suite'
      ...
    1..5
not ok 3 - suite one
  ---
  duration_ms: 0.328834
  type: 'suite'
  location: '<ROOT>/test/math.test.js:13:1'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  code: 'ERR_TEST_FAILURE'
  ...
# Subtest: parent
    # Subtest: sub a
    ok 1 - sub a
      ---
      duration_ms: 0.028667
      type: 'test'
      ...
    1..1
ok 4 - parent
  ---
  duration_ms: 0.117292
  type: 'test'
  ...
1..4
# tests 9
# suites 2
# pass 5
# fail 2
# cancelled 0
# skipped 1
# todo 1
# duration_ms 59.524333
`;

// Captured from `node --test --test-reporter=tap test/broken.test.js` for a file with a syntax error.
const TAP_CRASH = `TAP version 13
# <ROOT>/test/broken.test.js:1
# const x = ;
#           ^
# SyntaxError: Unexpected token ';'
#     at wrapSafe (node:internal/modules/cjs/loader:1900:18)
# Node.js v26.15.0
# Subtest: test/broken.test.js
not ok 1 - test/broken.test.js
  ---
  duration_ms: 45.859583
  type: 'test'
  location: '<ROOT>/test/broken.test.js:1:1'
  failureType: 'testCodeFailure'
  exitCode: 1
  signal: ~
  error: 'test failed'
  code: 'ERR_TEST_FAILURE'
  ...
1..1
`;

// Captured from mocha 10 `--reporter json` (programmatic run of test/calc.spec.js).
const MOCHA_SAMPLE = {
  stats: { suites: 3, tests: 5, passes: 2, pending: 2, failures: 2, start: '2026-12-11T10:39:51.380Z', end: '2026-12-11T10:39:51.382Z', duration: 2 },
  tests: [
    { title: 'adds', fullTitle: 'calc adds', file: '<ROOT>/test/calc.spec.js', duration: 0, currentRetry: 0, speed: 'fast', err: {} },
    { title: 'adds badly', fullTitle: 'calc adds badly', file: '<ROOT>/test/calc.spec.js', duration: 1, currentRetry: 0, err: { stack: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n2 !== 3\n\n    at Context.<anonymous> (test/calc.spec.js:9:12)\n    at process.processImmediate (node:internal/timers:574:21)', message: 'Expected values to be strictly equal:\n\n2 !== 3\n', generatedMessage: true, name: 'AssertionError', code: 'ERR_ASSERTION', actual: '2', expected: '3', operator: 'strictEqual' } },
    { title: 'skipped one', fullTitle: 'calc skipped one', file: '<ROOT>/test/calc.spec.js', currentRetry: 0, err: {} },
    { title: 'pending no fn', fullTitle: 'calc pending no fn', file: '<ROOT>/test/calc.spec.js', currentRetry: 0, err: {} },
    { title: 'deep', fullTitle: 'calc nested deep', file: '<ROOT>/test/calc.spec.js', duration: 0, currentRetry: 0, speed: 'fast', err: {} },
  ],
  pending: [
    { title: 'skipped one', fullTitle: 'calc skipped one', file: '<ROOT>/test/calc.spec.js', currentRetry: 0, err: {} },
    { title: 'pending no fn', fullTitle: 'calc pending no fn', file: '<ROOT>/test/calc.spec.js', currentRetry: 0, err: {} },
  ],
  failures: [
    { title: 'adds badly', fullTitle: 'calc adds badly', file: '<ROOT>/test/calc.spec.js', duration: 1, currentRetry: 0, err: { stack: 'AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n2 !== 3\n\n    at Context.<anonymous> (test/calc.spec.js:9:12)\n    at process.processImmediate (node:internal/timers:574:21)', message: 'Expected values to be strictly equal:\n\n2 !== 3\n' } },
    { title: '"before all" hook for "never runs"', fullTitle: 'hooks "before all" hook for "never runs"', file: '<ROOT>/test/calc.spec.js', duration: 0, currentRetry: 0, err: { stack: 'Error: hook blew\n    at Context.<anonymous> (test/calc.spec.js:21:30)\n    at process.processImmediate (node:internal/timers:574:21)', message: 'hook blew' } },
  ],
  passes: [],
};
const mochaJson = (root) => JSON.stringify(MOCHA_SAMPLE).split('<ROOT>').join(root);

// ---------------------------------------------------------------------------------------------
// Detection

test('detects node:test from the test script or node:test imports, and mocha from deps / config / script', () => {
  const cases = [
    [{ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) }, ['node-test']],
    [{ 'package.json': JSON.stringify({ scripts: { test: 'tsc && node --experimental-strip-types --test test/' } }) }, ['node-test']],
    [{ 'package.json': JSON.stringify({ scripts: { test: 'node --test-reporter=dot run.js' } }) }, []],
    [{ 'package.json': '{}', 'test/a.test.js': "const test = require('node:test');\n" }, ['node-test']],
    [{ 'package.json': '{}', 'tests/unit/b.mjs': "import { describe, it } from 'node:test';\n" }, ['node-test']],
    [{ 'package.json': '{}', 'src/c.spec.ts': "import test from 'node:test';\n" }, ['node-test']],
    [{ 'package.json': '{}', 'src/plain.js': "require('node:test');\n" }, [], 'not a test file name outside test folders'],
    [{ 'package.json': JSON.stringify({ devDependencies: { mocha: '^10' } }) }, ['mocha']],
    [{ 'package.json': JSON.stringify({ scripts: { test: 'mocha --recursive' } }) }, ['mocha']],
    [{ 'package.json': '{}', '.mocharc.yml': 'spec: test/**/*.spec.js\n' }, ['mocha']],
    [{ 'package.json': JSON.stringify({ mocha: { spec: 'test' } }) }, ['mocha']],
    [{ 'package.json': JSON.stringify({ devDependencies: { jest: '29' }, scripts: { test: 'jest && node --test' } }) }, ['jest', 'node-test']],
  ];
  for (const [files, want, why] of cases) {
    const dir = tmpProject(files);
    const det = tr.detectFrameworks(dir);
    assert.deepStrictEqual(det.frameworks.map((f) => f.id), want, why || JSON.stringify(files));
    for (const f of det.frameworks) assert.strictEqual(f.label, { 'node-test': 'node:test', mocha: 'Mocha', jest: 'Jest' }[f.id]);
  }
});

test('frameworkForFile picks node:test for files that import it, even inside a jest project or with no package.json', () => {
  const dir = tmpProject({
    'package.json': JSON.stringify({ devDependencies: { jest: '29' } }),
    'src/a.test.js': "test('x', () => {});\n",
    'src/b.test.js': "const test = require('node:test');\ntest('y', () => {});\n",
  });
  assert.strictEqual(tr.frameworkForFile(dir, path.join(dir, 'src', 'a.test.js')).id, 'jest');
  const b = tr.frameworkForFile(dir, path.join(dir, 'src', 'b.test.js'));
  assert.strictEqual(b.id, 'node-test');
  assert.strictEqual(b.root, dir);
  assert.strictEqual(b.label, 'node:test');
  assert.strictEqual(tr.frameworkForFile(dir, path.join(dir, 'src', 'b.test.js'), 'jest').id, 'jest', 'explicit choice wins');

  const bare = tmpProject({ 'lib/x.test.mjs': "import test from 'node:test';\n" });
  const x = tr.frameworkForFile(bare, path.join(bare, 'lib', 'x.test.mjs'));
  assert.deepStrictEqual([x.id, x.root], ['node-test', bare]);

  const mocha = tmpProject({ 'package.json': JSON.stringify({ devDependencies: { mocha: '10' } }), 'test/c.js': "describe('c', () => {});\n" });
  assert.strictEqual(tr.frameworkForFile(mocha, path.join(mocha, 'test', 'c.js')).id, 'mocha');
});

// ---------------------------------------------------------------------------------------------
// Commands

test('builds node --test commands: dual reporters, single file, name pattern, script loaders and targets', () => {
  const fw = { id: 'node-test', root: '/p' };
  const rep = (r) => (process.platform === 'win32' ? pathToFileURL(r).href : r);
  const one = tr.buildCommand(fw, { file: '/p/test/math.test.js', testName: 'inner fail (1+1)', ancestors: ['suite one'] }, { node: '/usr/bin/node', reporter: '/t/reporter.cjs', reportFile: '/tmp/r.ndjson', testScript: 'node --import tsx --test test/' });
  assert.strictEqual(one.cmd, '/usr/bin/node');
  assert.strictEqual(one.kind, 'node-events');
  assert.strictEqual(one.reportFile, '/tmp/r.ndjson');
  assert.deepStrictEqual(one.args, ['--import', 'tsx', '--test', '--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${rep('/t/reporter.cjs')}`, '--test-reporter-destination=/tmp/r.ndjson', '--test-name-pattern=^suite one inner fail \\(1\\+1\\)$', 'test/math.test.js']);

  const all = tr.buildCommand(fw, {}, { node: 'node', reporter: '/t/reporter.cjs', reportFile: '/tmp/r.ndjson', testScript: "node --test --test-concurrency=1 --test-reporter=dot 'test/**/*.test.js' && echo done" });
  assert.deepStrictEqual(all.args.slice(0, 2), ['--test-concurrency=1', '--test']);
  assert.ok(!all.args.includes('--test-reporter=dot'), 'the script reporter is replaced by ours');
  assert.strictEqual(all.args[all.args.length - 1], 'test/**/*.test.js', 'whole-project runs keep the script targets');

  const tap = tr.buildCommand(fw, { file: '/p/a.test.js' }, { node: 'node', reporter: null, reportFile: '/tmp/r.tap', testScript: '' });
  assert.strictEqual(tap.kind, 'node-tap');
  assert.ok(tap.args.includes('--test-reporter=tap') && tap.args.includes('--test-reporter-destination=/tmp/r.tap'));
  assert.strictEqual(tap.targetFile, '/p/a.test.js');

  assert.match(tr.buildCommand(fw, {}, { node: null }).error, /Node\.js was not found/);
});

test('nodeTestScriptArgs keeps loaders / TS flags and positional targets only', () => {
  assert.deepStrictEqual(tr.nodeTestScriptArgs('node --test'), { flags: [], targets: [] });
  assert.deepStrictEqual(tr.nodeTestScriptArgs('node -r ts-node/register --enable-source-maps --test --test-reporter spec test/a.js test/b.js'), { flags: ['-r', 'ts-node/register', '--enable-source-maps'], targets: ['test/a.js', 'test/b.js'] });
  assert.deepStrictEqual(tr.nodeTestScriptArgs('npm run build && node --experimental-test-coverage --experimental-strip-types --test "test/**/*.ts"'), { flags: ['--experimental-strip-types'], targets: ['test/**/*.ts'] });
  assert.deepStrictEqual(tr.nodeTestScriptArgs('jest'), { flags: [], targets: [] });
});

test('builds mocha commands with the JSON reporter to a file and --grep for one test', () => {
  const fw = { id: 'mocha', root: '/p' };
  const m = tr.buildCommand(fw, { file: '/p/test/calc.spec.js', testName: 'deep', ancestors: ['calc', 'nested'] }, { node: '/usr/bin/node', bin: '/p/node_modules/mocha/bin/mocha.js', reportFile: '/tmp/m.json' });
  assert.strictEqual(m.cmd, '/usr/bin/node');
  assert.strictEqual(m.kind, 'mocha-json');
  assert.deepStrictEqual(m.args, ['/p/node_modules/mocha/bin/mocha.js', '--reporter', 'json', '--reporter-option', 'output=/tmp/m.json', '--grep', '^calc nested deep$', 'test/calc.spec.js']);
  const all = tr.buildCommand(fw, {}, { node: 'node', bin: '/p/node_modules/mocha/bin/mocha.js', reportFile: '/tmp/m.json' });
  assert.deepStrictEqual(all.args.slice(1), ['--reporter', 'json', '--reporter-option', 'output=/tmp/m.json']);
});

// ---------------------------------------------------------------------------------------------
// Parsers

test('parses node:test TAP: nesting, skip/todo, failure location and diagnostics', () => {
  const root = tmpProject({ 'test/math.test.js': NODE_SRC });
  const file = path.join(root, 'test', 'math.test.js');
  const res = tr.parseNodeTestTap(TAP_SAMPLE.split('<ROOT>').join(root), { root, file });
  const by = Object.fromEntries(res.tests.map((t) => [t.fullName, t]));
  assert.deepStrictEqual(Object.keys(by), ['adds', 'adds badly', 'suite one inner pass', 'suite one inner fail', 'suite one skipped one', 'suite one todo one', 'suite one deeper deep pass', 'parent sub a', 'parent'], 'suites are not tests');
  for (const t of res.tests) { assert.strictEqual(t.file, file); assert.strictEqual(t.framework, 'node-test'); }
  assert.deepStrictEqual([by.adds.status, by.adds.line], ['passed', 5], 'no location: line found in the source');
  assert.deepStrictEqual([by['adds badly'].status, by['adds badly'].line, by['adds badly'].failureLine], ['failed', 9, 10]);
  assert.match(by['adds badly'].message, /2 !== 3/);
  assert.deepStrictEqual([by['suite one inner fail'].line, by['suite one inner fail'].failureLine], [15, 16]);
  assert.match(by['suite one inner fail'].message, /boom/);
  assert.deepStrictEqual(by['suite one inner fail'].ancestors, ['suite one']);
  assert.strictEqual(by['suite one skipped one'].status, 'skipped');
  assert.strictEqual(by['suite one todo one'].status, 'skipped');
  assert.deepStrictEqual(by['suite one deeper deep pass'].ancestors, ['suite one', 'deeper']);
  assert.strictEqual(by['suite one deeper deep pass'].line, 21);
  assert.strictEqual(by['parent sub a'].line, 26);
  assert.strictEqual(by['adds badly'].id, `${file}::adds badly`);
  assert.deepStrictEqual(res.errors, []);

  // Without the run's file, passing tests inherit the file from a failing parent's location.
  const loose = tr.parseNodeTestTap(TAP_SAMPLE.split('<ROOT>').join(root), { root });
  const lb = Object.fromEntries(loose.tests.map((t) => [t.fullName, t]));
  assert.strictEqual(lb['suite one inner pass'].file, file);
  assert.strictEqual(lb['suite one inner pass'].line, 14);
});

test('parses a node:test file that crashed before defining tests as a file error', () => {
  const root = tmpProject({ 'test/broken.test.js': 'const x = ;\n' });
  const res = tr.parseNodeTestTap(TAP_CRASH.split('<ROOT>').join(root), { root });
  assert.strictEqual(res.tests.length, 0);
  assert.strictEqual(res.errors.length, 1);
  assert.strictEqual(res.errors[0].file, path.join(root, 'test', 'broken.test.js'));
  assert.strictEqual(res.errors[0].line, 1);
  assert.match(res.errors[0].message, /SyntaxError: Unexpected token/);
});

test('parses the node:test NDJSON reporter: per-file nesting, hook failures, cancelled and crashed files', () => {
  const root = tmpProject({ 'test/math.test.js': NODE_SRC, 'test/other.test.js': "describe('s', () => {\n  before(() => { throw new Error('hook'); });\n  it('t', () => {});\n});\n" });
  const file = path.join(root, 'test', 'math.test.js');
  const other = path.join(root, 'test', 'other.test.js');
  const ev = (o) => JSON.stringify({ kind: 'test', skip: false, todo: false, durationMs: 0.5, ...o });
  const text = [
    ev({ type: 'pass', name: 'adds', nesting: 0, file, line: 5, column: 1 }),
    ev({ type: 'fail', name: 'adds badly', nesting: 0, file, line: 9, column: 1, failureType: 'testCodeFailure', message: 'Expected values to be strictly equal:\n\n2 !== 3\n', stack: `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal:\n\n2 !== 3\n\n    at TestContext.<anonymous> (${file}:10:10)` }),
    ev({ type: 'pass', name: 'inner pass', nesting: 1, file, line: 14, column: 3 }),
    // a second file interleaved: stacks are kept per file
    ev({ type: 'fail', name: 't', nesting: 1, file: other, line: 3, column: 3, failureType: 'cancelledByParent', message: 'test did not finish before its parent and was cancelled' }),
    ev({ type: 'fail', name: 's', nesting: 0, file: other, line: 1, column: 1, kind: 'suite', failureType: 'hookFailed', message: 'hook', stack: `Error: hook\n    at SuiteContext.<anonymous> (${other}:2:24)` }),
    ev({ type: 'pass', name: 'skipped one', nesting: 1, file, line: 18, column: 6, skip: 'not today' }),
    ev({ type: 'pass', name: 'todo one', nesting: 1, file, line: 19, column: 6, todo: true }),
    ev({ type: 'pass', name: 'deep pass', nesting: 2, file, line: 21, column: 5 }),
    ev({ type: 'pass', name: 'deeper', nesting: 1, file, line: 20, column: 3, kind: 'suite' }),
    ev({ type: 'fail', name: 'suite one', nesting: 0, file, line: 13, column: 1, kind: 'suite', failureType: 'subtestsFailed', message: '1 subtest failed' }),
    ev({ type: 'fail', name: 'test/broken.test.js', nesting: 0, file: path.join(root, 'test', 'broken.test.js'), line: 1, column: 1, failureType: 'testCodeFailure', message: 'test failed', output: `${path.join(root, 'test', 'broken.test.js')}:1\nconst x = ;\n          ^\n\nSyntaxError: Unexpected token ';'\n` }),
    'not json',
  ].join('\n');
  const res = tr.parseNodeTestEvents(text, { root });
  const by = Object.fromEntries(res.tests.map((t) => [t.fullName, t]));
  assert.deepStrictEqual(Object.keys(by).sort(), ['adds', 'adds badly', 'suite one deeper deep pass', 'suite one inner pass', 'suite one skipped one', 'suite one todo one', 's t'].sort());
  assert.deepStrictEqual([by['adds badly'].line, by['adds badly'].failureLine, by['adds badly'].status], [9, 10, 'failed']);
  assert.deepStrictEqual(by['suite one deeper deep pass'].ancestors, ['suite one', 'deeper']);
  assert.deepStrictEqual([by['suite one skipped one'].status, by['suite one skipped one'].message], ['skipped', 'not today']);
  assert.strictEqual(by['suite one todo one'].status, 'skipped');
  assert.deepStrictEqual([by['s t'].file, by['s t'].status, by['s t'].ancestors], [other, 'skipped', ['s']]);
  assert.match(by['s t'].message, /^cancelled/);
  assert.strictEqual(res.errors.length, 2);
  const hook = res.errors.find((e) => e.file === other);
  assert.deepStrictEqual([hook.line, /hook/.test(hook.message)], [1, true]);
  const crash = res.errors.find((e) => /broken/.test(e.file));
  assert.match(crash.message, /SyntaxError/);
  assert.strictEqual(crash.line, 1);
});

test('parses mocha JSON: ancestors from the source, lines, pending, failures and hook errors', () => {
  const root = tmpProject({ 'test/calc.spec.js': MOCHA_SRC });
  const file = path.join(root, 'test', 'calc.spec.js');
  const res = tr.parseMochaJson(mochaJson(root), { root });
  const by = Object.fromEntries(res.tests.map((t) => [t.fullName, t]));
  for (const t of res.tests) { assert.strictEqual(t.file, file); assert.strictEqual(t.framework, 'mocha'); }
  assert.deepStrictEqual([by['calc adds'].status, by['calc adds'].line, by['calc adds'].ancestors], ['passed', 4, ['calc']]);
  assert.deepStrictEqual([by['calc adds badly'].status, by['calc adds badly'].line, by['calc adds badly'].failureLine], ['failed', 8, 9]);
  assert.match(by['calc adds badly'].message, /AssertionError[\s\S]*2 !== 3/);
  assert.strictEqual(by['calc skipped one'].status, 'skipped');
  assert.deepStrictEqual([by['calc pending no fn'].status, by['calc pending no fn'].line], ['skipped', 13]);
  assert.deepStrictEqual([by['calc nested deep'].ancestors, by['calc nested deep'].line], [['calc', 'nested'], 16]);
  assert.strictEqual(by['calc nested deep'].id, `${file}::calc nested deep`);
  assert.strictEqual(res.errors.length, 1);
  assert.deepStrictEqual([res.errors[0].file, res.errors[0].line], [file, 21]);
  assert.match(res.errors[0].message, /"before all" hook[\s\S]*hook blew/);
  assert.strictEqual(res.success, false);

  // Old mocha prints the JSON on stdout among console output.
  const stdout = `some log line\n${JSON.stringify(JSON.parse(mochaJson(root)), null, 2)}\n`;
  assert.strictEqual(tr.parseMochaJson(tr.extractMochaJson(stdout), { root }).tests.length, 5);
  assert.strictEqual(tr.extractMochaJson('no json here'), '');
});

test('node:test and mocha results land on the gutter lines, with failures rolled up to suites', () => {
  const root = tmpProject({ 'test/math.test.js': NODE_SRC, 'test/calc.spec.js': MOCHA_SRC });
  const nodeFile = path.join(root, 'test', 'math.test.js');
  const nodeRes = tr.parseNodeTestTap(TAP_SAMPLE.split('<ROOT>').join(root), { root, file: nodeFile });
  const nl = D.gutterStateForFile(nodeFile, D.discoverTests(NODE_SRC, nodeFile), nodeRes.tests, null);
  assert.strictEqual(nl.get(5).status, 'passed');
  assert.strictEqual(nl.get(9).status, 'failed');
  assert.strictEqual(nl.get(13).status, 'failed', 'describe shows its worst child');
  assert.strictEqual(nl.get(18).status, 'skipped');
  assert.strictEqual(nl.get(21).status, 'passed');

  const mochaFile = path.join(root, 'test', 'calc.spec.js');
  const mochaRes = tr.parseMochaJson(mochaJson(root), { root });
  const ml = D.gutterStateForFile(mochaFile, D.discoverTests(MOCHA_SRC, mochaFile), mochaRes.tests, null);
  assert.strictEqual(ml.get(4).status, 'passed');
  assert.strictEqual(ml.get(8).status, 'failed');
  assert.strictEqual(ml.get(3).status, 'failed');
  assert.strictEqual(ml.get(16).status, 'passed');
});

// ---------------------------------------------------------------------------------------------
// runTests end to end (local processes only)

test('runTests runs real node --test on a temp project: whole file, one test, one suite', { timeout: 60000 }, async () => {
  const dir = tmpProject({ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }), 'test/math.test.js': NODE_SRC });
  const file = path.join(dir, 'test', 'math.test.js');
  const chunks = [];
  const res = await tr.runTests({ cwd: dir, file }, { onOutput: (e) => chunks.push(e.data) });
  assert.strictEqual(res.ok, true, res.error || res.output);
  assert.strictEqual(res.framework, 'node-test');
  assert.strictEqual(res.label, 'node:test');
  assert.strictEqual(res.exitCode, 1);
  assert.deepStrictEqual([res.summary.total, res.summary.passed, res.summary.failed, res.summary.skipped], [9, 5, 2, 2]);
  const by = Object.fromEntries(res.tests.map((t) => [t.fullName, t]));
  assert.deepStrictEqual([by['adds badly'].file, by['adds badly'].line, by['adds badly'].failureLine], [file, 9, 10]);
  assert.deepStrictEqual([by['suite one deeper deep pass'].line, by['suite one deeper deep pass'].ancestors], [21, ['suite one', 'deeper']]);
  assert.strictEqual(by.adds.line, 5);
  assert.match(chunks.join(''), /adds badly/, 'streams the spec reporter output');
  assert.ok(!fs.readdirSync(os.tmpdir()).some((f) => f.startsWith(`akron-test-${process.pid}-`)), 'report file cleaned up');

  const one = await tr.runTests({ cwd: dir, file, testName: 'deep pass', ancestors: ['suite one', 'deeper'] });
  assert.deepStrictEqual(one.tests.map((t) => `${t.fullName}:${t.status}`), ['suite one deeper deep pass:passed']);
  const suite = await tr.runTests({ cwd: dir, file, testName: 'suite one' });
  assert.deepStrictEqual(suite.tests.map((t) => t.name).sort(), ['deep pass', 'inner fail', 'inner pass', 'skipped one', 'todo one']);
});

test('runTests runs a project-local mocha binary and reads its JSON report', async () => {
  const fakeMocha = `#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
const out = argv[argv.indexOf('--reporter-option') + 1].slice('output='.length);
fs.writeFileSync(out, ${JSON.stringify(JSON.stringify(MOCHA_SAMPLE))}.split('<ROOT>').join(process.cwd()));
fs.writeFileSync(process.cwd() + '/argv.json', JSON.stringify(argv));
process.exit(2);
`;
  const dir = tmpProject({
    'package.json': JSON.stringify({ devDependencies: { mocha: '10' } }),
    'node_modules/mocha/package.json': JSON.stringify({ name: 'mocha', bin: { mocha: './bin/mocha.js', _mocha: './bin/_mocha' } }),
    'node_modules/mocha/bin/mocha.js': fakeMocha,
    'test/calc.spec.js': MOCHA_SRC,
  });
  const file = path.join(dir, 'test', 'calc.spec.js');
  const res = await tr.runTests({ cwd: dir, file, testName: 'adds badly', ancestors: ['calc'] });
  assert.strictEqual(res.ok, true, res.error || '');
  assert.strictEqual(res.framework, 'mocha');
  assert.strictEqual(res.exitCode, 2);
  assert.deepStrictEqual([res.summary.total, res.summary.failed, res.summary.skipped], [5, 1, 2]);
  const bad = res.tests.find((t) => t.fullName === 'calc adds badly');
  assert.deepStrictEqual([bad.file, bad.line, bad.failureLine], [file, 8, 9]);
  assert.strictEqual(res.errors.length, 1, 'hook failure');
  const argv = JSON.parse(fs.readFileSync(path.join(dir, 'argv.json'), 'utf8'));
  assert.deepStrictEqual(argv.slice(0, 3), ['--reporter', 'json', '--reporter-option']);
  assert.deepStrictEqual(argv.slice(4), ['--grep', '^calc adds badly$', 'test/calc.spec.js']);
});
