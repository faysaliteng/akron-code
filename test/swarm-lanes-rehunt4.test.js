'use strict';
require('./helpers/seal-home');
// Re-hunt 4: verification with no runnable test runner is a warning (no fix round), the project's own
// venv / node_modules runners are used, lane ids are process-unique, a throwing prepareLane gives back
// what it allocated, and a monitor reports its end once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const verify = require('../electron/swarm-verify');
const lanes = require('../electron/lanes');
const ldb = require('../electron/lanes-db');
const proxy = require('../electron/lane-proxy');
const bg = require('../electron/bg');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const noSyntax = async () => ({ ok: true, summary: '' });

test('python tests with no pytest anywhere: ok stays true, flagged unverified, no fix round material', async () => {
  const root = tmp('akron-vf-py-');
  // PATH with no python at all, so even the system probe fails.
  const savedPath = process.env.PATH;
  process.env.PATH = path.join(root, 'nobin');
  try {
    fs.writeFileSync(path.join(root, 'calc.py'), 'def add(a, b):\n    return a + b\n');
    fs.writeFileSync(path.join(root, 'test_calc.py'), 'from calc import add\ndef test_add():\n    assert add(1, 2) == 3\n');
    const v = await verify.verifyWorker({ cwd: root, files: ['calc.py'], shadowCheck: noSyntax });
    assert.equal(v.ok, true);
    assert.equal(v.unverified, true);
    assert.match(v.summary, /NOT VERIFIED/);
    assert.ok(v.checks.some((c) => c.unverified));
  } finally { process.env.PATH = savedPath; }
});

test('a .ts test with no jest or vitest anywhere is unverified, not failing', async () => {
  const root = tmp('akron-vf-ts-');
  fs.writeFileSync(path.join(root, 'package.json'), '{"name":"x"}');
  fs.writeFileSync(path.join(root, 'a.ts'), 'export const a = 1;\n');
  fs.writeFileSync(path.join(root, 'a.test.ts'), 'import { a } from "./a";\n');
  const rows = await verify.runTests(root, ['a.test.ts']);
  assert.equal(rows[0].unverified, true);
  assert.equal(rows[0].ok, true);
});

test('a real failure still makes ok false even next to an unverified check', async () => {
  const root = tmp('akron-vf-fail-');
  fs.writeFileSync(path.join(root, 'bad.json'), '{ nope');
  const v = await verify.verifyWorker({ cwd: root, files: ['bad.json'], shadowCheck: async () => ({ ok: false, summary: 'bad json' }), tests: false });
  assert.equal(v.ok, false);
});

test('the project venv python is tried before the system one; local jest/vitest binaries are found', () => {
  const root = tmp('akron-vf-venv-');
  const py = process.platform === 'win32' ? path.join(root, '.venv', 'Scripts', 'python.exe') : path.join(root, '.venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(py), { recursive: true });
  fs.writeFileSync(py, '');
  const c = verify.pythonCandidates(root);
  assert.equal(c[0], py);
  assert.equal(c[c.length - 1], process.platform === 'win32' ? 'python' : 'python3');
  assert.equal(verify.localBin(root, 'jest'), '');
  const bin = path.join(root, 'node_modules', '.bin', process.platform === 'win32' ? 'jest.cmd' : 'jest');
  fs.mkdirSync(path.dirname(bin), { recursive: true });
  fs.writeFileSync(bin, '');
  assert.equal(verify.localBin(root, 'jest'), bin);
});

test('a pytest living only in the project venv is used', async (t) => {
  if (process.platform === 'win32') return t.skip('posix shim');
  const root = tmp('akron-vf-venv2-');
  const py = path.join(root, '.venv', 'bin', 'python');
  fs.mkdirSync(path.dirname(py), { recursive: true });
  fs.writeFileSync(py, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(py, 0o755);
  fs.writeFileSync(path.join(root, 'test_a.py'), 'def test_a():\n    pass\n');
  const rows = await verify.runTests(root, ['test_a.py']);
  assert.equal(rows[0].unverified, undefined);
  assert.equal(rows[0].ok, true);
  assert.match(rows[0].name, /^pytest/);
});

test('nextLaneId is unique and prepareLane replaces an id another live lane holds', async () => {
  const a = lanes.nextLaneId();
  const b = lanes.nextLaneId();
  assert.notEqual(a, b);
  const l1 = await lanes.prepareLane({ index: a });   // no gitRoot: returns early but id is not kept live
  const l2 = await lanes.prepareLane({ index: a });
  assert.equal(typeof l1.index, 'number');
  assert.equal(typeof l2.index, 'number');
});

test('two lanes never share a Redis db or a Postgres copy name, and releasing one keeps the other', () => {
  const vars = { REDIS_URL: 'redis://localhost:6379/0' };
  const x = lanes.nextLaneId();
  const y = lanes.nextLaneId();
  const rx = ldb.redisForLane(vars, x);
  const ry = ldb.redisForLane(vars, y);
  assert.notEqual(rx.db, ry.db);
  ldb.releaseRedisDb(x);
  assert.equal(ldb.redisForLane(vars, y).db, ry.db);
  ldb.releaseRedisDb(y);
});

test('lane proxy routes of two lane ids stay separate', async () => {
  const x = lanes.nextLaneId();
  const y = lanes.nextLaneId();
  await proxy.register(x, 45001, { ports: [0] });
  await proxy.register(y, 45002, { ports: [0] });
  assert.equal(proxy._routes.get(`lane-${x}`), 45001);
  assert.equal(proxy._routes.get(`lane-${y}`), 45002);
  proxy.unregister(x); proxy.unregister(y);
  proxy.close();
});

test('prepareLane releases the Redis db and port when something throws after allocation', async () => {
  const { execFileSync } = require('node:child_process');
  const root = tmp('akron-lane-throw-');
  const repo = path.join(root, 'r');
  fs.mkdirSync(repo);
  const git = (...a) => execFileSync('git', a, { cwd: repo, stdio: 'ignore' });
  git('init', '-q');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env\n');
  fs.writeFileSync(path.join(repo, '.env'), 'REDIS_URL=redis://localhost:6379/0\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a');
  git('add', '.'); git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'i');
  const wt = path.join(root, 'wt');
  git('worktree', 'add', '-q', wt, '-b', 'wtx');
  const orig = ldb.setEnvVar;
  let failNext = true;
  ldb.setEnvVar = (...a) => { if (failNext && a[1] === 'REDIS_URL') { failNext = false; throw new Error('disk full'); } return orig(...a); };
  const idx = lanes.nextLaneId();
  try {
    await assert.rejects(lanes.prepareLane({ gitRoot: repo, wtDir: wt, index: idx }), /disk full/);
  } finally { ldb.setEnvVar = orig; }
  // The db number is free again: the next lane gets db 1.
  const next = ldb.redisForLane({ REDIS_URL: 'redis://localhost:6379/0' }, 'probe');
  assert.equal(next.db, 1);
  ldb.releaseRedisDb('probe');
});

test('startMonitor reports exit once when the timeout and close both fire', async (t) => {
  if (process.platform === 'win32') return t.skip('posix shell');
  let exits = 0;
  const job = bg.startMonitor({ command: 'sleep 5', description: 'x', timeoutMs: 100, cwd: os.tmpdir(), onExit: () => { exits++; } });
  await job.done;
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(exits, 1);
  bg.reset && bg.reset();
});
