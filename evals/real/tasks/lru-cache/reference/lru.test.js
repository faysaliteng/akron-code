'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { LRUCache } = require('./lru');

test('exports work both ways', () => {
  assert.equal(require('./lru'), LRUCache);
});

test('constructor validates capacity', () => {
  for (const bad of [0, -1, 1.5, NaN, Infinity, '3', null, undefined, {}]) {
    assert.throws(() => new LRUCache(bad), RangeError, `capacity ${String(bad)}`);
  }
  assert.doesNotThrow(() => new LRUCache(1));
});

test('get returns value or undefined', () => {
  const c = new LRUCache(2);
  assert.equal(c.get('x'), undefined);
  c.set('a', 1);
  assert.equal(c.get('a'), 1);
  c.set('u', undefined);
  assert.equal(c.get('u'), undefined);
  assert.equal(c.has('u'), true);
});

test('evicts least recently used on overflow', () => {
  const c = new LRUCache(2);
  c.set('a', 1).set('b', 2).set('c', 3);
  assert.equal(c.has('a'), false);
  assert.deepEqual(c.keys(), ['b', 'c']);
  assert.equal(c.size, 2);
});

test('get marks most recently used', () => {
  const c = new LRUCache(2);
  c.set('a', 1);
  c.set('b', 2);
  c.get('a');
  c.set('c', 3);
  assert.deepEqual(c.keys(), ['a', 'c']);
});

test('set on existing key updates and marks MRU without evicting', () => {
  const c = new LRUCache(2);
  c.set('a', 1);
  c.set('b', 2);
  c.set('a', 10);
  assert.equal(c.size, 2);
  assert.deepEqual(c.keys(), ['b', 'a']);
  c.set('c', 3);
  assert.deepEqual(c.keys(), ['a', 'c']);
  assert.equal(c.get('a'), 10);
});

test('has does not change order', () => {
  const c = new LRUCache(2);
  c.set('a', 1);
  c.set('b', 2);
  assert.equal(c.has('a'), true);
  c.set('c', 3);
  assert.deepEqual(c.keys(), ['b', 'c']);
});

test('get on missing key does not change order', () => {
  const c = new LRUCache(3);
  c.set('a', 1).set('b', 2);
  c.get('zzz');
  assert.deepEqual(c.keys(), ['a', 'b']);
});

test('delete returns whether something was removed', () => {
  const c = new LRUCache(2);
  c.set('a', 1);
  assert.equal(c.delete('a'), true);
  assert.equal(c.delete('a'), false);
  assert.equal(c.size, 0);
  assert.deepEqual(c.keys(), []);
});

test('size is read-only', () => {
  const c = new LRUCache(2);
  c.set('a', 1);
  assert.throws(() => { c.size = 99; }, TypeError); // strict mode
  assert.equal(c.size, 1);
});

test('capacity 1', () => {
  const c = new LRUCache(1);
  c.set('a', 1).set('b', 2);
  assert.deepEqual(c.keys(), ['b']);
});

test('object and NaN keys use SameValueZero', () => {
  const c = new LRUCache(3);
  const k = {};
  c.set(k, 'obj').set(NaN, 'nan');
  assert.equal(c.get(k), 'obj');
  assert.equal(c.get(NaN), 'nan');
  assert.equal(c.get({}), undefined);
});

test('keys() returns a copy', () => {
  const c = new LRUCache(2);
  c.set('a', 1);
  c.keys().push('b');
  assert.deepEqual(c.keys(), ['a']);
});

test('get/set stay O(1) at scale', () => {
  const time = (n) => {
    const c = new LRUCache(n);
    const t = process.hrtime.bigint();
    for (let i = 0; i < 2 * n; i++) { c.set(i, i); c.get(i - (n >> 1)); }
    return Number(process.hrtime.bigint() - t) / n;
  };
  time(10000); // warm up
  const small = time(10000);
  const big = time(1000000);
  // Per-op cost should not grow ~100x; allow generous slack for GC/cache.
  assert.ok(big / small < 10, `per-op ratio ${(big / small).toFixed(2)}`);
});
