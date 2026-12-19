'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createQuitGuard, decideQuit, promptText } = require('../electron/quit-guard');

const mk = (over = {}) => {
  const calls = { quit: 0, dialogs: [], cleanup: 0, prevented: 0 };
  const app = { quit: () => { calls.quit++; } };
  const dialog = { showMessageBox: async (...a) => { calls.dialogs.push(a); return { response: over.response === undefined ? 0 : over.response }; } };
  const ideIpc = { hasActivePtys: () => over.ptys !== false && !!over.ptys, cleanup: async () => { calls.cleanup++; } };
  const runs = over.runs || new Map();
  const clock = { t: 1000 };
  const g = createQuitGuard({ app, dialog, runs, ideIpc, getWindow: () => null, now: () => clock.t, setTimer: (f) => f() });
  const ev = () => ({ preventDefault() { calls.prevented++; } });
  return { g, calls, runs, ev, clock };
};
const tick = () => new Promise((r) => setImmediate(r));

test('decideQuit is a pure decision', () => {
  assert.equal(decideQuit({ confirmed: false, runCount: 0 }).action, 'allow');
  assert.equal(decideQuit({ confirmed: true, runCount: 3 }).action, 'allow');
  assert.deepEqual(decideQuit({ confirmed: false, runCount: 2 }), { action: 'prompt', count: 2 });
  assert.equal(decideQuit({ confirmed: false, runCount: 2, promptOpen: true }).action, 'hold');
  assert.match(promptText(1), /1 chat\. Quit anyway\?/);
  assert.match(promptText(2), /2 chats\./);
});

test('no running agent: quit proceeds without a prompt', () => {
  const { g, calls, ev } = mk();
  g.beforeQuit(ev());
  assert.equal(calls.prevented, 0); assert.equal(calls.dialogs.length, 0);
});

test('running agent: prompt, Cancel keeps the quit cancelled', async () => {
  const { g, calls, ev } = mk({ runs: new Map([['a', {}]]), response: 1 });
  g.beforeQuit(ev()); await tick();
  assert.equal(calls.prevented, 1); assert.equal(calls.dialogs.length, 1);
  const opts = calls.dialogs[0][calls.dialogs[0].length - 1];
  assert.deepEqual(opts.buttons, ['Quit', 'Cancel']); assert.equal(opts.cancelId, 1); assert.equal(opts.defaultId, 1);
  assert.match(opts.message, /still working in 1 chat/);
  assert.equal(calls.quit, 0);
});

test('running agent: Quit confirms, re-quits, and the second before-quit passes', async () => {
  const { g, calls, ev } = mk({ runs: new Map([['a', {}], ['b', {}]]), response: 0 });
  g.beforeQuit(ev()); await tick();
  assert.equal(calls.quit, 1);
  const e2 = ev(); g.beforeQuit(e2);
  assert.equal(calls.prevented, 1, 'second before-quit not prevented'); assert.equal(calls.dialogs.length, 1);
});

test('a second quit while the prompt is open adds no second dialog', async () => {
  const { g, calls, ev } = mk({ runs: new Map([['a', {}]]), response: 1 });
  g.beforeQuit(ev()); g.beforeQuit(ev()); await tick();
  assert.equal(calls.dialogs.length, 1); assert.equal(calls.prevented, 2);
});

test('update install (confirm via wrapped updater) is never blocked', () => {
  const { g, calls, ev } = mk({ runs: new Map([['a', {}]]) });
  let quitCalled = 0;
  const updater = { applyUpdate: (f, o) => { o.quitApp(); return { ok: true }; } };
  g.wrapUpdater(updater);
  updater.applyUpdate('x', { quitApp: () => { quitCalled++; } });
  assert.equal(quitCalled, 1);
  g.beforeQuit(ev());
  assert.equal(calls.prevented, 0); assert.equal(calls.dialogs.length, 0);
});

test('a confirmed quit cancelled later by a window asks again after the TTL', () => {
  const { g, calls, ev, clock } = mk({ runs: new Map([['a', {}]]) });
  g.confirm(); g.beforeQuit(ev()); assert.equal(calls.prevented, 0);
  clock.t += 61000; g.beforeQuit(ev()); assert.equal(calls.prevented, 1);
});

test('terminals are killed in will-quit, not before-quit', async () => {
  const { g, calls, ev } = mk({ ptys: true });
  g.beforeQuit(ev());
  assert.equal(calls.cleanup, 0, 'before-quit (windows may still cancel on dirty tabs) leaves terminals alive');
  const e = ev();
  assert.equal(g.drainPtys(e), true); await tick();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.cleanup, 1); assert.equal(calls.quit, 1);
  assert.equal(g.drainPtys(ev()), false, 'second will-quit continues the shutdown');
});

test('main.js wires the guard and stays within its line budget', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron/main.js'), 'utf8');
  assert.match(main, /quitGuard\.beforeQuit\(e\)/);
  assert.match(main, /quitGuard\.drainPtys\(e\)/);
  assert.match(main, /quitGuard\.wrapUpdater\(updater\)/);
  assert.doesNotMatch(main, /ptyQuitDrained/);
  assert.ok(main.split('\n').length <= 1598);
});

test('closing the last window (Windows/Linux) and a system shutdown never prompt; a tray quit still asks', () => {
  const { createQuitGuard } = require('../electron/quit-guard');
  const handlers = {}; let ready; let shown = 0;
  const app = { on: (ev, fn) => { handlers[ev] = fn; }, whenReady: () => ({ then: (fn) => { ready = fn; } }), quit() {} };
  const dialog = { showMessageBox: () => { shown++; return new Promise(() => {}); } };
  const runs = new Map([['c1', {}]]);
  const g = createQuitGuard({ app, dialog, runs, ideIpc: {}, getWindow: () => null, setTimer: () => {} });
  let prevented = 0; const ev = () => ({ preventDefault() { prevented++; } });
  g.beforeQuit(ev()); // tray / macOS quit with no window: still asks
  assert.equal(shown, 1); assert.equal(prevented, 1);
  const g2 = createQuitGuard({ app, dialog, runs, ideIpc: {}, getWindow: () => null, setTimer: () => {} });
  g2.confirm(); // what main.js window-all-closed does before app.quit()
  prevented = 0; g2.beforeQuit(ev()); assert.equal(prevented, 0);
  const g3 = createQuitGuard({ app, dialog, runs, ideIpc: {}, getWindow: () => null, setTimer: () => {} });
  let onShutdown; let onSessionEnd;
  g3.watchSystemEnd({ powerMonitor: { on: (e, fn) => { if (e === 'shutdown') onShutdown = fn; } } });
  ready(); onShutdown();
  prevented = 0; g3.beforeQuit(ev()); assert.equal(prevented, 0);
  const g4 = createQuitGuard({ app, dialog, runs, ideIpc: {}, getWindow: () => null, setTimer: () => {} });
  g4.watchSystemEnd({ powerMonitor: { on() {} } });
  handlers['browser-window-created']({}, { on: (e, fn) => { if (e === 'session-end') onSessionEnd = fn; } });
  onSessionEnd();
  prevented = 0; g4.beforeQuit(ev()); assert.equal(prevented, 0);
});
