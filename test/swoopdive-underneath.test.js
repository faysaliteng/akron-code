'use strict';
require('./helpers/seal-home');
// SwoopDive works underneath Akron's own windows: they are not in its picture, make way at the very point it works at, take the
// person's clicks everywhere else, and are as they were afterwards. The windows here are stand-ins; the real ones were tried on
// Windows 11, where the first way (the whole window lets the mouse through) lost the person's click on Stop.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { createUnderneath } = require('../electron/swoopdive-underneath');
const chat = require('../electron/swoopdive-chat');
const tool = require('../electron/swoopdive-tool');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** An Electron with these windows. `scale(x)`: how many real pixels a counted one is, by where the window stands. */
function electronWith(list, { scale = () => 1 } = {}) {
  const app = Object.assign(new EventEmitter(), { active: true, hidden: false, log: [], isActive: () => app.active, isHidden: () => app.hidden, hide: () => { app.log.push('hide'); app.active = false; app.hidden = true; } });
  const el = { app, focus: null, idle: 100, cursor: { x: -500, y: -500 }, windows: [], powerMonitor: { getSystemIdleTime: () => el.idle },
    BrowserWindow: { getAllWindows: () => el.windows, getFocusedWindow: () => el.focus },
    screen: { getCursorScreenPoint: () => el.cursor, dipToScreenRect: (w, b) => { const k = scale(b.x); return { x: b.x * k, y: b.y * k, width: b.width * k, height: b.height * k }; } } };
  const add = (bounds, more = {}) => {
    const w = { bounds, opacity: 1, passes: false, shape: [], safe: false, gone: false, small: false, log: [], ...more,
      isDestroyed: () => w.gone, isVisible: () => true, isMinimized: () => w.small, isFullScreen: () => !!w.full, isContentProtected: () => w.safe, getBounds: () => { if (w.gone) throw new Error('Object has been destroyed'); return { ...w.bounds }; }, getOpacity: () => w.opacity,
      setOpacity: (v) => { w.opacity = v; w.log.push(`opacity ${v}`); }, setIgnoreMouseEvents: (v) => { w.passes = v; w.log.push(`passes ${v}`); }, setContentProtection: (v) => { w.safe = v; w.log.push(`protected ${v}`); },
      setShape: (r) => { w.shape = r; w.log.push(r.length ? 'hole' : 'whole'); }, minimize: () => { w.small = true; w.log.push('minimize'); if (el.focus === w) el.focus = null; }, showInactive: () => { w.small = false; w.log.push('showInactive'); },
      /** Does this window take the mouse at this place of the screen? As Windows sees it: not where it lets everything through, and not in a hole. */
      takes: (x, y) => { const k = scale(w.bounds.x); const px = x / k - w.bounds.x; const py = y / k - w.bounds.y; return !w.passes && px >= 0 && py >= 0 && px < w.bounds.width && py < w.bounds.height && (!w.shape.length || w.shape.some((r) => px >= r.x && px < r.x + r.width && py >= r.y && py < r.y + r.height)); } };
    el.windows.push(w); return w;
  };
  el.add = add; el.w = list.map((b) => add(b)); return el;
}
const AT = { x: 1000, y: 0, width: 400, height: 800 };

test('Windows: only the point itself lets the mouse through; the rest of the window takes the person\'s click', async () => {
  const el = electronWith([AT]); const [w] = el.w; const u = createUnderneath({ platform: 'win32', electron: el });
  await u.begin();
  const r = await u.through('clickAt', { x: 1200, y: 400 }, async () => {
    assert.equal(w.takes(1200, 400), false, 'the click reaches the app underneath'); assert.equal(w.opacity, 0.3, 'and can be seen');
    for (const [x, y] of [[1100, 400], [1300, 400], [1200, 300], [1200, 500], [1010, 10], [1390, 790]]) assert.equal(w.takes(x, y), true, `${x}, ${y} is still Akron's`);
    return 'clicked';
  });
  assert.equal(r, 'clicked'); assert.equal(w.takes(1200, 400), false, 'a busy app fetches its click late');
  await sleep(520); assert.equal(w.takes(1200, 400), true); assert.equal(w.passes, false);
  await sleep(520); assert.equal(w.opacity, 1); assert.deepEqual(w.shape, []); u.end();
});

test('a point beside the window changes nothing, and without a job nothing makes way', async () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const el = electronWith([AT]); const [w] = el.w; const u = createUnderneath({ platform, electron: el });
    await u.through('clickAt', { x: 1200, y: 400 }, async () => {}); await u.makeWay([{ x: 1200, y: 400 }]); assert.deepEqual(w.log, [], platform);
    await u.begin({ front: false }); const n = w.log.length;
    for (const kind of ['hit', 'clickAt', 'scroll']) await u.through(kind, { x: 300, y: 400 }, async () => {}); await u.makeWay([{ x: 300, y: 400 }, null, { x: NaN, y: 2 }]);
    assert.equal(w.log.length, n, platform); u.end();
  }
});

test('Windows counts real pixels: a display at 150 % and a second one at 100 %', async () => {
  const el = electronWith([{ x: 100, y: 100, width: 400, height: 400 }, { x: 2000, y: 100, width: 400, height: 400 }], { scale: (x) => (x < 1900 ? 1.5 : 1) }); const [a, b] = el.w;
  const u = createUnderneath({ platform: 'win32', electron: el }); await u.begin({ front: false });
  await u.through('clickAt', { x: 700, y: 700 }, async () => { assert.equal(a.takes(700, 700), false); assert.equal(a.takes(700, 640), true); assert.equal(b.opacity, 1); }); // 700 / 1.5 lies in the first window, 700 itself does not
  await u.through('clickAt', { x: 120, y: 120 }, async () => { assert.ok(!a.shape.some((r) => r.x === 0 && r.y === 0 && r.height < 20 && r.width < 30), 'a point left of and above it opens nothing'); });
  await u.through('clickAt', { x: 2200, y: 300 }, async () => { assert.equal(b.takes(2200, 300), false); assert.equal(b.takes(2300, 300), true); }); u.end();
});

test('a pull is free all the way, a stroke with corners too', async () => {
  const el = electronWith([AT]); const [w] = el.w; const u = createUnderneath({ platform: 'win32', electron: el }); await u.begin({ front: false });
  await u.through('drag', { x: 500, y: 100, x2: 1350, y2: 700, through: [[1200, 100]] }, async () => {
    for (let k = 0; k <= 100; k++) { assert.equal(w.takes(1000 + 2 * k, 100), false); assert.equal(w.takes(1200 + 1.5 * k, 100 + 6 * k), false); }
    assert.equal(w.takes(1050, 600), true);
  }); u.end(); assert.deepEqual(w.shape, []);
});

test('the window is as it was after an error, a stop in the middle, and when a window is closed meanwhile', async () => {
  for (const platform of ['win32', 'darwin', 'linux']) {
    const el = electronWith([AT, { ...AT, y: 100 }]); const [w, closed] = el.w; w.opacity = 0.9; const u = createUnderneath({ platform, electron: el }); await u.begin({ front: false });
    await assert.rejects(u.through('drag', { x: 1200, y: 400, x2: 1220, y2: 420 }, async () => { throw new Error('the helper ended'); }), /helper ended/);
    let go; const run = u.through('drag', { x: 1200, y: 400, x2: 1300, y2: 400 }, () => new Promise((r) => { go = r; })); await sleep(80);
    assert.equal(w.opacity, 0.3); closed.gone = true; u.end(); // Stop, while the pull is still under way
    const is = () => [w.opacity, w.passes, w.shape.length, w.safe]; assert.deepEqual(is(), [0.9, false, 0, false], platform);
    go(); await run; await sleep(30); assert.deepEqual(is(), [0.9, false, 0, false], platform); assert.equal(u.status().made, 0);
    await u.begin({ front: false }); await u.through('drag', { x: 1200, y: 400, x2: 1210, y2: 400 }, async () => assert.equal(w.opacity, 0.3)); u.end(); assert.deepEqual(is(), [0.9, false, 0, false], 'the next job too');
  }
});

test('Windows: no window of Akron\'s is in the picture while a job runs, and all can be shared again after it', async () => {
  const el = electronWith([AT, AT, AT]); const [w, own, sign] = el.w; own.safe = true; sign.akronPasses = true; const u = createUnderneath({ platform: 'win32', electron: el });
  assert.equal(w.safe, false); await u.begin(); await u.begin(); assert.equal(w.safe, true); assert.deepEqual(sign.log, []);
  const late = el.add(AT); el.app.emit('browser-window-created', {}, late); assert.equal(late.safe, true, 'one that opens during the job');
  u.end(); assert.equal(w.safe, true, 'another job still runs'); u.end();
  assert.deepEqual([w.safe, late.safe, own.safe], [false, false, true], 'what was protected before stays so');
  const after = el.add(AT); el.app.emit('browser-window-created', {}, after); assert.equal(after.safe, false);
  const m = electronWith([AT]); const mac = createUnderneath({ platform: 'darwin', electron: m }); await mac.begin(); assert.equal(m.w[0].safe, false, 'the Mac leaves the app out by its name'); mac.end();
});

test('the app underneath is in front when the job begins, and Akron stays to be seen', async () => {
  const el = electronWith([AT]); const [w] = el.w; el.focus = w; const u = createUnderneath({ platform: 'win32', electron: el });
  await u.begin(); assert.deepEqual(w.log, ['protected true', 'opacity 0', 'minimize', 'showInactive', 'opacity 1']); assert.equal(el.focus, null); u.end();
  const m = electronWith([AT]); m.focus = m.w[0]; const mac = createUnderneath({ platform: 'darwin', electron: m }); await mac.begin(); assert.deepEqual([m.app.log, m.w[0].log], [['hide'], ['showInactive']]); mac.end();
  const f = electronWith([AT]); f.w[0].full = true; f.focus = f.w[0]; const full = createUnderneath({ platform: 'darwin', electron: f }); await full.begin(); assert.deepEqual(f.app.log, [], 'a full screen has a desktop of its own'); full.end();
  const o = electronWith([AT]); o.app.active = false; const other = createUnderneath({ platform: 'darwin', electron: o }); await other.begin(); assert.deepEqual([o.app.log, o.w[0].log], [[], []], 'whoever works in another app is not disturbed'); other.end();
});

test('Windows: SwoopDive rests from the click into Akron until what is written is sent', async () => {
  const el = electronWith([AT]); const [w] = el.w; const rests = []; let t = 1e6; const u = createUnderneath({ platform: 'win32', electron: el, now: () => t, rest: (on) => rests.push(on) });
  await u.begin(); const n = w.log.length; const enter = () => { el.focus = w; el.idle = 0; el.app.emit('browser-window-focus', {}, w); };
  enter(); assert.deepEqual(rests, [true], 'at once, not with the first letter');
  const wc = new EventEmitter(); el.app.emit('web-contents-created', {}, wc); const press = (key, more) => { t += 100; el.idle = 0; wc.emit('before-input-event', {}, { type: 'keyDown', key, ...more }); };
  press('H'); el.idle = 5; t += 6000; u.look(); assert.equal(el.focus, w, 'a pause for thought does not take the keyboard away'); assert.deepEqual(rests, [true]);
  press('Enter', { shift: true }); press('i'); el.idle = 5; u.look(); assert.deepEqual(rests, [true], 'a new line is not sent');
  press('Enter'); u.look(); assert.deepEqual(rests, [true], 'not in the same moment'); el.idle = 1; u.look(); assert.deepEqual(rests, [true, false]); assert.equal(el.focus, null); assert.deepEqual(w.log.slice(n), ['opacity 0', 'minimize', 'showInactive', 'opacity 1']);
  enter(); el.idle = 2; u.look(); assert.equal(rests.at(-1), true); el.idle = 3; u.look(); assert.equal(rests.at(-1), false, 'a click and nothing after it');
  enter(); press('x'); t += 10001; el.idle = 10; u.look(); assert.equal(rests.at(-1), false, 'nothing for ten seconds');
  enter(); el.focus = null; u.look(); assert.equal(rests.at(-1), false, 'they went to another app'); enter(); u.end(); assert.equal(rests.at(-1), false, 'the job ended');
  const k = rests.length; enter(); press('y'); assert.equal(rests.length, k, 'no job, no rest');
});

test('a Pause of the user\'s is not ended by what they write, and the Mac has a keyboard for each', async () => {
  const el = electronWith([AT]); const rests = []; let on = false; const u = createUnderneath({ platform: 'win32', electron: el, rest: (v) => rests.push(v), paused: () => on }); await u.begin();
  el.focus = el.w[0]; el.app.emit('browser-window-focus', {}, el.w[0]); on = true; el.focus = null; u.look(); assert.deepEqual(rests, [true]); u.end();
  const m = electronWith([AT]); const none = []; const mac = createUnderneath({ platform: 'darwin', electron: m, rest: (v) => none.push(v) }); await mac.begin(); m.app.emit('browser-window-focus', {}, m.w[0]); mac.typed({ type: 'keyDown', key: 'a' }); assert.deepEqual(none, []); mac.end();
});

test('where the whole window has to let the mouse through, it waits for an arrow that is crossing it', async () => {
  const el = electronWith([AT]); const [w] = el.w; const u = createUnderneath({ platform: 'darwin', electron: el }); await u.begin({ front: false });
  await u.through('clickAt', { x: 1200, y: 400 }, async () => { assert.equal(w.passes, false, 'a click on a Mac goes to its app, not to the place'); assert.equal(w.opacity, 0.3); });
  let n = 0; el.screen.getCursorScreenPoint = () => ({ x: 1100 + Math.min(4, ++n) * 10, y: 300 }); const t = Date.now();
  await u.through('drag', { x: 1200, y: 400, x2: 1300, y2: 400 }, async () => { assert.equal(w.passes, true); assert.ok(Date.now() - t >= 200, 'the arrow rests first'); }); u.end(); assert.equal(w.passes, false);
});

/** Akron's own wiring with a stand-in engine: `run(o)` is what happens in the job. */
function akron({ run, platform = 'win32', live }) {
  const el = electronWith([AT]); const [w] = el.w; const handlers = new Map(); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'under-'));
  const ws = require('../electron/window-security'); const keep = [ws.isTrustedRendererEvent, ws.isAllowedIpcSender]; ws.isTrustedRendererEvent = () => true; ws.isAllowedIpcSender = () => true;
  const front = { name: 'Front', bundleId: 'com.x.front', pid: 7 }; const button = { role: 'AXButton', title: 'Press', ...(live ? { x: 140, y: 40 } : { x: 1190, y: 390 }), w: 40, h: 20 };
  const native = { ping: async () => ({ ok: true }), key: async () => {}, type: async () => ({ ok: true }), node: async () => ({ ok: true }), activity: async () => ({ userInput: false, mouseIdleMs: 9999, keyIdleMs: 9999, clickIdleMs: 9999 }), seen: [],
    tree: async () => ({ snap: 's1', app: front, focusedWindow: 'W', nodes: [{ i: 0, p: -1, d: 0, role: 'AXWindow', title: 'W', x: 0, y: 0, w: 1900, h: 1000 }, { i: 1, p: 0, d: 1, ...button }] }) }; for (const k of ['hit', 'clickAt', 'drag', 'scroll', 'move']) native[k] = async (a) => { native.seen.push([k, w.takes(a.x, a.y)]); if (a.fail) throw new Error('no'); return k === 'hit' ? { ok: true, hit: true, pid: 7, app: front, node: button } : { ok: true }; };
  const service = require('../electron/ipc/ipc-swoopdive').register({ ipcMain: { handle: (c, fn) => handlers.set(c, fn) }, platform, journalDir: dir, grantsFile: path.join(dir, 'g.json'), warmOnStart: false, audit: () => {}, hud: { setSession() {}, onStop: () => () => {}, withSuspendedShortcut: async (f) => f() },
    electron: { ...el, app: Object.assign(el.app, { isPackaged: true }), systemPreferences: {}, desktopCapturer: {} }, computer: { claimInput: () => ({ ok: true }), releaseInput() {}, setEnabled() {} }, computeruse: { status: () => ({ grant: 'full' }), satisfies: () => true, probePermissions: () => ({}), screenRecordingStatus: () => 'granted', accessibilityTrusted: () => true },
    pendingComputerUseRef: { waiters: new Map() }, broadcast() {}, store: { getFeatures: () => ({ deepdive: true, autoApproveAgentTools: true }), getSettings: () => ({}) }, createNative: () => native, ...(live ? { live, model: {}, judge: null, monitor: null, openApp: null, confirm: async () => true, watcher: require('./helpers/fake-live').fakeWatcher() } : {}),
    createStepAgent: (o) => ({ run: async (r) => { await run({ ...o, r }); return { status: 'done', message: 'ok', actions: 1, ms: 1 }; }, stop: () => true, close: async () => {}, hold: async () => true, status: () => ({ running: false }) }) });
  return { w, el, native, service, op: (n, p) => handlers.get('autobot:swoopdive')({}, n, p), done: async () => { await tool.endSteps(); tool.setService(null); [ws.isTrustedRendererEvent, ws.isAllowedIpcSender] = keep; fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a job of a chat or an agent: Akron\'s own window makes way for each of the helper\'s calls, and only while it runs', async () => {
  const seen = []; let h; let left; const over = new Promise((r) => { left = r; });
  h = akron({ run: async (o) => { seen.push(h.w.safe); for (const k of ['hit', 'clickAt', 'drag', 'scroll', 'move']) await o.native[k]({ x: 1200, y: 400, x2: 1210, y2: 400 }); await assert.rejects(o.native.clickAt({ x: 1200, y: 400, fail: true })); await o.hud.makeWay([{ x: 1200, y: 400 }]); seen.push(h.w.opacity); left(); } });
  try {
    await tool.executeStep('mcp__computer__swoopdive_start', { task: 'press the button underneath' }, {}); await over; await sleep(30);
    assert.deepEqual(seen, [true, 0.3]); assert.deepEqual(h.native.seen.map(([k, taken]) => `${k} ${taken}`), ['hit false', 'clickAt false', 'drag false', 'scroll false', 'move false', 'clickAt false']);
    assert.deepEqual([h.w.safe, h.w.opacity, h.w.passes, h.w.shape.length, h.service.underneath.status().jobs], [false, 1, false, 0, 0]);
  } finally { await h.done(); }
});

test('a job that breaks leaves no window protected, see-through or with a hole', async () => {
  const h = akron({ run: async (o) => { await o.native.hit({ x: 1200, y: 400 }); throw new Error('broken'); } });
  try { await tool.executeStep('mcp__computer__swoopdive_start', { task: 'press the button underneath' }, {}).catch(() => {}); await sleep(30); assert.deepEqual([h.w.safe, h.w.opacity, h.w.shape.length, h.service.underneath.status().jobs], [false, 1, 0, 0]); } finally { await h.done(); }
});

test('a run from the panel: an order that the user ends with their own "stop" says so to the AI, any other does not', async () => {
  const { fakeLive } = require('./helpers/fake-live');
  for (const [task, told] of [['press the button again and again until I say stop', true], ['press the button', false]]) {
    const live = fakeLive([['done', { text: 'pressed' }], ['done', { text: 'pressed' }], ['done', { text: 'pressed' }]]); const h = akron({ run: async () => {}, live });
    try { const r = await h.op('run', { task, mode: 'background' }); assert.equal(r.ok, true, JSON.stringify(r)); for (let i = 0; i < 1000 && (await h.op('status')).loop.running; i++) await sleep(10); assert.equal(/“stop” goes straight to your hands/.test(JSON.stringify(live.texts)), told, task); } finally { await h.done(); }
  }
});

test('a run from the panel makes way as well, and a Stop while the window makes room means that nothing begins', async () => {
  const { fakeLive } = require('./helpers/fake-live'); const h = akron({ run: async () => {}, live: fakeLive([['click', { x: 150, y: 50 }], ['done', { text: 'pressed' }], ['done', { text: 'pressed' }], ['done', { text: 'pressed' }]]) });
  h.w.bounds = { x: 100, y: 0, width: 400, height: 800 }; // the stand-in's picture is 200 x 100
  try {
    let during = null; const click = h.native.clickAt; h.native.clickAt = async (a) => { during = [h.w.safe, h.w.takes(a.x, a.y), h.w.opacity]; return click(a); };
    const r = await h.op('run', { task: 'press the button', mode: 'background' }); assert.equal(r.ok, true, JSON.stringify(r));
    for (let i = 0; i < 1000 && (await h.op('status')).loop.running; i++) await sleep(10); await sleep(20);
    assert.deepEqual(during, [true, false, 0.3]); assert.deepEqual([h.w.safe, h.w.opacity, h.w.shape.length, h.service.underneath.status().jobs], [false, 1, 0, 0]);
    // The person is writing in the very moment: the window waits for them, and Stop counts already.
    h.service.underneath.typed({ type: 'keyDown', key: 'a' }); during = null; const waits = h.op('run', { task: 'press it again', mode: 'background' }); await sleep(120); assert.equal(h.w.safe, true);
    assert.equal((await h.op('stop', {})).stopped, true); const no = await waits; assert.equal(no.ok, false); assert.equal(no.code, 'stopped'); assert.equal(during, null); assert.deepEqual([h.w.safe, h.service.underneath.status().jobs], [false, 0]);
  } finally { await h.done(); }
});
