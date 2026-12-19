'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 2 Dec 21:46: a task created with only `cron` (no `cadence`) was stored as a
// one-time run, fired at the next tick and switched itself off (Rae's weekday 9:00 check-in
// ran at 21:46 and used Opus). A cron without a cadence is a cron schedule now.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-sched-'));
process.env.AUTOBOT_HOME = path.join(base, 'home');
const scheduler = require('../electron/scheduler');
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

test('create({ cron }) is a recurring cron task that waits for its time', () => {
  const r = scheduler.create({ title: 'Rae: check-in', prompt: 'Look around; read only.', cron: '0 9 * * 1-5', permissionMode: 'plan', durable: true });
  assert.ok(r.ok, r.error);
  assert.strictEqual(r.task.cadence, 'cron');
  assert.strictEqual(r.task.triggers[0].cadence, 'cron');
  assert.ok(r.task.nextRunAt > Date.now() + 60 * 1000, 'next run is at a future 9:00, not now');
  const d = new Date(r.task.nextRunAt);
  assert.ok(d.getDay() >= 1 && d.getDay() <= 5, 'a weekday');
});

test('update with a patch that names cron keeps it a cron task and can re-enable it', () => {
  const r = scheduler.create({ title: 'Ola: check-in', prompt: 'Look around.', cadence: 'cron', cron: '0 9 * * *' });
  const u = scheduler.update(r.task.id, { prompt: 'Look around again.', cadence: 'cron', cron: '0 9 * * *', enabled: true });
  assert.ok(u.ok, u.error);
  assert.strictEqual(u.task.cadence, 'cron');
  assert.ok(u.task.nextRunAt > Date.now());
});

test('the teammate check-in passes cadence, re-enables itself and caps its steps', () => {
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  assert.match(ipc, /cadence: 'cron', cron, cwd: t\.folder \|\| '', permissionMode: 'plan', durable: true, enabled: true, maxSteps: 12/);
});
