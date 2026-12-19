const test = require('node:test');
const assert = require('node:assert/strict');
const { toCents, formatCents } = require('../src/money.js');
const { splitEvenly } = require('../src/split.js');
const { invoice } = require('../src/invoice.js');

test('toCents is exact for two-decimal strings', () => {
  const cases = { '4.35': 435, '1.15': 115, '0.29': 29, '19.99': 1999, '5': 500, '0.5': 50, '-3.10': -310, '-0.05': -5, '1000.01': 100001 };
  for (const [s, c] of Object.entries(cases)) assert.equal(toCents(s), c, s);
});
test('toCents rejects anything else with TypeError', () => {
  for (const s of ['abc', '', '1.234', '1,50', '12abc', '.', '-']) assert.throws(() => toCents(s), TypeError, JSON.stringify(s));
});
test('formatCents handles zero and negatives', () => {
  const cases = [[1234, '12.34'], [5, '0.05'], [0, '0.00'], [100, '1.00'], [-5, '-0.05'], [-1234, '-12.34'], [-100, '-1.00']];
  for (const [c, s] of cases) assert.equal(formatCents(c), s, String(c));
});
test('splitEvenly gives the remainder to the first shares', () => {
  assert.deepEqual(splitEvenly(1000, 3), [334, 333, 333]);
  assert.deepEqual(splitEvenly(1001, 4), [251, 250, 250, 250]);
  assert.deepEqual(splitEvenly(2, 3), [1, 1, 0]);
  assert.deepEqual(splitEvenly(999, 3), [333, 333, 333]);
});
test('splitEvenly always adds up and differs by at most one cent', () => {
  for (let cents = 0; cents < 300; cents += 7) {
    for (let n = 1; n <= 7; n++) {
      const s = splitEvenly(cents, n);
      assert.equal(s.length, n);
      assert.equal(s.reduce((a, b) => a + b, 0), cents);
      assert.ok(Math.max(...s) - Math.min(...s) <= 1);
      assert.ok(s.every(Number.isInteger));
    }
  }
});
test('invoice rounds the tax half up', () => {
  assert.deepEqual(invoice([{ price: '10.50', qty: 1 }], 23), { subtotal: 1050, tax: 242, total: 1292 });
  assert.deepEqual(invoice([{ price: '4.35', qty: 3 }], 8), { subtotal: 1305, tax: 104, total: 1409 });
  assert.deepEqual(invoice([{ price: '0.10', qty: 3 }, { price: '0.20', qty: 1 }], 0), { subtotal: 50, tax: 0, total: 50 });
});
