const test = require('node:test');
const assert = require('node:assert/strict');
const { toCents, formatCents } = require('../src/money');
const { splitEvenly } = require('../src/split');
const { invoice } = require('../src/invoice');

test('parses prices into cents', () => {
  assert.equal(toCents('19.99'), 1999);
  assert.equal(toCents('4.35'), 435);
  assert.equal(toCents('-3.10'), -310);
  assert.throws(() => toCents('1.234'), TypeError);
});

test('formats cents', () => {
  assert.equal(formatCents(1234), '12.34');
  assert.equal(formatCents(-5), '-0.05');
});

test('splits a bill', () => {
  assert.deepEqual(splitEvenly(900, 3), [300, 300, 300]);
  assert.deepEqual(splitEvenly(1000, 3), [334, 333, 333]);
});

test('tax rounds half up', () => {
  assert.equal(invoice([{ price: '10.50', qty: 1 }], 23).tax, 242);
});
