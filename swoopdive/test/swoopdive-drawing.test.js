'use strict';
require('./helpers/seal');
// Drawing on top of the screen: the line of the AI, the strokes it becomes, the sign that shows them, and the hands that only pass them on.
const test = require('node:test'); const assert = require('node:assert/strict'); const { EventEmitter } = require('node:events'); const { PassThrough } = require('node:stream');
const { readDraw, strokes, wipes, dashes, smooth } = require('../src/drawing'); const { createBadge, createSign } = require('../src/badge'); const { readLine } = (() => { const m = require('../src/hand-lines'); return { readLine: m.readLine || m.lineOf || m.parseLine }; })();

test('the line says what is drawn, where, in which color and with which words; anything else is no drawing', () => {
  assert.deepEqual(readDraw('arrow 300 200 > 500 320 | Click here'), { points: [[300, 200], [500, 320]], kind: 'arrow', text: 'Click here' });
  assert.deepEqual(readDraw('a red dashed box 1,2 -> 30,40'), { points: [[1, 2], [30, 40]], color: 'red', dashed: true, kind: 'box' });
  assert.deepEqual(readDraw('circle "Save as…"'), { points: [], kind: 'circle', name: 'Save as…' }); assert.equal(readDraw('circle 511 413 r 60').r, 60);
  assert.deepEqual(readDraw('arrow 10 20 > Save | here'), { points: [[10, 20]], kind: 'arrow', name: 'Save', text: 'here' }); assert.deepEqual(readDraw('clear the drawing'), { kind: 'clear' });
  for (const t of ['circle', 'text 5 5', 'line 1 2', 'a house in Paint', 'circle in Paint', '', 'your own conclusions']) assert.equal(readDraw(t), null, t);
});
test('an arrow to a thing ends at its edge, a circle goes round it, dashes are cut, a curve goes through its points', () => {
  const rect = { x: 500, y: 300, w: 100, h: 40 }; const [shaft, head] = strokes(readDraw('arrow Save'), [], rect); const [a, b] = shaft.l[0]; assert.ok(b[0] <= 500 && b[0] >= 485 || b[1] <= 300 && b[1] >= 285, JSON.stringify(b)); assert.ok(Math.hypot(a[0] - b[0], a[1] - b[1]) > 60); assert.deepEqual(head.l[0][1], b);
  const [ring] = strokes(readDraw('circle Save'), [], rect); const xs = ring.l[0].map((p) => p[0]); const ys = ring.l[0].map((p) => p[1]); assert.ok(Math.min(...xs) < 500 && Math.max(...xs) > 600 && Math.min(...ys) < 300 && Math.max(...ys) > 340);
  assert.equal(dashes([[0, 0], [100, 0]], 10, 10).length, 5); const c = smooth([[0, 0], [50, 40], [100, 0]]); assert.ok(c.some((p) => p[0] === 50 && p[1] === 40) && c.length > 10);
  assert.equal(strokes(readDraw('text 5 6 | one two'), [[5, 6]], null, 2)[0].a, 'l'); assert.equal(strokes(readDraw('arrow 0 0 > 90 0'), [[0, 0], [90, 0]], null, 1.5)[0].w, 6);
});
/** A helper that is made up: what it is told is kept. */
function made() { const said = []; const c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.kill = () => {}; c.stdin.on('data', (d) => { for (const l of String(d).split('\n').filter(Boolean)) said.push(JSON.parse(l)); }); setImmediate(() => c.stdout.write('{"evt":"ready","pid":7,"ui":2}\n')); return { c, said }; }
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
test('the sign draws what is new and keeps the rest; after the job the sign goes and the drawing stays until it is wiped', async () => {
  const m = made(); const b = createBadge({ binPath: 'x', spawnFn: () => m.c }); const { hud } = createSign(b); b.show('note'); await b.ready();
  assert.equal(hud.draw(readDraw('box 1 1 > 50 50'), [[1, 1], [50, 50]]), true); hud.draw(readDraw('arrow 1 1 > 90 90 | hi'), [[1, 1], [90, 90]]); await wait(20);
  const d = m.said.filter((x) => x.draw); assert.deepEqual(d.map((x) => [x.draw.length, x.fresh]), [[1, 0], [4, 1]]); assert.equal(d[0].draw[0].w, 8, 'as large as a point is there'); assert.deepEqual(hud.drawn(), ['box', 'arrow | hi']);
  b.done(20); await wait(60); assert.deepEqual(m.said.slice(-1), [{ sign: false }]); assert.equal(b.drawn().length, 2); b.draw(null); await wait(10); assert.deepEqual(m.said.slice(-1), [{ draw: [], fresh: 0 }]); assert.deepEqual(b.drawn(), []); b.hide();
});
test('a job draws over a thing by its name, draws at places of its picture, and scrolling takes the drawing away', async () => {
  const { computer } = require('./helpers/computer'); const drawn = []; const hud = { draw: (d, pts, rect) => { if (!d) drawn.push('wiped'); else drawn.push([d.kind, pts, rect && rect.w > 0]); return true; }, drawn: () => (drawn.length && drawn[drawn.length - 1] !== 'wiped' ? ['x'] : []) };
  const pc = await computer({ controls: [{ kind: 'button', label: 'Save', x: 200, y: 100, w: 80, h: 30 }], deps: { hud } }); await pc.begin('show me where I save');
  const a = await pc.do('draw', { shape: 'circle', name: 'Save' }); assert.equal(a.ok, true, JSON.stringify(a)); const b = await pc.do('draw', { shape: 'arrow', path: [[10, 10], [100, 60]], text: 'here' }); assert.equal(b.ok, true, JSON.stringify(b));
  assert.deepEqual(drawn.map((x) => [x[0], x[1].length, !!x[2]]), [['circle', 0, true], ['arrow', 2, false]]); const c = await pc.do('draw', { shape: 'arrow', path: [[-5, 10], [100, 60]] }); assert.equal(c.ok, false);
  await pc.do('scroll', { x: 100, y: 100, dx: 0, dy: 5 }); assert.equal(drawn[drawn.length - 1], 'wiped');
});
test('“clear the drawing” needs no AI, and nothing else is taken for it', () => {
  for (const t of ['clear the drawing', 'Remove your arrows please', 'clear the screen', 'ড্রইং মুছে দাও', 'lösch die Zeichnung']) assert.ok(wipes(t), t);
  for (const t of ['clear the cart', 'delete the drawing file', 'remove the arrow in the picture of Anna', 'draw an arrow', 'clear the browser history']) assert.ok(!wipes(t), t);
});
