'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test'); const assert = require('node:assert');
const { register } = require('../electron/window-modes');

const rest = (ms) => new Promise((r) => setTimeout(r, ms));
/** A window that only remembers what was asked of it. */
function made(platform) {
  const s = { top: 0, off: 0, focused: true, minimized: false, visible: true, gone: false };
  const win = { isDestroyed: () => s.gone, isMinimized: () => s.minimized, isFullScreen: () => false, isVisible: () => s.visible, isMaximized: () => false, isFocused: () => s.focused, isAlwaysOnTop: () => false,
    getBounds: () => ({ x: 0, y: 0, width: 1200, height: 800 }), setBounds() {}, setMinimumSize() {}, getMinimumSize: () => [900, 600], setAlwaysOnTop: (on) => { if (on) s.top++; else s.off++; },
    webContents: { id: 1, send() {}, isDestroyed: () => false }, on() {}, once() {}, removeListener() {} };
  const screen = { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) };
  const modes = register({ ipcMain: { handle() {}, on() {} }, BrowserWindow: { getFocusedWindow: () => win, fromWebContents: () => win }, screen, createWindow() {}, mainWindow: () => win, hud: null, platform });
  return { s, modes };
}

test('Windows: the small window asks for its place on top again, not while the user is in it, and no longer when it is large', async () => {
  const { s, modes } = made('win32'); modes.enterCompact(); assert.strictEqual(s.top, 1);
  await rest(700); assert.strictEqual(s.top, 1, 'the user is in it');
  s.focused = false; await rest(1000); assert.ok(s.top >= 3, String(s.top));
  s.minimized = true; await rest(350); const now = s.top; await rest(700); assert.strictEqual(s.top, now, 'put away');
  s.minimized = false; await modes.exitCompact(); const end = s.top; await rest(700); assert.strictEqual(s.top, end); assert.strictEqual(s.off, 1);
});

test('on a Mac the small window is set on top once', async () => {
  const { s, modes } = made('darwin'); modes.enterCompact(); s.focused = false; await rest(700); assert.strictEqual(s.top, 1); await modes.exitCompact();
});

test('"Close split view" closes the half that was opened for it, from either half and wherever the two stand', () => {
  for (const from of ['first', 'second']) for (const lies of [false, true]) {
    const handlers = new Map(); const all = [];
    const one = (name) => { // `lies`: Windows tells the old place of a window that was just put somewhere else
      const w = { name, closed: false, webContents: { id: all.length + 1, send() {}, once() {}, isDestroyed: () => false, getURL: () => 'app' }, isDestroyed: () => w.closed, isFullScreen: () => false, isMaximized: () => false, unmaximize() {}, maximize() {},
        b: { x: 0, y: 0, width: 1200, height: 800 }, getBounds: () => (lies ? { x: name === 'first' ? 900 : 0, y: 0, width: 600, height: 800 } : w.b), setBounds: (b) => { w.b = b; }, getMinimumSize: () => [900, 600], setMinimumSize() {}, on() {}, once() {}, focus() {}, close: () => { w.closed = true; } };
      all.push(w); return w;
    };
    const first = one('first');
    register({ ipcMain: { handle: (c, f) => handlers.set(c, f), on() {} }, BrowserWindow: { getFocusedWindow: () => first, fromWebContents: (wc) => all.find((w) => w.webContents === wc), getAllWindows: () => all }, screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
      createWindow: () => one('second'), mainWindow: () => first, hud: null, trusted: () => true });
    const ok = handlers.get('autobot:openSplit')({ sender: first.webContents }, 'c1'); assert.ok(ok.ok, JSON.stringify(ok));
    handlers.get('autobot:closeSplit')({ sender: all.find((w) => w.name === from).webContents }); assert.deepStrictEqual(all.map((w) => w.closed), [false, true], `from the ${from} half${lies ? ', places not true yet' : ''}`);
  }
});
