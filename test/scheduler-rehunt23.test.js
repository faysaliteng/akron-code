'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const schedMod = require('../electron/scheduler');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function mk(extra = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'rh23-sched-')));
  return { dir, s: schedMod.createScheduler({ dataDir: dir, durableFile: path.join(dir, '.d.json'), ...extra }) };
}
function makeDue(s, n) {
  for (let i = 0; i < n; i++) assert.equal(s.create({ prompt: 'p' + i, name: 'n' + i, cadence: 'every', everyMinutes: 1, permissionMode: 'plan' }).ok, true);
  const raw = JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8'));
  raw.tasks.forEach((t) => { t.nextRunAt = Date.now() - 1000; });
  fs.writeFileSync(s.TASKS_FILE, JSON.stringify(raw));
  fs.writeFileSync(s.TASKS_FILE + '.bak', JSON.stringify(raw));
  return raw.tasks;
}

test('a long-running task does not delay another due task or the next tick', async () => {
  const { s } = mk();
  const tasks = makeDue(s, 2);
  let releaseLong;
  const longGate = new Promise((r) => { releaseLong = r; });
  const done = [];
  s.start(async ({ task }) => {
    if (task.id === tasks[0].id) await longGate;
    done.push(task.id);
    return { output: 'ok' };
  }, null);
  const tickP = s.tick();
  await sleep(300);
  assert.deepEqual(done, [tasks[1].id], 'the short task finished while the long one still runs');
  const saved = JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8')).tasks.find((t) => t.id === tasks[1].id);
  assert.equal(saved.runCount, 1);
  // A second tick is not blocked by the long run.
  const t0 = Date.now();
  await s.tick();
  assert.ok(Date.now() - t0 < 200);
  releaseLong();
  await tickP;
  assert.deepEqual(done.sort(), tasks.map((t) => t.id).sort());
  s.stop();
});

test('at most 4 runs at once; the rest start on a later tick', async () => {
  const { s } = mk();
  makeDue(s, 6);
  let active = 0, peak = 0, total = 0;
  let release; const gate = new Promise((r) => { release = r; });
  s.start(async () => { active++; peak = Math.max(peak, active); total++; await gate; active--; return { output: 'ok' }; }, null);
  const p1 = s.tick();
  await sleep(200);
  assert.equal(total, 4);
  release();
  await p1;
  await s.tick();
  assert.equal(total, 6);
  assert.equal(peak, 4);
  s.stop();
});

test('removing a running task aborts its runner signal and persists nothing', async () => {
  const { s } = mk();
  const tasks = makeDue(s, 1);
  let sig = null;
  const events = [];
  s.start(({ signal }) => new Promise((resolve, reject) => {
    sig = signal;
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  }), (e) => events.push(e));
  const tickP = s.tick();
  await sleep(200);
  assert.ok(sig && sig.aborted === false);
  assert.equal(s.remove(tasks[0].id).ok, true);
  assert.equal(sig.aborted, true);
  await tickP;
  const raw = JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8'));
  assert.equal(raw.tasks.length, 0);
  s.stop();
});

test('round 24: a run stopped because its task was deleted saves no failed chat and sends no alert', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../electron/ipc/ipc-runtimes.js'), 'utf8');
  const stop = src.indexOf("if (signal && signal.aborted) throw (runError || new Error('removed'));");
  assert.ok(stop > 0, 'aborted runs end before anything is saved');
  assert.ok(stop < src.indexOf('const savedConv = {'), 'the check comes before the chat is saved');
  assert.ok(stop < src.indexOf("'Automation failed'"), 'and before the failure notification');
});
