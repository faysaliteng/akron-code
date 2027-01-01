'use strict';
require('./helpers/seal');
// 23 Dec, whole jobs on a Windows machine with a live model: a web form was missed again and again because the model
// placed its clicks roughly, a job counted as done while "Save As" was still open, and Paint's renamed canvas stopped a drawing.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { createLiveLoop, instructions } = require('../src/live-loop');
const gate = require('../src/gate');
const { createGrants } = require('../src/grants');
const { computer, button } = require('./helpers/computer');

const tick = () => new Promise((r) => setImmediate(r));
const settle = async (n = 60) => { for (let i = 0; i < n; i++) await tick(); };
const WIN = { x: 0, y: 0, w: 400, h: 200 };
const control = (label, kind, x, y, w = 40, h = 20, windowIndex = 1) => ({ label, kind, enabled: true, secure: false, value: '', windowIndex, frame: { x, y, w, h }, center: { x: x + w / 2, y: y + h / 2 } });
const ROLE = { button: 'AXButton', 'combo box': 'AXComboBox', group: 'AXGroup' };

/** A screen with these controls; the model's session is what `closer` says. */
function screen(controls, { closer = 'miss', app = 'Shop', text = () => 'view', files = {}, surface = null } = {}) {
  let t = 1000; let id = 0; const calls = []; const state = { controls, surface };
  const now = () => t; const bump = () => { id++; };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddwj-'));
  const at = (x, y) => state.controls.find((c) => x >= c.frame.x && y >= c.frame.y && x <= c.frame.x + c.frame.w && y <= c.frame.y + c.frame.h) || state.surface;
  const front = { name: app, bundleId: app, pid: 7 };
  const native = {
    hit: async ({ x, y }) => { const c = at(x, y); return c ? { ok: true, hit: true, pid: 7, app: front, node: { role: ROLE[c.kind] || 'AXButton', title: c.label, enabled: true, ...c.frame } } : { ok: true, hit: false }; },
    clickAt: async (o) => { calls.push(['click', o.x, o.y]); bump(); if (state.onClick) state.onClick(o); return { ok: true }; },
    drag: async (o) => { calls.push(['drag', o.x, o.y, o.x2, o.y2]); bump(); return { ok: true }; },
    type: async (o) => { calls.push(['type', o.text]); bump(); if (state.onType) state.onType(o); return { ok: true }; }, key: async (o) => { calls.push(['key', o.combo]); bump(); return { ok: true }; },
    scroll: async () => ({ ok: true }), move: async () => ({ ok: true }), node: async () => ({ ok: true }),
  };
  const watcher = { start: async () => { bump(); return { ok: true, width: 400, height: 200 }; }, stop: async () => ({ ok: true }), status: async () => ({ ok: true, watching: true, frameId: id, capturedAt: t }), lastError: () => '', settle: async () => ({ settled: true }),
    frame: async ({ region, mask }) => (state.mask = mask) && (region ? { ok: true, jpeg: 'QUJD', width: 768, height: 768, scale: 768 / region.w, pointsWidth: region.w, pointsHeight: region.h, originX: region.x, originY: region.y } : { ok: true, jpeg: 'QUJD', width: 400, height: 200, scale: 1, pointsWidth: 400, pointsHeight: 200 }) };
  const engine = { see: async (o = {}) => ({ text: text(), snapshot: { stats: state.stats && state.stats(o), app: front, windowFrame: WIN, windows: [{ frame: WIN }], secureFrames: (state.secure && state.secure(o)) || [], elements: state.controls } }) };
  const s = { results: [], frames: [] };
  const loop = createLiveLoop({ native, watcher, gate, engine, grants: createGrants({ file: path.join(dir, 'g.json') }), confirm: async () => true, now, fps: 1, sleep: async (ms) => { if (ms !== 1000) t += ms; await tick(); }, fileState: async (f) => (f in files ? files[f] : null) });
  const open = async ({ onEvent }) => { s.call = (name, args) => onEvent({ kind: 'toolCall', id: `c${Math.random()}`, name, args: { frame_id: s.frames[s.frames.length - 1], ...args } }); return { backend: 'fake', closer, pictureFirst: true, looked: true, grid: false, sendFrame: (_j, m) => s.frames.push(m.frameId), sendText: () => {}, sendToolResult: (r) => s.results.push(r.result), sendToolResults: (l) => { for (const r of l) s.results.push(r.result); }, respond: () => {}, close: () => {}, setHandler: () => {}, inFlight: () => false, isOpen: () => true }; };
  return { loop, s, calls, state, files, end: () => fs.rmSync(dir, { recursive: true, force: true }), start: async (task) => { const run = loop.run({ task, app: '', openSession: open }); await settle(); return run; }, begin(task) { this.run = loop.run({ task, app: '', openSession: open }); return settle(); } };
}

test('a roughly placed click goes to the one control that has the name the model gave', async () => {
  const h = screen([control('Name', 'text field', 100, 20), control('Article', 'combo box', 100, 60), control('Order', 'button', 20, 150), control('Order number', 'text field', 100, 100)]);
  await h.begin('order a scarf');
  h.s.call('click', { target: 'Article drop-down list', x: 118, y: 92 }); await settle();
  assert.deepStrictEqual(h.calls, [['click', 120, 70]], 'the middle of Article, though the point was below it');
  h.s.call('click', { target: 'the "Order" button', x: 40, y: 185 }); await settle();
  assert.deepStrictEqual(h.calls[1], ['click', 40, 160], '"Order number" is another control');
  h.loop.stop(); await h.run; h.end();
});

test('two controls of the same name, or none: nothing is guessed, the model gets the closer look', async () => {
  const h = screen([control('Delete', 'button', 300, 20), control('Delete', 'button', 300, 60)]);
  await h.begin('delete the second row');
  h.s.call('click', { target: 'Delete', x: 250, y: 50 }); await settle();
  h.s.call('look', {}); await settle();
  assert.deepStrictEqual(h.calls, []);
  assert.match(h.s.results[0].reason, /Not clicked yet/);
  h.loop.stop(); await h.run; h.end();
});

test('a control hidden under something else, and a session that places its own clicks, are left alone', async () => {
  const hidden = screen([control('Cookies', 'button', 90, 50, 80, 60), control('Buy', 'button', 100, 60)]);
  await hidden.begin('buy it');
  hidden.s.call('click', { target: 'Buy', x: 300, y: 150 }); await settle();
  assert.deepStrictEqual(hidden.calls, []);
  hidden.loop.stop(); await hidden.run; hidden.end();
  const own = screen([control('Save', 'button', 100, 60)], { closer: false });
  await own.begin('save');
  own.s.call('click', { target: 'Save', x: 300, y: 150 }); await settle();
  assert.deepStrictEqual(own.calls, [['click', 300, 150]]);
  own.loop.stop(); await own.run; own.end();
});

test('a file the task names has to exist before the job is done', async () => {
  const file = 'C:\\work\\box.png';
  const h = screen([], { files: { [file]: false }, app: 'Paint' });
  await h.begin(`Draw a box and save it as ${file}`);
  h.s.call('done', { text: 'Saved.' }); await settle();
  assert.match(h.s.results[0].reason, /Not accepted: C:\\work\\box\.png does not exist yet/);
  h.files[file] = true;
  h.s.call('done', { text: 'Saved.' });
  const out = await h.run; assert.strictEqual(out.status, 'done'); assert.strictEqual(out.unconfirmed, undefined); h.end();

  // It never appears: the job ends after two refusals, and says so.
  const never = screen([], { files: { [file]: false } });
  await never.begin(`save it as ${file}`);
  for (let i = 0; i < 3; i++) { never.s.call('done', { text: 'Saved.' }); await settle(); }
  const end = await never.run; assert.match(end.message, /not confirmed: C:\\work\\box\.png/); never.end();
});

test('files that were there before, that the system does not tell about, or that are web addresses hold nothing up', async () => {
  for (const [task, files] of [['open "C:\\My files\\a b.txt"', { 'C:\\My files\\a b.txt': true }], ['read ~/Documents/x.txt', { '~/Documents/x.txt': null }], ['open https://example.com/users/a.html', {}]]) {
    const h = screen([], { files, text: () => 'Done' }); await h.begin(task); h.s.call('done', { text: 'Done.' });
    const out = await h.run; assert.strictEqual(out.status, 'done', task); assert.strictEqual(out.unconfirmed, undefined, task); h.end();
  }
});

test('the little Cancel in a search field is no dialog: a word that was looked up in Dictionary ends the job with the answer', async () => {
  let seen = ''; const h = screen([], { app: 'Dictionary', text: () => seen }); await h.begin('look up lighthouse and tell me what it says');
  h.state.controls = [control('Search', 'text field', 280, 140, 200, 24), control('Cancel', 'button', 455, 142, 18, 18)];
  h.s.call('do', { steps: [{ action: 'key', combo: 'enter' }], expect: 'a tower', say: 'It is a tower with a light.' }); await tick(); seen = 'lighthouse: a tower'; await settle(120);
  const held = h.s.results.map((x) => x.reason || '').join(' '); h.loop.stop(); await h.run; h.end(); assert.doesNotMatch(held, /Cancel button/);
});

test('an expected text does not end the job while a dialog with Cancel is open', async () => {
  let seen = '';
  const h = screen([], { app: 'Paint', text: () => seen });
  await h.begin('save the picture');
  h.state.controls = []; const steps = [{ action: 'key', combo: 'ctrl+s' }];
  const key = h.calls; h.state.controls = [control('Cancel', 'button', 300, 150)];
  h.s.call('do', { steps, expect: 'Save as' }); await tick(); seen = 'Save as'; await settle(120);
  assert.strictEqual(key.length, 1);
  assert.strictEqual(h.loop.status().running, true, 'still running');
  assert.match(h.s.results[0].reason, /Cancel button is still open/);
  h.loop.stop(); await h.run; h.end();
});

test('a canvas that only changed its name is the same place; a button that changed its name is not', async () => {
  const area = { x: 0, y: 40, w: 400, h: 160 };
  const canvas = (tool) => ({ label: `Using ${tool} tool on Canvas`, kind: 'group', frame: area });
  const h = screen([control('Fill', 'button', 10, 5)], { app: 'Paint', surface: canvas('Brush') });
  await h.begin('paint');
  h.state.onClick = () => { h.state.surface = canvas('Fill'); };
  h.s.call('do', { steps: [{ action: 'click', target: 'Fill', x: 30, y: 15 }, { action: 'click', target: 'roof', x: 200, y: 100 }, { action: 'drag', target: 'line', x: 50, y: 100, x2: 90, y2: 120 }] }); await settle(120);
  // The closer look of an unnamed place comes first with this model; a caller that places its own clicks goes straight on.
  h.loop.stop(); await h.run; h.end();

  const own = screen([control('Fill', 'button', 10, 5)], { app: 'Paint', surface: canvas('Brush'), closer: false });
  await own.begin('paint');
  own.state.onClick = () => { own.state.surface = canvas('Fill'); };
  own.s.call('do', { steps: [{ action: 'click', target: 'Fill', x: 30, y: 15 }, { action: 'click', target: 'roof', x: 200, y: 100 }, { action: 'drag', target: 'line', x: 50, y: 100, x2: 90, y2: 120 }] }); await settle(120);
  assert.deepStrictEqual(own.calls.map((c) => c[0]), ['click', 'click', 'drag'], JSON.stringify(own.s.results));
  own.loop.stop(); await own.run; own.end();

  const swap = screen([control('Next', 'button', 10, 5), control('Keep', 'button', 100, 5)], { closer: false });
  await swap.begin('go on');
  swap.state.onClick = () => { swap.state.controls[1].label = 'Delete all'; };
  swap.s.call('do', { steps: [{ action: 'click', target: 'Next', x: 30, y: 15 }, { action: 'click', target: 'Keep', x: 120, y: 15 }] }); await settle(120);
  assert.strictEqual(swap.calls.length, 1); assert.match(swap.s.results[0].reason, /control at that point changed/);
  swap.loop.stop(); await swap.run; swap.end();
});

test('the model is told how to fill a form, and never to send one twice', () => {
  const win = instructions({ coords: 'k1000', platform: 'win32' });
  assert.match(win, /Tab goes to the next field/); assert.match(win, /ctrl\+a/); assert.match(win, /Never send the same form a second time/);
  assert.doesNotMatch(instructions({ coords: 'k1000', platform: 'darwin' }), /Tab goes to the next field/);
});

test('line breaks a model wrote out become real ones, but never inside a path or code', async () => {
  const h = screen([]); await h.begin('write a list');
  const typed = async (text) => { h.calls.length = 0; h.s.call('type', { text }); await settle(); return h.calls.filter((c) => c[0] === 'type').map((c) => c[1]).join(''); };
  const seenKeys = async (text) => { const t = await typed(text); return { t, breaks: h.calls.filter((c) => c[0] === 'key').length + (t.match(/\n/g) || []).length }; };
  const list = await seenKeys('Shopping\\nmilk\\neggs'); assert.doesNotMatch(list.t, /\\n/); assert.ok(list.breaks >= 2, JSON.stringify(h.calls));
  assert.match(await typed('C:\\work\\number.txt'), /\\number/);
  assert.match(await typed('print("a\\nb")'), /\\nb/);
  h.loop.stop(); await h.run; h.end();
});

test('a model that only looks and never acts is stopped', async () => {
  const h = screen([]); await h.begin('do something');
  for (let i = 0; i < 12 && h.loop.status().running; i++) { h.s.call('look', {}); await settle(); }
  const out = await h.run; assert.strictEqual(out.status, 'failed'); assert.match(out.message, /kept looking/); assert.strictEqual(h.s.results.length, 10); h.end();
});

test('"Order confirmed" is not believed when the screen does not say so', async () => {
  let page = 'Test shop Name Article Order'; const h = screen([], { text: () => page });
  await h.begin('order a hat');
  h.s.call('done', { text: 'Your order was confirmed' }); await settle();
  assert.match(h.s.results[0].reason, /Not accepted/); assert.strictEqual(h.loop.status().running, true);
  page = 'Order received. Thank you'; h.s.call('done', { text: 'Order received' });
  const out = await h.run; assert.strictEqual(out.message, 'Order received'); h.end();
});

test('a value the model made up and typed proves nothing; one it has read, or was given, does', async () => {
  let page = 'Test shop'; const h = screen([], { text: () => page });
  await h.begin('write the order number into Notepad, reference 7788');
  let typed = ''; h.state.onType = (o) => { typed += o.text; page = `Notepad ${typed}`; };
  h.s.call('type', { text: 'ORD-88888' }); await settle();
  h.s.call('done', { text: 'ORD-88888' }); await settle();
  assert.match(h.s.results[1].reason, /only because you typed it/);
  page = 'Order received WX-4821'; h.s.call('look', {}); await settle();
  typed = ''; h.s.call('type', { text: 'WX-4821 7788' }); await settle();
  h.s.call('done', { text: 'WX-4821 7788' });
  const out = await h.run; assert.strictEqual(out.status, 'done'); assert.strictEqual(out.unconfirmed, undefined); h.end();
});

test('an app that is slow to tell its controls is read in short, and its password fields stay masked', async () => {
  const h = screen([], { app: 'Writer' }); const asked = []; const field = { x: 10, y: 10, w: 80, h: 20 };
  h.state.stats = (o) => { asked.push(o.budgetMs); return o.budgetMs ? { timedOut: true, elapsedMs: 350 } : { timedOut: true, elapsedMs: 2500 }; };
  h.state.secure = (o) => (o.budgetMs ? [] : [field]);
  await h.begin('write');
  assert.strictEqual(asked[0], undefined, 'the first time it is read whole');
  const n = asked.length; h.s.call('key', { combo: 'tab' }); await settle();
  assert.ok(asked.length > n && asked.slice(n).every((b) => b === 350), JSON.stringify(asked));
  assert.deepStrictEqual(h.state.mask, [field]);
  h.loop.stop(); await h.run; h.end();
});

test('a click into another app moves the job there: the next key is for that app and never brings the one before back', async () => {
  const DESK = { name: 'File Explorer', bundleId: 'explorer.exe', pid: 3 }; const FILM = { name: 'Kdenlive', bundleId: 'kdenlive.exe', pid: 9 };
  for (const platform of ['win32', 'darwin']) for (const late of [0, 90]) for (const how of ['window', 'page', 'bar']) {
    const app = how === 'window' ? FILM : how === 'page' ? { name: 'Web Content', bundleId: 'com.apple.WebKit.WebContent', pid: 12 } : { name: 'Dock', bundleId: 'com.apple.dock', pid: 4 };
    if (how === 'page' && late) continue; // a page is in the window in front or its window comes at once: nothing is waited for there
    let at = 0; const pc = computer({ front: DESK, controls: [{ ...button('Editing', 300, 100), app }], deps: { platform }, native: { activate: async (a) => { pc.calls.push(['activate', a]); if (/kdenlive/.test(a)) pc.front = FILM; return { ok: true }; } }, onSleep: (p, t) => { if (at && t >= at + late) p.front = FILM; } });
    pc.after = (name) => { if (name === 'click') { at = pc.now(); if (!late) pc.front = FILM; } };
    await pc.begin('cut the film'); const r = await pc.do('do', { steps: [{ action: 'click', x: 300, y: 100, target: 'Editing' }, { action: 'key', combo: 'cmd+1' }, { action: 'type', text: 'ab' }] });
    const what = `${platform}, ${how}, ${late} ms late: ${JSON.stringify(r).slice(0, 200)} ${JSON.stringify(pc.calls).slice(0, 300)}`;
    assert.ok(r.ok, what); assert.ok(pc.calls.some((c) => c[0] === 'key') && pc.calls.some((c) => c[0] === 'type'), what); assert.strictEqual(pc.front.pid, FILM.pid, what);
    assert.ok(!pc.calls.some((c) => c[0] === 'activate' && /explorer/.test(c[1])), what); await pc.end();
  }
});

test('another app that comes to the front by itself does not take the job along', async () => {
  const pc = computer({ controls: [button('Go', 100, 100)] }); const NEWS = { name: 'News', bundleId: 'com.news', pid: 33 };
  await pc.begin('write'); await pc.do('click', { x: 100, y: 100, target: 'Go' }); pc.front = NEWS; const r = await pc.do('do', { steps: [{ action: 'key', combo: 'cmd+b' }] });
  assert.ok(r.ok, JSON.stringify(r)); assert.ok(pc.calls.some((c) => c[0] === 'activate' && c[1] === 'com.fake'), JSON.stringify(pc.calls)); await pc.end();
});

/** A loop on Windows with one app in front; `focus` is what has the keyboard there. */
function windowsLoop({ app, openTerminal, focus = () => null, onCall = () => {} }) {
  let t = 1000; let id = 0; const calls = []; const now = () => t; const front = { ...app, pid: 7 };
  const say = (name) => async (o) => { calls.push([name, o.text || o.combo || `${o.x},${o.y}`]); id++; onCall(name, o.text || o.combo); return { ok: true }; };
  const native = { hit: async () => ({ ok: true, hit: false }), clickAt: say('click'), type: say('type'), key: say('key'), scroll: say('scroll'), move: async () => ({ ok: true }), node: async () => ({ ok: true }) };
  const watcher = { start: async () => { id++; return { ok: true, width: 400, height: 200 }; }, stop: async () => ({ ok: true }), status: async () => ({ ok: true, watching: true, frameId: id, capturedAt: t }), lastError: () => '', settle: async () => ({ settled: true }), frame: async () => ({ ok: true, jpeg: 'QUJD', width: 400, height: 200, scale: 1, pointsWidth: 400, pointsHeight: 200 }) };
  const engine = { see: async () => ({ text: 'x', snapshot: { app: front, windowFrame: WIN, windows: [{ frame: WIN }], secureFrames: [], elements: [], focus: focus(t) } }), last: () => null };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ddwj-')); const s = { results: [], frames: [] };
  const loop = createLiveLoop({ platform: 'win32', native, watcher, gate, engine, ...(openTerminal ? { openTerminal } : {}), openApp: async () => {}, grants: createGrants({ file: path.join(dir, 'g.json') }), confirm: async () => true, now, fps: 1, sleep: async (ms) => { if (ms !== 1000) t += ms; await tick(); } });
  const open = async ({ onEvent }) => { s.call = (name, args) => onEvent({ kind: 'toolCall', id: `c${Math.random()}`, name, args: { frame_id: s.frames[s.frames.length - 1], ...args } }); return { backend: 'fake', sendFrame: (_j, m) => s.frames.push(m.frameId), sendText: () => {}, sendToolResult: (r) => s.results.push(r.result), sendToolResults: (l) => { for (const r of l) s.results.push(r.result); }, respond: () => {}, close: () => {}, setHandler: () => {}, inFlight: () => false, isOpen: () => true }; };
  return { s, calls, last: () => s.results[s.results.length - 1], begin(task) { this.run = loop.run({ task, app: '', openSession: open }); return settle(); }, async end() { loop.stop(); await this.run; fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('Windows: win+r reaches Windows although somebody’s terminal is in front; letters still do not reach that terminal', async () => {
  const h = windowsLoop({ app: { name: 'Windows Terminal', bundleId: 'WindowsTerminal.exe' }, openTerminal: async () => {} });
  await h.begin('open the run box');
  h.s.call('key', { combo: 'win+r' }); await settle(); assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'key').map((c) => c[1]), ['win+r'], JSON.stringify(h.last()));
  h.s.call('key', { combo: 'ctrl+c' }); await settle(); h.s.call('type', { text: 'dir\n' }); await settle();
  assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'type' || c[1] === 'ctrl+c'), [], 'the window is the user’s'); assert.match(h.last().reason, /only in|open Terminal first/);
  await h.end();
});

test('Windows: an address is not typed blind behind a window that Edge laid over the page', async () => {
  const edge = { name: 'Microsoft Edge', bundleId: 'msedge.exe' }; const over = { kind: 'button', role: 'AXButton', label: 'Use recommended settings' }; const bar = { kind: 'text field', role: 'AXTextField', label: 'Address and search bar' };
  const h = windowsLoop({ app: edge, focus: () => over }); await h.begin('open the shop');
  h.s.call('key', { combo: 'ctrl+l' }); await settle(); h.s.call('type', { text: 'example.com\n' }); await settle(120);
  assert.strictEqual(h.last().ok, false); assert.match(h.last().reason, /address field did not take the keyboard: "Use recommended settings"/); assert.deepStrictEqual(h.calls.filter((c) => c[0] === 'type' || /enter|return/i.test(c[1])), []); await h.end();
  // The field is only a moment late: it is waited for.
  let sent = 0; let reads = 0; const l = windowsLoop({ app: edge, focus: () => (sent && ++reads > 2 ? bar : over) }); await l.begin('open the shop');
  l.s.call('key', { combo: 'ctrl+l' }); await settle(); sent = 1; l.s.call('type', { text: 'example.com\n' }); await settle(200);
  assert.ok(l.calls.some((c) => c[0] === 'type' && /example\.com/.test(c[1])), JSON.stringify([l.calls, l.last()])); await l.end();
  // It comes up while the address is typed: the address is typed once more, into the field, and only then sent.
  let typed = 0; const m = windowsLoop({ app: edge, focus: () => (typed === 1 ? over : bar), onCall: (n, v) => { if (n === 'type') typed++; else if (v === 'ctrl+l' && typed) typed = 2; } }); await m.begin('open the shop');
  m.s.call('key', { combo: 'ctrl+l' }); await settle(); m.s.call('type', { text: 'example.com\n' }); await settle(300);
  assert.deepStrictEqual(m.calls.map((c) => c[1]), ['ctrl+l', 'example.com', 'ctrl+l', 'ctrl+l', 'example.com', 'forwarddelete', 'return'], JSON.stringify([m.calls, m.last()])); assert.strictEqual(m.last().ok, true); await m.end();
});

// 25 Dec, on Linux: asked for a page in Firefox, which was not open yet, the AI pressed Ctrl+L and wrote the address, twice, into the note in front.
test('an address meant for the browser is not written into the text of another app', async () => {
  const note = { name: 'Text Editor', bundleId: 'org.gnome.TextEditor' }; const text = { kind: 'text area', role: 'AXTextArea', label: '' }; const line = { kind: 'field', role: 'AXTextField', label: 'Location' }; const go = async (o, steps) => { const h = windowsLoop(o); await h.begin('open a page in Firefox'); for (const [name, args] of steps) { h.s.call(name, args); await settle(120); } const r = h.last(); await h.end(); return [r, h.calls.filter((c) => c[0] === 'type').map((c) => c[1]).join('')]; };
  const bar = ['key', { combo: 'ctrl+l' }]; for (const t of ['https://example.com\n', 'www.example.com', 'example.com\n']) { const [r, wrote] = await go({ app: note, focus: () => text }, [bar, ['type', { text: t }]]); assert.strictEqual(r.ok, false); assert.match(r.reason, /^Text Editor is in front and no browser, so the address was not written into it\. Open the browser first/); assert.strictEqual(wrote, ''); }
  // What belongs there is written: words, a name that only looks like an address, an address without the key for the address field, and one in a field for one line (a folder's place, a browser nobody knows).
  assert.match((await go({ app: note, focus: () => text }, [bar, ['type', { text: 'Buy bread' }]]))[1], /Buy bread/); assert.match((await go({ app: note, focus: () => text }, [bar, ['type', { text: 'notes.txt' }]]))[1], /notes\.txt/); assert.match((await go({ app: note, focus: () => text }, [['type', { text: 'https://example.com' }]]))[1], /example\.com/); assert.match((await go({ app: { name: 'Odd Browser', bundleId: 'odd' }, focus: () => line }, [bar, ['type', { text: 'https://example.com' }]]))[1], /example\.com/);
});

// 24 Dec: at its first start Calculator was in front for seconds before it took keys. "open Calculator, wait 2 s, type 12*34, press return" wrote into nothing, and the job was told as done.
const HOST = { name: 'Counter', bundleId: 'ApplicationFrameHost.exe', pid: 50 }; const INSIDE = { name: 'Counter', bundleId: 'counterapp.exe', pid: 60 };
/** An app whose frame is in front, and which takes keys `after` ms from now. */
function starting({ after, platform = 'win32', soon = false, onAsk = () => {}, deps = {} }) {
  const pc = computer({ front: HOST, controls: [button('Clear', 300, 100)], deps: { platform, ...deps }, native: {
    keys: async () => { pc.asked = (pc.asked || 0) + 1; onAsk(pc); const ready = pc.now() - pc.from >= after; if (ready && pc.front === HOST && !soon) pc.front = INSIDE; pc.took = pc.took || (ready ? pc.now() : 0); return { ok: true, ready, soon: !ready && soon, window: pc.other || 1, app: pc.front }; },
    type: async (o) => { pc.calls.push(['type', o, pc.now()]); pc.frame++; return { ok: true }; } } });
  pc.from = pc.now(); return pc;
}
const TYPES = { steps: [{ action: 'type', text: '12*34' }, { action: 'key', combo: 'return' }] };

test('typing waits until the app that was opened really takes keys', async () => {
  const pc = starting({ after: 3800 }); await pc.begin('multiply'); pc.from = pc.now(); const r = await pc.do('do', TYPES);
  assert.ok(r.ok, JSON.stringify(r)); const type = pc.calls.find((c) => c[0] === 'type'); assert.ok(type && type[2] - pc.from >= 3800, 'not one letter before'); assert.ok(pc.calls.some((c) => c[0] === 'key'));
  assert.ok(!pc.calls.some((c) => c[0] === 'activate'), 'the window now belongs to the app inside: it is the same one, nothing has to be brought back'); await pc.end();
  const ready = starting({ after: 0 }); await ready.begin('multiply'); const t = ready.now(); assert.ok((await ready.do('do', TYPES)).ok); assert.ok(ready.calls.find((c) => c[0] === 'type')[2] - t < 1000, 'an app that takes keys is not waited for'); await ready.end();
});

test('an app that never takes keys: the step fails in plain words, nothing is typed and nothing is told as done', async () => {
  const pc = starting({ after: 1e9 }); await pc.begin('multiply'); const t = pc.now(); const r = await pc.do('do', TYPES);
  assert.strictEqual(r.ok, false, JSON.stringify(r)); assert.match(r.reason, /Counter is open but does not take any keys yet, so nothing was typed/); assert.ok(pc.now() - t >= 15000 && pc.now() - t < 20000, `${pc.now() - t} ms`);
  assert.deepStrictEqual(pc.calls.filter((c) => c[0] === 'type' || c[0] === 'key'), []); await pc.end();
  const single = starting({ after: 1e9 }); await single.begin('multiply'); const k = await single.do('key', { combo: 'return' }); assert.strictEqual(k.ok, false); assert.match(k.reason, /does not take any keys yet/); await single.end();
});

test('while it waits for an app to take keys, Stop ends it, another app in front gets nothing, and the shortcuts of Windows go through', async () => {
  const stop = starting({ after: 1e9, onAsk: (pc) => { if (pc.asked === 5) pc.loop.stop(); } }); await stop.begin('multiply'); const t = stop.now(); await stop.do('do', TYPES); assert.ok(stop.now() - t < 5000); assert.ok(!stop.calls.some((c) => c[0] === 'type')); await stop.end();
  const CHAT = { name: 'Chat', bundleId: 'chat.exe', pid: 90 }; const other = starting({ after: 1e9, onAsk: (pc) => { if (pc.asked === 5) { pc.front = CHAT; pc.other = 2; } } }); await other.begin('multiply'); await other.do('do', TYPES);
  assert.ok(!other.calls.some((c) => c[0] === 'type') || other.calls.some((c) => c[0] === 'activate'), `the letters are for Counter: ${JSON.stringify(other.calls)}`); await other.end();
  const win = starting({ after: 1e9 }); await win.begin('open the run box'); await win.do('key', { combo: 'win+r' }); assert.ok(win.calls.some((c) => c[0] === 'key' && c[1].combo === 'win+r')); assert.ok(!win.asked); await win.end();
  // Only a part of the window is still to come (Notepad of Windows 11): a short wait, and then on.
  const pad = starting({ after: 1e9, soon: true }); await pad.begin('write'); const t2 = pad.now(); assert.ok((await pad.do('type', { text: 'milk' })).ok); assert.ok(pad.calls.find((c) => c[0] === 'type')[2] - t2 < 3000); await pad.end();
});

test('the Windows helper: no key into a window where nobody takes it, and a point in a page of Chrome’s family is looked up inside its empty frame', () => {
  const cs = fs.readFileSync(path.join(__dirname, '..', 'native', 'computer-helper-win', 'AkronWinHelper.cs'), 'utf8'); const part = (from, to) => { const i = cs.indexOf(from); assert.ok(i > 0, from); return cs.slice(i, cs.indexOf(to, i)); };
  assert.match(part('static int Asleep(', 'static void Rested'), /"ApplicationFrameWindow" && \(h == IntPtr\.Zero \|\| PidOf\(h\) == pid\)/); assert.match(part('static void Awake()', 'static bool allMarked'), /throw new HelperError\("not_ready"/); assert.doesNotMatch(part('static int Asleep(', 'static bool allMarked'), /Calculator/i, 'a rule for every app');
  assert.match(part('static Dictionary<string, object> TypeText(', 'static readonly'), /Awake\(\)/); assert.match(part('static Dictionary<string, object> Key(', 'static Dictionary<string, object> Activity('), /Awake\(\)/);
  assert.match(part('static AutomationElement At(', 'static bool Chromium('), /name\.Length == 0 && Chromium\(x, y\)/); assert.match(cs, /case "keys": return Keys\(\);/);
});

test('the Windows helper: a key that Windows did not let go, because an administrator’s window came to the front, is let go later', () => {
  const cs = fs.readFileSync(path.join(__dirname, '..', 'native', 'computer-helper-win', 'AkronWinHelper.cs'), 'utf8'); const part = (from, to) => { const i = cs.indexOf(from); assert.ok(i > 0, from); return cs.slice(i, cs.indexOf(to, i)); };
  const key = part('static Dictionary<string, object> Key(', 'static Dictionary<string, object> Activity('); assert.match(key, /finally \{ LetGo\(key\); mods\.Reverse\(\); foreach \(int m in mods\) LetGo\(m\); Mark\(\); \}/); assert.ok(key.indexOf('try {') < key.indexOf('foreach (int m in mods) Press('), 'the first key comes up also when the second one was refused');
  assert.match(part('static void LetGo(', 'static bool Repay('), /if \(sure && !Shut\(\)\) return;[\s\S]*owed\.Add\(vk\)/); assert.match(part('static void Reachable(', 'static readonly HashSet<int> owed'), /Repay\(\);/); assert.match(part('static void Hold(int[]', 'static extern IntPtr GetStdHandle'), /if \(up\) for \([^)]*\) LetGo\(/);
});
