const test = require('node:test');
const assert = require('node:assert/strict');
const { LRUCache } = require('../lru.js');

test('bad capacity throws RangeError', () => {
  for (const c of [0, -1, 1.5, NaN, '3']) assert.throws(() => new LRUCache(c), RangeError);
});
test('evicts least recently used', () => {
  const c = new LRUCache(2);
  c.set('a', 1); c.set('b', 2); c.get('a'); c.set('c', 3);
  assert.equal(c.get('b'), undefined);
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('c'), 3);
});
test('update moves to most recent and keeps size', () => {
  const c = new LRUCache(2);
  c.set('a', 1); c.set('b', 2); c.set('a', 10); c.set('c', 3);
  assert.deepEqual([...c.keys()], ['a', 'c']); // any iterable: the prompt says "returns keys", not an array
  assert.equal(c.get('a'), 10);
  assert.equal(c.size, 2);
});
test('has does not touch order; delete works', () => {
  const c = new LRUCache(2);
  c.set('a', 1); c.set('b', 2);
  assert.equal(c.has('a'), true);
  c.set('c', 3);
  assert.equal(c.has('a'), false);
  assert.equal(c.delete('b'), true);
  assert.equal(c.delete('zzz'), false);
  assert.equal(c.size, 1);
});
test('size is read-only', () => {
  const c = new LRUCache(1);
  c.set('a', 1);
  try { c.size = 99; } catch (_) {}
  assert.equal(c.size, 1);
});
test('falsy values are stored', () => {
  const c = new LRUCache(3);
  c.set('z', 0); c.set('e', ''); c.set('n', null);
  assert.equal(c.get('z'), 0); assert.equal(c.get('e'), ''); assert.equal(c.get('n'), null);
  assert.equal(c.has('n'), true);
});
test('fast enough for 200k operations (O(1))', () => {
  const c = new LRUCache(1000);
  const t0 = Date.now();
  for (let i = 0; i < 200000; i++) { c.set(i % 5000, i); c.get((i * 7) % 5000); }
  assert.ok(Date.now() - t0 < 1500, `took ${Date.now() - t0} ms`);
});
