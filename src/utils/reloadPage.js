// Reloads the page from a button (sign out, start again after a fault). The editor holds back an unload with unsaved text,
// asks, and then finishes it itself: without this mark it took the reload for a closed window and closed the window.
export function reloadPage(w = window) {
  w.__akronReloadAt = Date.now();
  if (w.__akronLeaving && w.__akronLeaving.stops(true)) return; // Rust version: its web view does not hold the load back by itself; the editor asks
  w.location.reload();
}

/** Is the unload that is held back a reload, by one of our buttons or by Cmd/Ctrl+R (keyAt)? */
export function isReload(keyAt = 0, w = window, now = Date.now()) {
  return now - Math.max(Number(keyAt) || 0, Number(w.__akronReloadAt) || 0) < 2000;
}
