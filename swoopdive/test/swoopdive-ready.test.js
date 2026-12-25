'use strict'; require('./helpers/seal');
require('./helpers/seal');
/** What is made ready for later in the hands themselves, a thing that is followed, and what ends when something was heard. */
const test = require('node:test'); const assert = require('node:assert'); const { computer, button, until, tick } = require('./helpers/computer'); const { readLine } = require('../src/hand-lines');
const beats = (pc) => pc.calls.filter((c) => ['click', 'key'].includes(c[0])).map((c) => c[1].combo || `${c[1].x},${c[1].y}`);

test('ready: a click and a key are checked when they are made ready, nothing is done; `fire` does them at once', async () => {
  const pc = computer({ controls: [button('Halt', 100, 100), button('Other', 300, 100)] }); await pc.begin('Listen and press Halt'); const r = await pc.do('react', { when: 'armed', arm: 'a1', name: 'Halt' }); assert.ok(r.ok, r.reason); assert.ok((await pc.do('react', { when: 'armed', arm: 'a2', combo: 'space' })).ok); assert.deepStrictEqual(beats(pc), []);
  assert.ok((await pc.loop.fire('a1')).ok); assert.ok((await pc.loop.fire('a2')).ok); assert.deepStrictEqual(beats(pc), ['100,100', 'space']); assert.strictEqual(await pc.loop.fire('a9'), null); await pc.end(); assert.strictEqual(await pc.loop.fire('a1'), null, 'not after the job');
});

test('ready: whatever the tools ask of the agent reaches the hands also in the app, through everything that lies between them', async () => {
  const fs = require('node:fs'); const path = require('node:path'); const text = fs.readFileSync(path.join(__dirname, '..', 'src', 'mcp.js'), 'utf8'); const names = [...new Set([...text.matchAll(/(?<![\w.])agent\.(\w+)\(/g)].map((m) => m[1]))]; assert.ok(names.length > 8, names.join()); const { createAgent } = require('..'); const calls = []; const live = new Proxy({}, { get: (_, k) => (...a) => { calls.push([k, ...a]); return k === 'status' ? { running: false } : k === 'wentOff' ? ['x'] : Promise.resolve(k); } });
  const agent = createAgent({ native: {}, engine: {}, watcher: null, monitor: null, hud: {}, live }); for (const n of names) assert.strictEqual(typeof agent[n], 'function', `agent.${n}`); assert.strictEqual(await agent.moment({ ago: 300, n: 4 }), 'moment'); assert.strictEqual(await agent.keepPast(true), 'keepPast'); assert.deepStrictEqual(agent.wentOff(), ['x']); await agent.unready(); assert.deepStrictEqual(calls, [['moment', { ago: 300, n: 4 }], ['keepPast', true], ['wentOff'], ['unready']]);
});

test('ready: what a person would be asked about is never made ready, and neither is a shortcut or Return', async () => {
  const pc = computer({ controls: [button('Delete account', 100, 100), button('Place order', 300, 100), button('Send', 200, 300)] }); await pc.begin('Do what the voice says'); for (const name of ['Delete account', 'Place order']) { const r = await pc.do('react', { when: 'armed', arm: name, name }); assert.ok(!r.ok, name); assert.strictEqual(await pc.loop.fire(name), null); }
  for (const combo of ['return', 'cmd+q', 'delete']) assert.ok(!(await pc.do('react', { when: 'armed', arm: 'k', combo })).ok, combo); assert.deepStrictEqual(beats(pc), []); await pc.end();
});

test('ready: when another thing or another program is there by then, it is not done blindly but like any other step', async () => {
  const pc = computer({ controls: [button('Halt', 100, 100)] }); await pc.begin('Listen'); assert.ok((await pc.do('react', { when: 'armed', arm: 'a1', name: 'Halt' })).ok); pc.controls[0].label = 'Pay now'; assert.strictEqual(await pc.loop.fire('a1'), null); pc.controls[0].label = 'Halt'; pc.front = { name: 'Else', bundleId: 'com.else', pid: 9 }; assert.strictEqual(await pc.loop.fire('a1'), null); assert.deepStrictEqual(beats(pc), []); await pc.end();
});

test('ready: after a key that went off by itself the next plain key needs no new picture; a place in the picture, Return, and anything after a click do', async () => {
  const pc = computer({ controls: [button('Halt', 100, 100)] }); await pc.begin('Listen'); const old = () => pc.frames[pc.frames.length - 1].frameId; for (const [arm, more] of [['a1', { combo: 'space' }], ['a2', { combo: 'space' }], ['a3', { combo: 'space' }], ['a4', { name: 'Halt' }]]) assert.ok((await pc.do('react', { when: 'armed', arm, ...more })).ok);
  let f = old(); assert.ok((await pc.loop.fire('a1')).ok); assert.ok((await pc.loop.fire('a2')).ok); let r = await pc.do('key', { combo: 'space', frame_id: f }); assert.ok(r.ok, r.reason); r = await pc.do('key', { combo: 'space', frame_id: f }); assert.ok(r.stale, 'but its own last step it has to see');
  f = old(); assert.ok((await pc.loop.fire('a3')).ok); for (const [name, a] of [['key', { combo: 'return' }], ['key', { combo: 'cmd+s' }], ['click', { x: 100, y: 100 }]]) { r = await pc.do(name, { ...a, frame_id: f }); assert.ok(r.stale, `${name} ${JSON.stringify(a)}`); } f = old(); assert.ok((await pc.loop.fire('a4')).ok); r = await pc.do('key', { combo: 'space', frame_id: f }); assert.ok(r.stale, 'a click may have moved the keyboard'); await pc.end();
});

test('heard: a wait that was asked for ends where it is, and so does a reflex; the job goes on', async () => {
  let cut = false; const react = { start: async () => ({ ok: true }), status: async () => ({ ok: true, on: true, done: 1, spots: [[5, 5]] }), stop: async () => ({ ok: true, on: false, done: 1 }) }; const pc = computer({ controls: [button('Next', 100, 100)], native: { react }, onSleep: (c, t) => { c.still = 0; if (cut && t > cut) { cut = false; c.loop.cut(); } } }); await pc.begin('Listen');
  for (const [name, args] of [['wait', { ms: 20000, full: true }], ['wait', { text: 'Never there', ms: 9000 }], ['react', { color: 'blue', times: 5, ms: 30000 }]]) { const t = pc.now(); cut = t + 700; await pc.do(name, args); assert.ok(pc.now() - t < 2500, `${name} ${pc.now() - t}`); } assert.ok((await pc.do('click', { name: 'Next' })).ok); await pc.end();
});

/** Following: the helper is made up; `x.on`: the pointer is on the thing. */
function chase() { const x = { on: false, begun: [], spot: [300, 200], stops: 0 }; x.react = { start: async (o) => { x.begun.push(o); if (!o.keep) x.on = true; return { ok: true }; }, status: async () => ({ ok: true, on: x.on, done: x.done || 0, why: x.on ? '' : 'done', spots: [[...x.spot, 1]] }), stop: async () => { x.on = false; x.stops++; return { ok: true, on: false, why: 'stopped', done: 0, spots: [] }; } }; return x; }
test('follow: the pointer stays on a thing beside what comes next; a key leaves it there, a click ends it, and so does the end of the job', async () => {
  const x = chase(); const pc = computer({ controls: [button('Next', 100, 100)], native: { react: x.react } }); await pc.begin('Hold the brush on the ball'); const r = await pc.do('react', { when: 'follow', x: 300, y: 200, press: true, ms: 60000 }); assert.ok(r.ok, r.reason); assert.match(r.note, /with the button held/); assert.deepStrictEqual([x.begun[0].to, x.begun[0].hold, x.begun[0].x, x.begun[0].y], ['follow', true, 300, 200]); assert.ok(x.on); assert.ok((await pc.do('key', { combo: 'space' })).ok); assert.ok(x.on);
  assert.ok((await pc.do('click', { name: 'Next' })).ok); assert.ok(!x.on && x.stops === 1); await pc.do('react', { when: 'follow', x: 300, y: 200, ms: 60000 }); assert.ok(x.on); await pc.end(); await until(() => !x.on); assert.ok(!x.on, 'the button is let go of');
});

test('follow: a thing is kept in view while its moment is waited for; then the pointer goes to where it is by then; one that comes to rest is clicked', async () => {
  const x = chase(); const pc = computer({ native: { react: x.react } }); await pc.begin('Follow whom the voice names'); assert.ok((await pc.do('react', { when: 'armed', does: 'follow', arm: 'a4', x: 300, y: 200, press: true, ms: 60000 })).ok); assert.strictEqual(x.begun[0].keep, 'a4'); assert.ok(!x.on); assert.ok((await pc.loop.fire('a4')).ok); assert.deepStrictEqual([x.begun[1].use, x.begun[1].hold, x.on], ['a4', true, true]);
  const w = pc.do('react', { when: 'follow', x: 300, y: 200, rest: true, ms: 60000 }); for (let i = 0; i < 50; i++) await tick(); x.done = 1; x.spot = [420, 260]; x.on = false; const r = await w; assert.ok(r.ok, r.reason); assert.match(r.note, /Clicked it at 420 260/); await pc.end();
});

test('follow: on Windows it says that it is not there yet, and the line is read as it is written', async () => {
  const pc = computer({ native: { react: chase().react }, deps: { platform: 'win32' } }); await pc.begin('Follow it'); const r = await pc.do('react', { when: 'follow', x: 1, y: 2, press: true }); assert.ok(!r.ok); assert.match(r.reason, /only on a Mac/); await pc.end();
  const s = (l) => readLine(l).steps[0]; assert.deepStrictEqual(s('follow 320 200 hold 8 s'), { action: 'react', when: 'follow', x: 320, y: 200, press: true, ms: 8000 }); assert.deepStrictEqual(s('follow 320 200 click'), { action: 'react', when: 'follow', x: 320, y: 200, rest: true, ms: 60000 }); assert.strictEqual(readLine('follow the car'), null); const w = readLine('when heard the left one: follow 3 4 hold'); assert.strictEqual(w.steps[0].does, 'follow'); assert.ok(w.when.quick); assert.ok(!readLine('when heard it: follow 3 4 click').when.quick);
});

/** Places that are watched beside other work: the helper is made up; `x.tell`: something came to stand there. */
function lookouts() { const x = { rules: new Map(), cleared: 0, done: [], n: 0 }; x.spots = { set: async (o) => { x.rules.set(o.id, o); return { ok: true }; }, clear: async () => { x.cleared++; x.rules.clear(); return { ok: true }; }, status: async (after) => ({ ok: true, on: x.rules.size, done: x.done.filter((d) => d.n > after) }) }; x.tell = (id, ok = true, why = '') => x.done.push({ id, ok, why, n: ++x.n, lagMs: 12, at: 1000 }); return x; }
test('watched places: several at once, checked when they are made ready; what went off is told once, and all of it ends with the job', async () => {
  const x = lookouts(); const pc = computer({ controls: [button('Go', 100, 100), button('Delete account', 300, 100)], native: { spots: x.spots } }); await pc.begin('Press the keys as the lights come on'); assert.ok((await pc.do('react', { when: 'armed', arm: 'a1', combo: 'a', x2: 50, y2: 60, times: 1000 })).ok); assert.ok((await pc.do('react', { when: 'armed', arm: 'a2', name: 'Go', x2: 70, y2: 60, times: 1, color: 'green' })).ok); const [a, b] = [x.rules.get('a1'), x.rules.get('a2')]; assert.deepStrictEqual([a.combo, a.x, a.y, a.times], ['a', 50, 60, 1000]); assert.deepStrictEqual([b.x2, b.y2, b.combo], [100, 100, undefined]); assert.ok(b.color.length === 3 && b.never);
  assert.ok(!(await pc.do('react', { when: 'armed', arm: 'a3', name: 'Delete account', x2: 70, y2: 60, times: 1 })).ok); assert.ok(!x.rules.has('a3')); assert.ok(!(await pc.do('react', { when: 'armed', arm: 'a4', combo: 'cmd+q', x2: 70, y2: 60, times: 1 })).ok); x.tell('a1'); x.tell('a1'); let got = []; await until(() => { got = got.concat(pc.loop.wentOff()); return got.length === 2; }); assert.deepStrictEqual(got.map((g) => [g.what, g.at, g.ok]), [['key a', '50 60', true], ['key a', '50 60', true]]); assert.deepStrictEqual(pc.loop.wentOff(), []);
  await pc.end(); await until(() => x.cleared); assert.ok(x.cleared && !x.rules.size); assert.deepStrictEqual(pc.loop.wentOff(), []);
});

test('watched places: the lines as they are written, and what cannot be made ready like that', () => {
  const s = (l) => { const x = readLine(l); return x && x.steps && x.steps[0]; }; const no = (o) => { const { arm, ...rest1 } = o; assert.ok(arm); return rest1; }; assert.deepStrictEqual(no(s('when change 300 200 x9: key a')), { action: 'react', when: 'armed', combo: 'a', x2: 300, y2: 200, times: 9 }); assert.deepStrictEqual(no(s('when red at 10 20 always: click Go')), { action: 'react', when: 'armed', name: 'Go', x2: 10, y2: 20, times: 1000, color: 'red' });
  assert.strictEqual(readLine('when change 3 4: key return'), null); assert.strictEqual(readLine('when green 3 4: drag 1 2 > 3 4'), null);
});

test('play: keys at their own times, from the first one on; only plain keys, and it ends when something is heard', async () => {
  const s = (l) => { const x = readLine(l); return x && x.steps[0]; }; assert.deepStrictEqual(s('play a 500 s 250 d').row, [['a', 0], ['s', 500], ['d', 750]]); assert.deepStrictEqual(s('play a - s every 400').row, [['a', 0], ['s', 800]]); assert.strictEqual(readLine('play Next song'), null);
  const at = []; const pc = computer({ controls: [button('Next', 100, 100)] }); await pc.begin('Play it'); const t = pc.now(); const inner = pc.calls.push.bind(pc.calls); pc.calls.push = (c) => { if (c[0] === 'key') at.push([c[1].combo, pc.now() - t]); return inner(c); }; const r = await pc.do('key', { combo: 'a', row: [['a', 0], ['s', 500], ['d', 750]] }); assert.ok(r.ok, r.reason); assert.deepStrictEqual(at.map((x) => x[0]), ['a', 's', 'd']); assert.ok(at[1][1] - at[0][1] >= 500 && at[2][1] - at[0][1] >= 750, JSON.stringify(at)); // the made-up clock is moved by others too, so only that none comes too early
  assert.ok(!(await pc.do('key', { combo: 'a', row: [['a', 0], ['return', 100]] })).ok); assert.strictEqual(at.length, 3); await pc.end();
});

// The Mac helper itself on made-up pictures (`--play`): nothing is clicked, no screen is looked at.
const path = require('path'); const fs = require('fs'); const { spawnSync } = require('child_process'); const HELPER = path.join(__dirname, '..', 'build', 'computer-helper', 'akron-computer-helper'); const built = process.platform === 'darwin' && fs.existsSync(HELPER) && spawnSync(HELPER, ['--play'], { input: '{"play":"moves","frames":[]}\n', encoding: 'utf8' }).stdout.includes('calls');
const moves = (o) => JSON.parse(spawnSync(HELPER, ['--play'], { input: `${JSON.stringify({ play: 'moves', ...o })}\n`, encoding: 'utf8', timeout: 60000, maxBuffer: 1 << 26 }).stdout.trim()); const far = (w, x, y) => Math.hypot(w[0] - x, w[1] - y);

test('follow: in the helper, a thing keeps being the same one among others that look like it, also when they cross, one hides behind another, or it goes fast', { skip: !built }, () => {
  const n = 160; const spot = (k, i) => { const a = (i / n) * Math.PI * 4 + k * 2.1; return [400 + Math.cos(a) * (120 + k * 40), 200 + Math.sin(a * (k === 1 ? -1 : 1)) * (70 + k * 25)]; }; const frames = Array.from({ length: n }, (_, i) => [0, 1, 2].map((k) => { const [x, y] = spot(k, i); return { x: x - 20, y: y - 15, w: 40, h: 30, c: [40, 90, 200] }; })); const r = moves({ frames, at: { x: spot(0, 0)[0], y: spot(0, 0)[1] } });
  const off = r.way.map((w, i) => far(w, ...spot(0, i))); assert.ok(off[n - 1] < 8, `at the end ${off[n - 1]}`); assert.ok(off.filter((d) => d < 12).length > n * 0.9, 'nearly all the way');
  const wall = (i) => [{ x: 40 + i * 5, y: 180, w: 36, h: 36, round: 1, c: [220, 60, 60] }, { x: 300, y: 100, w: 90, h: 200, c: [90, 90, 90] }]; const h = moves({ frames: Array.from({ length: 110 }, (_, i) => wall(i)), at: { x: 58, y: 198 } }); assert.ok(h.way.some((w) => !w[2]), 'it was behind the wall'); assert.ok(far(h.way[109], 58 + 109 * 5, 198) < 8, JSON.stringify(h.way[109]));
});

/** Things of one look change places, two at a time and round each other: from rest to full speed and back in 300 ms, with pictures at uneven times. `order`: which two. */
function change({ order, size = 70, gap = 210, rise = 60, own = 0, gaps = [16, 50, 33, 16, 66, 16, 33] }) {
  const x = [0, 1, 2].map((k) => 150 + k * gap); const frames = []; const times = []; const way = []; const end = 300 + order.length * 360 + 300; let now = 0;
  for (let i = 0; now < end; i++) { const at = x.map((v) => [v, 200]); const n = Math.floor((now - 300) / 360); for (let k = 0; k <= Math.min(n, order.length - 1); k++) if (now >= 300 + k * 360) { const q = Math.min(1, (now - 300 - k * 360) / 300); const z = q * q * (3 - 2 * q); const [a, b] = order[k]; const [xa, xb] = [at[a][0], at[b][0]]; at[a] = [xa + (xb - xa) * z, 200 - Math.sin(Math.PI * q) * rise]; at[b] = [xb + (xa - xb) * z, 200 + Math.sin(Math.PI * q) * rise]; } frames.push(at.map(([px, py]) => ({ x: px - size / 2, y: py - size / 2, w: size, h: size, c: [30, 120, 110] }))); way.push(at[own]); now += gaps[i % gaps.length]; times.push(now); }
  return { frames, times, way };
}
test('follow: in the helper, the right one of three that look the same is known again after they changed places many times, fast and with pictures left out', { skip: !built }, () => {
  for (const [order, own] of [[[[0, 1], [1, 2], [0, 2], [0, 1], [1, 2]], 0], [[[0, 2], [0, 2], [1, 2], [0, 1], [0, 2], [1, 2]], 1], [[[1, 2], [0, 1], [0, 2], [1, 2], [0, 1], [0, 2]], 2]]) for (const gaps of [undefined, [33], [16]]) { const c = change({ order, own, gaps }); const r = moves({ frames: c.frames, times: c.times, at: { x: c.way[0][0], y: c.way[0][1] } }); const off = r.way.map((w, i) => far(w, ...c.way[i])); assert.ok(off[off.length - 1] < 8, `${JSON.stringify([order, own, gaps])}: ${off[off.length - 1]}`); assert.ok(off.filter((d) => d < 25).length > off.length * 0.95, 'nearly all the way'); }
});

test('watched places: in the helper, each thing that comes calls once, however long it stays there; a wanted color only when it comes', { skip: !built }, () => {
  const lane = (k, i) => (((i - k * 7) % 25) + 25) % 25 < 6 && i > 10; const frames = Array.from({ length: 120 }, (_, i) => [0, 1].flatMap((k) => (lane(k, i) ? [{ x: 100 + k * 100, y: 180, w: 40, h: 40, c: k ? [30, 160, 60] : [200, 60, 40] }] : []))); const come = (k) => frames.filter((_, i) => lane(k, i) && !lane(k, i - 1)).length;
  const r = moves({ frames, spots: [{ x: 120, y: 200 }, { x: 220, y: 200 }, { x: 220, y: 200, color: [30, 160, 60] }, { x: 120, y: 200, color: [30, 160, 60] }, { x: 500, y: 300 }] }); assert.deepStrictEqual(r.calls, [come(0), come(1), come(1), 0, 0]);
});

test('the moment: what stood there so many ms ago, with the ones before it, small and only as long as it is kept', { skip: !built }, () => {
  const show = (c, n) => Array.from({ length: n }, () => [{ x: 200, y: 100, w: 400, h: 200, c }]); const frames = [...show([200, 30, 30], 12), ...show([30, 160, 30], 12), ...show([30, 30, 200], 12), ...show([20, 20, 20], 6)]; const r = moves({ frames, dt: 40, past: { ago: 480, n: 3 } }); assert.ok(r.kept >= 4, String(r.kept)); const m = r.moment; assert.ok(m.other); assert.strictEqual(m.tiles.length, 3); [1680, 1200, 720].forEach((ms, i) => assert.ok(Math.abs(m.tiles[i] - ms) <= 2, `the times are those of the pictures, however slow this computer is: ${m.tiles}`)); assert.ok(m.width > 800 && m.jpeg.length > 1000); assert.strictEqual(moves({ frames, dt: 40, past: { ago: 0, n: 1 } }).moment.other, false);
});

test('the moment: as a strip it shows only what was another thing, what came after it as well, and says which one is the moment; what is hidden stays black in it', { skip: !built }, () => {
  const show = (c, n) => Array.from({ length: n }, () => [{ x: 40, y: 300, w: 120, h: 60, c: [90, 90, 90] }, { x: 400, y: 100, w: 200, h: 120, c }]); const frames = [...show([200, 30, 30], 12), ...show([30, 160, 30], 12), ...show([30, 30, 200], 12), ...show([220, 200, 30], 12), ...show([20, 20, 20], 12)]; const past = { ago: 1200, n: 3, after: 3, strip: true, label: 'when they began to speak' };
  const m = moves({ frames, dt: 40, past }).moment; assert.strictEqual(m.tiles.length, 5, JSON.stringify(m.tiles)); assert.strictEqual(m.at, 2); assert.ok(m.tiles.every((x, i) => !i || x < m.tiles[i - 1]), 'oldest first'); const whole = moves({ frames, dt: 40, past: { ago: 1200, n: 1 } }).moment; assert.strictEqual(whole.at, 0); assert.ok(m.width / 3 < whole.width * 0.6 && m.height / 2 < whole.height * 0.75, `only the part: ${m.width}x${m.height} of ${whole.width}x${whole.height}`);
  assert.strictEqual(moves({ frames, dt: 40, past: { ...past, after: 0 } }).moment.tiles.length, 3); const hid = moves({ frames, dt: 40, past: { ...past, mask: [{ x: 380, y: 80, w: 240, h: 160 }] } }).moment; assert.ok(hid.jpeg.length < m.jpeg.length, 'black in every one'); if (process.env.SHOWN) fs.writeFileSync(process.env.SHOWN, Buffer.from(m.jpeg, 'base64'));
});

test('watched places: the name of a rule goes to the helper beside the number of the request; the same name again replaces it, and the end of all of them leaves none', { skip: !built }, async () => {
  const { createHelperClient } = require('../src/helper-client'); const { createMacNative } = require('../src/native-mac'); const { spawn } = require('child_process'); const helper = createHelperClient({ platform: 'darwin', binPath: HELPER, spawnFn: (f, args, o) => spawn(f, ['--play'], o) }); const n = createMacNative({ helper });
  await helper.call('picture', { play: 'picture', words: [] }); const set = (id, x) => n.spots.set({ id, x, y: 50, combo: 'a', times: 5 }); for (const [id, x] of [['w1', 40], ['w2', 90], ['w1', 140]]) assert.ok((await set(id, x)).ok); assert.strictEqual((await n.spots.status(0)).on, 2);
  await n.spots.clear('w1'); assert.strictEqual((await n.spots.status(0)).on, 1); await set('w3', 200); await n.spots.clear(); assert.strictEqual((await n.spots.status(0)).on, 0, 'nothing is left that could go off'); (helper.close || helper.stop || (() => {})).call(helper);
});
