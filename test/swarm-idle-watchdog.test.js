'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert/strict');
const { withIdleTimeout } = require('../electron/tools');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('a busy run is never abandoned while it keeps making progress, however long it takes', async () => {
  const out = await withIdleTimeout(async (touch) => {
    for (let i = 0; i < 10; i++) { await sleep(30); touch(); } // 300 ms total, idle window 100 ms
    return 'finished';
  }, 100, 'Swarm');
  assert.equal(out, 'finished');
});

test('only a run that goes silent for the whole idle window is stopped, with a clear reason', async () => {
  let aborted = false;
  const out = await withIdleTimeout(async () => { await sleep(400); return 'late'; }, 80, 'Swarm', null, () => { aborted = true; });
  assert.equal(out.timedOut, true);
  assert.match(out.content, /no progress/);
  assert.equal(aborted, true);
});
