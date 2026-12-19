// Owner, 2 Dec 21:54: the left sidebar can be dragged wider so chat titles are readable.
// 240: below it the Code / Terminal / Browser buttons and the Recents icons crowd (hand test 22:40).
export const SIDEBAR_MIN = 240;
export const SIDEBAR_MAX = 560;
export const SIDEBAR_DEFAULT = 256;
export const SIDEBAR_STEP = 16; // one arrow key press
export const SIDEBAR_BIG_STEP = 40; // with Shift
export function clampSidebar(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return SIDEBAR_DEFAULT;
  return Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(n)));
}

// Right-to-left (Arabic): the sidebar sits on the right and its edge on its left, so moving the
// edge left widens it (hunt 59 r4, item 6). `dir` is the document's direction, 'ltr' or 'rtl'.
const sideSign = (dir) => (String(dir || '').toLowerCase() === 'rtl' ? -1 : 1);

/**
 * The width after a key press on the focused sidebar edge, or null when the key does nothing.
 * Toward the content (Right in ltr, Left in rtl): 16 px wider (40 with Shift); Home: narrowest; End: widest.
 */
export function sidebarWidthForKey(current, key, shift = false, dir = 'ltr') {
  const cur = clampSidebar(current);
  const step = (shift ? SIDEBAR_BIG_STEP : SIDEBAR_STEP) * sideSign(dir);
  switch (key) {
    case 'ArrowLeft': return clampSidebar(cur - step);
    case 'ArrowRight': return clampSidebar(cur + step);
    case 'Home': return SIDEBAR_MIN;
    case 'End': return SIDEBAR_MAX;
    default: return null;
  }
}

/** The width while dragging: where the drag started plus how far the mouse moved. */
// A drag past the window's left edge (width 0 or below) stops at the narrowest width; only a
// value that is not a number falls back to where the drag started (5 Dec scripted round: a drag
// to x=0 jumped back to the 256 px default instead of 240).
export function sidebarWidthForDrag(startWidth, startX, x, dir = 'ltr') {
  const w = Number(startWidth) + (Number(x) - Number(startX)) * sideSign(dir);
  if (!Number.isFinite(w)) return clampSidebar(startWidth);
  return Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(w)));
}
