// Somebody types: what can wait, waits. (Earlier messages of a long chat came in while letters were written beside it, and on a
// slow computer a letter then took up to 1.6 seconds; measured on 28 Dec 2026.)
let last = -Infinity;
if (typeof window !== 'undefined' && window.addEventListener) window.addEventListener('keydown', () => { last = performance.now(); }, { capture: true, passive: true });

/** Was a key pressed less than `ms` ago? */
export const typing = (ms = 500) => performance.now() - last < ms;
