'use strict';
require('./helpers/seal'); const test = require('node:test'); const assert = require('node:assert'); const { createTracks, together } = require('../src/tracks');
const box = (x, y, w, h) => ({ x, y, w, h, left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2, size: w * h });
const ease = (p) => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, p)))) / 2;
/** A lid with a stripe across it is seen as two areas; one lid passes in front of the other, which is then hidden wholly or in part. */
const lids = (l) => { const out = []; const front = l.slice().sort((a, b) => b.y - a.y); front.forEach((o, i) => { const parts = [box(o.x, o.y, 50 * o.k, 46 * o.k), box(o.x, o.y - 27 * o.k, 40 * o.k, 15 * o.k)]; for (const p of parts) { let { left, right } = p; for (const f of front.slice(0, i)) { const fl = f.x - 27 * f.k; const fr = f.x + 27 * f.k; if (fl <= left && fr >= right) { left = right = 0; break; } if (fl <= left && fr > left) left = fr; if (fr >= right && fl < right) right = fl; } if (right - left >= 3) out.push({ ...p, left, right, x: (left + right) / 2, w: right - left, size: (right - left) * p.h }); } }); return out; };
test('striped things that change places keep their names, one passing in front of the other', () => {
  let right = 0; const all = 40;
  for (let n = 0; n < all; n++) {
    const track = createTracks(); const at = [200, 360, 520]; const ms = 330 + (n % 10) * 50; const a = n % 3; const b = (a + 1 + (n % 2)) % 3; let names = null; let last = null;
    for (let t = 0; t < ms + 700; t += 16.7) {
      const p = ease((t - 300) / ms); const arc = Math.sin(Math.PI * p); const l = at.map((x, i) => ({ x: i === a ? at[a] + (at[b] - at[a]) * p : i === b ? at[b] + (at[a] - at[b]) * p : x, y: 450 + (i === a ? 12 : i === b ? -20 : 0) * arc, k: 1 + (i === a ? 0.08 : i === b ? -0.13 : 0) * arc }));
      const seen = track(lids(l), 1000 + t); last = l.map((o) => { const x = seen.filter((q) => q.h > 25).sort((p1, p2) => Math.hypot(p1.x - o.x, p1.y - o.y) - Math.hypot(p2.x - o.x, p2.y - o.y))[0]; return x && x.id; }); if (!names && t > 200) names = last;
    }
    if (names.every((x, i) => x === last[i])) right++;
  }
  assert.ok(right >= all * 0.9, `${right} of ${all}`);
});
test('a stripe makes no second thing, two that go their own ways are never one', () => {
  assert.strictEqual(together([box(100, 100, 50, 46), box(100, 73, 40, 15)]).length, 1); assert.strictEqual(together([box(100, 100, 50, 46), box(153, 100, 50, 46)]).length, 2);
  const track = createTracks(); for (let t = 0; t < 1400; t += 16) { const l = [box(300 + t * 0.3, 200, 36, 36), box(750 - t * 0.3, 228, 18, 18)]; if (Math.abs(l[0].x - l[1].x) < 27) continue; const o = track(l, 1000 + t); assert.ok(!o[0].part, `one thing at ${t}`); }
});
