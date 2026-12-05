'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46r (resource diet): the window's visibility classes, timers that pause while the window is
// hidden, the main process's window-state events, and the Mission Control health poller on those timers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const loadVT = () => import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'visibilityTimers.js')).href);
const loadPoller = () => import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'healthPoller.js')).href);

// A fake clock with setInterval/setTimeout that run only when advanced.
function fakeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  const add = (fn, ms, repeat) => { const id = nextId++; timers.set(id, { fn, ms: Math.max(1, ms), at: now + Math.max(1, ms), repeat }); return id; };
  const api = {
    now: () => now,
    setInterval: (fn, ms) => add(fn, ms, true),
    clearInterval: (id) => { timers.delete(id); },
    setTimeout: (fn, ms) => add(fn, ms, false),
    clearTimeout: (id) => { timers.delete(id); },
    get active() { return timers.size; },
    advance(ms) {
      const end = now + ms;
      for (;;) {
        let next = null;
        for (const [id, t] of timers) if (t.at <= end && (!next || t.at < next[1].at)) next = [id, t];
        if (!next) break;
        const [id, t] = next;
        now = t.at;
        if (t.repeat) t.at += t.ms; else timers.delete(id);
        t.fn();
      }
      now = end;
    },
  };
  return api;
}

// Enough of document/window for installAppVisibility.
function fakeDom() {
  const classes = new Set();
  const doc = new EventEmitter();
  doc.visibilityState = 'visible';
  doc.documentElement = { classList: { toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); }, contains: (c) => classes.has(c) } };
  doc.hasFocus = () => true;
  doc.addEventListener = (t, fn) => doc.on(t, fn);
  doc.removeEventListener = (t, fn) => doc.off(t, fn);
  const win = new EventEmitter();
  win.addEventListener = (t, fn) => win.on(t, fn);
  win.removeEventListener = (t, fn) => win.off(t, fn);
  return { doc, win, classes };
}

test('the window classes come from one place: hidden, blurred and idle', async () => {
  const vt = await loadVT();
  vt._resetAppState();
  const clock = fakeClock();
  const { doc, win, classes } = fakeDom();
  let mainCb = null;
  const off = vt.installAppVisibility({ doc, win, timers: clock, now: clock.now, idleAfterMs: 120000, onWindowEvent: (cb) => { mainCb = cb; return () => { mainCb = null; }; } });

  assert.deepEqual([...classes], [], 'visible, focused and active: no class');
  doc.visibilityState = 'hidden'; doc.emit('visibilitychange');
  assert.ok(classes.has('app-hidden'));
  assert.equal(vt.isAppHidden(), true);
  doc.visibilityState = 'visible'; doc.emit('visibilitychange');
  assert.ok(!classes.has('app-hidden'));

  win.emit('blur');
  assert.ok(classes.has('app-blurred'));
  win.emit('focus');
  assert.ok(!classes.has('app-blurred'));

  // The main process says the window was minimized although the page still reads "visible".
  mainCb({ type: 'window-state', hidden: true, focused: false });
  assert.ok(classes.has('app-hidden') && classes.has('app-blurred'));
  mainCb({ type: 'something-else', hidden: false });
  assert.ok(classes.has('app-hidden'), 'other events are ignored');
  mainCb({ type: 'window-state', hidden: false, focused: true });
  assert.ok(!classes.has('app-hidden') && !classes.has('app-blurred'));

  // Idle after two quiet minutes; input wakes it at once. Input in between pushes the deadline.
  clock.advance(60000);
  win.emit('pointermove');
  clock.advance(90000);
  assert.ok(!classes.has('app-idle'), 'input 90 s ago: not idle yet');
  clock.advance(30000);
  assert.ok(classes.has('app-idle'));
  win.emit('keydown');
  assert.ok(!classes.has('app-idle'));

  off();
  assert.equal(mainCb, null, 'uninstall removes the main-process listener');
  vt._resetAppState();
});

test('setVisibleInterval: paused while hidden, catches up once when shown, then the normal pace', async () => {
  const vt = await loadVT();
  vt._resetAppState();
  const clock = fakeClock();
  let runs = 0;
  const h = vt.setVisibleInterval(() => { runs += 1; }, 1000, { timers: clock, now: clock.now });
  clock.advance(3000);
  assert.equal(runs, 3);

  vt.reportWindowState({ hidden: true });
  assert.equal(clock.active, 0, 'no timer at all while hidden');
  clock.advance(60000);
  assert.equal(runs, 3, 'nothing ran while hidden');

  vt.reportWindowState({ hidden: false });
  assert.equal(runs, 4, 'one run at once on show, for the ticks it missed');
  clock.advance(2000);
  assert.equal(runs, 6);

  // A quick hide/show inside one period does not add an extra run.
  vt.reportWindowState({ hidden: true });
  vt.reportWindowState({ hidden: false });
  assert.equal(runs, 6);

  vt.clearVisibleInterval(h);
  clock.advance(5000);
  assert.equal(runs, 6, 'cleared: never again');
  vt.reportWindowState({ hidden: true });
  vt.reportWindowState({ hidden: false });
  assert.equal(runs, 6, 'cleared: no longer follows the window');
  assert.equal(clock.active, 0);
  vt._resetAppState();
});

test('setVisibleInterval: hiddenMs slows down instead of stopping; idleMs backs off while idle', async () => {
  const vt = await loadVT();
  vt._resetAppState();
  const clock = fakeClock();
  let a = 0;
  const ha = vt.setVisibleInterval(() => { a += 1; }, 1500, { hiddenMs: 6000, timers: clock, now: clock.now });
  vt.reportWindowState({ hidden: true });
  clock.advance(12000);
  assert.equal(a, 2, 'every 6 s while hidden (the agent still reads the IDE state)');
  vt.reportWindowState({ hidden: false });
  vt.clearVisibleInterval(ha);

  // Idle back-off: install with a fake DOM to reach the idle state.
  const { doc, win } = fakeDom();
  const off = vt.installAppVisibility({ doc, win, timers: clock, now: clock.now, idleAfterMs: 1000 });
  let b = 0;
  const hb = vt.setVisibleInterval(() => { b += 1; }, 1000, { idleMs: 10000, timers: clock, now: clock.now });
  clock.advance(1000);
  assert.equal(vt.isAppIdle(), true);
  const before = b;
  clock.advance(20000);
  assert.equal(b - before, 2, 'every 10 s while idle');
  win.emit('pointerdown');
  const woke = b;
  clock.advance(1000);
  assert.ok(b - woke >= 1, 'back to every second on input');
  vt.clearVisibleInterval(hb);
  off();
  vt._resetAppState();
});

test('Mission Control health checks pause while the window is hidden (healthPoller on visibleTimers)', async () => {
  const vt = await loadVT();
  const { createHealthPoller } = await loadPoller();
  vt._resetAppState();
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  const realNow = Date.now;
  const clock = fakeClock();
  globalThis.setInterval = clock.setInterval;
  globalThis.clearInterval = clock.clearInterval;
  Date.now = () => 1e12 + clock.now();
  try {
    let calls = 0;
    const poller = createHealthPoller({ fetchHealth: async () => { calls += 1; return {}; }, getSummary: () => [], onResult: () => {}, intervalMs: 10000, timers: vt.visibleTimers });
    poller.start();
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1, 'one check at start');
    vt.reportWindowState({ hidden: true });
    clock.advance(120000);
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1, 'none while hidden');
    vt.reportWindowState({ hidden: false });
    await new Promise((r) => setImmediate(r));
    assert.equal(calls, 2, 'one at once when the window is back');
    poller.stop();
    clock.advance(60000);
    assert.equal(calls, 2);
    assert.equal(clock.active, 0);
  } finally {
    Date.now = realNow;
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
    vt._resetAppState();
  }
  const src = read('src', 'components', 'MissionControlPane.jsx');
  assert.match(src, /timers: visibleTimers,/);
});

test('window-power: the main window reports hidden / minimized / blurred to its page, once per change', () => {
  const { attachWindowPower } = require('../electron/window-power');
  const win = new EventEmitter();
  const st = { visible: true, minimized: false, focused: true };
  win.isVisible = () => st.visible;
  win.isMinimized = () => st.minimized;
  win.isFocused = () => st.focused;
  win.isDestroyed = () => false;
  const sent = [];
  win.webContents = new EventEmitter();
  win.webContents.isDestroyed = () => false;
  win.webContents.send = (ch, payload) => sent.push([ch, payload]);
  const detach = attachWindowPower(win);

  st.focused = false; win.emit('blur');
  assert.deepEqual(sent.pop(), ['autobot:event', { type: 'window-state', hidden: false, focused: false }]);
  st.minimized = true; win.emit('minimize');
  assert.deepEqual(sent.pop(), ['autobot:event', { type: 'window-state', hidden: true, focused: false }]);
  win.emit('hide');
  assert.equal(sent.length, 0, 'no change, nothing sent');
  st.minimized = false; st.focused = true; win.emit('restore');
  assert.deepEqual(sent.pop(), ['autobot:event', { type: 'window-state', hidden: false, focused: true }]);
  win.webContents.emit('did-finish-load');
  assert.equal(sent.length, 1, 'a reloaded page is told the current state');
  detach();
  st.focused = false; win.emit('blur');
  assert.equal(sent.length, 1, 'detached');
});

test('wiring: installed at start, attached to every main window, throttling left on', () => {
  const main = read('src', 'main.jsx');
  assert.match(main, /installAppVisibility\(\{ onWindowEvent:/);
  const em = read('electron', 'main.js');
  assert.match(em, /require\('\.\/window-power'\)\.attachWindowPower\(win\)/);
  const create = em.slice(em.indexOf('function createWindow()'), em.indexOf('function createTray()'));
  assert.doesNotMatch(create, /backgroundThrottling\s*:\s*false/, 'the main window keeps Chromium background throttling');
  assert.doesNotMatch(em, /disable-renderer-backgrounding|disable-background-timer-throttling|disable-backgrounding-occluded-windows/);
  // The only window with throttling off is verify-ui's short-lived offscreen capture window.
  const offenders = fs.readdirSync(path.join(ROOT, 'electron')).filter((f) => f.endsWith('.js'))
    .filter((f) => /backgroundThrottling\s*:\s*false/.test(read('electron', f)));
  assert.deepEqual(offenders, ['verify-ui.js']);
});

test('visible-only clocks and pollers use the shared helper', () => {
  const sites = {
    'src/voice.js': 1,
    'src/utils/appHelpers.jsx': 1, // useTicker
    'src/components/LiveProgress.jsx': 2,
    'src/components/AutomationsView.jsx': 1,
    'src/components/chat/EnvPanelView.jsx': 1,
    'src/components/chat/RemoteControlRow.jsx': 1,
    'src/components/chat/PluginsMenu.jsx': 1,
    'src/components/settings/PhoneLinkCard.jsx': 1,
    'src/components/settings/RemotePairing.jsx': 1,
    'src/components/settings/SettingsModalBody.jsx': 1,
    'src/components/settings/SettingsSections.jsx': 1,
    'src/components/settings/ExtendedSettingsPanels.jsx': 2,
    'src/components/firstrun/FirstRun.jsx': 1,
    'src/components/teammates/TeammateHome.jsx': 1,
    'src/ide/IdeWorkbench.jsx': 1,
  };
  for (const [file, n] of Object.entries(sites)) {
    const src = read(file);
    assert.equal((src.match(/setVisibleInterval\(/g) || []).length, n, file);
    assert.equal((src.match(/clearVisibleInterval\(/g) || []).length, n, file + ': every one is cleared');
  }
  assert.match(read('src/ide/IdeWorkbench.jsx'), /setVisibleInterval\(publish, 1500, \{ hiddenMs: 6000 \}\)/, 'the IDE snapshot slows down but never stops');
  // The 3 Dec freeze fix stays: the poller is still made once with an empty dependency list.
  assert.match(read('src/components/MissionControlPane.jsx'), /const poller = createHealthPoller\(\{[\s\S]*?\}\);[\s\S]*?poller\.start\(\);[\s\S]*?\}, \[\]\);/);
});
