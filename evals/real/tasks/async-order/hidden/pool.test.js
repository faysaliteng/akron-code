const test = require('node:test');
const assert = require('node:assert/strict');
const { mapLimit } = require('../pool.js');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('keeps input order with uneven durations', async () => {
  const out = await mapLimit([30, 5, 20, 1, 10], 3, async (ms) => { await sleep(ms); return ms * 2; });
  assert.deepEqual(out, [60, 10, 40, 2, 20]);
});
test('never more than limit at once', async () => {
  let running = 0, peak = 0;
  await mapLimit(Array.from({ length: 12 }, (_, i) => i), 3, async () => { running++; peak = Math.max(peak, running); await sleep(5); running--; });
  assert.equal(peak, 3);
});
test('limit larger than items, and no items', async () => {
  assert.deepEqual(await mapLimit([1, 2], 10, async (x) => x + 1), [2, 3]);
  assert.deepEqual(await mapLimit([], 2, async (x) => x), []);
});
test('first error rejects and no new tasks start', async () => {
  const started = [];
  await assert.rejects(mapLimit([1, 2, 3, 4, 5, 6], 2, async (x) => { started.push(x); await sleep(5); if (x === 2) throw new Error('boom'); return x; }), /boom/);
  await sleep(40);
  assert.ok(started.length <= 4, `started ${started.join(',')}`);
});
test('bad limit throws RangeError', async () => {
  for (const l of [0, -1, 1.5, NaN, '2']) await assert.rejects(Promise.resolve().then(() => mapLimit([1], l, async (x) => x)), RangeError);
});
