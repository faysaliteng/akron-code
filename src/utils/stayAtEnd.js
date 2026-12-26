// The chat keeps its end when its box changes size (test in the real app, 25 Dec 2026: after a SwoopDive job the window went
// from narrow back to full size, and the last line of the answer lay behind the message box). Somebody who scrolled up stays there.
const NEAR = 140; // the same distance as "scrolled away" in the chat

/** Watches the scrolling box `el`; returns the function that ends it. */
export function stayAtEnd(el, { Observer = typeof ResizeObserver === 'undefined' ? null : ResizeObserver, later = setTimeout, notLater = clearTimeout } = {}) {
  if (!el || !Observer) return () => {};
  const near = () => el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR;
  let atEnd = near(); let was = ''; let timer = null;
  // A scroll that comes with a change of size is the browser's, not the reader's: the box is judged only at the size it had.
  const size = () => `${el.clientWidth}x${el.clientHeight}`;
  const scrolled = () => { if (size() === was) atEnd = near(); };
  const toEnd = () => { if (atEnd) el.scrollTop = el.scrollHeight; };
  const changed = () => {
    const now = size(); if (now === was) return; const first = !was || /^0x|x0$/.test(was); was = now;
    if (first || !el.clientHeight) { atEnd = near(); return; } // drawn for the first time, or shown again: where it opens is decided elsewhere
    toEnd(); notLater(timer); timer = later(toEnd, 250); // and once more when the lines have found their places
  };
  el.addEventListener('scroll', scrolled, { passive: true }); const ro = new Observer(changed); ro.observe(el);
  return () => { notLater(timer); el.removeEventListener('scroll', scrolled); ro.disconnect(); };
}
