'use strict';
require('./helpers/seal');
/** What the AI is told of the screen: pages with tabs of their own, menus, windows in windows, lists that go on, names in every script. */
const test = require('node:test');
const assert = require('node:assert');
const { buildSnapshot } = require('../src/ax-snapshot'); const { screenWords, readScreen } = require('../src/screen-words');
const FRAME = { originX: 0, originY: 0, scale: 1, width: 1280, height: 800 };
const N = (i, p, role, title, x, y, w, h, more = {}) => ({ i, p, d: 1, role, title, x, y, w, h, ...(/Button|Link|Item|CheckBox/.test(role) ? { actions: ['Press'] } : {}), ...more });
const T = (i, p, value, x, y, w = 80, h = 16, more = {}) => ({ i, p, d: 1, role: 'AXStaticText', value, x, y, w, h, ...more });
const raw = (nodes, more = {}) => ({ snap: 's', app: { name: 'App', pid: 7 }, focusedWindow: nodes[0].title, nodes, ...more });
const words = (nodes, o = {}) => screenWords({ snapshot: buildSnapshot(raw(nodes), { maxElements: 500 }), frame: FRAME, ...o }).text;

test('a page in a browser: its own tabs, its Close button and its address field are told as what they are', () => {
  const browser = [N(0, -1, 'AXWindow', 'Shop', 0, 30, 1200, 700), N(1, 0, 'AXRadioButton', 'Shop', 80, 34, 200, 30, { subrole: 'AXTabButton', value: '1' }), N(2, 0, 'AXRadioButton', 'My bank', 290, 34, 200, 30, { subrole: 'AXTabButton', value: '0' }), N(3, 1, 'AXButton', 'Close', 260, 40, 16, 16), N(4, 0, 'AXTextField', 'Address and search bar', 200, 70, 600, 26, { value: 'shop.example' })];
  const page = [N(5, 0, 'AXWebArea', 'Shop', 0, 110, 1200, 620, { actions: ['ShowMenu'] }), N(6, 5, 'AXRadioButton', 'Overview', 100, 200, 90, 30, { subrole: 'AXTabButton', value: '1' }), N(7, 5, 'AXRadioButton', 'Reviews', 200, 200, 90, 30, { subrole: 'AXTabButton', value: '0' }), N(8, 5, 'AXButton', 'Close', 900, 180, 24, 24), N(9, 5, 'AXTextField', 'Email address', 300, 400, 300, 30)];
  const v = words([...browser, ...page], { browser: true });
  for (const l of ['"Overview" tab button (on) 145,215', '"Reviews" tab button (off) 245,215', '"Close" button 912,192', '"Email address" field 450,415', '(2 tabs are open.)']) assert.ok(v.includes(l), `${l}\n${v}`);
  assert.doesNotMatch(v, /My bank/); assert.strictEqual(v.match(/"Close"/g).length, 1, 'the one of the browser tab is nobody\'s business'); assert.match(v, /address field = "shop\.example" 600,83/);
  // A page that fills the screen has no address bar.
  const alone = words([browser[0], ...page], { browser: true }); assert.match(alone, /"Email address" field 450,415/); assert.doesNotMatch(alone, /address field|tabs are open/);
});

test('a browser on Windows: a page that is there is not waited for', async () => {
  const { normalizeTree, winRole } = require('../src/native'); let slept = 0;
  const see = (title, more) => async () => ({ snapshot: buildSnapshot(normalizeTree(raw([N(0, -1, 'Window', title, 0, 0, 1200, 760), N(1, 0, 'Edit', 'Address and search bar', 200, 40, 600, 26, { value: 'shop.example' }), ...more], { app: { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 9 } }), winRole), { maxElements: 500 }) });
  const read = async (title, more) => { slept = 0; const t = Date.now(); const v = await readScreen({ agent: { see: see(title, more), native: {} }, frame: FRAME, before: new Set(), isBrowser: () => true, sleep: async (ms) => { slept += ms; } }); return { v, slept, ms: Date.now() - t }; };
  const page = [N(2, 0, 'Document', 'Order 12', 0, 80, 1200, 680, { url: 'https://shop.example', actions: ['Press'] }), N(3, 2, 'Button', 'Pay', 100, 300, 80, 30)];
  const a = await read('Order 12', page); assert.match(a.v.text, /"Pay" button 140,315/); assert.ok(a.slept <= 60, `waited ${a.slept} ms for a page that was there`);
  const b = await read('Order 13', []); assert.ok(b.slept >= 60, 'a page that has not come yet is waited for');
});

test('an open menu that is a window of its own (Windows) is told with its entries; another window of the app is not', () => {
  const nodes = (popup) => [N(0, -1, 'AXWindow', 'Note', 0, 30, 900, 700), N(1, -1, 'AXWindow', '', 300, 300, 200, 600, popup ? { popup } : {}), N(2, 0, 'AXButton', 'File', 10, 60, 40, 20), N(3, 1, 'AXMenuItem', 'Copy', 300, 310, 200, 24), N(4, 1, 'AXMenuItem', 'Paste', 300, 334, 200, 24, { enabled: false }), N(5, 1, 'AXMenuItem', 'Rename', 300, 1000, 200, 24)];
  const v = words(nodes(true)); assert.match(v, /"File" button 30,70\n"Copy" menu item 400,322\n"Paste" menu item 400,346 \(disabled\)/); assert.doesNotMatch(words(nodes(false)), /Copy|Rename/);
  assert.deepStrictEqual(screenWords({ snapshot: buildSnapshot(raw(nodes(true))), frame: FRAME }).far.map((x) => x.line), ['Rename'], 'and what the list still has further down');
});

test('a Store app of Windows, whole in a window inside its window, is read and its calculator has its keys; a dialog that also stands under its owner stays apart', () => {
  const { padOf } = require('../src/keypad'); const keys = ['Zero', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Plus', 'Equals'].map((t, k) => N(10 + k, 2, 'AXButton', t, 110 + (k % 4) * 70, 200 + Math.floor(k / 4) * 50, 60, 40));
  const store = [N(0, -1, 'AXWindow', 'Calculator', 100, 100, 320, 500), N(1, 0, 'AXWindow', 'Calculator', 100, 100, 320, 32), N(2, 0, 'AXWindow', 'Calculator', 93, 100, 334, 507), N(3, 1, 'AXButton', 'Close Calculator', 380, 100, 40, 32), ...keys];
  assert.match(words(store), /"Seven" button 350,270/); const s = buildSnapshot(raw(store)); assert.ok(s.elements.every((e) => e.windowIndex === 1)); assert.strictEqual(padOf(s, 1).size, 12);
  const dialog = (i, p, x, w) => [N(i, p, 'AXWindow', 'Save as', x, 200, w, 300), N(i + 1, i, 'AXButton', 'Save', 700, 460, 80, 24)];
  const v = buildSnapshot(raw([N(0, -1, 'AXWindow', 'Note', 0, 30, 1200, 700), ...dialog(20, -1, 300, 500), N(5, 0, 'AXButton', 'Bold', 10, 60, 40, 20), ...dialog(30, 0, 293, 514)], { focusedWindow: 'Save as' }));
  assert.deepStrictEqual(v.elements.map((e) => [e.label, v.windows[e.windowIndex - 1].title]), [['Save', 'Save as'], ['Bold', 'Note']]); assert.doesNotMatch(screenWords({ snapshot: v, frame: FRAME }).text, /Bold/, 'only the dialog is in front');
  const owner = buildSnapshot(raw([N(0, -1, 'AXWindow', 'Note', 0, 30, 1200, 700), ...dialog(20, -1, 300, 500), N(5, 0, 'AXButton', 'Bold', 10, 60, 40, 20), ...dialog(30, 0, 293, 514)])); assert.doesNotMatch(screenWords({ snapshot: owner, frame: FRAME }).text, /"Save"/);
});

test('a heading or a cell that only holds a link of the same name: the link is told and clicked, not the empty space beside it', async () => {
  const { ui, text } = require('./helpers/screen'); const page = (y) => [N(0, -1, 'AXWindow', 'News', 0, 30, 1200, 700), N(1, 0, 'AXWebArea', 'News', 0, 110, 1200, 620), N(2, 1, 'AXHeading', 'Rain in Oslo', 100, 200, 900, 30, { value: '2' }), N(3, 2, 'AXLink', 'Rain in Oslo', 100, y, 160, 24), T(4, 3, 'Rain in Oslo', 100, y, 160, 24), N(5, 1, 'AXHeading', 'Weather', 100, 300, 900, 30, { value: '2' }), T(6, 5, 'Weather', 100, 300, 90, 24), N(7, 1, 'AXCell', 'Invoice 12', 100, 400, 500, 24), N(8, 7, 'AXLink', 'Invoice 12', 101, 401, 70, 20)];
  for (const y of [200, 206]) { const v = words(page(y), { browser: true }); assert.match(v, new RegExp(`"Rain in Oslo" link 180,${y + 12}\\n"Weather" heading 550,315\\n"Invoice 12" link 136,411`)); assert.doesNotMatch(v, /"Rain in Oslo" heading|"Invoice 12" cell/); }
  const u = ui({ controls: [{ role: 'AXHeading', title: 'Rain in Oslo', value: '2', x: 100, y: 200, w: 900, h: 30 }, { p: 1, role: 'AXLink', title: 'Rain in Oslo', x: 100, y: 206, w: 160, h: 24 }] });
  await u.tools.call('swoopdive_start', { task: 'open the report on Oslo' }); const r = await u.tools.call('swoopdive_step', { action: 'click', name: 'Rain in Oslo' }); await u.tools.call('swoopdive_stop', {});
  assert.deepStrictEqual(u.did.map((d) => d.slice(0, 4)), [['click', 'Rain in Oslo', 180, 218]], text(r));
  const below = buildSnapshot(raw([N(0, -1, 'AXWindow', 'News', 0, 30, 1200, 700), N(1, 0, 'AXHeading', 'Snow', 100, 900, 900, 30, { value: '2' }), N(2, 1, 'AXLink', 'Snow', 100, 906, 60, 24)])); assert.deepStrictEqual(below.away.map((e) => `${e.kind} ${e.label}`), ['link Snow'], 'out of sight it is one thing as well, and can be brought into view by its name');
});

test('a list that goes on under the edge of its window: what is scrolled away is not told as if it stood there; an open menu, a sheet larger than its window and a long text are', () => {
  const list = (top, h) => [N(0, -1, 'AXWindow', 'Docs', 100, 100, 600, 300), N(1, 0, 'AXScrollArea', '', 100, 140, 600, top), N(2, 1, 'AXTable', '', 100, 140, 600, h), ...Array.from({ length: 12 }, (_, k) => [N(10 + 2 * k, 2, 'AXRow', '', 100, 140 + 30 * k, 600, 30), T(11 + 2 * k, 10 + 2 * k, `file${k}.txt`, 120, 147 + 30 * k)]).flat()];
  const v = words([...list(180, 360), N(3, 0, 'AXButton', 'New', 110, 340, 60, 24)]); for (let k = 0; k < 12; k++) assert.strictEqual(v.includes(`file${k}.txt`), k < 6, `file${k}\n${v}`); assert.match(v, /"New" button/);
  const s = buildSnapshot(raw(list(180, 360))); assert.ok(s.away.some((e) => e.label === 'file9.txt'), 'it can still be brought into view by its name');
  const menu = words([...list(180, 360), N(50, 2, 'AXPopUpButton', 'Kind', 600, 300, 80, 20), N(51, 50, 'AXMenu', '', 600, 320, 120, 200), N(52, 51, 'AXMenuItem', 'Folders', 600, 440, 120, 22)]); assert.match(menu, /"Folders" menu item 660,451/);
  const sheet = [N(0, -1, 'AXWindow', 'Letter', 300, 100, 400, 300), N(1, 0, 'AXSheet', '', 200, 130, 700, 460), N(2, 1, 'AXButton', 'Save', 800, 560, 80, 24)]; assert.match(words(sheet), /"Save" button 840,572/); assert.deepStrictEqual(buildSnapshot(raw(sheet)).away, []);
  const long = words([N(0, -1, 'AXWindow', 'Letter', 0, 30, 800, 600), N(1, 0, 'AXScrollArea', '', 0, 80, 800, 550), N(2, 1, 'AXTextArea', 'Body', 0, 80, 800, 4000, { focused: true, value: 'Dear all' })]); assert.match(long, /Body.*400,355/, 'the place of a long text is the middle of what is seen of it');
});

test('an emoji at the place where a long text is cut is not cut in two: the services refuse such a request', () => {
  const { renderSnapshot } = require('../src/ax-snapshot'); const long = (n) => `${'a'.repeat(n)}${'\u{1F600}'.repeat(400)}`;
  for (const k of [0, 1]) {
    const nodes = [N(0, -1, 'AXWindow', `${long(k)}`, 0, 30, 1200, 700), N(1, 0, 'AXButton', long(58 + k), 10, 60, 40, 20), T(2, 0, long(598 + k), 10, 100, 900), N(3, 0, 'AXTextField', 'Note', 10, 200, 300, 20, { value: long(78 + k) })];
    const s = buildSnapshot(raw(nodes)); assert.ok(renderSnapshot(s).isWellFormed()); assert.ok(screenWords({ snapshot: s, frame: FRAME, lines: [{ text: long(158 + k), x: 10, y: 400, w: 600, h: 16 }], menus: [{ title: long(58 + k), x: 10, y: 0, w: 40, h: 20 }] }).text.isWellFormed());
    assert.ok(s.elements.every((e) => e.label.isWellFormed() && (!e.whole || e.whole.isWellFormed())));
  }
});

test('names with vowel signs (Hindi, Bengali, Thai) are not taken for one another: in a row that has moved up, on the screen, in a job like an earlier one', () => {
  const { beside, otherRow, plain } = require('../src/rows'); const { likeIt } = require('../src/habits');
  const rows = (l) => l.flatMap((w, k) => [{ name: `text ${plain(w)}`, words: w, y: 100 + 40 * k }, { name: 'button x', words: '', y: 100 + 40 * k }]);
  for (const [a, b, c] of [['सीता', 'सोता', 'सूती'], ['রানা', 'রিনা', 'রেণু'], ['มานี', 'มาโน', 'มานะ']]) {
    const was = beside(rows([a, b, c]), { name: 'button x', y: 140 }); assert.ok(was, `${b} has a name`); assert.strictEqual(otherRow(was, rows([a, b, c]), { name: 'button x', y: 140 }), ''); assert.strictEqual(otherRow(was, rows([b, c]), { name: 'button x', y: 140 }), plain(c));
  }
  const v = words([N(0, -1, 'AXWindow', 'W', 0, 30, 900, 700), N(1, 0, 'AXTextField', 'दिन', 100, 100, 200, 24, { value: 'दान' }), N(2, 0, 'AXButton', 'सीता', 100, 200, 80, 24)], { lines: [{ text: 'सोता', x: 110, y: 400, w: 60, h: 16 }] });
  assert.match(v, /"दिन" field = "दान"/); assert.match(v, /"सोता"/);
  const kept = [{ task: 'রানা কে মেইল পাঠাও', way: [{ action: 'open', app: 'Mail' }] }]; assert.ok(likeIt('রানা কে মেইল পাঠাও', kept)); assert.strictEqual(likeIt('নতুন ফোল্ডার বানাও', kept), null);
  assert.deepStrictEqual([plain('❤️'), plain('Café'), plain('1️⃣ One')], ['', 'café', '1 one'], 'a sign is no word, and an accent is written in two ways');
});

test('a click by name takes the control with that name, not one whose name differs in a vowel sign; a name written with a loose accent is found', async () => {
  const { ui, text } = require('./helpers/screen'); const click = async (labels, name) => { const u = ui({ controls: labels.map((title, k) => ({ role: 'AXButton', title, x: 100, y: 100 + 60 * k, w: 90, h: 30 })) }); await u.tools.call('swoopdive_start', { task: `click ${name}` }); const r = await u.tools.call('swoopdive_step', { action: 'click', name }); await u.tools.call('swoopdive_stop', {}); return { did: u.did.filter((d) => d[0] === 'click').map((d) => d[1]), said: text(r) }; };
  const wrong = await click(['রিনা', 'Help'], 'রানা'); assert.deepStrictEqual(wrong.did, [], wrong.said); assert.deepStrictEqual((await click(['রিনা', 'রানা'], 'রানা')).did, ['রানা']);
  const loose = await click(['U\u0308bersicht.pdf', 'Help'], '\u00DCbersicht.pdf'); assert.deepStrictEqual(loose.did.map((x) => x.normalize('NFC')), ['\u00DCbersicht.pdf'], loose.said);
});

test('a file name with loose accents is told as an AI writes it, and waiting for it ends when it is there', async () => {
  const loose = 'U\u0308bersicht Mai'; const nodes = [N(0, -1, 'AXWindow', 'Docs', 0, 30, 900, 700), T(1, 0, loose, 100, 100), T(2, 0, `${loose} ${'x'.repeat(60)}`, 100, 200)]; const v = words(nodes); assert.strictEqual(v, v.normalize('NFC')); assert.match(v, /\u00DCbersicht Mai/);
  const { ui, text } = require('./helpers/screen'); const u = ui({ controls: [{ role: 'AXStaticText', value: loose, title: loose, x: 100, y: 100, w: 120, h: 20 }] }); await u.tools.call('swoopdive_start', { task: 'open the overview' }); const t = Date.now(); const r = await u.tools.call('swoopdive_step', { action: 'wait', text: '\u00DCbersicht Mai', ms: 3000 }); await u.tools.call('swoopdive_stop', {});
  assert.ok(Date.now() - t < 1500, `it stood there and was waited for ${Date.now() - t} ms: ${text(r)}`);
});

test('rows whose words hold a number like 1,200 keep their place and their name, so a click in a row that has moved up is stopped', () => {
  const { beside, otherRow, ofLines } = require('../src/rows'); const screen = (l) => ofLines(l.flatMap((w, k) => [`row: ${w} 100,${100 + 40 * k}`, `"Remove" button 440,${100 + 40 * k}`])); const all = ['Ana | 1,200 points', 'Bob | 2,300 points (new)', 'Cem | 3,400 points'];
  assert.deepStrictEqual(ofLines([...all.slice(0, 1).map((w) => `row: ${w} 100,300`), '"Net 12,5 kg" text 100,340', '"-1,5 °C" text -100,-340 (covered)']).map((i) => [i.words, i.y]), [['Ana | 1,200 points', 300], ['Net 12,5 kg', 340], ['-1,5 °C', -340]]);
  const me = { name: 'button remove', y: 140 }; const was = beside(screen(all), me); assert.ok(was, 'Bob\'s row has a name'); assert.strictEqual(otherRow(was, screen(all), me), ''); assert.match(otherRow(was, screen([all[0], all[2]]), me), /cem/);
});

test('the comma of thousands is no button of a calculator: 1,250 times 3 is not 3.75', () => {
  const { signsIn } = require('../src/keypad'); const s = (t, p) => signsIn(t, p).join('');
  assert.deepStrictEqual(['1,250*3', '1,000,000/4\n', '1.234,50+1', '1,234.50+1', '12.5*2', '1,5/2', '0,250*4', '.5+1', '5.', '1.250*2', '12,50+3'].map((t) => s(t, 'Point')), ['1250*3', '1000000/4=', '1234.50+1', '1234.50+1', '12.5*2', '1.5/2', '0.250*4', '.5+1', '5.', '1.250*2', '12.50+3']);
  assert.strictEqual(s('1,250*3', 'Komma'), '1.250*3', 'where the button is a comma it stands before the decimals'); assert.strictEqual(s('1.000.000/4', 'Komma'), '1000000/4');
});

test('a sum with thousands is clicked on the calculator without its commas', async () => {
  const { computer, button } = require('./helpers/computer'); const CALC = { name: 'Calculator', bundleId: 'com.apple.calculator', pid: 7 }; const labels = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'Multiply', 'Equals', 'Point'];
  const keys = labels.map((l, i) => ({ ...button(l, 60 + 40 * (i % 5), 100 + 40 * Math.floor(i / 5)), app: CALC })); const pc = computer({ front: CALC, controls: keys, native: { front: async () => CALC } });
  await pc.begin('1,250 times 3'); await pc.do('type', { text: '1,250*3\n' }); assert.deepStrictEqual(pc.calls.filter((c) => /click|type/.test(c[0])).map((c) => (keys.find((k) => k.x === c[1].x && k.y === c[1].y) || {}).label), ['1', '2', '5', '0', 'Multiply', '3', 'Equals']); await pc.end();
});

test('a page with two fields that have no name is still when nothing happens on it; a box that was ticked is a change', () => {
  const { buildWebSnapshot, diffWeb } = require('../src/web'); const page = (refs) => buildWebSnapshot({ url: 'https://shop.example/', title: 'Shop', refs: refs.map((r, k) => ({ ref: `@e${k + 1}`, bbox: { x: 0, y: 30 * k, w: 100, h: 20 }, ...r })) });
  const two = [{ role: 'textbox', value: '12' }, { role: 'textbox', value: '34' }, { role: 'checkbox', name: 'Gift', checked: false }, { role: 'button', name: 'Pay', disabled: true }]; const d = (l) => { const x = diffWeb(page(two), page(l)); return [x.any, x.added.length, x.removed.length, x.changed.map((e) => e.id)]; };
  assert.deepStrictEqual(d(two), [false, 0, 0, []]); assert.deepStrictEqual(d([two[0], { ...two[1], value: '35' }, two[2], two[3]]), [true, 0, 0, ['e2']]); assert.deepStrictEqual(d([two[0], two[1], { ...two[2], checked: true }, { ...two[3], disabled: false }]), [true, 0, 0, ['e3', 'e4']]);
  assert.deepStrictEqual(d([...two, { role: 'textbox', value: '' }]), [true, 1, 0, []]); assert.deepStrictEqual(d(two.slice(1)), [true, 0, 1, ['e1']]);
});

test('every color name that the screen is told with can be said back', () => {
  const { colorOf, nameOfColor } = require('../src/colors'); const said = new Set(); for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 15) for (let b = 0; b < 256; b += 15) said.add(nameOfColor([r, g, b]));
  assert.ok(said.has('light blue') && said.has('dark gray')); for (const n of said) { const c = colorOf(n); assert.ok(c, `"${n}" is no color`); assert.strictEqual(nameOfColor(c), n); }
  assert.deepStrictEqual([colorOf('light'), colorOf('dark black'), colorOf('light house'), colorOf('red'), colorOf('#abc')], [null, null, null, [220, 40, 40], [170, 187, 204]]);
});

test('"open text edit" opens TextEdit at once, also said in two words', () => {
  const { meant, stepsFor, installed } = require('../src/simple'); const list = (d) => (d === '/System/Applications' ? ['TextEdit', 'FaceTime', 'System Settings'].map((n) => ({ name: `${n}.app`, isDirectory: () => true })) : []); const apps = installed({ platform: 'darwin', list });
  for (const [t, app] of [['open text edit', 'TextEdit'], ['open Face Time', 'FaceTime'], ['open TextEdit', 'TextEdit'], ['open systemsettings', 'System Settings']]) assert.deepStrictEqual(stepsFor(meant(t), {}, { platform: 'darwin', apps }), [{ action: 'open', app }], t);
  assert.strictEqual(stepsFor(meant('open text editor'), {}, { platform: 'darwin', apps }), null, 'something else is a job for the AI');
});

test('a window on a screen that stands above the one with the menu bar: its text is told, only the words of the bar itself are not', () => {
  const menus = ['App', 'File', 'Edit'].map((title, k) => ({ title, bar: true, x: 10 + 50 * k, y: 0, w: 48, h: 24 })); const line = (text, y) => ({ text, x: 100, y, w: 200, h: 16 });
  const told = (top) => screenWords({ snapshot: buildSnapshot(raw([N(0, -1, 'AXWindow', 'Report', 0, top + 40, 1000, 700), N(1, 0, 'AXButton', 'Next', 20, top + 60, 60, 24)])), menus, frame: { ...FRAME, originY: top }, lines: [line('Total of all shops', top + 300), line('Battery', 4)] }).text;
  assert.match(told(-800), /"Next" button 50,72/); assert.match(told(-800), /"Total of all shops" 200,308/); assert.match(told(0), /"Total of all shops" 200,308/); assert.doesNotMatch(told(0), /Battery/);
});

test('"more elements exist" is only said when some were left out, not when a control and its own text were told as one', () => {
  const { renderSnapshot } = require('../src/ax-snapshot'); const nodes = [N(0, -1, 'AXWindow', 'W', 0, 0, 900, 700), ...Array.from({ length: 12 }, (_, k) => [N(1 + 2 * k, 0, 'AXButton', `Key ${k}`, 10, 40 * k, 80, 30), T(2 + 2 * k, 1 + 2 * k, `Key ${k}`, 10, 40 * k)]).flat()];
  const all = buildSnapshot(raw(nodes)); assert.strictEqual(all.elements.filter((e) => /Key/.test(e.label)).length, 12); assert.strictEqual(all.stats.truncated, false); assert.doesNotMatch(renderSnapshot(all), /more elements exist/);
  const few = buildSnapshot(raw(nodes), { maxElements: 10 }); assert.strictEqual(few.stats.truncated, true); assert.match(renderSnapshot(few), /more elements exist/);
});

test('a way that went well is told again as it was: with its held keys, a long text not as if it ended early, and not at all when one line stood for many', () => {
  const { wayOf, asLines } = require('../src/habits'); const { readLine } = require('../src/hand-lines'); const steps = [{ action: 'click', name: 'A.txt' }, { action: 'click', name: 'B.txt', hold: 'cmd' }, { action: 'key', combo: 'cmd+c' }];
  assert.deepStrictEqual(asLines(wayOf(steps, 'copy both')).flatMap((l) => readLine(l).steps), steps, 'without the held key only the second one is chosen');
  const text = 'word '.repeat(40).trim(); assert.match(asLines(wayOf([{ action: 'type', text }], `write ${text}`))[0], /^type (?:word ){24}…$/); assert.deepStrictEqual(asLines(wayOf([{ action: 'type', text: 'hello\n' }], 'write hello')), ['type hello\\n']);
  assert.strictEqual(wayOf(readLine('each 591 240 x10: click {text}').steps, 'play'), null, '"click {text}" alone says nothing');
});

test('an app whose file name has a sign nobody sees or a loose accent is opened by the name one says', () => {
  const { meant, stepsFor, installed } = require('../src/simple'); const names = ['\u200EWhatsApp', 'U\u0308bersicht']; const apps = installed({ platform: 'darwin', list: (d) => (d === '/Applications' ? names.map((n) => ({ name: `${n}.app`, isDirectory: () => true })) : []) });
  assert.deepStrictEqual(['open WhatsApp', 'open Whatsapp', '\u00F6ffne \u00DCbersicht'].map((t) => (stepsFor(meant(t), {}, { platform: 'darwin', apps }) || [{}])[0].app), [names[0], names[0], names[1]]);
});

test('the open list of a combo box (Windows) that hangs out of its small window is told and clicked, also when it is a window of its own as well', async () => {
  const { normalizeTree, winRole } = require('../src/native'); const items = (i, p) => ['Small', 'Medium', 'Large'].map((t, k) => N(i + k, p, 'ListItem', t, 110, 240 + 20 * k, 180, 20, { actions: ['Press'] }));
  const own = (role) => [N(0, -1, 'Window', 'Page size', 100, 100, 300, 160), N(1, -1, 'Window', '', 110, 232, 180, 84, { popup: true }), N(2, 0, role, 'Size', 110, 210, 180, 22), ...items(10, 2), ...items(20, 1)]; const snap = (l) => buildSnapshot(normalizeTree(raw(l), winRole), { maxElements: 500 });
  for (const l of [own('ComboBox'), own('ComboBox').filter((n) => n.i !== 1 && n.i < 20), own('Group')]) { const v = screenWords({ snapshot: snap(l), frame: FRAME }).text; for (const [t, y] of [['Small', 250], ['Medium', 270], ['Large', 290]]) assert.strictEqual(v.split(`"${t}" row 200,${y}`).length, 2, `${t}\n${v}`); }
  assert.deepStrictEqual(snap(own('ComboBox')).away, [], 'nothing of it is out of view');
  const { ui, text } = require('./helpers/screen'); const u = ui({ W: 400, H: 260, controls: [{ role: 'AXPopUpButton', nativeRole: 'ComboBox', title: 'Size', x: 110, y: 210, w: 180, h: 22 }, { p: 1, role: 'AXRow', title: 'Large', actions: ['Press'], x: 110, y: 280, w: 180, h: 20 }] });
  await u.tools.call('swoopdive_start', { task: 'choose Large' }); const r = await u.tools.call('swoopdive_step', { action: 'click', name: 'Large' }); await u.tools.call('swoopdive_stop', {}); assert.deepStrictEqual(u.did.filter((d) => d[0] === 'click').map((d) => d.slice(1, 4)), [['Large', 200, 290]], text(r));
});

test('a cell that has the keyboard is told beside the button of the same name in it, and a heading in view when its link is not', () => {
  const page = (cell, button) => [N(0, -1, 'AXWindow', 'May', 0, 30, 900, 700), N(1, 0, 'AXCell', '15', 100, 100, 300, 40, cell), N(2, 1, 'AXButton', '15', 110, 110, 30, 20, button)];
  assert.match(words(page({ focused: true }, {})), /"15" cell 250,120 has the keyboard\n"15" button 125,120/); assert.strictEqual(buildSnapshot(raw(page({ focused: true }, {}))).focus.inView, true); assert.doesNotMatch(words(page({}, {})), /cell/);
  assert.match(words(page({}, { off: true })), /"15" cell 250,120/); assert.doesNotMatch(words(page({ off: true }, { off: true })), /15/);
});

test('a remembered way does not cut an emoji in two either: the next job like it would be refused', () => {
  const { wayOf, asLines } = require('../src/habits'); const long = (n) => `${'a'.repeat(n)}${'\u{1F600}'.repeat(4)}`;
  for (const k of [0, 1]) { const l = asLines(wayOf([{ action: 'click', name: long(78 + k) }, { action: 'type', text: long(118 + k) }], `write ${long(118 + k)}`)); assert.strictEqual(l.length, 2); for (const x of l) assert.ok(x.isWellFormed(), x); }
});
