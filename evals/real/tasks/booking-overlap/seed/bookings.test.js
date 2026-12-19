const test = require('node:test');
const assert = require('node:assert/strict');
const { canBook } = require('./bookings');

test('back-to-back bookings do not clash', () => {
  const existing = [{ start: 540, end: 600 }]; // 09:00-10:00
  assert.equal(canBook(existing, { start: 600, end: 630 }), true); // 10:00-10:30
});

test('a real overlap clashes', () => {
  assert.equal(canBook([{ start: 540, end: 600 }], { start: 590, end: 620 }), false);
});
