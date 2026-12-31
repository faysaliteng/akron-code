'use strict';
/**
 * A part that writes sign by sign can fall into a circle and write one thing without an end: `etu, "a" "a" "a" "a" …` instead of a Bengali sentence (seen on Linux, 31 Dec 2026). The one to four words that
 * stand there at least five times in a row, or ''. People do say "no no no no no": whether it was that only a second hearing tells.
 */
function circles(text) {
  const w = String(text || '').toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []; for (let k = 1; k <= 4; k++) for (let i = 0, run = 0; i + k < w.length; i++) { run = w[i] === w[i + k] ? run + 1 : 0; if (run >= 4 * k) return w.slice(i, i + k).join(' '); } return '';
}
/** What counts of two or three hearings of the same sound, the first of which went in circles: the first one that does not; else what was heard twice alike, if it is made of words; else nothing. */
function outOf(heard) { const free = heard.find((t) => t && !circles(t)); if (free) return free; const bare = (t) => (String(t).toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []).join(' '); const twice = heard.find((t, i) => t && heard.some((o, j) => j > i && bare(o) === bare(t))); return twice && circles(twice).split(' ').some((x) => [...x].length > 1) ? twice : ''; }

module.exports = { circles, outOf };
