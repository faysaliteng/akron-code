/**
 * What a paired phone gets of a saved chat. Nothing is left out without a word: a text that was cut says so, files that
 * stay on the computer are named, and the phone hears how many older messages there are.
 */
export const PHONE_MESSAGES = 40; // the newest ones
const TEXT_MAX = 20000; // a whole chat still has to fit one frame: electron/phone-link.js fitForPhone
const FILES_MAX = 8;

/** One message: { text, cut?, files? }. */
export function phoneMsg(m, text) {
  const all = String(text || ''); const out = { text: all };
  if (all.length > TEXT_MAX) { out.text = all.slice(0, TEXT_MAX).replace(/[\uD800-\uDBFF]$/, ''); out.cut = true; }
  const files = (Array.isArray(m && m.attachments) ? m.attachments : []).filter(Boolean);
  if (files.length) {
    out.files = files.slice(0, FILES_MAX).map((a) => String(a.name || (a.isImage ? 'picture' : 'file')).slice(0, 120));
    if (files.length > FILES_MAX) out.files.push(`${files.length - FILES_MAX} more`);
  }
  return out;
}

/** How many messages of the chat the phone does not get. */
export const olderThan = (count, shown = PHONE_MESSAGES) => Math.max(0, (Number(count) || 0) - shown);
