'use strict';
require('./helpers/seal-home');
// "Hey Akron" (electron/voice/call.js): what the speech model wrote decides whether a talk begins. An AI answers every
// call by itself, so a wrong one costs money and a missed one looks broken.
const test = require('node:test');
const assert = require('node:assert');
const call = require('../electron/voice/call');

test('the name is heard, with what follows it', () => {
  call.nameIs('Akron');
  assert.match(call.called('Hey Akron, what is new in this project?') || '', /what is new in this project/i);
  assert.match(call.called('Herr Akron, öffne die letzte Datei.') || '', /öffne die letzte Datei/i);
  assert.match(call.called('Hey Akron, नई फाइल खोलो।') || '', /नई फाइल खोलो/);
});

test('the name is enough in front of a question or an order, and talk about it is none', () => {
  call.nameIs('Akron');
  for (const [t, rest] of [['Akron, what is new in this project?', /what is new/i], ['Akron, open the last file.', /open the last file/i], ['OK Akron, run the tests.', /run the tests/i]]) assert.match(call.called(t) || '', rest, t);
  for (const t of ['Akron is a city in Ohio.', 'We were in Akron last week.']) assert.strictEqual(call.called(t), null, t);
});

test('the name alone is a call, also when it was written a little wrong', () => {
  call.nameIs('Akron');
  for (const t of ['Hey Akron.', 'Hey Agrin.']) assert.strictEqual(call.called(t), '', t);
});

test('somebody else, or a word that only sounds like the name, is no call', () => {
  call.nameIs('Akron');
  for (const t of ['Hey Aaron, how are you?', 'The acronym on page one is wrong.', 'My acorn is on the table.', 'Please open the last file.', '', null]) {
    assert.strictEqual(call.called(t), null, String(t)); assert.strictEqual(call.calledBoth(t || ''), null, String(t));
  }
});

test('a name of the user\'s own takes the place of Akron', () => {
  call.nameIs('Maggie');
  try { assert.match(call.called('Hey Maggie, open the settings.') || '', /open the settings/i); assert.strictEqual(call.called('Hey Akron, open the settings.'), null); } finally { call.nameIs('Akron'); }
});
