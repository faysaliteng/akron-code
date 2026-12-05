const test = require('node:test');
const assert = require('node:assert/strict');
const { area, perimeter, summary } = require('./shapes');

test('square', () => {
  assert.equal(area({ type: 'square', side: 3 }), 9);
  assert.equal(perimeter({ type: 'square', side: 3 }), 12);
});

test('summary', () => {
  assert.equal(summary({ type: 'rect', w: 2, h: 3.5 }), 'rect 2x3.5: area 7.00, perimeter 11.00');
});
