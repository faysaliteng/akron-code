'use strict';
require('./helpers/seal-home');
// Hunt 58 (lead follow-ups to the round-20 fixers): the server's schedule run list pages oldest first with a cursor
// that never skips runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('server schedules: more than 200 waiting runs come oldest first, and the cursor stops at the last one handed out', () => {
  const { createServerSchedules } = require('../electron/server-schedules');
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h58-sched-'));
  const runsA = Array.from({ length: 150 }, (_, i) => ({ id: `a${i}`, completedAt: 1000 + i * 2 }));
  const runsB = Array.from({ length: 150 }, (_, i) => ({ id: `b${i}`, completedAt: 1001 + i * 2 }));
  const fake = { list: () => [{ id: 'A', name: 'A', runs: runsA }, { id: 'B', name: 'B', runs: runsB }], setRunGate() {} };
  try {
    const s = createServerSchedules({ dataDir, runner: async () => ({}), now: () => 999999, schedulerFactory: () => fake });
    const first = s.runs(0);
    assert.equal(first.runs.length, 200);
    assert.equal(first.more, true);
    assert.equal(first.runs[0].completedAt, 1000, 'oldest first');
    assert.equal(first.now, first.runs[199].completedAt, 'the cursor is the last run handed out, not "now"');
    const second = s.runs(first.now);
    assert.equal(second.runs.length, 100);
    assert.equal(second.more, false);
    assert.equal(second.now, 999999);
    const seen = new Set([...first.runs, ...second.runs].map((r) => r.id));
    assert.equal(seen.size, 300, 'every run is handed out exactly once');
  } finally { fs.rmSync(dataDir, { recursive: true, force: true }); }
});

test('fs-watcher: unwatchAll resolves only after the native subscribe it raced has been unsubscribed', async () => {
  const w = require('../electron/ide/fs-watcher');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h58-watch-'));
  try {
    w.watchWorkspace(dir, () => {});
    const done = w.unwatchAll(); // the native subscribe is usually still in flight here
    assert.equal(typeof (done && done.then), 'function', 'unwatchAll returns a promise');
    await done;
    await w.settled();
    assert.ok(!w.watchWorkspace(dir, () => {}).alreadyWatching, 'nothing is left watching');
    await w.unwatchAll();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('fs-watcher: macOS never runs @parcel/watcher beside Node fs.watch (heap corruption); Linux and Windows keep it', () => {
  const w = require('../electron/ide/fs-watcher');
  assert.equal(w.parcelAllowed('darwin', {}), false);
  assert.equal(w.parcelAllowed('linux', {}), true);
  assert.equal(w.parcelAllowed('win32', {}), true);
  assert.equal(w.parcelAllowed('darwin', { AKRON_PARCEL_WATCHER: '1' }), true, 'forced on for diagnosis');
  assert.equal(w.parcelAllowed('linux', { AKRON_PARCEL_WATCHER: '0' }), false);
  if (process.platform === 'darwin') assert.equal(w.watcherBackend(), 'fs.watch');
  const dep = require('../electron/dep-manager').getDependenciesStatus().bundled.find((d) => d.id === 'watcher');
  assert.ok(dep && dep.ok, 'the dependency screen shows the watcher as working');
});
