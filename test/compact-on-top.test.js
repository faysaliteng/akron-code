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
