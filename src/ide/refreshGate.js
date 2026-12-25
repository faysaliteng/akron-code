// Reading the whole file tree and asking git is heavy (thousands of directory entries, several processes), and
// an agent at work writes files several times a second. One refresh per burst, never two at once, and none while
// the IDE is hidden: KeepAlive keeps it mounted behind the chat, where it made the chat stutter. What changed
// meanwhile is read once, when the IDE is shown again.
export function createRefreshGate({ run, isHidden = () => false, delayMs = 500, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let timer = null;
  let running = false;
  let again = false; // files changed while a refresh was running
  let missed = false; // files changed while hidden
  let stopped = false;
  const fire = async () => {
    timer = null;
    if (stopped) return;
    if (isHidden()) { missed = true; return; }
    running = true;
    try { await run(); } catch (_) {}
    running = false;
    if (again) { again = false; changed(); }
  };
  function changed() {
    if (stopped) return;
    if (isHidden()) { missed = true; return; }
    if (running) { again = true; return; }
    if (timer === null) timer = setTimer(fire, delayMs);
  }
  return {
    changed,
    /** The IDE is on screen again: catch up at once, when there is something to catch up with. */
    shown() {
      if (!missed || stopped) return;
      missed = false;
      if (running) { again = true; return; }
      if (timer !== null) clearTimer(timer);
      fire();
    },
    stop() { stopped = true; if (timer !== null) clearTimer(timer); timer = null; },
  };
}

/** Runs `fn` once the frame being built now is on screen (a hidden window draws none: then after `maxMs`). */
export function afterPaint(fn, { raf = globalThis.requestAnimationFrame, maxMs = 1000, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let done = false;
  let soon = null;
  const go = () => { if (done) return; done = true; clearTimer(late); clearTimer(soon); fn(); };
  const late = setTimer(go, maxMs);
  if (raf) raf(() => { if (!done) soon = setTimer(go, 0); });
  return () => { done = true; clearTimer(late); clearTimer(soon); };
}
