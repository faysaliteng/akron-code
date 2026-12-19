'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
const schedMod = require('../electron/scheduler');
const mk = (extra = {}) => {
  const dir = tmp('rh15-sched-');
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

// ---- 1. a run is never repeated while its result cannot be saved ----
test('unreadable tasks file after a run: the slot is not run again; the save lands later', async () => {
  const { dir, s } = mk();
  const t = dueTask(s);
  const aside = s.TASKS_FILE + '.hold';
  let ran = 0;
  const events = [];
  s.start(async () => {
    ran++;
    fs.renameSync(s.TASKS_FILE, aside);
    fs.mkdirSync(s.TASKS_FILE); // reading it now fails with EISDIR (an I/O error), .bak stays readable
    return { ok: true, output: 'ok', at: Date.now() };
  }, (e) => events.push(e));
  await s.tick();
  await s.tick();
  await s.tick();
  assert.equal(ran, 1);
  assert.equal(events.filter((e) => e.type === 'ran').length, 1);
  const cdir = path.join(dir, 'scheduler-claims');
  const claims = fs.readdirSync(cdir);
  assert.equal(claims.length, 1); // left behind as "done"
  assert.equal(JSON.parse(fs.readFileSync(path.join(cdir, claims[0]), 'utf8')).done, true);
  // the file comes back: the result is saved, the claim goes, and the task moved on
  fs.rmSync(s.TASKS_FILE, { recursive: true });
  fs.renameSync(aside, s.TASKS_FILE);
  await s.tick();
  s.stop();
  assert.equal(ran, 1);
  assert.deepEqual(fs.readdirSync(cdir), []);
  const after = JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8')).tasks[0];
  assert.ok(after.nextRunAt > Date.now());
  assert.ok((after.runCount || 0) >= 1, 'run recorded');
  assert.equal(after.id, t.id);
});

// ---- 2. heartbeat keeps going through a takeover race ----
test('heartbeat survives a missing claim file and a briefly foreign token, stops only after repeated foreign reads', async () => {
  const { dir, s } = mk({ claimHeartbeatMs: 15 });
  const task = { id: 'hb2', nextRunAt: 9, runCount: 0 };
  const c = s.claimSlot(task, 'scheduled');
  const file = c.file;
  const mine = fs.readFileSync(file, 'utf8');
  fs.renameSync(file, file + '.aside'); // the race window: the file is missing
  await sleep(80);
  fs.renameSync(file + '.aside', file); // linked back
  const first = JSON.parse(mine).heartbeatAt;
  await sleep(80);
  assert.ok(JSON.parse(fs.readFileSync(file, 'utf8')).heartbeatAt > first, 'still beating');
  assert.equal(c.lost, false);
  // really taken over: another token stays in place
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: 1, heartbeatAt: 1, token: 'other' }));
  await sleep(150);
  assert.equal(c.lost, true);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).heartbeatAt, 1, 'not overwritten once lost');
  c.release();
  assert.equal(fs.existsSync(file), true); // not ours: left alone
});

// ---- 3. damaged main + unreadable .bak never wipes anything ----
test('damaged tasks file with an unreadable .bak: load throws, save refuses, .bak is not overwritten', () => {
  const { dir, s } = mk();
  dueTask(s);
  fs.writeFileSync(s.TASKS_FILE, '{ not json');
  fs.rmSync(s.TASKS_FILE + '.bak');
  fs.mkdirSync(s.TASKS_FILE + '.bak'); // I/O error on read
  assert.throws(() => s.list(), /cannot be read|ETASKSIO/);
  assert.equal(fs.readFileSync(s.TASKS_FILE, 'utf8'), '{ not json'); // not set aside
  assert.equal(fs.readdirSync(dir).filter((f) => f.includes('.damaged-')).length, 0);
  const r = (() => { try { return s.create({ prompt: 'x', name: 'y', cadence: 'every', everyMinutes: 1 }); } catch (e) { return { err: e }; } })();
  assert.ok(r.err || r.ok === false);
  assert.ok(fs.statSync(s.TASKS_FILE + '.bak').isDirectory());
});

// ---- 4. worktrees ----
function fakeGit(repoCwd, wtRoot) {
  const added = [];
  return {
    added,
    listWorktrees: async () => ({ isRepo: true, worktrees: [{ main: true, path: repoCwd }, ...added.map((p) => ({ main: false, path: p }))] }),
    addWorktree: async (cwd, branch, dir) => { fs.mkdirSync(dir, { recursive: true }); added.push(dir); return { ok: true, path: dir, branch }; },
    pruneWorktrees: async () => {},
  };
}

test('leftover unlisted folders: a .wtN worktree is made once and reused, never piling up or failing', async () => {
  const home = tmp('rh15-home-');
  const repo = tmp('rh15-repo-');
  const root = path.join(home, 'worktrees');
  fs.mkdirSync(path.join(root, 'tk'), { recursive: true });
  for (const n of [2, 3]) fs.mkdirSync(path.join(root, `tk-${n}`), { recursive: true }); // old-style leftovers
  const git = fakeGit(repo, root);
  const first = await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { git, homeDir: home });
  assert.equal(path.basename(first), 'tk.wt2');
  for (let i = 0; i < 8; i++) assert.equal(await schedMod.prepareTaskWorktree({ id: 'tk', cwd: repo }, { git, homeDir: home }), first);
  assert.equal(git.added.length, 1);
});

test('a task literally named x-2 does not collide with the worktree of task x', async () => {
  const home = tmp('rh15-home-');
  const repo = tmp('rh15-repo-');
  const root = path.join(home, 'worktrees');
  fs.mkdirSync(path.join(root, 'x'), { recursive: true });
  const git = fakeGit(repo, root);
  const a = await schedMod.prepareTaskWorktree({ id: 'x', cwd: repo }, { git, homeDir: home });
  const b = await schedMod.prepareTaskWorktree({ id: 'x-2', cwd: repo }, { git, homeDir: home });
  assert.notEqual(a, b);
  assert.equal(path.basename(b), 'x-2');
  assert.equal(path.basename(a), 'x.wt2');
});

test('a missing worktree folder of THIS task is forgotten (targeted removal, never a blanket prune)', async () => {
  const home = tmp('rh15-home-');
  const repo = tmp('rh15-repo-');
  const gone = path.join(home, 'worktrees', 'p1');
  const git = fakeGit(repo);
  const removed = [];
  git.listWorktrees = async () => ({ isRepo: true, worktrees: [{ main: true, path: repo }, { main: false, path: gone }, { main: false, path: path.join(home, 'worktrees', 'other') }, ...git.added.map((p) => ({ main: false, path: p }))] });
  git.removeWorktree = async (cwd, p) => { removed.push(p); return { ok: true }; };
  git.pruneWorktrees = async () => { throw new Error('blanket prune must not run'); };
  await schedMod.prepareTaskWorktree({ id: 'p1', cwd: repo }, { git, homeDir: home });
  assert.deepEqual(removed, [gone]);
});
