const test = require('node:test');
const assert = require('node:assert/strict');
const { paginate } = require('../lib/paginate.js');
const { pageWindow } = require('../lib/pager.js');

const nums = Array.from({ length: 23 }, (_, i) => i + 1);

test('page 1 is the first items, page 2 the next', () => {
  assert.deepEqual(paginate(nums, 1, 10).items, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.deepEqual(paginate(nums, 2, 10).items, [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
});
test('last partial page counts and holds the rest', () => {
  const last = paginate(nums, 3, 10);
  assert.equal(last.totalPages, 3);
  assert.deepEqual(last.items, [21, 22, 23]);
  assert.equal(last.hasNext, false);
  assert.equal(last.hasPrev, true);
  const first = paginate(nums, 1, 10);
  assert.equal(first.hasPrev, false);
  assert.equal(first.hasNext, true);
  assert.equal(paginate(nums.slice(0, 20), 1, 10).totalPages, 2);
});
test('empty list has no pages', () => {
  const r = paginate([], 1, 10);
  assert.equal(r.totalPages, 0);
  assert.deepEqual(r.items, []);
  assert.equal(r.hasNext, false);
  assert.equal(r.hasPrev, false);
});
test('page past the end is empty', () => {
  const r = paginate(nums, 4, 10);
  assert.deepEqual(r.items, []);
  assert.equal(r.hasNext, false);
});
test('bad page or size throws RangeError', () => {
  for (const [p, s] of [[0, 10], [-1, 10], [1.5, 10], [1, 0], [1, -2], [1, 2.5]]) {
    assert.throws(() => paginate(nums, p, s), RangeError, `page ${p} size ${s}`);
  }
});
test('pageWindow is centred and clamped at both ends', () => {
  assert.deepEqual(pageWindow(5, 10, 5), [3, 4, 5, 6, 7]);
  assert.deepEqual(pageWindow(1, 10, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(pageWindow(2, 10, 5), [1, 2, 3, 4, 5]);
  assert.deepEqual(pageWindow(10, 10, 5), [6, 7, 8, 9, 10]);
  assert.deepEqual(pageWindow(9, 10, 5), [6, 7, 8, 9, 10]);
});
test('pageWindow with few pages, even width and no pages', () => {
  assert.deepEqual(pageWindow(2, 3, 5), [1, 2, 3]);
  assert.deepEqual(pageWindow(1, 1, 5), [1]);
  assert.deepEqual(pageWindow(5, 10, 4), [4, 5, 6, 7]);
  assert.deepEqual(pageWindow(1, 0, 5), []);
});
