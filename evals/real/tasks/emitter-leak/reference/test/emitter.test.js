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
  assert.deepEqual(bus.eventNames(), []);
});

test('unsubscribe twice is harmless', () => {
  const bus = new Emitter();
  const seen = [];
  const offA = bus.on('x', () => seen.push('a'));
  bus.on('x', () => seen.push('b'));
  offA();
  offA();
  bus.emit('x');
  assert.deepEqual(seen, ['b']);
});

test('once leaves before running and does not skip others', () => {
  const bus = new Emitter();
  const seen = [];
  bus.once('go', () => { seen.push('once'); bus.emit('go'); });
  bus.on('go', () => seen.push('next'));
  assert.equal(bus.emit('go'), true);
  assert.deepEqual(seen, ['once', 'next', 'next']);
});
