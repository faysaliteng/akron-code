const { test, mock } = require('node:test');
const assert = require('node:assert/strict');
const { debounce, throttle } = require('../timing.js');

test.beforeEach(() => mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 }));
test.afterEach(() => mock.timers.reset());

// Advance the fake clock to an absolute time.
const at = (t) => { mock.timers.tick(t - Date.now()); };
const recorder = () => { const calls = []; const fn = function (...args) { calls.push({ t: Date.now(), args, self: this }); }; return { calls, fn }; };
const seen = (calls) => calls.map((c) => [c.t, ...c.args]);

test('debounce calls once with the latest arguments after the quiet period', () => {
  const { calls, fn } = recorder();
  const d = debounce(fn, 100);
  d('a'); at(50); d('b'); at(120); d('c');
  at(219);
  assert.deepEqual(seen(calls), []);
  at(220);
  assert.deepEqual(seen(calls), [[220, 'c']]);
  at(1000);
  assert.equal(calls.length, 1);
});
test('debounce passes this and every argument', () => {
  const { calls, fn } = recorder();
  const obj = { name: 'o', run: debounce(fn, 50) };
  obj.run(1, 2, 3);
  at(50);
  assert.equal(calls[0].self, obj);
  assert.deepEqual(calls[0].args, [1, 2, 3]);
});
test('debounce leading calls at once and trails only after more calls', () => {
  const { calls, fn } = recorder();
  const d = debounce(fn, 100, { leading: true });
  d('a');
  assert.deepEqual(seen(calls), [[0, 'a']]);
  at(50); d('b');
  at(150);
  assert.deepEqual(seen(calls), [[0, 'a'], [150, 'b']]);
  at(400); d('c');
  at(600);
  assert.deepEqual(seen(calls), [[0, 'a'], [150, 'b'], [400, 'c']]);
  const lead = recorder();
  const only = debounce(lead.fn, 100, { leading: true, trailing: false });
  only('x'); at(650); only('y'); at(800); only('z');
  assert.deepEqual(seen(lead.calls), [[600, 'x'], [800, 'z']]);
});
test('debounce cancel and flush', () => {
  const { calls, fn } = recorder();
  const d = debounce(fn, 100);
  d('a'); at(50); d.cancel();
  at(500);
  assert.deepEqual(calls, []);
  d('b'); at(530); d('c'); at(540); d.flush();
  assert.deepEqual(seen(calls), [[540, 'c']]);
  at(900);
  d.flush();
  assert.equal(calls.length, 1);
});
test('throttle runs at once, then trails with the latest call', () => {
  const { calls, fn } = recorder();
  const t = throttle(fn, 100);
  t('a'); at(10); t('b'); at(50); t('c');
  assert.deepEqual(seen(calls), [[0, 'a']]);
  at(100);
  assert.deepEqual(seen(calls), [[0, 'a'], [100, 'c']]);
  at(150); t('d');
  at(199);
  assert.equal(calls.length, 2);
  at(200);
  assert.deepEqual(seen(calls).at(-1), [200, 'd']);
  at(350); t('e');
  assert.deepEqual(seen(calls).at(-1), [350, 'e']);
  at(1000);
  assert.equal(calls.length, 4);
});
test('throttle with leading false or trailing false', () => {
  const late = recorder();
  const t1 = throttle(late.fn, 100, { leading: false });
  t1('a'); at(30); t1('b');
  assert.deepEqual(late.calls, []);
  at(100);
  assert.deepEqual(seen(late.calls), [[100, 'b']]);
  at(400);
  assert.equal(late.calls.length, 1);
  const early = recorder();
  const t2 = throttle(early.fn, 100, { trailing: false });
  t2('x'); at(450); t2('y'); at(500); t2('z');
  assert.deepEqual(seen(early.calls), [[400, 'x'], [500, 'z']]);
});
test('throttle cancel drops the pending call and resets', () => {
  const { calls, fn } = recorder();
  const t = throttle(fn, 100);
  t('a'); at(20); t('b'); t.cancel();
  at(300);
  assert.deepEqual(seen(calls), [[0, 'a']]);
  t('c');
  assert.deepEqual(seen(calls), [[0, 'a'], [300, 'c']]);
});
