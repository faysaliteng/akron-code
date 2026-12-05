'use strict';
// Three copies of the same discount and tax rules, already drifting apart.

function cartTotal(items, country) {
  let sum = 0;
  for (const it of items) sum += it.price * it.qty;
  if (sum >= 100) sum = sum * 0.9;
  let tax = 0.2;
  if (country === 'PL') tax = 0.23;
  if (country === 'US') tax = 0;
  return Math.round(sum * (1 + tax) * 100) / 100;
}

function invoiceTotal(lines, country) {
  let sum = 0;
  for (const l of lines) sum += l.price * l.qty;
  if (sum >= 100) sum = sum * 0.9;
  let tax = 0.2;
  if (country === 'PL') tax = 0.23;
  if (country === 'US') tax = 0;
  return Math.round(sum * (1 + tax) * 100) / 100;
}

function quoteTotal(rows, country) {
  let sum = 0;
  for (const r of rows) sum += r.price * r.qty;
  if (sum >= 100) sum = sum * 0.9;
  let tax = 0.2;
  if (country === 'PL') tax = 0.23;
  if (country === 'US') tax = 0;
  return Math.round(sum * (1 + tax) * 100) / 100;
}

module.exports = { cartTotal, invoiceTotal, quoteTotal };
