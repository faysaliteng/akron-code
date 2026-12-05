const test = require('node:test');
const assert = require('node:assert/strict');
const { retry } = require('../src/retry');
const { delayFor } = require('../src/backoff');
const { getJson } = require('../src/client');

const noSleep = async () => {};

test('returns the value when fn succeeds at once', async () => {
  assert.equal(await retry(async () => 42, { sleep: noSleep }), 42);
});

test('retries after a failure', async () => {
  let calls = 0;
  const value = await retry(async () => {
    calls++;
    if (calls < 3) throw new Error('flaky');
    return 'ok';
  }, { retries: 2, sleep: noSleep });
  assert.equal(value, 'ok');
  assert.equal(calls, 3);
});

test('waits grow and stop before the last attempt', async () => {
  const waits = [];
  const boom = new Error('down');
  await assert.rejects(retry(async () => { throw boom; }, { retries: 3, sleep: async (ms) => waits.push(ms) }), (e) => e === boom);
  assert.deepEqual(waits, [100, 200, 400]);
  assert.equal(delayFor(10, { maxMs: 1000 }), 1000);
});

test('a 404 is not retried', async () => {
  let calls = 0;
  await assert.rejects(getJson(async () => { calls++; return { status: 404, body: '' }; }, '/x', { sleep: noSleep }));
  assert.equal(calls, 1);
});
