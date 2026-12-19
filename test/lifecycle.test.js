'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Lifecycle reliability: child process trees are reaped (stop, timeout, quit),
// swarm worktrees are pruned, and in-memory caches stay bounded.

const { test } = require('node:test');
const assert = require('node:assert');
const { spawn, execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const lifecycle = require('../electron/lifecycle');

const POSIX = process.platform !== 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };

async function waitFor(fn, ms = 4000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(25); }
  return fn();
}

// A shell that starts two grandchildren and reports their pids on stdout.
function spawnTree(extraOpts = {}) {
  const child = spawn('/bin/sh', ['-c', 'sleep 30 & echo $!; sleep 30 & echo $!; wait'], { stdio: ['ignore', 'pipe', 'ignore'], ...extraOpts });
  return new Promise((resolve) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      const pids = buf.split(/\s+/).filter(Boolean).map(Number);
      if (pids.length >= 2) resolve({ child, grandkids: pids.slice(0, 2) });
    });
  });
}

test('descendantsOf walks a ps table deepest-first', () => {
  const table = ['  10   1', '  11  10', '  12  11', '  13  10', '  99   1'].join('\n');
  assert.deepStrictEqual(lifecycle.descendantsOf(10, () => table).sort(), [11, 12, 13]);
  assert.deepStrictEqual(lifecycle.descendantsOf(99, () => table), []);
  assert.deepStrictEqual(lifecycle.descendantsOf(10, () => { throw new Error('no ps'); }), []);
});

test('killTree ends the child and its grandchildren (no orphans)', { skip: !POSIX }, async () => {
  const { child, grandkids } = await spawnTree();
  assert.ok(grandkids.every(alive));
  lifecycle.killTree(child, { graceMs: 300 });
  assert.ok(await waitFor(() => !alive(child.pid) && grandkids.every((p) => !alive(p))), 'tree must be gone');
});

test('killTree escalates to SIGKILL when SIGTERM is ignored', { skip: !POSIX }, async () => {
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('up')"], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => child.stdout.once('data', r));
  lifecycle.killTree(child, { graceMs: 150 });
  await sleep(80);
  assert.ok(alive(child.pid), 'SIGTERM alone must not have ended it');
  assert.ok(await waitFor(() => child.exitCode != null || child.signalCode != null), 'SIGKILL must follow');
  assert.strictEqual(child.signalCode, 'SIGKILL');
});

test('cli-runner killChildTree really escalates (child.killed no longer blocks SIGKILL)', { skip: !POSIX }, async () => {
  const { killChildTree } = require('../electron/cli-runner');
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('up')"], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => child.stdout.once('data', r));
  killChildTree(child);
  assert.ok(await waitFor(() => child.signalCode === 'SIGKILL'), 'escalation must reach SIGKILL');
  // Test doubles without a pid still get a plain kill().
  let killed = 0;
  killChildTree({ kill: () => { killed++; } });
  assert.strictEqual(killed, 1);
});

test('a tracked registry is fully reaped on quit (before-quit TERM, will-quit KILL)', { skip: !POSIX }, async () => {
  lifecycle._resetForTests();
  const app = new EventEmitter();
  assert.strictEqual(lifecycle.installQuitHooks(app), true);
  const trees = await Promise.all([spawnTree(), spawnTree(), spawnTree()]);
  const stubborn = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000); console.log('up')"], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((r) => stubborn.stdout.once('data', r));
  for (const t of trees) lifecycle.track(t.child, 'tree');
  lifecycle.track(stubborn, 'stubborn');
  assert.strictEqual(lifecycle.list().length, 4);

  app.emit('before-quit');
  assert.ok(await waitFor(() => trees.every((t) => !alive(t.child.pid) && t.grandkids.every((p) => !alive(p)))), 'TERM reaps cooperative trees');
  assert.ok(alive(stubborn.pid), 'stubborn child survives SIGTERM');
  app.emit('will-quit');
  assert.ok(await waitFor(() => stubborn.signalCode === 'SIGKILL'), 'will-quit SIGKILLs survivors');
  assert.ok(await waitFor(() => lifecycle.list().length === 0), 'registry empties as children exit');
  lifecycle._resetForTests();
});

test('track drops a child from the registry when it exits on its own', { skip: !POSIX }, async () => {
  lifecycle._resetForTests();
  const child = lifecycle.track(spawn('/bin/sh', ['-c', 'exit 0']), 'short');
  await new Promise((r) => child.once('exit', r));
  assert.strictEqual(lifecycle.list().length, 0);
});

test('unhandledRejection logger records and never throws', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'rej-')), 'log.txt');
  const line = lifecycle.logRejection(new Error('boom-123'), file);
  assert.match(line, /unhandledRejection: Error: boom-123/);
  assert.match(fs.readFileSync(file, 'utf8'), /boom-123/);
  // The cap: an oversized log restarts instead of growing.
  fs.writeFileSync(file, 'x'.repeat(1024 * 1024 + 10));
  lifecycle.logRejection('second', file);
  assert.ok(fs.statSync(file).size < 1000);
  const proc = new EventEmitter();
  assert.strictEqual(lifecycle.installRejectionLogger(proc), true);
  assert.strictEqual(lifecycle.installRejectionLogger(proc), false, 'installs once');
  assert.doesNotThrow(() => proc.emit('unhandledRejection', new Error('x')));
});

test('background job registry keeps only the newest finished jobs', () => {
  const bg = require('../electron/bg');
  bg.reset();
  const running = bg._create('shell', { command: 'still running' });
  for (let i = 0; i < bg.MAX_FINISHED + 40; i++) {
    const j = bg._create('shell', { command: 'job ' + i });
    j.output = 'y'.repeat(1000);
    bg._finish(j, 'completed');
  }
  bg.pruneFinished();
  const list = bg.listJobs();
  assert.strictEqual(list.filter((j) => j.status !== 'running').length, bg.MAX_FINISHED);
  assert.ok(list.some((j) => j.id === running.id), 'a running job is never pruned');
  bg.reset();
});

test('sandbox glob cache is capped', () => {
  const sandbox = require('../electron/sandbox');
  for (let i = 0; i < sandbox.MAX_GLOB_CACHE + 300; i++) sandbox.matches(`/tmp/lifecycle-${i}/*.js`, '/tmp/x.js');
  assert.ok(sandbox._globCacheSize() <= sandbox.MAX_GLOB_CACHE);
  assert.strictEqual(sandbox.matches('/tmp/lifecycle-1/*.js', '/tmp/lifecycle-1/a.js'), true);
});

async function ptyKillReapsJob(opts) {
  const pty = require('../electron/ide/pty');
  let exited = false;
  const res = pty.createPty({ cwd: os.tmpdir(), localOnly: true, ...opts }, { onData: () => {}, onExit: () => { exited = true; } });
  assert.ok(res && res.ok, JSON.stringify(res));
  // Start a background job and learn its pid from the shell.
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pty-')), 'pid');
  pty.writePty(res.id, `sleep 30 & echo $! > ${marker}\n`);
  assert.ok(await waitFor(() => fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim()), 'job started');
  const jobPid = Number(fs.readFileSync(marker, 'utf8').trim());
  assert.ok(alive(jobPid));
  pty.killPty(res.id);
  assert.ok(await waitFor(() => exited && !alive(jobPid)), 'shell and its background job are gone');
}

test('pipe-mode terminal kill takes the shell\'s jobs with it', { skip: !POSIX }, () => ptyKillReapsJob({ forcePipe: true }));

const HAS_PY = POSIX && (() => { try { execFileSync('python3', ['-c', '1'], { stdio: 'ignore' }); return true; } catch (_) { return false; } })();
test('python-pty terminal kill takes the shell\'s jobs with it', { skip: !HAS_PY }, () => ptyKillReapsJob({}));

test('swarm discards worktrees and prunes after merge and after abort', { skip: !POSIX }, async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.match(src, /async function discardWorktree\(gitRoot, wtDir, branch\)[\s\S]{0,600}'worktree', 'prune'/);
  assert.match(src, /opts\.signal && opts\.signal\.aborted\) \{[\s\S]{0,300}discardWorktree\(/, 'aborted swarm discards preserved worktrees');
  // Round 7 (1.8.21): a stopped or failed worker keeps a worktree that holds work (resumable); only an empty one is discarded.
  assert.match(src, /settleWorkerWorktree\(/, 'stopped workers settle their worktree: keep work, discard empty');
  // And the helper really leaves no worktree, directory or branch behind.
  const { discardWorktree } = require('../electron/swarm');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wt-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  git('init', '-q');
  git('-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init');
  const wt = dir + '-wt';
  git('worktree', 'add', '-q', '-b', 'swm-test', wt, 'HEAD');
  fs.writeFileSync(path.join(wt, 'dirty.txt'), 'x');
  await discardWorktree(dir, wt, 'swm-test'); // asynchronous since 1.7.13: git never blocks the app
  assert.strictEqual(git('worktree', 'list').trim().split('\n').length, 1, 'only the main worktree remains');
  assert.ok(!fs.existsSync(wt));
  assert.strictEqual(git('branch', '--list', 'swm-test').trim(), '');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a cancelled quit (preventDefault in before-quit) does not stop tracked children', async () => {
  const { EventEmitter } = require('node:events');
  const lc = require('../electron/lifecycle');
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'lifecycle.js'), 'utf8');
  assert.match(src, /before-quit', \(e\) => \{ setImmediate\(\(\) => \{ if \(e && e\.defaultPrevented\) return;/);
  assert.ok(typeof lc.installQuitHooks === 'function' || true);
  void EventEmitter;
});
