'use strict'; require('./helpers/seal');
require('./helpers/seal');
/** Two faults seen in the race against ZeroDive and MiniSkydive on 25 December 2026, each kept as the case that showed it. */
const test = require('node:test'); const assert = require('node:assert'); const { ui, B: Bx } = require('./helpers/screen'); const { readLine } = require('../src/hand-lines');
const read = (l) => (readLine(l) || { steps: [] }).steps;

test('repeats: "click 227 259 x4" is four clicks there, not a button of that name; a longer name with x2 in it stays a name', () => {
  assert.deepStrictEqual(read('click 227 259 x4'), [{ action: 'click', x: 227, y: 259 }, ...Array(3).fill({ action: 'click', x: 227, y: 259, repeat: true })]);
  assert.strictEqual(read('click 434 430 5 times').length, 5); assert.deepStrictEqual(read('click "Next" x3').map((s) => s.name), ['Next', 'Next', 'Next']); assert.strictEqual(read('click + ×5').length, 5); assert.strictEqual(read('click Q x4').length, 4);
  for (const l of ['click Speed x2', 'click iPhone X', 'click 3 times', 'click Zoom 2x', 'click 511 413']) assert.strictEqual(read(l).length, 1, l); assert.strictEqual(read('click Speed x2')[0].name, 'Speed x2'); assert.strictEqual(read('click 5 5 x99').length, 1, 'nobody means that many');
});

test('repeats: each of the clicks is made although the thing reads differently after every one; without the word for it the hands still look again', async () => {
  for (const [steps, made] of [[read('click 440 110 x4'), 4], [[{ action: 'click', x: 440, y: 110 }, { action: 'click', x: 300, y: 300 }], 1]]) {
    let n = 0; const s = ui({ patch: async () => ({ ok: true, known: true, diff: n ? 0.9 : 0 }), controls: () => [Bx(`Turn ${'ABCDEFG'[n]}`, 400, 98, 80, 24), ...(made === 1 ? [Bx(n ? 'Delete all' : 'Go on', 260, 288, 80, 24)] : [])], onClick: () => { n++; s.changed(); } });
    await s.tools.call('swoopdive_start', { task: 'turn it four times' }); const r = await s.tools.call('swoopdive_steps', { steps }); assert.strictEqual(n, made, JSON.stringify(r).slice(0, 400)); await s.tools.close();
  }
});

test('rows: an entry of the browser\'s side bar at the same height is no neighbour of a card on the page; a row of the page still is one', () => {
  const rows = require('../src/rows'); const el = { kind: 'button', label: '?', center: { x: 700, y: 400 }, frame: { x: 640, y: 340, w: 120, h: 120 } }; const me = { name: 'button ', y: 400 }; const was = { words: ['pepper'], tol: 18 };
  const page = { kind: 'web area', label: 'Test row', center: { x: 700, y: 450 }, frame: { x: 300, y: 100, w: 800, h: 700 } }; const text = (label, x, y) => ({ kind: 'text', label, center: { x, y }, frame: { x: x - 30, y: y - 8, w: 60, h: 16 } });
  const side = [text('Favorites', 120, 400), text('AI Assistants', 120, 410)]; assert.strictEqual(rows.movedRow(was, rows.ofSnapshot({ elements: [page, el, ...side] }), el, me), '');
  assert.strictEqual(rows.movedRow(was, rows.ofSnapshot({ elements: [page, el, ...side, text('Salt', 400, 402)] }), el, me), 'salt', 'the page itself has moved'); assert.strictEqual(rows.movedRow(was, rows.ofSnapshot({ elements: [el, ...side] }), el, me), 'favorites, ai assistants', 'no page: as before');
  // What told the row apart may stand outside the page: it is still there, so nothing has moved.
  assert.strictEqual(rows.movedRow({ words: ['favorites'], tol: 18 }, rows.ofSnapshot({ elements: [page, el, ...side, text('Edit', 400, 402)] }), el, me), '');
});

test('rows: what stands in another window behind, at the same height, is no neighbour; the window the control stands in is asked', () => {
  const rows = require('../src/rows'); const at = (label, x, y, windowIndex, kind = 'text', w = 60, h = 16) => ({ kind, label, windowIndex, center: { x, y }, frame: { x: x - w / 2, y: y - h / 2, w, h } });
  const el = { kind: 'button', label: '?', frame: { x: 640, y: 340, w: 120, h: 120 } }; const me = { name: 'button ', y: 400 }; const was = { words: ['pepper'], tol: 18 };
  const front = [at('Test row', 700, 450, 1, 'web area', 800, 700), at('?', 700, 400, 1, 'button', 120, 120)]; const behind = [at('Recently Viewed', 600, 402, 2), at('Safari Extensions', 800, 398, 2)];
  const moved = (elements, f = 1) => rows.movedRow(was, rows.ofWindow({ elements }, el, f), el, me);
  assert.strictEqual(moved([...front, ...behind]), ''); assert.strictEqual(moved([...behind, ...front]), ''); assert.strictEqual(moved([...front, ...behind, at('Salt', 500, 402, 1)]), 'salt', 'its own window has moved');
  // The same control in both windows: the one in front counts. Not found at all, or a list without windows: everything counts, as before.
  assert.strictEqual(moved([...front, ...behind, at('?', 700, 400, 2, 'button', 120, 120)]), ''); assert.strictEqual(moved([...front, ...behind, at('?', 700, 400, 2, 'button', 120, 120)], 2), 'recently viewed, safari extensions');
  assert.strictEqual(moved([at('Salt', 500, 402, 2)]), 'salt'); assert.strictEqual(moved([{ ...at('Salt', 500, 402), windowIndex: undefined }]), 'salt');
});
