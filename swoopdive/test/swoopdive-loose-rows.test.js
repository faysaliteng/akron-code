'use strict'; require('./helpers/seal');
// A simple table in Edge on Windows: its cells lie loose in the page, no row is named, and what is scrolled out of sight has words but no place.
const test = require('node:test'); const assert = require('node:assert'); const { buildSnapshot } = require('../src/ax-snapshot'); const { screenWords } = require('../src/screen-words');

/** `rows` of cells as Edge gives them; those before `from` and after `to` are out of sight. */
const page = (rows, { from = 0, to = rows.length - 1, role = 'AXGroup', actions = [], cols = [100, 200, 350, 500], more = [] } = {}) => {
  const nodes = [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'Stock', x: 0, y: 0, w: 1000, h: 800 }, { i: 1, p: 0, d: 1, role: 'AXWebArea', nativeRole: 'Document', title: 'Stock', x: 0, y: 80, w: 1000, h: 720, actions: ['Press'] }]; let i = 2; const texts = [];
  rows.forEach((r, k) => r.forEach((t, c) => { const seen = k >= from && k <= to; const place = seen ? { x: cols[c], y: 200 + (k - from) * 26, w: 90, h: 24 } : {}; nodes.push({ i, p: 1, d: 2, role, title: t, actions, ...place }); if (seen) texts.push({ p: i, d: 3, role: 'AXStaticText', title: t, x: cols[c] + 1, y: 201 + (k - from) * 26, w: 8 * t.length + 4, h: 22 }); i++; }));
  for (const t of [...texts, ...more]) nodes.push({ i: i++, actions: [], ...t }); return nodes;
};
const words = (nodes) => { const snapshot = buildSnapshot({ snap: 1, nodes, app: { name: 'Edge', pid: 1 }, focusedWindow: 'Stock' }, { maxElements: 300 }); return screenWords({ snapshot, lines: null, frame: { x: 0, y: 0, w: 1000, h: 800, width: 1000, height: 800, pixelWidth: 1000, pixelHeight: 800 }, browser: true }); };
const STOCK = [['1', 'Al', 'Rome', '4'], ['11', 'Alan', 'Rome', '44'], ['12', 'Mia', 'Graz', '12'], ['13', 'Leo', 'Bonn', '30'], ['14', 'Ida', 'Pisa', '14'], ['15', 'Kai', 'Metz', '15'], ['16', 'Una', 'Una', '9']];

test('rows: cells that lie loose in a page are told as the rows of their table', () => {
  const w = words(page(STOCK)); assert.match(w.text, /^row: 12 \| Mia \| Graz \| 12 \d+,\d+$/m); assert.strictEqual((w.text.match(/^row: /gm) || []).length, STOCK.length); assert.doesNotMatch(w.text, /^"Mia" text/m); assert.deepStrictEqual(w.far, []);
});

test('rows: what of a table is out of sight is told row by row, in its order, above and below; no row is lost beside a longer one', () => {
  const w = words(page(STOCK, { from: 2, to: 4 })); assert.strictEqual((w.text.match(/^row: /gm) || []).length, 3);
  assert.deepStrictEqual(w.far, [{ down: false, line: '1 | Al | Rome | 4' }, { down: false, line: '11 | Alan | Rome | 44' }, { down: true, line: '15 | Kai | Metz | 15' }, { down: true, line: '16 | Una | Una | 9' }]);
});

test('rows: what is no table stays as it was: two lines, cells to press, columns that do not agree', () => {
  assert.doesNotMatch(words(page(STOCK.slice(0, 2))).text, /^row: /m, 'two lines are none');
  assert.doesNotMatch(words(page(STOCK, { actions: ['Press'] })).text, /^row: /m, 'a calendar or a board: each cell keeps its own place');
  const crooked = page(STOCK); crooked.filter((n) => n.p === 1).forEach((n, k) => { n.x += (Math.floor(k / 4) % 2) * 40; }); assert.doesNotMatch(words(crooked).text, /^row: /m, 'columns that do not lie below each other');
});
