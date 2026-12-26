'use strict';
require('./helpers/seal');
/** Lines planned on one screen and carried out on the next ones: what is greyed out, what lies on top, what only looks different, what else came up. */
const test = require('node:test');
const assert = require('node:assert');
const { computer, button } = require('./helpers/computer');
const patched = (diff) => ({ native: { patch: async () => ({ ok: true, known: true, diff }) } });

test('a browser that is still fetching a page: only the circle in its tab turns, and the wait goes on; with nothing turning it ends soon', async () => {
  const web = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }; const page = { kind: 'web area', label: 'Sign in here', x: 400, y: 300, w: 800, h: 400, windowIndex: 1 };
  const go = async ({ front = web, turns = true, focus = null }) => { let n = 0; const pc = computer({ front, focus, controls: [page, button('Go on', 100, 200)], onSleep: (c, t) => { if (t > 7000 && c.controls.length === 2) { c.controls.push(button('Signed in as Kim', 100, 260)); c.frame++; c.still = 0; } } });
    pc.jpeg = (o) => (o.region ? (pc.strip = o.region, turns && pc.now() < 7000 ? `QUJD${String(++n % 9).repeat(4)}` : 'QUJD') : 'QUJD'); await pc.begin('Sign in'); const t = pc.now(); const r = await pc.do('wait', { text: 'Signed in as Kim', ms: 12000 }); const took = pc.now() - t; await pc.end(); return { r, took, strip: pc.strip }; };
  let v = await go({}); assert.ok(v.r.ok, v.r.reason); assert.deepEqual(v.strip, { x: 0, y: 0, w: 800, h: 100 }, 'only what is above the page');
  v = await go({ turns: false }); assert.equal(v.r.ok, false); assert.match(v.r.reason, /nothing has come up for/); assert.ok(v.took < 5000, `${v.took}`);
  v = await go({ front: { name: 'Notes', bundleId: 'com.apple.Notes', pid: 7 } }); assert.equal(v.r.ok, false, 'no browser, no such circle'); assert.equal(v.strip, undefined);
  v = await go({ focus: { kind: 'text field', role: 'AXTextField', label: 'Address', frame: { x: 100, y: 20, w: 400, h: 30 } } }); assert.equal(v.r.ok, false, 'the cursor blinks up there: that is no circle');
});

test('Safari: while its button says that loading can be stopped the wait goes on, in any language; when it changes back nothing has come up', async () => {
  const web = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }; const page = { kind: 'web area', label: 'Sign in here', x: 400, y: 300, w: 800, h: 400, windowIndex: 1 };
  for (const name of ['Stop loading this page', 'Laden dieser Seite beenden', 'このページの読み込みを中止します']) {
    const load = button('Reload', 700, 30); const pc = computer({ front: web, controls: [page, button('Go on', 100, 200), load], onSleep: (c, t) => { load.label = t > 9000 ? 'Reload' : name; } }); await pc.begin('Sign in'); const t = pc.now(); const r = await pc.do('wait', { text: 'Signed in as Kim', ms: 14000 }); const took = pc.now() - t; await pc.end();
    assert.equal(r.ok, false); assert.match(r.reason, /nothing has come up for/, name); assert.ok(took > 7500 && took < 12500, `${name}: ${took}`);
  }
});

test('a browser with two windows: the words that are waited for count in the front one only, a menu that hangs over it included', async () => {
  const web = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 7 }; const page = { kind: 'web area', label: 'Shop', x: 400, y: 300, w: 800, h: 400, windowIndex: 1 };
  const go = async (front, n, popup) => { const pc = computer({ front, controls: [page, button('Pay', 100, 200), { kind: 'text', label: '', value: 'Thank you', x: 300, y: 250, windowIndex: n }], deps: {} }); pc.popups = [{ n: 2, frame: { x: 200, y: 200, w: 300, h: 200 }, popup }]; pc.listed = true; await pc.begin('Buy it'); const r = await pc.do('wait', { text: 'Thank you', ms: 3000 }); await pc.end(); return r; };
  let r = await go(web, 2, false); assert.equal(r.ok, false, 'it stands in the window behind'); r = await go(web, 1, false); assert.ok(r.ok, r.reason); r = await go(web, 2, true); assert.ok(r.ok, r.reason);
  r = await go({ name: 'Notes', bundleId: 'com.apple.Notes', pid: 7 }, 2, false); assert.ok(r.ok, 'the windows of another program belong together');
});

test('a wheel without a place turns in the middle of the window in front, not beside a window that stands to one side; a place that was said is kept', async () => {
  const at = []; const pc = computer({ controls: [button('Send', 60, 60)], native: { move: async (p) => { at.push([p.x, p.y]); return { ok: true }; } } }); pc.window = { x: 0, y: 20, w: 300, h: 400 }; await pc.begin('Read the list'); await pc.do('look');
  let r = await pc.do('scroll', { x: 400, y: 250, dy: 20, mid: true }); assert.ok(r.ok, r.reason); r = await pc.do('scroll', { x: 410, y: 255, dy: 20 }); assert.ok(r.ok, r.reason); pc.window = { x: 700, y: 400, w: 400, h: 300 }; await pc.do('look'); r = await pc.do('scroll', { x: 400, y: 250, dy: 20, mid: true }); assert.ok(r.ok, r.reason); await pc.end();
  assert.deepStrictEqual(at.filter((p, i) => i === 0 || String(p) !== String(at[i - 1])), [[150, 220], [410, 255], [750, 450]], 'of a window that goes over the edge the middle of what can be seen');
});

test('greyed out: a control that is there but cannot be used yet is waited for, and pressed once', async () => {
  const pc = computer({ controls: [button('Book', 100, 100, { enabled: false }), button('Other', 300, 100)], onSleep: (c, t) => { if (t > 2200) c.controls[0].enabled = true; if (t < 2200) c.still = 100; } }); await pc.begin('Book a seat');
  const r = await pc.do('click', { name: 'Book' }); assert.ok(r.ok, r.reason); assert.equal(pc.clicks(), 1); assert.ok(pc.now() >= 2200); await pc.end();
});

test('greyed out for good: it is not pressed for nothing, and the answer says what is the matter', async () => {
  const pc = computer({ controls: [button('Book', 100, 100, { enabled: false }), button('Other', 300, 100)] }); await pc.begin('Book a seat'); const t = pc.now();
  const r = await pc.do('click', { name: 'Book' }); assert.equal(r.ok, false); assert.match(r.reason, /"Book" is there, but greyed out/); assert.equal(pc.clicks(), 0); assert.ok(pc.now() - t < 4000, 'nothing moves: it does not wait for long'); await pc.end();
});

test('something lies over it: that is said, not that there is no such thing', async () => {
  const pc = computer({ controls: [button('Seats', 100, 100)], native: { hit: async () => ({ ok: true, hit: true, pid: 7, app: { name: 'Fake', bundleId: 'com.fake', pid: 7 }, node: { role: 'AXGroup', title: 'Our newsletter', x: 0, y: 0, w: 800, h: 500 } }) } }); await pc.begin('Fill in the seats');
  const r = await pc.do('click', { name: 'Seats' }); assert.equal(r.ok, false); assert.match(r.reason, /"Seats" is there, but something lies over it: "Our newsletter"/); assert.equal(pc.clicks(), 0); await pc.end();
});

test('a link that goes on in the next line: its own words are clicked, not the middle of the box around both lines', async () => {
  const link = { kind: 'link', role: 'AXLink', label: 'browse your files.', x: 300, y: 110, w: 380, h: 40, windowIndex: 1 }; const words = { kind: 'text', role: 'AXStaticText', label: '', value: ' browse your files.', x: 170, y: 120, w: 116, h: 20, windowIndex: 1 };
  const over = (what) => async ({ x, y }) => ({ ok: true, hit: true, pid: 7, app: { name: 'Fake', bundleId: 'com.fake', pid: 7 }, node: !what && Math.abs(x - 170) < 58 && Math.abs(y - 120) < 10 ? { role: 'AXStaticText', value: ' browse your files.', x: 112, y: 110, w: 116, h: 20 } : { role: 'AXStaticText', value: what || 'Drag your packages here, or', x: 110, y: 90, w: 380, h: 20 } });
  const go = async (what) => { const pc = computer({ controls: [link, words], native: { hit: over(what) } }); await pc.begin('Pick a file'); const r = await pc.do('click', { name: 'browse your files.' }); const at = pc.calls.filter((c) => c[0] === 'click').map((c) => [c[1].x, c[1].y]); await pc.end(); return { r, at }; };
  let v = await go(''); assert.ok(v.r.ok, v.r.reason); assert.deepEqual(v.at, [[170, 120]]);
  v = await go('We use cookies'); assert.equal(v.r.ok, false, 'when something does lie over all of it, it is not clicked'); assert.match(v.r.reason, /something lies over it/); assert.deepEqual(v.at, []);
});

test('a planned place that is lit in another way now: the same name there is what was meant, another name is not', async () => {
  const one = async (label, thing, diff = 0.6) => { const pc = computer({ controls: [button(label, 100, 100)], ...patched(diff) }); await pc.begin('Go on'); const seen = pc.frames[pc.frames.length - 1].frameId; const r = await pc.do('click', { x: 100, y: 100, seen, ...(thing ? { thing } : {}) }); const n = pc.clicks(); await pc.end(); return { r, n }; };
  let v = await one('Seats', { label: 'Seats', kind: 'button' }); assert.ok(v.r.ok, v.r.reason); assert.equal(v.n, 1);
  v = await one('Unfollow', { label: 'Follow', kind: 'button' }); assert.equal(v.r.ok, false); assert.match(v.r.reason, /looks different now/); assert.equal(v.n, 0);
  v = await one('?', { label: 'copper', kind: 'button', waited: true }); assert.ok(v.r.ok, 'after a wait that was planned it is a card that is turned back'); assert.equal(v.n, 1);
  v = await one('Seats', null); assert.equal(v.n, 0, 'nothing was said of that place: it has to look as it did');
});

test('a brush stroke over fresh paint: a canvas that names nothing looks different because of the stroke before it, and the next one is drawn', async () => {
  const canvas = { hit: async () => ({ ok: true, hit: true, pid: 7, app: { name: 'Fake', bundleId: 'com.fake', pid: 7 }, node: { role: 'AXWindow', x: 0, y: 0, w: 1400, h: 900 } }), patch: async () => ({ ok: true, known: true, diff: 0.8 }) };
  const pc = computer({ controls: [button('Layers', 1000, 100)], native: canvas }); await pc.begin('Paint a lake'); const seen = pc.frames[pc.frames.length - 1].frameId; const drags = () => pc.calls.filter((c) => c[0] === 'drag').length;
  let r = await pc.do('drag', { x: 70, y: 200, x2: 780, y2: 210, path: [{ x: 70, y: 200 }, { x: 300, y: 190 }, { x: 500, y: 220 }, { x: 780, y: 210 }], seen }); assert.ok(r.ok, r.reason); assert.equal(drags(), 1);
  r = await pc.do('click', { x: 700, y: 400, seen }); assert.ok(r.ok, `the wheel of colors turned with the click before it: ${r.reason}`); await pc.end();
  const other = computer({ controls: [button('Layers', 1000, 100)], native: { ...canvas, hit: async () => ({ ok: true, hit: true, pid: 7, app: { name: 'Fake', bundleId: 'com.fake', pid: 7 }, node: { role: 'AXWindow', title: 'Save changes?', x: 200, y: 100, w: 400, h: 200 } }) } }); await other.begin('Paint a lake');
  r = await other.do('drag', { x: 270, y: 200, x2: 500, y2: 210, path: [{ x: 270, y: 200 }, { x: 300, y: 190 }, { x: 500, y: 210 }], seen: other.frames[other.frames.length - 1].frameId }); assert.equal(r.ok, false, 'a window with a name of its own lies there now: nothing is drawn on it'); await other.end();
});

test('a wait for words goes on while the page in the browser is still empty; a page with other words on it ends it as before', async () => {
  const play = async (comes) => {
    const edge = { name: 'Microsoft Edge', bundleId: 'msedge.exe', pid: 7 }; const page = (label) => ({ kind: 'web area', role: 'AXWebArea', label, x: 400, y: 300, w: 780, h: 400 }); let went = 0;
    const pc = computer({ front: edge, controls: [button('Start', 60, 40), page('Start'), { kind: 'text', label: 'Good morning', x: 400, y: 200 }], onSleep: (c) => { c.frame++; c.still = 50; if (went && c.now() - went >= 1500) c.controls[0] = button('Orders', 60, 40); if (went && c.now() - went >= 6000 && c.controls.length === 2) c.controls.push({ kind: 'text', label: comes, x: 400, y: 260 }); } });
    pc.after = (n) => { if (n === 'key' && !went) { went = pc.now(); pc.controls.splice(1, 2, page('Orders')); } }; await pc.begin('Read the order'); await pc.do('key', { combo: 'return' }); const t = pc.now(); const r = await pc.do('wait', { text: 'Order 7788', ms: 10000 }); const ms = pc.now() - t; await pc.end(); return { r, ms };
  };
  let p = await play('Order 7788'); assert.ok(p.r.ok, p.r.reason); assert.ok(p.ms >= 4500 && p.ms < 7000, `${p.ms}`);
  p = await play('This page was moved'); assert.equal(p.r.ok, false); assert.match(p.r.reason, /something else came up and rests/); assert.ok(p.ms > 5500 && p.ms < 8500, `${p.ms}`);
});

test('a wait for words ends when other words came up with the click before it, and not at the clock', async () => {
  const pc = computer({ controls: [button('Book', 100, 100)], onSleep: (c) => { c.frame++; c.still = 50; } }); pc.after = (n) => { if (n === 'click') pc.controls.push({ kind: 'text', label: 'The server was busy. Press Book again.', x: 400, y: 300 }); }; await pc.begin('Book a seat');
  assert.ok((await pc.do('click', { name: 'Book' })).ok); const t = pc.now(); const r = await pc.do('wait', { text: 'Thank you', ms: 10000 }); assert.equal(r.ok, false); assert.match(r.reason, /something else came up and rests/); assert.ok(pc.now() - t < 3000, `${pc.now() - t}`); await pc.end();
});

test('the last wait of an answer: what the click brought is there already, so it is shown at once', async () => {
  const pc = computer({ controls: [button('Next', 100, 100)] }); await pc.begin('Go on'); assert.ok((await pc.do('click', { name: 'Next' })).ok); let t = pc.now(); assert.ok((await pc.do('wait', { ms: 1500, tail: true })).ok); assert.ok(pc.now() - t < 800, `${pc.now() - t}`);
  t = pc.now(); assert.ok((await pc.do('wait', { ms: 1500, tail: true })).ok); assert.ok(pc.now() - t >= 400, 'the next one waits for something new'); await pc.end();
});

test('a wait for words does not go on while only a ball rolls', async () => {
  const pc = computer({ controls: [button('Next', 100, 100)], onSleep: (c) => { c.frame++; c.still = 10; } }); await pc.begin('Go on'); const t = pc.now(); const r = await pc.do('wait', { text: 'Thank you', ms: 10000 }); assert.equal(r.ok, false); assert.match(r.reason, /nothing has come up for/); assert.ok(pc.now() - t < 5000, `${pc.now() - t}`); await pc.end();
});

test('react xN means all there are: it ends when another page is there, or when nothing more comes', async () => {
  const run = async (change) => { let done = 0; const react = { start: async () => ({ ok: true }), status: async () => ({ ok: true, on: true, done, spots: done ? [[100, 100]] : [] }), stop: async () => ({ ok: true, on: false, done }) };
    const pc = computer({ controls: [{ kind: 'heading', label: 'Click every blue circle', x: 200, y: 50 }], native: { react }, onSleep: (c, t) => { if (t > 2500 && t < 6000) { done = Math.min(4, Math.floor((t - 2500) / 500)); c.still = 0; } if (change && t > 6500) c.controls = [{ kind: 'heading', label: 'Fill in the form', x: 200, y: 50 }]; if (change) c.still = 0; } });
    await pc.begin('Click the circles'); const t = pc.now(); const r = await pc.do('react', { color: 'blue', times: 30, ms: 80000 }); const ms = pc.now() - t; await pc.end(); return { r, ms }; };
  const a = await run(true); assert.ok(a.r.ok, a.r.reason); assert.match(a.r.note || '', /clicked 4 times, then another page came up/); assert.ok(a.ms < 9000, `${a.ms}`);
  const b = await run(false); assert.ok(b.r.ok, b.r.reason); assert.match(b.r.note || '', /clicked 4 times, then nothing more came/); assert.ok(b.ms < 12000, `${b.ms}`);
});

test('the next page has something blue too: the reflex ends there all the same, also with a tab bar that never changes; a score that counts is no new page', async () => {
  const web = { kind: 'web area', label: 'Test', x: 400, y: 300, big: true }; const tab = { kind: 'text', label: 'Tab title', x: 600, y: 60 }; const bar = (v) => ({ kind: 'text field', label: 'smart search field', value: v, x: 400, y: 40 });
  const page = (n, head, more = []) => [tab, bar(`site/test?k=${n}`), web, { kind: 'text', label: `Task ${n} of 26`, x: 500, y: 120 }, { kind: 'heading', label: head, x: 500, y: 150 }, ...more];
  const run = async (change) => { let done = 0; const react = { start: async () => ({ ok: true }), status: async () => ({ ok: true, on: done < 30, done, spots: done ? [[100, 100]] : [] }), stop: async () => ({ ok: true, on: false, done }) };
    const pc = computer({ controls: page(20, 'Click every blue circle'), native: { react }, onSleep: (c, t) => { done = Math.min(30, Math.floor(t / 600)); c.still = 0; change(c, t); } });
    await pc.begin('Click the circles'); const t = pc.now(); const r = await pc.do('react', { color: 'blue', times: 30, ms: 80000 }); const ms = pc.now() - t; await pc.end(); return { r, ms, done }; };
  const a = await run((c, t) => { if (t > 6000) c.controls = page(21, 'Drag each disc'); }); assert.match(a.r.note || a.r.reason, /then another page came up/); assert.ok(a.ms < 7500, `${a.ms}`); assert.ok(a.done < 13, `${a.done}`);
  const b = await run((c, t) => { c.controls = page(20, 'Click every blue circle', [{ kind: 'text', label: `Score ${Math.floor(t / 600)}`, x: 500, y: 180 }]); }); assert.equal(b.done, 30, 'the same page: it goes on to the end'); assert.ok(b.r.ok || /30/.test(b.r.reason || ''), JSON.stringify(b.r).slice(0, 200));
});

test('the helper saw before a click that its page is gone: that is told as the end of the job, not as a fault', async () => {
  let started = null; const react = { start: async (o) => { started = o; return { ok: true }; }, status: async () => ({ ok: true, on: false, done: 8, why: 'another page came up', spots: [[100, 100]] }), stop: async () => ({ ok: true, on: false, done: 8 }) };
  const pc = computer({ controls: [{ kind: 'heading', label: 'Click every blue circle', x: 200, y: 50 }], native: { react } }); await pc.begin('Click the circles'); const r = await pc.do('react', { color: 'blue', times: 30, ms: 80000 }); await pc.end();
  assert.ok(r.ok, r.reason); assert.match(r.note, /clicked 8 times, then another page came up/); if (started.page) assert.ok(started.page.pid > 0);
});

test('a reflex that waits for one thing does not wait on when its page is gone', async () => {
  const react = { start: async () => ({ ok: true }), status: async () => ({ ok: true, on: true, done: 0, spots: [] }), stop: async () => ({ ok: true, on: false, done: 0 }) };
  const pc = computer({ controls: [{ kind: 'heading', label: 'Click the red square', x: 200, y: 50 }], native: { react }, onSleep: (c, t) => { if (t > 4000) c.controls = [{ kind: 'heading', label: 'Fill in the form', x: 200, y: 50 }]; } });
  await pc.begin('Click the square'); const t = pc.now(); const r = await pc.do('react', { color: 'red', times: 1, ms: 22000 }); const ms = pc.now() - t; await pc.end(); assert.equal(r.ok, false); assert.match(r.reason, /another page came up/); assert.ok(ms < 8000, `${ms}`);
});

test('wait 6900 is exactly so long, whatever changes meanwhile; what does not go by itself is not waited for', async () => {
  const pc = computer({ controls: [button('Next', 100, 100), { kind: 'text', label: 'Task 1', x: 300, y: 50 }], onSleep: (c) => { c.frame++; } }); await pc.begin('Go on'); const w = await pc.do('wait', { ms: 6900, full: true }); assert.ok(w.ok); assert.ok(Math.abs(w.waitedMs - 6900) < 500, `${w.waitedMs}`);
  pc.still = 5000; const t = pc.now(); const r = await pc.do('wait', { text: 'Task 1', gone: true, ms: 15000 }); assert.equal(r.ok, false); assert.match(r.reason, /still on the screen, and nothing has moved for 3 s/); assert.ok(pc.now() - t < 4000, `${pc.now() - t}`); await pc.end();
});

test('words that stand alone are clicked by what they say, when it stands there once', async () => {
  const letter = (label, x) => ({ kind: 'text', role: 'AXStaticText', label, x, y: 200 }); const pc = computer({ controls: [letter('F', 100), letter('E', 200), letter('F', 300)] }); await pc.begin('Click the letter that is different'); const r = await pc.do('click', { name: 'E' }); assert.ok(r.ok, r.reason); assert.deepStrictEqual([pc.calls[pc.calls.length - 1][1].x, pc.clicks()], [200, 1]);
  assert.equal((await pc.do('click', { name: 'F' })).ok, false, 'twice: that has to be told by its place'); await pc.end();
});
