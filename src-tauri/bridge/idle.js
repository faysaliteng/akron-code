'use strict';
// `requestIdleCallback` for WebKit, which has none: the page is idle when a timer comes on time. A page that is busy lets it
// come late, and then it is tried again until it does, or until `timeout`, as the standard says.
const SLICE_MS = 50; const LATE_MS = 12; const AGAIN_MS = 60;

function install(win) {
  if (typeof win.requestIdleCallback === 'function') return;
  const now = () => win.performance.now(); const waiting = new Map(); let last = 0;
  win.requestIdleCallback = (fn, o) => {
    const id = (last += 1); const end = o && o.timeout > 0 ? now() + o.timeout : Infinity;
    const look = (ms) => {
      const due = now() + ms;
      waiting.set(id, win.setTimeout(() => {
        const at = now(); const didTimeout = at >= end;
        if (at - due > LATE_MS && !didTimeout) { look(Math.min(AGAIN_MS, Math.max(1, end - at))); return; }
        waiting.delete(id);
        fn({ didTimeout, timeRemaining: () => (didTimeout ? 0 : Math.max(0, SLICE_MS - (now() - at))) });
      }, ms));
    };
    look(1); return id;
  };
  win.cancelIdleCallback = (id) => { win.clearTimeout(waiting.get(id)); waiting.delete(id); };
}
module.exports = { install };
