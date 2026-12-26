'use strict';
require('./helpers/seal');
/** What stood on the screen only for a moment, and lines with a thought behind them. */
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const { createLineReader } = require('../src/hand-lines'); const { meanwhile } = require('../src/screen-words');
const read = (text) => { const r = createLineReader(); r.feed(text, true); return { did: r.steps.map((s) => (s.x != null ? `${s.button || ''}${s.x} ${s.y}` : s.name)), talk: r.odd.length }; };

test('a place with a thought behind it is that place; what the thought takes back is not clicked, and the lines after it are done', () => {
  for (const l of ['click 610 429 - the red one', 'click 610 429 — river', 'click 610 429 (the last of them)', 'click 610 429 # river', 'click (610, 429) - Lantern', 'click 610 429. It is the last.']) assert.deepStrictEqual(read(l), { did: ['610 429'], talk: 0 }, l);
  assert.deepStrictEqual(read('click 610 429 x2 - twice').did, ['610 429', '610 429']); assert.deepStrictEqual(read('right 300 200 - its menu').did, ['right300 200']);
  // Taken back. The place that the thought names is a reason, not an order: it was clicked before.
  for (const l of ['click 727 194? No — that one was seen at 260 194', 'click 727 194 - no, wait, it is at 260 194', 'click 727 194: actually the other one, 260 194', 'click 727 194? Yes']) assert.deepStrictEqual(read(`${l}\nclick 610 311`), { did: ['610 311'], talk: 1 }, l);
  // It may be taken back: nothing is clicked, and the AI hears that this line was not done.
  for (const l of ['click 727 194 - not the one at 260 194', 'click 727 194 - if it is still there', 'click 727 194 - let me look at it first']) assert.deepStrictEqual(read(l).did, [l.slice(6)], l);
  // Names that begin with numbers, and the lines that were understood before, are what they were.
  assert.deepStrictEqual(read('click 12 15 - 13 00 Meeting').did, ['12 15 - 13 00 Meeting']); assert.deepStrictEqual(read('click Save - all').did, ['Save - all']); assert.deepStrictEqual(read('click 260 194, then click 377 194').did, ['260 194', '377 194']); assert.deepStrictEqual(read('click 260 194, type abc').did, ['260 194, type abc']);
});

test('words that stood there for a moment are told in one line, also where they were seen by their name and not in the picture', () => {
  const g = [230, 230, 230]; const ev = (text, ms, ago, o = {}) => ({ x: 560, y: 160, w: 100, h: 68, ms, ago, color: g, now: g, text, ...o }); const f = { scale: 1, originX: 0, originY: 0 };
  assert.equal(meanwhile([ev('river', 900, 400)], f, { page: 'a', list: [] }, 'a', 10000), 'Meanwhile at 610,194: "river" 0.9 s');
  assert.equal(meanwhile([ev('?', 2000, 1300, { told: true }), ev('river', 900, 400)], f, { page: 'a', list: [] }, 'a', 10000), 'Meanwhile at 610,194: "river" 0.9 s', 'what the last screen has told is not told again');
});

test('Windows and Linux: where something small has changed, its name is asked for beside everything else; never in a field, and never while the screen is being read', () => {
  const cs = fs.readFileSync(path.join(__dirname, '../native/computer-helper-win/AkronWinHelper.cs'), 'utf8'); const go = (f) => fs.readFileSync(path.join(__dirname, '../native/computer-helper-linux/helper', f), 'utf8');
  const names = cs.slice(cs.indexOf('static class Names {'), cs.indexOf('// ---', cs.indexOf('static class Names {'))); assert.ok(names.length > 3000 && names.length < 14000, `${names.length}`);
  assert.match(cs, /Names\.Want\(part, t\)/); assert.match(cs, /foreach \(Word e in Names\.Gone\(since, now\)\)/); assert.match(names, /HOLDS = [^;]*\|Edit\|/); assert.match(names, /IsPasswordProperty\)\) \? ""/); assert.match(names, /VolatileRead\(ref reading\) > 0/); assert.match(names, /IsBackground = true/); assert.doesNotMatch(names, /ValuePattern|\w\?\.|= \$"/, 'no content of a field, and nothing that the compiler of Windows PowerShell does not know');
  assert.match(go('diary.go'), /names\.want\(box, t\)/); assert.match(go('names.go'), /holdsThings = [^\n]*\|entry\|password text\|/); assert.match(go('names.go'), /n\.reading\.Load\(\) > 0/);
});

test('a scroll that is wanted several times goes that many times as far', () => {
  const one = (l) => { const r = createLineReader(); r.feed(l, true); return r.odd.length ? null : r.steps.map((s) => [s.action, s.dy, s.x, s.y]); };
  assert.deepStrictEqual(one('scroll 20 at 500 350 x3'), [['scroll', 60, 500, 350]]); assert.deepStrictEqual(one('scroll -10 x2'), [['scroll', -20, undefined, undefined]]); assert.deepStrictEqual(one('scroll up 5 at 300 400 3 times'), [['scroll', -15, 300, 400]]);
  assert.deepStrictEqual(one('scroll 20'), [['scroll', 20, undefined, undefined]]); assert.deepStrictEqual(one('scroll 20 at 500 350'), [['scroll', 20, 500, 350]]); assert.equal(one('scroll 20 at 500 350 until the end'), null);
});
