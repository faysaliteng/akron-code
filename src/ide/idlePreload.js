// Loads the IDE's code (Monaco, about 5 MB) before the first click on IDE, at a moment nobody can notice.
// Running that code is one long step on the window's one thread, so it must not meet a key press:
//   - only in a profile that has opened the IDE before (others never pay the memory; perf-budgets.json);
//   - some seconds after the start, and only while the window has nothing to draw (no reply streaming in);
//   - only when the person is elsewhere: the window is not in front and untouched for a few seconds, or
//     nobody has touched keyboard, mouse or wheel for a good while.
// If that moment never comes, the first click loads it, as before.
export const IDE_USED_KEY = 'autobot:ideUsed';

export function markIdeUsed(storage) {
  try { (storage || localStorage).setItem(IDE_USED_KEY, '1'); } catch (_) {}
}
export function ideWasUsed(storage) {
  try { return (storage || localStorage).getItem(IDE_USED_KEY) === '1'; } catch (_) { return false; }
}

/** Is this a moment for one long step? `quiet`: ms since the last input; `away`: the window is not in front. */
export function canPreloadNow({ quiet, away, idleLeft }, { awayQuietMs = 3000, frontQuietMs = 20000, minIdleMs = 20 } = {}) {
  return idleLeft >= minIdleMs && quiet >= (away ? awayQuietMs : frontQuietMs);
}

const INPUTS = ['keydown', 'input', 'pointerdown', 'pointermove', 'wheel'];

/** Calls `load` once, at such a moment. Returns a function that gives up. */
export function scheduleIdlePreload(load, { win = window, storage, startMs = 8000, retryMs = 2000, now = () => Date.now() } = {}) {
  if (!ideWasUsed(storage) || typeof win.requestIdleCallback !== 'function') return () => {};
  const doc = win.document;
  let last = now();
  let timer = null;
  let over = false;
  const touched = () => { last = now(); };
  const stop = () => {
    over = true;
    win.clearTimeout(timer);
    for (const t of INPUTS) win.removeEventListener(t, touched, true);
  };
  const look = () => {
    if (over) return;
    win.requestIdleCallback((deadline) => {
      if (over) return;
      const away = !!doc.hidden || !doc.hasFocus();
      if (canPreloadNow({ quiet: now() - last, away, idleLeft: deadline.timeRemaining() })) { stop(); load(); return; }
      timer = win.setTimeout(look, retryMs);
    });
  };
  for (const t of INPUTS) win.addEventListener(t, touched, { capture: true, passive: true });
  timer = win.setTimeout(look, startMs);
  return stop;
}
