'use strict';
require('./helpers/seal');
/** A date in a page, as Safari shows it: three parts that do not go on by themselves, and a calendar of its own over what stands below, which no Escape closes. */
const test = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const path = require('path');
const { computer, button } = require('./helpers/computer');
const SAFARI = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }; const CHROME = { name: 'Google Chrome', bundleId: 'com.google.Chrome', pid: 7 };
const PARTS = [['month', 100], ['day', 130], ['year', 160]]; const partFrame = (x) => ({ x: x - 10, y: 90, w: 20, h: 20 });
/** `goesOn`: the browser takes the next part by itself once one is full, as Chrome does. */
const page = (app = SAFARI, goesOn = false) => {
  const s = { at: -1, open: false, written: { month: '', day: '', year: '' }, moved: [], asked: 0 }; const over = (x, y) => s.open && x >= 90 && x <= 230 && y >= 112 && y <= 262;
  const controls = [...PARTS.map(([label, x]) => ({ kind: 'incrementor', role: 'AXIncrementor', label, x, y: 100, page: true, app })), { ...button('none', 120, 150), kind: 'radio button', role: 'AXRadioButton', app }, { ...button('Send', 120, 400), app }];
  const go = (i) => { s.at = i; if (i < 0) { s.open = false; pc.focus = null; return; } s.open = app === SAFARI; pc.focus = { kind: 'incrementor', role: 'AXIncrementor', label: PARTS[i][0], page: true, frame: partFrame(PARTS[i][1]) }; };
  const native = { front: async () => app, listAt: async () => { s.asked++; return { ok: true, open: s.open }; }, node: async ({ index, action }) => { if (action !== 'focus') return { ok: false }; s.moved.push(controls[index].label); go(-1); return { ok: true }; },
    hit: async ({ x, y }) => { if (over(x, y)) return { ok: true, hit: true, pid: 7, app, node: { role: 'AXDateTimeArea', title: '', x: 90, y: 112, w: 140, h: 150 } }; const c = controls.find((q) => Math.abs(q.x - x) <= 10 && Math.abs(q.y - y) <= 10); return c ? { ok: true, hit: true, pid: 7, app, node: { role: c.role, title: c.label, x: c.x - 10, y: c.y - 10, w: 20, h: 20 } } : { ok: true, hit: false, app }; } };
  const pc = computer({ front: app, controls, native, deps: { platform: 'darwin', listMs: 200 } });
  pc.after = (name, a) => {
    if (name === 'click') { const i = PARTS.findIndex(([, x]) => Math.abs(x - a.x) <= 10 && Math.abs(a.y - 100) <= 10); go(i); }
    if (name === 'key' && a.combo === 'right' && s.at >= 0 && s.at < 2) go(s.at + 1); if (name === 'key' && a.combo === 'tab' && s.at >= 0) go(s.at < 2 ? s.at + 1 : -1);
    if (name === 'type' && s.at >= 0) { const k = PARTS[s.at][0]; s.written[k] = (s.written[k] + a.text).slice(k === 'year' ? -4 : -2); if (goesOn && s.at < 2 && s.written[k].length >= 2) go(s.at + 1); }
  };
  return Object.assign(pc, { s, keys: () => pc.calls.filter((c) => c[0] === 'key').map((c) => c[1].combo) });
};
const date = async (pc, parts = ['07', '26', '2027']) => { await pc.begin('sign up for the course'); const c = await pc.do('click', { target: 'month' }); assert.strictEqual(c.ok, true, JSON.stringify(c)); for (const text of parts) { const r = await pc.do('type', { text }); assert.strictEqual(r.ok, true, JSON.stringify(r)); } };

test('live: a date written part by part goes into its parts, in Safari too', async () => {
  const pc = page(); await date(pc); await pc.end(); assert.deepStrictEqual(pc.s.written, { month: '07', day: '26', year: '2027' }); assert.deepStrictEqual(pc.keys(), ['right', 'right']);
  const chrome = page(CHROME, true); await date(chrome); await chrome.end(); assert.deepStrictEqual(chrome.s.written, { month: '07', day: '26', year: '2027' }); assert.deepStrictEqual(chrome.keys(), [], 'a browser that goes on by itself gets no key more');
});

test('live: what is written again after a click goes into the part that was clicked', async () => {
  const pc = page(); await date(pc, ['07']); await pc.do('click', { target: 'month' }); assert.strictEqual((await pc.do('type', { text: '08' })).ok, true); await pc.end(); assert.deepStrictEqual([pc.s.written.month, pc.s.written.day, pc.keys()], ['08', '', []]);
});

test('live: the calendar over the next choice closes by itself, nothing is refused and nothing waited for', async () => {
  const pc = page(); await date(pc); const asked = pc.s.asked; const r = await pc.do('click', { target: 'none' }); assert.strictEqual(r.ok, true, JSON.stringify(r)); await pc.end();
  assert.deepStrictEqual(pc.s.moved, ['none']); assert.strictEqual(pc.calls.filter((c) => c[0] === 'click').length, 2); assert.ok(!pc.keys().includes('escape'), 'Escape does not close it'); assert.strictEqual(pc.s.asked, asked, 'no waiting for a list that is none');
});

test('live: Escape at a date closes the calendar, and only there it is anything but Escape', async () => {
  const pc = page(); await date(pc); const r = await pc.do('key', { combo: 'escape' }); assert.strictEqual(r.ok, true); assert.match(r.note, /calendar is closed/); assert.strictEqual(pc.s.open, false); assert.ok(!pc.keys().includes('escape')); assert.deepStrictEqual(pc.s.written, { month: '07', day: '26', year: '2027' }); await pc.end();
  const chrome = page(CHROME, true); await date(chrome); await chrome.do('key', { combo: 'escape' }); await chrome.end(); assert.deepStrictEqual(chrome.keys(), ['escape']);
});

test('window and bar: "I heard" stands only where something was heard', () => {
  for (const f of ['app.js', 'box.js']) { const t = fs.readFileSync(path.join(__dirname, '..', 'app', 'ui', f), 'utf8'); const line = t.split('\n').find((l) => /voice_did/.test(l) && /I heard|iHeard/.test(l)); assert.ok(line, f); assert.match(line, /e\.text \? (?:`I heard|iHeard)/, f); }
});
