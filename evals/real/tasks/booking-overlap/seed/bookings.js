'use strict';
// Bookings are { start, end } in minutes since midnight; end is exclusive.

function overlaps(a, b) {
  return a.start <= b.end && b.start <= a.end;
}

function canBook(existing, wanted) {
  if (!(wanted.end > wanted.start)) throw new RangeError('end must be after start');
  return !existing.some((b) => overlaps(b, wanted));
}

// Free slots of `length` minutes between open and close, stepping by `step`.
function freeSlots(existing, { open, close, length, step = 15 }) {
  const out = [];
  for (let s = open; s + length <= close; s += step) {
    const slot = { start: s, end: s + length };
    if (canBook(existing, slot)) out.push(slot);
  }
  return out;
}

module.exports = { overlaps, canBook, freeSlots };
