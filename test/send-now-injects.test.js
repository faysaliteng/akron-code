'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// "Send now" on a queued message must not cancel the turn in progress, and a
// turn the user stopped must not be reported as "The provider rejected this run".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');

test('Send now adds the queued message to the running turn instead of cancelling it', () => {
  const start = app.indexOf('const sendQueuedNow = useCallback(');
  const fn = app.slice(start, app.indexOf('}, [queued, send, runsByConvRef, commitSessionLive]);', start));
  assert.ok(start > 0 && fn.length > 200);
  assert.doesNotMatch(fn, /autobot\.cancel\(/, 'one click used to throw away a whole Swarm in progress');
  // No forceImmediate while a turn is streaming: Send now asks to steer, so the message goes into the turn (autobot.resume).
  assert.match(fn, /if \(targetRun && targetRun\.streaming\) \{[\s\S]*sendRef\.current\(theirs\(target\.text, target\), \[\], cid, \{ steer: true \}\)/);
  assert.match(fn, /target\.atts && target\.atts\.length\) \{ setQueued\(\(q\) => \[target, \.\.\.q\]\)/, 'a message with files stays queued');
  // The inject path itself.
  // Item 59: when the turn ended before the hand-over, the message is queued instead of lost.
  assert.match(app, /if \(steerRefused\(await window\.autobot\.resume\(targetRun\.runId, text, typed\)\)\) setQueued\(\(q\) => \[\.\.\.q, \{ id: uid\(\), text, atts: \[\], convId: targetConvId, paused: false, typed, own \}\]\);/);
});

test('a cancelled turn is not shown as a provider error', () => {
  assert.match(main, /return \{ ok: false, cancelled: true \};/);
  const shown = app.match(/started\.ok === false[^\n]*\n[^\n]*The provider rejected this run\./g) || [];
  assert.equal(shown.length, 2);
  for (const block of shown) assert.match(block, /started\.ok === false && !started\.cancelled/);
});
