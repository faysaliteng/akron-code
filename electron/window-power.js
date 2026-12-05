'use strict';
// Item 46r (resource diet): the main window tells its page when it is hidden, minimized or loses the
// focus, so the page stops drawing animations and pauses its visible-only timers
// (src/utils/visibilityTimers.js, src/styles/resource-diet.css).
//
// A minimized or hidden Electron window does not always report document.visibilityState = 'hidden'
// at once (macOS: hidden with Cmd+H; Windows: minimized to the taskbar), so the window's own events
// are sent too. Chromium's background throttling stays on (webPreferences.backgroundThrottling is
// left at its default, true); this only adds what Chromium cannot know.
//
// Pure module apart from the window it is given: tests pass a fake window.

const EVENTS = ['hide', 'show', 'minimize', 'restore', 'blur', 'focus'];

function windowState(win) {
  let hidden = false;
  let focused = true;
  try { hidden = !win.isVisible() || win.isMinimized(); } catch (_) {}
  try { focused = win.isFocused(); } catch (_) {}
  return { type: 'window-state', hidden, focused };
}

/**
 * Sends {type:'window-state', hidden, focused} on 'autobot:event' whenever it changes.
 * Returns a detach function.
 */
function attachWindowPower(win, { channel = 'autobot:event' } = {}) {
  if (!win || typeof win.on !== 'function') return () => {};
  let last = '';
  const send = () => {
    try {
      if (win.isDestroyed && win.isDestroyed()) return;
      const st = windowState(win);
      const key = `${st.hidden}|${st.focused}`;
      if (key === last) return;
      last = key;
      const wc = win.webContents;
      if (wc && !(wc.isDestroyed && wc.isDestroyed())) wc.send(channel, st);
    } catch (_) {}
  };
  for (const ev of EVENTS) win.on(ev, send);
  // A reload starts a page that knows nothing yet.
  const onLoad = () => { last = ''; send(); };
  try { if (win.webContents && typeof win.webContents.on === 'function') win.webContents.on('did-finish-load', onLoad); } catch (_) {}
  return () => {
    for (const ev of EVENTS) { try { win.removeListener(ev, send); } catch (_) {} }
    try { if (win.webContents && typeof win.webContents.removeListener === 'function') win.webContents.removeListener('did-finish-load', onLoad); } catch (_) {}
  };
}

module.exports = { attachWindowPower, windowState, EVENTS };
