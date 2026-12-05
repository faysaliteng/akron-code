'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mapLimit } = require('./pool');

const delay = (ms, value) => new Promise((r) => setTimeout(r, ms, value));

test('keeps input order when tasks finish out of order', async () => {
  const items = [50, 10, 30, 0, 20];
  const result = await mapLimit(items, 2, (ms) => delay(ms, ms * 2));
  assert.deepEqual(result, [100, 20, 60, 0, 40]);
});

test('keeps input order with limit 1 and with full parallelism', async () => {
  const items = [30, 5, 15];
  assert.deepEqual(await mapLimit(items, 1, (ms) => delay(ms, ms)), items);
  assert.deepEqual(await mapLimit(items, 3, (ms) => delay(ms, ms)), items);
});

test('never runs more than `limit` tasks at once, and does use the limit', async () => {
  let running = 0;
  let peak = 0;
  const items = Array.from({ length: 12 }, (_, i) => i);
  await mapLimit(items, 3, async (i) => {
    running++;
    peak = Math.max(peak, running);
    await delay((i * 7) % 13);
    running--;
    return i;
  });
  assert.equal(peak, 3);
  assert.equal(running, 0);
});

test('works when limit is larger than the number of items', async () => {
  let calls = 0;
  const result = await mapLimit([1, 2, 3], 100, async (x) => {
    calls++;
    return x + 1;
  });
  assert.deepEqual(result, [2, 3, 4]);
  assert.equal(calls, 3);
});

test('resolves to [] for no items without calling the task', async () => {
  let calls = 0;
  const result = await mapLimit([], 4, async () => calls++);
  assert.deepEqual(result, []);
  assert.equal(calls, 0);
});

test('accepts synchronous tasks and non-promise return values', async () => {
  assert.deepEqual(await mapLimit(['a', 'b'], 1, (s) => s.toUpperCase()), ['A', 'B']);
});

test('rejects with the first error and starts no new tasks afterwards', async () => {
  const started = [];
  const items = [0, 1, 2, 3, 4, 5, 6, 7];
  await assert.rejects(
    mapLimit(items, 2, async (i) => {
      started.push(i);
      if (i === 1) {
        await delay(5);
        throw new Error('boom 1');
      }
      if (i === 2) {
        await delay(15);
        throw new Error('boom 2'); // fails later; must not be the reported error
      }
      await delay(10);
      return i;
    }),
    { message: 'boom 1' },
  );
  // Let anything that might still be scheduled run.
  await delay(50);
  // Task 1 fails at ~5ms while 0 is still running; task 0 finishing at ~10ms
  // must not pick up item 2 or anything later.
  assert.deepEqual(started, [0, 1]);
});

test('a synchronous throw in the task is turned into a rejection', async () => {
  await assert.rejects(
    mapLimit([1, 2, 3], 2, (x) => {
      if (x === 2) throw new TypeError('sync fail');
      return x;
    }),
    TypeError,
  );
});

test('rejects with RangeError when limit is not a positive integer', async () => {
  for (const bad of [0, -1, 1.5, NaN, Infinity, '2', null, undefined]) {
    let calls = 0;
    await assert.rejects(
      mapLimit([1, 2], bad, async () => calls++),
      RangeError,
      `limit=${String(bad)}`,
    );
    assert.equal(calls, 0, `task should not run for limit=${String(bad)}`);
  }
});

test('RangeError takes precedence even for empty input', async () => {
  await assert.rejects(mapLimit([], 0, async () => {}), RangeError);
});
