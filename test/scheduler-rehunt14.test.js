'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 14: slot claims that survive a crash, daemon/server permission mapping, update() re-arming, tasks-file
// I/O errors, worktree reuse, atomic lease creation and the takeover guard.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const schedMod = require('../electron/scheduler');
const lock = require('../electron/scheduler-lock');
const daemon = require('../electron/daemon');
const { createServerSchedules } = require('../electron/server-schedules');

const mk = (extra = {}) => {
  const dir = tmp('rh14-sched-');
  return { dir, s: schedMod.createScheduler({ dataDir: dir, durableFile: path.join(dir, '.d.json'), ...extra }) };
};
const deadPid = () => { const r = spawnSync(process.execPath, ['-e', '0']); return r.pid; };
const claimName = (task) => `${task.id}.slot-${task.nextRunAt}.run${task.runCount || 0}.claim`;

// ---- 1. slot claims ----
test('a claim left by a dead process is taken over; a live fresh one is not', () => {
  const { dir, s } = mk();
  const task = { id: 'a1', nextRunAt: 1000, runCount: 0 };
  const cdir = path.join(dir, 'scheduler-claims');
  fs.mkdirSync(cdir, { recursive: true });
  const file = path.join(cdir, claimName(task));
  fs.writeFileSync(file, JSON.stringify({ pid: deadPid(), startedAt: Date.now(), heartbeatAt: Date.now() }));
  const c = s.claimSlot(task, 'scheduled');
  assert.equal(c.ok, true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).pid, process.pid);
  c.release();
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(fs.readdirSync(cdir), []);
  // a live other process with a fresh heartbeat holds it
  fs.writeFileSync(file, JSON.stringify({ pid: process.ppid, startedAt: Date.now(), heartbeatAt: Date.now() }));
  assert.equal(s.claimSlot(task, 'scheduled').ok, false);
  assert.equal(fs.existsSync(file), true);
});

test('a claim with an old heartbeat (even our own pid) and an empty claim are takeable', () => {
  const { dir, s } = mk({ claimStaleMs: 5000 });
  const cdir = path.join(dir, 'scheduler-claims');
  fs.mkdirSync(cdir, { recursive: true });
  for (const [id, body] of [
    ['b1', JSON.stringify({ pid: process.ppid, startedAt: 1, heartbeatAt: Date.now() - 60000 })],
    ['b2', ''],
    ['b3', JSON.stringify({ pid: process.pid, startedAt: 1, heartbeatAt: Date.now() - 60000 })],
  ]) {
    const task = { id, nextRunAt: 5, runCount: 0 };
    fs.writeFileSync(path.join(cdir, claimName(task)), body);
    const c = s.claimSlot(task, 'scheduled');
    assert.equal(c.ok, true, id);
    c.release();
  }
});

test('the heartbeat is refreshed while a run goes on', async () => {
  const { dir, s } = mk({ claimHeartbeatMs: 20 });
  const task = { id: 'hb', nextRunAt: 7, runCount: 0 };
  const c = s.claimSlot(task, 'scheduled');
  const file = path.join(dir, 'scheduler-claims', claimName(task));
  const first = JSON.parse(fs.readFileSync(file, 'utf8')).heartbeatAt;
  await new Promise((r) => setTimeout(r, 120));
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).heartbeatAt > first);
  c.release();
  assert.equal(fs.existsSync(file), false);
});

test('tick runs a slot whose claim a crashed run left behind, then removes its claim', async () => {
  const { dir, s } = mk();
  const r = s.create({ prompt: 'p', name: 'n', cadence: 'every', everyMinutes: 1, permissionMode: 'plan' });
  assert.equal(r.ok, true);
  const raw = JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8'));
  raw.tasks[0].nextRunAt = Date.now() - 1000;
  fs.writeFileSync(s.TASKS_FILE, JSON.stringify(raw));
  const t = raw.tasks[0];
  const cdir = path.join(dir, 'scheduler-claims');
  fs.mkdirSync(cdir, { recursive: true });
  fs.writeFileSync(path.join(cdir, claimName(t)), JSON.stringify({ pid: deadPid(), startedAt: 1, heartbeatAt: 1 }));
  let ran = 0;
  s.start(async () => { ran++; return { output: 'ok' }; }, null);
  await s.tick();
  s.stop();
  assert.equal(ran, 1);
  assert.deepEqual(fs.readdirSync(cdir), []);
});

// ---- 2/3. one permission mapping ----
test('profileFor: auto/legacy -> build, plan/default/ask/unknown -> read, own serverPermissions win', () => {
  const pf = schedMod.profileFor;
  assert.equal(pf({}).profile, 'build');
  assert.equal(pf({ permissionMode: 'auto' }).profile, 'build');
  assert.equal(pf({ permissionMode: null }).profile, 'build');
  for (const m of ['plan', 'default', 'ask', 'weird']) assert.equal(pf({ permissionMode: m }).profile, 'read', m);
  assert.equal(pf({ permissionMode: 'plan', serverPermissions: { profile: 'full' } }).profile, 'full');
});

test('server schedules keep least privilege: auto -> edit (no commands), the rest read', () => {
  const dir = tmp('rh14-srv-');
  const srv = createServerSchedules({ dataDir: dir, runner: {} });
  srv.upsert([
    { id: 'm1', prompt: 'x', cadence: 'daily', time: '09:00' },
    { id: 'm2', prompt: 'x', cadence: 'daily', time: '09:00', permissionMode: 'default' },
    { id: 'm3', prompt: 'x', cadence: 'daily', time: '09:00', permissionMode: 'auto' },
    { id: 'm4', prompt: 'x', cadence: 'daily', time: '09:00', permissionMode: 'plan' },
  ]);
  const by = Object.fromEntries(srv.list().map((t) => [t.id, t.permissions.profile]));
  assert.deepEqual(by, { m1: 'edit', m2: 'read', m3: 'edit', m4: 'read' });
});

test('a daemon run that wants a worktree fails when none can be made (never the real folder)', async () => {
  const plain = tmp('rh14-plain-');
  await assert.rejects(daemon.runScheduledTaskInDaemon({ task: { id: 'w1', prompt: 'x', cwd: plain, useWorktree: true } }), /worktree/i);
  await assert.rejects(daemon.runScheduledTaskInDaemon({ task: { id: 'w2', prompt: 'x', cwd: path.join(plain, 'nope'), useWorktree: true } }), /worktree/i);
});

// ---- 4/5. update() ----
test('update with unchanged schedule values keeps the slot and the retry; a changed value re-arms and clears retryAt', () => {
  const { s } = mk();
  const { task } = s.create({ prompt: 'p', name: 'n', cadence: 'every', everyMinutes: 60 });
  const raw = JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8'));
  raw.tasks[0].nextRunAt = 12345;
  raw.tasks[0].retryAt = 99999;
  raw.tasks[0].retryCount = 1;
  fs.writeFileSync(s.TASKS_FILE, JSON.stringify(raw));
  const whole = { ...JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8')).tasks[0], enabled: true, name: 'renamed' };
  const r = s.update(task.id, whole);
  assert.equal(r.ok, true);
  assert.equal(r.task.nextRunAt, 12345);
  assert.equal(r.task.retryAt, 99999);
  assert.equal(r.task.name, 'renamed');
  const r2 = s.update(task.id, { everyMinutes: 30 });
  assert.notEqual(r2.task.nextRunAt, 12345);
  assert.equal(r2.task.retryAt, null);
  assert.equal(r2.task.retryCount, 0);
  // switching on again re-arms
  s.update(task.id, { enabled: false });
  const r3 = s.update(task.id, { enabled: true });
  assert.ok(r3.task.nextRunAt > Date.now());
});

test('update accepts permissionMode null and "" as unset, like create', () => {
  const { s } = mk();
  const { task } = s.create({ prompt: 'p', name: 'n', cadence: 'daily', time: '09:00', permissionMode: 'plan' });
  assert.equal(s.update(task.id, { permissionMode: null }).task.permissionMode, 'auto');
  s.update(task.id, { permissionMode: 'plan' });
  assert.equal(s.update(task.id, { permissionMode: '' }).task.permissionMode, 'auto');
  assert.equal(s.update(task.id, { permissionMode: 'bogus' }).ok, false);
  assert.equal(s.create({ prompt: 'p', permissionMode: '' }).ok, true);
});

// ---- 6. tasks file ----
test('a tasks file that cannot be read (I/O error) is not set aside; a damaged one is, and only 5 are kept', () => {
  const { dir, s } = mk();
  s.create({ prompt: 'p', name: 'n', cadence: 'daily', time: '09:00' });
  const names = () => fs.readdirSync(dir).filter((f) => f.includes('.damaged-'));
  // I/O error: the path is a directory (EISDIR) -> load throws or serves the .bak, nothing renamed
  const good = fs.readFileSync(s.TASKS_FILE, 'utf8');
  fs.renameSync(s.TASKS_FILE, s.TASKS_FILE + '.hold');
  fs.mkdirSync(s.TASKS_FILE);
  assert.equal(s.list().length, 1); // from .bak
  assert.throws(() => s.create({ prompt: 'q', name: 'q', cadence: 'daily', time: '10:00' }), /cannot be read/);
  assert.deepEqual(names(), []);
  assert.ok(fs.statSync(s.TASKS_FILE).isDirectory());
  fs.rmdirSync(s.TASKS_FILE);
  fs.renameSync(s.TASKS_FILE + '.hold', s.TASKS_FILE);
  assert.equal(fs.readFileSync(s.TASKS_FILE, 'utf8'), good);
  // damaged content: set aside, recovered from .bak, never more than 5 kept
  for (let i = 0; i < 8; i++) {
    fs.writeFileSync(s.TASKS_FILE, '{ not json ' + i);
    assert.equal(s.list().length, 1);
  }
  assert.ok(names().length >= 1 && names().length <= 5, String(names().length));
});

// ---- 7. worktrees ----
test('samePath ignores case on darwin/win32 and separator style', () => {
  assert.equal(schedMod.samePath('C:\\Work\\Repo\\', 'c:/work/repo', 'win32'), true);
  assert.equal(schedMod.samePath('/Users/X/r', '/users/x/R', 'darwin'), true);
  assert.equal(schedMod.samePath('/Users/X/r', '/users/x/R', 'linux'), false);
});

test('a worktree folder that belongs to another repo is not reused: a new one is made', async () => {
  const home = tmp('rh14-home-');
  const repoCwd = tmp('rh14-repo-');
  const old = path.join(home, 'worktrees', 'tk');
  fs.mkdirSync(old, { recursive: true });
  const added = [];
  const git = {
    listWorktrees: async () => ({ isRepo: true, worktrees: [{ main: true, path: repoCwd }, ...added.map((p) => ({ main: false, path: p }))] }),
    addWorktree: async (cwd, branch, dir) => { fs.mkdirSync(dir, { recursive: true }); added.push(dir); return { ok: true, path: dir }; },
  };
  const got = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repoCwd }, { git, homeDir: home });
  assert.notEqual(got, old);
  assert.equal(path.dirname(got), path.join(home, 'worktrees'));
  assert.ok(fs.existsSync(old)); // the other repo's folder is untouched
  // asked again: the new one belongs to this repo and is reused
  assert.equal(await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repoCwd }, { git, homeDir: home }), got);
});

test('the scheduled run keeps its conversation folder in the worktree', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8');
  assert.match(src, /workspace\.setDir\(convId, taskCwd\)/);
  assert.doesNotMatch(src, /workspace\.setDir\(convId, baseCwd\)/);
});

// ---- lease ----
test('the lease is created whole (no empty file seen), with no temp file left', () => {
  const dir = tmp('rh14-lease-');
  const lp = lock.leasePathFor(dir);
  const r = lock.acquireSchedulerLease({ dataDir: dir, owner: 'desktop', pid: process.pid });
  assert.equal(r.acquired, true);
  assert.equal(JSON.parse(fs.readFileSync(lp, 'utf8')).pid, process.pid);
  assert.deepEqual(fs.readdirSync(dir), [lock.LEASE_FILENAME]);
  assert.equal(lock.acquireSchedulerLease({ dataDir: dir, owner: 'x', pid: process.ppid }).acquired, false);
});

test('the takeover guard: a live taker keeps its guard; a crashed taker\'s guard is cleared and the lease is taken', () => {
  const dir = tmp('rh14-guard-');
  const lp = lock.leasePathFor(dir);
  fs.writeFileSync(lp, JSON.stringify({ owner: 'old', pid: deadPid(), acquiredAt: 1, heartbeatAt: 1 }));
  const live = JSON.stringify({ pid: process.pid, ts: Date.now(), n: 'x' });
  fs.writeFileSync(lp + '.takeover', live);
  const a = lock.acquireSchedulerLease({ dataDir: dir, owner: 'desktop', pid: process.pid });
  assert.equal(a.acquired, false);
  assert.equal(fs.readFileSync(lp + '.takeover', 'utf8'), live); // not removed
  fs.writeFileSync(lp + '.takeover', JSON.stringify({ pid: deadPid(), ts: Date.now(), n: 'y' }));
  const b = lock.acquireSchedulerLease({ dataDir: dir, owner: 'desktop', pid: process.pid });
  assert.equal(b.acquired, true);
  assert.equal(fs.existsSync(lp + '.takeover'), false);
});
