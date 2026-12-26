'use strict';
require('./helpers/seal');
/** What stood at a place and is covered again is remembered, place by place, and forgotten with the page. */
const test = require('node:test');
const assert = require('node:assert');
const { createScreenStream } = require('../src/screen-stream');
const { screenWords } = require('../src/screen-words');

const FRAME = { originX: 0, originY: 0, scale: 1, width: 1000, height: 800 };
const control = (label, kind, x, y) => ({ label, kind, value: '', windowIndex: 1, center: { x, y }, frame: { x: x - 20, y: y - 8, w: 40, h: 16 } });
const view = (elements, meanwhile = '') => Object.assign(screenWords({ snapshot: { app: { name: 'Notes' }, windowFrame: { x: 0, y: 30, w: 1000, h: 700 }, elements }, lines: [], frame: FRAME }), { meanwhile });
const FACES = ['lamp', 'river', 'lamp', 'stone', 'river', 'stone'];
const page = (open, title = 'Level one') => [control(title, 'text', 500, 60), control('Help', 'button', 800, 60), ...FACES.map((w, i) => control(open.includes(i) ? w : '-', 'button', 100 + (i % 3) * 100, 300 + Math.floor(i / 3) * 100))];
const line = (s) => (s.text.match(/^Seen before .*$/m) || [''])[0];

test('covered: what tiles said is told place by place once several of them hide it again', () => {
  const s = createScreenStream(); s.next(view(page([]))); assert.strictEqual(line(s.next(view(page([0, 1])))), ''); assert.strictEqual(line(s.next(view(page([2, 3])))), '', 'two are not worth a line');
  assert.strictEqual(line(s.next(view(page([4])))), 'Seen before at places that are covered again now: 100,300 "lamp"; 200,300 "river"; 300,300 "lamp"; 100,400 "stone"');
  assert.strictEqual(line(s.next(view(page([0, 2])))), 'Seen before at places that are covered again now: 200,300 "river"; 100,400 "stone"; 200,400 "river"', 'what is open now needs no memory');
});

test('covered: a word that was only seen between two screens counts too', () => {
  const s = createScreenStream(); s.next(view(page([]))); s.next(view(page([0, 1]))); s.next(view(page([2])));
  assert.strictEqual(line(s.next(view(page([]), 'Meanwhile at 300,401: "stone" 0.8 s\nMeanwhile at 200,401, oldest first: white 0.2 s, "-" 0.3 s; now light gray'))), 'Seen before at places that are covered again now: 100,300 "lamp"; 200,300 "river"; 300,300 "lamp"; 300,400 "stone"');
});

test('covered: another text on the page, another program or another place ends the memory', () => {
  const play = () => { const s = createScreenStream(); s.next(view(page([]))); s.next(view(page([0, 1]))); s.next(view(page([2, 3]))); assert.match(line(s.next(view(page([])))), /"lamp".*"stone"/); return s; };
  let s = play(); assert.strictEqual(line(s.next(view(page([5], 'Level two')))), ''); assert.strictEqual(line(s.next(view(page([], 'Level two')))), '');
  s = play(); assert.strictEqual(line(s.next(view(page([]).map((e) => (e.kind === 'button' ? { ...e, center: { x: e.center.x, y: e.center.y + 50 } } : e))))), '');
  s = play(); s.reset(); assert.strictEqual(line(s.next(view(page([])))), '');
});

test('covered: buttons that are switched on and off are no memory, and a screen on which nothing is different stays one', () => {
  const at = (w) => view([control('Settings', 'text', 500, 60), ...[1, 2, 3, 4].map((i) => control(w, 'button', i * 100, 300))]);
  const s = createScreenStream(); s.next(at('On')); s.next(at('Off')); assert.strictEqual(line(s.next(at('On'))), '');
  const t = createScreenStream(); t.next(view(page([]))); t.next(view(page([0, 1]))); t.next(view(page([2, 3]))); t.next(view(page([]))); assert.match(t.next(view(page([]))).text, /^Screen 5: nothing is different from screen 4\.$/);
});
