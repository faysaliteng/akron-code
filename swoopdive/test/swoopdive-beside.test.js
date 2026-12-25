'use strict';
require('./helpers/seal');
/** A pointer of its own beside the person: they go on with their mouse, their keyboard and the app they have in front. */
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events'); const { PassThrough } = require('stream');
const { computer, button, tick, APP } = require('./helpers/computer');
const { createMacNative } = require('../src/native-mac');
const gate = require('../src/gate');

const beside = (more = {}) => { const on = []; return { on, native: { beside: (x) => { on.push(x); return null; }, person: async () => ({ ok: true, front: { name: 'Mail', bundleId: 'com.mail', pid: 99 } }), ...more } }; };

/** All that was written, in one text: Node 26 hands out one piece with each read. */
const whole = (s) => { let t = null; for (let c = s.read(); c !== null; c = s.read()) t = (t || '') + c; return t; };
test('mac: every request says that SwoopDive works beside the person, and in which app; a fresh helper is told the same', async () => {
  const log = []; let answers = 0; const helper = { available: () => true, stop: () => log.push('new process'), call: async (cmd, a = {}) => { log.push([cmd, a.beside]); return { ok: true, ...(a.beside == null ? {} : { own: ++answers === 1 ? 55 : 77 }) }; } };
  const n = createMacNative({ helper }); await n.front(); assert.strictEqual(n.isBeside(), false); n.beside(true); assert.strictEqual(n.isBeside(), true);
  await n.front(); await n.clickAt({ x: 1, y: 2 }); await n.key({ combo: 'cmd+l' }); n.beside(true); await n.type({ text: 'a' }); await n.beside(false); await n.front();
  assert.deepStrictEqual(log, [['front', undefined], ['front', 0], ['click', 55], ['key', 77], ['type', 77], ['person', undefined], ['front', undefined]], 'the last one tells the helper that it is over');
});

test('live: beside the person from the start to the end; in the older way when that is asked for or not possible', async () => {
  const b = beside(); const told = []; const hud = { label() {}, cursor() {}, clear() {}, beside: (x) => told.push(x) };
  const pc = computer({ controls: [button('Go', 100, 100)], native: b.native, deps: { hud } }); await pc.begin('press go'); assert.deepStrictEqual(b.on, [true]); await pc.do('click', { name: 'Go' }); await pc.end(); assert.deepStrictEqual([b.on, told], [[true, false], [true]]);
  const c = beside(); const old = computer({ controls: [], native: c.native, deps: { ownPointer: false, hud } }); await old.begin('x'); await old.end(); assert.deepStrictEqual([c.on, told[1]], [[], false]);
});

test('live: what the person does elsewhere holds nothing up; their click or key in the very app does, their mere mouse never', async () => {
  let cb = null; const monitor = { start() {}, stop() {}, on: (f) => { cb = f; return () => {}; } }; let at = { name: 'Mail', pid: 99 }; let asked = 0;
  const b = beside({ person: async () => { asked++; return { ok: true, front: at }; } }); const pc = computer({ controls: [button('Go', 100, 100), button('Next', 200, 100)], native: b.native, deps: { monitor } }); await pc.begin('press go');
  const input = async (kind) => { cb({ type: 'input', kind, at: pc.now() }); for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); }; const paused = () => pc.events.some((e) => e.kind === 'paused');
  await pc.do('click', { name: 'Go' }); await input('mouse'); assert.strictEqual(asked, 0, 'a mouse that moves is not even looked at'); await input('key'); await input('click'); assert.deepStrictEqual([asked, paused()], [2, false]);
  assert.strictEqual((await pc.do('click', { name: 'Next' })).ok, true); at = APP; await input('click'); assert.strictEqual(paused(), true, JSON.stringify(pc.events.map((e) => e.kind))); await pc.end();
});

test('live: menus of an app that is not in front are opened for SwoopDive alone, and their entries are told', async () => {
  const at = (title, y, o = {}) => ({ title, x: 60, y, w: 240, h: 22, enabled: true, bar: false, beside: true, more: false, mark: false, ...o }); const bar = at('Format', 0, { bar: true, w: 50, h: 24, more: true }); let items = [bar]; let looked = 0;
  const b = beside({ menus: async () => ({ ok: true, own: true, items }), hit: async () => { looked++; return { ok: true, hit: true, pid: 5, app: { name: 'Somebody else', pid: 5 }, node: { role: 'AXButton', title: 'Pay now' } }; } });
  const pc = computer({ controls: [], native: b.native }); pc.after = (n, o) => { if (o.menu && o.y < 24) items = [bar, at('Font', 24, { more: true }), at('Bold', 46, { mark: true }), at('Table…', 68), at('Copy style', 90, { enabled: false })]; }; await pc.begin('make it bold');
  const r = await pc.do('click', { name: 'Format' }); assert.deepStrictEqual([r.ok, r.entries, r.under], [true, 'Font | Bold | Table…', 'menu bar item "Format"']); const t = await pc.do('click', { name: 'Table…' }); assert.deepStrictEqual([t.ok, t.entries], [true, undefined]);
  assert.deepStrictEqual(pc.calls.filter((c) => c[0] === 'click').map((c) => [c[1].x, c[1].y, c[1].menu]), [[85, 12, true], [180, 79, true]]); assert.strictEqual(looked, 0, 'what the person has at that place is not what is clicked');
  assert.strictEqual((await pc.do('click', { name: 'Bold', on: true })).already, 'on'); await pc.end();
  // After the pause before something that cannot be undone, the menu itself is looked at again, not that place on the person's screen.
  items = [bar, at('Delete Page', 24)]; const d = computer({ controls: [], native: b.native, deps: { confirm: async () => true } }); await d.begin('delete the page'); assert.strictEqual((await d.do('click', { name: 'Delete Page' })).ok, true); await d.end();
});

test('live: the menu that is open for SwoopDive is seen on the screen, until something is chosen or done elsewhere', async () => {
  const at = (title, y, o = {}) => ({ title, x: 60, y, w: 240, h: 22, enabled: true, bar: false, beside: true, more: false, mark: false, ...o }); const bar = at('View', 0, { bar: true, w: 50, h: 24, more: true }); let items = [bar]; const seen = []; let told = null;
  const b = beside({ menus: async () => ({ ok: true, own: true, items }), clickAt: async (o) => { const opens = o.y < 24; items = opens ? [bar, at('Basic', 24, { mark: true }), at('Scientific', 46), at('Convert', 68, { enabled: false })] : [bar]; return told && opens ? { ok: true, menu: told } : { ok: true }; } });
  const pc = computer({ controls: [button('7', 300, 300)], native: b.native, deps: { hud: { menu: (l) => seen.push(l.map((m) => m.title).join()) } } }); await pc.begin('scientific mode');
  await pc.do('click', { name: 'View' }); assert.deepStrictEqual(seen, ['Basic,Scientific,Convert'], 'also what cannot be chosen now'); await pc.do('click', { name: 'Scientific' }); assert.deepStrictEqual(seen.slice(1), ['']);
  await pc.do('click', { name: '7' }); assert.strictEqual(seen.length, 2, 'nothing is told when none is open'); told = 'View'; const r = await pc.do('click', { x: 85, y: 12 }); assert.strictEqual(r.entries, 'Basic | Scientific', 'a click at its place in the menu bar opens it too'); assert.strictEqual(seen.length, 3);
  await pc.do('key', { combo: 'escape' }); assert.deepStrictEqual(seen.slice(3), ['']); await pc.end();
});

test('live: a check mark in a menu decides only when the app has had the time to set it', async () => {
  const at = (title, y, o = {}) => ({ title, x: 60, y, w: 240, h: 22, enabled: true, bar: false, beside: true, more: false, mark: false, ...o }); const bar = at('Format', 0, { bar: true, w: 50, h: 24, more: true }); let pc = null; let open = false; let changed = -1e9; let bold = false; let chosen = 0;
  const b = beside({ menus: async () => ({ ok: true, own: true, items: open ? [bar, at('Bold', 24, { mark: pc.now() - changed > 1100 ? bold : !bold })] : [bar] }), clickAt: async (o) => { if (o.y < 24) open = true; else if (open) { open = false; bold = !bold; changed = pc.now(); chosen++; } return { ok: true }; } });
  pc = computer({ controls: [], native: b.native }); await pc.begin('make it bold'); await pc.do('click', { name: 'Format' }); await pc.do('click', { name: 'Bold', on: true }); assert.deepStrictEqual([bold, chosen], [true, 1]);
  await pc.do('click', { name: 'Format' }); assert.strictEqual((await pc.do('click', { name: 'Bold', on: true })).already, 'on', 'a second click would have undone it'); assert.deepStrictEqual([bold, chosen], [true, 1]); await pc.end();
});

test('the sign: the entries of a menu go to the overlay with their places, at most 300', async () => {
  const { createBadge, createSign } = require('../src/badge'); let c = null; const b = createBadge({ binPath: '/x', platform: 'darwin', spawnFn: () => { c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.kill = () => {}; return c; } }); b.show('n'); whole(c.stdin);
  const { hud } = createSign(b); hud.menu([{ title: 'Basic', x: 1, y: 2, w: 3, h: 4, mark: true, bar: false, beside: true }]); assert.deepStrictEqual(JSON.parse(String(whole(c.stdin))), { menu: [{ title: 'Basic', x: 1, y: 2, w: 3, h: 4, enabled: true, mark: true, more: false }] });
  hud.menu([]); assert.deepStrictEqual(JSON.parse(String(whole(c.stdin))), { menu: [] }); hud.menu(Array.from({ length: 900 }, () => ({ title: 'x' }))); assert.strictEqual(JSON.parse(String(whole(c.stdin))).menu.length, 300); b.hide();
});

test('live: a wheel turns over its place, since there is no mouse lying there', async () => {
  const b = beside(); const pc = computer({ controls: [], native: b.native }); await pc.begin('scroll down'); await pc.do('scroll', { x: 300, y: 200, dy: 5 }); const s = pc.calls.find((c) => c[0] === 'scroll')[1]; assert.deepStrictEqual([s.x, s.y, s.dy], [300, 200, -5]); await pc.end();
});

test('the pointer: it is told that it works beside the person, also a new one, and it goes along with every move', async () => {
  const { createBadge, withPointer } = require('../src/badge'); const made = []; const spawnFn = () => { const c = new EventEmitter(); c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.kill = () => c.emit('exit', 0); made.push(c); setTimeout(() => c.stdout.write('{"evt":"ready","pid":5}\n'), 5); return c; };
  const b = createBadge({ binPath: '/x', spawnFn, platform: 'darwin' }); b.show('n'); await b.ready(); b.beside(true); assert.match(String(whole(made[0].stdin)), /\{"beside":true\}/); made[0].emit('exit', 1); await b.ready(); await new Promise((r) => setTimeout(r, 5)); assert.match(String(whole(made[1].stdin)), /\{"beside":true\}/, 'a new one too'); b.close && b.close();
  const log = []; const w = withPointer({ move: async (a) => { log.push(['moved', a.x]); } }, { cursor: (c) => log.push(['shown', c.x]), ready: async () => true }); await w.native.move({ x: 5, y: 6 }); assert.deepStrictEqual(log, [['shown', 5], ['moved', 5]]);
});

test('open: a window that is there is worked in where it lies, another app starts behind the person\'s', async () => {
  const dd = require('..'); const log = []; let there = true; const native = { isBeside: () => true, activate: async (n, o) => { log.push([n, o.waitMs]); if (!there) { there = true; throw new Error('no window'); } return { ok: true }; } };
  const run = []; const cp = require('child_process'); const real = cp.execFile; cp.execFile = (bin, args, o, done) => { run.push([bin, ...args]); done(null); };
  try { const open = dd.defaultOpenApp('darwin', native); assert.strictEqual((await open('Notes')).front, true); assert.deepStrictEqual(run, []); there = false; assert.strictEqual((await open('Notes')).front, true); assert.deepStrictEqual(run, [['/usr/bin/open', '-g', '-a', 'Notes']]); } finally { cp.execFile = real; }
});

test('rules: the Format menu is about text; on a disk it still asks', () => {
  const go = (label, role, kind, app) => gate.decide({ command: { cmd: 'click', x: 1, y: 1, id: 'under' }, element: { id: 'under', role, kind, label, value: '', enabled: true, actions: [] }, app }).verdict; const edit = { name: 'TextEdit', bundleId: 'com.apple.TextEdit' }; const disk = { name: 'Disk Utility', bundleId: 'com.apple.DiskUtility' };
  assert.deepStrictEqual([go('Format', 'AXMenuBarItem', 'menu bar item', edit), go('Format', 'AXButton', 'button', edit), go('Format…', 'AXMenuItem', 'menu item', edit)], ['allow', 'allow', 'allow']);
  assert.deepStrictEqual([go('Why Sleep Matters 3', 'AXMenuItem', 'menu item', edit), go('Sleep', 'AXMenuItem', 'menu item', edit), go('Sleep…', 'AXMenuItem', 'menu item', edit)], ['allow', 'confirm', 'confirm']);
  assert.deepStrictEqual([go('Format…', 'AXMenuItem', 'menu item', { name: 'Windows Explorer', bundleId: 'explorer.exe' }), go('Format', 'AXButton', 'button', disk), go('Format', 'AXButton', 'button', null), go('Format disk', 'AXButton', 'button', edit), go('Delete', 'AXButton', 'button', edit)], ['confirm', 'confirm', 'confirm', 'confirm', 'confirm']);
});

test('pages: a browser that SwoopDive has just begun to read is waited for once; what is scrolled away comes last', async () => {
  const { readScreen } = require('../src/screen-words'); const { buildSnapshot } = require('../src/ax-snapshot'); let n = 0; const waits = [];
  const snap = (soon, list) => ({ snap: 's', app: { name: 'Brave Browser', bundleId: 'com.brave.Browser', pid: 3 }, webSoon: soon, windowFrame: { x: 0, y: 0, w: 1200, h: 800 }, windows: [], secureFrames: [], elements: list.map((l, i) => ({ index: i, kind: 'button', label: l, value: '', enabled: true, windowIndex: 1, frame: { x: 50, y: 60 + 40 * i, w: 60, h: 20 }, center: { x: 80, y: 70 + 40 * i } })) });
  const v = await readScreen({ agent: { see: async () => ({ snapshot: n++ ? snap(0, ['Back', 'Order']) : snap(700, ['Back']) }), native: {} }, frame: { width: 1200, height: 800, scale: 1, pointsWidth: 1200, pointsHeight: 800, originX: 0, originY: 0 }, before: new Set(), sleep: async (ms) => { waits.push(ms); } }); assert.deepStrictEqual([n, waits], [2, [700]]); assert.match(v.text, /"Order"/);
  const node = (i, p, title, y, o = {}) => ({ i, p, d: 2, role: 'AXButton', title, x: 20, y, w: 80, h: 20, actions: ['Press'], ...o }); const s = buildSnapshot({ snap: 's', app: { name: 'Brave Browser', pid: 3 }, webSoon: 12, nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'W', x: 0, y: 0, w: 900, h: 700 }, node(1, 0, 'Far down', 30, { off: true }), node(2, 0, 'In view', 400)] });
  assert.strictEqual(s.webSoon, 12); assert.deepStrictEqual(s.elements.filter((e) => /Far|view/.test(e.label)).map((e) => e.label), ['In view', 'Far down']);
});

test('live: what a chosen list had covered can be clicked in the same answer; a place that changed for another reason cannot', async () => {
  const entry = { kind: 'menu item', role: 'AXMenuItem', label: 'Green hat', x: 96, y: 344 }; const size = button('Size', 96, 344); const run = async (planned, steps, before, after) => {
    const pc = computer({ controls: [{ kind: 'menu item', role: 'AXMenuItem', label: 'Blue shirt', x: 96, y: 300 }, before] }); pc.after = (n) => { if (n === 'click') pc.controls = [button('Article', 96, 296), after]; }; await pc.begin('order'); const r = await pc.do('do', { steps, ...planned }); const n = pc.clicks(); await pc.end(); return [r.ok, n]; };
  const go = [{ action: 'click', x: 96, y: 300 }, { action: 'click', x: 96, y: 344 }];
  assert.deepStrictEqual(await run({}, go, entry, size), [true, 2]); assert.deepStrictEqual(await run({}, go, button('Send', 96, 344), button('Delete all', 96, 344)), [false, 1]);
});

test('windows: the mouse is shared and the keys are not: a click or a key of the person pauses, their mouse does not', async () => {
  let cb = null; const monitor = { start() {}, stop() {}, on: (f) => { cb = f; return () => {}; } }; const on = []; const told = []; const hud = { label() {}, cursor() {}, clear() {}, beside: (...x) => told.push(x) };
  const pc = computer({ controls: [button('Go', 100, 100)], native: { beside: (x) => { on.push(x); return Promise.resolve(null); } }, deps: { monitor, hud, platform: 'win32' } }); await pc.begin('press go'); const paused = () => pc.events.some((e) => e.kind === 'paused');
  assert.deepStrictEqual([on, told], [[true], [[true, true]]]); cb({ type: 'input', kind: 'mouse', at: pc.now() }); assert.strictEqual(paused(), false); cb({ type: 'input', kind: 'click', at: pc.now() }); assert.strictEqual(paused(), true); await pc.end(); assert.deepStrictEqual(on, [true, false]);
  const { createWinNative } = require('../src/native'); const log = []; const n = createWinNative({ helper: { call: async (cmd, a) => { log.push([cmd, a]); if (cmd === 'beside') throw new Error('gone'); return { ok: true }; }, available: () => true, stop() {} } });
  assert.strictEqual(await n.beside(true), null, 'a helper that is gone does not stop the job from ending'); await n.scroll({ dy: -3, x: 5, y: 6 }); assert.deepStrictEqual(log, [['beside', { on: true }], ['scroll', { dx: 0, dy: -3, x: 5, y: 6 }]]);
});

test('pages: right after a page is opened its links have no names yet: that is waited for, and in a browser that never tells them only once', async () => {
  const { readScreen } = require('../src/screen-words'); const isBrowser = (a) => /Brave/.test(a.name); const FRAME = { width: 1200, height: 800, scale: 1, pointsWidth: 1200, pointsHeight: 800, originX: 0, originY: 0 };
  const el = (kind, label, i) => ({ index: i, kind, label, value: '', enabled: true, windowIndex: 1, frame: { x: 50, y: 60 + 40 * i, w: 60, h: 20 }, center: { x: 80, y: 70 + 40 * i } });
  const run = async (title, pages, app = 'Brave Browser') => { let n = 0; const read = []; const v = await readScreen({ isBrowser, agent: { see: async () => { const p = pages[Math.min(n++, pages.length - 1)]; return { snapshot: { snap: 's', app: { name: app, pid: 3 }, windowFrame: { x: 0, y: 0, w: 1200, h: 800 }, windows: [{ n: 1, title }], secureFrames: [], elements: p.map(([k, l], i) => el(k, l, i)) } }; }, native: { ocr: async () => { read.push(n); return { lines: [] }; } } }, frame: FRAME, before: new Set(), sleep: async () => {} }); return { n, read, text: v.text }; };
  const bar = ['button', 'Back']; const page = ['web area', 'Wiki']; const done = [bar, page, ['link', 'Moon landing']];
  const r = await run('Wiki', [[bar], [bar], [bar, page], done, done]); assert.match(r.text, /"Moon landing"/); assert.deepStrictEqual([r.n, r.read.length], [5, 2]);
  const never = await run('Old browser', [[bar]]); assert.ok(never.n > 10, String(never.n)); assert.strictEqual((await run('Old browser', [[bar]])).n, 1); assert.strictEqual((await run('Mail', [[bar]], 'Mail')).n, 1);
});

test('typing: a web address goes into a browser in one piece, other short texts key by key', async () => {
  const typed = async (app, text) => { const pc = computer({ front: app, controls: [{ ...button('Address', 100, 100), kind: 'text field', role: 'AXTextField', app }], native: { front: async () => app } }); await pc.begin('open the page'); await pc.do('type', { text }); await pc.end(); return pc.calls.filter((c) => c[0] === 'type').map((c) => [c[1].text, !!c[1].chunks]); };
  const brave = { name: 'Brave Browser', bundleId: 'com.brave.Browser', pid: 7 }; const url = 'https://en.wikipedia.org/wiki/Apollo_11\n';
  assert.deepStrictEqual(await typed(brave, url), [[url.trim(), true]]); assert.ok((await typed(brave, 'apollo 11 landing')).every((t) => !t[1])); assert.ok((await typed(APP, url)).every((t) => !t[1]));
});

test('typing: what the browser adds to an address from its history is taken away before Return', async () => {
  const brave = { name: 'Brave Browser', bundleId: 'com.brave.Browser', pid: 7 };
  const run = async (app, steps) => { const pc = computer({ front: app, controls: [{ ...button('Field', 100, 100), kind: 'text field', role: 'AXTextField', app }], native: { front: async () => app } }); await pc.begin('open the page'); for (const [n, a] of steps) { const r = await pc.do(n, a); assert.strictEqual(r.ok, true, JSON.stringify(r)); } await pc.end(); let text = ''; const out = []; for (const c of pc.calls) { if (c[0] === 'type') text += c[1].text; else if (c[0] === 'key') { if (text) out.push(text); text = ''; out.push(`<${c[1].combo}>`); } } if (text) out.push(text); return out.join(''); };
  const T = (text) => ['type', { text }]; const K = (combo) => ['key', { combo }];
  assert.strictEqual(await run(brave, [T('http://127.0.0.1:8123/\n')]), 'http://127.0.0.1:8123/<forwarddelete><return>'); assert.strictEqual(await run(brave, [T('github.com'), K('return')]), 'github.com<forwarddelete><return>');
  assert.strictEqual(await run(brave, [K('cmd+l'), T('apollo 11'), K('enter')]), '<cmd+l>apollo 11<forwarddelete><enter>', 'also words, while it is the address bar'); assert.strictEqual(await run(brave, [K('ctrl+t'), T('apollo 11\n')]), '<ctrl+t>apollo 11<forwarddelete><return>');
  assert.strictEqual(await run(brave, [T('apollo 11'), K('return')]), 'apollo 11<return>', 'a field in the page is left alone'); assert.strictEqual(await run(brave, [K('cmd+l'), ['click', { name: 'Field' }], T('apollo 11'), K('return')]), '<cmd+l>apollo 11<return>');
  assert.strictEqual(await run(brave, [K('cmd+l'), T('git'), K('down'), K('return')]), '<cmd+l>git<down><return>', 'an entry chosen from the list counts'); assert.strictEqual(await run(APP, [T('github.com\n')]), 'github.com\n', 'and other apps know nothing of it');
});

test('live: the person clicks in another window: who is in front is asked a moment later, and the job goes on', async () => {
  let cb = null; const monitor = { start() {}, stop() {}, on: (f) => { cb = f; return () => {}; } }; let clickedAt = 0; let pc = null;
  const b = beside({ person: async () => ({ ok: true, front: pc.now() - clickedAt >= 80 ? { name: 'Mail', pid: 99 } : APP }) }); pc = computer({ controls: [button('Go', 100, 100)], native: b.native, deps: { monitor } }); await pc.begin('press go');
  clickedAt = pc.now(); cb({ type: 'input', kind: 'click', at: clickedAt }); for (let i = 0; i < 20; i++) await tick(); assert.ok(!pc.events.some((e) => e.kind === 'paused')); await pc.end();
});

test('typing is seen: a sum is clicked on the buttons of the calculator, a text is written where the pointer goes', async () => {
  const { signsIn, padOf, isCalculator } = require('../src/keypad'); const CALC = { name: 'Calculator', bundleId: 'com.apple.calculator', pid: 7 };
  assert.deepStrictEqual(signsIn('63×27\n'), ['6', '3', '*', '2', '7', '=']); assert.deepStrictEqual(signsIn('1,5 / 2'), ['1', '.', '5', '/', '2']); assert.strictEqual(signsIn('sqrt(2)'), null); assert.strictEqual(signsIn(''), null);
  assert.ok(isCalculator(CALC) && isCalculator({ name: 'Rechner' }) && isCalculator({ name: 'Windows Calculator' }) && isCalculator({ name: 'x', bundleId: 'win32calc.exe' }) && !isCalculator({ name: 'Notes' }) && !isCalculator(null)); assert.strictEqual(padOf({ elements: [] }, 0), null);
  const labels = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'Multiply', 'Equals', 'Point']; const keys = labels.map((l, i) => ({ ...button(l, 60 + 40 * (i % 5), 100 + 40 * Math.floor(i / 5)), app: CALC }));
  const moves = []; const hud = { label() {}, clear() {}, pulse: () => moves.push('pulse'), cursor: (c) => moves.push([c.x, c.y, !!c.ripple]) }; const native = { front: async () => CALC };
  // 25 Dec, on Linux: all buttons of a calculator that was still starting were said to lie in one corner of its window; five clicks went there, nothing was worked out, and the job was told as done.
  const heap = computer({ front: CALC, controls: keys.map((k) => ({ ...k, x: 60, y: 100 })), native }); await heap.begin('work out'); await heap.do('type', { text: '63*27' }); assert.deepStrictEqual(heap.calls.filter((c) => /click|type/.test(c[0])).map((c) => c[1].text || 'click').join(''), '63*27', 'typed, not clicked'); await heap.end();
  const at = (l) => { const k = keys.find((e) => e.label === l); return [k.x, k.y]; };
  const pc = computer({ front: CALC, controls: keys, native, deps: { hud } }); await pc.begin('work out 63 times 27'); await pc.do('type', { text: '63*27' }); await pc.do('key', { combo: 'return' });
  assert.deepStrictEqual(pc.calls.filter((c) => /click|type|key/.test(c[0])).map((c) => [c[0], c[1].x, c[1].y]), ['6', '3', 'Multiply', '2', '7', 'Equals'].map((l) => ['click', ...at(l)]));
  assert.deepStrictEqual(moves.filter((m) => m[2]).map((m) => [m[0], m[1]]), ['6', '3', 'Multiply', '2', '7', 'Equals'].map(at), 'the pointer clicks each of them'); await pc.end();
  const plus = computer({ front: CALC, controls: keys, native }); await plus.begin('add'); await plus.do('type', { text: '1+2' }); assert.deepStrictEqual(plus.calls.filter((c) => /click|type/.test(c[0])).map((c) => c[1].text || 'click'), ['click', '+', 'click'], 'a sign without a button is typed'); await plus.end();
  moves.length = 0; let caret = 100; const note = computer({ controls: [{ ...button('Note', 300, 200), kind: 'text area', role: 'AXTextArea' }], native: { caret: async () => ({ ok: true, caret: true, x: caret += 50, y: 300, w: 1, h: 20 }) }, deps: { hud } });
  await note.begin('write hello'); await note.do('type', { text: 'hello there' }); assert.deepStrictEqual(moves[0], [153, 316, false], 'first the pointer goes to the caret'); assert.ok(moves.indexOf('pulse') > 0); await note.end();
});

test('a title that an older document has too: written by the steps themselves and standing in the new one, it is proof; not when nothing was written', async () => {
  const run = async (lands) => {
    const field = (value) => [{ ...button('Note', 300, 200), kind: 'text area', role: 'AXTextArea', focused: true, value }]; const pc = computer({ controls: field('Why sleep matters. Old text.') });
    pc.after = (name, o) => { if (name === 'key') { pc.controls = field(''); pc.window = { x: 20, y: 20, w: 800, h: 500 }; pc.controls[0].x += 20; } if (name === 'type' && lands) pc.controls[0].value += o.text; };
    await pc.begin('write a note'); const steps = [...(lands === null ? [] : [{ action: 'key', combo: 'cmd+n' }]), { action: 'type', text: 'Why sleep matters\nSleep is good.' }];
    const res = await pc.do('do', { steps, expect: 'Why sleep matters' }); await pc.end(); return res ? String(res.reason || '') : ''; };
  assert.doesNotMatch(await run(true), /proves nothing/); assert.match(await run(false), /proves nothing/); assert.match(await run(null), /proves nothing/, 'the old text alone is none');
});

test('typing: an address after a click into the address bar takes the place of the old one, also when the bar had the keyboard already', async () => {
  const front = { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 9 }; const field = (label, x, y) => ({ ...button(label, x, y), kind: 'text field', role: 'AXTextField', app: front });
  const run = async (steps, { platform = 'win32', app = front } = {}) => { const pc = computer({ front: app, controls: [{ ...field('Address and search bar', 500, 60), app }, { ...field('Email address', 500, 400), app }], deps: { platform } }); pc.title = 'about:blank'; await pc.begin('open the shop'); for (const [n, a] of steps) { const r = await pc.do(n, a); assert.strictEqual(r.ok, true, JSON.stringify(r)); } await pc.end(); return pc.calls.filter((c) => ['key', 'type'].includes(c[0])).map((c) => (c[0] === 'key' ? `<${c[1].combo}>` : c[1].text)).join('').replace('<forwarddelete>', ''); };
  const bar = ['click', { name: 'Address and search bar' }]; const T = (text) => ['type', { text }];
  assert.strictEqual(await run([bar, T('127.0.0.1:8080\n')]), '<ctrl+l>127.0.0.1:8080<return>'); assert.strictEqual(await run([bar, T('boats for sale\n')]), '<ctrl+l>boats for sale<return>', 'words to search for as well');
  assert.strictEqual(await run([bar, T('shop.example\n')], { platform: 'darwin', app: { name: 'Brave Browser', bundleId: 'com.brave.Browser', pid: 9 } }), '<cmd+l>shop.example<return>');
  assert.strictEqual(await run([bar, T('/basket\n')]), '/basket\n', 'a piece is added to what stands there'); assert.doesNotMatch(await run([['click', { name: 'Email address' }], T('sam@post.example\n')]), /ctrl\+l/, 'a field of the page is left alone');
  assert.doesNotMatch(await run([bar, T('shop.example\n')], { app: { name: 'Notes', bundleId: 'notes.exe', pid: 9 } }), /ctrl\+l/, 'only in a browser');
});

test('live: the first address of a job goes into a new tab, so that the page the user had open stays; not when the task is about that page, or the tab is empty', async () => {
  const K = (combo) => ['key', { combo }]; const T = (text) => ['type', { text }]; const GO = [K('cmd+l'), T('shop.example/\n')];
  const run = async (steps, { task = 'sign in at shop.example', title = 'My half written letter', front = { name: 'Brave Browser', bundleId: 'com.brave.Browser', pid: 9 }, platform = 'darwin' } = {}) => {
    const pc = computer({ controls: [], front, deps: { platform } }); pc.title = title; pc.after = (n, a) => { if (n === 'key' && /\+[tn]$/.test(a.combo)) { pc.title = 'New Tab'; pc.focus = { role: 'AXTextField', kind: 'text field', label: 'Address' }; } };
    await pc.begin(task); const got = []; for (const [n, a] of steps) got.push(await pc.do(n, a)); await pc.end(); return { note: got.map((r) => r.note || '').join(''), keys: pc.calls.filter((c) => ['key', 'type'].includes(c[0])).map((c) => (c[0] === 'key' ? `<${c[1].combo}>` : c[1].text)).join('').replace('<forwarddelete>', '') }; };
  const r = await run(GO); assert.strictEqual(r.keys, '<cmd+l><cmd+t>shop.example/<return>'); assert.match(r.note, /new tab/);
  assert.strictEqual((await run([...GO, K('cmd+l'), T('b.example/\n')])).keys.split('<cmd+t>').length, 2, 'only the first one');
  assert.strictEqual((await run([K('cmd+l'), K('cmd+c')])).keys, '<cmd+l><cmd+c>', 'the address of the page can still be copied');
  for (const o of [{ task: 'go to shop.example in this tab' }, { title: 'New Tab' }, { title: 'Start Page' }]) assert.strictEqual((await run(GO, o)).keys, '<cmd+l>shop.example/<return>', JSON.stringify(o));
  assert.strictEqual((await run([K('cmd+t'), T('shop.example/\n')])).keys, '<cmd+t>shop.example/<return>', 'its own tab is enough'); assert.strictEqual((await run([K('cmd+n'), ...GO])).keys, '<cmd+n><cmd+l>shop.example/<return>');
  assert.match((await run(GO, { front: { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 9 }, platform: 'win32' })).keys, /<ctrl\+t>shop\.example/);
  assert.strictEqual((await run([T('shop.example/\n')], { front: { name: 'Notes', bundleId: 'com.apple.Notes', pid: 9 } })).keys, 'shop.example/\n');
});

test('live: a pull that changed nothing at all is done once more with the arrow of the person lent to it; one that did something, carried a file or had the arrow already is not', async () => {
  const run = async ({ works = [], lent = false, carried = false }) => {
    const pulls = []; let pc = null; const b = beside({ drag: async (o) => { if (!o.only) { pulls.push(!!o.lend); if (works.includes(pulls.length)) { pc.frame++; pc.still = 0; } } else pulls.push('gives it back'); return { ok: true, lent: lent || !!o.lend, carried }; } });
    pc = computer({ controls: [], native: b.native }); await pc.begin('draw a circle'); const r = await pc.do('drag', { x: 300, y: 200, x2: 400, y2: 300 }); await pc.end(); return { ok: r.ok, pulls };
  };
  assert.deepStrictEqual(await run({ works: [1] }), { ok: true, pulls: [false] }); assert.deepStrictEqual(await run({ works: [2] }), { ok: true, pulls: [false, true] }, 'now it is known: the next one has it from the start');
  assert.deepStrictEqual(await run({}), { ok: true, pulls: [false, true, 'gives it back'] }); assert.deepStrictEqual(await run({ carried: true }), { ok: true, pulls: [false] }); assert.deepStrictEqual(await run({ lent: true }), { ok: true, pulls: [false] });
});
