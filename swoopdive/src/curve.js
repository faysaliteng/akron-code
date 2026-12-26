'use strict';
/**
 * A stroke as a hand draws it: a smooth line through a few points (centripetal Catmull-Rom, which makes no loops and no corners), told as many
 * points at equal distances. A line through two points stays a straight one.
 */
function curve(points, most = 80) {
  const p = points.filter((a, i) => !i || Math.hypot(a.x - points[i - 1].x, a.y - points[i - 1].y) > 0.5); if (p.length < 2) return points.slice(0, 2);
  const all = [{ x: 2 * p[0].x - p[1].x, y: 2 * p[0].y - p[1].y }, ...p, { x: 2 * p[p.length - 1].x - p[p.length - 2].x, y: 2 * p[p.length - 1].y - p[p.length - 2].y }];
  const closed = p.length > 3 && Math.hypot(p[0].x - p[p.length - 1].x, p[0].y - p[p.length - 1].y) < 3; if (closed) { all[0] = p[p.length - 2]; all[all.length - 1] = p[1]; } // a ring: its end goes on into its beginning
  const fine = [p[0]]; const mix = (a, b, ta, tb, t) => ({ x: (a.x * (tb - t) + b.x * (t - ta)) / (tb - ta), y: (a.y * (tb - t) + b.y * (t - ta)) / (tb - ta) });
  for (let i = 1; i < all.length - 2; i++) {
    const [a, b, c, d] = all.slice(i - 1, i + 3); const gap = (u, v) => Math.max(1e-3, Math.sqrt(Math.hypot(v.x - u.x, v.y - u.y))); const t1 = gap(a, b); const t2 = t1 + gap(b, c); const t3 = t2 + gap(c, d);
    for (let k = 1; k <= 40; k++) { const t = t1 + ((t2 - t1) * k) / 40; const A = mix(a, b, 0, t1, t); const B = mix(b, c, t1, t2, t); const C = mix(c, d, t2, t3, t); fine.push(mix(mix(A, B, 0, t2, t), mix(B, C, t1, t3, t), t1, t2, t)); }
  }
  const far = [0]; for (let i = 1; i < fine.length; i++) far.push(far[i - 1] + Math.hypot(fine[i].x - fine[i - 1].x, fine[i].y - fine[i - 1].y)); const long = far[far.length - 1];
  const n = Math.max(2, Math.min(most, Math.round(long / 6))); const out = [p[0]]; let j = 1;
  for (let k = 1; k < n; k++) { const want = (long * k) / n; while (far[j] < want) j++; const q = (want - far[j - 1]) / (far[j] - far[j - 1] || 1); out.push({ x: fine[j - 1].x + (fine[j].x - fine[j - 1].x) * q, y: fine[j - 1].y + (fine[j].y - fine[j - 1].y) * q }); }
  out.push(p[p.length - 1]); return out;
}
module.exports = { curve };
