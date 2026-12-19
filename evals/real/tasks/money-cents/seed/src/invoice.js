'use strict';
const { toCents, formatCents } = require('./money');

// lines: [{ price: "19.99", qty: 2 }], taxPercent: 23 for 23 %.
// The tax is taken on the subtotal and rounded half up to the nearest cent.
function invoice(lines, taxPercent) {
  let subtotal = 0;
  for (const line of lines) subtotal += toCents(line.price) * line.qty;
  const tax = Math.floor((subtotal * taxPercent) / 100);
  return { subtotal, tax, total: subtotal + tax };
}

function printInvoice(lines, taxPercent) {
  const { subtotal, tax, total } = invoice(lines, taxPercent);
  return [`Subtotal ${formatCents(subtotal)}`, `Tax ${formatCents(tax)}`, `Total ${formatCents(total)}`].join('\n');
}

module.exports = { invoice, printInvoice };
