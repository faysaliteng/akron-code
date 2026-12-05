const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');

test('add gives increasing ids', () => {
  const s = new Store();
  assert.equal(s.add({ name: 'Ann' }).id, 1);
  assert.equal(s.add({ name: 'Bob' }).id, 2);
  assert.equal(s.size, 2);
});

test('get, update and remove', () => {
  const s = new Store([{ name: 'Ann', age: 30 }]);
  assert.deepEqual(s.update(1, { age: 31 }), { name: 'Ann', age: 31, id: 1 });
  assert.equal(s.get(1).age, 31);
  assert.equal(s.remove(1), true);
  assert.equal(s.get(1), undefined);
});

test('records handed out are copies', () => {
  const s = new Store([{ name: 'Ann' }]);
  s.all()[0].name = 'changed';
  assert.equal(s.get(1).name, 'Ann');
});
