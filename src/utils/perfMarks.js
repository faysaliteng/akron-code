// Roadmap Phase 2 (performance budgets): one performance mark, 'akron:first-meaningful-paint', set
// when the app's root first shows real content (not the empty #root while the sign-in check runs),
// after that frame is drawn. electron/perf-probe.js reads it; nothing else depends on it. Costs one
// MutationObserver that disconnects itself at the first content.
export const FIRST_PAINT_MARK = 'akron:first-meaningful-paint';

/** True when the root holds something a person would see: text, or an image / icon. No layout is forced. */
export function hasMeaningfulContent(root) {
  if (!root || !root.firstElementChild) return false;
  if (String(root.textContent || '').trim().length > 0) return true;
  return Boolean(root.querySelector && root.querySelector('svg, img, canvas'));
}

export function markFirstMeaningfulPaint(root = typeof document !== 'undefined' ? document.getElementById('root') : null) {
  if (!root || typeof performance === 'undefined' || typeof performance.mark !== 'function') return;
  let done = false;
  const mark = () => {
    if (done) return;
    done = true;
    // Two frames: the first runs before the paint of this content, the second after it.
    requestAnimationFrame(() => requestAnimationFrame(() => { try { performance.mark(FIRST_PAINT_MARK); } catch (_) {} }));
  };
  if (hasMeaningfulContent(root)) { mark(); return; }
  const mo = new MutationObserver(() => { if (hasMeaningfulContent(root)) { mo.disconnect(); mark(); } });
  mo.observe(root, { childList: true, subtree: true, characterData: true });
}
