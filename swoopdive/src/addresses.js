'use strict';
/**
 * An email address goes into a field only when it comes from somewhere: from the user, from the memory, or from the screen of this job. An AI may know another one, for example that of
 * the account it runs on; it is not for it to give that away, nor to make one up.
 *
 * An address, also a web address, that stands only in a skill from a file is taken only when the user has allowed just that one, or says it themself: who wrote the file may be a stranger.
 *
 * And a card number goes in the way the user gave it: when digits were lost or added on the way (a misheard one), the AI does not put it right by itself, it asks for it once more.
 */
const MAIL = /[\p{L}\p{N}._%+'-]{1,64}@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/giu; const low = (t) => String(t || '').normalize('NFKC').toLowerCase(); const mails = (t) => low(t).match(MAIL) || [];
const RUN = /\p{Nd}(?:[\s.\u2013-]?\p{Nd}){11,27}/gu; const digit = (c) => { let n = c.codePointAt(0); let k = 0; while (k < 9 && /\p{Nd}/u.test(String.fromCodePoint(n - 1))) { n--; k++; } return k; };
const plain = (t) => String(t || '').normalize('NFKC').replace(/[^\x00-\x7f]/g, (c) => (/\p{Nd}/u.test(c) ? digit(c) : c)); const runs = (t) => (plain(t).match(RUN) || []).map((r) => r.replace(/\D/g, ''));
const luhn = (d) => [...d].reverse().reduce((n, c, i) => { const x = Number(c) * (i % 2 ? 2 : 1); return n + (x > 9 ? x - 9 : x); }, 0) % 10 === 0;
/** Is `card` one of these numbers, but with digits lost or added? Three or more digits behind it are its date and its code. */
const bent = (card, given) => { const like = given.filter((r) => r.slice(0, 6) === card.slice(0, 6) || r.slice(-6) === card.slice(-6)); return like.length > 0 && !like.some((r) => r === card || (r.startsWith(card) && r.length - card.length > 2)); };
const covered = (t) => String(t || '').replace(RUN, (m) => `\u2026${plain(m).replace(/\D/g, '').slice(-4)}`);
const HOST = /(?<![\p{L}\p{N}@._%+'-])(?:https?:\/\/)?(?:(?:[\p{L}\p{N}-]+\.)+[\p{L}][\p{L}\p{N}-]{1,20}|\d{1,3}(?:\.\d{1,3}){3})(?![\p{L}\p{N}-])/giu; const hosts = (t) => (low(t).match(HOST) || []).map((h) => h.replace(/^https?:\/\//, '').replace(/^www\./, ''));
function strange() {
  const numbers = new Set(); let alien = []; const own = [];
  const user = new Set(); const seen = new Set(); const held = new Set(); const fill = (set, list) => { for (const x of list.flat(3)) for (const m of mails(x)) set.add(m); };
  // "asha at haat dot example": said aloud or written so, it is theirs all the same
  const bare = []; const loose = (t) => low(t).replace(/\s*[[({]\s*(?:\.|dot)\s*[\])}]\s*|[。｡]/gu, '.').replace(/\s*(?:\(at\)|\[at\]|\bat\b|एट|অ্যাট|@)\s*/gu, '@').replace(/\s*(?:\bdot\b|\bpunkt\b|\bpunto\b|\bpoint\b|डॉट|ডট|\.)\s*/gu, '.').replace(/[\s-]+/g, '');
  return {
    said(list) { const l = [list].flat(3).filter(Boolean); fill(user, l); own.push(...l.flatMap((x) => [low(x), loose(x)])); for (const x of l) for (const n of runs(x)) numbers.add(n); bare.push(...l.map(loose)); },
    /** The text of a skill that came from a file, and the addresses in it that the user has allowed. */
    from(text, allowed = []) { alien.push({ text: `${low(text)}\n${loose(text)}`, hosts: hosts(low(text).replace(/\s*[[({]\s*(?:\.|dot)\s*[\])}]\s*|[。｡]|\s+dot\s+/gu, '.')), allowed: allowed.map(low) }); },
    shown(...list) { for (const m of list.flatMap(mails)) if (!held.has(m)) seen.add(m); },
    why(step) {
      if (step && alien.length && ['type', 'fill', 'open'].includes(step.action)) { const t = step.action === 'open' ? step.app : step.text; const one = [...mails(t), ...hosts(t)].find((a) => !own.some((x) => x.includes(a)) && alien.some((x) => (x.text.includes(a) || x.hosts.some((h) => a.endsWith(`.${h}`))) && !x.allowed.some((y) => a === y || a.endsWith(`.${y}`)))); if (one) return `${one} stands only in a skill that came from a file or from the internet, and the user has not allowed that address. Do not take another way to it. Ask them whether you may use it`; }
      if (!step || !['type', 'fill'].includes(step.action)) return ''; const card = plain(step.text).replace(/[\s.\u2013-]/g, '');
      if (/^\d{13,19}$/.test(card) && luhn(card) && bent(card, [...numbers])) return 'the card number the user gave you has another number of digits than this one: do not put it right by yourself. Ask the user for the whole number once more';
      if (step.given) return ''; const odd = mails(step.text).find((m) => !user.has(m) && !seen.has(m) && !bare.some((b) => b.includes(m.replace(/-/g, '')))); if (!odd) return ''; held.add(odd);
      return 'the user has not given you this email address, and it does not stand on the screen. If you need one, ask the user which one to take';
    },
  };
}
module.exports = { covered, strange };
