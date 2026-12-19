'use strict';
/**
 * Window modes, as in the Claude desktop app:
 *
 *  - Split view: "Open in split view" puts a second conversation in its own
 *    window beside the current one, the two tiled left/right on the same
 *    screen. The right window hides its sidebar (the left one already shows
 *    it). Conversations stay consistent through the renderer's cross-window
 *    sync (src/hooks/useCrossWindowConvSync.js).
 *
 *  - Compact while Computer Use runs: the Akron window shrinks to a narrow
 *    always-on-top panel at the right edge so the agent and the user can see
 *    the rest of the screen, and goes back to its exact size and place a
 *    little after the last action or straight away on Stop.
 */

const COMPACT_WIDTH = 440;
const COMPACT_MARGIN = 12;
// Long enough to cover a model thinking between steps: restoring mid-run pulled
// Akron forward and the next click only re-activated the target app.
const COMPACT_RESTORE_MS = 60000;
const SPLIT_MIN = { width: 480, height: 500 };

function sendMode(win, mode) {
  try { if (win && !win.isDestroyed()) win.webContents.send('autobot:windowMode', mode); } catch (_) {}
}

/** Left/right halves of a work area. Pure, for tests. */
function splitRects(wa) {
  const half = Math.floor(wa.width / 2);
  return {
    left: { x: wa.x, y: wa.y, width: half, height: wa.height },
    right: { x: wa.x + half, y: wa.y, width: wa.width - half, height: wa.height },
  };
}

/** Compact panel rectangle at the right edge of a work area. Pure, for tests. */
function compactRect(wa) {
  const width = Math.min(COMPACT_WIDTH, Math.max(320, wa.width - 2 * COMPACT_MARGIN));
  return {
    x: wa.x + wa.width - width - COMPACT_MARGIN,
    y: wa.y + COMPACT_MARGIN,
    width,
    height: Math.max(400, wa.height - 2 * COMPACT_MARGIN),
  };
}

function register({ ipcMain, BrowserWindow, screen, createWindow, mainWindow, hud }) {
  const minSizeOf = new WeakMap();

  const partnerOf = new WeakMap(); // split halves point at each other

  function relaxMinSize(win) {
    if (!minSizeOf.has(win)) minSizeOf.set(win, win.getMinimumSize());
    win.setMinimumSize(SPLIT_MIN.width, SPLIT_MIN.height);
  }
  function restoreMinSize(win) {
    const m = minSizeOf.get(win);
    if (m && !win.isDestroyed()) { win.setMinimumSize(m[0], m[1]); minSizeOf.delete(win); }
  }

  // ---------------------------------------------------------------- split
  function openSplit(source, convId) {
    if (!source || source.isDestroyed()) return { ok: false, error: 'no window' };
    if (source.isFullScreen()) source.setFullScreen(false);
    const before = { bounds: source.getBounds(), maximized: source.isMaximized() };
    if (before.maximized) source.unmaximize();
    const wa = screen.getDisplayMatching(source.getBounds()).workArea;
    const r = splitRects(wa);
    relaxMinSize(source);
    source.setBounds(r.left);
    const other = createWindow();
    relaxMinSize(other);
    const place = () => {
      if (other.isDestroyed()) return;
      if (other.isMaximized()) other.unmaximize();
      other.setBounds(r.right);
    };
    place();
    // macOS can drop bounds set before the window is first shown.
    other.once('ready-to-show', place);
    other.once('show', place);
    other.webContents.once('did-finish-load', () => {
      place();
      sendMode(other, { split: 'right' });
      if (convId) {
        try { other.webContents.send('autobot:event', { type: 'deeplink', url: 'akron://chat/' + encodeURIComponent(convId) }); } catch (_) {}
      }
    });
    sendMode(source, { split: 'left' });
    partnerOf.set(source, other);
    partnerOf.set(other, source);
    // Closing either half gives the other its normal size limits and look
    // back; the original window also gets its pre-split size and place.
    other.once('closed', () => {
      if (source.isDestroyed()) return;
      restoreMinSize(source);
      sendMode(source, { split: '' });
      source.setBounds(before.bounds);
      if (before.maximized) source.maximize();
    });
    source.once('closed', () => {
      if (other.isDestroyed()) return;
      restoreMinSize(other);
      sendMode(other, { split: '' });
    });
    return { ok: true };
  }

  ipcMain.handle('autobot:openSplit', (e, convId) => openSplit(BrowserWindow.fromWebContents(e.sender), String(convId || '')));
  // Item 54 (b): "Open in new window" from a chat's menu in the sidebar: a normal Akron window
  // (its own size and place, its own sidebar) showing that chat.
  ipcMain.handle('autobot:openChatWindow', (e, convId) => {
    const id = String(convId || '').slice(0, 200);
    const other = createWindow();
    other.webContents.once('did-finish-load', () => {
      if (id) { try { other.webContents.send('autobot:event', { type: 'deeplink', url: 'akron://chat/' + encodeURIComponent(id) }); } catch (_) {} }
    });
    return { ok: true };
  });
  // "Open in new window" from a side pane: a normal Akron window showing that
  // pane full size for the same conversation.
  ipcMain.handle('autobot:openPaneWindow', (e, payload) => {
    const p = payload || {};
    const pane = String(p.pane || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 24);
    const convId = String(p.convId || '');
    const other = createWindow();
    other.webContents.once('did-finish-load', () => {
      if (convId) { try { other.webContents.send('autobot:event', { type: 'deeplink', url: 'akron://chat/' + encodeURIComponent(convId) }); } catch (_) {} }
      setTimeout(() => sendMode(other, { paneWindow: pane || 'env' }), 400);
    });
    return { ok: true };
  });

  // "Close split view" from either half closes the right-hand window; the
  // left one gets its pre-split size back through the 'closed' handler.
  ipcMain.handle('autobot:closeSplit', (e) => {
    const me = BrowserWindow.fromWebContents(e.sender);
    const other = me && partnerOf.get(me);
    if (!me || !other || other.isDestroyed()) return { ok: false };
    const right = me.getBounds().x > other.getBounds().x ? me : other;
    right.close();
    return { ok: true };
  });

  // -------------------------------------------------------------- compact
  let compact = null; // { win, bounds, maximized, onTop }
  let restoreTimer = null;

  function enterCompact() {
    if (compact) return;
    const win = (BrowserWindow.getFocusedWindow && BrowserWindow.getFocusedWindow()) || (mainWindow && mainWindow());
    if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen() || !win.isVisible()) return;
    compact = { win, bounds: win.getBounds(), maximized: win.isMaximized(), onTop: win.isAlwaysOnTop() };
    if (compact.maximized) win.unmaximize();
    relaxMinSize(win);
    win.setMinimumSize(340, 400);
    win.setBounds(compactRect(screen.getDisplayMatching(compact.bounds).workArea));
    win.setAlwaysOnTop(true, 'floating');
    sendMode(win, { compact: true });
  }

  async function exitCompact() {
    if (restoreTimer) { clearTimeout(restoreTimer); restoreTimer = null; }
    const c = compact;
    compact = null;
    if (!c || c.win.isDestroyed()) return;
    // Restoring the window must not take focus from the app the agent (or the
    // user) is working in: remember the frontmost app and give focus back.
    const computer = (() => { try { return require('./computer'); } catch (_) { return null; } })();
    // A slow or hung frontmost-app probe must never keep the window small: wait at most 1.5 s.
    const within = (p) => Promise.race([Promise.resolve(p).catch(() => null), new Promise((r) => setTimeout(() => r(null), 1500))]);
    const before = computer && computer.frontmostBundleId ? await within(computer.frontmostBundleId()) : null;
    try {
      c.win.setAlwaysOnTop(c.onTop);
      restoreMinSize(c.win);
      c.win.setBounds(c.bounds);
      if (c.maximized) c.win.maximize();
    } finally {
      sendMode(c.win, { compact: false });
    }
    try {
      const now = computer && computer.frontmostBundleId ? await within(computer.frontmostBundleId()) : null;
      if (before && now && now !== before) await within(computer.activateApp(before));
    } catch (_) {}
  }

  if (hud && typeof hud.onActivity === 'function') {
    hud.onActivity(() => {
      if (process.env.AKRON_NO_COMPACT === '1') return;
      enterCompact();
      if (restoreTimer) clearTimeout(restoreTimer);
      restoreTimer = setTimeout(exitCompact, COMPACT_RESTORE_MS);
    });
  }
  if (hud && typeof hud.onStop === 'function') hud.onStop(() => exitCompact());

  // Copy an image from a chat message to the system clipboard (paste anywhere).
  ipcMain.handle('autobot:clipboardWriteImage', (_e, dataUrl) => {
    try {
      const { clipboard, nativeImage } = require('electron');
      if (!/^data:image\//.test(String(dataUrl || ''))) return { ok: false };
      const img = nativeImage.createFromDataURL(String(dataUrl));
      if (img.isEmpty()) return { ok: false };
      clipboard.writeImage(img);
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e && e.message || e) }; }
  });

  // ---------------------------------------------------- keep awake per session
  // Chat ⋮ → "Keep computer awake" (this session): block system sleep while a
  // session with the toggle on is running. Independent of the global setting.
  const awakeFor = new Set();
  let blockerId = null;
  const syncBlocker = () => {
    try {
      const { powerSaveBlocker } = require('electron');
      if (awakeFor.size && blockerId == null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
      if (!awakeFor.size && blockerId != null) { powerSaveBlocker.stop(blockerId); blockerId = null; }
    } catch (_) {}
  };
  ipcMain.handle('autobot:keepAwakeFor', (_e, key, on) => {
    const k = String(key || '');
    if (!k) return { ok: false };
    if (on) awakeFor.add(k); else awakeFor.delete(k);
    syncBlocker();
    return { ok: true, active: blockerId != null };
  });

  return { openSplit, enterCompact, exitCompact };
}

module.exports = { register, splitRects, compactRect, COMPACT_RESTORE_MS };
