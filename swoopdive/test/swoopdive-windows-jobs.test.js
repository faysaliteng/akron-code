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
