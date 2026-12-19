'use strict';
// Monthly sales report.
//
// orders: [{ id, status: 'paid' | 'refunded' | 'pending', date: 'YYYY-MM-DD',
//            customer: { id, name, tier: 'gold' | 'silver' | undefined },
//            items: [{ sku, qty, price }] }]   (price in cents)

const STATUSES = ['paid', 'refunded', 'pending'];

// Warnings for one order (empty when it is valid); index is 0-based.
function validateOrder(order, index) {
  if (order.id === undefined || order.id === null || order.id === '') return [`order #${index + 1}: missing id`];
  if (!order.customer || !order.customer.id) return [`order ${order.id}: missing customer`];
  if (!Array.isArray(order.items) || order.items.length === 0) return [`order ${order.id}: no items`];
  const itemWarnings = [];
  for (const item of order.items) {
    if (!Number.isInteger(item.qty) || item.qty <= 0) itemWarnings.push(`order ${order.id}: bad qty for ${item.sku}`);
    if (!Number.isInteger(item.price) || item.price < 0) itemWarnings.push(`order ${order.id}: bad price for ${item.sku}`);
  }
  if (itemWarnings.length) return itemWarnings;
  if (!STATUSES.includes(order.status)) return [`order ${order.id}: unknown status ${order.status}`];
  return [];
}

const orderTotal = (order) => order.items.reduce((sum, item) => sum + item.qty * item.price, 0);

// gold 10 %, silver 5 %, standard 2 % from 1,000.00 up
function discountRate(tier, gross) {
  if (tier === 'gold') return 0.1;
  if (tier === 'silver') return 0.05;
  return gross >= 100000 ? 0.02 : 0;
}

// Totals for one customer from their paid and refunded orders.
function summarizeCustomer(customer, orders) {
  const tier = customer.tier || 'standard';
  let paid = 0;
  let gross = 0;
  let refunds = 0;
  for (const order of orders) {
    if (order.status === 'refunded') refunds += orderTotal(order);
    else if (order.status === 'paid') {
      paid++;
      gross += orderTotal(order);
    }
  }
  const discount = Math.round(gross * discountRate(tier, gross));
  return { name: customer.name || String(customer.id), tier, paid, gross, discount, net: gross - discount, refunds };
}

function formatMoney(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return sign + whole + '.' + String(abs % 100).padStart(2, '0');
}

// Valid orders grouped by customer id (first-seen order and customer object),
// plus warnings and the number of pending orders.
function collectOrders(orders) {
  const warnings = [];
  const groups = new Map();
  let pending = 0;
  orders.forEach((order, index) => {
    const problems = validateOrder(order, index);
    if (problems.length) return warnings.push(...problems);
    if (order.status === 'pending') return pending++;
    if (!groups.has(order.customer.id)) groups.set(order.customer.id, { customer: order.customer, orders: [] });
    groups.get(order.customer.id).orders.push(order);
  });
  return { warnings, groups, pending };
}

function byNetThenName(a, b) {
  if (b.net !== a.net) return b.net - a.net;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function formatRow(row) {
  let line = row.name.length > 20 ? row.name.slice(0, 19) + '~' : row.name.padEnd(20);
  line += ' ' + String(row.paid).padStart(3);
  line += ' ' + formatMoney(row.net).padStart(12);
  if (row.tier !== 'standard') line += `  (${row.tier})`;
  if (row.refunds > 0) line += `  refunds ${formatMoney(row.refunds)}`;
  return line;
}

function formatReport(rows, pending, warnings) {
  const sum = (key) => rows.reduce((total, row) => total + row[key], 0);
  const paid = sum('paid');
  const lines = ['SALES REPORT', '============', `Customers: ${rows.length}   Paid orders: ${paid}   Pending: ${pending}`, ''];
  lines.push(...rows.map(formatRow));
  lines.push('', `Total net: ${formatMoney(sum('net'))}`, `Refunds: ${formatMoney(sum('refunds'))}`);
  if (warnings.length) lines.push('', `Warnings (${warnings.length}):`, ...warnings.map((w) => `- ${w}`));
  return lines.join('\n') + '\n';
}

function buildReport(orders) {
  const { warnings, groups, pending } = collectOrders(orders);
  const rows = [...groups.values()].map((g) => summarizeCustomer(g.customer, g.orders));
  rows.sort(byNetThenName);
  return formatReport(rows, pending, warnings);
}

module.exports = { buildReport, validateOrder, summarizeCustomer, formatMoney, formatReport };
