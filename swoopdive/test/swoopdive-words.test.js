'use strict';
require('./helpers/seal');
/** The screen in words, clicks by words that are only in the picture, ways through menus, and one SwoopDive at a time. */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { screenWords, markCovered, meanwhile, readScreen } = require('../src/screen-words'); const { takeTurn } = require('../src/one-at-a-time'); const { createSwoopDiveTools } = require('../src/mcp');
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

test('words: the buttons of a browser are named once, a long sentence is told whole, and dim words behind the window are no news each time they are read a little differently', () => {
  const bar = (more) => snap([el('field', 'smart search field', 300, 130, { value: 'example.org', frame: { x: 200, y: 120, w: 200, h: 20 } }), el('button', 'Share', 500, 130), el('button', more, 420, 130), el('text', 'Remember every word of this long sentence, because the', 300, 200, { whole: 'Remember every word of this long sentence, because the last ones say what is to be done: press Go twice.' })], { app: { name: 'Safari' } });
  const before = new Set(); const page = [line('A line of the page', 300, 260)]; const a = screenWords({ frame: FRAME, snapshot: bar('Stop loading this page'), lines: [...page, line('Search or enter website name', 1100, 700)], browser: true, before });
  assert.match(a.text, /In the browser's bar: Share\./); assert.doesNotMatch(a.text, /Stop loading/); assert.match(a.text, /press Go twice\./); assert.match(a.text, /address field = "example\.org"/);
  const b = screenWords({ frame: FRAME, snapshot: bar('Reload this page'), lines: [...page, line('arch or enter website na', 1098, 700)], browser: true, before }); assert.doesNotMatch(b.text, /New elsewhere/); const c = screenWords({ frame: FRAME, snapshot: bar('Reload this page'), lines: page, browser: true, before }); const d = screenWords({ frame: FRAME, snapshot: bar('Reload this page'), lines: [...page, line('Search or enter website name', 1100, 700), line('Battery is low', 1000, 60)], browser: true, before });
  assert.doesNotMatch(c.text, /New elsewhere/); assert.match(d.text, /New elsewhere on the screen:\n"Battery is low"/); assert.doesNotMatch(d.text, /website name/);
});

test('words: what came and went between two looks is told with how long it stood; a tremble is not', () => {
  const gray = [225, 225, 225]; const red = [220, 30, 30]; const blue = [40, 90, 220]; const ev = (x, ms, ago, color, text) => ({ x, y: 100, w: 40, h: 40, ms, ago, color, now: gray, ...(text ? { text } : {}) });
  assert.match(meanwhile([ev(100, 700, 100, blue), ev(100, 800, 1200, red), ev(100, 400, 800, gray)], { scale: 1 }), /^Meanwhile at 120,120, oldest first: red 0\.8 s, .*gray 0\.4 s, blue 0\.7 s; now .*gray$/);
  const two = meanwhile([ev(200, 900, 900, gray, 'copper'), ev(204, 900, 100, gray, 'river'), ev(400, 900, 500, gray, 'stone'), ev(200, 300, 700, gray)], { scale: 1 }); assert.equal(two, 'Meanwhile at 220,120, oldest first: "copper" 0.9 s, "river" 0.9 s\nMeanwhile at 420,120: "stone" 0.9 s');
  const clock = meanwhile([...Array.from({ length: 30 }, (_, i) => ev(500, 100, 3100 - i * 100, gray, `${(i / 10).toFixed(1)}`)), ev(506, 400, 50, red)], { scale: 1 }); assert.equal(clock, 'Meanwhile at 520,120, oldest first: "0.0" 0.1 s, … (a running number, 30 seen) …, "2.9" 0.1 s', 'a clock is told short, and a stroke of its digits not at all');
  assert.equal(meanwhile([ev(300, 130, 10, red)], { scale: 1 }), ''); assert.equal(meanwhile(null, {}), ''); assert.equal(meanwhile(Array.from({ length: 9 }, (_, i) => ev(i * 60, 500, i, red)), { scale: 1 }), '', 'when everything moves, nothing stands out');
});

test('words: they are read together; what lies under a password field is left out, and a reader that is not ready is not waited for', async () => {
  let n = 0; const agent = { see: async () => ({ snapshot: snap([el('button', 'Go', 200, 200)], { secureFrames: [{ x: 280, y: 390, w: 60, h: 20 }] }) }), native: { ocr: async () => (n++ < 2 ? { pending: true } : { lines: [line('hunter2', 300, 400), line('Welcome', 300, 300)] }), menus: async () => { throw new Error('no'); } } };
  const v = await readScreen({ agent, frame: FRAME, before: new Set() }); assert.ok(/Welcome/.test(v.text) && !/hunter2/.test(v.text)); const slow = { ...agent, native: { ocr: async () => ({ pending: true }) } }; const t = Date.now(); assert.ok(/"Go"/.test((await readScreen({ agent: slow, frame: FRAME, budgetMs: 60 })).text)); assert.ok(Date.now() - t < 1000);
});

test('one at a time: the second one waits, then is refused; a turn left behind by a dead process counts for nothing', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dd-turn-')), 'turn'); const back = await takeTurn({ file }); assert.ok(back); assert.strictEqual(await takeTurn({ file, waitMs: 20 }), null); const next = takeTurn({ file, waitMs: 2000 }); back(); const b2 = await next; assert.ok(b2); back(); assert.ok(fs.existsSync(file), 'only the one who has it gives it back'); b2(); assert.ok(!fs.existsSync(file));
  fs.writeFileSync(file, JSON.stringify({ pid: 2 ** 30, id: 'x', until: Date.now() + 1e6 })); const c = await takeTurn({ file, waitMs: 50 }); assert.ok(c); c(); fs.writeFileSync(file, JSON.stringify({ pid: process.pid, id: 'x', until: Date.now() - 1 })); const d = await takeTurn({ file, waitMs: 50 }); assert.ok(d); d();
  const dd = require('..'); const ended = []; const agent = dd.createAgent({ native: { platform: 'darwin', tree: async () => ({}), node: async () => ({}), clickAt: async () => ({}), watchStart: async () => ({ ok: false }) }, platform: 'darwin', turn: async () => null, realtime: { available: () => true, open: async () => { throw new Error('not opened'); } }, emit: (e) => ended.push(e) }); const r = await agent.run({ task: 'x' }); assert.deepStrictEqual([r.status, r.code], ['failed', 'taken']); assert.match(r.message, /Another SwoopDive/); await agent.close();
});

test('words: controls that something lies over are told as covered; a box drawn by the page itself is not', async () => {
  const f = (e) => ({ ...e, frame: { x: e.center.x - 30, y: e.center.y - 10, w: 60, h: 20 } }); const web = { kind: 'web area', label: 'Page', value: '', center: { x: 500, y: 350 }, windowIndex: 1, frame: { x: 100, y: 100, w: 800, h: 500 } };
  const make = () => [web, f(el('field', 'Seats', 300, 200)), f(el('button', 'Book', 300, 300)), f(el('button', 'Decline', 400, 420)), f(el('checkbox', 'Terms', 300, 250))]; const page = { role: 'AXWebArea', title: 'Page', x: 100, y: 100, w: 800, h: 500 };
  const hit = (free) => async ({ x, y }) => { const e = make().slice(1).find((q) => q.center.x === x && q.center.y === y); return { hit: true, node: free.includes(e.label) ? { role: 'AXButton', title: e.label, ...e.frame } : page }; };
  let s = snap(make()); await markCovered({ hit: hit(['Decline']) }, s); assert.deepStrictEqual(s.elements.filter((e) => e.covered).map((e) => e.label), ['Seats', 'Book', 'Terms']); assert.match(screenWords({ frame: FRAME, snapshot: s, lines: [], browser: true, before: new Set() }).text, /"Book" button 150,150 \(covered\)/);
  s = snap(make()); await markCovered({ hit: hit(['Decline', 'Seats', 'Book']) }, s); assert.ok(!s.elements.some((e) => e.covered)); s = snap(make()); await markCovered({ hit: hit([]) }, s); assert.ok(!s.elements.some((e) => e.covered), 'nothing at all can be hit: then that says nothing');
});

test('words: a row is seen or hidden as a whole, and what its row says is not said again', () => {
  const cell = (label, x, y, row) => ({ ...el('text', label, x, y), row, frame: { x: x - 20, y: y - 6, w: 40, h: 12 } }); const s = snap([cell('5', 200, 200, 1), cell('Eli', 300, 200, 1), cell('Bergen', 400, 200, 1), cell('34', 500, 200, 1), cell('6', 200, 560, 2), cell('Olga', 300, 560, 2), cell('Oslo', 400, 560, 2), cell('77', 500, 560, 2)], { app: { name: 'Safari' }, away: [cell('7', 200, 700, null), cell('Tara', 300, 700, null), { ...el('row', '7 | Tara | 12', 350, 700) }] });
  const v = screenWords({ frame: FRAME, snapshot: s, lines: [line('5', 200, 200), line('Bergen', 400, 200), line('34', 500, 200)], browser: true, before: new Set() }); assert.match(v.text, /row: 5 \| Eli \| Bergen \| 34/); assert.doesNotMatch(v.text, /Olga/); assert.deepStrictEqual(v.far.map((x) => x.line), ['6 | Olga | Oslo | 77', '7 | Tara | 12']);
});

test('words: the same word on two cards side by side is told twice; a heading and its own text once', () => {
  const at = (x, y, w = 40, h = 14) => ({ frame: { x: x - w / 2, y: y - h / 2, w, h } });
  const v = screenWords({ snapshot: snap([el('heading', 'Board', 500, 180, at(500, 180, 780, 24)), el('text', '', 140, 180, { value: 'Board', ...at(140, 180, 60, 20) }), el('text', '', 200, 284, { value: 'Paint the wall', ...at(200, 284, 90) }), el('text', '', 160, 295, { value: 'urgent', ...at(160, 295) }), el('text', '', 480, 295, { value: 'urgent', ...at(480, 295) }), el('text', '', 640, 296, { value: 'urgent', ...at(640, 296) })]), frame: { originX: 0, originY: 0, scale: 1, width: 1280, height: 800 } }).text;
  assert.strictEqual((v.match(/Board/g) || []).length, 1); assert.deepStrictEqual(v.match(/"urgent" \d+,\d+/g), ['"urgent" 160,295', '"urgent" 480,295', '"urgent" 640,296']);
});

test('words: a word painted in a picture is told although a button elsewhere has the same name; beside its own button it is not', () => {
  const at = (x, y, w, h) => ({ frame: { x: x - w / 2, y: y - h / 2, w, h } });
  const v = screenWords({ snapshot: snap([el('button', 'Delete', 200, 150, at(200, 150, 70, 24)), el('button', 'Send', 200, 220, at(200, 220, 24, 24))]), lines: [line('Delete', 200, 150, 40, 12), line('Delete', 600, 400, 40, 12), line('Send', 235, 220, 34, 12)], frame: { originX: 0, originY: 0, scale: 1, width: 1280, height: 800 } }).text;
  assert.deepStrictEqual(v.match(/"(?:Delete|Send)"[^\n]*/g), ['"Delete" button 200,150', '"Send" button 200,220', '"Delete" 600,400']);
});

test('lights one after the other that were cut into pieces by the looks are told whole; also when a lot else changes at the end', () => {
  const rest = [238, 238, 238]; const C = { gray: [154, 154, 154], black: [34, 34, 34], pink: [238, 106, 167] }; const ev = (ms, ago, color, now = rest, x = 100, w = 130) => ({ x, y: 100, w, h: 130, ms, ago, color, now }); const f = { scale: 1 }; const kept = { page: '', list: [] };
  assert.equal(meanwhile([ev(900, 300, C.gray)], f, kept, 'a', 10000), 'Meanwhile at 165,165: gray 0.9 s; now light gray');
  assert.equal(meanwhile([ev(400, 1300, rest, C.gray), ev(900, 400, C.black, C.gray)], f, kept, 'a', 11700), 'Meanwhile at 165,165, from its beginning, oldest first: gray 0.9 s, light gray 0.4 s, black 0.9 s; now gray');
  const many = Array.from({ length: 8 }, (_, i) => ev(600, 100, C.pink, rest, 400 + i * 60, 40));
  assert.equal(meanwhile([ev(900, 100, C.gray), ...many], f, kept, 'a', 12800), 'Meanwhile at 165,165, from its beginning, oldest first: gray 0.9 s, light gray 0.4 s, black 0.9 s, gray 0.9 s; now light gray', 'five buttons that light up do not hide the last one');
  // The light that is on while it is told comes back marked, when it has gone out: it belongs to the row. Anywhere else what was told already is no news.
  const on = { page: '', list: [] }; assert.match(meanwhile([ev(900, 1000, C.black, rest), ev(400, 600, rest, C.pink)], f, on, 'a', 10000), /now /); const old = (e) => ({ ...e, told: true });
  assert.equal(meanwhile([old(ev(900, 700, C.pink)), old(ev(900, 700, C.gray, rest, 500))], f, on, 'a', 11000), 'Meanwhile at 165,165, from its beginning, oldest first: black 0.9 s, light gray 0.4 s, pink 0.9 s; now light gray');
  assert.equal(meanwhile([old(ev(900, 700, C.pink))], f, null), ''); assert.equal(meanwhile([old(ev(900, 700, C.pink))], f, { page: 'a', list: [] }, 'a', 11000), '');
  // What rested for long is over: the next lights are a new message. So they are on another page.
  assert.equal(meanwhile([ev(20000, 950, rest, C.pink), ev(900, 50, C.pink)], f, kept, 'a', 40000), 'Meanwhile at 165,165, oldest first: light gray 20.0 s, pink 0.9 s; now light gray');
  assert.equal(meanwhile([ev(900, 50, C.black)], f, kept, 'b', 41000), 'Meanwhile at 165,165: black 0.9 s; now light gray');
  // A film at one place is not told again and again.
  let last = ''; for (let i = 0; i < 40; i++) last = meanwhile([ev(300, 0, i % 2 ? C.black : C.pink)], f, kept, 'b', 41300 + i * 300); assert.doesNotMatch(last, /beginning/);
});

test('what a letter stands on: a black and a gray disc are told like the colored ones; an ordinary gray button and the page are not', () => {
  const at = (x, y, w, h) => ({ frame: { x: x - w / 2, y: y - h / 2, w, h } }); const S = (x, y, w, h, fill, color) => ({ x, y, w, h, fill, color }); const letter = (t, x, y) => el('text', '', x, y, { value: t, ...at(x, y, 10, 14) });
  const view = (shapes, els) => screenWords({ snapshot: snap(els), shapes, frame: { originX: 0, originY: 0, scale: 1, width: 1280, height: 800 } }).text;
  const discs = view([S(76, 176, 48, 48, 0.78, [34, 34, 34]), S(276, 176, 48, 48, 0.78, [154, 154, 154]), S(476, 176, 48, 48, 0.78, [139, 63, 196])], [letter('H', 100, 200), letter('L', 300, 200), letter('B', 500, 200), letter('H', 700, 200)]);
  assert.match(discs, /"H" on black disc 48x48 100,200/); assert.match(discs, /"L" on gray disc 48x48 300,200/); assert.match(discs, /"B" on purple disc 48x48 500,200/); assert.match(discs, /"H" 700,200/);
  const plain = view([S(50, 180, 100, 40, 0.97, [225, 225, 225]), S(0, 0, 330, 250, 0.95, [250, 250, 250])], [letter('K', 100, 200)]); assert.ok(!/ on /.test(plain.split('"K"')[1].split('\n')[0]), plain);
  // A gray piece as big as the colored ones beside it belongs to them.
  const tiles = view([S(80, 180, 60, 40, 0.97, [40, 90, 220]), S(180, 180, 60, 40, 0.97, [128, 128, 128])], [letter('M', 110, 200), letter('N', 210, 200)]); assert.match(tiles, /"N" on gray box 60x40/);
});

test('words: a draft is told to its last word and not a second time line by line; a field that nobody writes in stays short', () => {
  const draft = `${'Today we walked around the lake and back again. '.repeat(4)}Bring a hat.`; const box = { x: 120, y: 150, w: 500, h: 120 }; const lines = [line('Today we walked around the lake', 300, 170), line('Bring a hat.', 200, 250), line('Everyone can reply', 300, 400)];
  const v = screenWords({ frame: FRAME, snapshot: snap([el('text area', 'Post text', 370, 210, { value: draft.slice(0, 79), written: draft, frame: box })]), lines }); assert.ok(v.text.includes(draft), v.text); assert.strictEqual(v.text.match(/Bring a hat/g).length, 1, 'once'); assert.match(v.text, /Everyone can reply/);
  const idle = screenWords({ frame: FRAME, snapshot: snap([el('field', 'Notes', 370, 210, { value: draft.slice(0, 79), written: draft, frame: box })]), lines: [] }); assert.ok(!/Bring a hat/.test(idle.text)); const busy = screenWords({ frame: FRAME, snapshot: snap([el('field', 'Notes', 370, 210, { value: draft.slice(0, 79), written: draft, frame: box, focused: true })]), lines: [] }); assert.match(busy.text, /Bring a hat\./);
});
