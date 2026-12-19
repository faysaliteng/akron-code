'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const schedMod = require('../electron/scheduler');
const git = require('../electron/git');
const mk = (extra = {}) => {
  const dir = tmp('rh16-sched-');
  return { dir, s: schedMod.createScheduler({ dataDir: dir, durableFile: path.join(dir, '.d.json'), ...extra }) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function dueTask(s) {
  assert.equal(s.create({ prompt: 'p', name: 'n', cadence: 'every', everyMinutes: 1, permissionMode: 'plan' }).ok, true);
  const raw = JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8'));
  raw.tasks[0].nextRunAt = Date.now() - 1000;
  fs.writeFileSync(s.TASKS_FILE, JSON.stringify(raw));
  fs.writeFileSync(s.TASKS_FILE + '.bak', JSON.stringify(raw));
  return raw.tasks[0];
}
// Make the tasks file unreadable for a while (directory in its place), like the rehunt15 tests.
function breakTasks(s) { const aside = s.TASKS_FILE + '.hold'; fs.renameSync(s.TASKS_FILE, aside); fs.mkdirSync(s.TASKS_FILE); return aside; }
function fixTasks(s, aside) { fs.rmSync(s.TASKS_FILE, { recursive: true }); fs.renameSync(aside, s.TASKS_FILE); }
const G = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function mkRepo() {
  const r = tmp('rh16-repo-');
  G(r, 'init', '-q', '-b', 'main');
  G(r, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'one');
  return r;
}
const commit = (r, msg) => G(r, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', msg);

// ---- 1. stop() settles pending saves and heartbeats ----
test('stop(): a pending save lands, the claim is released and no heartbeat keeps it alive', async () => {
  const { dir, s } = mk({ claimHeartbeatMs: 20, claimStaleMs: 200 });
  dueTask(s);
  let aside;
  const events = [];
  s.start(async () => { aside = breakTasks(s); return { ok: true, output: 'ok', at: Date.now() }; }, (e) => events.push(e));
  await s.tick();
  const cdir = path.join(dir, 'scheduler-claims');
  assert.equal(JSON.parse(fs.readFileSync(path.join(cdir, fs.readdirSync(cdir)[0]), 'utf8')).done, true);
  fixTasks(s, aside);
  s.stop(); // one last save attempt
  assert.deepEqual(fs.readdirSync(cdir), []);
  assert.ok(events.some((e) => e.type === 'ran-saved'));
  assert.ok(JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8')).tasks[0].runCount >= 1);
});

test('stop() with the save still failing: done-claim stays but its heartbeat stops and it goes stale', async () => {
  const { dir, s } = mk({ claimHeartbeatMs: 20, claimStaleMs: 150 });
  dueTask(s);
  s.start(async () => { breakTasks(s); return { ok: true, output: 'ok', at: Date.now() }; }, () => {});
  await s.tick();
  s.stop();
  const cdir = path.join(dir, 'scheduler-claims');
  const f = path.join(cdir, fs.readdirSync(cdir)[0]);
  const hb = JSON.parse(fs.readFileSync(f, 'utf8')).heartbeatAt;
  await sleep(120);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).heartbeatAt, hb, 'no heartbeat after stop');
  await sleep(120);
  // another process may now take the slot over
  const other = schedMod.createScheduler({ dataDir: dir, durableFile: path.join(dir, '.d2.json'), claimStaleMs: 150 });
  const task = { id: path.basename(f).split('.')[0], nextRunAt: Number(path.basename(f).match(/slot-(\d+)/)[1]), runCount: 0 };
  const c = other.claimSlot(task, 'scheduled');
  assert.equal(c.ok, true);
  c.release();
});

test('the pending save is retried even while the lease is lost (tick skipped)', async () => {
  const { dir, s } = mk();
  dueTask(s);
  let skip = false, aside;
  const events = [];
  s.start(async () => { aside = breakTasks(s); return { ok: true, output: 'ok', at: Date.now() }; }, (e) => events.push(e), { shouldSkipTick: () => skip });
  await s.tick();
  skip = true;
  fixTasks(s, aside);
  await s.tick();
  s.stop();
  assert.deepEqual(fs.readdirSync(path.join(dir, 'scheduler-claims')), []);
  assert.ok(JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8')).tasks[0].runCount >= 1);
});

// ---- 2. claim staleness ----
test('a done claim with an old heartbeat is stale even though its pid is alive; pruneClaims removes it', async () => {
  const { dir, s } = mk({ claimStaleMs: 100 });
  dueTask(s);
  const cdir = path.join(dir, 'scheduler-claims');
  fs.mkdirSync(cdir, { recursive: true });
  const old = path.join(cdir, 'zz.slot-1.run0.claim');
  fs.writeFileSync(old, JSON.stringify({ pid: process.pid, startedAt: Date.now() - 5000, heartbeatAt: Date.now() - 5000, token: 'x', done: true }));
  const fresh = path.join(cdir, 'yy.slot-1.run0.claim');
  fs.writeFileSync(fresh, JSON.stringify({ pid: process.pid, startedAt: Date.now(), heartbeatAt: Date.now() + 60000, token: 'y', done: true }));
  s.start(async () => ({ ok: true, output: '', at: Date.now() }), () => {});
  await s.tick();
  s.stop();
  assert.equal(fs.existsSync(old), false);
  assert.equal(fs.existsSync(fresh), true);
  // and a takeover is allowed
  fs.writeFileSync(old, JSON.stringify({ pid: process.pid, startedAt: 1, heartbeatAt: 1, token: 'x', done: true }));
  const c = s.claimSlot({ id: 'zz', nextRunAt: 1, runCount: 0 }, 'scheduled');
  assert.equal(c.ok, true);
  c.release();
});

// ---- 3. ran-saved ----
test("'ran-saved' follows 'ran' when the save lands later; not emitted when saved at once", async () => {
  const { s } = mk();
  dueTask(s);
  let aside;
  const events = [];
  s.start(async () => { aside = breakTasks(s); return { ok: true, output: 'ok', at: Date.now() }; }, (e) => events.push(e));
  await s.tick();
  assert.equal(events.filter((e) => e.type === 'ran').length, 1);
  assert.equal(events.filter((e) => e.type === 'ran-saved').length, 0);
  fixTasks(s, aside);
  await s.tick();
  await s.tick();
  s.stop();
  const saved = events.filter((e) => e.type === 'ran-saved');
  assert.equal(saved.length, 1);
  assert.equal(saved[0].taskId, events[0].taskId);
  // teammate check-ins count only 'ran'
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'teammate-checkins.js'), 'utf8');
  assert.match(src, /evt\.type !== 'ran'/);
  // the Automations page reloads on both
  const ui = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'AutomationsView.jsx'), 'utf8');
  assert.match(ui, /evt\.event === 'ran-saved'/);
});

test('a lost claim is noted on the saved run', async () => {
  const { dir, s } = mk({ claimHeartbeatMs: 10 });
  dueTask(s);
  s.start(async () => {
    const cdir = path.join(dir, 'scheduler-claims');
    const f = path.join(cdir, fs.readdirSync(cdir)[0]);
    fs.writeFileSync(f, JSON.stringify({ pid: process.pid, startedAt: Date.now(), heartbeatAt: Date.now(), token: 'someone-else' }));
    await sleep(150);
    return { ok: true, output: 'ok', at: Date.now() };
  }, () => {});
  await s.tick();
  s.stop();
  const t = JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8')).tasks[0];
  assert.equal(t.runs[0].claimLost, true);
  assert.equal(t.runs[0].status, 'succeeded');
});

// ---- 4. worktree branches ----
test('addWorktree: a leftover sched branch far behind is moved to the source before attaching', async () => {
  const repo = mkRepo();
  const home = tmp('rh16-home-');
  G(repo, 'branch', 'sched/tk');
  commit(repo, 'two'); commit(repo, 'three');
  const head = G(repo, 'rev-parse', 'HEAD');
  const r = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  assert.equal(G(r, 'rev-parse', 'HEAD'), head);
  assert.equal(G(repo, 'rev-parse', 'sched/tk'), head);
});

test('addWorktree: sourceBranch is honoured', async () => {
  const repo = mkRepo();
  const home = tmp('rh16-home-');
  G(repo, 'branch', 'release');
  const rel = G(repo, 'rev-parse', 'release');
  commit(repo, 'two');
  const r = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo, sourceBranch: 'release' }, { homeDir: home });
  assert.equal(G(r, 'rev-parse', 'HEAD'), rel);
});

test('addWorktree: a leftover branch with its own commits is kept; the next .wtN is used', async () => {
  const repo = mkRepo();
  const home = tmp('rh16-home-');
  G(repo, 'checkout', '-q', '-b', 'sched/tk');
  commit(repo, 'mine');
  const mine = G(repo, 'rev-parse', 'HEAD');
  G(repo, 'checkout', '-q', 'main');
  commit(repo, 'two');
  const head = G(repo, 'rev-parse', 'HEAD');
  const r = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  assert.equal(path.basename(r), 'tk.wt2');
  assert.equal(G(repo, 'rev-parse', 'sched/tk'), mine, 'old branch untouched');
  assert.equal(G(r, 'rev-parse', 'HEAD'), head);
  assert.equal(G(r, 'rev-parse', '--abbrev-ref', 'HEAD'), 'sched/tk.wt2');
});

test('a listed worktree that is dirty or on another branch is not reused', async () => {
  const repo = mkRepo();
  const home = tmp('rh16-home-');
  const a = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  assert.equal(await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home }), a); // clean: reused
  fs.writeFileSync(path.join(a, 'x.txt'), 'dirty');
  const b = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  assert.notEqual(b, a);
  assert.equal(path.basename(b), 'tk.wt2');
  fs.rmSync(path.join(a, 'x.txt'));
  G(a, 'checkout', '-q', '-b', 'other');
  const c = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  assert.equal(c, b); // a is on the wrong branch; b (clean, own branch) is reused
});

// ---- 5. no blanket prune ----
test('a missing worktree of ANOTHER path keeps its admin data; this task\'s own missing one is removed', async () => {
  const repo = mkRepo();
  const home = tmp('rh16-home-');
  const foreign = path.join(tmp('rh16-ext-'), 'wt');
  G(repo, 'worktree', 'add', '-q', '-b', 'ext', foreign);
  const mineDir = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  fs.rmSync(foreign, { recursive: true }); // e.g. an unmounted drive
  fs.rmSync(mineDir, { recursive: true });
  const again = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { homeDir: home });
  assert.equal(again, mineDir);
  const list = G(repo, 'worktree', 'list', '--porcelain');
  assert.ok(list.includes(foreign), 'foreign missing worktree still registered');
  assert.equal(git.addWorktree.length >= 3, true);
});

test('round 16: a task that keeps leaving dirty worktrees stops at a small number instead of filling the disk', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../electron/scheduler.js'), 'utf8');
  assert.match(src, /const KEPT_MAX = 8;/);
  assert.match(src, /if \(kept >= KEPT_MAX\) throw new Error/);
});
