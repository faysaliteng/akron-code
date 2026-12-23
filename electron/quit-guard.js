'use strict';
// Quit handling kept out of main.js: (1) a running agent turn asks before Quit stops it, (2) terminals are
// killed in will-quit (after every window agreed to close), never in before-quit, because a dirty-tab
// "Save changes?" cancel (beforeunload) cancels the quit without any event and the terminals would be dead already.
const CONFIRM_TTL_MS = 60000; // a Quit confirmed here but cancelled later by a window must ask again

function activeRunCount(runs) { try { return runs && typeof runs.size === 'number' ? runs.size : 0; } catch (_) { return 0; } }

// Pure decision: should before-quit stop and ask?
function decideQuit({ confirmed, runCount, promptOpen }) {
  if (confirmed) return { action: 'allow' };
  if (!(runCount > 0)) return { action: 'allow' };
  if (promptOpen) return { action: 'hold' }; // a prompt is already showing: keep the quit cancelled, no second dialog
  return { action: 'prompt', count: runCount };
}

function promptText(n) { return `An agent is still working in ${n} chat${n === 1 ? '' : 's'}. Quit anyway? The current turn will stop.`; }

// Node waits for its file threads before the process ends, without a limit: one file that never answers (a macOS question,
// a dead network drive) kept Akron alive without a window, and an update waiting for it (23 Dec, installed 1.8.53).
// A small shell looks after it from outside: still there after the time, and still the same process → it is ended.
const STUCK_SECONDS = 15;
const STUCK_SCRIPT = 's=$(ps -o lstart= -p "$1"); n=0; while [ $n -lt "$2" ]; do sleep 1; kill -0 "$1" 2>/dev/null || exit 0; n=$((n+1)); done; [ -n "$s" ] && [ "$(ps -o lstart= -p "$1")" = "$s" ] && kill -9 "$1"';
function endIfStuck(pid, { seconds = STUCK_SECONDS, platform = process.platform, spawnImpl } = {}) {
  if (platform === 'win32') return null; // no shell there, and no such question
  try {
    const child = (spawnImpl || require('child_process').spawn)('/bin/sh', ['-c', STUCK_SCRIPT, 'sh', String(pid), String(seconds)], { detached: true, stdio: 'ignore' });
    child.on('error', () => {});
    child.unref();
    return child;
  } catch (_) { return null; }
}

function createQuitGuard({ app, dialog, runs, ideIpc, getWindow, now = Date.now, setTimer = setTimeout }) {
  let confirmedAt = 0; let promptOpen = false; let ptyDrained = false;
  const confirmed = () => confirmedAt > 0 && now() - confirmedAt < CONFIRM_TTL_MS;
  const confirm = () => { confirmedAt = now(); };
  function beforeQuit(e) {
    const d = decideQuit({ confirmed: confirmed(), runCount: activeRunCount(runs), promptOpen });
    if (d.action === 'allow') return;
    e.preventDefault();
    if (d.action === 'hold') return;
    promptOpen = true;
    let win = null; try { win = getWindow && getWindow(); } catch (_) {}
    const opts = { type: 'question', buttons: ['Quit', 'Cancel'], defaultId: 1, cancelId: 1, message: promptText(d.count), noLink: true };
    // A destroyed window (macOS: closed while an agent still runs) makes showMessageBox throw synchronously;
    // that throw must not skip the reset of promptOpen, or every later Quit is held until the run ends.
    try { if (win && typeof win.isDestroyed === 'function' && win.isDestroyed()) win = null; } catch (_) { win = null; }
    let p;
    try { p = Promise.resolve(win ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts)); } catch (err) {
      try { p = Promise.resolve(dialog.showMessageBox(opts)); } catch (err2) { p = Promise.reject(err2); }
    }
    p.then((r) => r && r.response === 0, () => false)
      .then((ok) => { promptOpen = false; if (ok) { confirm(); setTimer(() => app.quit(), 0); } });
  }
  // Returns true when will-quit was held back to drain terminals (caller returns; the next will-quit runs the rest).
  function drainPtys(e) {
    if (ptyDrained) return false;
    try {
      if (ideIpc.hasActivePtys && ideIpc.hasActivePtys()) {
        e.preventDefault();
        ptyDrained = true;
        // Re-quit on a later turn, never from a microtask (test/quit-with-terminal.test.js says why).
        Promise.resolve(ideIpc.cleanup()).catch(() => {}).finally(() => { setTimeout(() => app.quit(), 0); });
        return true;
      }
    } catch (_) { ptyDrained = true; }
    return false;
  }
  // Update installs were already confirmed by the user ("Install now") or had no work running: never prompt.
  function wrapUpdater(updater) {
    if (!updater || typeof updater.applyUpdate !== 'function' || updater.__quitGuardWrapped) return;
    const orig = updater.applyUpdate;
    updater.applyUpdate = function (file, opts) {
      const o = Object.assign({}, opts);
      const q = o.quitApp;
      o.quitApp = function () { confirm(); return typeof q === 'function' ? q.apply(this, arguments) : undefined; };
      return orig.call(this, file, o);
    };
    updater.__quitGuardWrapped = true;
  }
  // Quits that already carry the answer never prompt:
  // - closing the last window on Windows/Linux (main.js window-all-closed calls confirm() before app.quit());
  //   a tray or macOS quit with no window open still asks, since closing a window there keeps the agent working;
  // - a system shutdown, restart or logout: a held quit would make the OS report that Akron refused to close.
  function watchSystemEnd(electron) {
    try { app.whenReady().then(() => { try { electron.powerMonitor.on('shutdown', confirm); } catch (_) {} }); } catch (_) {}
    try { app.on('browser-window-created', (_e, w) => { try { w.on('session-end', confirm); } catch (_) {} }); } catch (_) {} // Windows
  }
  // The last event of a quit: everything is saved and closed by now.
  try { app.on('quit', () => { endIfStuck(process.pid); }); } catch (_) {}
  return { beforeQuit, drainPtys, confirm, wrapUpdater, watchSystemEnd };
}

module.exports = { createQuitGuard, endIfStuck, STUCK_SECONDS, decideQuit, activeRunCount, promptText, CONFIRM_TTL_MS };
