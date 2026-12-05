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

test('parse reads a query', () => {
  assert.deepEqual(parse('?page=2&sort=name'), { page: '2', sort: 'name' });
});

test('buildUrl adds a query', () => {
  assert.equal(buildUrl('https://shop.test/search', { q: 'shoes' }), 'https://shop.test/search?q=shoes');
});
