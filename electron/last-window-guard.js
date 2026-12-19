'use strict';
// Hunt 43: on Windows and Linux closing the last window quits the app (main.js window-all-closed), and that quit
// was treated as already answered, so a running agent turn was killed without a word, while a macOS Quit asks
// (quit-guard.js). Now closing the last window while an agent works asks the same question first, with
// quit-guard's own decision and wording. Cancel keeps the window; Quit marks the quit as answered (quitGuard.confirm)
// and closes it. No prompt when the app is already quitting (the quit itself asked), on macOS (closing keeps the
// app running), when the tray keeps the app alive, or while another window stays open.
// Kept out of main.js (line budget).

const { decideQuit, activeRunCount, promptText, CONFIRM_TTL_MS } = require('./quit-guard');

function keepsTray(settings) {
  const s = settings || {};
  return Boolean((s.uiSettings && s.uiSettings.keepInTray !== undefined) ? s.uiSettings.keepInTray : s.keepInTray);
}

function createLastWindowGuard({ app, dialog, runs, quitGuard, getSettings = () => ({}), allWindows = () => [], platform = process.platform, now = Date.now } = {}) {
  let quittingAt = 0; // a quit that no handler held back
  let promptOpen = false;
  const allowed = new WeakSet(); // windows the owner agreed to close
  const quitting = () => quittingAt > 0 && now() - quittingAt < CONFIRM_TTL_MS;
  const markQuitting = () => { quittingAt = now(); };

  // Must be registered BEFORE main.js's own before-quit listener: it sees whether a later listener (quit-guard's
  // prompt) holds the quit back, by wrapping preventDefault on the same event object.
  function onBeforeQuit(e) {
    markQuitting();
    if (!e || typeof e.preventDefault !== 'function') return;
    const orig = e.preventDefault;
    e.preventDefault = function () { quittingAt = 0; return orig.apply(this, arguments); };
  }

  function isLast(win) {
    let list = [];
    try { list = allWindows() || []; } catch (_) { list = []; }
    return !list.some((w) => { try { return w && w !== win && !w.isDestroyed(); } catch (_) { return false; } });
  }

  function onClose(win, e) {
    if (platform === 'darwin' || allowed.has(win) || quitting()) return;
    let tray = false;
    try { tray = keepsTray(getSettings()); } catch (_) {}
    if (tray || !isLast(win)) return;
    const d = decideQuit({ confirmed: false, runCount: activeRunCount(runs), promptOpen });
    if (d.action === 'allow') return;
    try { e.preventDefault(); } catch (_) {}
    if (d.action === 'hold') return;
    promptOpen = true;
    const opts = { type: 'question', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1, message: promptText(d.count), noLink: true };
    let p;
    try { p = Promise.resolve(dialog.showMessageBox(win, opts)); } catch (err) { p = Promise.reject(err); }
    p.then((r) => r && r.response === 0, () => false).then((ok) => {
      promptOpen = false;
      if (!ok) return; // Cancel: the window stays, the agent keeps working
      allowed.add(win);
      try { if (quitGuard && typeof quitGuard.confirm === 'function') quitGuard.confirm(); } catch (_) {}
      try { if (!win.isDestroyed()) win.close(); } catch (_) {}
    });
  }

  let watchedShutdown = false;
  function attach(win) {
    if (!win || typeof win.on !== 'function') return;
    if (!watchedShutdown) { // windows exist only after 'ready', when powerMonitor may be used
      watchedShutdown = true;
      try { const pm = require('electron').powerMonitor; if (pm && typeof pm.on === 'function') pm.on('shutdown', markQuitting); } catch (_) {}
    }
    win.on('close', (e) => onClose(win, e));
    // A Windows log-off / shutdown closes windows without a before-quit: never hold that.
    win.on('query-session-end', markQuitting);
    win.on('session-end', markQuitting);
  }

  function install() {
    if (app && typeof app.on === 'function') app.on('before-quit', onBeforeQuit);
    return api;
  }

  const api = { attach, install, onBeforeQuit, onClose, isQuitting: quitting };
  return api;
}

module.exports = { createLastWindowGuard, keepsTray };
