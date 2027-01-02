'use strict';
/**
 * Is it the user who speaks? Their voice is learned once, as a row of numbers (`mine`), and `who` makes such a row of any piece of sound. Called by name, a sentence passes
 * when it is about as alike as one person's sentences are. Without the name more is asked for, measured by how alike the user themself usually is: in a family voices are alike.
 * And where two people speak in one sentence, only the user's part of it is written down.
 */
const LIKE = 0.36; // how alike two voices are at least when it is one person (measured with 21 readers: of short calls one in a hundred of the own is missed, one or two in a hundred of others get through)
const UNDER = 0.3; const MOST = 0.64; // without the name: no further than this below what is usual for them, and never more than this is asked for (eight computer voices, 336 sentences of others: 5 get in, and 90 with LIKE; of the own none is missed but short ones in loud noise)
const UNKNOWN = 0.5; // the same, as long as it is not known what is usual for them
const SHORT = 0.06; // a short sentence tells less about a voice, also about their own
const PIECE = 1; const STEP = 0.5; // seconds: so long a piece tells whose voice it is, and so often one begins
const APART = 0.28; // a piece so much less alike than the best ones of the same sentence was said by somebody else

function createOwnVoice({ rate = 16000, who = null } = {}) {
  let mine = null; let usual = null; const n = Math.round(PIECE * rate); const step = Math.round(STEP * rate);
  const alike = (v) => (v && mine && v.length === mine.length ? v.reduce((s, x, i) => s + x * mine[i], 0) : null);
  const row = (samples) => { try { return who && samples.length > 0.3 * rate ? who(samples) : null; } catch (_) { return null; } };
  const bar = (short = false) => Math.max(LIKE, (usual == null ? UNKNOWN : Math.min(MOST, usual - UNDER)) - (short ? SHORT : 0));
  return {
    /** The voice it answers to, or null for everybody. */
    set(v, as = 0) { mine = v; usual = as > 0 && as <= 1 ? as : null; }, known: () => !!mine, bar, // `as`: how alike the sentences were by which it was learned
    /** v: the row of a sentence. `named`: it called the name; `short`: less than a second and a half was said. */
    is(v, named = false, short = false) { if (!mine) return true; const a = alike(v); if (a == null) return false; if (named && a >= LIKE) usual = usual == null ? a : usual * 0.8 + a * 0.2; return a >= (named ? LIKE : bar(short)); },
    /**
     * What of a sentence somebody else said: [[from, to]] in samples. `seen` keeps what was worked out for pieces that were looked at before (key: where they begin, `base` + place).
     * What even one piece of the user covers is theirs: rather a word too much than one of theirs lost.
     */
    others(samples, seen = new Map(), base = 0) {
      if (!mine || !who || samples.length < 2 * n) return [];
      const l = []; for (let i = (step - (base % step)) % step; i + n <= samples.length; i += step) { const k = base + i; if (!seen.has(k)) { let e = 0; for (let p = i; p < i + n; p += 7) e += samples[p] * samples[p]; seen.set(k, e / (n / 7) < 1e-6 ? null : alike(row(samples.subarray(i, i + n)))); } l.push([i, seen.get(k)]); }
      const a = l.map((x) => x[1]).filter((x) => x != null).sort((x, y) => y - x); if (a.length < 2) return [];
      const best = a[Math.floor(a.length / 5)]; if (best < bar()) return []; const least = Math.min(MOST, best - APART); const out = [];
      const kept = new Uint8Array(Math.ceil(samples.length / step) + 3); const strange = new Uint8Array(kept.length);
      for (const [i, x] of l) { const c = Math.floor(i / step); for (let k = 0; k * step < n; k++) (x != null && x >= least ? kept : x != null ? strange : [])[c + k] = 1; }
      for (let c = 0; c < kept.length; c++) if (strange[c] && !kept[c]) { const from = c * step; const to = Math.min(samples.length, from + step); if (from >= samples.length) break; if (out.length && out[out.length - 1][1] === from) out[out.length - 1][1] = to; else out.push([from, to]); }
      return out;
    },
  };
}
module.exports = { createOwnVoice, LIKE };
