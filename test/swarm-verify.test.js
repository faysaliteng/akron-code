'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('swarm-verify (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Roadmap Phase 6: before a swarm worker is marked done, Akron checks its changed
// files (syntax through ide/edit-guard.runShadowCheck) and runs their tests with a
// time cap; a failing worker gets one fix round, then is marked done-with-failures.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const swarm = require('../electron/swarm');
const verify = require('../electron/swarm-verify');
const swarmRouting = require('../electron/swarm-routing');

const PROVIDER = { model: 'mock-model', baseURL: 'https://x.example/v1', apiKey: 'k' };
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));

const GOOD = 'function add(a, b) {\n  return a + b;\n}\nmodule.exports = { add };\n';
const WRONG = 'function add(a, b) {\n  return a - b;\n}\nmodule.exports = { add };\n';
const BROKEN = 'function add(a, b) {\n  return a + ;\n}\nmodule.exports = { add };\n';
const TEST = "const test = require('node:test');\nconst assert = require('node:assert');\nconst { add } = require('../calc');\ntest('adds', () => assert.strictEqual(add(2, 3), 5));\n";

test('relatedTests finds a file\'s own tests and changed test files', () => {
  const root = tmp('akron-vt-');
  fs.mkdirSync(path.join(root, 'test'));
  fs.mkdirSync(path.join(root, 'src', '__tests__'), { recursive: true });
  fs.writeFileSync(path.join(root, 'test', 'calc.test.js'), TEST);
  fs.writeFileSync(path.join(root, 'src', 'util.js'), 'x');
  fs.writeFileSync(path.join(root, 'src', 'util.spec.ts'), 'x');
  fs.writeFileSync(path.join(root, 'src', '__tests__', 'util.test.js'), 'x');
  fs.writeFileSync(path.join(root, 'test_app.py'), 'x');
  assert.deepEqual(verify.relatedTests(root, ['calc.js']), ['test/calc.test.js']);
  assert.deepEqual(verify.relatedTests(root, ['src/util.js']).sort(), ['src/__tests__/util.test.js', 'src/util.spec.ts']);
  assert.deepEqual(verify.relatedTests(root, ['app.py', 'test/calc.test.js']).sort(), ['test/calc.test.js', 'test_app.py']);
  assert.deepEqual(verify.relatedTests(root, ['README.md']), []);
});

test('changedFiles reads a worktree\'s exact diff (committed, edited and new files)', async () => {
  const root = tmp('akron-vc-');
  const git = (args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(root, 'a.js'), '1');
  fs.writeFileSync(path.join(root, 'b.js'), '1');
  git(['add', '-A']); git(['commit', '-qm', 'init']);
  const base = git(['rev-parse', 'HEAD']).trim();
  fs.writeFileSync(path.join(root, 'a.js'), '2');
  git(['commit', '-qam', 'a']);
  fs.writeFileSync(path.join(root, 'b.js'), '2');
  fs.writeFileSync(path.join(root, 'c.js'), 'new');
  const files = await verify.changedFiles({ cwd: root, worktree: { dir: root, baseHead: base } });
  assert.deepEqual(files.sort(), ['a.js', 'b.js', 'c.js']);
  const reported = await verify.changedFiles({ cwd: root, touched: [path.join(root, 'a.js')], reportFiles: ['`c.js`', 'missing.js', '../outside.js'] });
  assert.deepEqual(reported.sort(), ['a.js', 'c.js']);
});

test('verifyWorker: a syntax error fails; a failing related test fails; good code with passing tests passes', async () => {
  const root = tmp('akron-vw-');
  fs.mkdirSync(path.join(root, 'test'));
  fs.writeFileSync(path.join(root, 'test', 'calc.test.js'), TEST);
  fs.writeFileSync(path.join(root, 'calc.js'), BROKEN);
  const v1 = await verify.verifyWorker({ cwd: root, files: ['calc.js'], timeoutMs: 30000 });
  assert.equal(v1.ok, false);
  assert.ok(v1.checks.some((c) => c.name === 'syntax check' && !c.ok), v1.summary);
  fs.writeFileSync(path.join(root, 'calc.js'), WRONG);
  const v2 = await verify.verifyWorker({ cwd: root, files: ['calc.js'], timeoutMs: 30000 });
  assert.equal(v2.ok, false, v2.summary);
  assert.ok(v2.checks.some((c) => /node --test test\/calc\.test\.js/.test(c.name) && !c.ok), v2.summary);
  fs.writeFileSync(path.join(root, 'calc.js'), GOOD);
  const v3 = await verify.verifyWorker({ cwd: root, files: ['calc.js'], timeoutMs: 30000 });
  assert.equal(v3.ok, true, v3.summary);
  assert.equal(v3.ran, true);
  const v4 = await verify.verifyWorker({ cwd: root, files: [] });
  assert.equal(v4.ran, false);
});

test('a test run cut off by the time cap is not counted as a failure', async () => {
  const root = tmp('akron-vcap-');
  fs.mkdirSync(path.join(root, 'test'));
  fs.writeFileSync(path.join(root, 'slow.js'), 'module.exports = 1;\n');
  fs.writeFileSync(path.join(root, 'test', 'slow.test.js'), "require('node:test')('slow', () => new Promise((r) => setTimeout(r, 20000)));\n");
  const v = await verify.verifyWorker({ cwd: root, files: ['slow.js'], timeoutMs: 1500 });
  assert.equal(v.ok, true, v.summary);
  assert.ok(v.checks.some((c) => c.timedOut), v.summary);
});

function project() {
  const root = tmp('akron-vs-');
  fs.mkdirSync(path.join(root, 'test'));
  fs.writeFileSync(path.join(root, 'test', 'calc.test.js'), TEST);
  return root;
}

test('swarm: a worker whose code fails the checks gets one fix round, then is marked done (checks passed after a fix)', async () => {
  const root = project();
  const prompts = [];
  const out = await swarm.swarm('write calc', {
    cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false, worktreeIsolation: 'off', provider: PROVIDER, emit: () => {},
    tasks: [{ id: 't1', title: 'calc module', prompt: 'write calc.js with add()' }],
    runAgent: async (o) => {
      const last = String(o.messages[o.messages.length - 1].content || '');
      if (!/YOUR SUBTASK|AKRON CHECKED YOUR WORK/.test(last)) return [{ role: 'assistant', content: 'ok' }];
      prompts.push(last);
      if (/AKRON CHECKED YOUR WORK/.test(last)) {
        assert.equal(o.messages.length, 3, 'the fix round continues the worker\'s own conversation');
        fs.writeFileSync(path.join(o.cwd, 'calc.js'), GOOD);
        return [{ role: 'assistant', content: 'fixed\nREPORT\nFiles: calc.js\nChecks: node --test passes\nBlockers: none' }];
      }
      o.emit({ type: 'tool', name: 'Write', args: { file_path: path.join(o.cwd, 'calc.js') } });
      fs.writeFileSync(path.join(o.cwd, 'calc.js'), BROKEN);
      return [{ role: 'assistant', content: 'written\nREPORT\nFiles: calc.js\nChecks: none\nBlockers: none' }];
    },
  });
  assert.equal(prompts.length, 2, 'one work turn and one fix round');
  assert.match(prompts[1], /AKRON CHECKED YOUR WORK[\s\S]*syntax check/);
  const r = out.results[0];
  assert.equal(r.status, 'done');
  assert.equal(r.verify.ok, true);
  assert.equal(r.verify.fixRound, true);
  assert.match(r.result, /^fixed/);
  const run = swarmRouting.state().runs.find((x) => x.goal === 'write calc');
  assert.equal(run.tasks[0].verify.ok, true, 'the board shows the check');
});

test('swarm: checks that still fail after the fix round leave the worker done-with-failures, visibly', async () => {
  const root = project();
  let turns = 0;
  const out = await swarm.swarm('write calc again', {
    cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false, worktreeIsolation: 'off', provider: PROVIDER, emit: () => {},
    tasks: [{ id: 't1', title: 'calc module', prompt: 'write calc.js with add()' }],
    runAgent: async (o) => {
      const last = String(o.messages[o.messages.length - 1].content || '');
      if (!/YOUR SUBTASK|AKRON CHECKED YOUR WORK/.test(last)) return [{ role: 'assistant', content: 'ok' }];
      turns += 1;
      fs.writeFileSync(path.join(o.cwd, 'calc.js'), WRONG); // runs, but the test fails
      return [{ role: 'assistant', content: 'done\nREPORT\nFiles: calc.js\nChecks: none\nBlockers: none' }];
    },
  });
  assert.equal(turns, 2, 'exactly one fix round');
  const r = out.results[0];
  assert.equal(r.status, 'done');
  assert.equal(r.verify.ok, false);
  assert.match(r.result, /Akron's checks still fail after one fix round/);
  const run = swarmRouting.state().runs.find((x) => x.goal === 'write calc again');
  assert.equal(run.tasks[0].verify.ok, false);
  assert.equal(run.tasks[0].status, 'done');
});

test('swarm: verifyWorkers:false skips the checks; a worker that changed nothing is not checked', async () => {
  const root = project();
  let turns = 0;
  const mk = (write) => async (o) => {
    const last = String(o.messages[o.messages.length - 1].content || '');
    if (!/YOUR SUBTASK|AKRON CHECKED/.test(last)) return [{ role: 'assistant', content: 'ok' }];
    turns += 1;
    if (write) fs.writeFileSync(path.join(o.cwd, 'calc.js'), BROKEN);
    return [{ role: 'assistant', content: 'done' + (write ? '\nREPORT\nFiles: calc.js\nChecks: none\nBlockers: none' : '') }];
  };
  const base = { cwd: root, critique: false, monitor: false, retryFailed: false, useMemory: false, assignSkills: false, worktreeIsolation: 'off', provider: PROVIDER, emit: () => {}, tasks: [{ id: 't1', title: 'x', prompt: 'x' }] };
  const a = await swarm.swarm('no checks', { ...base, verifyWorkers: false, runAgent: mk(true) });
  assert.equal(turns, 1);
  assert.equal(a.results[0].verify, undefined);
  turns = 0;
  const b = await swarm.swarm('nothing changed', { ...base, runAgent: mk(false) });
  assert.equal(turns, 1);
  assert.equal(b.results[0].verify, undefined);
});
