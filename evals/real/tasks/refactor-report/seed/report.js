'use strict';
// Monthly sales report. It started small and grew into one long function.
//
// orders: [{ id, status: 'paid' | 'refunded' | 'pending', date: 'YYYY-MM-DD',
//            customer: { id, name, tier: 'gold' | 'silver' | undefined },
//            items: [{ sku, qty, price }] }]   (price in cents)

function buildReport(orders) {
  const warnings = [];
  const customers = new Map();
  let paidCount = 0;
  let pendingCount = 0;
  let totalNet = 0;
  let totalRefunds = 0;

  for (let i = 0; i < orders.length; i++) {
    const order = orders[i];

    // check the order
    if (order.id === undefined || order.id === null || order.id === '') {
      warnings.push(`order #${i + 1}: missing id`);
      continue;
    }
    if (!order.customer || !order.customer.id) {
      warnings.push(`order ${order.id}: missing customer`);
      continue;
    }
    if (!Array.isArray(order.items) || order.items.length === 0) {
      warnings.push(`order ${order.id}: no items`);
      continue;
    }
    let badItem = false;
    for (const item of order.items) {
      if (!Number.isInteger(item.qty) || item.qty <= 0) {
        warnings.push(`order ${order.id}: bad qty for ${item.sku}`);
        badItem = true;
      }
      if (!Number.isInteger(item.price) || item.price < 0) {
        warnings.push(`order ${order.id}: bad price for ${item.sku}`);
        badItem = true;
      }
    }
    if (badItem) continue;
    if (order.status !== 'paid' && order.status !== 'refunded' && order.status !== 'pending') {
      warnings.push(`order ${order.id}: unknown status ${order.status}`);
      continue;
    }

    // pending orders are only counted
    if (order.status === 'pending') {
      pendingCount++;
      continue;
    }

    // add the order to its customer
    let entry = customers.get(order.customer.id);
    if (!entry) {
      entry = {
        name: order.customer.name || String(order.customer.id),
        tier: order.customer.tier || 'standard',
        paid: 0,
        gross: 0,
        refunds: 0,
      };
      customers.set(order.customer.id, entry);
    }
    let orderTotal = 0;
    for (const item of order.items) orderTotal += item.qty * item.price;
    if (order.status === 'refunded') {
      entry.refunds += orderTotal;
      totalRefunds += orderTotal;
      continue;
    }
    entry.paid++;
    paidCount++;
    entry.gross += orderTotal;
  }

  // discounts: gold 10 %, silver 5 %, standard 2 % from 1,000.00 up
  const rows = [];
  for (const entry of customers.values()) {
    let rate = 0;
    if (entry.tier === 'gold') rate = 0.1;
    else if (entry.tier === 'silver') rate = 0.05;
    else if (entry.gross >= 100000) rate = 0.02;
    const discount = Math.round(entry.gross * rate);
    const net = entry.gross - discount;
    totalNet += net;
    rows.push({ name: entry.name, tier: entry.tier, paid: entry.paid, gross: entry.gross, discount, net, refunds: entry.refunds });
  }

  // biggest customers first, then by name
  rows.sort((a, b) => {
    if (b.net !== a.net) return b.net - a.net;
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });

  // format
  const money = (cents) => {
    const sign = cents < 0 ? '-' : '';
    const abs = Math.abs(cents);
    const whole = String(Math.floor(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return sign + whole + '.' + String(abs % 100).padStart(2, '0');
  };
  const lines = [];
  lines.push('SALES REPORT');
  lines.push('============');
  lines.push(`Customers: ${rows.length}   Paid orders: ${paidCount}   Pending: ${pendingCount}`);
  lines.push('');
  for (const row of rows) {
    let line = row.name.length > 20 ? row.name.slice(0, 19) + '~' : row.name.padEnd(20);
    line += ' ' + String(row.paid).padStart(3);
    line += ' ' + money(row.net).padStart(12);
    if (row.tier !== 'standard') line += `  (${row.tier})`;
    if (row.refunds > 0) line += `  refunds ${money(row.refunds)}`;
    lines.push(line);
  }
  lines.push('');
  lines.push(`Total net: ${money(totalNet)}`);
  lines.push(`Refunds: ${money(totalRefunds)}`);
  if (warnings.length) {
    lines.push('');
    lines.push(`Warnings (${warnings.length}):`);
    for (const w of warnings) lines.push(`- ${w}`);
  }
  return lines.join('\n') + '\n';
}

module.exports = { buildReport };
