'use strict';
// Hunt 43: the main window's page could die (renderer crash, out of memory, GPU-driven kill) and leave a blank
// window: crash-report.js only logged it. Now a crashed page reloads by itself, at most MAX_RELOADS times a minute;
// after that a dialog asks (Reload / Close), so a page that crashes on every load cannot loop forever. A page that
// hangs gets one "not responding" dialog (Wait / Reload) until it answers again.
// Kept out of main.js (line budget); main.js calls attach(win, { dialog }) once per main window.

const MAX_RELOADS = 3;
const WINDOW_MS = 60000;
const QUIET_REASONS = new Set(['clean-exit', 'killed']); // a normal exit or one we asked for: nothing to recover

function shouldRecover(details) {
  const reason = String((details && details.reason) || '');
  return !QUIET_REASONS.has(reason);
}

function attach(win, { dialog, now = Date.now, log = (m) => { try { console.error(m); } catch (_) {} } } = {}) {
  if (!win || !win.webContents || typeof win.webContents.on !== 'function') return null;
  const wc = win.webContents;
  let reloads = []; // times of automatic reloads in the last minute
  let asking = false; // a crash dialog is showing
  let hangAsking = false; // a "not responding" dialog is showing
  const alive = () => { try { return !win.isDestroyed(); } catch (_) { return false; } };
  const reload = () => { try { if (alive()) wc.reload(); } catch (_) {} };
  const showBox = (opts) => {
    try { return Promise.resolve(dialog.showMessageBox(win, opts)); } catch (e) { return Promise.reject(e); }
  };

  function onGone(_e, details) {
    if (!shouldRecover(details) || !alive()) return;
    const t = now();
    reloads = reloads.filter((x) => t - x < WINDOW_MS);
    const reason = String((details && details.reason) || 'crashed');
    if (reloads.length < MAX_RELOADS) {
      reloads.push(t);
      log(`[renderer-recovery] window page ${reason}; reloading (${reloads.length}/${MAX_RELOADS} this minute)`);
      reload();
      return;
    }
    if (asking || !dialog || typeof dialog.showMessageBox !== 'function') return;
    asking = true;
    showBox({
      type: 'error',
      buttons: ['Reload', 'Close window'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      message: 'Akron Code’s window stopped working.',
      detail: `The page ${reason === 'oom' ? 'ran out of memory' : 'crashed'} ${MAX_RELOADS + 1} times within a minute. Your chats are saved.`,
    }).then((r) => {
      asking = false;
      if (r && r.response === 0) { reloads = []; reload(); } else { try { if (alive()) win.close(); } catch (_) {} }
    }, () => { asking = false; });
  }

  function onUnresponsive() {
    if (hangAsking || !alive() || !dialog || typeof dialog.showMessageBox !== 'function') return;
    hangAsking = true;
    showBox({
      type: 'warning',
      buttons: ['Wait', 'Reload'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
      message: 'Akron Code’s window is not responding.',
      detail: 'You can wait for it, or reload the window. Your chats are saved.',
    }).then((r) => { hangAsking = false; if (r && r.response === 1) reload(); }, () => { hangAsking = false; });
  }

  wc.on('render-process-gone', onGone);
  if (typeof win.on === 'function') win.on('unresponsive', onUnresponsive);
  return { onGone, onUnresponsive, get reloadCount() { return reloads.length; } };
}

module.exports = { attach, shouldRecover, MAX_RELOADS, WINDOW_MS };
