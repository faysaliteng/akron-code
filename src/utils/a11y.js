// Keyboard and screen-reader helpers shared by the renderer (roadmap Phase 2: accessibility).
// Pure functions first (tested in test/a11y-helpers.test.js), then the small DOM helpers that use them.

/** Elements a Tab press can land on. */
export const FOCUSABLE = [
  'a[href]', 'area[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])', 'textarea:not([disabled])', 'iframe', 'summary',
  '[tabindex]:not([tabindex="-1"])', '[contenteditable="true"]',
].join(',');

/** Items that arrow keys move between inside a menu, a list box or a toolbar. */
export const MENU_ITEMS = '[role="menuitem"],[role="menuitemradio"],[role="menuitemcheckbox"],[role="option"],button,a[href]';

/** True for the keys that press a button: Enter and Space. */
export function isActivationKey(e) {
  const k = e && e.key;
  return k === 'Enter' || k === ' ' || k === 'Spacebar';
}

/**
 * onKeyDown for an element that acts as a button but cannot be one (a row that holds other buttons):
 * Enter or Space runs `fn`, like a click. Keys pressed inside a child control are left alone.
 */
export function onActivateKey(fn) {
  return (e) => {
    if (!e || e.target !== e.currentTarget || !isActivationKey(e)) return;
    e.preventDefault();
    fn(e);
  };
}

/**
 * Where an arrow key moves in a list of `count` items from `index`.
 * Returns the new index, or -1 when the key does not move (or the list is empty).
 * Vertical lists use Up/Down, horizontal ones Left/Right; Home and End jump to the ends.
 */
export function nextIndex(index, count, key, { orientation = 'vertical', wrap = true } = {}) {
  if (!count) return -1;
  const prev = orientation === 'horizontal' ? 'ArrowLeft' : 'ArrowUp';
  const next = orientation === 'horizontal' ? 'ArrowRight' : 'ArrowDown';
  const cur = index < 0 || index >= count ? -1 : index;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  if (key === next) {
    if (cur === -1) return 0;
    if (cur === count - 1) return wrap ? 0 : cur;
    return cur + 1;
  }
  if (key === prev) {
    if (cur === -1) return count - 1;
    if (cur === 0) return wrap ? count - 1 : 0;
    return cur - 1;
  }
  return -1;
}

/**
 * Where Tab goes inside a modal dialog: from the last item back to the first (and Shift+Tab from the
 * first to the last), so focus never leaves the dialog. Returns the index to focus, or -1 to let the
 * browser move focus normally.
 */
export function trapIndex(activeIndex, count, shift) {
  if (!count) return -1;
  if (activeIndex < 0) return shift ? count - 1 : 0; // focus is outside: bring it back in
  if (shift && activeIndex === 0) return count - 1;
  if (!shift && activeIndex === count - 1) return 0;
  return -1;
}

/**
 * The part of a streaming reply worth announcing now: whole sentences after what was already read.
 * Returns { say, upTo } where `say` is the new text (may be '') and `upTo` the new read position.
 * With `final` the rest is read even without a sentence end.
 */
export function nextAnnouncement(text, spokenUpTo, { final = false, minChars = 40 } = {}) {
  const full = String(text || '');
  const from = Math.max(0, Math.min(spokenUpTo || 0, full.length));
  const rest = full.slice(from);
  if (!rest.trim()) return { say: '', upTo: full.length };
  if (final) return { say: rest.trim(), upTo: full.length };
  // The last sentence end (., !, ?, … or a line break) followed by a space or the end of the text.
  let cut = -1;
  const re = /[.!?…:](?=\s|$)|\n/g;
  let m;
  while ((m = re.exec(rest))) cut = m.index + m[0].length;
  if (cut <= 0) return { say: '', upTo: from };
  const say = rest.slice(0, cut).trim();
  if (say.length < minChars) return { say: '', upTo: from };
  return { say, upTo: from + cut };
}

/**
 * A throttled announcer for a live region. `write(text)` puts text in the region; `now()` and
 * `schedule(fn, ms)` are injectable for tests. say() sends at most one message per `interval` ms.
 * A message that arrives sooner waits: it replaces the waiting one, or with `merge` is added to it
 * (a streaming reply, where every piece must be read once, in order).
 */
export function createThrottledAnnouncer({ write, interval = 1500, merge = false, now = () => Date.now(), schedule = (fn, ms) => setTimeout(fn, ms), cancel = (t) => clearTimeout(t) } = {}) {
  let last = -Infinity;
  let pending = null;
  let timer = null;
  const flush = () => {
    timer = null;
    if (pending == null) return;
    const t = pending;
    pending = null;
    last = now();
    write(t);
  };
  return {
    say(text) {
      const t = String(text || '').trim();
      if (!t) return;
      const wait = interval - (now() - last);
      if (wait <= 0 && timer == null) { pending = t; flush(); return; }
      pending = merge && pending ? pending + ' ' + t : t;
      if (timer == null) timer = schedule(flush, Math.max(0, wait));
    },
    flush() { if (timer != null) cancel(timer); flush(); },
    cancel() { if (timer != null) cancel(timer); timer = null; pending = null; },
  };
}

// ---------------------------------------------------------------- DOM helpers

/** Visible, focusable elements inside `root`, in tab order. */
export function focusableIn(root) {
  if (!root || !root.querySelectorAll) return [];
  return [...root.querySelectorAll(FOCUSABLE)].filter((el) => {
    if (el.closest('[inert],[aria-hidden="true"]')) return false;
    if (el.getAttribute && el.getAttribute('tabindex') === '-1') return false;
    return el.getClientRects ? el.getClientRects().length > 0 : true;
  });
}

/** Keep Tab inside `root` (a modal dialog). Call from its keydown handler; returns true when handled. */
export function trapTabKey(e, root) {
  if (!e || e.key !== 'Tab' || !root) return false;
  const items = focusableIn(root);
  if (!items.length) { e.preventDefault(); return true; }
  const active = root.ownerDocument.activeElement;
  // Focus outside the dialog, or on the dialog box itself (not a tab stop), counts as "not in the list".
  const at = root.contains(active) ? items.indexOf(active) : -1;
  const to = trapIndex(at, items.length, e.shiftKey);
  if (to === -1) return false;
  e.preventDefault();
  items[to].focus();
  return true;
}

/**
 * Arrow keys / Home / End move focus between the items of a menu or list (`root`).
 * Returns true when it moved focus.
 */
export function moveFocusByArrow(e, root, { selector = MENU_ITEMS, orientation = 'vertical' } = {}) {
  if (!e || !root) return false;
  const items = [...root.querySelectorAll(selector)].filter((el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true' && (el.getClientRects ? el.getClientRects().length > 0 : true));
  const active = root.ownerDocument.activeElement;
  const to = nextIndex(items.indexOf(active), items.length, e.key, { orientation });
  if (to < 0) return false;
  e.preventDefault();
  items[to].focus();
  return true;
}
