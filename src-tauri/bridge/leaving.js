'use strict';
// What Chromium does when a window closes, and a system WebView does not when the app ends its window: the page is asked
// first (`beforeunload`: the editor holds the window back while a file is not saved, others save what waits), and what it
// kept in its storage in the last minutes is on the disk. WebKitGTK and WebView2 write that later, and a program that ends
// takes it along: an answer that came just before was gone at the next start (seen on Linux, 27 December 2026).
// So the page hands it over, and the next start puts it back (sidecar/electron-shim/leaving.js).
const RECENT_MS = 120000;
const MARK = 'akron.last'; // which one was put back: a page that is loaded again must not take it a second time
const quiet = (fn) => { try { return fn(); } catch (_) { return null; } };

function install(win, ipc, { now = Date.now } = {}) {
  const store = quiet(() => win.localStorage); const session = quiet(() => win.sessionStorage);
  const changed = new Map(); // key -> when
  if (store && win.Storage) {
    const proto = win.Storage.prototype;
    const { setItem, removeItem, clear } = proto; let taken = '';
    proto.setItem = function set(k, v) { setItem.call(this, k, v); if (this === store) changed.set(String(k), now()); };
    proto.removeItem = function remove(k) { removeItem.call(this, k); if (this === store) changed.set(String(k), now()); };
    proto.clear = function all() { if (this === store) for (let i = 0; i < this.length; i++) changed.set(this.key(i), now()); clear.call(this); if (this === store && taken) quiet(() => setItem.call(this, MARK, taken)); };
    const last = win.__AKRON_LAST; delete win.__AKRON_LAST;
    const had = (s) => quiet(() => s.getItem(MARK));
    if (last && last.id && Array.isArray(last.items) && had(store) !== last.id && had(session) !== last.id) {
      let set = 0; for (const [k, v] of last.items) try { if (v === null) store.removeItem(k); else store.setItem(k, v); set++; } catch (_) { /* full: the older one stays */ }
      taken = last.id; quiet(() => session.setItem(MARK, last.id));
      try { store.setItem(MARK, last.id); ipc.send('akron-shell:last-taken', { id: last.id, set }); } catch (_) { /* tried again */ }
    } else if (last && last.id) taken = last.id;
  }
  /** True when a handler of the page holds the window back; it then asks the person itself. */
  const stops = (reload = false) => {
    if (reload) win.__akronReloadAt = now(); // src/utils/reloadPage.js: what is held back is a new load, not the end of the window
    const e = win.document.createEvent('BeforeUnloadEvent'); e.initEvent('beforeunload', false, true); win.dispatchEvent(e);
    return e.defaultPrevented || (typeof e.returnValue === 'string' && e.returnValue !== '');
  };
  /** For the back end, before it closes the window: may it, and what was kept last. What the handlers have sent has arrived by then. */
  const leaving = async (reload = false) => {
    const before = new Set(ipc.open || []); if (stops(reload)) return { stop: true };
    const sent = [...(ipc.open || [])].filter((p) => !before.has(p)); if (sent.length) await Promise.race([Promise.allSettled(sent), new Promise((r) => { setTimeout(r, 2000); })]);
    const items = []; if (store) for (const [k, t] of changed) if (now() - t < RECENT_MS) items.push([k, store.getItem(k), t]);
    return { stop: false, last: items };
  };
  leaving.stops = stops;
  Object.defineProperty(win, '__akronLeaving', { value: leaving });
  win.close = () => { ipc.send('akron-shell:close-window'); };
}

module.exports = { install, MARK };
