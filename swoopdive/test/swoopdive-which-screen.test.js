'use strict';
/** "Which screen": the arithmetic of several displays (left of and above the main one, other scales), what the AI gets of the others, and a display that is unplugged. */
require('./helpers/seal');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { createChoice } = require('../src/choice'); const { createWhichScreen, named, onlyOn } = require('../src/which-screen'); const { createMacNative } = require('../src/native-mac'); const { createWinNative, createLinuxNative } = require('../src/native');

const MAIN = { key: 'A', name: 'Built-in', main: true, x: 0, y: 0, w: 1440, h: 900, scale: 2 }; const LEFT = { key: 'B', name: 'Desk', x: -1920, y: -180, w: 1920, h: 1080, scale: 1 }; const ABOVE = { key: 'C', name: 'Desk', x: 200, y: -1200, w: 1600, h: 1200, scale: 1.5 };
const file = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'screen-')), 'window-and-screen.json'); const choice = (screen) => { const c = createChoice({ file: file(), keepMs: 0 }); if (screen) c.write({ screen }); return c; };
const win = (i, title, x, y, w = 600, h = 400) => ({ i, p: -1, d: 0, role: 'AXWindow', title, x, y, w, h }); const btn = (i, p, title, x, y) => ({ i, p, d: 1, role: 'AXButton', title, x, y, w: 80, h: 24 });

test('displays are told apart by where they stand, also with the same name', () => {
  assert.deepStrictEqual(named([MAIN, LEFT, ABOVE]).map((d) => d.label), ['Built-in (main screen)', 'Desk (left)', 'Desk (above)']); assert.deepStrictEqual(named([MAIN, { ...LEFT, key: 'D', x: 1440 }, { ...LEFT, key: 'E', x: 3360 }]).map((d) => d.label), ['Built-in (main screen)', 'Desk (right)', 'Desk (right, 3)']); assert.deepStrictEqual(named([]), []);
});
test('the controls are those of the chosen display; a window belongs to the one with its middle, also at negative places', () => {
  const t = { focusedWindow: 'Main', focus: { role: 'AXTextField', x: 300, y: 300, w: 100, h: 20 }, nodes: [win(0, 'Main', 100, 100), btn(1, 0, 'On main', 120, 120), win(2, 'Left', -1800, -100), btn(3, 2, 'On left', -1700, -50), win(4, 'Over the edge', -200, 100), btn(5, 4, 'Mostly right', 100, 150), { i: 6, p: -1, role: 'AXMenuBar', title: 'bar' }] };
  const left = onlyOn(t, LEFT); assert.deepStrictEqual(left.tree.nodes.map((n) => n.title), ['Left', 'On left', 'bar']); assert.deepStrictEqual(left.away.map((n) => n.title), ['Main', 'Over the edge']); assert.strictEqual(left.tree.focusedWindow, ''); assert.strictEqual(left.tree.focus, undefined);
  const main = onlyOn(t, MAIN); assert.deepStrictEqual(main.tree.nodes.map((n) => n.title), ['Main', 'On main', 'Over the edge', 'Mostly right', 'bar']); assert.strictEqual(main.tree.focusedWindow, 'Main'); assert.ok(main.tree.focus);
});
/** A made-up helper with these displays; `asked`: what it was asked. */
function desk(which, { screens = [MAIN, LEFT, ABOVE], tree = null, moved = null } = {}) {
  const asked = []; const s = { screens, tree, asked, said: [], told: [] }; const helper = { call: async (cmd, a = {}) => { asked.push([cmd, a]); if (cmd === 'screens') return { ok: true, screens: s.screens }; if (cmd === 'ax_tree') return s.tree ? s.tree() : { ok: true, nodes: [] }; if (cmd === 'to_screen') return moved ? moved(a) : { ok: true, there: false }; return { ok: true }; } };
  s.file = choice(which); s.w = createWhichScreen({ choice: s.file, every: 1e9 }); s.n = s.w.wrap(createMacNative({ helper, always: s.w.extra })); s.begin = () => s.w.begin(s.n, { say: (t) => s.said.push(t), tell: (t) => s.told.push(t) }); return s;
}
test('the picture is asked for with the key of the display on all three systems, and without a choice as before', async () => {
  for (const make of [createMacNative, createWinNative, (o) => createLinuxNative({ ...o, bin: '/x/helper' })]) { const asked = []; const helper = { call: async (cmd, a) => { asked.push([cmd, a]); return { ok: true, screens: [MAIN, LEFT] }; } }; const c = choice({ key: 'B', name: 'Desk' }); const w = createWhichScreen({ choice: c }); const n = w.wrap(make({ helper, always: w.extra })); await n.watchStart({ fps: 4 }); c.write({ screen: null }); await n.watchStart({ fps: 4 }); const [a, b] = asked.filter((x) => x[0] === 'watch_start').map((x) => x[1]); assert.strictEqual(a.display, 'B'); assert.strictEqual(b.display, undefined); }
});
test('clicks, pulls and turns of the wheel go to that display only', async () => {
  const s = desk({ key: 'B', name: 'Desk' }); await s.begin(); await s.n.clickAt({ x: -1900, y: -170 }); await s.n.drag({ x: -1000, y: 100, x2: -500, y2: 300 }); await s.n.key({ combo: 'a' });
  await assert.rejects(() => s.n.clickAt({ x: 10, y: 10 }), /not on the screen the person has chosen/); await assert.rejects(() => s.n.drag({ x: -1000, y: 100, x2: 40, y2: 100 }), /not on the screen/); await assert.rejects(() => s.n.scroll({ x: -100, y: 950, dy: 3 }), /not on the screen/); assert.strictEqual(s.asked.filter((x) => x[0] === 'click').length, 1);
});
test('a window that opens on another display is brought over; where that is not possible the AI is told where it is', async () => {
  let at = [win(0, 'New', 100, 100), btn(1, 0, 'OK', 120, 120)]; const tree = () => ({ ok: true, app: { name: 'Mail', pid: 5 }, focusedWindow: 'New', nodes: at }); const s = desk({ key: 'B', name: 'Desk' }, { tree, moved: () => { at = [win(0, 'New', -1500, 0), btn(1, 0, 'OK', -1480, 20)]; return { ok: true, moved: true, there: true }; } }); await s.begin();
  const t = await s.n.tree({}); assert.deepStrictEqual(t.nodes.map((n) => n.title), ['New', 'OK']); assert.strictEqual(t.nodes[1].x, -1480); assert.deepStrictEqual(s.asked.find((x) => x[0] === 'to_screen')[1].display, 'B'); assert.deepStrictEqual(s.said, []);
  const f = desk({ key: 'B', name: 'Desk' }, { tree: () => ({ ok: true, app: { name: 'Mail', pid: 5 }, focusedWindow: 'New', nodes: [win(0, 'New', 100, 100), btn(1, 0, 'OK', 120, 120)] }) }); await f.begin(); assert.deepStrictEqual((await f.n.tree({})).nodes, []); await f.n.tree({}); assert.strictEqual(f.asked.filter((x) => x[0] === 'to_screen').length, 1, 'asked once, not at every look'); assert.strictEqual(f.said.length, 1); assert.match(f.said[0], /"New" is on another screen/);
});
test('unplugged: automatic again, and one sentence to the person', async () => {
  const s = desk({ key: 'B', name: 'Desk' }); await s.begin(); assert.strictEqual(s.w.on(), true); s.screens = [MAIN]; await s.n.watchStart({}); await s.n.watchStart({});
  assert.strictEqual(s.w.on(), false); assert.deepStrictEqual(s.told, ['The screen "Desk" is not connected any more. SwoopDive uses the screens automatically again.']); assert.strictEqual(s.file.read().screen, null, 'and so say the settings'); assert.strictEqual(s.asked.filter((x) => x[0] === 'watch_start').pop()[1].display, undefined); await s.n.clickAt({ x: 10, y: 10 });
});
test('a helper that does not answer for a moment changes nothing', async () => {
  const s = desk({ key: 'B', name: 'Desk' }); await s.begin(); s.screens = []; await s.n.watchStart({}); assert.strictEqual(s.w.on(), true); assert.deepStrictEqual(s.told, []);
});
