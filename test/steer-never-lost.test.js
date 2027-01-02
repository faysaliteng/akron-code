'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 59 (owner, 2 Dec 19:30: "the chat does not respond when I send while work is
// running"): Enter while the agent works queues the message; Cmd/Ctrl+Enter or Send now
// tells the running agent at once. A message for the running agent is never lost:
// if the turn ended first, or the note came after the turn's last look at its notes,
// it goes into the chat's queue and is sent as its own turn.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const util = () => import(path.join(__dirname, '..', 'src', 'utils', 'taskNotify.js'));

test('an unread note becomes a queued message for its chat, once', async () => {
  const { addUnreadSteerNotes } = await util();
  let n = 0;
  const id = () => 'q' + (++n);
  const q0 = [{ id: 'x', text: 'older', atts: [], convId: 'c1', paused: false }];
  const q1 = addUnreadSteerNotes(q0, { type: 'steer-unread', convId: 'c1', notes: ['use port 4100', '  ', 'and dark mode'] }, id);
  assert.deepEqual(q1.map((x) => [x.text, x.convId, x.paused]), [['older', 'c1', false], ['use port 4100', 'c1', false], ['and dark mode', 'c1', false]]);
  assert.ok(q1[1].steerUnread && Array.isArray(q1[1].atts));
  // The same event twice adds nothing.
  assert.equal(addUnreadSteerNotes(q1, { type: 'steer-unread', convId: 'c1', notes: ['use port 4100'] }, id).length, 3);
  // After Stop the note waits, paused, for the user.
  const q2 = addUnreadSteerNotes([], { type: 'steer-unread', convId: 'c2', notes: ['also add tests'], cancelled: true }, id);
  assert.equal(q2[0].paused, true);
  // Other events and empty notes leave the queue as it was.
  assert.equal(addUnreadSteerNotes(q0, { type: 'task-notification', convId: 'c1', notes: ['x'] }, id), q0);
  assert.equal(addUnreadSteerNotes(q0, { type: 'steer-unread', convId: '', notes: ['x'] }, id), q0);
  assert.equal(addUnreadSteerNotes(q0, { type: 'steer-unread', convId: 'c1', notes: [] }, id), q0);
  assert.deepEqual(addUnreadSteerNotes(null, null, id), []);
});

test('a refused hand-over is noticed', async () => {
  const { steerRefused } = await util();
  assert.equal(steerRefused({ ok: false, error: 'run not active' }), true);
  assert.equal(steerRefused({ ok: true, paused: false }), false);
  assert.equal(steerRefused(undefined), false, 'an older main process answers nothing: nothing to queue');
});

test('a note given after the turn\'s last look is still there for the run\'s end to send back', () => {
  const { createPauseController } = require('../electron/llm-helpers');
  const pc = createPauseController();
  pc.resume('first');
  assert.deepEqual(pc.drainSteering(), ['first'], 'read during the turn');
  pc.resume('too late');
  assert.deepEqual(pc.drainSteering(), ['too late'], 'what the run\'s end finds and sends back');
  assert.deepEqual(pc.drainSteering(), []);
});

test('wired: the run\'s end sends unread notes back; App queues them and a refused hand-over', () => {
  const main = read('electron', 'main.js');
  const fin = main.slice(main.indexOf("permGate.clearRun(runId, 'run_ended');"), main.indexOf('runs.delete(runId);', main.indexOf("permGate.clearRun(runId, 'run_ended');")));
  assert.match(fin, /const left = pauseCtrl\.drainSteering\(\); if \(left\.length && owner && !owner\.isDestroyed\(\)\) owner\.webContents\.send\('autobot:event', \{ runId, convId, type: 'steer-unread', notes: left, cancelled: Boolean\(runEntry\.cancelled\) \}\);/);
  const app = read('src', 'App.jsx');
  assert.match(app, /else if \(evt && evt\.type === 'steer-unread'\) setQueued\(\(q\) => addUnreadSteerNotes\(q, evt, uid\)\);/);
  assert.match(app, /if \(steerRefused\(await window\.autobot\.resume\(targetRun\.runId, text, typed\)\)\) setQueued\(/);
  // Enter queues while it works; Cmd/Ctrl+Enter tells the running agent now, and so does Enter while SwoopDive has the screen.
  const bar = read('src', 'components', 'chat', 'InputBarView.jsx');
  assert.match(bar, /if \(toSwoopDive \|\| \(streaming && \(e\.metaKey \|\| e\.ctrlKey\)\)\) send\(undefined, undefined, undefined, \{ steer: true \}\);\s+else send\(\);/);
  assert.match(app, /if \(!forceImmediate && \(\(targetRun && targetRun\.streaming\) \|\| \(targetConvId && sendingLocksRef\.current\.has\(targetConvId\)\)\)\) \{[\s\S]{0,400}setQueued\(\(q\) => \[\.\.\.q, \{ id: uid\(\), text, atts, convId: targetConvId, paused: false, typed, own \}\]\);/);
  // The steered note is answered first.
  assert.match(read('electron', 'llm.js'), /const STEER_PREFIX = '\[The user wrote this while you were working\. Reply to it first/);
  // Line budgets.
  assert.ok(app.split('\n').length <= 3500, 'App.jsx stays under 3500 lines');
  assert.ok(main.split('\n').length <= 1600, 'main.js stays under 1600 lines');
});
