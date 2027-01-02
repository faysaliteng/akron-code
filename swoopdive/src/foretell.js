'use strict';
/**
 * Where a thing that moves will be in a moment. A straight line is right for what goes straight; what swings, circles, falls or speeds up is somewhere else by the time the hand arrives.
 * So several ways of going on are reckoned for every thing (it stays, a straight line, a line that bends as its speed changes, the last two stretches carried on, a wave, a throw), each is held against
 * what then really came, at the moment it was meant for, and the one that has been right of late is believed. The method comes from the Glint fork of SwoopDive (motion-coach.js).
 */
const cap = (x, lo, hi) => Math.max(lo, Math.min(hi, x)); const FAR = 220; /* ms: further ahead nothing but a straight line is known */ const M = 10; const N = 2 * M + 1; const RIDGE = 0.025;
const grid = Array.from({ length: N }, (_, j) => (j - M) / M); const dot = (a, b) => { let s = 0; for (let j = 0; j < N; j++) s += a[j] * b[j]; return s; };
const norm1 = dot(grid, grid); const mean2 = norm1 / N; const quad = grid.map((x) => x * x - mean2); const norm2 = dot(quad, quad);
/** Waves of many lengths, each with the line and the bend taken out of it once: only two numbers are left to find for each. */
let bank = null;
function waves() {
  if (bank) return bank; bank = [];
  for (let k = 2; k <= 20; k += 0.25) for (const sweep of (k >= 8 && k % 0.5 === 0 ? [-0.15, 0, 0.15] : [0])) {
    const w = Math.PI * k / 10; const c = grid.map((x) => Math.cos(w * x + sweep * x * x)); const s = grid.map((x) => Math.sin(w * x + sweep * x * x)); const sum = (l) => l.reduce((a, b) => a + b) / N;
    const c0 = sum(c); const c1 = dot(c, grid) / norm1; const c2 = dot(c, quad) / norm2; const s0 = sum(s); const s1 = dot(s, grid) / norm1; const s2 = dot(s, quad) / norm2;
    for (let j = 0; j < N; j++) { c[j] -= c0 + c1 * grid[j] + c2 * quad[j]; s[j] -= s0 + s1 * grid[j] + s2 * quad[j]; }
    const rc = dot(c, c) + 0.0008 + RIDGE * c2 * c2; const rs = dot(s, s) + 0.0008 + RIDGE * s2 * s2; const rcs = dot(c, s) + RIDGE * c2 * s2; const det = rc * rs - rcs * rcs;
    bank.push({ w, sweep, c, s, c0, c1, c2, s0, s1, s2, invC: rs / det, invS: rc / det, invCS: rcs / det });
  }
  return bank;
}
/** The wave that fits these places best: (z) → the place at z (1 is now), or null when none does. */
function wave(data) {
  const mean = data.reduce((a, b) => a + b) / N; const slope = dot(data, grid) / norm1; const bend = dot(data, quad) / norm2; const rest = dot(data, data) - N * mean * mean - norm1 * slope * slope;
  if (rest < 0.5 * N) return (z) => mean + slope * z; // a straight line, as exact as the screen has points
  const power = rest - norm2 * bend * bend; let best = Infinity; let how = null;
  for (const f of waves()) {
    const yc = dot(f.c, data) + RIDGE * f.c2 * bend; const ys = dot(f.s, data) + RIDGE * f.s2 * bend; const a = f.invC * yc - f.invCS * ys; const b = f.invS * ys - f.invCS * yc;
    const score = power + RIDGE * bend * bend - a * yc - b * ys + (f.sweep ? 1.5 : 0); if (score >= best || score > N * 12 || a * a + b * b > 90000) continue; best = score; how = { f, a, b };
  }
  if (!how) return null; const { f, a, b } = how;
  return (z) => { const p = f.w * z + f.sweep * z * z; return mean - a * f.c0 - b * f.s0 + (slope - b * f.s1 - a * f.c1) * z + (bend - a * f.c2 - b * f.s2) * (z * z - mean2) + a * Math.cos(p) + b * Math.sin(p); };
}

/** The curve (place, speed, bend) through these places, so many seconds after `t`. */
function curve(l, k, t, s) {
  let s1 = 0; let s2 = 0; let s3 = 0; let s4 = 0; let y0 = 0; let y1 = 0; let y2 = 0; const n = l.length; const o = l[n - 1][k];
  for (const p of l) { const u = (p.t - t) / 1000; const v = p[k] - o; const q = u * u; s1 += u; s2 += q; s3 += q * u; s4 += q * q; y0 += v; y1 += v * u; y2 += v * q; }
  const d = n * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2); if (Math.abs(d) < 1e-12) return o;
  const a = (y0 * (s2 * s4 - s3 * s3) - s1 * (y1 * s4 - s3 * y2) + s2 * (y1 * s3 - s2 * y2)) / d; const v = (n * (y1 * s4 - y2 * s3) - y0 * (s1 * s4 - s3 * s2) + s2 * (s1 * y2 - y1 * s2)) / d; const c = (n * (s2 * y2 - s3 * y1) - s1 * (s1 * y2 - y1 * s2) + y0 * (s1 * s3 - s2 * s2)) / d;
  return o + a + v * s + c * s * s;
}

/** One thing: `saw({ t, x, y, w, h, vx, vy })` with every picture, `at(t)` → { x, y } where it is then. */
function createForetell() {
  let b = null; let lead = 80; // what the ways are held against: as far ahead as was last asked for
  const fresh = (p) => ({ ...p, ax: 0, ay: 0, due: [], losses: [3, 1, 2, 2.5, 4, 3.5], few: [], way: [], fit: undefined });
  const fitted = () => {
    if (b.fit !== undefined) return b.fit; const z = b.way; const last = z[z.length - 1]; const span = last ? last.t - z[0].t : 0; if (z.length < 9 || span < 315) return (b.fit = null); const dx = new Array(N); const dy = new Array(N);
    for (let i = 1, j = 0; j < N; j++) { const t = z[0].t + span * j / (N - 1); while (i + 1 < z.length && z[i].t < t) i++; const p = z[i - 1]; const q = z[i]; const r = (t - p.t) / (q.t - p.t); dx[j] = p.x + (q.x - p.x) * r - last.x; dy[j] = p.y + (q.y - p.y) * r - last.y; }
    return (b.fit = { x: wave(dx), y: wave(dy), last, span });
  };
  /** All the ways of going on for so many ms: [x, y] each. */
  function ways(ms, only = -1) {
    const s = ms / 1000; const line = [b.x + b.vx * s, b.y + b.vy * s];
    const make = [() => [b.x, b.y], () => line, () => [line[0] + b.ax * s * s / 2, line[1] + b.ay * s * s / 2], () => {
      const l = b.few; const old = l[0]; const mid = l[Math.floor((l.length - 1) / 2)]; const s1 = (mid.t - old.t) / 1000; const s2 = (b.t - mid.t) / 1000; if (s1 < 0.008 || s2 < 0.008) return line;
      return ['x', 'y'].map((k) => { const v = (b[k] - mid[k]) / s2; const a = cap(2 * (v - (mid[k] - old[k]) / s1) / (s1 + s2), -3000, 3000); return b[k] + v * s + 0.32 * a * s * (s2 + s); });
    }, () => { const f = fitted(); if (!f) return line; const z = 1 + s * 2000 / f.span; return [f.x ? f.last.x + f.x(z) : line[0], f.y ? f.last.y + f.y(z) : line[1]]; }, () => { // thrown or falling: the curve through the last quarter of a second
      const l = b.way.filter((p) => b.t - p.t <= 260); if (l.length < 5 || b.t - l[0].t < 100) return line; return ['x', 'y'].map((k) => curve(l, k, b.t, s)); }];
    return only >= 0 ? make[only]() : make.map((m) => m());
  }
  const best = () => b.losses.indexOf(Math.min(...b.losses));
  return {
    saw({ t, x, y, w, h, vx, vy }) {
      if (b && t <= b.t) return; const p = { t, x, y, w, h, vx: vx || 0, vy: vy || 0 }; if (!b || t - b.t > 250) { b = fresh(p); b.few.push({ t, x, y }); b.way.push({ t, x, y }); return; }
      const dt = t - b.t;
      while (b.due.length && b.due[0].t <= t) { const d = b.due.shift(); if (d.t < b.t || (dt > 90 && t - d.t > 20)) continue; const u = (d.t - b.t) / dt; const ex = b.x + (x - b.x) * u; const ey = b.y + (y - b.y) * u; b.losses = b.losses.map((v, i) => v * 0.79 + 0.21 * Math.min(80, Math.hypot(ex - d.to[i][0], ey - d.to[i][1]))); }
      b.ax = 0.65 * b.ax + 0.35 * cap((p.vx - b.vx) * 1000 / dt, -4000, 4000); b.ay = 0.65 * b.ay + 0.35 * cap((p.vy - b.vy) * 1000 / dt, -4000, 4000);
      const z = b.way; const q = z[z.length - 1]; const o = z[Math.max(0, z.length - (t - q.t > 25 ? 2 : 3))]; // a sudden turn: what was before it says nothing about the wave
      if (o !== q) { const k = (t - q.t) / (q.t - o.t); if (t - q.t > 90 || Math.hypot(x - q.x - (q.x - o.x) * k, y - q.y - (q.y - o.y) * k) > Math.max(8, 0.65 * Math.min(w || 0, h || 0))) z.length = 0; }
      z.push({ t, x, y }); while (z.length > 96 || z[0].t < t - 650) z.shift(); b.few.push({ t, x, y }); while (b.few.length > 2 && b.few[1].t < t - 75) b.few.shift(); if (b.few.length > 16) b.few.shift();
      Object.assign(b, p); b.fit = undefined; const due = t + lead; let i = b.due.length; while (i > 0 && b.due[i - 1].t > due) i--; b.due.splice(i, 0, { t: due, to: ways(lead) }); if (b.due.length > 32) b.due.shift();
    },
    at(t) {
      if (!b) return null; const ms = Math.max(0, t - b.t); if (ms < 1) return { x: b.x, y: b.y }; lead = cap(Math.round(ms), 20, FAR); const near = Math.min(ms, FAR); const [x, y] = ways(near, best()); const on = (ms - near) / 1000; return { x: x + b.vx * on, y: y + b.vy * on };
    },
  };
}
module.exports = { createForetell };
