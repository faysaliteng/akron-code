'use strict'; require('./helpers/seal');
// A board with one empty place: the AI says the order, the hands find the way and make every move with a real click that is looked after.
const test = require('node:test'); const assert = require('node:assert'); const { readRows, sayRows, boardOf, wayTo, alike } = require('../src/board'); const { readLine } = require('../src/hand-lines'); const { unpack } = require('../src/packed'); const { createNoticed } = require('../src/noticed'); const W = require('./helpers/world'); const { B, T, sleep } = W; const k = W();
const rnd = (seed) => { let a = seed >>> 0; return (n) => { a = (Math.imul(a, 1103515245) + 12345) >>> 0; return Math.floor((a / 4294967296) * n); }; };
const move = (rows, [r, c]) => { const s = rows.map((q) => q.slice()); const z = s.findIndex((q) => q.includes('')); const e = s[z].indexOf(''); assert.strictEqual(Math.abs(z - r) + Math.abs(e - c), 1, 'only a neighbour of the empty place'); s[z][e] = s[r][c]; s[r][c] = ''; return s; };
function mixed(rows, r, n = 400) { let s = rows; for (let i = 0; i < n; i++) { const z = s.findIndex((q) => q.includes('')); const e = s[z].indexOf(''); const near = [[z - 1, e], [z + 1, e], [z, e - 1], [z, e + 1]].filter(([y, x]) => s[y] && s[y][x] !== undefined); s = move(s, near[r(near.length)]); } return s; }
const board = (R, C, name) => Array.from({ length: R }, (_, y) => Array.from({ length: C }, (_x, x) => (y === R - 1 && x === C - 1 ? '' : name(y * C + x))));

test('from any order to any other that can be reached, on boards from 2x3 to 5x5, with letters, words and names that come twice', () => {
  const r = rnd(5); const names = [(i) => String.fromCharCode(65 + i), (i) => `Photo ${i * 7 + 3}`, (i) => 'ABBA CODE ABBA NOON'.replace(/ /g, '')[i] || `z${i}`];
  for (let y = 2; y <= 5; y++) for (let x = 2; x <= 5; x++) for (const name of names) { if (y * x < 6) continue; const a = mixed(board(y, x, name), r); const b = mixed(board(y, x, name), r); const way = wayTo(a, b); assert.ok(way, `${y}x${x}: ${sayRows(a)} > ${sayRows(b)}`); let s = a; for (const q of way) s = move(s, q); assert.ok(alike(s, b)); }
  assert.deepStrictEqual(wayTo([['a', 'b'], ['c', '']], [['a', 'b'], ['', 'c']]), [[1, 0]]); assert.deepStrictEqual(wayTo([['a', 'b'], ['c', '']], [['a', 'b'], ['c', '']]), []);
  assert.strictEqual(wayTo([['a', 'b', 'c'], ['d', 'e', '']], [['b', 'a', 'c'], ['d', 'e', '']]), null, 'two changed places: no way leads there, and that is known at once'); assert.strictEqual(wayTo([['a', 'b'], ['c', '']], [['a', 'x'], ['c', '']]), null);
});
test('a board is seen by its places alone, and what only looks a little like one is none', () => {
  const at = (rows, w = 60, h = 40, pitch = 70) => rows.flatMap((q, y) => q.map((name, x) => ({ name, x: 100 + x * pitch, y: 100 + y * (h + 10), w, h }))).filter((i) => i.name); const rows = [['Sun', 'Moon', 'Red star'], ['Fog', '', 'Ice']];
  assert.deepStrictEqual(boardOf([...at(rows), { name: 'Help', x: 500, y: 20, w: 90, h: 24 }]).rows, rows); assert.strictEqual(boardOf(at([['a', 'b', 'c'], ['d', 'e', 'f']])), null, 'no empty place'); assert.strictEqual(boardOf(at([['a', '', 'c'], ['d', '', 'f'], ['g', 'h', 'i']])), null, 'two of them');
  assert.strictEqual(boardOf(at(rows, 60, 40, 160)), null, 'far apart: a form or a toolbar'); assert.strictEqual(boardOf([1, 2, 3, 4, 5, 6, 7].map((i) => ({ name: `t${i}`, x: i * 70, y: 100, w: 60, h: 24 }))), null, 'a row of tabs');
});
test('the line is read however the rows are parted, also as a call or as JSON', () => {
  const want = [{ action: 'arrange', now: [['Sun', ''], ['Fog', 'Red star']], wanted: [['Fog', 'Sun'], ['Red star', '']] }]; const D = '｜｜DSML｜｜';
  for (const t of ['arrange Sun | _ / Fog | Red star > Fog | Sun / Red star | _', 'arrange Sun, _ / Fog, Red star -> Fog, Sun / Red star, _', '{"action":"arrange","from":"Sun | _ / Fog | Red star","to":"Fog | Sun / Red star | _"}', '{"action":"arrange","now":"Sun | empty / Fog | Red star","wanted":"Fog | Sun / Red star | empty"}']) assert.deepStrictEqual(readLine(unpack(t, true).text).steps, want, t);
  for (const o of [{ now: 'Sun | _ / Fog | Red star', wanted: 'Fog | Sun / Red star | _' }, { board: 'Sun | _ / Fog | Red star', goal: 'Fog | Sun / Red star | _' }, { from: 'Sun | _ / Fog | Red star', to: 'Fog | Sun / Red star | _' }]) { const t = `<${D} calls>\n<${D} invoke name="arrange">\n${Object.entries(o).map(([a, b]) => `<${D} parameter name="${a}" string="true">${b}</${D} parameter>`).join('\n')}\n</${D} invoke>\n</${D} calls>`; assert.deepStrictEqual(readLine(unpack(t, true).text.trim()).steps, want, t); }
  assert.deepStrictEqual(readLine('arrange Fog | Sun / Red star | _').steps, [{ action: 'arrange', now: [], wanted: want[0].wanted }], 'one order alone is the one that is wanted');
  assert.strictEqual(readLine('arrange a b / c d > d c / b a'), null, 'no empty place'); assert.strictEqual(readLine('arrange the chairs in a row'), null); assert.deepStrictEqual(readRows('a b _ c'), [['a', 'b', '', 'c']]);
});
/** A board of buttons in the made-up window. `stuck`: clicks do nothing; `then`: what the page shows when it is done. */
function puzzle(rows, goal, { stuck = false, late = 0, then = null, trick = null } = {}) {
  const g = { rows, clicks: 0, over: false }; const place = (r, c) => [140 + c * 100, 160 + r * 34]; const draw = () => [T('Bring them into order', 300, 60), T('Only a neighbour can go', 300, 80), B('Help', 700, 460), ...g.rows.flatMap((q, r) => q.map((n, c) => (n ? B(n, ...place(r, c)) : null))).filter(Boolean)]; const w = k.screen(draw());
  w.onDid = (kind, hit) => { if (kind !== 'click' || !hit || hit.label === 'Help' || g.over) return; g.clicks++; if (stuck) return; const r = g.rows.findIndex((q) => q.includes(hit.label)); const c = g.rows[r].indexOf(hit.label); const z = g.rows.findIndex((q) => q.includes('')); const e = g.rows[z].indexOf(''); if (Math.abs(z - r) + Math.abs(e - c) !== 1) return; const go = () => { g.rows = trick && g.clicks === 2 ? trick : move(g.rows, [r, c]); if (alike(g.rows, goal) && then) { g.over = true; w.set(then); } else w.set(draw()); }; if (late) setTimeout(go, late); else go(); };
  return { w, g };
}
const run = async (o, answers) => { const f = k.claude(answers); const d = k.claudeDriver(f, o.w.tools); const r = await d.run({ task: 'bring them into order', model: 'opus' }); if (o.w.tools.stop) await o.w.tools.stop(); await sleep(10); return { r, f }; };
const A = [['Fog', 'Sun', 'Ice'], ['Oak', '', 'Elm']]; const Z = [['Fog', 'Sun', 'Ice'], ['Oak', 'Elm', '']];
test('the AI hears how they stand and writes one line; every move is a click on a neighbour of the empty place', async () => {
  const goal = mixed(Z, rnd(9), 60); const o = puzzle(A, goal, { late: 30, then: [T('Well done', 300, 60), T('That was all of it', 300, 80), B('Again', 700, 460)] }); const { f } = await run(o, [(q) => { assert.ok(q.includes('_ is the one empty place: Fog Sun Ice / Oak _ Elm\n'), q); return `arrange Fog Sun Ice / Oak _ Elm > ${sayRows(goal)}\n`; }, 'stop | that is all\n', 'stop | that is all\n']);
  assert.ok(o.g.over, sayRows(o.g.rows)); assert.strictEqual(o.g.clicks, wayTo(A, goal).length, 'the shortest way and no click more'); assert.match(f.asked[1], /all \d+ clicks of the way were made|they stand in that order now/); assert.ok(!f.asked[1].includes('the one empty place'), 'it is told once');
});
test('it says why, and clicks no further: nothing moves, somebody else moved them, no way, nothing of the kind', async () => {
  let o = puzzle(A, Z, { stuck: true }); let x = await run(o, ['arrange Fog Sun Ice / Oak _ Elm > Fog Sun Ice / Oak Elm _\n', 'stop | that is all\n', 'stop | that is all\n']); assert.match(x.f.asked[1], /a click on “Elm”, which stands beside the empty place, moves nothing/); assert.strictEqual(o.g.clicks, 2);
  o = puzzle(A, [['', 'Fog', 'Sun'], ['Oak', 'Elm', 'Ice']], { trick: [['Elm', 'Sun', 'Ice'], ['Oak', '', 'Fog']] }); x = await run(o, ['arrange Fog Sun Ice / Oak _ Elm > _ Fog Sun / Oak Elm Ice\n', 'stop | that is all\n', 'stop | that is all\n']); assert.match(x.f.asked[1], /another way than these clicks can have made it, so nothing more was clicked/); assert.strictEqual(o.g.clicks, 2);
  o = puzzle(A, Z); x = await run(o, ['arrange Fog Sun Ice / Oak _ Elm > Sun Fog Ice / Oak _ Elm\n', 'arrange Fog Sun Ice / Oak _ Elm > Fog Sun Ice / Oak _ Elm\n', 'arrange a b / c _ > a b / _ c\n', 'stop | that is all\n', 'stop | that is all\n']);
  assert.match(x.f.asked[1], /cannot be reached/); assert.match(x.f.asked[2], /stand in that order already/); assert.match(x.f.asked[3], /“fog”, “sun”, .* are missing in it, “a”, “b”, “c” are not on the board/i); assert.strictEqual(o.g.clicks, 0);
});
test('an order with a piece missing, twice or in another shape is told before the first click', async () => {
  const o = puzzle(A, Z); const x = await run(o, ['arrange Fog Sun Ice / Oak _ > Fog Sun / Ice _ Oak\n', 'arrange Fog Sun Ice / Oak _ Elm > Fog Sun Sun / Oak Elm _\n', 'arrange Fog Sun Ice / Oak _ Elm > Fog Sun Ice Oak / Elm _\n', 'stop | that is all\n', 'stop | that is all\n']);
  assert.match(x.f.asked[1], /nothing was clicked: the order wanted does not fit, “elm” is missing in it\. They stand Fog Sun Ice \/ Oak _ Elm now/i); assert.match(x.f.asked[2], /“ice” is missing in it, “sun” stands in it too often/i); assert.match(x.f.asked[3], /they stand Fog Sun Ice \/ Oak Elm _/); assert.strictEqual(o.g.clicks, 1, 'only the last one was an order of all of them');
});
test('a board is told once, a new one again; photos in rows with the last place free are none', () => {
  const n = createNoticed(); assert.strictEqual(n.board('IMG1 IMG2 IMG3 / IMG4 IMG5 _'), ''); assert.match(n.board('a _ / c b'), /arrange a _ \/ c b > <all of them/); assert.strictEqual(n.board('a b / _ c'), ''); assert.strictEqual(n.board('a b / c _'), ''); assert.strictEqual(n.board('a _ / c b'), '');
  assert.strictEqual(n.board('d b / c _'), ''); assert.ok(n.board('d b / _ c'), 'it moved'); assert.strictEqual(n.board(''), ''); assert.ok(n.board('d b / _ c'), 'it was gone');
});
test('a long table costs next to nothing', () => {
  const l = Array.from({ length: 2000 }, (_, i) => ({ name: `c${i}`, kind: 'cell', x: (i % 20) * 90, y: Math.floor(i / 20) * 24, w: 88, h: 22 })); const t0 = process.hrtime.bigint(); for (let i = 0; i < 20; i++) assert.strictEqual(boardOf(l), null); assert.ok(Number(process.hrtime.bigint() - t0) / 1e6 / 20 < 25);
});
