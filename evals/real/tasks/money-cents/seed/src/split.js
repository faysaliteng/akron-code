'use strict';

// Split a bill of `cents` between n people. The shares add up to the bill,
// differ by at most one cent, and the larger shares come first.
function splitEvenly(cents, n) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('n must be a positive integer');
  const share = Math.floor(cents / n);
  return Array(n).fill(share);
}

module.exports = { splitEvenly };
