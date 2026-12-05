const test = require('node:test');
const assert = require('node:assert/strict');
const { validateOrder, summarizeCustomer, formatMoney } = require('./report');

test('validateOrder', () => {
  assert.deepEqual(validateOrder({ status: 'paid' }, 2), ['order #3: missing id']);
  assert.deepEqual(validateOrder({ id: 9, customer: { id: 'c' }, items: [{ sku: 'A', qty: 0, price: 1 }] }, 0), ['order 9: bad qty for A']);
  assert.deepEqual(validateOrder({ id: 9, status: 'paid', customer: { id: 'c' }, items: [{ sku: 'A', qty: 1, price: 1 }] }, 0), []);
});

test('summarizeCustomer', () => {
  const s = summarizeCustomer({ id: 'c', tier: 'silver' }, [
    { status: 'paid', items: [{ qty: 2, price: 1000 }] },
    { status: 'refunded', items: [{ qty: 1, price: 300 }] },
  ]);
  assert.deepEqual(s, { name: 'c', tier: 'silver', paid: 1, gross: 2000, discount: 100, net: 1900, refunds: 300 });
});

test('formatMoney', () => {
  assert.equal(formatMoney(123456), '1,234.56');
  assert.equal(formatMoney(-5), '-0.05');
});
