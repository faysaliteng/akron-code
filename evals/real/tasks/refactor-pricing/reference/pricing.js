'use strict';
// Single source of truth for the discount and tax rules.

const TAX_RATES = Object.freeze({
  PL: 0.23,
  US: 0,
  default: 0.2,
});

function taxRate(country) {
  // Only the explicit country codes get their own rate; anything else
  // (including inherited keys like "constructor") falls back to the default.
  if (typeof country === 'string' && country !== 'default' &&
      Object.prototype.hasOwnProperty.call(TAX_RATES, country)) {
    return TAX_RATES[country];
  }
  return TAX_RATES.default;
}

function total(lines, country) {
  let sum = 0;
  for (const l of lines) sum += l.price * l.qty;
  if (sum >= 100) sum = sum * 0.9;
  const tax = taxRate(country);
  return Math.round(sum * (1 + tax) * 100) / 100;
}

function cartTotal(items, country) {
  return total(items, country);
}

function invoiceTotal(lines, country) {
  return total(lines, country);
}

function quoteTotal(rows, country) {
  return total(rows, country);
}

module.exports = { total, TAX_RATES, cartTotal, invoiceTotal, quoteTotal };
