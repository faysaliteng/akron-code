'use strict';
require('./helpers/seal');
const test = require('node:test'); const assert = require('node:assert');
const { createReflexes, readyBefore } = require('../src/reflexes'); const { createMemory } = require('../src/memory'); const { createListening } = require('../src/listening'); const { createLineReader } = require('../src/hand-lines');
const rest = (ms = 5) => new Promise((r) => { setTimeout(r, ms); });

test('reflexes: what went off right is kept word for word; what failed, or never went off, is not', () => {
  const r = createReflexes(); const a = 'when heard ticket always: follow Red ticket hold'; const b = 'when change 300 200 always: key space'; const c = 'when heard lamp always: click 40 40'; const d = 'when change 90 90 always: click 90 90';
  r.wrote([a, b, c, d, 'click 10 10', a]); r.count(a, true); r.count(a, true); r.count(c, false); r.count(c, true); r.went([{ what: 'key space', at: '300 200', ok: true }, { what: 'click', at: '7 7', ok: true }]);
  assert.deepStrictEqual(r.right(), [a, b]); r.count('never written', true); assert.deepStrictEqual(r.right(), [a, b]);
});

test('reflexes: a place is not taken for another one that begins with the same figures', () => {
  const r = createReflexes(); const a = 'when change 30 20 always: key a'; const b = 'when change 300 200 always: key b'; r.wrote([a, b]); r.went([{ at: '300 200', ok: true }]); assert.deepStrictEqual(r.right(), [b]);
});

test('reflexes: a line that waits for a word is counted when it was done, whoever is told of it', async () => {
  const reader = createLineReader({}); reader.feed('when heard ticket always: click 40 50\n', true); const w = reader.whens[0]; assert.ok(w, 'the line is read as one that waits'); assert.strictEqual(w.line, 'when heard ticket always: click 40 50');
  const r = createReflexes(); r.wrote([w.line]); let o = null; const l = createListening({ ear: { start: async (x) => { o = x; return { ok: true }; }, stop: async () => {} }, act: async () => ({ ok: true }) }); await l.start(); w.counted = (ok) => r.count(w.line, ok); l.rule({ ...w, id: 'a' });
  assert.ok(o, 'it listens'); o.onSpeech(true); o.onPiece({ text: 'The ticket, please.' }); await rest(20); assert.deepStrictEqual(r.right(), [w.line]); await l.stop();
});

test('reflexes: the memory keeps them beside the programs, for jobs alike only, and forgets nothing of the programs', () => {
  let file = null; const store = { read: () => file, write: (x) => { file = JSON.parse(JSON.stringify(x)); } }; const m = createMemory(store); const task = 'Listen for the name of a parcel and hold the parcel that is called';
  assert.strictEqual(m.readyFor(task), null); assert.ok(m.keepPlay({ task, source: 'next()', note: 'waits' }).ok); assert.ok(m.keepReady({ task, lines: ['when heard parcel always: follow Parcel hold', 'when heard parcel always: follow Parcel hold'] }).ok);
  const again = createMemory(store); assert.deepStrictEqual(again.readyFor(task).lines, ['when heard parcel always: follow Parcel hold']); assert.strictEqual(again.playFor(task).source, 'next()'); assert.strictEqual(again.readyFor('Write an email to the baker about the bread'), null);
  assert.ok(again.keepReady({ task, lines: ['when heard box always: follow Box hold'] }).ok); assert.strictEqual(again.readyFor(task).times, 2); assert.deepStrictEqual(again.readyFor(task).lines, ['when heard box always: follow Box hold']);
  assert.ok(!again.keepReady({ task, lines: [] }).ok); assert.ok(!again.keepReady({ task, lines: ['when heard go always: type my password is Blue-Tree-9'] }).ok, 'no password goes into it');
  assert.match(readyBefore(again.readyFor(task)), /job like this one before, 2 times[\s\S]*when heard box always: follow Box hold[\s\S]*before anything begins/);
});
