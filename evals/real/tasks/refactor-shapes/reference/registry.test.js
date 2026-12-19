const test = require('node:test');
const assert = require('node:assert/strict');
const { shapes, registerShape, area, describe, summary } = require('./shapes');

test('built-ins are in the registry', () => {
  assert.deepEqual(Object.keys(shapes).sort(), ['circle', 'rect', 'square', 'triangle']);
});

test('unknown types keep the old error', () => {
  assert.throws(() => area({ type: 'toString' }), { message: 'unknown shape: toString' });
});

test('impossible triangles', () => {
  assert.throws(() => area({ type: 'triangle', a: 1, b: 1, c: 5 }), RangeError);
  assert.equal(describe({ type: 'triangle', a: 1, b: 1, c: 5 }), 'triangle 1/1/5');
});

test('a registered shape works everywhere', () => {
  registerShape('line', { area: () => 0, perimeter: (s) => 2 * s.len, describe: (s) => `line ${s.len}` });
  assert.equal(summary({ type: 'line', len: 3 }), 'line 3: area 0.00, perimeter 6.00');
  assert.throws(() => registerShape('bad', { area: () => 0 }), TypeError);
});
