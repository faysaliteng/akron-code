'use strict';
/**
 * What is made of sounds that are no words: a beat, and a tune that was heard before. All of it is reckoned here, no AI is asked in between.
 * A tune is told by its steps and its rhythm, not by how high or how fast it is played: another instrument, another key and another speed are still the same tune.
 */
const mid = (l) => { const s = [...l].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

/** The beat of what was heard last: { ms: from one beat to the next, next(t): the first beat after t, sure: 0 to 1 } or null. `at`: when each sound began, in ms. */
function beatOf(at, { least = 300, most = 1100 } = {}) {
  const l = at.slice(-24); if (l.length < 4) return null; let best = null;
  for (let ms = least; ms <= most; ms += 2) { // the beat on whose lines the most sounds lie; of two that fit alike the one of a middle speed
    let x = 0; let y = 0; for (const t of l) { const a = (2 * Math.PI * t) / ms; x += Math.cos(a); y += Math.sin(a); } const fit = Math.hypot(x, y) / l.length; const gaps = l.slice(1).map((t, i) => (t - l[i]) / ms); const on = gaps.filter((g) => g > 0.75 && Math.abs(g - Math.round(g)) < 0.12).length / gaps.length; const s = fit * 0.7 + on * 0.3 - Math.abs(Math.log2(ms / 550)) * 0.04;
    if (!best || s > best.s) best = { s, ms, phase: (Math.atan2(y, x) / (2 * Math.PI)) * ms, fit };
  }
  if (!best || best.fit < 0.8) return null; const { ms, phase, fit } = best; return { ms, sure: Math.round(fit * 100) / 100, next: (t) => t + ((((phase - t) % ms) + ms) % ms || ms) };
}

/** How little two rows of tones are alike, as a tune: 0 is the same. Steps in half steps, lengths as parts of their middle. */
function apart(a, b) {
  const n = Math.min(a.length, b.length); if (n < 3) return Infinity; const tone = mid(a.slice(0, n).map((x, i) => x.tone - b[i].tone)); let steps = 0; for (let i = 0; i < n; i++) steps += Math.min(4, Math.abs(a[i].tone - b[i].tone - tone));
  const long = (l) => { const g = l.slice(1, n).map((x, i) => x.at - l[i].at); const m = g.reduce((p, q) => p + q, 0) / g.length || 1; return g.map((x) => x / m); }; const [g, h] = [long(a), long(b)]; let beat = 0; for (let i = 0; i < g.length; i++) beat += Math.min(1, Math.abs(Math.log2(Math.max(0.05, g[i]) / Math.max(0.05, h[i])))); return steps / n + (beat / g.length) * 0.9;
}
/** Does the end of what was heard sound like one of the tunes? One tone too many or too few in between is forgiven when enough of them are there. { name, off, notes } or null; `clear`: how much better than the next one it has to be. */
function tuneIn(heard, tunes, { least = 4, off = 0.55, clear = 0.25 } = {}) {
  const tones = heard.filter((x) => x.tone != null); const all = [];
  for (const [name, t] of Object.entries(tunes)) {
    const own = t.filter((x) => x.tone != null); if (own.length < 3) continue; let best = Infinity; let n = 0;
    for (let k = Math.min(own.length, tones.length); k >= Math.min(own.length, least); k--) { const end = tones.slice(-k); const d = apart(end, own.slice(0, k)); if (d < best - 0.02) { best = d; n = k; } if (k > 5) for (let skip = 1; skip < k - 1; skip++) { const e = apart(end.filter((_, i) => i !== skip), own.slice(0, k - 1)) + 0.12; if (e < best - 0.02) { best = e; n = k; } } }
    all.push({ name, off: Math.round(best * 100) / 100, notes: n });
  }
  all.sort((a, b) => a.off - b.off); const [one, two] = all; return one && one.off <= off && (!two || two.off - one.off >= clear) ? one : null;
}
/** Do the last tones that were heard make this tune, tone for tone? Another key and another speed are the same; one other tone is another tune. A tune without times is told by its steps alone. */
function same(heard, own, { off = 0.45, beat = 0.75 } = {}) {
  const n = own.length; const a = heard.filter((x) => x.tone != null).slice(-n); if (n < 3 || a.length < n) return false; const up = mid(a.map((x, i) => x.tone - own[i].tone)); if (a.some((x, i) => Math.abs(x.tone - own[i].tone - up) > off)) return false; if (own.some((x) => x.at == null)) return true;
  const g = a.slice(1).map((x, i) => Math.log2(Math.max(1, x.at - a[i].at) / Math.max(1, own[i + 1].at - own[i].at))); const m = mid(g); return g.every((x) => Math.abs(x - m) <= beat);
}
/** The tune among all the tones that were heard: what plays along is much softer than most of it. `size` says how strong a tone was; without it nothing is left out. */
const SOFT = 0.33; const strong = (l) => { const s = l.map((x) => x.size).filter((x) => x > 0).sort((a, b) => b - a); return s.length ? s[Math.floor(s.length / 3)] * SOFT : 0; };
function leads(l) { const t = l.filter((x) => x.tone != null); const least = strong(t); return t.filter((x) => x.size == null || x.size >= least); }
/** A tone that stands apart before an even row (the click with which it was started, the end of something else) is none of it. */
function trimmed(l) { if (l.length < 5) return l; const g = l.slice(1).map((x, i) => x.at - l[i].at); const rest = g.slice(1); const m = mid(rest); return rest.every((x) => Math.abs(Math.log2(x / m)) < 0.2) && Math.abs(Math.log2(g[0] / m)) > 0.35 ? l.slice(1) : l; }
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']; const nameOf = (t) => { const n = Math.round(t); return `${NAMES[((n % 12) + 12) % 12]}${Math.floor(n / 12) - 1}`; };
/** "C4 E4 G4", or steps from the first tone, "0 4 7": the tones of a tune, or null. */
function readTune(t) {
  const l = String(t).trim().split(/[\s,]+/).filter(Boolean); if (l.length < 3 || l.length > 40) return null; if (l.every((x) => /^[+-]?\d{1,2}$/.test(x))) return l.map((x) => ({ tone: 60 + Number(x), at: null }));
  const out = []; for (const x of l) { const m = /^([A-Ga-g])([#♯b♭]?)(-?\d)?$/.exec(x); if (!m) return null; const base = NAMES.indexOf(m[1].toUpperCase()) + (/[#♯]/.test(m[2]) ? 1 : m[2] ? -1 : 0); out.push({ tone: base + 12 * ((m[3] == null ? 4 : Number(m[3])) + 1), at: null }); } return out;
}
module.exports = { beatOf, tuneIn, apart, same, nameOf, readTune, leads, trimmed };
