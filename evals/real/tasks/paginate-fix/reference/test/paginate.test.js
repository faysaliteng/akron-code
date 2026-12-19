const test = require('node:test');
const assert = require('node:assert/strict');
const { paginate } = require('../lib/paginate');
const { pageWindow } = require('../lib/pager');

const letters = ['a', 'b', 'c', 'd', 'e'];

test('page 1 starts at the first item', () => {
  assert.deepEqual(paginate(letters, 1, 2).items, ['a', 'b']);
});

test('reports the total', () => {
  assert.equal(paginate(letters, 1, 2).total, 5);
});

test('last partial page and past the end', () => {
  const last = paginate(letters, 3, 2);
  assert.equal(last.totalPages, 3);
  assert.deepEqual(last.items, ['e']);
  assert.equal(last.hasNext, false);
  assert.deepEqual(paginate(letters, 4, 2).items, []);
  assert.equal(paginate([], 1, 2).totalPages, 0);
});

test('bad page or size', () => {
  assert.throws(() => paginate(letters, 0, 2), RangeError);
  assert.throws(() => paginate(letters, 1, 0), RangeError);
});

test('pager window', () => {
  assert.deepEqual(pageWindow(5, 10, 5), [3, 4, 5, 6, 7]);
  assert.deepEqual(pageWindow(10, 10, 5), [6, 7, 8, 9, 10]);
  assert.deepEqual(pageWindow(5, 10, 4), [4, 5, 6, 7]);
  assert.deepEqual(pageWindow(1, 0, 5), []);
});
