'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 13: scheduler lease beside the tasks file, atomic lease + slot claims, safe tasks file, worktree runs,
// merge3 marker/mode/line-ending fixes, permission modes, one-time updates, unverified checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const lock = require('../electron/scheduler-lock');
const schedMod = require('../electron/scheduler');
const merge3 = require('../electron/swarm-merge3');
const sv = require('../electron/swarm-verify');

const G = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
function repo() {
  const d = tmp('rh13-repo-');
  G(d, 'init', '-q', '-b', 'main');
  G(d, 'config', 'user.email', 't@example.invalid'); G(d, 'config', 'user.name', 't');
  G(d, 'config', 'core.autocrlf', 'false'); G(d, 'config', 'commit.gpgsign', 'false');
  return d;
}
const commitAll = (d, msg) => { G(d, 'add', '-A'); G(d, 'commit', '-q', '-m', msg); };

// ---- 1. the lease sits beside the tasks file ----
test('main.js puts the scheduler lease in the scheduler data dir, not userData', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(src, /const userDataDir = scheduler\.DATA_DIR;/);
  assert.match(src, /releaseSchedulerLease\(\{ dataDir: scheduler\.DATA_DIR/);
  assert.ok(schedMod.DATA_DIR && path.dirname(schedMod.TASKS_FILE) === schedMod.DATA_DIR);
});

// ---- 2. atomic lease, takeover, ownership re-check ----
test('only one of two acquires wins; a stale lease is taken over; the old holder then stands down', () => {
  const dir = tmp('rh13-lock-');
  const a = lock.acquireSchedulerLease({ dataDir: dir, owner: 'desktop', pid: process.pid });
  assert.equal(a.acquired, true);
  const b = lock.acquireSchedulerLease({ dataDir: dir, owner: 'other', pid: process.pid });
  assert.equal(b.acquired, false);
  // sleep/wake: the heartbeat is old
  const lp = lock.leasePathFor(dir);
  const l = JSON.parse(fs.readFileSync(lp, 'utf8')); l.heartbeatAt = Date.now() - 120000;
  fs.writeFileSync(lp, JSON.stringify(l));
  const c = lock.acquireSchedulerLease({ dataDir: dir, owner: 'other', pid: process.pid });
  assert.equal(c.acquired, true);
  assert.equal(lock.ownsSchedulerLease({ dataDir: dir, owner: 'other', pid: process.pid }), true);
  assert.equal(lock.ownsSchedulerLease({ dataDir: dir, owner: 'desktop', pid: process.pid }), false);
  assert.equal(lock.canOwnerRunScheduler({ dataDir: dir, owner: 'desktop', pid: process.pid }), false);
  assert.equal(lock.refreshSchedulerLease({ dataDir: dir, owner: 'desktop', pid: process.pid }).ok, false);
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes('.stale.')).length, 0);
});

test('six processes starting at once on a stale lease: exactly one acquires', async () => {
  const dir = tmp('rh13-race-');
  const lp = lock.leasePathFor(dir);
  fs.writeFileSync(lp, JSON.stringify({ owner: 'old', pid: process.pid, acquiredAt: 1, heartbeatAt: Date.now() - 600000 }));
  const go = path.join(dir, 'go'); const done = path.join(dir, 'done');
  const code = `
    const fs=require('fs');const lock=require(${JSON.stringify(require.resolve('../electron/scheduler-lock'))});
    const dir=${JSON.stringify(dir)};
    while(!fs.existsSync(${JSON.stringify(go)})){}
    const r=lock.acquireSchedulerLease({dataDir:dir,owner:'p'+process.pid,pid:process.pid});
    console.log(JSON.stringify({acquired:r.acquired}));
    const t=Date.now();while(!fs.existsSync(${JSON.stringify(done)})&&Date.now()-t<20000){}
  `;
  const kids = []; const results = [];
  for (let i = 0; i < 6; i++) {
    const k = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'ignore'] });
    results.push(new Promise((res) => { let buf = ''; k.stdout.on('data', (d) => { buf += d; if (buf.includes('\n')) res(JSON.parse(buf.trim())); }); k.on('exit', () => res({ acquired: false })); }));
    kids.push(k);
  }
  await new Promise((r) => setTimeout(r, 700));
  fs.writeFileSync(go, '1');
  const out = await Promise.all(results);
  fs.writeFileSync(done, '1');
  assert.equal(out.filter((o) => o.acquired).length, 1);
});

// ---- 2b. slot claim: two schedulers on one tasks file run a slot once ----
test('two scheduler instances sharing a tasks file run a due slot only once', async () => {
  const dir = tmp('rh13-claim-');
  const a = schedMod.createScheduler({ dataDir: dir });
  const b = schedMod.createScheduler({ dataDir: dir });
  const r = a.create({ prompt: 'p', name: 'once', cadence: 'once', at: Date.now() - 5000 });
  assert.ok(r.ok);
  let runs = 0;
  const runner = async () => { runs++; await new Promise((x) => setTimeout(x, 150)); return { output: 'ok' }; };
  a.start(runner); b.start(runner);
  await Promise.all([a.tick(), b.tick()]);
  a.stop(); b.stop();
  assert.equal(runs, 1);
  // the claim is removed once the result is recorded (a crash would leave it for the next run to take over)
  assert.equal(fs.readdirSync(path.join(dir, 'scheduler-claims')).length, 0);
});

test('a tick stops running tasks once the lease check says it no longer owns the scheduler', async () => {
  const dir = tmp('rh13-skip-');
  const a = schedMod.createScheduler({ dataDir: dir });
  a.create({ prompt: 'p', name: 'x', cadence: 'once', at: Date.now() - 5000 });
  let runs = 0; let calls = 0;
  a.start(async () => { runs++; return { output: '' }; }, null, { shouldSkipTick: () => ++calls > 1 });
  await a.tick(); a.stop();
  assert.equal(runs, 0);
});

// ---- 3. tasks file ----
test('a corrupt tasks file is never read as empty: the .bak is loaded and the damaged file kept aside', () => {
  const dir = tmp('rh13-file-');
  const s = schedMod.createScheduler({ dataDir: dir });
  s.create({ prompt: 'one', name: 'one', cadence: 'once', at: Date.now() + 3600000 });
  s.create({ prompt: 'two', name: 'two', cadence: 'once', at: Date.now() + 7200000 });
  assert.equal(s.list().length, 2);
  fs.writeFileSync(path.join(dir, 'scheduled-tasks.json'), '{"tasks": [ {"id": "x", ');
  assert.equal(s.list().length, 2, 'loaded from the .bak');
  s.create({ prompt: 'three', name: 'three', cadence: 'once', at: Date.now() + 9000000 });
  assert.equal(s.list().length, 3);
  const names = fs.readdirSync(dir);
  assert.ok(names.some((n) => n.startsWith('scheduled-tasks.json.damaged-')));
  assert.equal(names.filter((n) => n.endsWith('.tmp')).length, 0);
});

test('when the .bak is also bad the damaged file is set aside, not overwritten', () => {
  const dir = tmp('rh13-file2-');
  fs.writeFileSync(path.join(dir, 'scheduled-tasks.json'), 'not json {{{');
  fs.writeFileSync(path.join(dir, 'scheduled-tasks.json.bak'), 'also bad');
  const s = schedMod.createScheduler({ dataDir: dir });
  assert.equal(s.list().length, 0);
  s.create({ prompt: 'n', name: 'n', cadence: 'once', at: Date.now() + 3600000 });
  const aside = fs.readdirSync(dir).filter((n) => n.startsWith('scheduled-tasks.json.damaged-'));
  assert.equal(aside.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, aside[0]), 'utf8'), 'not json {{{');
});

// ---- 4. worktree ----
test('a task that needs a worktree fails (never runs in the real checkout) when none can be made', async () => {
  const home = tmp('rh13-home-');
  const notRepo = tmp('rh13-plain-');
  await assert.rejects(() => schedMod.prepareTaskWorktree({ id: 't1', cwd: notRepo }, { homeDir: home }), /not a git repository/);
  const d = repo();
  fs.writeFileSync(path.join(d, 'a.txt'), '1\n'); commitAll(d, 'init');
  // a folder that exists but is not a worktree of this repo is not reused (and left alone): a new worktree is made
  const stray = path.join(home, 'worktrees', 't2');
  fs.mkdirSync(stray, { recursive: true });
  const made = await schedMod.prepareTaskWorktree({ id: 't2', cwd: d }, { homeDir: home });
  assert.notEqual(made, stray);
  assert.ok(fs.existsSync(stray) && fs.existsSync(made));
});

test('worktree: made, reused only when git lists it, and a taken branch gets a fresh worktree', async () => {
  const home = tmp('rh13-home2-');
  const d = repo();
  fs.writeFileSync(path.join(d, 'a.txt'), '1\n'); commitAll(d, 'init');
  const p1 = await schedMod.prepareTaskWorktree({ id: 't3', cwd: d }, { homeDir: home });
  assert.ok(fs.existsSync(path.join(p1, 'a.txt')));
  assert.notEqual(fs.realpathSync(p1), fs.realpathSync(d));
  assert.equal(await schedMod.prepareTaskWorktree({ id: 't3', cwd: d }, { homeDir: home }), p1);
  // branch sched/t4 already exists and is checked out elsewhere
  G(d, 'branch', 'sched/t4');
  const other = path.join(tmp('rh13-other-'), 'wt'); G(d, 'worktree', 'add', other, 'sched/t4');
  const p4 = await schedMod.prepareTaskWorktree({ id: 't4', cwd: d }, { homeDir: home });
  assert.ok(fs.existsSync(p4));
  assert.notEqual(fs.realpathSync(p4), fs.realpathSync(d));
});

test('ipc-runtimes no longer swallows a failed worktree', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8');
  assert.match(src, /taskCwd = await require\('\.\.\/scheduler'\)\.prepareTaskWorktree\(task\)/);
  assert.doesNotMatch(src, /if \(wtRes && wtRes\.ok && wtRes\.path && fs\.existsSync\(wtRes\.path\)\)/);
});

// ---- 5. markers ----
test('a Markdown heading underline is not a conflict marker; a real conflict is', () => {
  assert.equal(merge3.hasMarkers('Title\n=======\ntext\n'), false);
  assert.equal(merge3.hasMarkers('a\n<<<<<<< ours\nx\n=======\ny\n>>>>>>> theirs\nb\n'), true);
  assert.equal(merge3.hasMarkers('<<<<<<<\n'), false); // a lone marker line is not a conflict block
});

async function twoBranch(files) {
  const d = repo();
  for (const [f, c, mode] of files.base) { fs.writeFileSync(path.join(d, f), c); if (mode) fs.chmodSync(path.join(d, f), mode); }
  commitAll(d, 'base');
  G(d, 'checkout', '-q', '-b', 'worker');
  files.worker(d); commitAll(d, 'worker');
  G(d, 'checkout', '-q', 'main');
  files.main && files.main(d); if (files.main) commitAll(d, 'main');
  return d;
}

test('clean merge of a Markdown file with a heading underline is kept', async () => {
  const d = await twoBranch({
    base: [['doc.md', 'Title\n=======\n\nline1\n\nline2\n\nline3\n\nline4\n\nline5\n']],
    worker: (r) => fs.writeFileSync(path.join(r, 'doc.md'), 'Title\n=======\n\nline1 changed\n\nline2\n\nline3\n\nline4\n\nline5\n'),
    main: (r) => fs.writeFileSync(path.join(r, 'doc.md'), 'Title\n=======\n\nline1\n\nline2\n\nline3\n\nline4\n\nline5 changed\n'),
  });
  const r = await merge3.mergeBranchFiles(d, { branch: 'worker', files: ['doc.md'] });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.clean, ['doc.md']);
  assert.match(fs.readFileSync(path.join(d, 'doc.md'), 'utf8'), /line1 changed[\s\S]*line5 changed/);
});

// ---- 6a. symlinks and exec bit ----
test('a symlink and an executable file from the worker branch keep their kind', { skip: process.platform === 'win32' }, async () => {
  const d = await twoBranch({
    base: [['a.txt', 'x\n']],
    worker: (r) => {
      fs.symlinkSync('a.txt', path.join(r, 'link'));
      fs.writeFileSync(path.join(r, 'run.sh'), '#!/bin/sh\necho hi\n'); fs.chmodSync(path.join(r, 'run.sh'), 0o755);
    },
  });
  const r = await merge3.mergeBranchFiles(d, { branch: 'worker', files: ['link', 'run.sh'] });
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.lstatSync(path.join(d, 'link')).isSymbolicLink(), true);
  assert.equal(fs.readlinkSync(path.join(d, 'link')), 'a.txt');
  assert.ok(fs.statSync(path.join(d, 'run.sh')).mode & 0o111);
  assert.equal(fs.readdirSync(d).filter((n) => n.endsWith('.tmp')).length, 0);
});

// ---- 6b. resolver reply keeps the file's line endings and final newline ----
test('the resolver reply keeps CRLF and a missing final newline', async () => {
  const d = await twoBranch({
    base: [['n.txt', 'a\r\nb\r\nc']],
    worker: (r) => fs.writeFileSync(path.join(r, 'n.txt'), 'a\r\nB-worker\r\nc'),
    main: (r) => fs.writeFileSync(path.join(r, 'n.txt'), 'a\r\nB-main\r\nc'),
  });
  const r = await merge3.mergeBranchFiles(d, { branch: 'worker', files: ['n.txt'], resolver: async () => '=== FILE: n.txt ===\na\nB-both\nc\n=== END FILE ===' });
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(path.join(d, 'n.txt'), 'utf8'), 'a\r\nB-both\r\nc');
  assert.equal(merge3.matchOriginalShape('x\ny\n', Buffer.from('p\nq')), 'x\ny');
  assert.equal(merge3.matchOriginalShape('x\ny', Buffer.from('p\nq\n')), 'x\ny\n');
});

// ---- 6c. permission modes ----
test('unknown permission modes are rejected on create/update and run as the strictest mode', () => {
  const s = schedMod.createScheduler({ dataDir: tmp('rh13-perm-') });
  assert.equal(s.create({ prompt: 'p', permissionMode: 'bypass' }).ok, false);
  const ok = s.create({ prompt: 'p', name: 'ok', cadence: 'once', at: Date.now() + 3600000, permissionMode: 'ask' });
  assert.equal(ok.ok, true);
  assert.equal(s.update(ok.task.id, { permissionMode: 'yolo' }).ok, false);
  assert.equal(s.list().find((t) => t.id === ok.task.id).permissionMode, 'ask');
  assert.equal(s.update(ok.task.id, { permissionMode: 'plan' }).ok, true);
  assert.equal(schedMod.effectivePermissionMode('whatever'), 'plan');
  assert.equal(schedMod.effectivePermissionMode('ask'), 'ask');
  assert.equal(schedMod.effectivePermissionMode('auto'), 'auto');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8');
  assert.match(src, /effectivePermissionMode\(task && task\.permissionMode\)/);
});

test('server tasks without serverPermissions get the strictest profile unless they run in auto', () => {
  const { createServerSchedules } = require('../electron/server-schedules');
  const seen = [];
  const stub = () => ({ list: () => [], create: (c) => { seen.push(c); return { ok: true, task: { id: c.taskId } }; }, update: () => ({ ok: true }), start() {}, stop() {}, tick: async () => {} });
  const ss = createServerSchedules({ dataDir: tmp('rh13-srv-'), runner: async () => ({}), schedulerFactory: stub });
  ss.upsert([{ id: 'a1', prompt: 'p', permissionMode: 'ask' }, { id: 'a2', prompt: 'p', permissionMode: 'default' }, { id: 'a3', prompt: 'p', permissionMode: 'plan' }, { id: 'a4', prompt: 'p', permissionMode: 'auto' }]);
  const prof = Object.fromEntries(seen.map((c) => [c.taskId, c.serverPermissions.profile]));
  assert.deepEqual(prof, { a1: 'read', a2: 'read', a3: 'read', a4: 'edit' });
});

// ---- 6d. one-time task updates ----
test('renaming or toggling notifications on a one-time task does not re-arm it or move a waiting retry', () => {
  const dir = tmp('rh13-once-');
  const s = schedMod.createScheduler({ dataDir: dir });
  const at = Date.now() + 3600000;
  const id = s.create({ prompt: 'p', name: 'once', cadence: 'once', at }).task.id;
  const file = path.join(dir, 'scheduled-tasks.json');
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const retryAt = Date.now() + 5 * 60000;
  Object.assign(j.tasks[0], { firedAt: Date.now() - 1000, retryAt, nextRunAt: retryAt, retryCount: 1 });
  fs.writeFileSync(file, JSON.stringify(j));
  assert.equal(s.update(id, { name: 'renamed', notifyMode: 'never' }).ok, true);
  const t = s.list().find((x) => x.id === id);
  assert.ok(t.firedAt, 'firedAt kept');
  assert.equal(t.nextRunAt, retryAt, 'waiting retry not moved');
  assert.equal(s.update(id, { at: at + 86400000 }).ok, true);
  const t2 = s.list().find((x) => x.id === id);
  assert.equal(t2.firedAt, null);
  assert.equal(t2.nextRunAt, at + 86400000);
});

// ---- 6e. unverified syntax checks ----
test('a syntax checker that throws or a missing Python is "unverified", and the overall result says so', async () => {
  const d = tmp('rh13-ver-');
  fs.writeFileSync(path.join(d, 'a.js'), 'const a = 1;\n');
  const r = await merge3.syntaxCheckFile(path.join(d, 'a.js'), { shadowCheck: async () => { throw new Error('no tsc'); } });
  assert.equal(r.ok, true); assert.equal(r.unverified, true);
  const v = await sv.verifyWorker({ cwd: d, files: ['a.js'], tests: false, shadowCheck: async () => { throw new Error('boom'); } });
  assert.equal(v.ok, true);
  assert.equal(v.unverified, true);
  assert.match(v.summary, /NOT FULLY VERIFIED/);
  assert.match(sv.fixRoundPrompt(v), /Fix these failures/);
  // merge result
  const repoDir = await twoBranch({
    base: [['m.js', 'let a = 1;\n\n\n\n\nlet z = 1;\n']],
    worker: (x) => fs.writeFileSync(path.join(x, 'm.js'), 'let a = 2;\n\n\n\n\nlet z = 1;\n'),
    main: (x) => fs.writeFileSync(path.join(x, 'm.js'), 'let a = 1;\n\n\n\n\nlet z = 3;\n'),
  });
  const mr = await merge3.mergeBranchFiles(repoDir, { branch: 'worker', files: ['m.js'], shadowCheck: async () => { throw new Error('x'); } });
  assert.equal(mr.ok, true, mr.error);
  assert.deepEqual(mr.unverified, ['m.js']);
  assert.match(mr.note, /not fully verified/);
});

// 1.8.45: a taker that read the lease as missing must not delete a fresh lease created after its read.
test('clearing a stale lease never deletes a lease created after it was found missing', () => {
  const dir = tmp('rh13-gone-');
  const lp = lock.leasePathFor(dir);
  fs.mkdirSync(path.dirname(lp), { recursive: true });
  fs.writeFileSync(lp, JSON.stringify({ owner: 'old', pid: process.pid, acquiredAt: 1, heartbeatAt: Date.now() - 600000 }));
  const realRead = fs.readFileSync;
  let injected = false;
  fs.readFileSync = function (p, ...rest) {
    // Inside the takeover guard: another taker already removed the stale lease, then a third creates its fresh one
    // right after this read reports the path missing.
    if (p === lp && !injected && fs.existsSync(lp + '.takeover')) {
      injected = true;
      fs.unlinkSync(lp);
      const e = new Error('gone'); e.code = 'ENOENT';
      fs.writeFileSync(lp, JSON.stringify({ owner: 'other', pid: process.pid, acquiredAt: Date.now(), heartbeatAt: Date.now() }));
      throw e;
    }
    return realRead.call(fs, p, ...rest);
  };
  let r;
  try { r = lock.acquireSchedulerLease({ dataDir: dir, owner: 'me', pid: 999999 }); } finally { fs.readFileSync = realRead; }
  assert.ok(injected);
  assert.equal(r.acquired, false);
  assert.equal(JSON.parse(fs.readFileSync(lp, 'utf8')).owner, 'other');
});
