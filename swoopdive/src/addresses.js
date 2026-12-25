'use strict';
/**
 * An email address goes into a field only when it comes from somewhere: from the user, from the memory, or from the screen of this job. An AI may know another one, for example that of
 * the account it runs on; it is not for it to give that away, nor to make one up.
 *
 * And a card number goes in the way the user gave it: when digits were lost or added on the way (a misheard one), the AI does not put it right by itself, it asks for it once more.
 */
const MAIL = /[\p{L}\p{N}._%+'-]+@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu; const low = (t) => String(t || '').normalize('NFKC').toLowerCase(); const mails = (t) => low(t).match(MAIL) || [];
const RUN = /\p{Nd}(?:[\s.\u2013-]?\p{Nd}){11,27}/gu; const digit = (c) => { let n = c.codePointAt(0); let k = 0; while (k < 9 && /\p{Nd}/u.test(String.fromCodePoint(n - 1))) { n--; k++; } return k; };
const plain = (t) => String(t || '').normalize('NFKC').replace(/[^\x00-\x7f]/g, (c) => (/\p{Nd}/u.test(c) ? digit(c) : c)); const runs = (t) => (plain(t).match(RUN) || []).map((r) => r.replace(/\D/g, ''));
const luhn = (d) => [...d].reverse().reduce((n, c, i) => { const x = Number(c) * (i % 2 ? 2 : 1); return n + (x > 9 ? x - 9 : x); }, 0) % 10 === 0;
/** Is `card` one of these numbers, but with digits lost or added? Three or more digits behind it are its date and its code. */
const bent = (card, given) => { const like = given.filter((r) => r.slice(0, 6) === card.slice(0, 6) || r.slice(-6) === card.slice(-6)); return like.length > 0 && !like.some((r) => r === card || (r.startsWith(card) && r.length - card.length > 2)); };
const covered = (t) => String(t || '').replace(RUN, (m) => `\u2026${plain(m).replace(/\D/g, '').slice(-4)}`);
function strange() {
  const numbers = new Set();
  const user = new Set(); const seen = new Set(); const held = new Set(); const fill = (set, list) => { for (const x of list.flat(3)) for (const m of mails(x)) set.add(m); };
  // "asha at haat dot example": said aloud or written so, it is theirs all the same
  const bare = []; const loose = (t) => low(t).replace(/\s*(?:\(at\)|\[at\]|\bat\b|एट|অ্যাট|@)\s*/gu, '@').replace(/\s*(?:\bdot\b|\bpunkt\b|\bpunto\b|\bpoint\b|डॉट|ডট|\.)\s*/gu, '.').replace(/[\s-]+/g, '');
  return {
    said(list) { const l = [list].flat(3).filter(Boolean); fill(user, l); for (const x of l) for (const n of runs(x)) numbers.add(n); bare.push(...l.map(loose)); },
    shown(...list) { for (const m of list.flatMap(mails)) if (!held.has(m)) seen.add(m); },
    why(step) {
      if (!step || !['type', 'fill'].includes(step.action)) return ''; const card = plain(step.text).replace(/[\s.\u2013-]/g, '');
      if (/^\d{13,19}$/.test(card) && luhn(card) && bent(card, [...numbers])) return 'the card number the user gave you has another number of digits than this one: do not put it right by yourself. Ask the user for the whole number once more';
      if (step.given) return ''; const odd = mails(step.text).find((m) => !user.has(m) && !seen.has(m) && !bare.some((b) => b.includes(m.replace(/-/g, '')))); if (!odd) return ''; held.add(odd);
      return 'the user has not given you this email address, and it does not stand on the screen. If you need one, ask the user which one to take';
    },
  };
}
module.exports = { covered, strange };
