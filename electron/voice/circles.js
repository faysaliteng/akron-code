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

/** Asked for no language, the model says first which one it hears, and its engine takes that away. Not always: on Windows, on Linux and on Intel Macs "language German. Schreib bitte …" came out as if somebody had said it
 * (1 January 2027). { name, text } of such a hearing, or null. What a person says begins with a capital: "Language German." stays. */
function labelled(text) { const m = /^\s*language ([A-Z][a-z]+)(?![\p{L}\p{M}\p{N}'’-])[\s.,:;।。，、]*/u.exec(String(text || '')); return m ? { name: m[1], text: text.slice(m[0].length) } : null; }

module.exports = { circles, outOf, labelled };
