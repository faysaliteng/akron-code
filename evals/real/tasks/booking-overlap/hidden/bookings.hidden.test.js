const test = require('node:test');
const assert = require('node:assert/strict');
const { overlaps, canBook, freeSlots } = require('../bookings.js');

test('touching intervals do not overlap, either order', () => {
  assert.equal(overlaps({ start: 540, end: 600 }, { start: 600, end: 630 }), false);
  assert.equal(overlaps({ start: 600, end: 630 }, { start: 540, end: 600 }), false);
});
test('containment and partial overlaps', () => {
  assert.equal(overlaps({ start: 540, end: 600 }, { start: 550, end: 560 }), true);
  assert.equal(overlaps({ start: 550, end: 560 }, { start: 540, end: 600 }), true);
  assert.equal(overlaps({ start: 540, end: 600 }, { start: 599, end: 700 }), true);
});
test('canBook still rejects bad ranges', () => {
  assert.throws(() => canBook([], { start: 600, end: 600 }), RangeError);
  assert.throws(() => canBook([], { start: 610, end: 600 }), RangeError);
});
test('free slot directly after a booking is offered', () => {
  const slots = freeSlots([{ start: 540, end: 600 }], { open: 540, close: 660, length: 30, step: 30 });
  assert.deepEqual(slots, [{ start: 600, end: 630 }, { start: 630, end: 660 }]);
});
test('free slot directly before a booking is offered', () => {
  const slots = freeSlots([{ start: 600, end: 660 }], { open: 540, close: 660, length: 30, step: 30 });
  assert.deepEqual(slots, [{ start: 540, end: 570 }, { start: 570, end: 600 }]);
});
