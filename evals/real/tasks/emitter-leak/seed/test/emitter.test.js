const test = require('node:test');
const assert = require('node:assert/strict');
const { Emitter } = require('../src/emitter');
const { mountWidget } = require('../src/widget');

test('on and emit', () => {
  const bus = new Emitter();
  const seen = [];
  bus.on('change', (v) => seen.push(v));
  bus.emit('change', 1);
  assert.deepEqual(seen, [1]);
});

test('unmounting widgets leaves no listeners', () => {
  const bus = new Emitter();
  const log = [];
  for (let i = 0; i < 10; i++) mountWidget(bus, `w${i}`, log)();
  assert.equal(bus.listenerCount('change'), 0);
  assert.equal(bus.listenerCount('close'), 0);
});
