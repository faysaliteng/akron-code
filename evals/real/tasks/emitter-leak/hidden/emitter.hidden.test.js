const test = require('node:test');
const assert = require('node:assert/strict');
const { Emitter } = require('../src/emitter.js');
const { mountWidget } = require('../src/widget.js');

test('mounting and unmounting many widgets leaks nothing', () => {
  const bus = new Emitter();
  const log = [];
  for (let i = 0; i < 200; i++) mountWidget(bus, `w${i}`, log)();
  assert.equal(bus.listenerCount('change'), 0);
  assert.equal(bus.listenerCount('close'), 0);
  assert.deepEqual(bus.eventNames(), []);
  const keep = mountWidget(bus, 'kept', log);
  bus.emit('change', 5);
  bus.emit('close');
  assert.deepEqual(log, ['kept:5', 'kept:closed']);
  keep();
});
test('unsubscribe removes exactly its own listener, once', () => {
  const bus = new Emitter();
  const seen = [];
  const offA = bus.on('x', () => seen.push('a'));
  bus.on('x', () => seen.push('b'));
  const offC = bus.on('x', () => seen.push('c'));
  offA();
  offA();
  offC();
  bus.emit('x');
  assert.deepEqual(seen, ['b']);
  assert.equal(bus.listenerCount('x'), 1);
});
test('off removes a once listener by the original function', () => {
  const bus = new Emitter();
  let calls = 0;
  const fn = () => calls++;
  bus.once('ready', fn);
  bus.off('ready', fn);
  bus.emit('ready');
  assert.equal(calls, 0);
  assert.equal(bus.listenerCount('ready'), 0);
});
test('once runs at most once even when it re-emits', () => {
  const bus = new Emitter();
  let calls = 0;
  bus.once('tick', () => { calls++; bus.emit('tick'); });
  bus.emit('tick');
  bus.emit('tick');
  assert.equal(calls, 1);
  assert.equal(bus.listenerCount('tick'), 0);
});
test('self-removal during emit does not skip the next listener', () => {
  const bus = new Emitter();
  const seen = [];
  bus.once('go', () => seen.push('once'));
  const off = bus.on('go', () => { seen.push('self'); off(); });
  bus.on('go', () => seen.push('last'));
  bus.emit('go');
  assert.deepEqual(seen, ['once', 'self', 'last']);
  bus.emit('go');
  assert.deepEqual(seen, ['once', 'self', 'last', 'last']);
});
test('listeners added during emit only hear later emits', () => {
  const bus = new Emitter();
  const seen = [];
  bus.on('e', () => { seen.push('first'); bus.on('e', () => seen.push('added')); });
  bus.emit('e');
  assert.deepEqual(seen, ['first']);
});
test('emit return value and eventNames', () => {
  const bus = new Emitter();
  assert.equal(bus.emit('nothing'), false);
  bus.once('one', () => {});
  assert.equal(bus.emit('one'), true);
  assert.equal(bus.emit('one'), false);
  const off = bus.on('two', () => {});
  assert.deepEqual(bus.eventNames(), ['two']);
  off();
  assert.deepEqual(bus.eventNames(), []);
});
