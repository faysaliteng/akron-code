// Item 46r (resource diet). One place that knows whether the window can be seen, whether it has the
// focus and whether the user is around, and timers that follow it.
//
// Measured 3 Dec on an idle app: the window's renderer used about 33% CPU and the GPU helper 22-28%
// with nothing running. Decorative loops (the composer wand, the welcome mark) and clocks kept
// drawing while the window sat hidden behind other windows. Now:
//
//   html.app-hidden   the window cannot be seen (minimized, hidden, on another space, fully covered):
//                     every CSS animation is paused (styles/resource-diet.css) and visible-only timers stop.
//   html.app-blurred  the window is visible but another app has the focus: decorative loops stop;
//                     "it is working" spinners keep going, so a glance still tells the truth.
//   html.app-idle     no pointer or key input for a while (2 min): decorative loops stop.
//
// The main process also says when the window is hidden or minimized (electron/window-power.js), since
// a minimized Electron window does not always report document.visibilityState = 'hidden' at once.

const IDLE_AFTER_MS = 2 * 60 * 1000;

const state = { hidden: false, blurred: false, idle: false };
let docHidden = false;
let mainHidden = false;
const listeners = new Set();

export function appState() { return { ...state }; }
export function isAppHidden() { return state.hidden; }
export function isAppIdle() { return state.idle; }

/** Calls fn(state) whenever hidden / blurred / idle changes. Returns an unsubscribe function. */
export function onAppStateChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let classTarget = null;
function setState(patch) {
  const next = { ...state, ...patch };
  next.hidden = docHidden || mainHidden;
  if (next.hidden === state.hidden && next.blurred === state.blurred && next.idle === state.idle) return;
  Object.assign(state, next);
  if (classTarget && classTarget.classList) {
    classTarget.classList.toggle('app-hidden', state.hidden);
    classTarget.classList.toggle('app-blurred', state.blurred);
    classTarget.classList.toggle('app-idle', state.idle);
  }
  for (const fn of [...listeners]) { try { fn(appState()); } catch (_) {} }
}

/** For the main process's window events and for tests. */
export function reportWindowState({ hidden, focused } = {}) {
  if (typeof hidden === 'boolean') mainHidden = hidden;
  const patch = {};
  if (typeof focused === 'boolean') patch.blurred = !focused;
  setState(patch);
}

/** For tests: back to "visible, focused, active", no listeners kept. */
export function _resetAppState() {
  docHidden = false; mainHidden = false;
  Object.assign(state, { hidden: false, blurred: false, idle: false });
  listeners.clear();
  classTarget = null;
}

/**
 * Installs the listeners once, at start (main.jsx). Returns an uninstall function.
 * Everything is injectable so the node tests can drive it without a browser.
 */
export function installAppVisibility({
  doc = typeof document !== 'undefined' ? document : null,
  win = typeof window !== 'undefined' ? window : null,
  idleAfterMs = IDLE_AFTER_MS,
  timers = globalThis,
  now = () => Date.now(),
  onWindowEvent = null, // (cb) => unsubscribe, main-process window events
} = {}) {
  if (!doc) return () => {};
  classTarget = doc.documentElement || null;
  const offs = [];
  const on = (target, type, fn, opts) => {
    if (!target || typeof target.addEventListener !== 'function') return;
    target.addEventListener(type, fn, opts);
    offs.push(() => { try { target.removeEventListener(type, fn, opts); } catch (_) {} });
  };

  const readVisibility = () => { docHidden = doc.visibilityState === 'hidden'; setState({}); };
  on(doc, 'visibilitychange', readVisibility);
  readVisibility();

  on(win, 'blur', () => setState({ blurred: true }));
  on(win, 'focus', () => setState({ blurred: false }));
  try { if (typeof doc.hasFocus === 'function') setState({ blurred: !doc.hasFocus() }); } catch (_) {}

  // Idle: one timer, re-armed only when it fires (input just records the time), so a moving mouse
  // costs a timestamp, not a timer per event.
  let lastInput = now();
  let idleTimer = null;
  const armIdle = (ms) => {
    if (idleTimer) timers.clearTimeout(idleTimer);
    idleTimer = timers.setTimeout(checkIdle, Math.max(250, ms));
  };
  function checkIdle() {
    idleTimer = null;
    const quiet = now() - lastInput;
    if (quiet >= idleAfterMs) setState({ idle: true });
    else armIdle(idleAfterMs - quiet);
  }
  const touch = () => {
    lastInput = now();
    if (state.idle) { setState({ idle: false }); armIdle(idleAfterMs); }
    else if (!idleTimer) armIdle(idleAfterMs);
  };
  for (const type of ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']) on(win, type, touch, { passive: true, capture: true });
  on(win, 'focus', touch);
  armIdle(idleAfterMs);

  if (typeof onWindowEvent === 'function') {
    try {
      const off = onWindowEvent((evt) => {
        if (evt && evt.type === 'window-state') reportWindowState({ hidden: Boolean(evt.hidden), focused: evt.focused });
      });
      if (typeof off === 'function') offs.push(off);
    } catch (_) {}
  }

  return () => {
    for (const off of offs) off();
    if (idleTimer) timers.clearTimeout(idleTimer);
    idleTimer = null;
  };
}

/**
 * setInterval that follows the window:
 *   hidden  → paused (or every `hiddenMs` when given; for something an agent still reads)
 *   idle    → every `idleMs` when given (a back-off), else the normal pace
 *   visible again → runs at once if a tick was missed (`runOnShow`, default on), then the normal pace
 * Returns a handle for clearVisibleInterval.
 */
export function setVisibleInterval(fn, ms, { hiddenMs = null, idleMs = null, runOnShow = true, timers = globalThis, now = () => Date.now() } = {}) {
  const base = Math.max(16, Number(ms) || 1000);
  const h = { id: null, period: null, lastRun: now(), cleared: false, off: null, timers };
  const pace = () => {
    if (state.hidden) return hiddenMs == null ? null : Math.max(base, Number(hiddenMs) || base);
    if (state.idle && idleMs != null) return Math.max(base, Number(idleMs) || base);
    return base;
  };
  const run = () => {
    h.lastRun = now();
    try { fn(); } catch (e) { setTimeout(() => { throw e; }, 0); }
  };
  const apply = () => {
    if (h.cleared) return;
    const p = pace();
    if (p === h.period) return;
    const wasPaused = h.period === null;
    if (h.id !== null) timers.clearInterval(h.id);
    h.id = null;
    h.period = p;
    if (p === null) return;
    if (wasPaused && runOnShow && now() - h.lastRun >= base) run();
    h.id = timers.setInterval(run, p);
  };
  h.period = undefined; // force the first apply
  apply();
  h.off = onAppStateChange(apply);
  return h;
}

export function clearVisibleInterval(h) {
  if (!h || h.cleared) return;
  h.cleared = true;
  if (h.off) h.off();
  if (h.id !== null && h.id !== undefined) {
    try { (h.timers || globalThis).clearInterval(h.id); } catch (_) {}
  }
  h.id = null;
}

/** Drop-in timers for code that takes a `timers` object (healthPoller.js). */
export const visibleTimers = {
  setInterval: (fn, ms) => setVisibleInterval(fn, ms),
  clearInterval: (h) => clearVisibleInterval(h),
};
