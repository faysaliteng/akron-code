'use strict';
require('./helpers/seal');
// A table of words answers only to its own words, not to what every object of JavaScript carries ("constructor", "__proto__").
const { test } = require('node:test'); const assert = require('node:assert');
const { colorOf } = require('../src/colors'); const { createMarks } = require('../src/marks'); const speed = require('../src/speed');

const EVERY = ['constructor', '__proto__', 'toString', 'hasOwnProperty'];
test('a colour, a mark and a speed that nobody named', () => {
  for (const w of EVERY) {
    assert.strictEqual(colorOf(w), null, w); assert.strictEqual(colorOf(`light ${w}`), null, w);
    assert.strictEqual(speed.normalizeSpeed(w), 'balanced', w); assert.ok(speed.profile(w).maxCommands > 0, w);
    let kept = [{ item: 'a', state: w, at: Date.now(), job: '' }]; const marks = createMarks({ read: () => kept, write: (x) => { kept = x; } });
    assert.strictEqual(marks.add({ item: 'b', state: w }), null, w); marks.add({ item: 'c' }); assert.deepStrictEqual(kept.map((m) => m.item), ['c'], w);
  }
  assert.ok(colorOf('red')); assert.strictEqual(speed.normalizeSpeed('Fast'), 'fast');
});
test('a screen full of figures is looked through for card numbers at once, and the card in it is still found', () => {
  const { cards, veil } = require('../src/secrets'); const many = '1 '.repeat(8000); const t = Date.now(); assert.strictEqual(veil(many), many); assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
  assert.deepStrictEqual(cards(`${'7 '.repeat(500)}4242 4242 4242 4242`).map((c) => c.digits.length), [16]);
});
