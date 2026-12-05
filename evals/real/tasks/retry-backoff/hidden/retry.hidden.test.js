const test = require('node:test');
const assert = require('node:assert/strict');
const { delayFor } = require('../src/backoff.js');
const { retry } = require('../src/retry.js');
const { getJson } = require('../src/client.js');

const recorder = () => { const waits = []; return { waits, sleep: async (ms) => { waits.push(ms); } }; };

test('delayFor grows exponentially from baseMs and is capped', () => {
  const opts = { baseMs: 100, factor: 2, maxMs: 1000 };
  assert.deepEqual([1, 2, 3, 4, 5, 6].map((k) => delayFor(k, opts)), [100, 200, 400, 800, 1000, 1000]);
  assert.equal(delayFor(1), 100);
  assert.equal(delayFor(3, { baseMs: 50, factor: 3 }), 450);
  assert.equal(delayFor(20), 5000);
});
test('retries: 3 means four calls and three waits, none after the last', async () => {
  const { waits, sleep } = recorder();
  let calls = 0;
  await assert.rejects(retry(async () => { calls++; throw new Error('down'); }, { retries: 3, sleep }));
  assert.equal(calls, 4);
  assert.deepEqual(waits, [100, 200, 400]);
});
test('rejects with the last error object itself', async () => {
  const errors = [new Error('one'), new Error('two'), new Error('three')];
  let i = 0;
  await assert.rejects(retry(async () => { throw errors[i++]; }, { retries: 2, sleep: async () => {} }), (err) => err === errors[2]);
});
test('stops as soon as fn succeeds and passes 1-based attempt numbers', async () => {
  const { waits, sleep } = recorder();
  const seen = [];
  const value = await retry(async (attempt) => { seen.push(attempt); if (attempt < 3) throw new Error('flaky'); return 'ok'; }, { retries: 5, sleep, baseMs: 10 });
  assert.equal(value, 'ok');
  assert.deepEqual(seen, [1, 2, 3]);
  assert.deepEqual(waits, [10, 20]);
});
test('shouldRetry false stops at once with that error', async () => {
  const { waits, sleep } = recorder();
  const fatal = new TypeError('bad input');
  let calls = 0;
  let seenErr;
  await assert.rejects(retry(async () => { calls++; throw fatal; }, { retries: 4, sleep, shouldRetry: (e) => { seenErr = e; return false; } }), (err) => err === fatal);
  assert.equal(calls, 1);
  assert.equal(seenErr, fatal);
  assert.deepEqual(waits, []);
});
test('retries: 0 calls once and never sleeps', async () => {
  const { waits, sleep } = recorder();
  let calls = 0;
  await assert.rejects(retry(async () => { calls++; throw new Error('x'); }, { retries: 0, sleep }));
  assert.equal(calls, 1);
  assert.deepEqual(waits, []);
});
test('getJson retries 5xx and returns the body', async () => {
  const answers = [{ status: 503, body: '' }, { status: 500, body: '' }, { status: 200, body: '{"id":7}' }];
  let calls = 0;
  const { waits, sleep } = recorder();
  const data = await getJson(async () => answers[calls++], '/items/7', { sleep });
  assert.deepEqual(data, { id: 7 });
  assert.equal(calls, 3);
  assert.deepEqual(waits, [100, 200]);
});
test('getJson does not retry a 404', async () => {
  let calls = 0;
  await assert.rejects(getJson(async () => { calls++; return { status: 404, body: '' }; }, '/missing', { sleep: async () => {} }), (err) => err.status === 404);
  assert.equal(calls, 1);
});
