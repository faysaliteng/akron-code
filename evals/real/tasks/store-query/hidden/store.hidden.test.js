const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store.js');

const people = () => new Store([
  { name: 'Ann', age: 31, city: 'Oslo' },
  { name: 'bob', age: 25, city: 'Lima' },
  { name: 'Cid', age: 31, city: 'Oslo' },
  { name: 'Dee', city: 'Rome' },
  { name: 'Eve', age: 19, city: 'Lima' },
  { name: 'Fay', age: 25, city: 'Oslo', nick: null },
]);
const names = (rows) => rows.map((r) => r.name);

test('plain values must all match', () => {
  const s = people();
  assert.deepEqual(names(s.find({ where: { city: 'Oslo' } })), ['Ann', 'Cid', 'Fay']);
  assert.deepEqual(names(s.find({ where: { city: 'Oslo', age: 31 } })), ['Ann', 'Cid']);
  assert.deepEqual(s.find({ where: { city: 'Paris' } }), []);
});
test('operators', () => {
  const s = people();
  assert.deepEqual(names(s.find({ where: { age: { gt: 25 } } })), ['Ann', 'Cid']);
  assert.deepEqual(names(s.find({ where: { age: { gte: 25, lt: 31 } } })), ['bob', 'Fay']);
  assert.deepEqual(names(s.find({ where: { age: { lte: 19 } } })), ['Eve']);
  assert.deepEqual(names(s.find({ where: { city: { ne: 'Oslo' } } })), ['bob', 'Dee', 'Eve']);
  assert.deepEqual(names(s.find({ where: { city: { in: ['Rome', 'Lima'] } } })), ['bob', 'Dee', 'Eve']);
  assert.deepEqual(names(s.find({ where: { name: { contains: 'E' } } })), ['Dee', 'Eve']);
  assert.deepEqual(names(s.find({ where: { age: { eq: 25 } } })), ['bob', 'Fay']);
});
test('unknown operator throws TypeError', () => {
  assert.throws(() => people().find({ where: { age: { between: [1, 2] } } }), TypeError);
});
test('sort ascending, descending, stable for ties', () => {
  const s = people();
  assert.deepEqual(names(s.find({ where: { age: { gte: 0 } }, sort: 'age' })), ['Eve', 'bob', 'Fay', 'Ann', 'Cid']);
  assert.deepEqual(names(s.find({ where: { age: { gte: 0 } }, sort: '-age' })), ['Ann', 'Cid', 'bob', 'Fay', 'Eve']);
  assert.deepEqual(names(s.find({ sort: 'city' })), ['bob', 'Eve', 'Ann', 'Cid', 'Fay', 'Dee']);
});
test('several sort keys', () => {
  assert.deepEqual(names(people().find({ sort: ['city', '-age'] })), ['bob', 'Eve', 'Ann', 'Cid', 'Fay', 'Dee']);
  assert.deepEqual(names(people().find({ sort: ['-age', '-city'] })), ['Ann', 'Cid', 'Fay', 'bob', 'Eve', 'Dee']);
});
test('missing sort values go last in both directions', () => {
  const s = people();
  assert.equal(names(s.find({ sort: 'age' })).at(-1), 'Dee');
  assert.equal(names(s.find({ sort: '-age' })).at(-1), 'Dee');
  const byNick = names(s.find({ sort: '-nick' }));
  assert.deepEqual(byNick, ['Ann', 'bob', 'Cid', 'Dee', 'Eve', 'Fay']);
});
test('offset and limit after sorting; no arguments; copies', () => {
  const s = people();
  assert.deepEqual(names(s.find({ sort: '-age', offset: 1, limit: 2 })), ['Cid', 'bob']);
  assert.deepEqual(names(s.find({ offset: 4 })), ['Eve', 'Fay']);
  assert.deepEqual(names(s.find({ limit: 0 })), []);
  assert.deepEqual(s.find(), s.all());
  s.find({ where: { name: 'Ann' } })[0].age = 99;
  assert.equal(s.get(1).age, 31);
  assert.deepEqual(names(s.all()), ['Ann', 'bob', 'Cid', 'Dee', 'Eve', 'Fay']);
});
test('count', () => {
  const s = people();
  assert.equal(s.count({ city: 'Oslo' }), 3);
  assert.equal(s.count({ age: { lt: 30 } }), 3);
  assert.equal(s.count(), 6);
});
