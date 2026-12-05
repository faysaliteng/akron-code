const test = require('node:test');
const assert = require('node:assert/strict');
const report = require('../report.js');

const A = [
  { id: 101, status: 'paid', date: '2026-11-01', customer: { id: 'c1', name: 'Ann Smith', tier: 'gold' }, items: [{ sku: 'BOOK', qty: 3, price: 1999 }, { sku: 'PEN', qty: 10, price: 150 }] },
  { id: 102, status: 'paid', date: '2026-11-02', customer: { id: 'c2', name: 'Bartholomew Longname-Smythe', tier: 'silver' }, items: [{ sku: 'DESK', qty: 1, price: 45000 }] },
  { id: 103, status: 'refunded', date: '2026-11-03', customer: { id: 'c1', name: 'Ann Smith', tier: 'gold' }, items: [{ sku: 'PEN', qty: 2, price: 150 }] },
  { id: 104, status: 'pending', date: '2026-11-04', customer: { id: 'c3', name: 'Cid' }, items: [{ sku: 'BOOK', qty: 1, price: 1999 }] },
  { id: 105, status: 'paid', date: '2026-11-05', customer: { id: 'c4', name: 'Dee' }, items: [{ sku: 'CHAIR', qty: 4, price: 30000 }] },
  { status: 'paid', date: '2026-11-05', customer: { id: 'c5', name: 'NoId' }, items: [{ sku: 'X', qty: 1, price: 100 }] },
  { id: 107, status: 'paid', date: '2026-11-06', customer: { id: 'c6', name: 'Eve' }, items: [] },
  { id: 108, status: 'paid', date: '2026-11-06', customer: { id: 'c6', name: 'Eve' }, items: [{ sku: 'A', qty: 0, price: 100 }, { sku: 'B', qty: 1, price: -5 }, { sku: 'C', qty: 1.5, price: 2.5 }] },
  { id: 109, status: 'shipped', date: '2026-11-07', customer: { id: 'c6', name: 'Eve' }, items: [{ sku: 'A', qty: 1, price: 100 }] },
  { id: 110, status: 'paid', date: '2026-11-07', customer: { name: 'Ghost' }, items: [{ sku: 'A', qty: 1, price: 100 }] },
  { id: 111, status: 'paid', date: '2026-11-08', customer: { id: 'c7', name: 'Abe' }, items: [{ sku: 'Z', qty: 1, price: 1000 }] },
  { id: 112, status: 'paid', date: '2026-11-08', customer: { id: 'c8', name: 'Aaron' }, items: [{ sku: 'Z', qty: 1, price: 1000 }] },
  { id: 113, status: 'refunded', date: '2026-11-09', customer: { id: 'c9', tier: 'silver' }, items: [{ sku: 'Q', qty: 1, price: 500 }] },
  { id: 114, status: 'paid', date: '2026-11-10', customer: { id: 'c2', name: 'Bartholomew Longname-Smythe', tier: 'silver' }, items: [{ sku: 'LAMP', qty: 2, price: 2575 }] },
  { id: 115, status: 'paid', date: '2026-11-11', customer: { id: 'c10', name: 'Zed Corp', tier: 'gold' }, items: [{ sku: 'FLEET', qty: 1, price: 150000000 }] },
];
const C = [
  { id: 1, status: 'paid', customer: { id: 'a', name: 'Exact' }, items: [{ sku: 'S', qty: 100, price: 1000 }] },
  { id: 2, status: 'paid', customer: { id: 'b', name: 'Under' }, items: [{ sku: 'S', qty: 1, price: 99999 }] },
  { id: 3, status: 'paid', customer: { id: 'c', name: 'Gold', tier: 'gold' }, items: [{ sku: 'S', qty: 1, price: 1005 }] },
  { id: 4, status: 'paid', customer: { id: 'd', name: 'Silver', tier: 'silver' }, items: [{ sku: 'S', qty: 1, price: 1010 }] },
  { id: 5, status: 'pending', customer: { id: 'e', name: 'Later' }, items: [{ sku: 'S', qty: 1, price: 5 }] },
  { id: 'x-9', status: 'paid', customer: { id: 'c', name: 'Gold renamed', tier: 'silver' }, items: [{ sku: 'T', qty: 3, price: 333 }] },
];

test('report unchanged for a full month with every kind of warning', () => {
  assert.equal(report.buildReport(A), [
    'SALES REPORT',
    '============',
    'Customers: 7   Paid orders: 7   Pending: 1',
    '',
    'Zed Corp               1 1,350,000.00  (gold)',
    'Dee                    1     1,176.00',
    'Bartholomew Longnam~   2       476.42  (silver)',
    'Ann Smith              1        67.47  (gold)  refunds 3.00',
    'Aaron                  1        10.00',
    'Abe                    1        10.00',
    'c9                     0         0.00  (silver)  refunds 5.00',
    '',
    'Total net: 1,351,739.89',
    'Refunds: 8.00',
    '',
    'Warnings (8):',
    '- order #6: missing id',
    '- order 107: no items',
    '- order 108: bad qty for A',
    '- order 108: bad price for B',
    '- order 108: bad qty for C',
    '- order 108: bad price for C',
    '- order 109: unknown status shipped',
    '- order 110: missing customer',
    '',
  ].join('\n'));
});
test('report unchanged for no orders and for discount edges', () => {
  assert.equal(report.buildReport([]), 'SALES REPORT\n============\nCustomers: 0   Paid orders: 0   Pending: 0\n\n\nTotal net: 0.00\nRefunds: 0.00\n');
  assert.equal(report.buildReport(C), [
    'SALES REPORT',
    '============',
    'Customers: 4   Paid orders: 5   Pending: 1',
    '',
    'Under                  1       999.99',
    'Exact                  1       980.00',
    'Gold                   2        18.04  (gold)',
    'Silver                 1         9.59  (silver)',
    '',
    'Total net: 2,007.62',
    'Refunds: 0.00',
    '',
  ].join('\n'));
});
test('validateOrder returns the report warnings for one order', () => {
  const { validateOrder } = report;
  assert.equal(typeof validateOrder, 'function');
  assert.deepEqual(validateOrder(A[0], 0), []);
  assert.deepEqual(validateOrder(A[5], 5), ['order #6: missing id']);
  assert.deepEqual(validateOrder(A[6], 6), ['order 107: no items']);
  assert.deepEqual(validateOrder(A[7], 7), ['order 108: bad qty for A', 'order 108: bad price for B', 'order 108: bad qty for C', 'order 108: bad price for C']);
  assert.deepEqual(validateOrder(A[8], 8), ['order 109: unknown status shipped']);
  assert.deepEqual(validateOrder(A[9], 9), ['order 110: missing customer']);
  assert.deepEqual(validateOrder({ id: '', status: 'paid', customer: { id: 'x' }, items: [{ sku: 'A', qty: 1, price: 1 }] }, 41), ['order #42: missing id']);
});
test('summarizeCustomer gives the numbers the report uses', () => {
  const { summarizeCustomer } = report;
  assert.equal(typeof summarizeCustomer, 'function');
  const pick = (s) => ({ name: s.name, tier: s.tier, paid: s.paid, gross: s.gross, discount: s.discount, net: s.net, refunds: s.refunds });
  assert.deepEqual(pick(summarizeCustomer(A[0].customer, [A[0], A[2]])), { name: 'Ann Smith', tier: 'gold', paid: 1, gross: 7497, discount: 750, net: 6747, refunds: 300 });
  assert.deepEqual(pick(summarizeCustomer(A[12].customer, [A[12]])), { name: 'c9', tier: 'silver', paid: 0, gross: 0, discount: 0, net: 0, refunds: 500 });
  assert.deepEqual(pick(summarizeCustomer(C[0].customer, [C[0]])), { name: 'Exact', tier: 'standard', paid: 1, gross: 100000, discount: 2000, net: 98000, refunds: 0 });
  assert.deepEqual(pick(summarizeCustomer(C[1].customer, [C[1]])), { name: 'Under', tier: 'standard', paid: 1, gross: 99999, discount: 0, net: 99999, refunds: 0 });
});
test('formatMoney matches the report', () => {
  const { formatMoney } = report;
  assert.equal(typeof formatMoney, 'function');
  assert.equal(formatMoney(0), '0.00');
  assert.equal(formatMoney(5), '0.05');
  assert.equal(formatMoney(100000), '1,000.00');
  assert.equal(formatMoney(123456789), '1,234,567.89');
  assert.equal(formatMoney(-150), '-1.50');
});
test('buildReport now reads as a short list of steps', () => {
  const lines = report.buildReport.toString().split('\n').length;
  assert.ok(lines <= 30, `buildReport is ${lines} lines long`);
});
