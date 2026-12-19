const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');

const s = new Store([
  { name: 'Ann', age: 31 },
  { name: 'Bob', age: 25 },
  { name: 'Cid' },
  { name: 'Dan', age: 25 },
]);
const names = (rows) => rows.map((r) => r.name);

test('where with operators', () => {
  assert.deepEqual(names(s.find({ where: { age: { gte: 25, lt: 31 } } })), ['Bob', 'Dan']);
  assert.deepEqual(names(s.find({ where: { name: { contains: 'a' } } })), ['Ann', 'Dan']);
  assert.throws(() => s.find({ where: { age: { nope: 1 } } }), TypeError);
});

test('sort with missing values last and stable ties', () => {
  assert.deepEqual(names(s.find({ sort: 'age' })), ['Bob', 'Dan', 'Ann', 'Cid']);
  assert.deepEqual(names(s.find({ sort: '-age' })), ['Ann', 'Bob', 'Dan', 'Cid']);
  assert.deepEqual(names(s.find({ sort: ['age', '-name'] })), ['Dan', 'Bob', 'Ann', 'Cid']);
});

test('limit, offset and count', () => {
  assert.deepEqual(names(s.find({ sort: 'age', offset: 1, limit: 2 })), ['Dan', 'Ann']);
  assert.equal(s.count({ age: 25 }), 2);
});
