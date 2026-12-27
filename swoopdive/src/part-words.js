'use strict';
/**
 * Where words stand in one piece of the screen, out of what the system's own reader found there (Windows has one, see `read` in tiny/src/windows.rs). It gives each line as its words with their places; what is looked for may
 * go over several of them. Any case, accents do not count, and never inside a longer word, as the Mac's helper does it.
 */
const plain = (s) => String(s || '').normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
const inWord = (c) => !!c && /[\p{L}\p{N}]/u.test(c); const spaced = (s) => /[\p{L}\p{N}]/u.test(s) && !/[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/.test(s);
/** @param {{ words: { t: string, x: number, y: number, w: number, h: number }[] }[]} lines @param {string} find → [{ x, y, w, h }], from the top down */
function places(lines, find) {
  const f = plain(find).trim().replace(/\s+/g, spaced(find) ? ' ' : ''); const got = []; if (!f) return got;
  for (const l of lines || []) {
    let s = ''; const from = []; for (const w of l.words || []) { if (s && spaced(find)) s += ' '; from.push(s.length); s += plain(w.t).replace(/\s+/g, ''); }
    for (let i = s.indexOf(f); i >= 0; i = s.indexOf(f, i + 1)) {
      const end = i + f.length; if (spaced(find) && ((inWord(s[i - 1]) && inWord(f[0])) || (inWord(s[end]) && inWord(f[f.length - 1])))) continue;
      const mine = l.words.filter((w, k) => from[k] < end && from[k] + plain(w.t).replace(/\s+/g, '').length > i); if (!mine.length) continue; const x = Math.min(...mine.map((w) => w.x)); const y = Math.min(...mine.map((w) => w.y));
      got.push({ x, y, w: Math.max(...mine.map((w) => w.x + w.w)) - x, h: Math.max(...mine.map((w) => w.y + w.h)) - y });
    }
  }
  return got.sort((a, b) => a.y - b.y || a.x - b.x);
}
module.exports = { places };
