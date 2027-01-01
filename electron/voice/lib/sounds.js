'use strict';
/**
 * Sounds that are no words, heard on this computer without an AI: when something begins to sound, and which tone it is. It runs beside the speech model on the same samples.
 * A sound is told as { from: seconds, fresh: after silence?, tone: its height in half steps or null, size: how strong that tone is, loud }; `within`: a tone that began while something else sounded, and no stroke of its own was heard. What is made of it (a beat, a tune) stands in src/tunes.js.
 */
const RATE = 16000; const HOP = 128; const SIZE = 512; const LONG = 1536; // a look every 8 ms; so many samples say how high a tone is
const SILENT = 0.0012; const GAP = 0.07; const FRESH = 1; // softer than this is silence; two sounds are at least so many seconds apart; after so much silence one is fresh

/** The size of each part of the sound, low to high. */
function createSpectrum(n = SIZE) {
  const cos = new Float32Array(n / 2); const sin = new Float32Array(n / 2); const win = new Float32Array(n); const back = new Uint16Array(n); const bits = Math.log2(n);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); } for (let i = 0; i < n; i++) { win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n); let r = 0; for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b); back[i] = r; }
  const re = new Float32Array(n); const im = new Float32Array(n);
  return (x) => {
    for (let i = 0; i < n; i++) { re[back[i]] = x[i] * win[i]; im[i] = 0; }
    for (let s = 2; s <= n; s *= 2) for (let i = 0; i < n; i += s) for (let k = 0; k < s / 2; k++) { const w = (k * n) / s; const a = i + k; const b = a + s / 2; const tr = re[b] * cos[w] + im[b] * sin[w]; const ti = im[b] * cos[w] - re[b] * sin[w]; re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti; }
    const out = new Float32Array(n / 2); for (let i = 1; i < n / 2; i++) out[i] = Math.hypot(re[i], im[i]); return out;
  };
}
/** How high a tone is, in half steps (69 is the a of 440 Hz), or null when it is a noise. By how well the sound fits itself when it is moved by one swing (the YIN way). */
function toneOf(x) {
  const n = Math.floor(x.length / 2); const most = Math.min(n, Math.floor(RATE / 70)); const least = Math.floor(RATE / 1600); const d = new Float32Array(most + 1); let sum = 0;
  for (let t = 1; t <= most; t++) { let s = 0; for (let i = 0; i < n; i++) { const q = x[i] - x[i + t]; s += q * q; } sum += s; d[t] = sum > 0 ? (s * t) / sum : 1; }
  let at = -1; for (let t = least; t < most; t++) if (d[t] < 0.15) { while (t + 1 < most && d[t + 1] < d[t]) t++; at = t; break; } if (at < 1 || at >= most) return null;
  const [a, b, c] = [d[at - 1], d[at], d[at + 1]]; const by = a - 2 * b + c ? (a - c) / (2 * (a - 2 * b + c)) : 0; return 69 + 12 * Math.log2(RATE / (at + by) / 440);
}

const WIDE = 2048; const STEP = 256; const BACK = 8; const NARROW = 0.42; const TOGETHER = 0.055;
/**
 * Tones while other things sound. Each is followed in its own narrow part of the sound: a tone begins where a narrow peak grows out of what was there an eighth of a second before, whatever is struck beside it.
 * A chord that is held does not grow, a drum and a hiss are broad, and an overtone has a tone under it, stronger the higher the overtone is, and mostly one that began with it. Of tones that begin together the strongest counts.
 */
function createTones({ found }) {
  const spectrum = createSpectrum(WIDE); const hz = RATE / WIDE; const past = []; const live = new Map(); let maybe = null; const height = (f) => 69 + 12 * Math.log2(f / 440); const top3 = (s, i) => Math.max(s[i - 1], s[i], s[i + 1]);
  const peaksOf = (s) => { const out = []; for (let i = 5; i * hz < 1800; i++) if (s[i] >= s[i - 1] && s[i] > s[i + 1] && s[i] > 0.25) { const [a, b, c] = [s[i - 1], s[i], s[i + 1]].map((v) => Math.log(v + 1e-9)); const d = a - 2 * b + c; out.push({ i, f: (i + (d ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * d))) : 0)) * hz, size: s[i], broad: (s[i - 3] + s[i + 3]) / s[i] }); } return out; };
  /** How strong a tone sounds: a low one softer than its size, as for the ear. */
  const strong = (size, f) => size * Math.min(1, f / 300);
  const follow = (x, now) => {
    const s = spectrum(x); past.push(s); if (past.length > BACK + 4) past.shift(); const old = past[past.length - 1 - BACK]; if (!old) return; const peaks = peaksOf(s); let best = null;
    for (const [k, v] of live) { const a = top3(s, v.i); v.most = Math.max(v.most, a); if (a < v.most * 0.6) v.least = Math.min(v.least, a); if (a < v.most * 0.12) live.delete(k); }
    for (const p of peaks) {
      if (p.f < 150 || p.f > 1700 || p.broad > NARROW) continue; if ([2, 3, 4, 5].some((k) => peaks.some((q) => q.size > p.size * (q.size > top3(old, q.i) * 2.2 ? 0.25 * k : 0.3 + 0.3 * k) && q.broad < 0.8 && Math.abs(q.f - p.f / k) < Math.max(hz * 0.5, q.f * 0.012)))) continue;
      const near = [...live.values()].find((v) => Math.abs(v.i - p.i) <= 1); if (near ? p.size < near.least * 1.8 : p.size < top3(old, p.i) * 2.2) continue; if (!best || p.size > best.size) best = p;
    }
    const same = best && maybe && Math.abs(height(best.f) - height(maybe.f)) < 0.5; if (same && best.size < maybe.size * 1.12) { // it has grown up: only now its height and its size are sure
      let k = past.length - 1; while (k > 0 && top3(past[k - 1], best.i) > best.size * 0.5) k--; const from = now - ((past.length - 1 - k) * STEP + WIDE / 2) / RATE; for (const [key, v] of live) if (Math.abs(v.i - best.i) <= 1) live.delete(key); live.set(best.i, { i: best.i, most: best.size, least: Infinity }); maybe = null; found({ from, tone: height(best.f), size: strong(best.size, best.f) });
    } else maybe = best;
  };
  return { follow, size: (tone) => { const s = past[past.length - 1]; const f = 440 * 2 ** ((tone - 69) / 12); return s ? strong(top3(s, Math.max(2, Math.round(f / hz))), f) : 0; } };
}

/** @param {object} o { emit({ kind: 'sound', … }) } */
function createSounds({ emit }) {
  const spectrum = createSpectrum(); let ring = new Float32Array(WIDE + SIZE); let held = 0; let rest = new Float32Array(0); let was = null; let flux = []; let at = 0; let last = -9; let heard = -9; let open = null; let hops = 0; const told = []; let tones = [];
  /** A tone belongs to the stroke with which it began; without one it is told by itself. */
  const ears = createTones({ found: (t) => { if (open && Math.abs(open.from - t.from) < TOGETHER) { if (!open.lead || t.size > open.lead.size) open.lead = t; return; } const had = told.find((o) => Math.abs(o.from - t.from) < TOGETHER); if (had && had.size * 2 > t.size) return; tones.push(t); } }); // something soft that began beside it does not hide it
  const loud = (x) => { let s = 0; for (const v of x) s += v * v; return Math.sqrt(s / x.length); };
  function tell(o) { const tones = o.tones.filter((t) => t != null).sort((a, b) => a - b); const mid = tones[Math.floor(tones.length / 2)]; const steady = tones.length >= 2 && tones.filter((t) => Math.abs(t - mid) < 0.6).length >= Math.max(2, o.tones.length * 0.6); const tone = o.lead ? o.lead.tone : steady && o.alone ? mid : null; const size = o.lead ? o.lead.size : tone != null ? ears.size(tone) : 0; emit({ kind: 'sound', from: Math.round(o.from * 1000) / 1000, fresh: o.fresh, tone: tone == null ? null : Math.round(tone * 100) / 100, ...(tone == null ? {} : { size: Math.round(size * 10) / 10 }), loud: Math.round(o.loud * 1000) / 1000 }); told.push({ from: o.from, size }); if (told.length > 8) told.shift(); }
  function hop(x) {
    ring.copyWithin(0, HOP); ring.set(x, ring.length - HOP); held = Math.min(ring.length, held + HOP); at += HOP; const now = at / RATE; const seen = ring.subarray(ring.length - SIZE); const l = loud(seen.subarray(SIZE - HOP * 2)); const parts = spectrum(seen); let up = 0;
    if (was) for (let i = 2; i < parts.length; i++) { const q = Math.log1p(parts[i] * 40) - Math.log1p(was[i] * 40); if (q > 0) up += q; } was = parts;
    const calm = [...flux].sort((a, b) => a - b)[Math.floor(flux.length / 2)] || 0; flux.push(up); if (flux.length > 50) flux.shift();
    if (l > SILENT && up > Math.max(9, calm * 2.6 + 4) && now - last > GAP) { if (open) tell(open); open = { alone: loud(ring.subarray(ring.length - WIDE, ring.length - HOP * 4)) < l * 0.12, from: now - (HOP * 1.5) / RATE, fresh: now - heard > FRESH, tones: [], loud: l, till: now + 0.15, next: now + 0.045 }; last = now; } // before it is measured how high it is, the stroke itself has to be over
    if (l > SILENT) heard = now;
    if (open && !open.stays && now >= open.next) { if (loud(ring.subarray(ring.length - HOP * 2)) < open.loud * 0.4) { open = null; last = -9; } else open.stays = true; } // the click of a tone that is cut off is an end, no beginning
    if (open) { open.loud = Math.max(open.loud, l); if (now >= open.next) { open.tones.push(toneOf(ring.subarray(ring.length - Math.min(LONG, Math.max(640, Math.round((now - open.from) * RATE)))))); open.next = now + 0.025; } if (now >= open.till || open.lead) { const o = open; open = null; tell(o); } }
    if (++hops % (STEP / HOP) === 0) { ears.follow(ring.subarray(ring.length - WIDE), now); for (const t of tones.splice(0)) { emit({ kind: 'sound', from: Math.round(t.from * 1000) / 1000, fresh: false, within: true, tone: Math.round(t.tone * 100) / 100, size: Math.round(t.size * 10) / 10, loud: Math.round(l * 1000) / 1000 }); } }
  }
  return { hear(samples) { let x = samples; if (rest.length) { x = new Float32Array(rest.length + samples.length); x.set(rest); x.set(samples, rest.length); } let i = 0; for (; i + HOP <= x.length; i += HOP) hop(x.subarray(i, i + HOP)); rest = x.slice(i); } };
}
module.exports = { createSounds, toneOf, createSpectrum };
