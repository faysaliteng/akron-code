// Settings search opens a page; pages are long, so it also goes to the place on the page that holds the words.

/** The first element under `root` whose own text holds `query` (any case), or null. Works on plain nodes, no DOM calls. */
export function findMatch(root, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!root || q.length < 2) return null;
  const stack = [root];
  while (stack.length) {
    const el = stack.pop();
    const kids = Array.from(el.childNodes || []);
    if (kids.some((n) => n.nodeType === 3 && String(n.nodeValue || '').toLowerCase().includes(q))) return el;
    for (let i = kids.length - 1; i >= 0; i -= 1) if (kids[i].nodeType === 1) stack.push(kids[i]);
  }
  return null;
}

/** Scrolls to the match; a page whose cards load a moment later gets a second look. */
export function showMatch(getRoot, query, { delays = [80, 500], setTimer = setTimeout } = {}) {
  let done = false;
  for (const ms of delays) {
    setTimer(() => {
      if (done) return;
      const el = findMatch(getRoot(), query);
      if (!el || typeof el.scrollIntoView !== 'function') return;
      done = true;
      try { el.scrollIntoView({ block: 'center' }); } catch (_) {}
    }, ms);
  }
}
