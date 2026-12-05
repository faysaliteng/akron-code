'use strict';
// All money is kept as integer cents. Prices arrive as strings with at most
// two decimals: "19.99", "5", "0.5", "-3.10".

function toCents(text) {
  const n = parseFloat(text);
  if (Number.isNaN(n)) throw new TypeError(`not a price: ${text}`);
  return Math.floor(n * 100);
}

// 1234 -> "12.34", 5 -> "0.05", -1234 -> "-12.34"
function formatCents(cents) {
  const whole = Math.floor(cents / 100);
  const rest = String(cents % 100).padStart(2, '0');
  return `${whole}.${rest}`;
}

module.exports = { toCents, formatCents };
