'use strict';
require('./helpers/seal');
/** A long bent area with a thing on it, a track, a slot, a road, the free way between walls: told by its middle line, as a drag is written. */
const test = require('node:test'); const assert = require('node:assert');
const wayOf = (...o) => require('../src/ways').wayOf(...o); const { screenWords } = require('../src/screen-words'); const { createScreenStream } = require('../src/screen-stream');

/** The rows of an area as the helper sends them: `on(x, y)` says what belongs to it. */
function rowsOf(on, { x0 = 0, y0 = 0, x1 = 900, y1 = 700, step = 3, color = [255, 255, 255] } = {}) {
  let a = 1e9; let b = -1; let c = 1e9; let d = -1; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (on(x, y)) { a = Math.min(a, x); b = Math.max(b, x); c = Math.min(c, y); d = Math.max(d, y); }
  const rows = []; for (let y = c; y <= d; y += step) { const r = []; let was = false; for (let x = a; x <= b + 1; x++) { const v = x <= b && on(x, y); if (v !== was) { r.push(x); was = v; } } rows.push(r); } return { x: a, y: c, w: b - a + 1, h: d - c + 1, step, rows, color };
}
const off = (way) => (x, y) => { let d = 1e9; for (let i = 1; i < way.length; i++) { const [a, c] = way[i - 1]; const [e, f] = way[i]; const l = (e - a) ** 2 + (f - c) ** 2; const u = Math.max(0, Math.min(1, ((x - a) * (e - a) + (y - c) * (f - c)) / l)); d = Math.min(d, Math.hypot(x - a - u * (e - a), y - c - u * (f - c))); } return d; };
/** How far the told line leaves the true middle at its worst. */
const worst = (path, way) => { const f = off(way); let m = 0; for (let i = 1; i < path.length; i++) for (let j = 0; j <= 40; j++) m = Math.max(m, f(path[i - 1][0] + (path[i][0] - path[i - 1][0]) * j / 40, path[i - 1][1] + (path[i][1] - path[i - 1][1]) * j / 40)); return m; };

test('ways: a bent band is told by its middle from end to end, with its corners and its width; also a slanting one', () => {
  for (const [way, wide] of [[[[80, 90], [640, 90], [640, 300]], 60], [[[80, 90], [640, 90], [640, 250], [180, 250], [180, 420], [500, 420]], 44], [[[120, 100], [300, 320], [620, 380], [700, 600]], 36], [[[100, 100], [100, 500], [300, 500], [300, 100], [500, 100], [500, 500]], 28]]) {
    const f = off(way); const w = wayOf(rowsOf((x, y) => f(x, y) <= wide / 2)); assert.ok(w, JSON.stringify(way)); assert.ok(worst(w.path, way) <= wide * 0.2, `${worst(w.path, way)} of ${wide}: ${JSON.stringify(w.path)}`); assert.ok(Math.abs(w.width - wide) <= 6, `${w.width} for ${wide}`);
    assert.strictEqual(w.path.length, way.length); assert.deepStrictEqual(w.sides, []); const ends = [w.path[0], w.path[w.path.length - 1]]; for (const [i, p] of [way[0], way[way.length - 1]].entries()) assert.ok(Math.min(...ends.map((q) => Math.hypot(q[0] - p[0], q[1] - p[1]))) <= wide * 0.6, `end ${i}`);
  }
});
test('ways: where another way leaves it, that one is told as well; a hall, a box, a ring of a window and scattered bits are none', () => {
  const t = (x, y) => (y >= 80 && y <= 120 && x >= 60 && x <= 700) || (x >= 380 && x <= 420 && y >= 100 && y <= 400); const w = wayOf(rowsOf(t)); assert.ok(w); assert.strictEqual(w.sides.length, 1); assert.ok(w.path.length === 2 || w.path.length === 3);
  assert.strictEqual(wayOf(rowsOf((x, y) => x > 50 && x < 600 && y > 50 && y < 450)), null, 'a box'); assert.strictEqual(wayOf(rowsOf((x, y) => (x > 50 && x < 400 && y > 50 && y < 300) || (x > 300 && x < 700 && y > 250 && y < 600))), null, 'two halls'); assert.strictEqual(wayOf(null), null); assert.strictEqual(wayOf({ x: 0, y: 0, w: 5, h: 5, step: 3, rows: [[0, 5]] }), null);
  assert.strictEqual(wayOf(rowsOf((x, y) => (x > 50 && x < 600 && y > 50 && y < 450) && !(x > 70 && x < 580 && y > 70 && y < 430))), null, 'a frame around something holds what is in it');
});

const FRAME = { originX: 0, originY: 0, scale: 0.5, width: 640, height: 416 }; const WAY = [[120, 150], [700, 150], [700, 330], [260, 330], [260, 520], [560, 520]];
const el = (kind, label, x, y, w, h) => ({ kind, label, value: '', frame: { x, y, w, h }, center: { x: x + w / 2, y: y + h / 2 }, windowIndex: 1, enabled: true });
function view({ ball = [120, 150], things = true, image = true } = {}) {
  const f = off(WAY); const on = (x, y) => f(x, y) <= 28 && !(things && Math.hypot(x - ball[0], y - ball[1]) < 15) && !(things && Math.abs(x - 560) <= 24 && Math.abs(y - 520) <= 24);
  const shapes = things ? [{ x: ball[0] - 15, y: ball[1] - 15, w: 30, h: 30, fill: 0.78, color: [28, 95, 212] }, { x: 536, y: 496, w: 48, h: 48, fill: 1, color: [42, 154, 58] }] : [];
  return screenWords({ frame: FRAME, bands: [rowsOf(on)], shapes, snapshot: { app: { name: 'Draw' }, focusedWindow: 'Plan', windowFrame: { x: 20, y: 20, w: 900, h: 700 }, secureFrames: [], elements: [el('text', 'Move the piece', 300, 40, 200, 20), ...(image ? [el('image', '', ball[0] - 15, ball[1] - 15, 30, 30)] : [])] } });
}
test('ways: the screen in words says where a thing without a name can go, from the thing to what lies at the other end, and nothing where only the ground of a window bends', () => {
  const v = view(); const l = v.text.split('\n').find((x) => / way, /.test(x)); const m = /^white way, (\d+) wide, its middle: 60,75 \(blue round\)((?: > \d+,\d+)+) \(green box\)$/.exec(l); assert.ok(m, l); assert.ok(Math.abs(m[1] - 28) <= 3);
  const p = m[2].split(' > ').slice(1).map((q) => q.split(',').map(Number)); assert.strictEqual(p.length, 5); WAY.slice(1).forEach(([x, y], i) => assert.ok(Math.hypot(p[i][0] - x / 2, p[i][1] - y / 2) <= 4, `${p[i]} for ${x / 2},${y / 2}`)); assert.ok(!/ way, /.test(view({ things: false }).text));
});
test('shapes: a piece of a drawing that can be clicked but has no name is told; an image that holds more than that one shape stays the image', () => {
  assert.match(view().text, /blue round 30x30 60,75/); const big = screenWords({ frame: FRAME, shapes: [{ x: 200, y: 200, w: 60, h: 60, fill: 1, color: [28, 95, 212] }], snapshot: { app: { name: 'Draw' }, windowFrame: { x: 20, y: 20, w: 900, h: 700 }, secureFrames: [], elements: [el('image', '', 180, 180, 160, 120)] } }); assert.ok(!/blue box/.test(big.text), 'a patch in a photo is no thing of its own');
  const named = screenWords({ frame: FRAME, shapes: [{ x: 200, y: 200, w: 30, h: 30, fill: 0.78, color: [28, 95, 212] }], snapshot: { app: { name: 'Draw' }, windowFrame: { x: 20, y: 20, w: 900, h: 700 }, secureFrames: [], elements: [el('image', 'Home', 200, 200, 30, 30)] } }); assert.ok(!/blue round/.test(named.text), 'what has a name is told by it');
});
test('ways: a point more or less in the next picture is the same way and is not told again', () => {
  const s = createScreenStream(); s.next(view()); const a = view({ ball: [121, 151] }); assert.match(s.next(a).text, /nothing is different/); const b = s.next(view({ ball: [420, 150] })); assert.match(b.text, /blue round 30x30 210,75/);
});

/** A board with one loose piece on it. `goes(o)` says where the piece lies after a drag; `asks`: another page comes up. */
async function board(goes, steps, { more = [], page = null } = {}) {
  const { ui, T } = require('./helpers/screen'); let at = [200, 300]; let now = false; const box = (x, y, color = [28, 95, 212]) => ({ x: x - 30, y: y - 20, w: 60, h: 40, fill: 1, color });
  const s = ui({ inWords: true, controls: () => (now ? [T(page, 400, 100, 300)] : [T('Plan of the week', 400, 100, 300)]), ocr: () => [], agentOptions: {} });
  s.native.shapes = async () => ({ ok: true, shapes: [box(...at), ...more.map((p) => box(...p))] }); s.native.drag = async (o) => { const to = goes(o); if (to === 'page') now = true; else at = to; s.changed(); return { ok: true }; };
  await s.tools.call('swoopdive_start', { task: 'Move the blue piece to the right' }); const r = []; for (const a of steps) r.push((await s.tools.call('swoopdive_steps', { steps: [a] })).screen); await s.tools.close(); return r;
}
const PULL = { action: 'drag', x: 200, y: 300, x2: 700, y2: 300 };
test('drag: a thing that went back to where it was, or stopped before it was there, is said so; one that arrived, another page and a second one of its kind are not', async () => {
  const [back] = await board(() => [200, 300], [PULL]); assert.match(back, /The blue box that was dragged is at 200,300 again, where it was before: it did not stay at 700,300\. It met something on its way/);
  const [short] = await board(() => [450, 300], [PULL]); assert.match(short, /The blue box that was dragged stands at 450,300 now, not at 700,300\./);
  const [there] = await board((o) => [o.x2, o.y2], [PULL]); assert.doesNotMatch(there, /that was dragged/); const [page] = await board(() => 'page', [PULL], { page: 'Thank you for your order' }); assert.doesNotMatch(page, /that was dragged/);
  const [two] = await board(() => [450, 300], [PULL], { more: [[200, 500]] }); assert.match(two, /stands at 450,300 now/, 'the other blue one has not moved and is not taken for it');
});

/** One area and the things without a name on it, as the helper sends them, told in words. */
const told = (on, shapes, color = [255, 255, 255]) => screenWords({ frame: FRAME, bands: [rowsOf(on, { color })], shapes, snapshot: { app: { name: 'Draw' }, focusedWindow: 'Plan', windowFrame: { x: 0, y: 0, w: 900, h: 700 }, secureFrames: [], elements: [el('text', 'Plan', 300, 5, 200, 20)] } }).text; const dot = (x, y, w, color = [28, 95, 212]) => ({ x: x - w / 2, y: y - w / 2, w, h: w, fill: 0.78, color });
test('ways: in a drawing, on a map and at a slider none is told where nothing can go along it; a knob in a bent slot and a train on a curved track have one', () => {
  const line = off([[100, 500], [260, 200], [420, 430], [640, 180]]); const stroke = (wide) => (x, y) => line(x, y) <= wide / 2;
  assert.doesNotMatch(told(stroke(30), [dot(100, 500, 8), dot(640, 180, 8)], [20, 20, 20]), / way, /, 'the marks of a chosen stroke'); assert.doesNotMatch(told(stroke(30), [dot(700, 600, 26)], [20, 20, 20]), / way, /, 'a colour of the palette beside it');
  const street = (x, y) => (y > 60 && y < 650 && [120, 260, 400, 540, 680, 800].some((q) => Math.abs(x - q) <= 9)) || (x > 100 && x < 820 && [100, 220, 340, 460, 580].some((q) => Math.abs(y - q) <= 9)); assert.doesNotMatch(told(street, [dot(260, 220, 34, [217, 32, 32])]), / way, /, 'a pin on a map'); assert.doesNotMatch(told(street, [dot(260, 220, 16)]), / way, /, 'the place where somebody stands, among all the streets');
  assert.doesNotMatch(told((x, y) => Math.abs(y - 300) <= 3 && x > 100 && x < 700, [dot(400, 300, 20)], [180, 180, 180]), / way, /, 'the track of a slider is thinner than its knob');
  assert.match(told((x, y) => off([[200, 150], [200, 450], [500, 450]])(x, y) <= 14, [dot(200, 150, 24)], [70, 70, 70]), /dark gray way, 1\d wide, its middle: 100,75 \(blue round\)/, 'a gear lever'); assert.match(told(stroke(34), [dot(260, 200, 28)], [138, 90, 43]), /brown way, /, 'a train on its track');
});
