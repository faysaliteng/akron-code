const test = require('node:test');
const assert = require('node:assert/strict');
const { buildReport } = require('./report');

test('a small report', () => {
  const orders = [
    { id: 1, status: 'paid', date: '2026-11-02', customer: { id: 'c1', name: 'Ann', tier: 'gold' }, items: [{ sku: 'A', qty: 2, price: 1250 }] },
    { id: 2, status: 'pending', date: '2026-11-03', customer: { id: 'c2', name: 'Bob' }, items: [{ sku: 'B', qty: 1, price: 999 }] },
  ];
  assert.equal(buildReport(orders), [
    'SALES REPORT',
    '============',
    'Customers: 1   Paid orders: 1   Pending: 1',
    '',
    'Ann                    1        22.50  (gold)',
    '',
    'Total net: 22.50',
    'Refunds: 0.00',
    '',
  ].join('\n'));
});
