const test = require('node:test');
const assert = require('node:assert/strict');
const { paginate } = require('../lib/paginate');

const letters = ['a', 'b', 'c', 'd', 'e'];

test('page 1 starts at the first item', () => {
  assert.deepEqual(paginate(letters, 1, 2).items, ['a', 'b']);
});

test('reports the total', () => {
  assert.equal(paginate(letters, 1, 2).total, 5);
});
