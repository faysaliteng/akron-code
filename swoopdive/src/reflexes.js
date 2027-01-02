'use strict';
/**
 * What the hands have learned to do by themselves. The AI makes a line ready (when … always: …), and it goes off without the AI when its moment comes. Which
 * of these lines went off right is counted here, and at the end of the job they are kept word for word (memory.js), so that they stand there at the
 * next job of that kind before its first moment comes. What went wrong more often than right is not kept, nor what never went off.
 */
const plain = (t) => String(t || '').toLowerCase().replace(/["“”„'‘’«»]/g, ' ').replace(/[^\p{L}\p{M}\p{N}.:-]+/gu, ' ').replace(/\s+/g, ' ').trim();
const IS = /^\s*when\b.{1,240}:\s*\S/i;

function createReflexes() {
  const lines = new Map(); // the line as it was written → how often it went off right, and how often not
  return {
    /** The lines of an answer, as they stood in it. */
    wrote(from) { for (const l of new Set((from || []).map((x) => String(x || '').trim()))) if (IS.test(l) && !lines.has(l)) lines.set(l, { right: 0, wrong: 0 }); },
    /** A line of which it is known which one it was: one that waits for a word, a tune, a snap. */
    count(line, ok) { const n = lines.get(String(line || '').trim()); if (n) n[ok ? 'right' : 'wrong']++; },
    /** What went off by itself: [{ what, at, ok }]. `at` is the word, the place or the sight that set it off. The newest line that names it did it. */
    went(list) {
      for (const x of list || []) {
        const at = plain(x.at); if (!at) continue; const l = [...lines.keys()].reverse().find((k) => ` ${plain(k.slice(0, k.indexOf(':', 4) + 1)).replace(/:/g, ' ')} `.includes(` ${at.replace(/:/g, ' ').trim()} `));
        if (l) lines.get(l)[x.ok ? 'right' : 'wrong']++;
      }
    },
    /** Those worth keeping, in the order they were written. */
    right: () => [...lines].filter(([, n]) => n.right > n.wrong).map(([l]) => l),
  };
}

/** Told at the start of a job like one before. */
const readyBefore = (r) => `(You have done a job like this one before${r.times > 1 ? `, ${r.times} times` : ''}. These lines you had made ready then, and they went off right by themselves:\n${r.lines.join('\n')}\nWrite those that fit once more, with your first answer and before anything begins, so that the first moment is caught already. Where a line has a place in it, look first whether the same thing stands there now. Then add what is still missing.)`;

module.exports = { createReflexes, readyBefore };
