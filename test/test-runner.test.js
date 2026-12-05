'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Inline test runner: framework detection, command building, parsing fixture outputs from vitest,
// jest, pytest (junit xunit1/xunit2), go test -json and cargo test, plus the renderer-side discovery,
// gutter mapping and Fix Failing Test prompt. No network.
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const FX = path.join(__dirname, 'fixtures', 'test-runner');
const tr = require(path.join(ROOT, 'electron', 'ide', 'test-runner.js'));

function loadEsm(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const out = esbuild.transformSync(src, { loader: rel.endsWith('x') ? 'jsx' : 'js', format: 'cjs', target: 'node20' });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', out.code)(require, mod, mod.exports);
  return mod.exports;
}
const D = loadEsm('src/ide/tests/testDiscovery.js');
const TP = loadEsm('src/ide/tests/testPrompts.js');
const TS = loadEsm('src/ide/tests/testStore.js');

const fx = (...p) => path.join(FX, ...p);
const readFx = (name, root) => fs.readFileSync(fx(name), 'utf8').replace(/<ROOT>/g, root);

function tmpProject(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tr-'));
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), content);
  }
  return dir;
}

// ---------------------------------------------------------------------------------------------
// Detection

test('detects vitest, pytest, go test and cargo test from the fixture projects', () => {
  assert.deepStrictEqual(tr.detectFrameworks(fx('js')).frameworks.map((f) => f.id), ['vitest']);
  assert.deepStrictEqual(tr.detectFrameworks(fx('py')).frameworks.map((f) => f.id), ['pytest']);
  assert.deepStrictEqual(tr.detectFrameworks(fx('go')).frameworks.map((f) => f.id), ['go']);
  assert.deepStrictEqual(tr.detectFrameworks(fx('rust')).frameworks.map((f) => f.id), ['cargo']);
  assert.strictEqual(tr.detectFrameworks(fx('go')).frameworks[0].label, 'go test');
  assert.strictEqual(tr.detectFrameworks(path.join(os.tmpdir(), 'akron-does-not-exist-' + Date.now())).ok, false);
});

test('detects jest and pytest from their other config styles; nothing in an empty folder', () => {
  const cases = [
    [{ 'package.json': JSON.stringify({ devDependencies: { jest: '^29' } }) }, ['jest']],
    [{ 'package.json': JSON.stringify({ scripts: { test: 'jest --ci' } }) }, ['jest']],
    [{ 'package.json': '{}', 'jest.config.js': 'module.exports = {}' }, ['jest']],
    [{ 'package.json': JSON.stringify({ devDependencies: { vitest: '1', jest: '29' } }) }, ['vitest', 'jest']],
    [{ 'pytest.ini': '[pytest]\n' }, ['pytest']],
    [{ 'setup.cfg': '[tool:pytest]\naddopts = -q\n' }, ['pytest']],
    [{ 'tox.ini': '[pytest]\n' }, ['pytest']],
    [{ 'pyproject.toml': '[project]\ndependencies = ["pytest>=8"]\n' }, ['pytest']],
    [{ 'README.md': 'hi' }, []],
  ];
  for (const [files, want] of cases) {
    const dir = tmpProject(files);
    try {
      assert.deepStrictEqual(tr.detectFrameworks(dir).frameworks.map((f) => f.id), want, JSON.stringify(files));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('frameworkForFile walks up to the nearest project of the right language', () => {
  const go = tr.frameworkForFile(FX, fx('go', 'calc', 'calc_test.go'));
  assert.strictEqual(go.id, 'go');
  assert.strictEqual(go.root, fx('go'));
  assert.strictEqual(tr.frameworkForFile(FX, fx('js', 'src', 'math.test.ts')).id, 'vitest');
  assert.strictEqual(tr.frameworkForFile(FX, fx('py', 'tests', 'test_calc.py')).root, fx('py'));
  assert.strictEqual(tr.frameworkForFile(FX, fx('rust', 'src', 'math.rs')).id, 'cargo');
  assert.strictEqual(tr.frameworkForFile(FX, fx('go', 'go.mod')), null, 'non-source file');
  // a JS file in the Go project has no JS framework
  assert.strictEqual(tr.frameworkForFile(fx('go'), fx('go', 'calc', 'x.test.js')), null);
});

// ---------------------------------------------------------------------------------------------
// Commands

test('builds machine-readable commands for every framework', () => {
  const vit = tr.buildCommand({ id: 'vitest', root: '/p' }, { file: '/p/src/a.test.ts', testName: 'adds (1+1)', ancestors: ['math'] }, { node: '/usr/bin/node', bin: '/p/node_modules/vitest/vitest.mjs', reportFile: '/tmp/r.json' });
  assert.deepStrictEqual(vit.args, ['/p/node_modules/vitest/vitest.mjs', 'run', '--reporter=default', '--reporter=json', '--outputFile.json=/tmp/r.json', 'src/a.test.ts', '-t', 'math adds \\(1\\+1\\)']);
  assert.strictEqual(vit.cmd, '/usr/bin/node');

  const jest = tr.buildCommand({ id: 'jest', root: '/p' }, { file: '/p/src/a.test.js', testName: 'works' }, { node: 'node', bin: '/p/node_modules/jest/bin/jest.js', reportFile: '/tmp/j.json' });
  assert.deepStrictEqual(jest.args, ['/p/node_modules/jest/bin/jest.js', '--json', '--outputFile=/tmp/j.json', '--testLocationInResults', '--watchAll=false', '--runTestsByPath', 'src/a.test.js', '-t', 'works']);

  const py = tr.buildCommand({ id: 'pytest', root: '/p' }, { file: '/p/tests/test_calc.py', testName: 'test_mul', ancestors: ['TestCalc'] }, { python: '/p/.venv/bin/python', reportFile: '/tmp/p.xml' });
  assert.deepStrictEqual(py.args, ['-m', 'pytest', '-o', 'junit_family=xunit1', '--junitxml=/tmp/p.xml', '-q', '-p', 'no:cacheprovider', 'tests/test_calc.py::TestCalc::test_mul']);

  const go = tr.buildCommand({ id: 'go', root: '/p' }, { file: '/p/calc/calc_test.go', testName: 'bad', ancestors: ['TestTable'] }, { go: '/usr/local/go/bin/go' });
  assert.deepStrictEqual(go.args, ['test', '-json', '-run', '^TestTable$/^bad$', './calc']);
  assert.deepStrictEqual(tr.buildCommand({ id: 'go', root: '/p' }, {}, { go: 'go' }).args, ['test', '-json', './...']);

  const cargo = tr.buildCommand({ id: 'cargo', root: '/p' }, { file: '/p/tests/integration.rs', testName: 'integration_ok' }, { cargo: 'cargo' });
  assert.deepStrictEqual(cargo.args, ['test', '--no-fail-fast', '--test', 'integration', 'integration_ok', '--', '--color=never']);

  assert.match(tr.buildCommand({ id: 'go', root: '/p' }, {}, { go: null }).error, /Go was not found/);
  assert.match(tr.buildCommand({ id: 'pytest', root: '/p' }, {}, { python: null }).error, /Python was not found/);
});

// ---------------------------------------------------------------------------------------------
// Parsers

test('parses the vitest JSON reporter and maps tests to declaration lines', () => {
  const root = fx('js');
  const res = tr.parseJestJson(readFx('vitest-report.json', root), { root, framework: 'vitest' });
  const by = Object.fromEntries(res.tests.map((t) => [t.fullName, t]));
  const file = path.join(root, 'src', 'math.test.ts');
  assert.strictEqual(by['math adds'].file, file);
  assert.strictEqual(by['math adds'].line, 5);
  assert.strictEqual(by['math adds'].status, 'passed');
  assert.strictEqual(by['math adds negatives'].line, 9);
  assert.strictEqual(by['math adds negatives'].status, 'failed');
  assert.strictEqual(by['math adds negatives'].failureLine, 10);
  assert.match(by['math adds negatives'].message, /expected -3 to be -4/);
  assert.strictEqual(by['math nested skipped one'].status, 'skipped');
  assert.strictEqual(by['math nested skipped one'].line, 14);
  assert.deepStrictEqual(by['math nested skipped one'].ancestors, ['math', 'nested']);
});

test('parses jest --json with --testLocationInResults, strips ANSI and reports suites that failed to run', () => {
  const root = fx('js');
  const res = tr.parseJestJson(readFx('jest-report.json', root), { root, framework: 'jest', readSource: () => '' });
  const fail = res.tests.find((t) => t.status === 'failed');
  assert.strictEqual(fail.line, 9, 'uses the location jest reports');
  assert.strictEqual(fail.failureLine, 10);
  assert.ok(!fail.message.includes('\u001b'), 'ANSI stripped');
  assert.match(fail.message, /Expected: -4/);
  assert.strictEqual(res.tests.find((t) => t.name === 'adds').line, 5);
  assert.strictEqual(res.errors.length, 1);
  assert.strictEqual(res.errors[0].file, path.join(root, 'src', 'broken.test.ts'));
  assert.strictEqual(res.errors[0].line, 3);
  assert.match(res.errors[0].message, /Test suite failed to run/);
});

test('parses pytest junit xml (xunit1 file/line, and xunit2 via classname + source search)', () => {
  const root = fx('py');
  const file = path.join(root, 'tests', 'test_calc.py');
  for (const name of ['pytest-xunit1.xml', 'pytest-xunit2.xml']) {
    const res = tr.parsePytestJunit(readFx(name, root), { root });
    const by = Object.fromEntries(res.tests.map((t) => [t.fullName, t]));
    assert.deepStrictEqual(Object.keys(by).sort(), ['TestCalc::test_div', 'TestCalc::test_mul', 'test_add', 'test_sub_broken'], name);
    for (const t of res.tests) assert.strictEqual(t.file, file, name);
    assert.strictEqual(by.test_add.line, 8, name);
    assert.strictEqual(by.test_add.status, 'passed');
    assert.strictEqual(by.test_sub_broken.line, 12, name);
    assert.strictEqual(by.test_sub_broken.status, 'failed');
    assert.strictEqual(by.test_sub_broken.failureLine, 13, name);
    assert.match(by.test_sub_broken.message, /assert 0 == 1/);
    assert.match(by.test_sub_broken.message, />\s+assert sub\(1, 1\) == 1/, 'XML entities decoded');
    assert.strictEqual(by['TestCalc::test_mul'].line, 17, name);
    assert.deepStrictEqual(by['TestCalc::test_mul'].ancestors, ['TestCalc']);
    assert.strictEqual(by['TestCalc::test_div'].status, 'skipped');
  }
});

test('parses go test -json including subtests, skips and failure lines', () => {
  const root = fx('go');
  const res = tr.parseGoTestJson(fs.readFileSync(fx('go-test.json'), 'utf8'), { root });
  const by = Object.fromEntries(res.tests.map((t) => [t.name, t]));
  const file = path.join(root, 'calc', 'calc_test.go');
  assert.strictEqual(by.TestAdd.status, 'passed');
  assert.strictEqual(by.TestAdd.line, 5);
  assert.strictEqual(by.TestAdd.file, file);
  assert.strictEqual(by.TestAddBroken.status, 'failed');
  assert.strictEqual(by.TestAddBroken.line, 11);
  assert.strictEqual(by.TestAddBroken.failureLine, 13);
  assert.match(by.TestAddBroken.message, /Add\(2, 2\) = 4, want 5/);
  assert.strictEqual(by['TestTable/bad'].status, 'failed');
  assert.strictEqual(by['TestTable/bad'].line, 17, 'subtests map to their parent func');
  assert.strictEqual(by['TestTable/bad'].failureLine, 19);
  assert.strictEqual(by['TestTable/ok'].status, 'passed');
  assert.strictEqual(by.TestSkip.status, 'skipped');
  assert.deepStrictEqual(res.errors, []);
});

test('reports go build failures as file errors', () => {
  const out = [
    { Action: 'start', Package: 'example.com/goproj/calc' },
    { Action: 'output', Package: 'example.com/goproj/calc', Output: '# example.com/goproj/calc\n' },
    { Action: 'output', Package: 'example.com/goproj/calc', Output: 'calc/calc.go:3:30: undefined: c\n' },
    { Action: 'fail', Package: 'example.com/goproj/calc', Elapsed: 0 },
  ].map((o) => JSON.stringify(o)).join('\n');
  const res = tr.parseGoTestJson(out, { root: fx('go') });
  assert.strictEqual(res.tests.length, 0);
  assert.strictEqual(res.errors.length, 1);
  assert.strictEqual(res.errors[0].line, 3);
  assert.match(res.errors[0].message, /undefined: c/);
});

test('parses cargo test output: unit tests in modules, integration tests, doc tests, panics', () => {
  const root = fx('rust');
  const res = tr.parseCargoTestOutput(fs.readFileSync(fx('cargo-test.txt'), 'utf8'), { root });
  const by = Object.fromEntries(res.tests.map((t) => [t.fullName, t]));
  assert.strictEqual(by['tests::it_works'].status, 'passed');
  assert.strictEqual(by['tests::it_works'].file, path.join(root, 'src', 'lib.rs'));
  assert.strictEqual(by['tests::it_works'].line, 15);
  assert.strictEqual(by['tests::it_fails'].status, 'failed');
  assert.strictEqual(by['tests::it_fails'].line, 20);
  assert.strictEqual(by['tests::it_fails'].failureLine, 21);
  assert.match(by['tests::it_fails'].message, /left: 4\s+right: 5/);
  assert.strictEqual(by['math::tests::mul_bad'].file, path.join(root, 'src', 'math.rs'), 'module path -> src/math.rs');
  assert.strictEqual(by['math::tests::mul_bad'].line, 6);
  assert.strictEqual(by['math::tests::mul_bad'].failureLine, 7);
  assert.match(by['math::tests::mul_bad'].message, /mul broke/);
  assert.strictEqual(by['tests::ignored_one'].status, 'skipped');
  assert.strictEqual(by.integration_ok.file, path.join(root, 'tests', 'integration.rs'));
  assert.strictEqual(by.integration_ok.line, 2);
  assert.strictEqual(by.add.file, path.join(root, 'src', 'lib.rs'));
  assert.strictEqual(by.add.line, 5, 'doc test line');
  assert.deepStrictEqual(res.errors, []);
});

test('reports cargo compile errors with their location', () => {
  const out = 'error[E0425]: cannot find value `x` in this scope\n --> src/lib.rs:9:5\n  |\n9 |     x\n  |     ^ not found\n\nerror: could not compile `rsproj`\n';
  const res = tr.parseCargoTestOutput(out, { root: fx('rust') });
  assert.strictEqual(res.tests.length, 0);
  assert.strictEqual(res.errors[0].line, 9);
  assert.strictEqual(res.errors[0].file, path.join(fx('rust'), 'src', 'lib.rs'));
});

// ---------------------------------------------------------------------------------------------
// runTests end to end (local processes only)

test('runTests runs a project-local jest binary and reads its JSON report', async () => {
  const report = JSON.stringify({
    success: false,
    testResults: [{
      name: '<ROOT>/sum.test.js',
      status: 'failed',
      assertionResults: [
        { ancestorTitles: [], title: 'sums', fullName: 'sums', status: 'failed', failureMessages: ['Error: nope\n    at <ROOT>/sum.test.js:2:9'], location: { line: 1, column: 1 } },
      ],
    }],
  });
  const fakeJest = `#!/usr/bin/env node
const fs = require('fs');
const out = process.argv.find((a) => a.startsWith('--outputFile=')).slice('--outputFile='.length);
fs.writeFileSync(out, ${JSON.stringify(report)}.split('<ROOT>').join(process.cwd()));
fs.writeFileSync(process.cwd() + '/argv.json', JSON.stringify(process.argv.slice(2)));
console.log('FAIL sum.test.js');
process.exit(1);
`;
  const dir = tmpProject({
    'package.json': JSON.stringify({ devDependencies: { jest: '29' } }),
    'node_modules/jest/package.json': JSON.stringify({ name: 'jest', bin: { jest: 'bin/jest.js' } }),
    'node_modules/jest/bin/jest.js': fakeJest,
    'sum.test.js': "test('sums', () => {\n  throw new Error('nope');\n});\n",
  });
  const real = fs.realpathSync(dir);
  try {
    const chunks = [];
    const res = await tr.runTests({ cwd: real, file: path.join(real, 'sum.test.js'), testName: 'sums' }, { onOutput: (e) => chunks.push(e.data) });
    assert.strictEqual(res.ok, true, res.error || '');
    assert.strictEqual(res.framework, 'jest');
    assert.strictEqual(res.exitCode, 1);
    assert.deepStrictEqual(res.summary && [res.summary.total, res.summary.failed], [1, 1]);
    assert.strictEqual(res.tests[0].file, path.join(real, 'sum.test.js'));
    assert.strictEqual(res.tests[0].failureLine, 2);
    assert.match(chunks.join(''), /FAIL sum\.test\.js/, 'streams output');
    const argv = JSON.parse(fs.readFileSync(path.join(real, 'argv.json'), 'utf8'));
    assert.ok(argv.includes('--testLocationInResults') && argv.includes('sum.test.js') && argv.includes('sums'));
    assert.ok(!fs.readdirSync(os.tmpdir()).some((f) => f.startsWith(`akron-test-${process.pid}-`)), 'report file cleaned up');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const haveGo = spawnSync('go', ['version'], { encoding: 'utf8' }).status === 0;
test('runTests runs real go test -json on the fixture module (offline)', { skip: !haveGo && 'go not installed', timeout: 120000 }, async () => {
  const prevFlags = process.env.GOFLAGS;
  process.env.GOFLAGS = '-mod=mod';
  process.env.GOPROXY = 'off';
  try {
    const res = await tr.runTests({ cwd: fx('go'), file: fx('go', 'calc', 'calc_test.go') });
    assert.strictEqual(res.framework, 'go', res.error || '');
    const by = Object.fromEntries(res.tests.map((t) => [t.name, t]));
    assert.strictEqual(by.TestAdd.status, 'passed');
    assert.strictEqual(by.TestAddBroken.status, 'failed');
    assert.strictEqual(by.TestAddBroken.failureLine, 13);
    const one = await tr.runTests({ cwd: fx('go'), file: fx('go', 'calc', 'calc_test.go'), testName: 'TestAdd' });
    assert.deepStrictEqual(one.tests.map((t) => t.name), ['TestAdd']);
  } finally {
    if (prevFlags === undefined) delete process.env.GOFLAGS; else process.env.GOFLAGS = prevFlags;
    delete process.env.GOPROXY;
  }
});

test('runTests refuses files outside the workspace and explains missing frameworks', async () => {
  const a = await tr.runTests({ cwd: fx('go'), file: fx('py', 'tests', 'test_calc.py') });
  assert.strictEqual(a.ok, false);
  assert.match(a.error, /outside the workspace/);
  const dir = tmpProject({ 'notes.txt': 'x', 'app.js': '' });
  try {
    const b = await tr.runTests({ cwd: dir, file: path.join(dir, 'app.js') });
    assert.strictEqual(b.ok, false);
    assert.match(b.error, /No supported test framework/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------------------------
// Renderer side: discovery, gutter mapping, store, Fix Failing Test prompt

test('discovers test declarations for the gutter in JS/TS, Python, Go and Rust', () => {
  const js = D.discoverTests(fs.readFileSync(fx('js', 'src', 'math.test.ts'), 'utf8'), fx('js', 'src', 'math.test.ts'));
  assert.deepStrictEqual(js.map((t) => [t.name, t.line, t.kind, t.ancestors.join('>')]), [
    ['math', 4, 'suite', ''],
    ['adds', 5, 'test', 'math'],
    ['adds negatives', 9, 'test', 'math'],
    ['nested', 13, 'suite', 'math'],
    ['skipped one', 14, 'test', 'math>nested'],
    ['add(%i, %i) -> %i', 18, 'test', ''],
  ]);
  assert.strictEqual(js[5].each, true);
  assert.strictEqual(js[4].skipped, true);

  const py = D.discoverTests(fs.readFileSync(fx('py', 'tests', 'test_calc.py'), 'utf8'), 'tests/test_calc.py');
  assert.deepStrictEqual(py.map((t) => [t.name, t.line, t.ancestors.join('>')]), [
    ['test_add', 8, ''], ['test_sub_broken', 12, ''], ['TestCalc', 16, ''], ['test_mul', 17, 'TestCalc'], ['test_div', 21, 'TestCalc'],
  ]);
  const go = D.discoverTests(fs.readFileSync(fx('go', 'calc', 'calc_test.go'), 'utf8'), 'calc/calc_test.go');
  assert.deepStrictEqual(go.map((t) => [t.name, t.line]), [['TestAdd', 5], ['TestAddBroken', 11], ['TestTable', 17], ['TestSkip', 22]]);
  const rs = D.discoverTests(fs.readFileSync(fx('rust', 'src', 'lib.rs'), 'utf8'), 'src/lib.rs');
  assert.deepStrictEqual(rs.map((t) => [t.name, t.line]), [['it_works', 15], ['it_fails', 20], ['ignored_one', 26]]);
  assert.strictEqual(D.isTestFile('src/app.ts'), false);
  assert.strictEqual(D.isTestFile('src/app.spec.tsx'), true);
  assert.strictEqual(D.isTestFile('src/lib.rs', 'fn main() {}'), false);
  assert.deepStrictEqual(D.runTargetFor(js[5]), { testName: null, ancestors: [] }, '.each runs its enclosing scope');
  assert.deepStrictEqual(D.runTargetFor(js[4]), { testName: 'skipped one', ancestors: ['math', 'nested'] });
});

test('gutter state merges discovery with results, rolls failures up to suites and shows running', () => {
  const root = fx('js');
  const file = path.join(root, 'src', 'math.test.ts');
  const discovered = D.discoverTests(fs.readFileSync(file, 'utf8'), file);
  const { tests } = tr.parseJestJson(readFx('vitest-report.json', root), { root, framework: 'vitest' });
  const lines = D.gutterStateForFile(file, discovered, tests, null);
  assert.strictEqual(lines.get(5).status, 'passed');
  assert.strictEqual(lines.get(9).status, 'failed');
  assert.strictEqual(lines.get(4).status, 'failed', 'describe shows its worst child');
  assert.strictEqual(lines.get(14).status, 'skipped');
  assert.strictEqual(lines.get(18).status, null, '.each title never matched: stays a plain Run glyph');
  const running = D.gutterStateForFile(file, discovered, tests, { line: 5 });
  assert.strictEqual(running.get(5).status, 'running');
  assert.strictEqual(running.get(9).status, 'failed');
});

test('store keeps per-file results, merges single-test runs and survives failed launches', () => {
  const file = '/w/a.test.js';
  const t = (name, status) => ({ id: `${file}::${name}`, file, name, status, line: 1 });
  TS.applyRunResult({ file, framework: 'jest', tests: [t('a', 'passed'), t('b', 'failed')] });
  TS.applyRunResult({ file, testName: 'b', tests: [t('b', 'passed')] });
  assert.deepStrictEqual(TS.getFileState(file).tests.map((x) => `${x.name}:${x.status}`).sort(), ['a:passed', 'b:passed']);
  TS.applyRunResult({ file, error: 'jest is not installed', tests: [] });
  assert.strictEqual(TS.getFileState(file).tests.length, 2);
  assert.strictEqual(TS.getFileState(file).error, 'jest is not installed');
  let calls = 0;
  const off = TS.subscribe(() => { calls++; });
  TS.setRunning(file, { line: 3 });
  assert.deepStrictEqual(TS.getRunning('\\w\\a.test.js'.replace(/\\/g, '/')), { line: 3 });
  TS.setRunning(file, null);
  off();
  assert.strictEqual(calls, 2);
});

test('Fix Failing Test prompt includes the failure and the test source', () => {
  const root = fx('py');
  const file = path.join(root, 'tests', 'test_calc.py');
  const source = fs.readFileSync(file, 'utf8');
  const { tests } = tr.parsePytestJunit(readFx('pytest-xunit1.xml', root), { root });
  const failed = tests.find((x) => x.status === 'failed');
  const prompt = TP.buildFixTestPrompt({ result: failed, relPath: 'tests/test_calc.py', source, framework: 'pytest', command: 'python -m pytest tests/test_calc.py::test_sub_broken' });
  assert.match(prompt, /Test: test_sub_broken/);
  assert.match(prompt, /File: tests\/test_calc\.py:12/);
  assert.match(prompt, /Failure at line: 13/);
  assert.match(prompt, /assert 0 == 1/);
  assert.match(prompt, /```python\ndef test_sub_broken\(\):\n    assert sub\(1, 1\) == 1\n```/);
  assert.ok(!prompt.includes('class TestCalc'), 'only the failing test body');

  const jsSrc = fs.readFileSync(fx('js', 'src', 'math.test.ts'), 'utf8');
  assert.strictEqual(TP.extractTestSource(jsSrc, 9, 'math.test.ts'), "  it('adds negatives', () => {\n    expect(add(-1, -2)).toBe(-4);\n  });");
  const goSrc = fs.readFileSync(fx('go', 'calc', 'calc_test.go'), 'utf8');
  assert.match(TP.extractTestSource(goSrc, 11, 'calc_test.go'), /^func TestAddBroken[\s\S]*\n}$/);
  const huge = TP.buildFixTestPrompt({ result: { name: 'x', line: 1, message: 'E'.repeat(20000) }, source: 'test("x", () => {})' });
  assert.ok(huge.length < 7000, 'failure text is capped');
});

test('MonacoPane keeps the test runner wiring small and breakpoints intact; IPC + preload expose the runner', () => {
  const mp = fs.readFileSync(path.join(ROOT, 'src', 'ide', 'MonacoPane.jsx'), 'utf8');
  assert.match(mp, /useTestGutter\(/);
  assert.match(mp, /<TestGutterBar /);
  assert.match(mp, /!isTestGlyphTarget\(ev\)/, 'test glyph clicks do not toggle breakpoints');
  assert.match(mp, /onToggleBreakpoint\(r\.activeTabPath, ev\.target\.position\.lineNumber\)/);
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ide', 'ipc.js'), 'utf8');
  for (const ch of ['ide:testDetect', 'ide:testRun', 'ide:testCancel', 'ide:testOutput']) assert.ok(ipc.includes(ch), ch);
  assert.match(ipc, /isTrustedRendererEvent\(e\)/);
  const pre = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  for (const fn of ['ideTestDetect', 'ideTestRun', 'ideTestCancel', 'onIdeTestOutput']) assert.ok(pre.includes(fn + ':'), fn);
  const hook = fs.readFileSync(path.join(ROOT, 'src', 'ide', 'tests', 'useTestGutter.js'), 'utf8');
  assert.match(hook, /GlyphMarginLane\.Right/, 'test glyphs use their own lane next to breakpoints');
});
