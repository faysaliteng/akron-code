'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46t round, 5 Dec 2026 (1.7.51): the list of durable automations was written to
// process.cwd()/.claude/scheduled_tasks.json, the folder the app was started from. A demo copy started from
// a terminal in a git checkout wrote it into the checkout on every save; started from Finder the folder is
// "/", the write failed, and the copy in each task's own folder was never written either.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createScheduler } = require('../electron/scheduler');

function setup() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-durable-')));
  const dataDir = path.join(base, 'data');
  const launchDir = path.join(base, 'launched-from');
  const ws = path.join(base, 'project');
  fs.mkdirSync(launchDir, { recursive: true });
  fs.mkdirSync(ws, { recursive: true });
  return { base, dataDir, launchDir, ws };
}

test('the durable list lives in the data folder, and each task folder gets its copy; the start folder is untouched', (t) => {
  const { base, dataDir, launchDir, ws } = setup();
  const before = process.cwd();
  process.chdir(launchDir);
  t.after(() => { process.chdir(before); fs.rmSync(base, { recursive: true, force: true }); });
  const sched = createScheduler({ dataDir });
  const r = sched.create({ name: 'Weekday check-in', prompt: 'Look around.', cadence: 'cron', cron: '0 9 * * 1-5', durable: true, cwd: ws });
  assert.ok(r.ok, r.error);
  assert.strictEqual(sched.DURABLE_FILE, path.join(dataDir, '.claude', 'scheduled_tasks.json'));
  assert.deepStrictEqual(fs.readdirSync(launchDir), [], 'nothing written where the app was started');
  const all = JSON.parse(fs.readFileSync(path.join(dataDir, '.claude', 'scheduled_tasks.json'), 'utf8'));
  assert.deepStrictEqual(all.tasks.map((x) => x.id), [r.task.id]);
  const mine = JSON.parse(fs.readFileSync(path.join(ws, '.claude', 'scheduled_tasks.json'), 'utf8'));
  assert.deepStrictEqual(mine.tasks.map((x) => x.id), [r.task.id]);
});

test('a durable list that cannot be written never stops the copy in the task folder', (t) => {
  const { base, dataDir, ws } = setup();
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const blocker = path.join(base, 'not-a-folder');
  fs.writeFileSync(blocker, 'x'); // a file where a folder is needed: like "/" from Finder, the write fails
  const sched = createScheduler({ dataDir, durableFile: path.join(blocker, '.claude', 'scheduled_tasks.json') });
  const r = sched.create({ name: 'Nightly', prompt: 'Summarize.', cadence: 'cron', cron: '0 2 * * *', durable: true, cwd: ws });
  assert.ok(r.ok, r.error);
  const mine = JSON.parse(fs.readFileSync(path.join(ws, '.claude', 'scheduled_tasks.json'), 'utf8'));
  assert.deepStrictEqual(mine.tasks.map((x) => x.id), [r.task.id]);
});
