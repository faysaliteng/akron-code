const test = require('node:test');
const assert = require('node:assert/strict');
const { stringify, parse } = require('../src/qs.js');
const { buildUrl } = require('../src/url.js');

test('values and keys are encoded exactly once', () => {
  assert.equal(stringify({ q: 'a b&c', path: '/x?y=1' }), 'q=a%20b%26c&path=%2Fx%3Fy%3D1');
  assert.equal(stringify({ k: '100%', plus: '1+1' }), 'k=100%25&plus=1%2B1');
  assert.equal(stringify({ 'a b': 1 }), 'a%20b=1');
});
test('arrays repeat the key, empty arrays add nothing', () => {
  assert.equal(stringify({ tag: ['x', 'y z'], n: 1 }), 'tag=x&tag=y%20z&n=1');
  assert.equal(stringify({ tag: [] }), '');
  assert.equal(stringify({ tag: [], a: 1 }), 'a=1');
});
test('null and undefined are skipped, empty, 0 and false kept', () => {
  assert.equal(stringify({ a: null, b: undefined, c: '', d: 0, e: false }), 'c=&d=0&e=false');
});
test('parse handles empty queries, bare keys and repeated keys', () => {
  assert.deepEqual(parse('?a=1&b=x%20y'), { a: '1', b: 'x y' });
  assert.deepEqual(parse(''), {});
  assert.deepEqual(parse('?'), {});
  assert.deepEqual(parse('flag&x='), { flag: '', x: '' });
  assert.deepEqual(parse('tag=a&tag=b&tag=c'), { tag: ['a', 'b', 'c'] });
});
test('parse(stringify(x)) round trips', () => {
  const x = { q: 'zażółć gęślą', sym: 'a+b=c&d%e?#', tags: ['one two', 'three'], empty: '' };
  assert.deepEqual(parse(stringify(x)), x);
});
test('buildUrl joins onto an existing query and keeps the fragment last', () => {
  assert.equal(buildUrl('https://x.test/s?page=2', { q: 'hi there' }), 'https://x.test/s?page=2&q=hi%20there');
  assert.equal(buildUrl('https://x.test/p#top', { a: 1 }), 'https://x.test/p?a=1#top');
  assert.equal(buildUrl('https://x.test/p?x=1#top', { a: 1 }), 'https://x.test/p?x=1&a=1#top');
  assert.equal(buildUrl('/search', { q: 'red shoes', tag: ['a', 'b'] }), '/search?q=red%20shoes&tag=a&tag=b');
});
test('buildUrl with nothing to add returns the base', () => {
  assert.equal(buildUrl('/p', {}), '/p');
  assert.equal(buildUrl('/p?x=1#top', { a: null, b: [] }), '/p?x=1#top');
});
