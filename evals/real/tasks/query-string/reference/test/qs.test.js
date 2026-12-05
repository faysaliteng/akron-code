const test = require('node:test');
const assert = require('node:assert/strict');
const { stringify, parse } = require('../src/qs');
const { buildUrl } = require('../src/url');

test('simple values', () => {
  assert.equal(stringify({ page: 2, sort: 'name' }), 'page=2&sort=name');
});

test('spaces are encoded once', () => {
  assert.equal(stringify({ q: 'red shoes' }), 'q=red%20shoes');
});

test('arrays and empty values', () => {
  assert.equal(stringify({ tag: ['a', 'b'], x: null, y: '' }), 'tag=a&tag=b&y=');
  assert.deepEqual(parse('tag=a&tag=b&flag'), { tag: ['a', 'b'], flag: '' });
});

test('parse reads a query', () => {
  assert.deepEqual(parse('?page=2&sort=name'), { page: '2', sort: 'name' });
  assert.deepEqual(parse(''), {});
});

test('buildUrl adds a query', () => {
  assert.equal(buildUrl('https://shop.test/search', { q: 'shoes' }), 'https://shop.test/search?q=shoes');
  assert.equal(buildUrl('/s?page=2#top', { q: 'a b' }), '/s?page=2&q=a%20b#top');
  assert.equal(buildUrl('/s', {}), '/s');
});
