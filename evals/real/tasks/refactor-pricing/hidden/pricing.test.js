const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const p = require('../pricing.js');

const cases = [
  [[{ price: 10, qty: 2 }], 'DE'], [[{ price: 50, qty: 2 }], 'PL'], [[{ price: 99.99, qty: 1 }], 'US'],
  [[{ price: 33.33, qty: 3 }, { price: 0.01, qty: 1 }], 'FR'], [[], 'PL'], [[{ price: 120, qty: 1 }], 'US'],
];
const expected = [24, 110.7, 99.99, 108, 0, 108];

test('behaviour unchanged for all three', () => {
  cases.forEach(([lines, c], i) => {
    for (const f of ['cartTotal', 'invoiceTotal', 'quoteTotal']) assert.equal(p[f](lines, c), expected[i], `${f} case ${i}`);
  });
});
test('one shared total() with the same results', () => cases.forEach(([lines, c], i) => assert.equal(p.total(lines, c), expected[i])));
test('TAX_RATES exported', () => assert.deepEqual({ PL: p.TAX_RATES.PL, US: p.TAX_RATES.US, default: p.TAX_RATES.default }, { PL: 0.23, US: 0, default: 0.2 }));
test('the rules are written once', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'pricing.js'), 'utf8');
  assert.ok((src.match(/0\.9\b/g) || []).length <= 1, 'discount factor appears once');
  assert.ok((src.match(/0\.23\b/g) || []).length <= 1, 'PL rate appears once');
});
