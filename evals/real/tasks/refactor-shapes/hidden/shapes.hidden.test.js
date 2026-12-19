const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const lib = require('../shapes.js');

const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));
const samples = [
  [{ type: 'circle', r: 2 }, 4 * Math.PI, 4 * Math.PI, 'circle r=2'],
  [{ type: 'rect', w: 2, h: 3.5 }, 7, 11, 'rect 2x3.5'],
  [{ type: 'square', side: 1.5 }, 2.25, 6, 'square 1.5'],
  [{ type: 'triangle', a: 3, b: 4, c: 5 }, 6, 12, 'triangle 3/4/5'],
];

test('area, perimeter and describe unchanged for built-in shapes', () => {
  for (const [shape, a, p, d] of samples) {
    assert.ok(close(lib.area(shape), a), `area ${d}`);
    assert.ok(close(lib.perimeter(shape), p), `perimeter ${d}`);
    assert.equal(lib.describe(shape), d);
  }
});
test('summary and totalArea unchanged', () => {
  assert.equal(lib.summary({ type: 'circle', r: 1 }), 'circle r=1: area 3.14, perimeter 6.28');
  assert.equal(lib.summary({ type: 'triangle', a: 2, b: 2, c: 3 }), 'triangle 2/2/3: area 1.98, perimeter 7.00');
  assert.ok(close(lib.totalArea(samples.map((s) => s[0])), 4 * Math.PI + 7 + 2.25 + 6));
  assert.equal(lib.totalArea([]), 0);
});
test('impossible triangle: area and perimeter throw RangeError, describe does not', () => {
  const bad = { type: 'triangle', a: 1, b: 2, c: 10 };
  assert.throws(() => lib.area(bad), { name: 'RangeError', message: 'not a triangle: 1/2/10' });
  assert.throws(() => lib.perimeter(bad), { name: 'RangeError', message: 'not a triangle: 1/2/10' });
  assert.equal(lib.describe(bad), 'triangle 1/2/10');
});
test('unknown types throw the same TypeError everywhere', () => {
  for (const type of ['hexagon', 'toString', 'constructor', '__proto__', undefined]) {
    for (const fn of ['area', 'perimeter', 'describe', 'summary']) {
      assert.throws(() => lib[fn]({ type }), { name: 'TypeError', message: `unknown shape: ${type}` }, `${fn}(${type})`);
    }
  }
  assert.throws(() => lib.totalArea([{ type: 'square', side: 1 }, { type: 'blob' }]), { name: 'TypeError', message: 'unknown shape: blob' });
});
test('the registry lists the built-in shapes', () => {
  assert.deepEqual(Object.keys(lib.shapes).sort(), ['circle', 'rect', 'square', 'triangle']);
  for (const impl of Object.values(lib.shapes)) {
    for (const k of ['area', 'perimeter', 'describe']) assert.equal(typeof impl[k], 'function');
  }
  assert.equal(lib.shapes.square.area({ type: 'square', side: 4 }), 16);
});
test('registerShape adds a type that works everywhere and checks impl', () => {
  assert.throws(() => lib.registerShape('blob', { area: () => 1, perimeter: () => 2 }), TypeError);
  assert.throws(() => lib.registerShape('blob', null), TypeError);
  lib.registerShape('hexagon', {
    area: (s) => (3 * Math.sqrt(3) / 2) * s.side * s.side,
    perimeter: (s) => 6 * s.side,
    describe: (s) => `hexagon ${s.side}`,
  });
  const hex = { type: 'hexagon', side: 2 };
  assert.ok(close(lib.area(hex), 6 * Math.sqrt(3)));
  assert.equal(lib.perimeter(hex), 12);
  assert.equal(lib.summary(hex), 'hexagon 2: area 10.39, perimeter 12.00');
  assert.ok(close(lib.totalArea([hex, { type: 'square', side: 1 }]), 6 * Math.sqrt(3) + 1));
  lib.registerShape('square', { area: () => 0, perimeter: () => 0, describe: () => 'replaced' });
  assert.equal(lib.describe({ type: 'square', side: 9 }), 'replaced');
});
test('no switch statements are left', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'shapes.js'), 'utf8');
  assert.equal(/\bswitch\s*\(/.test(src), false);
});
