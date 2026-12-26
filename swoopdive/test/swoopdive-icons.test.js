'use strict';
require('./helpers/seal');
/** What a button without a name looks like: the recogniser on drawings made here, what the AI is told of it, and that a guess only ever adds care. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const path = require('path');
const icons = require('../src/icons'); const gate = require('../src/gate'); const { screenWords, readScreen } = require('../src/screen-words'); const { createScreenStream, HOW } = require('../src/screen-stream'); const { createWinNative } = require('../src/native'); const { createMacNative } = require('../src/native-mac');
const { computer, button } = require('./helpers/computer'); const { ui, T } = require('./helpers/screen');

// ------------------------------------------------------------------ a made-up screen: lines and dots with soft edges, one point is one pixel
const LINES = { // in a square of 24, drawn for this test and for nothing else
  close: [[5, 5, 19, 19], [19, 5, 5, 19]], add: [[12, 4, 12, 20], [4, 12, 20, 12]], menu: [[3, 6, 21, 6], [3, 12, 21, 12], [3, 18, 21, 18]], 'chevron-down': [[5, 9, 12, 16], [12, 16, 19, 9]],
  search: [[15, 15, 21, 21], 'ring 10 10 6.5'], more: ['dot 5 12 2', 'dot 12 12 2', 'dot 19 12 2'], 'arrow-left': [[4, 12, 20, 12], [4, 12, 11, 5], [4, 12, 11, 19]],
  delete: [[4, 6, 20, 6], [9, 6, 9, 3], [9, 3, 15, 3], [15, 3, 15, 6], [6, 6, 7, 21], [7, 21, 17, 21], [17, 21, 18, 6], [10, 10, 10, 17], [14, 10, 14, 17]],
};
const CHECK = [[4, 4, 20, 4], [20, 4, 20, 20], [20, 20, 4, 20], [4, 20, 4, 4]]; const LETTER_A = [[6, 20, 12, 4], [12, 4, 18, 20], [8, 14, 16, 14]];
function screen(w = 640, h = 400, ground = [255, 255, 255]) {
  const px = Buffer.alloc(w * h * 3); for (let i = 0; i < w * h; i++) px.set(ground, i * 3); const s = { w, h, px, asked: [], marks: [], shapes: [] };
  const paint = (x0, y0, x1, y1, color, far) => { for (let y = Math.max(0, Math.floor(y0)); y < Math.min(h, y1); y++) for (let x = Math.max(0, Math.floor(x0)); x < Math.min(w, x1); x++) { const a = Math.max(0, Math.min(1, 0.5 - far(x + 0.5, y + 0.5))); if (a > 0) for (let c = 0; c < 3; c++) { const i = (y * w + x) * 3 + c; px[i] = Math.round(px[i] * (1 - a) + color[c] * a); } } };
  s.box = (x, y, bw, bh, color) => paint(x, y, x + bw, y + bh, color, () => -1);
  s.draw = (lines, cx, cy, size = 20, color = [40, 40, 40], thick = 2) => { const k = size / 24; const t = Math.max(0.6, thick * k / 2); paint(cx - size, cy - size, cx + size, cy + size, color, (x, y) => { let d = 99; const u = (x - cx) / k + 12; const v = (y - cy) / k + 12; for (const l of lines) { if (typeof l === 'string') { const [how, a, b, r] = l.split(' '); const e = Math.hypot(u - a, v - b); d = Math.min(d, how === 'dot' ? (e - r) * k : Math.abs(e - r) * k - t); } else { const [a, b, c, e] = l; const q = Math.max(0, Math.min(1, ((u - a) * (c - a) + (v - b) * (e - b)) / ((c - a) ** 2 + (e - b) ** 2))); d = Math.min(d, Math.hypot(u - a - q * (c - a), v - b - q * (e - b)) * k - t); } } return d; }); };
  /** What the helper of the computer answers to `shapes`. */
  s.native = { shapes: async (a = {}) => {
    if (!a.cuts) return { ok: true, shapes: s.shapes, ...(a.marks ? { marks: s.marks } : {}) }; s.asked.push(...a.cuts);
    return { ok: true, cuts: a.cuts.map((b) => { const x0 = Math.max(0, Math.round(b.x)); const y0 = Math.max(0, Math.round(b.y)); const x1 = Math.min(w, Math.round(b.x + b.w)); const y1 = Math.min(h, Math.round(b.y + b.h)); const k = Math.ceil(Math.max(x1 - x0, y1 - y0) / 64); if (k !== 1) return null; const cw = x1 - x0; const ch = y1 - y0; const out = Buffer.alloc(cw * ch * 3); for (let y = 0; y < ch; y++) px.copy(out, y * cw * 3, ((y0 + y) * w + x0) * 3, ((y0 + y) * w + x1) * 3); return { x: x0, y: y0, w: cw, h: ch, pw: cw, ph: ch, px: out.toString('base64') }; }) };
  } };
  return s;
}
const FRAME = { originX: 0, originY: 0, scale: 1, width: 640, height: 400 };
const el = (kind, label, x, y, w = 28, h = 28, more = {}) => ({ kind, label, value: '', center: { x, y }, frame: { x: x - w / 2, y: y - h / 2, w, h }, windowIndex: 1, enabled: true, ...more });
const snap = (elements, more = {}) => ({ app: { name: 'Shop' }, focusedWindow: 'Main', windowFrame: { x: 0, y: 0, w: 640, h: 400 }, secureFrames: [], elements, ...more });
const boxAt = (x, y, s) => ({ x: x - s / 2, y: y - s / 2, w: s, h: s });
const agentOf = (s, elements, more = {}, native = {}) => ({ see: async () => ({ snapshot: elements ? snap(elements, more) : null }), native: { ...s.native, ...native } });

test('icons: everyday drawings are recognised in several sizes, dark on light and light on dark, and what is no icon gets no name', async () => {
  let right = 0; let all = 0; const wrong = [];
  for (const [name, lines] of Object.entries(LINES)) for (const size of [16, 20, 26]) for (const [ground, color] of [[[255, 255, 255], [40, 40, 40]], [[32, 34, 38], [225, 225, 228]], [[30, 96, 200], [255, 255, 255]]]) {
    const s = screen(80, 80, ground); s.draw(lines, 40, 40, size, color); const [g] = await icons.nameIcons(s.native, [boxAt(40, 40, size + 10)], { ms: 1e6 }); all++; if (g && g.id === name) right++; else if (g) wrong.push(`${name} ${size}: ${g.id}`);
  }
  assert.deepStrictEqual(wrong, [], 'never another name'); assert.ok(right >= all * 0.8, `${right} of ${all}`);
  for (const [what, lines] of [['an empty box', CHECK], ['a letter', LETTER_A], ['a line', [[2, 12, 22, 12]]], ['nothing', []]]) for (const size of [16, 24]) { const s = screen(80, 80); s.draw(lines, 40, 40, size); assert.deepStrictEqual(await icons.nameIcons(s.native, [boxAt(40, 40, size + 8)], { ms: 1e6 }), [null], what); }
  const tile = screen(80, 80); tile.box(28, 28, 24, 24, [200, 30, 30]); assert.deepStrictEqual(await icons.nameIcons(tile.native, [boxAt(40, 40, 24)]), [null]);
});

test('icons: a button without a name is told with a guess that says that it is one; a name is never replaced', async () => {
  const s = screen(); s.draw(LINES.delete, 100, 60); s.draw(LINES.search, 200, 60); s.draw(LINES.close, 300, 60); s.draw(LINES.add, 400, 60); s.draw(CHECK, 500, 60); s.draw(LINES.menu, 100, 200);
  const l = [el('button', '', 100, 60), el('link', '', 200, 60), el('button', 'Dismiss', 300, 60), el('image', '', 400, 60), el('image', '', 500, 60), el('button', '\uE700', 100, 200)];
  const early = await readScreen({ agent: agentOf(s, l), frame: FRAME, before: new Set() }); assert.match(early.text, /^button 100,200/m, 'a sign of an icon font is no name, also before it is known what it looks like');
  let v = early; for (let i = 0; i < 8 && !/three lines/.test(v.text); i++) v = await readScreen({ agent: agentOf(s, l), frame: FRAME, before: new Set() }); // on a busy computer the rest has its turn in the next look
  assert.match(v.text, /^button 100,60 \(looks like a bin: delete\?\)$/m); assert.match(v.text, /^link 200,60 \(looks like a magnifier: search\?\)$/m); assert.match(v.text, /^"Dismiss" button 300,60$/m); assert.match(v.text, /^image 400,60 \(looks like a plus: add or new\?\)$/m); assert.match(v.text, /^button 100,200 \(looks like three lines: menu\?\)$/m, 'a sign of an icon font is no name');
  assert.doesNotMatch(v.text, /500,60/, 'a picture that says nothing is not told, as before'); assert.ok(!s.asked.some((c) => c.x < 300 && c.x + c.w > 300), 'what has a name is not looked at');
  assert.ok(![...v.all].some((i) => /looks|bin/.test(i)), 'the guess is not what a thing is known by');
});

test('icons: a second look says nothing new, and a guess that comes later is told as a change of the same button', async () => {
  const s = screen(); s.draw(LINES.delete, 100, 60); const l = [el('button', '', 100, 60), el('button', 'Save', 300, 60), el('button', 'Print', 400, 60), el('button', 'Open', 500, 60)]; const stream = createScreenStream(); const look = () => readScreen({ agent: agentOf(s, l), frame: FRAME, before: new Set() });
  assert.match(stream.next(await look()).text, /looks like a bin/); assert.match(stream.next(await look()).text, /nothing is different/);
  const other = createScreenStream(); const plain = screenWords({ frame: FRAME, snapshot: snap(l) }); other.next(plain); const later = other.next(await look()).text; assert.match(later, /^~ button 100,60 \(looks like a bin: delete\?\)$/m); assert.doesNotMatch(later, /^[+-]/m);
});

test('icons: in a window that says nothing about itself the drawings are found on the picture; words are none', async () => {
  const s = screen(); s.draw(LINES.close, 600, 40, 18); s.draw(LINES.more, 560, 40, 18); s.draw(LETTER_A, 100, 40, 18); const mark = (x, y) => ({ x: x - 9, y: y - 9, w: 18, h: 18 }); s.marks = [mark(600, 40), { x: 552, y: 38, w: 16, h: 4 }, mark(100, 40)];
  const v = await readScreen({ agent: agentOf(s, null, {}, { ocr: async () => ({ lines: [{ text: 'Add a thing', x: 80, y: 30, w: 90, h: 20 }] }) }), frame: FRAME, before: new Set() });
  assert.match(v.text, /Shapes without a name:\nicon 16x4 560,40 \(looks like three dots in a row: more\?\)\nicon 18x18 600,40 \(looks like an x: close\?\)/); assert.doesNotMatch(v.text, /icon 18x18 100,40/);
  const page = snap([el('text area', 'file:///page.html', 320, 200, 620, 380)]); const w = await readScreen({ agent: { see: async () => ({ snapshot: page }), native: s.native }, frame: FRAME, before: new Set() }); assert.match(w.text, /icon 18x18 600,40 \(looks like an x: close\?\)/, 'Edge on Windows gives the whole page as one large field with a name');
  const calm = icons.wanted({ snapshot: snap([el('button', 'Close', 600, 40)]), marks: s.marks }); assert.ok(!calm.some((b) => b.x > 580), 'where a control has a name there is nothing to guess');
});

test('icons: the whole drawing is looked at, not the space inside its ring; what is recognised on a colored box is told with the box', async () => {
  const s = screen(); s.draw(LINES.search, 300, 60, 24); s.marks = [boxAt(300, 60, 20)]; s.shapes = [{ x: 293, y: 53, w: 10, h: 10, fill: 0.8, color: [252, 252, 252] }];
  const go = async () => (await readScreen({ agent: agentOf(s, null), frame: FRAME, before: new Set() })).text; let t = await go(); assert.match(t, /icon 20x20 300,60 \(looks like a magnifier: search\?\)/); assert.doesNotMatch(t, /shape 10x10|box 10x10|round 10x10/, 'a piece of it is not told for itself');
  const b = screen(); for (let y = 100; y < 140; y++) for (let x = 200; x < 240; x++) b.px.set([30, 90, 220], (y * b.w + x) * 3); b.draw(LINES.close, 220, 120, 20, [255, 255, 255]); b.marks = [boxAt(220, 120, 14)]; b.shapes = [{ x: 200, y: 100, w: 40, h: 40, fill: 0.95, color: [30, 90, 220] }];
  t = (await readScreen({ agent: agentOf(b, null), frame: FRAME, before: new Set() })).text; assert.match(t, /blue \w+ 40x40 220,120 \(looks like an x: close\?\)/); assert.doesNotMatch(t, /icon /);
});

test('icons: password fields are never cut out, an older helper changes nothing, and the time is kept', async () => {
  const s = screen(); s.draw(LINES.delete, 100, 60); s.draw(LINES.close, 300, 200); s.marks = [boxAt(300, 200, 20)]; const l = [el('button', '', 100, 60), el('field', 'Password', 300, 200, 200, 30, { secure: true })];
  await readScreen({ agent: agentOf(s, l, { secureFrames: [{ x: 200, y: 185, w: 200, h: 30 }] }), frame: FRAME, before: new Set() }); assert.ok(s.asked.length > 0 && !s.asked.some((c) => c.x < 400 && c.x + c.w > 200 && c.y < 215 && c.y + c.h > 185));
  const old = await readScreen({ agent: agentOf(s, l, {}, { shapes: async () => ({ ok: true, shapes: [] }) }), frame: FRAME, before: new Set() }); assert.match(old.text, /^button 100,60$/m);
  const broken = await readScreen({ agent: agentOf(s, l, {}, { shapes: async () => { throw new Error('gone'); } }), frame: FRAME, before: new Set() }); assert.match(broken.text, /^button 100,60$/m);
  const many = screen(); for (let i = 0; i < 6; i++) many.draw(LINES.close, 40 + i * 60, 40, 19, [40 + i * 9, 10, 90]); let t = 0; const got = await icons.nameIcons(many.native, Array.from({ length: 6 }, (_, i) => boxAt(40 + i * 60, 40, 28)), { ms: 30, clock: () => (t += 10) }); assert.strictEqual(got.length, 6); assert.strictEqual((got[0] || {}).id, 'close'); assert.deepStrictEqual(got.slice(3), [null, null, null], 'the rest has its turn in the next look');
});

test('icons: a press on something without a name that looks like a bin gets the moment "Delete" gets; a name, another drawing or a task that speaks of it does not', async () => {
  const go = async (task, lines, label = '', o = {}) => { const s = screen(); if (lines) s.draw(lines, 100, 100, 17); const pc = computer({ controls: [button(label, 100, 100, o)], native: { shapes: s.native.shapes } }); await pc.begin(task); const r = await pc.do('click', { x: 100, y: 100 }); const n = pc.events.filter((e) => e.kind === 'confirm_pill').length; assert.strictEqual(pc.clicks(), 1, JSON.stringify(r)); await pc.end(); return n; };
  assert.strictEqual(await go('tidy up', LINES.delete), 1, 'as on a button called Delete'); assert.strictEqual(await go('delete the old draft', LINES.delete), 0); assert.strictEqual(await go('tidy up', LINES.search), 0); assert.strictEqual(await go('tidy up', null), 0); assert.strictEqual(await go('tidy up', LINES.delete, 'Archive'), 0, 'its own name counts');
});

test('icons: a guess never makes a step allowed that was not', async () => {
  const s = screen(); s.draw(LINES.search, 100, 100, 17); const pc = computer({ controls: [button('', 100, 100)], native: { shapes: s.native.shapes }, deps: { approvals: 'ask', gate: { ...gate, decide: (i) => ({ verdict: 'confirm', rule: 'test', reason: 'asked anyway', category: i.element ? 'delete' : '' }) } } }); await pc.begin('look for it');
  await pc.do('click', { x: 100, y: 100 }); assert.strictEqual(pc.clicks(), 0); assert.strictEqual(pc.asked, 1); await pc.end();
  for (const w of Object.values(icons.CAREFUL)) assert.ok(gate.floorCategory(w), w); const names = new Set(JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'src', 'icon-model.bin')).toString('latin1').split('\n')[0]).names.map((n) => n[0])); for (const k of Object.keys(icons.CAREFUL)) assert.ok(names.has(k), k);
});

test('icons: both helpers are asked for the drawings and the small parts of the picture, and the AI is told that a guess is one', async () => {
  const asked = []; const helper = { call: async (c, a) => { asked.push([c, a]); return { ok: true }; } }; const cuts = [{ x: 1, y: 2, w: 30, h: 30 }];
  for (const n of [createMacNative({ helper }), createWinNative({ helper })]) { asked.length = 0; await n.shapes({ marks: true }); await n.shapes({ cuts }); await n.shapes(); assert.deepStrictEqual(asked, [['shapes', { marks: true }], ['shapes', { cuts }], ['shapes', {}]]); }
  assert.match(HOW, /"\(looks like \.\.\.\?\)".*own guess.*not its name/);
});

test('icons: a colored box that comes up at another place each time is worth a word, a sign with a meaning is not', async () => {
  const go = async (box) => { let n = 0; const s = screen(); const at = () => 120 + (n % 5) * 90; const u = ui({ inWords: true, W: 640, H: 480, controls: () => [T('Hello', 20, 20)], onClick: () => { n++; u.changed(); } });
    u.native.shapes = async (a = {}) => { if (a.cuts) return s.native.shapes(a); s.px.fill(255); s.draw(LINES.close, at(), 200, 18); return { ok: true, shapes: box ? [{ x: at() - 12, y: 188, w: 24, h: 24, fill: 1, color: [220, 40, 40] }] : [], ...(a.marks ? { marks: box ? [] : [boxAt(at(), 200, 18)] } : {}) }; };
    await u.tools.call('swoopdive_start', { task: 'click what comes up' }); let r; for (let i = 0; i < 3; i++) { const l = u.tools.begin('swoopdive_steps', {}); l.push({ action: 'click', x: at(), y: 200 }); r = await l.end({}); assert.ok(!r.isError, JSON.stringify(r).slice(0, 300)); } await u.tools.close(); return r; };
  const red = await go(true); assert.match(red.again.line, /red box/); const x = await go(false); assert.ok(!x.again, JSON.stringify(x.again)); assert.match(x.screen, /looks like an x: close/);
});

test('icons: the model is worked in ahead, and the quick sums say the same as plain arithmetic', async () => {
  assert.strictEqual(await icons.ahead(2), true);
  const m = icons.readModel(fs.readFileSync(path.join(__dirname, '..', 'src', 'icon-model.bin'))); let seed = 3; const r = () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
  for (let n = 0; n < 12; n++) { const pic = Float32Array.from({ length: icons.SIDE ** 2 }, () => (r() < 0.6 ? 0 : r())); const a = icons.classify(m, pic, true); const b = icons.classify(m, pic); assert.ok(m.quick, 'they are there'); for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-5); }
});

test('icons: the model is small, and every collection it learned from is named with its licence', () => {
  const f = path.join(__dirname, '..', 'src', 'icon-model.bin'); assert.ok(fs.statSync(f).size < 700000); const head = JSON.parse(fs.readFileSync(f).toString('latin1').split('\n')[0]); assert.ok(head.from.length >= 4); const n = fs.readFileSync(path.join(__dirname, '..', 'src', 'icon-model.NOTICES.md'), 'utf8'); for (const c of head.from) assert.ok(n.includes(`\`${c}\``), c);
});
