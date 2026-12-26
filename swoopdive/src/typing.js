'use strict';
/**
 * Letters stay in the window they were meant for.
 *
 * The helpers look before every stroke whether the letters still go where the first one went (`left`: stop, window, field) and say how many really went out (`sent`). This is what is made of
 * it: only those are counted. When a window has come up by itself, SwoopDive goes back to its own, reads what stands in the field, and types the rest from exactly there, never a letter twice.
 * When it was the person's hand, or the window cannot be reached again, it ends there and says how far it came. A password is never tried in another place.
 */
const SAID = { stop: 'stopped', window: 'another window came to the front', field: 'something else in that window took the keyboard' };

const MOST = 80; // letters that can be on their way at once
/** How many of the letters that were sent last do not stand in the field (whose program may have made quotes and spaces prettier)? They were on their way when the other window opened. -1: that cannot be told, and then the count of the helper holds. */
function missing(value, text) {
  if (typeof value !== 'string' || !value) return -1; const flat = (t) => t.replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/[“”„]/g, '"').replace(/[‘’]/g, "'"); const t = flat(text); const v = flat(value);
  if (v.includes(t)) return 0; const w = v.replace(/\n$/, '');
  for (let k = 1; k <= MOST && k < t.length; k++) { const head = t.slice(0, t.length - k); if (v === head || w === head || (head.length > 2 && (v.endsWith(head) || w.endsWith(head)))) return k; }
  return -1;
}

/**
 * @param {object} o
 * @param {object} o.native    the native layer: `type`, and `letGo`, which ends a text that is going on
 * @param {Function} o.halt    () => '' or why nothing more may be typed: stopped, or the person took over
 * @param {Function} o.reads   async () => what stands in the field now, letter for letter (`{ value }`), or in a field for passwords that was empty the number of its dots (`{ dots }`); null: nobody knows
 * @returns {Function} async (part) => `{ typed, why, via }`; the parts belong together and go to the same place, and an empty one at the end asks whether the last letters have arrived.
 *   `typed` can be less than nothing: letters of the part before turned out to have gone elsewhere
 */
function createTyping({ native, halt, reads = async () => null, sleep = (ms) => new Promise((f) => { setTimeout(f, ms); }), log = () => {} }) {
  let into = ''; let before = ''; // where the first letter went; what went out so far
  const send = async (x) => { const t = native.letGo ? setInterval(() => { if (halt()) native.letGo(); }, 20) : null; try { return await native.type(x); } finally { clearInterval(t); } };
  return async (x) => {
    let rest = String(x.text); let typed = 0; if (!rest && !into) return { typed, why: '' };
    for (let k = 0; ; k++) {
      const a = await send({ ...x, text: rest, ...(into ? { into } : {}) }).catch((e) => { if (x.text) throw e; return null; }); if (a && a.into && !into) into = a.into; // the question at the end spoils nothing
      if (!a || !a.left) { before += rest; return { typed: typed + rest.length, why: '', via: a && a.via }; }
      const n = Math.max(0, Math.min(rest.length, Number(a.sent) || 0)); typed += n; before += rest.slice(0, n); rest = rest.slice(n); const last = before.slice(-1); const stray = Math.min(before.length, Math.max(0, Number(a.stray) || 0));
      const behind = async () => { const f = await reads().catch(() => null); return !f ? stray : f.value === '' && stray === before.length ? stray : f.dots > 0 ? before.length - f.dots : missing(f.value, before); };
      const end = (why, off = stray) => ({ typed: typed - off, why: `${why}${a.left === 'window' && a.by && why === SAID.window ? ` (${String(a.by).slice(0, 80)})` : ''}`, left: a.left });
      if (a.left === 'stop') return end(halt() || SAID.stop); await sleep(80); if (halt()) return end(halt()); // a click of the person that brought the other window is told a moment after it
      log({ kind: 'typing_left', why: a.left, sent: typed, stray, of: String(x.text).length }); if (!rest && !stray && (a.stray === 0 || !x.text || /[\n\t]/.test(last))) return { typed, why: '' }; // it was whole when the other window came
      const over = async () => { const m = a.stray === undefined && !/[\n\t]/.test(last) ? await behind() : stray; return end(SAID[a.left] || SAID.window, m > 0 && m <= Math.min(MOST, before.length) ? m : stray); }; // a helper that does not know what arrived: the field does
      if (k >= 3 || !a.into || /[\n\t]/.test(last)) return over(); // after a Return the new window may be what was wanted: that is looked at first
      const b = await send({ ...x, text: '', into: a.into, back: true }); if (halt()) return end(halt()); if (b && b.left) return over();
      const gone = await behind(); if (halt()) return end(halt());
      if (gone < 0 && stray) return end(SAID[a.left] || SAID.window); // letters are missing, and the field does not say which
      if (gone > 0 && gone <= Math.min(MOST, before.length)) { rest = before.slice(-gone) + rest; before = before.slice(0, -gone); typed -= gone; }
      if (!rest) return { typed, why: '' };
    }
  };
}

module.exports = { createTyping, missing, SAID };
