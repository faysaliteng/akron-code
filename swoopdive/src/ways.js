'use strict';
/**
 * A long bent area of one color, told by its middle line: the free way between walls, a road on a map, the track of a timeline, a pipe in a
 * drawing, the slot a thing slides in. Its box says nothing about it ("white shape 730x410"); a person sees at once where it goes and how wide
 * it is. So that is told: from its one end over every bend to the other end, and where another way leaves it.
 *
 * The helper sends the area as rows (`shapes({ marks })` → `bands`); everything else is worked out here, the same for every computer.
 */
const D8 = [[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2]];

/** About how wide an area is that is long: twice its size, by the length of its edge. */
function widthOf(b) { let size = 0; let edge = 0; for (const r of b.rows) for (let i = 0; i + 1 < r.length; i += 2) { size += (r[i + 1] - r[i]) * b.step; edge += 2 * b.step; } let was = []; for (const r of [...b.rows, []]) { const l = [...was, ...r].sort((p, q) => p - q); for (let i = 0; i + 1 < l.length; i += 2) edge += l[i + 1] - l[i]; was = r; } return edge ? (2 * size) / edge : 0; }
/** The rows as a grid with a free edge around it; what the area encloses, a ball that lies on it, belongs to it. */
function gridOf(b, by) {
  const g = Math.max(1, Number(b.step) || 1) * by; const own = b.rows.filter((_, j) => j % by === by >> 1); const w = Math.ceil(b.w / g) + 2; const h = own.length + 2; const on = new Uint8Array(w * h);
  own.forEach((r, j) => { for (let i = 0; i + 1 < r.length; i += 2) for (let x = Math.ceil((r[i] - b.x) / g - 0.5); x < Math.floor((r[i + 1] - b.x) / g + 0.5); x++) if (x >= 0 && x < w - 2) on[(j + 1) * w + x + 1] = 1; });
  const out = new Uint8Array(w * h); const todo = [0]; out[0] = 1;
  while (todo.length) { const q = todo.pop(); const x = q % w; const y = (q - x) / w; for (let i = 0; i < 4; i++) { const a = x + D8[i][0]; const c = y + D8[i][1]; const o = c * w + a; if (a >= 0 && c >= 0 && a < w && c < h && !on[o] && !out[o]) { out[o] = 1; todo.push(o); } } }
  let n = 0; for (let k = 0; k < on.length; k++) { if (!out[k]) on[k] = 1; n += on[k]; }
  return { g, w, h, on, n };
}
/** How far each point of the area is from its edge, in cells (two passes, each point remembers its nearest edge). */
function depthOf({ w, h, on }) {
  const ex = new Int32Array(w * h); const ey = new Int32Array(w * h); const d = new Float64Array(w * h).fill(Infinity);
  for (let k = 0; k < on.length; k++) if (!on[k]) { d[k] = 0; ex[k] = k % w; ey[k] = (k - (k % w)) / w; }
  const from = (k, x, y, a, c) => { if (a < 0 || c < 0 || a >= w || c >= h) return; const o = c * w + a; if (d[o] === Infinity) return; const n = Math.hypot(ex[o] - x, ey[o] - y); if (n < d[k]) { d[k] = n; ex[k] = ex[o]; ey[k] = ey[o]; } };
  for (let y = 0; y < h; y++) { for (let x = 0; x < w; x++) { const k = y * w + x; from(k, x, y, x - 1, y); from(k, x, y, x, y - 1); from(k, x, y, x - 1, y - 1); from(k, x, y, x + 1, y - 1); } for (let x = w - 1; x >= 0; x--) from(y * w + x, x, y, x + 1, y); }
  for (let y = h - 1; y >= 0; y--) { for (let x = w - 1; x >= 0; x--) { const k = y * w + x; from(k, x, y, x + 1, y); from(k, x, y, x, y + 1); from(k, x, y, x - 1, y + 1); from(k, x, y, x + 1, y + 1); } for (let x = 0; x < w; x++) from(y * w + x, x, y, x - 1, y); }
  return d;
}
/** The cheapest ways from some points to all others; near the edge every step costs more, so that they keep to the middle. */
function reach({ w, on }, cost, starts) {
  const d = new Float64Array(on.length).fill(Infinity); const by = new Int32Array(on.length).fill(-1); const heap = []; const put = (k, n) => { // a heap of places, the cheapest on top; `n`: what a place cost when it was put there
    let i = heap.length; heap.push(null); while (i) { const p = (i - 1) >> 1; if (heap[p].n <= n) break; heap[i] = heap[p]; i = p; } heap[i] = { k, n }; };
  const take = () => { const top = heap[0]; const l = heap.pop(); if (heap.length) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= heap.length) break; if (c + 1 < heap.length && heap[c + 1].n < heap[c].n) c++; if (l.n <= heap[c].n) break; heap[i] = heap[c]; i = c; } heap[i] = l; } return top; };
  for (const s of starts) { d[s] = 0; put(s, 0); }
  while (heap.length) { const { k, n } = take(); if (n > d[k]) continue; for (let i = 0; i < 8; i++) { const [a, c, l] = D8[i]; const o = k + c * w + a; if (!on[o] || !on[k + a] || !on[k + c * w]) continue; const m = n + l * cost[o]; if (m < d[o]) { d[o] = m; by[o] = k; put(o, m); } } }
  return { d, by };
}
const line = (p, a, b) => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return l ? Math.abs((b[0] - a[0]) * (a[1] - p[1]) - (a[0] - p[0]) * (b[1] - a[1])) / l : Math.hypot(p[0] - a[0], p[1] - a[1]); };
/** Fewer points that say the same (Douglas and Peucker). */
function fewer(p, by) { if (p.length < 3) return p; let k = 0; let most = by; for (let i = 1; i < p.length - 1; i++) { const d = line(p[i], p[0], p[p.length - 1]); if (d > most) { most = d; k = i; } } return k ? [...fewer(p.slice(0, k + 1), by).slice(0, -1), ...fewer(p.slice(k), by)] : [p[0], p[p.length - 1]]; }
/** A long leg is laid into the very middle: how far it is to the edge on both sides, asked at some places on it. */
function centred([a, b], { w, h, on }, half) {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]); const n = [-(b[1] - a[1]) / l, (b[0] - a[0]) / l]; const off = [];
  for (let i = 1; i <= 9; i++) { const x = a[0] + (b[0] - a[0]) * i / 10; const y = a[1] + (b[1] - a[1]) * i / 10; const to = (s) => { let d = 0; for (; d < half * 3; d += 0.5) { const p = Math.round(x + n[0] * d * s); const q = Math.round(y + n[1] * d * s); if (p < 0 || q < 0 || p >= w || q >= h || !on[q * w + p]) break; } return d; }; const u = to(1); const v = to(-1); if (u + v > half && u + v < half * 2.7) off.push((u - v) / 2); }
  if (off.length < 3) return [a, b]; const o = middle(off); return [a, b].map((p) => [p[0] + n[0] * o, p[1] + n[1] * o]);
}
/** Where two legs meet when both go on straight; null when that is far from their ends. */
function meet([a, b], [c, e], most) {
  const t = (b[0] - a[0]) * (e[1] - c[1]) - (b[1] - a[1]) * (e[0] - c[0]); if (!t) return null; const s = ((c[0] - a[0]) * (e[1] - c[1]) - (c[1] - a[1]) * (e[0] - c[0])) / t; const q = [a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1])];
  return Math.hypot(q[0] - b[0], q[1] - b[1]) <= most && Math.hypot(q[0] - c[0], q[1] - c[1]) <= most ? q : null;
}
/** A bend that the middle line takes in a small curve is one corner: where its two long legs meet. */
function corners(p, half, fine) {
  const far = ([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]); const legs = []; for (let i = 1; i < p.length; i++) legs.push([p[i - 1], p[i]]); const long = (l) => far(l) >= half * 2.4; if (!legs.some(long)) return p;
  // The short pieces between two long legs are the curve of a bend, when these meet there; at an end they are only the end.
  for (let i = 0; i < legs.length; i++) if (!long(legs[i])) { let j = i; while (j + 1 < legs.length && !long(legs[j + 1])) j++; const a = legs[i - 1]; const c = legs[j + 1]; if (!a || !c ? legs.slice(i, j + 1).reduce((n, l) => n + far(l), 0) < half : !!meet(a, c, half * 2.6)) { legs.splice(i, j - i + 1); i--; } else i = j; }
  const l = legs.map((x) => (far(x) >= half * 1.6 ? centred(x, fine, half) : x).map((q) => [...q]));
  for (const [a, b] of l) { const dx = Math.abs(a[0] - b[0]); const dy = Math.abs(a[1] - b[1]); if (dy <= Math.max(1.5, dx * 0.06)) a[1] = b[1] = (a[1] + b[1]) / 2; else if (dx <= Math.max(1.5, dy * 0.06)) a[0] = b[0] = (a[0] + b[0]) / 2; }
  const out = [l[0][0]]; for (let i = 1; i < l.length; i++) { const q = meet(l[i - 1], l[i], half * 3); if (q) out.push(q); else out.push(l[i - 1][1], l[i][0]); } out.push(l[l.length - 1][1]); return out;
}
const middle = (l) => [...l].sort((a, b) => a - b)[l.length >> 1];
const CELLS = 160000; const LEGS = 24; const SIDES = 6;
/**
 * @param {object} b  `{ x, y, w, h, step, rows: [[from, to, from, to …], …] }`, one row for every `step` points from y on
 * @returns {null | { width: number, path: number[][], sides: number[][][] }}  null: no way, only an area
 */
function wayOf(b) {
  if (!b || !Array.isArray(b.rows) || b.rows.length < 8) return null; const by = Math.max(1, Math.min(4, Math.floor(widthOf(b) / (Number(b.step) || 1) / 7))); const m = gridOf(b, by); if (m.w * m.h > CELLS) return null; const { g, w, on } = m; const deep = depthOf(m);
  const ridge = []; for (let k = 0; k < on.length; k++) if (on[k] && deep[k] >= 1.5 && D8.every(([a, c]) => deep[k + c * w + a] <= deep[k])) ridge.push(deep[k]); if (ridge.length < 8) return null;
  const half = middle(ridge); if (half * 2 * g < 10) return null; const cost = new Float64Array(on.length); for (let k = 0; k < on.length; k++) if (on[k]) { const off = Math.max(0, 1 - deep[k] / half); cost[k] = 1 + 30 * off * off; }
  const inner = []; for (let k = 0; k < on.length; k++) if (on[k] && deep[k] >= half * 0.85) inner.push(k); if (!inner.length) return null;
  const last = (r) => { let k = -1; for (const o of inner) if (r.d[o] < Infinity && (k < 0 || r.d[o] > r.d[k])) k = o; return k; };
  const back = (r, k) => { const p = []; for (let q = k; q >= 0; q = r.by[q]) p.push(q); return p; };
  const a = last(reach(m, cost, [inner[0]])); if (a < 0) return null; const r1 = reach(m, cost, [a]); const main = back(r1, last(r1)); const all = [main]; const far = (p) => p.reduce((n, q, i) => n + (i ? Math.hypot((q % w) - (p[i - 1] % w), Math.floor(q / w) - Math.floor(p[i - 1] / w)) : 0), 0);
  // What lies farther from the way than it is wide is another way, that leaves it.
  for (let n = 0; n <= SIDES; n++) { const r = reach(m, cost, all.flat()); const e = last(r); if (e < 0) break; const p = back(r, e); if (far(p) < half * 3.2) break; if (n === SIDES) return null; all.push(p); }
  const long = all.reduce((n, p) => n + far(p), 0); if (long < half * 2 * 4 || long * g < 90) return null; const area = long * half * 2 + 3.2 * half * half * 0.8; if (m.n > area * 1.4 || m.n < area * 0.65) return null; // a hall, a frame with much in it: that is no way
  // From here on in the finest grid there is. A cell stands for `by` rows and as many points; its middle is told.
  const fine = by > 1 ? gridOf(b, 1) : m; const thick = by > 1 ? depthOf(fine) : deep; const f = fine.g; const h1 = half * by - (by > 1 ? 0.5 : 0); const at = (q) => [(q % w - 0.5) * by + 0.5, (Math.floor(q / w) - 0.5) * by + 0.5];
  const drawn = (p) => { const pts = p.map(at); const l = corners(fewer(pts, Math.max(1.1, h1 * 0.22)), h1, fine); const inside = (l1) => l1.every((q, i) => { if (!i) return true; const s = l1[i - 1]; const n = Math.ceil(Math.hypot(q[0] - s[0], q[1] - s[1])); for (let j = 0; j <= n; j++) { const x = Math.round(s[0] + (q[0] - s[0]) * j / (n || 1)); const y = Math.round(s[1] + (q[1] - s[1]) * j / (n || 1)); if (!(thick[y * fine.w + x] >= h1 * 0.6)) return false; } return true; }); return (inside(l) ? l : fewer(pts, Math.max(1, h1 * 0.15))).map(([x, y]) => [b.x + (x - 0.5) * f, b.y + (y - 1) * f]); };
  const path = drawn(main); if (path.length > LEGS) return null; const first = path[0]; const end = path[path.length - 1]; if (Math.abs(first[1] - end[1]) > half * g ? first[1] > end[1] : first[0] > end[0]) path.reverse(); // from the top down, as one reads
  return { width: Math.round((h1 * 2 - 1) * f), path: path.map((q) => q.map(Math.round)), sides: all.slice(1).map((p) => drawn(p.reverse()).map((q) => q.map(Math.round))) };
}
module.exports = { wayOf };
