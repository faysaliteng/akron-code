'use strict';
require('./helpers/seal');
/** A question on the screen that has to be worked out gets a moment of thought, that one answer only. */
const test = require('node:test');
const assert = require('node:assert');
const { puzzled, createPuzzles } = require('../src/puzzled');
const formats = require('../src/formats');

test('puzzled: numbers, days or statements before a question are something to work out; an ordinary page is not', () => {
  for (const t of ['A box holds 14 pens. How many pens are in 6 boxes?', 'Lea sits left of Tom. Tom sits left of Kim. Who sits in the middle?', 'Ein Zug fährt um 9:40 ab und braucht 55 Minuten. Wann kommt er an?', 'Una caja tiene 12 huevos y se rompen 5. ¿Cuántos quedan?', 'If today is Friday, what day is it in 10 days?']) assert.ok(puzzled(t), t);
  for (const t of ['Do you want to save the changes?', 'What would you like to do today?', 'Are you sure?', 'Version 2.4.1 is ready. Would you like to install it now?', 'Forgot your password?', 'What is new', 'Search 1200 shops near you', 'Möchten Sie die 3 Dateien löschen?']) assert.strictEqual(puzzled(t), '', t);
});

test('puzzled: the question counts when it comes up, and not again', () => {
  const p = createPuzzles(); const q = '"A box holds 14 pens. How many pens are in 6 boxes?" text 500,120'; assert.strictEqual(p.asks('Screen 1, all of it:\n"Start" button 40,40'), false); assert.strictEqual(p.asks(`Screen 2, only what is different from screen 1:\n+ ${q}`), true); assert.strictEqual(p.asks(`Screen 9, all of it:\n${q}`), false); assert.strictEqual(p.asks('~ "A box holds 9 pens. How many pens are in 3 boxes?" 500,120'), true); assert.strictEqual(p.asks(undefined), false);
});

test('puzzled: only a model that is told not to think is let think, for this answer', () => {
  assert.deepStrictEqual(formats.openai.wish('deepseek-v4.1-flash', false, true), { thinking: { type: 'enabled' } }); assert.deepStrictEqual(formats.openai.wish('deepseek-v4.1-flash'), { thinking: { type: 'disabled' } }); assert.deepStrictEqual(formats.openai.wish('glm-5', false, true), { thinking: { type: 'disabled' } }); assert.deepStrictEqual(formats.openai.wish('gpt-5.5', false, true), formats.openai.wish('gpt-5.5'));
});
