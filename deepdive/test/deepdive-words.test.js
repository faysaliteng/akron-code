'use strict';
require('./helpers/seal');
/** The screen in words, clicks by words that are only in the picture, ways through menus, and one Deepdive at a time. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { screenWords, readScreen } = require('../src/screen-words'); const { takeTurn } = require('../src/one-at-a-time'); const { createDeepdiveTools } = require('../src/mcp');
const FRAME = { originX: 0, originY: 0, scale: 0.5, width: 640, height: 416 };
const el = (kind, label, x, y, more = {}) => ({ kind, label, value: '', center: { x, y }, windowIndex: 1, enabled: true, ...more });
const snap = (elements, more = {}) => ({ app: { name: 'TextEdit' }, focusedWindow: 'Letter', windowFrame: { x: 100, y: 100, w: 800, h: 500 }, secureFrames: [], elements, ...more });
const line = (text, x, y, w = 40, h = 10) => ({ text, x: x - w / 2, y: y - h / 2, w, h });

test('words: controls with their middle in the picture, their state, and the text no control has said', () => {
  const v = screenWords({ frame: FRAME, snapshot: snap([el('segment', 'bold', 200, 120, { value: '1' }), el('field', 'Name', 300, 200, { value: 'Anna', focused: true }), el('button', 'Save', 400, 300, { enabled: false }), el('field', 'Code', 300, 260, { value: 'geheim', secure: true }), el('close button', '', 110, 110), el('button', 'Other window', 200, 120, { windowIndex: 2 })]), lines: [line('Save', 400, 300), line('Dear Anna,', 300, 400), line('Behind it', 1000, 700)], menus: [{ title: 'Apple', bar: true, x: 0, y: 0, w: 20, h: 24 }, { title: 'File', bar: true, x: 20, y: 0, w: 30, h: 24 }, { title: 'Format', bar: true, x: 60, y: 0, w: 40, h: 24 }] });
  assert.match(v.text, /^In front: TextEdit, window "Letter", from 50,50 to 450,300\./); for (const l of ['"bold" segment (on) 100,60', '"Name" field = "Anna" 150,100 has the keyboard', '"Save" button 200,150 (disabled)', '"Code" field 150,130 (password: the user types it)', '"Dear Anna," 150,200', 'Menu bar: File, Format.']) assert.ok(v.text.includes(l), l);
  assert.ok(!/geheim|Other window|Behind it|close button/.test(v.text)); assert.strictEqual(v.text.match(/Save/g).length, 1, 'said once'); assert.strictEqual(v.rich, false);
});

test('words: of a browser only the open tab, and not what is installed in it; outside the window only what is new', () => {
  const page = Array.from({ length: 9 }, (_, i) => line(`Line ${i}`, 300, 200 + i * 20)); const before = new Set(); const s = snap([el('tab button', 'My bank', 120, 110, { value: '0' }), el('tab button', 'Apollo 11', 160, 110, { value: '1' }), el('field', 'Address and search bar', 300, 130, { value: 'example.org' }), el('pop-up', 'Some extension', 700, 131)], { app: { name: 'Brave' } });
  const a = screenWords({ frame: FRAME, snapshot: s, lines: [...page, line('Mail from Ben', 1100, 700)], browser: true, before }); assert.ok(!/My bank|extension|Ben/.test(a.text)); assert.match(a.text, /"Apollo 11" tab button \(on\)/); assert.match(a.text, /\(2 tabs are open\.\)/); assert.strictEqual(a.rich, true);
  const b = screenWords({ frame: FRAME, snapshot: s, lines: [...page, line('Mail from Ben', 1101, 700), line('Allow downloads?', 1000, 300)], browser: true, before }); assert.match(b.text, /New elsewhere on the screen:\n"Allow downloads\?" 500,150$/);
  assert.strictEqual(screenWords({ frame: FRAME, snapshot: s, lines: null, browser: true }).rich, false, 'a page that could not be read needs the picture'); assert.strictEqual(screenWords({ frame: FRAME }).text, '');
});

test('words: they are read together; what lies under a password field is left out, and a reader that is not ready is not waited for', async () => {
  let n = 0; const agent = { see: async () => ({ snapshot: snap([el('button', 'Go', 200, 200)], { secureFrames: [{ x: 280, y: 390, w: 60, h: 20 }] }) }), native: { ocr: async () => (n++ < 2 ? { pending: true } : { lines: [line('hunter2', 300, 400), line('Welcome', 300, 300)] }), menus: async () => { throw new Error('no'); } } };
  const v = await readScreen({ agent, frame: FRAME, before: new Set() }); assert.ok(/Welcome/.test(v.text) && !/hunter2/.test(v.text)); const slow = { ...agent, native: { ocr: async () => ({ pending: true }) } }; const t = Date.now(); assert.ok(/"Go"/.test((await readScreen({ agent: slow, frame: FRAME, budgetMs: 60 })).text)); assert.ok(Date.now() - t < 1000);
});

test('one at a time: the second one waits, then is refused; a turn left behind by a dead process counts for nothing', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dd-turn-')), 'turn'); const back = await takeTurn({ file }); assert.ok(back); assert.strictEqual(await takeTurn({ file, waitMs: 20 }), null); const next = takeTurn({ file, waitMs: 2000 }); back(); const b2 = await next; assert.ok(b2); back(); assert.ok(fs.existsSync(file), 'only the one who has it gives it back'); b2(); assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, JSON.stringify({ pid: 2 ** 30, id: 'x', until: Date.now() + 1e6 })); const c = await takeTurn({ file, waitMs: 50 }); assert.ok(c); c(); fs.writeFileSync(file, JSON.stringify({ pid: process.pid, id: 'x', until: Date.now() - 1 })); const d = await takeTurn({ file, waitMs: 50 }); assert.ok(d); d();
  const dd = require('..'); const ended = []; const agent = dd.createAgent({ native: { platform: 'darwin', tree: async () => ({}), node: async () => ({}), clickAt: async () => ({}), watchStart: async () => ({ ok: false }) }, platform: 'darwin', turn: async () => null, realtime: { available: () => true, open: async () => { throw new Error('not opened'); } }, emit: (e) => ended.push(e) }); const r = await agent.run({ task: 'x' }); assert.deepStrictEqual([r.status, r.code], ['failed', 'taken']); assert.match(r.message, /Another Deepdive/); await agent.close();
});
