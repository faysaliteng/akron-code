/**
 * An old message comes back into the message box to be changed. What was being written there is not lost: the browser's own
 * undo brings it back, so the text goes in the way typing does. Says whether something of the person's was replaced.
 */
export function putInBox(box, text, doc = typeof document === 'undefined' ? null : document) {
  if (!box) return false;
  const next = String(text || ''); const before = String(box.value || '');
  box.focus();
  if (before === next) return false;
  box.select();
  // Typed in, every line of a long message would be an event of its own: the page hears of the whole once, at the end.
  const hush = (e) => { if (e.target === box) e.stopImmediatePropagation(); };
  let typed = false;
  if (doc) {
    doc.addEventListener('input', hush, true);
    try { typed = doc.execCommand(next ? 'insertText' : 'delete', false, next || undefined) && box.value === next; } catch (_) { typed = false; }
    doc.removeEventListener('input', hush, true);
  }
  if (!typed) box.value = next;
  box.dispatchEvent(new Event('input', { bubbles: true }));
  return typed && !!before.trim();
}
