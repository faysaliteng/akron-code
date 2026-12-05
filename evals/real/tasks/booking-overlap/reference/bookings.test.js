const test = require('node:test');
const assert = require('node:assert/strict');
const { canBook, overlaps, freeSlots } = require('./bookings');

test('back-to-back bookings do not clash', () => {
  const existing = [{ start: 540, end: 600 }]; // 09:00-10:00
  assert.equal(canBook(existing, { start: 600, end: 630 }), true); // 10:00-10:30
});

test('a real overlap clashes', () => {
  assert.equal(canBook([{ start: 540, end: 600 }], { start: 590, end: 620 }), false);
});

test('touching intervals do not overlap, either order', () => {
  assert.equal(overlaps({ start: 540, end: 600 }, { start: 600, end: 630 }), false);
  assert.equal(overlaps({ start: 600, end: 630 }, { start: 540, end: 600 }), false);
});

test('free slots start right after a booking and end right before one', () => {
  const existing = [{ start: 540, end: 600 }, { start: 660, end: 690 }]; // 09:00-10:00, 11:00-11:30
  const slots = freeSlots(existing, { open: 540, close: 720, length: 30 });
  assert.deepEqual(slots.map((s) => s.start), [600, 615, 630, 690]);
});
