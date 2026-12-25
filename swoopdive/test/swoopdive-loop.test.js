'use strict';
/** The live loop between two steps: what moves, stops or is taken over while a step is on its way. */
const test = require('node:test'); const assert = require('node:assert');
const fs = require('fs'); const os = require('os'); const path = require('path');
const { computer, button, until, tick } = require('./helpers/computer'); const { takeTurn } = require('../src/one-at-a-time');

const clicksOf = (pc) => pc.calls.filter((c) => c[0] === 'click').map((c) => [c[1].x, c[1].y]);

test('loop: a control found by its name is clicked where it stands when the pointer has arrived', async () => {
  let to = null; const hud = { cursor: (c) => { to = c; } }; let moved = false;
  const pc = computer({ controls: [button('Next', 50, 50), button('Save', 700, 400)], deps: { hud }, onSleep: (me) => { if (!moved && to && to.x === 700) { moved = true; me.controls = [button('Next', 50, 50), button('Archive', 700, 400), button('Save', 700, 440)]; } } });
  await pc.begin('save it'); await pc.do('click', { name: 'Next' });
  const r = await pc.do('click', { name: 'Save' }); assert.ok(moved, 'the page moved while the pointer was on its way'); assert.strictEqual(r.ok, true, r.reason);
  assert.deepStrictEqual(clicksOf(pc), [[50, 50], [700, 440]]); assert.strictEqual(r.under, 'button "Save"'); await pc.end();
});

test('loop: a control that is gone when the pointer arrives is not clicked, and one that runs away is given up', async () => {
  let to = null; const hud = { cursor: (c) => { to = c; } }; let gone = false; let y = 100; let runs = false;
  const pc = computer({ controls: [button('Next', 50, 50), button('Save', 700, 400)], deps: { hud }, onSleep: (me) => {
    if (runs) { y += 40; me.controls = [button('Next', 50, y)]; } else if (!gone && to && to.x === 700) { gone = true; me.controls = [button('Next', 50, 50), button('Archive', 700, 400)]; } } });
  await pc.begin('save it'); await pc.do('click', { name: 'Next' }); const r = await pc.do('click', { name: 'Save' }); assert.strictEqual(r.ok, false); assert.match(r.reason, /Save/);
  runs = true; const s = await pc.do('click', { name: 'Next' }); assert.strictEqual(s.ok, false); assert.match(s.reason, /moving/); assert.strictEqual(pc.clicks(), 1); await pc.end();
});

const drags = (pc) => pc.calls.filter((c) => c[0] === 'drag').map((c) => [c[1].x, c[1].y, c[1].x2, c[1].y2]);
/** A list in a window of 500 points: `places` say where its entries stand, and asking for one brings it into view, as far as the list has to be moved for that. */
function longList(places) {
  let up = 0; let pc = null; const lay = () => { const all = Object.entries(places).map(([n, y]) => button(n, 100, y - up)); pc.controls = all.filter((c) => c.y > 0 && c.y < 500); pc.away = all.filter((c) => c.y <= 0 || c.y >= 500).map((c) => ({ index: Object.keys(places).indexOf(c.label), kind: 'button', label: c.label, windowIndex: 1 })); };
  pc = computer({ native: { node: async (o) => { if (o.action === 'show') { up = Math.max(0, Object.values(places)[o.index] - 400); lay(); } return { ok: true }; } } }); lay(); return pc;
}

test('loop: a drag to something that has to be scrolled into view takes the thing itself where it stands then', async () => {
  const pc = longList({ Report: 300, Letter: 440, Photos: 580, Archive: 540 }); await pc.begin('put the report into the archive');
  const r = await pc.do('drag', { name: 'Report', onto: 'Archive' }); assert.strictEqual(r.ok, true, r.reason);
  assert.deepStrictEqual(drags(pc), [[100, 160, 100, 400]]); assert.strictEqual(r.under, 'button "Report"');
  const far = longList({ Report: 300, Letter: 440, Archive: 1500, Photos: 1360, Notes: 1400 }); await far.begin('put the report into the archive');
  const no = await far.do('drag', { name: 'Report', onto: 'Archive' }); assert.strictEqual(no.ok, false); assert.match(no.reason, /at the same time/); assert.deepStrictEqual(drags(far), []); await pc.end(); await far.end();
});

test('loop: a thing that was only read in the picture is taken where it stands after the list was scrolled for its goal', async () => {
  // "Report" is part of a longer line and no control of its own: its place comes from the words of the picture.
  let up = 0; const lay = () => { pc.controls = up ? [button('Archive', 100, 400)] : [button('Letter', 100, 440)]; pc.away = up ? [] : [{ index: 9, kind: 'button', label: 'Archive', windowIndex: 1 }]; };
  const pc = computer({ words: async ({ find }) => (find === 'Report' ? [{ text: 'Quarterly Report', x: 50, y: 290 - up, w: 100, h: 20, mx: 90, my: 290 - up, mw: 20, mh: 20, whole: false }] : []), native: { node: async (o) => { if (o.action === 'show') { up = 140; lay(); } return { ok: true }; } } }); lay();
  await pc.begin('put the report into the archive'); const r = await pc.do('drag', { name: 'Report', onto: 'Archive' }); assert.strictEqual(r.ok, true, r.reason); assert.deepStrictEqual(drags(pc), [[100, 160, 100, 400]]); await pc.end();
});

test('loop: a drag from a place of the picture is not done when the list was scrolled for its other end', async () => {
  const pc = longList({ Report: 300, Letter: 440, Archive: 540 }); await pc.begin('put the report into the archive');
  const r = await pc.do('drag', { x: 100, y: 300, onto: 'Archive' }); assert.strictEqual(r.ok, false); assert.strictEqual(r.stale, true); assert.match(r.reason, /scrolled/); assert.deepStrictEqual(drags(pc), []);
  const s = await pc.do('drag', { x: 100, y: 160, onto: 'Archive' }); assert.strictEqual(s.ok, true, s.reason); assert.deepStrictEqual(drags(pc), [[100, 160, 100, 400]]); await pc.end();
});

test('loop: a drag lets go where its goal stands when the pointer has arrived', async () => {
  let to = null; const hud = { cursor: (c) => { to = c; } }; let moved = false;
  const pc = computer({ controls: [button('Next', 50, 50), button('Report', 700, 400), button('Archive', 300, 100)], deps: { hud }, onSleep: (me) => { if (!moved && to && to.x === 700) { moved = true; me.controls = [button('Next', 50, 50), button('Report', 700, 400), button('Trash', 300, 100), button('Archive', 300, 140)]; } } });
  await pc.begin('put the report into the archive'); await pc.do('click', { name: 'Next' }); const r = await pc.do('drag', { name: 'Report', onto: 'Archive' }); assert.ok(moved); assert.strictEqual(r.ok, true, r.reason);
  assert.deepStrictEqual(drags(pc), [[700, 400, 300, 140]]); await pc.end();
});

/** The input monitor of a test: `hand(kind)` is something the person does. */
function person() { let cb = null; return { monitor: { start() {}, stop() {}, on: (f) => { cb = f; return () => {}; } }, hand: (kind = 'click') => cb({ type: 'input', kind }), stop: () => cb({ type: 'stop' }) }; }

test('loop: a thing dragged by its name to a point of an old picture is not let go there', async () => {
  const me = person(); const pc = computer({ controls: [button('Report', 100, 100), button('Archive', 600, 400)], deps: { monitor: me.monitor } }); await pc.begin('put the report into the archive');
  const old = pc.frames[pc.frames.length - 1].frameId; me.hand('scroll'); await until(() => pc.events.some((e) => e.kind === 'resumed')); await until(() => pc.frames.length > 1);
  const r = await pc.do('drag', { name: 'Report', x2: 600, y2: 400, frame_id: old }); assert.strictEqual(r.ok, false); assert.strictEqual(r.stale, true); assert.deepStrictEqual(drags(pc), []);
  const p = await pc.do('drag', { name: 'Report', path: [[300, 300], [600, 400]], frame_id: undefined }); assert.strictEqual(p.ok, false); assert.match(p.reason, /frame/); assert.ok(pc.loop.status().running, 'and the job goes on');
  const s = await pc.do('drag', { name: 'Report', x2: 600, y2: 400 }); assert.strictEqual(s.ok, true, s.reason); assert.strictEqual(drags(pc).length, 1); await pc.end();
});

test('loop: while the person has the mouse, SwoopDive\'s pointer and sign stay as they are', async () => {
  const me = person(); const seen = []; let pc = null; const hud = { cursor: (c) => seen.push(['pointer', c.x, c.y, pc.loop.status().paused]), label: (t) => seen.push(['sign', t, 0, pc.loop.status().paused]) };
  let caret = 100; const field = { ...button('Note', 100, 100), kind: 'field', role: 'AXTextField' };
  pc = computer({ controls: [field, button('Pay', 600, 400)], deps: { hud, monitor: me.monitor }, native: { caret: async () => ({ x: caret, y: 100, w: 2, h: 16, caret: true }) }, onSleep: () => { if (pauseAt && pc.now() > pauseAt) { pauseAt = 0; me.hand('key'); } } }); let pauseAt = 0;
  await pc.begin('write a note and pay for it'); pc.after = (name) => { if (name === 'type') { caret += 60; if (pc.calls.filter((c) => c[0] === 'type').length === 2) me.hand('key'); } };
  const r = await pc.do('type', { text: 'one two three four five six seven eight nine ten eleven' }); assert.strictEqual(r.ok, false); assert.match(r.reason, /took over/);
  await until(() => pc.events.some((e) => e.kind === 'resumed')); assert.deepStrictEqual(seen.filter((x) => x[3]), [], 'nothing of SwoopDive moves while they are at it');
  // The same in the moment before something is paid for: the sign goes on saying that it is paused.
  pc.after = null; pauseAt = pc.now() + 500; const p = await pc.do('click', { x: 600, y: 400, target: 'Pay' }); assert.strictEqual(p.ok, false); assert.strictEqual(pc.clicks(), 0);
  await until(() => pc.events.filter((e) => e.kind === 'resumed').length === 2); assert.deepStrictEqual(seen.filter((x) => x[3]), []); await pc.end();
});

test('loop: the first click after the person was at the mouse waits for the pointer as well', async () => {
  // Afterwards the pointer comes from their arrow, wherever that is: it has a way to go, and the click is made when it is there.
  const me = person(); let way = null; const pc = computer({ controls: [button('Next', 100, 100), button('Save', 600, 400)], deps: { monitor: me.monitor, hud: { cursor: (c) => { if (c.ripple === false) way = { ms: c.ms, at: pc.now() }; } } } });
  let clickedAt = 0; pc.after = (name) => { if (name === 'click') clickedAt = pc.now(); }; await pc.begin('save it'); await pc.do('click', { name: 'Next' });
  me.hand('mouse'); await until(() => pc.events.some((e) => e.kind === 'resumed')); way = null; const r = await pc.do('click', { name: 'Save' }); assert.strictEqual(r.ok, true, r.reason);
  assert.ok(way && way.ms >= 60 && way.ms <= 170, `${way && way.ms}`); assert.ok(clickedAt - way.at >= way.ms - 4, `clicked ${clickedAt - way.at} ms after it had set out for a way of ${way.ms}`); await pc.end();
});

test('loop: a pointer that has set out for the next place is not called back to the text just typed', async () => {
  const seen = []; const hud = { cursor: (c) => seen.push([c.x, c.y]) }; let slow = false; const field = { ...button('Name', 100, 100), kind: 'field', role: 'AXTextField' };
  const pc = computer({ controls: [field, button('Next', 600, 400)], deps: { hud }, native: { caret: async () => { if (slow) for (let i = 0; i < 6; i++) await tick(); return { x: 140, y: 92, w: 2, h: 16, caret: true }; } } });
  await pc.begin('fill it in'); pc.after = (name) => { if (name === 'type') slow = true; }; await pc.do('type', { text: 'Ada', then: [600, 400] }); for (let i = 0; i < 20; i++) await tick();
  assert.deepStrictEqual(seen, [[143, 105], [600, 400]]); await pc.end();
});

test('loop: a slider that is not there with the first pull is taken by its knob for the second', async () => {
  // The knob can only be taken where it is, and lags behind the hand a little: 200 points for 0 to 100, five points short.
  let v = 20; const slider = () => ({ kind: 'slider', role: 'AXSlider', label: 'Volume', x: 200, y: 100, w: 224, h: 24, value: String(v), min: 0, max: 100 }); const knob = () => 100 + v * 2; let pc = null; const missed = [];
  pc = computer({ controls: [slider()], native: { drag: async (o) => { pc.calls.push(['drag', o]); if (Math.abs(o.x - knob()) > 9) missed.push(o.x); else v = Math.max(0, Math.min(100, Math.round((o.x2 - 100) / 2 - 2.5))); pc.controls = [slider()]; pc.frame++; return { ok: true }; }, key: async (o) => { pc.calls.push(['key', o]); return { ok: true }; } } });
  await pc.begin('set the volume to 63'); const r = await pc.do('drag', { x: 200, y: 100, value: 63 }); assert.deepStrictEqual(missed, [], 'pressed beside the knob'); assert.strictEqual(r.ok, true, r.reason); assert.strictEqual(v, 63); await pc.end();
});

test('loop: a slider whose value comes late is pulled once, not corrected by a value from the way', async () => {
  // Chrome and its family tell a new value a moment after it stands on the page, and those of the way before it.
  let told = [20]; const slider = () => ({ kind: 'slider', role: 'AXSlider', label: 'Volume', x: 200, y: 100, w: 224, h: 24, value: String(told.length > 1 ? told.shift() : told[0]), min: 0, max: 100 }); let pc = null; const pulls = []; let v = 20;
  pc = computer({ controls: [slider()], native: { drag: async (o) => { pulls.push([o.x, o.x2]); const was = v; v = Math.max(0, Math.min(100, Math.round((o.x2 - 100) / 2))); told = [was, was, Math.round(was + (v - was) * 0.4), Math.round(was + (v - was) * 0.8), v]; pc.frame++; return { ok: true }; }, key: async (o) => { pc.calls.push(['key', o]); return { ok: true }; } } });
  Object.defineProperty(pc, 'controls', { get: () => [slider()], set() {} }); await pc.begin('set the volume to 70'); const r = await pc.do('drag', { x: 200, y: 100, value: 70 }); assert.strictEqual(r.ok, true, r.reason); assert.strictEqual(v, 70); assert.strictEqual(pulls.length, 1, JSON.stringify(pulls)); await pc.end();
});

test('loop: on Windows a slider that goes on telling its old value after a pull is asked with one arrow key', async () => {
  // Edge 159 tells the value of the first step of a pull, and the true one only after a key.
  let v = 50; let told = 50; const slider = () => ({ kind: 'slider', role: 'AXSlider', label: 'Volume', x: 200, y: 100, w: 224, h: 24, value: String(told), min: 0, max: 100 }); let pc = null; const pulls = []; const keys = [];
  pc = computer({ controls: [slider()], native: { platform: 'win32', drag: async (o) => { pulls.push([o.x, o.x2]); told = v + Math.sign(o.x2 - o.x) * 2; v = Math.max(0, Math.min(100, Math.round((o.x2 - 100) / 2 + 0.6))); pc.frame++; return { ok: true }; }, key: async (o) => { keys.push(o.combo); const was = v; v = Math.max(0, Math.min(100, v + (o.combo === 'right' ? 1 : -1))); if (v !== was) told = v; pc.frame++; return { ok: true }; } } });
  Object.defineProperty(pc, 'controls', { get: () => [slider()], set() {} }); await pc.begin('set the volume, three times');
  for (const goal of [20, 87, 100, 3, 64]) { pulls.length = 0; keys.length = 0; const r = await pc.do('drag', { x: 200, y: 100, value: goal }); assert.strictEqual(r.ok, true, `${goal}: ${r.reason}`); assert.strictEqual(v, goal); assert.strictEqual(pulls.length, 1, `${goal}: ${JSON.stringify(pulls)}`); assert.ok(keys.length <= 4, `${goal}: ${keys}`); } await pc.end();
});

test('loop: the same key is pressed again when something else was done in between, and refused when nothing was', async () => {
  const pc = computer({ controls: [button('Go', 100, 100)] }); await pc.begin('send three lines'); const newest = () => ({ frame_id: (pc.results[pc.results.length - 1] || {}).newest_frame || pc.frames[pc.frames.length - 1].frameId });
  pc.after = (name) => { if (name === 'key') pc.frame--; }; const press = () => pc.do('key', { combo: 'return', ...newest() }); // nothing is seen of the Return at once
  for (const line of ['one', 'two', 'three', 'four']) { const w = await pc.do('type', { text: line, quick: 'settle', ...newest() }); assert.strictEqual(w.ok, true, w.reason); const r = await press(); assert.strictEqual(r.ok, true, `${line}: ${r.reason}`); assert.strictEqual(r.unchanged, true); }
  assert.strictEqual((await press()).ok, true); const no = await press(); assert.strictEqual(no.ok, false); assert.match(no.reason, /same step/); assert.strictEqual(pc.calls.filter((c) => c[0] === 'key').length, 5); await pc.end();
});

test('loop: the same steps a third time are refused when the last of them brought nothing twice', async () => {
  for (const [first, last] of [[['type', { text: 'one' }], ['key', { combo: 'return' }]], [['click', { x: 100, y: 100, target: 'Go' }], ['click', { x: 300, y: 100, target: 'Next' }]]]) {
    const pc = computer({ controls: [button('Go', 100, 100), button('Next', 300, 100)], changes: false }); await pc.begin('go on'); const newest = () => ({ frame_id: (pc.results[pc.results.length - 1] || {}).newest_frame || pc.frames[pc.frames.length - 1].frameId });
    const both = async () => { const r = await pc.do(first[0], { ...first[1], quick: 'fast', ...newest() }); assert.strictEqual(r.ok, true, r.reason); return pc.do(last[0], { ...last[1], ...newest() }); };
    assert.strictEqual((await both()).unchanged, true); assert.strictEqual((await both()).unchanged, true); const no = await both(); assert.strictEqual(no.ok, false, `${last[0]} a third time`); assert.match(no.reason, /same step/); await pc.end();
  }
});

test('loop: the same click counts as the same also when another next step comes with it', async () => {
  const pc = computer({ controls: [button('Go', 100, 100)], changes: false }); await pc.begin('go'); const go = (n) => pc.do('click', { x: 100, y: 100, target: 'Go', planned: n, thing: { label: 'Go', kind: 'button', of: n }, then: [300 + 40 * n, 300] });
  assert.strictEqual((await go(1)).unchanged, true); assert.strictEqual((await go(2)).unchanged, true); const no = await go(3); assert.strictEqual(no.ok, false); assert.match(no.reason, /same step/); assert.strictEqual(pc.clicks(), 2); await pc.end();
});

test('loop: a key that waits for an app to settle is not pressed any more after a stop or when the person has taken over', async () => {
  for (const how of ['input', 'stop']) {
    const me = person(); let pc = null; let last = 0; let waited = false; const Notes = { name: 'Notes', bundleId: 'com.notes', pid: 8 };
    pc = computer({ controls: [button('Go', 100, 100)], deps: { monitor: me.monitor, switchSettleMs: 4000, openApp: async () => { pc.front = Notes; return { ok: true }; } }, onSleep: (_, t) => { if (t - last > 1000 && last) { waited = true; if (how === 'stop') me.stop(); else me.hand('key'); } last = t; } });
    await pc.begin('make a new note'); const o = await pc.do('open', { app: 'Notes', quick: 'fast' }); assert.strictEqual(o.ok, true, o.reason);
    const r = await pc.do('key', { combo: 'cmd+n', frame_id: o.newest_frame }); assert.ok(waited, 'it waited for the app');
    assert.deepStrictEqual(pc.calls.filter((c) => c[0] === 'key'), [], how); if (how === 'input') { assert.strictEqual(r.ok, false); assert.match(r.reason, /took over/); } await pc.end();
  }
});

test('loop: a wait on a screen that never rests is not waited out twice', async () => {
  // A film plays: there is a new picture every 40 ms, and no stillness ever.
  const waits = []; const watcher = { start: async () => ({ ok: true, pointsWidth: 800, pointsHeight: 500 }), stop: async () => ({}), lastError: () => '', status: async () => ({ frameId: 1 + Math.floor(pc.now() / 40), stillMs: 0 }),
    frame: async () => ({ jpeg: 'QUJD', width: 800, height: 500, scale: 1, pointsWidth: 800, pointsHeight: 500, frameId: 1 + Math.floor(pc.now() / 40) }), settle: async (o) => { if (!o.since) waits.push(o.budgetMs); return { settled: false, changed: true }; } };
  const pc = computer({ controls: [button('Next', 100, 100)], deps: { watcher } }); await pc.begin('go on'); const newest = () => ({ frame_id: (pc.results[pc.results.length - 1] || {}).newest_frame || pc.frames[pc.frames.length - 1].frameId });
  await pc.do('click', { name: 'Next', quick: 'settle' }); waits.length = 0; let r = await pc.do('wait', { ms: 1500, tail: true, ...newest() }); assert.strictEqual(r.ok, true); assert.strictEqual(waits.length, 1, `the end of a list: ${waits}`);
  await pc.do('click', { name: 'Next', quick: 'settle', ...newest() }); waits.length = 0; r = await pc.do('wait', { ms: 1500, ...newest() }); assert.strictEqual(r.ok, true); assert.strictEqual(waits.length, 1, `after steps nobody looked at: ${waits}`);
  waits.length = 0; await pc.do('wait', { ms: 300, quick: 'fast', ...newest() }); assert.strictEqual(waits.length, 1, `between two steps it rests once, too: ${waits}`); await pc.end();
});

test('loop: an app that came up under another name, or not at all, does not leave the job without an app', async () => {
  // Asked for as "Writer" it opens and calls itself "Office Writer": by the name it was asked for nobody finds it.
  const Writer = { name: 'Office Writer', bundleId: 'com.writer', pid: 8 }; let pc = null;
  const engine = { last: () => null, see: async (o = {}) => { if (o.app && !/^(fake|office writer)$/i.test(o.app)) return null; const elements = pc.controls.map((c, i) => ({ index: i, enabled: true, windowIndex: 1, value: '', ...c, frame: { x: c.x - 10, y: c.y - 10, w: 20, h: 20 }, center: { x: c.x, y: c.y } })); return { snapshot: { snap: 's1', app: pc.front, windowFrame: { x: 0, y: 0, w: 800, h: 500 }, windows: [], away: [], stats: {}, secureFrames: [], elements }, text: 'button "Blank page"' }; } };
  pc = computer({ controls: [button('Blank page', 100, 100)], deps: { engine, openApp: async () => { pc.front = Writer; return { ok: true }; } } }); await pc.begin('write a letter');
  const o = await pc.do('open', { app: 'Writer' }); assert.strictEqual(o.ok, false); assert.match(o.reason, /did not open/);
  const c = await pc.do('click', { name: 'Blank page' }); assert.strictEqual(c.ok, true, c.reason); const w = await pc.do('type', { text: 'Dear Ana' }); assert.strictEqual(w.ok, true, w.reason); await pc.end();
});

test('loop: a turn left behind that cannot be taken away does not hang the next job', { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dd-turn-')); const file = path.join(dir, 'turn'); fs.writeFileSync(file, JSON.stringify({ pid: process.pid, id: 'x', until: 1 })); fs.chmodSync(dir, 0o555);
  try { let t = 1000; let asked = 0; const now = () => { if (++asked > 500) throw new Error('round and round without a wait'); return t; }; const back = await takeTurn({ file, waitMs: 600, now, sleep: async (ms) => { t += ms; } }); assert.ok(back, 'nobody else is at work'); back(); assert.ok(t >= 1600 && t < 2000, `${t}`); } finally { fs.chmodSync(dir, 0o755); }
});

test('loop: a wait for something new is not over with what the answered picture showed already', async () => {
  // The page comes up while the controls are being read for the picture: the picture has it. The answer to it is to wait for what comes next.
  let late = 0; const engine = { last: () => null, see: async () => { if (late) { pc.frame += late; late = 0; } return { snapshot: { snap: 's1', app: { name: 'Fake', bundleId: 'com.fake', pid: 7 }, windowFrame: { x: 0, y: 0, w: 800, h: 500 }, windows: [], away: [], stats: {}, secureFrames: [], elements: [] }, text: '' }; } };
  let t = 1000; const sleep = async (ms) => { if (ms === 1000) for (let i = 0; i < 200; i++) await tick(); else t += ms; await tick(); }; // the watch loop beside it (once a second here) does not move this clock
  const pc = computer({ deps: { engine, sleep, now: () => t, fps: 1 } }); await pc.begin('see what comes'); late = 1; await pc.do('look'); const n = pc.frame;
  const w = await pc.do('wait', { ms: 500 }); assert.ok(w.waitedMs >= 450, `it was over after ${w.waitedMs} ms with nothing new`); assert.strictEqual(pc.frame, n);
  pc.frame++; const v = await pc.do('wait', { ms: 500 }); assert.ok(v.waitedMs <= 60, `something new ends it: ${v.waitedMs}`); await pc.end();
});

test('loop: the pointer does not come back when the job is over', async () => {
  const seen = []; const hud = { cursor: (c) => seen.push(['pointer', c.x]), clear: () => seen.push(['away']) }; let slow = false; let answered = false; const field = { ...button('Name', 100, 100), kind: 'field', role: 'AXTextField' };
  const pc = computer({ controls: [field], deps: { hud }, native: { caret: async () => { if (slow) { for (let i = 0; i < 60; i++) await tick(); answered = true; return { x: 240, y: 92, w: 2, h: 16, caret: true }; } return { x: 140, y: 92, w: 2, h: 16, caret: true }; } } }); // an app that is slow to say where its caret is
  await pc.begin('fill it in'); pc.after = (name) => { if (name === 'type') slow = true; }; assert.ok((await pc.do('type', { text: 'Ada' })).ok); await pc.end(); await until(() => answered); for (let i = 0; i < 5; i++) await tick();
  assert.ok(answered); assert.deepStrictEqual(seen[seen.length - 1], ['away'], JSON.stringify(seen));
});
