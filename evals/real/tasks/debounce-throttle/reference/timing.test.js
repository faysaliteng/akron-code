const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { debounce, throttle } = require('./timing');

test.beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 }));
test.afterEach(() => mock.timers.reset());

test('debounce waits for quiet', () => {
  const calls = [];
  const d = debounce((x) => calls.push(x), 100);
  d(1); mock.timers.tick(60); d(2); mock.timers.tick(99);
  assert.deepEqual(calls, []);
  mock.timers.tick(1);
  assert.deepEqual(calls, [2]);
});

test('throttle leading and trailing', () => {
  const calls = [];
  const t = throttle((x) => calls.push(x), 100);
  t(1); t(2); t(3);
  assert.deepEqual(calls, [1]);
  mock.timers.tick(100);
  assert.deepEqual(calls, [1, 3]);
});
