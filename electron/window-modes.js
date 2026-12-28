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
// A SwoopDive run says when it is over, so there is nothing to wait for: its result is in the window it made small.
const COMPACT_AFTER_RUN_MS = 4000;
const SPLIT_MIN = { width: 480, height: 500 };
// Hunt 57: the most windows "Open in new window" may have open at once, and the keep-awake key limits.
const MAX_WINDOWS = 24;
const KEEP_AWAKE_KEY_MAX = 200;
const KEEP_AWAKE_KEYS_MAX = 256;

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

function register({ ipcMain, BrowserWindow, screen, createWindow, mainWindow, hud, platform = process.platform }) {
  const minSizeOf = new WeakMap();
  // Hunt 57: only the app's own window opens windows, and never more than MAX_WINDOWS at once (a page script
  // in a loop used to open windows until the machine ran out of memory).
  const trusted = (e) => { try { return require('./window-security').isTrustedRendererEvent(e); } catch (_) { return false; } };
  const openWindowCount = () => { try { return BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed()).length; } catch (_) { return 0; } };
  const canOpenWindow = (e) => {
    if (!trusted(e)) return { ok: false, error: 'Untrusted renderer origin' };
    if (openWindowCount() >= MAX_WINDOWS) return { ok: false, error: `Too many open windows (${MAX_WINDOWS}). Close one first.` };
    return null;
  };

  const partnerOf = new WeakMap(); // split halves point at each other
  const secondHalf = new WeakSet(); // the halves that openSplit made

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
    secondHalf.add(other); secondHalf.delete(source);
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
    const refused = canOpenWindow(e);
    if (refused) return refused;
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
    const refused = canOpenWindow(e);
    if (refused) return refused;
    const p = payload || {};
    const pane = String(p.pane || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 24);
    const convId = String(p.convId || '').slice(0, 200);
    const other = createWindow();
    other.webContents.once('did-finish-load', () => {
      if (convId) { try { other.webContents.send('autobot:event', { type: 'deeplink', url: 'akron://chat/' + encodeURIComponent(convId) }); } catch (_) {} }
      setTimeout(() => sendMode(other, { paneWindow: pane || 'env' }), 400);
    });
    return { ok: true };
  });

  // "Close split view" from either half closes the half that was opened for it; the
  // window that was there before stays and gets its size back through the 'closed' handler.
  // Not by where they stand: a half that is not in its place yet would close the other one.
  ipcMain.handle('autobot:closeSplit', (e) => {
    const me = BrowserWindow.fromWebContents(e.sender);
    const other = me && partnerOf.get(me);
    if (!me || !other || other.isDestroyed()) return { ok: false };
    (secondHalf.has(me) ? me : other).close();
    return { ok: true };
  });

  // -------------------------------------------------------------- compact
  let compact = null; // { win, bounds, maximized, onTop }
  let restoreTimer = null;
  let topTimer = null;

  // Now and then Windows lays an ordinary window over one that is set to be on top and leaves it there. So the small
  // window asks for its place again while it is shown, except while the user is in it: a list it has open would close.
  function keepOnTop() {
    const w = compact && compact.win;
    if (w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() && !w.isFocused()) w.setAlwaysOnTop(true, 'floating');
  }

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
    if (platform === 'win32') { topTimer = setInterval(keepOnTop, 300); if (topTimer.unref) topTimer.unref(); }
    sendMode(win, { compact: true });
  }

  async function exitCompact() {
    if (restoreTimer) { clearTimeout(restoreTimer); restoreTimer = null; }
    if (topTimer) { clearInterval(topTimer); topTimer = null; }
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

  let runEndedAt = 0;
  if (hud && typeof hud.onActivity === 'function') {
    hud.onActivity(() => {
      if (process.env.AKRON_NO_COMPACT === '1') return;
      if (Date.now() - runEndedAt < 1000) return; // a badge update of the run that just ended, arriving late
      enterCompact();
      if (restoreTimer) clearTimeout(restoreTimer);
      restoreTimer = setTimeout(exitCompact, COMPACT_RESTORE_MS);
    });
  }
  if (hud && typeof hud.onStop === 'function') hud.onStop(() => exitCompact());
  if (hud && typeof hud.onSessionEnd === 'function') {
    hud.onSessionEnd(() => {
      runEndedAt = Date.now();
      if (!compact) return;
      if (restoreTimer) clearTimeout(restoreTimer);
      restoreTimer = setTimeout(exitCompact, COMPACT_AFTER_RUN_MS);
    });
  }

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
  // Hunt 57: keys are kept per window (webContents id) and dropped when that window reloads, navigates or is
  // destroyed. Before, a key was cleared only by an explicit "off", so a reload or renderer crash with the
  // toggle on kept the computer awake for the rest of the app's life. Keys are capped in length and count.
  const awakeFor = new Map(); // webContents id -> Set<key>
  const hooked = new WeakSet();
  let blockerId = null;
  const awakeCount = () => { let n = 0; for (const s of awakeFor.values()) n += s.size; return n; };
  const syncBlocker = () => {
    try {
      const { powerSaveBlocker } = require('electron');
      const n = awakeCount();
      if (n && blockerId == null) blockerId = powerSaveBlocker.start('prevent-app-suspension');
      if (!n && blockerId != null) { powerSaveBlocker.stop(blockerId); blockerId = null; }
    } catch (_) {}
  };
  const forgetSender = (sid) => { if (awakeFor.delete(sid)) syncBlocker(); };
  ipcMain.handle('autobot:keepAwakeFor', (e, key, on) => {
    const k = String(key || '').slice(0, KEEP_AWAKE_KEY_MAX);
    if (!k) return { ok: false };
    const sender = e && e.sender;
    const sid = sender && sender.id != null ? sender.id : 0;
    let keys = awakeFor.get(sid);
    if (on) {
      if (!keys) { keys = new Set(); awakeFor.set(sid, keys); }
      if (!keys.has(k) && keys.size >= KEEP_AWAKE_KEYS_MAX) return { ok: false, error: 'Too many sessions kept awake.' };
      keys.add(k);
      if (sender && typeof sender.once === 'function' && !hooked.has(sender)) {
        hooked.add(sender);
        try {
          sender.once('destroyed', () => forgetSender(sid));
          if (typeof sender.on === 'function') sender.on('did-start-loading', () => forgetSender(sid));
        } catch (_) {}
      }
    } else if (keys) {
      keys.delete(k);
      if (!keys.size) awakeFor.delete(sid);
    }
    syncBlocker();
    return { ok: true, active: blockerId != null };
  });

  return { openSplit, enterCompact, exitCompact };
}

module.exports = { register, splitRects, compactRect, COMPACT_RESTORE_MS, MAX_WINDOWS, KEEP_AWAKE_KEY_MAX, KEEP_AWAKE_KEYS_MAX };
