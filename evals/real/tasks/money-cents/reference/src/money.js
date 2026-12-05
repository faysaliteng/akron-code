'use strict';
// All money is kept as integer cents. Prices arrive as strings with at most
// two decimals: "19.99", "5", "0.5", "-3.10".

const PRICE = /^(-)?(\d+)(?:\.(\d{1,2}))?$/;

// Parse the digits directly: parseFloat("4.35") * 100 is 434.99999999999994.
function toCents(text) {
  const m = typeof text === 'string' ? PRICE.exec(text) : null;
  if (!m) throw new TypeError(`not a price: ${text}`);
  const cents = Number(m[2]) * 100 + Number((m[3] || '').padEnd(2, '0'));
  return m[1] ? -cents : cents;
}

// 1234 -> "12.34", 5 -> "0.05", -1234 -> "-12.34"
function formatCents(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

module.exports = { toCents, formatCents };
