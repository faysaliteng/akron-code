const test = require('node:test');
const assert = require('node:assert/strict');
const { toCents, formatCents } = require('../src/money');
const { splitEvenly } = require('../src/split');

test('parses prices into cents', () => {
  assert.equal(toCents('19.99'), 1999);
  assert.equal(toCents('4.35'), 435);
});

test('formats cents', () => {
  assert.equal(formatCents(1234), '12.34');
});

test('splits a bill', () => {
  assert.deepEqual(splitEvenly(900, 3), [300, 300, 300]);
});
