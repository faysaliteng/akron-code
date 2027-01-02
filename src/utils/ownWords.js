/**
 * Whose words stand in the message box? What the person types, pastes or dictates there is theirs. A text that the app puts
 * there is not, also when they change a word of it: an old command's text, the summary for a hand-off, a suggestion, the
 * text of a link. The app still sends it to the person's own model; but only the person's own words may go to Akron's
 * server (electron/user-words.js). So every place that fills the box says so: `box.value = appText(text)`.
 */
const LAST = 12; // so many of the newest texts are remembered, in this window only
const put = [];
const plain = (text) => String(text || '').replace(/\s+/g, ' ').trim();
/** So many signs in a row are no accident. Scripts that write a word with one or two signs need fewer. */
const span = (text) => (/[\u0e00-\u0e7f\u2e80-\u9fff\uac00-\ud7af]/.test(text) ? 10 : 24);

/** Remembers a text that the app puts into the message box, and hands it back. */
export function appText(text) {
  const p = plain(text);
  const at = put.indexOf(p);
  if (at >= 0) put.splice(at, 1);
  if (p) put.push(p);
  if (put.length > LAST) put.shift();
  return text;
}

/** Whether a message holds a piece of a text that the app has put into the box. */
export function holdsAppText(text) {
  const t = plain(text);
  if (!t) return false;
  const n = span(t);
  const pieces = new Set();
  for (let i = 0; i + n <= t.length; i += 1) pieces.add(t.slice(i, i + n));
  return put.some((p) => {
    if (p.length <= n) return t.includes(p);
    for (let i = 0; i + n <= p.length; i += 1) if (pieces.has(p.slice(i, i + n))) return true;
    return false;
  });
}
