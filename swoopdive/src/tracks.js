'use strict';
/**
 * Which thing is which, from picture to picture: the eyes tell areas of a color, sixty times a second, and here each of them keeps its name while it moves, passes others that look
 * the same, goes behind one of them, or is gone for a moment. Without it nothing can be held on to: neither by a program (plays.js) nor by the pointer that follows (follow.js).
 */
/** The even way through some points of time: [place now, speed a second], and how far off the worst of them lies. */
function line(l, of) {
  const n = l.length; const t0 = l[n - 1].t; let st = 0; let sv = 0; let stt = 0; let stv = 0; for (const p of l) { const t = (p.t - t0) / 1000; st += t; sv += p[of]; stt += t * t; stv += t * p[of]; }
  const d = n * stt - st * st; const v = Math.abs(d) < 1e-9 ? 0 : (n * stv - st * sv) / d; const at = (sv - v * st) / n; let off = 0; for (const p of l) off = Math.max(off, Math.abs(at + v * (p.t - t0) / 1000 - p[of])); return { at, v, off };
}
/** How fast it goes: over the last two seconds where it goes evenly, which is the exactest, otherwise over the last moments. */
function pace(l) {
  const span = (x) => x[x.length - 1].t - x[0].t; const few = (x) => span(x) < 90 || (x.length < 3 && span(x) < 300); if (l.length < 2 || few(l)) return { vx: 0, vy: 0 }; // two looks are enough when they lie well apart
  for (const back of [2000, 700, 250]) { const p = l.filter((x) => l[l.length - 1].t - x.t <= back); if (p.length < 2 || few(p)) continue; const x = line(p, 'x'); const y = line(p, 'y'); if (back === 250 || (x.off < 2 && y.off < 2)) return { vx: x.v, vy: y.v }; }
  return { vx: 0, vy: 0 };
}
/** Gives each row a column of its own so that all together cost the least (the Hungarian way); -1 for a row that is better left without one, at the price `alone`. */
function pairUp(cost, alone) {
  const n = cost.length; const c = n ? cost[0].length : 0; const m = c + n; const price = (i, j) => (j < c ? cost[i][j] : alone); const u = new Array(n + 1).fill(0); const v = new Array(m + 1).fill(0); const row = new Array(m + 1).fill(0); const from = new Array(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    row[0] = i; let j0 = 0; const low = new Array(m + 1).fill(Infinity); const done = new Array(m + 1).fill(false);
    do {
      done[j0] = true; const i0 = row[j0]; let step = Infinity; let j1 = 0;
      for (let j = 1; j <= m; j++) { if (done[j]) continue; const x = price(i0 - 1, j - 1) - u[i0] - v[j]; if (x < low[j]) { low[j] = x; from[j] = j0; } if (low[j] < step) { step = low[j]; j1 = j; } }
      for (let j = 0; j <= m; j++) { if (done[j]) { u[row[j]] += step; v[j] -= step; } else low[j] -= step; }
      j0 = j1;
    } while (row[j0]);
    do { const j1 = from[j0]; row[j0] = row[j1]; j0 = j1; } while (j0);
  }
  const out = new Array(n).fill(-1); for (let j = 1; j <= c; j++) if (row[j]) out[row[j] - 1] = j - 1; return out;
}
/** How long a thing that is out of sight keeps its name: one that went evenly may come out again behind what hides it; at the place of one that stood still, the next thing is a new one. */
const HIDDEN = 600; const BEHIND = 3000;
/**
 * Which area of this picture is which one of the last. All are matched together, by where each should be by now, so that two alike that pass each other keep their names.
 * Two that touch are seen as one area: it carries the name of the nearer one, `with` holds the names of the others in it, and each is followed on inside it.
 */
function createTracks() {
  let list = []; let last = 0; const bits = new Map(); let before = 0; const quick = (k) => Math.hypot(k.vx, k.vy);
  const note = (k, at, t) => { k.x = at.x; k.y = at.y; k.way.push({ t, x: at.x, y: at.y }); while (k.way.length > 200 || t - k.way[0].t > 2000) k.way.shift(); Object.assign(k, pace(k.way)); const p = k.way.filter((q) => t - q.t <= 90); k.next = p.length > 2 ? { x: line(p, 'x').v, y: line(p, 'y').v } : { x: k.vx, y: k.vy }; };
  const sizes = (k, a) => { k.w = a.w; k.h = a.h; k.size = a.size; };
  /** How far the box of one reaches into the other, as a share of the smaller one. */
  const over = (ax, ay, aw, ah, bx, by, bw, bh) => { const x = Math.min(ax + aw / 2, bx + bw / 2) - Math.max(ax - aw / 2, bx - bw / 2); const y = Math.min(ay + ah / 2, by + bh / 2) - Math.max(ay - ah / 2, by - bh / 2); return x > 0 && y > 0 ? (x * y) / Math.max(1, Math.min(aw * ah, bw * bh)) : 0; };
  /** Several in one area: whichever should be the furthest out on a side is the one that ends there; what lies inside goes on as it went. */
  const spread = (a, l) => {
    const out = l.map((o) => ({ x: o.at.x, y: o.at.y }));
    for (const [of, long, size] of [['x', a.w, 'w'], ['y', a.h, 'h']]) for (const side of [-1, 1]) { const edge = a[of] + side * long / 2; let far = 0; l.forEach((o, i) => { if (side * (o.at[of] + side * o.k[size] / 2) > side * (l[far].at[of] + side * l[far].k[size] / 2)) far = i; }); if (l[far].k[size] <= long + 6) out[far][of] = edge - side * l[far].k[size] / 2; }
    return out;
  };
  /** One thing with a stripe across it comes as several areas. They are matched as one, by the outside of all of them, and told as they were seen. */
  return (seen, t) => {
    /** Two that went their own ways before are two, however near they come to each other now. */
    const own = (a) => { let best = null; let least = 1; for (const k of list) { if (t - k.seen > 300 || t - k.born < 30) continue; const s = (t - k.seen) / 1000; const off = Math.hypot(k.x + k.next.x * s - a.x, k.y + k.next.y * s - a.y) / Math.max(5, Math.max(k.w, k.h) * 0.35) + (Math.abs(a.w - k.w) + Math.abs(a.h - k.h)) / (4 + (k.w + k.h) * 0.4); if (off < least) { least = off; best = k; } } return best; };
    const all = together(seen, (a, b) => { const small = a.size < b.size ? a : b; const q = own(small); return !!q && q !== own(small === a ? b : a); }); const l = whole1(all.map((g) => g.all), t); const out = new Array(seen.length); const has = new Set();
    all.forEach((g, i) => {
      const w = l[i]; has.add(w.id); g.of.forEach((n, m) => { let id = w.id; if (m) { const key = `${w.id}.${m}`; id = bits.get(key); if (!id) { id = ++last; bits.set(key, id); } } const { with: under, x, y, w: _w, h: _h, size: _s, left, top, right, bottom, ...rest } = w; out[n] = { ...seen[n], ...rest, id, ...(under && !m ? { with: under } : {}), ...(g.of.length > 1 ? { part: w.id } : {}) }; });
    });
    if (bits.size > 400) { const live = new Set(list.map((k) => k.id)); for (const k of bits.keys()) if (!live.has(Number(k.split('.')[0]))) bits.delete(k); }
    return out;
  };
  function whole1(areas, t) {
    const step = Math.min(0.5, Math.max(0, t - before) / 1000); before = t;
    // Out of sight for long it is only awaited when it went evenly; covered by another one it has to come out again some time.
    list = list.filter((k) => t - k.seen < (k.even ? BEHIND : HIDDEN) && !(k.lost && t - k.lost > HIDDEN && !k.even) && !k.gone);
    const now = list.map((k) => { const dt = (t - k.seen) / 1000; const v = dt < 0.15 || k.cover ? k.next : { x: k.vx, y: k.vy }; return { x: k.x + v.x * dt, y: k.y + v.y * dt }; });
    const cost = areas.map((a) => list.map((k, j) => {
      const gone = t - k.seen; const went = quick(k) * gone / 1000; const d = Math.hypot(now[j].x - a.x, now[j].y - a.y); const size = Math.max(a.w, a.h, k.w, k.h); const room = gone < HIDDEN ? Math.max(10, size * 0.8) + went * 0.5 : Math.max(10, size * 0.5) + went * 0.1;
      const wide = 0.12 + 0.8 * Math.max(step, gone / 1000); if (d > room || Math.abs(a.w - k.w) > 5 + k.w * wide || Math.abs(a.h - k.h) > 5 + k.h * wide) return 1e6;
      const off = Math.max(2, size * 0.1) + went * 0.25; const other = (Math.abs(a.w - k.w) + Math.abs(a.h - k.h)) / (1.5 + (k.w + k.h) * 0.02); return Math.min(6, d * d / (2 * off * off) + other * other / 2) + d / room + (gone < HIDDEN ? 0 : 0.9) + (t - k.born < 250 ? 0.5 : 0) + (k.cover ? 4 : 0);
    }));
    const found = pairUp(cost, 12.0); const got = new Set(found.filter((j) => j >= 0)); const free = list.map((k, j) => ({ k, j, at: now[j] })).filter((o) => !got.has(o.j)); const out = [];
    const born = (a) => { const k = { id: ++last, born: t, last: t, seen: t, way: [], x: a.x, y: a.y }; sizes(k, a); k.off = list.some((q, j) => q.born < t && now[j] && t - q.seen < 250 && over(now[j].x, now[j].y, q.w * 2 + 12, q.h * 2 + 12, a.x, a.y, a.w, a.h) > 0); note(k, a, t); list.push(k); return k; }; const told = (a, k, w) => ({ ...a, vx: k.vx, vy: k.vy, id: k.id, ...(w && w.length ? { with: w } : {}), known: t - k.way[0].t });
    /** Is it the size of the one in front together with what is hidden by it, rather than of the one in front alone? */
    const both = (a, k, at, l) => { if (a.w <= k.w * 1.1 + 3 && a.h <= k.h * 1.1 + 3) return false; const all = [{ k, at }, ...l]; const span = (of, size) => Math.max(...all.map((o) => o.at[of] + o.k[size] / 2)) - Math.min(...all.map((o) => o.at[of] - o.k[size] / 2)); return Math.abs(a.w - span('x', 'w')) + Math.abs(a.h - span('y', 'h')) < Math.abs(a.w - k.w) + Math.abs(a.h - k.h); };
    const inside = areas.map(() => []); const held = new Map();
    const whole = (k, a) => { k.last = t; sizes(k, a); note(k, a, t); k.seen = t; k.even = quick(k) > 30 && k.way.length > 5; delete k.cover; delete k.lost; };
    // Whatever was not seen whole: where should it be, and what is to be seen there?
    for (const o of free) {
      let best = -1; let most = 0.25; areas.forEach((a, i) => { const s = over(o.at.x, o.at.y, o.k.w, o.k.h, a.x, a.y, a.w, a.h) + (found[i] < 0 ? 0.3 : 0); if (s > most) { most = s; best = i; } });
      if (best >= 0 && o.k.off && o.k.last - o.k.born < 200) { o.k.gone = true; continue; } // seen for a moment only: a sliver of something
      if (best < 0) { o.k.lost = o.k.lost || t; continue; } delete o.k.lost; inside[best].push(o);
    }
    areas.forEach((a, i) => {
      const l = inside[i]; const main = found[i] >= 0 ? list[found[i]] : null;
      if (main && l.length && both(a, main, now[found[i]], l)) { // more is to be seen than the one in front: both together, and each keeps the size it had
        const all = [{ k: main, at: now[found[i]] }, ...l]; const to = spread(a, all); all.forEach((o, n) => { note(o.k, to[n], t); o.k.seen = t; o.k.cover = o.k.cover || t; o.k.by = 0; }); out[i] = told(a, main, l.map((o) => o.k.id)); return;
      }
      if (main && !l.length) { whole(main, a); out[i] = told(a, main); return; }
      if (main) { main.last = t; note(main, a, t); main.seen = t; main.even = quick(main) > 30 && main.way.length > 5; delete main.cover; delete main.lost; // something whole stands in front of it: it goes on by itself behind that; what never comes out was never there
        for (const o of l) { o.k.x = o.at.x; o.k.y = o.at.y; o.k.seen = t; const dx = o.at.x - main.x; const dy = o.at.y - main.y; if (!o.k.cover || o.k.by !== main.id) { o.k.by = main.id; o.k.from = { t, x: dx, y: dy }; } o.k.cover = o.k.cover || t; const f = o.k.from; const apart = Math.hypot(dx - f.x, dy - f.y);
          // Behind a thing not much larger it is only while they pass each other: one that goes the same way as what it is behind was never another thing.
          const big = main.size > o.k.size * 2.5; if (!big && ((t - f.t > 400 && apart < 0.3 * Math.min(o.k.w, o.k.h)) || t - o.k.cover > 1500)) o.k.gone = true; else if (big && t - o.k.cover > BEHIND) o.k.gone = true; }
        out[i] = told(a, main, l.map((o) => o.k.id)); return;
      }
      if (!l.length) { out[i] = told(a, born(a)); return; }
      l.sort((p, q) => Math.hypot(p.at.x - a.x, p.at.y - a.y) - Math.hypot(q.at.x - a.x, q.at.y - a.y)); const k = l[0].k; const more = a.w > k.w * 1.15 + 4 || a.h > k.h * 1.15 + 4;
      if (more && l.length > 1) { const to = spread(a, l); l.forEach((o, n) => { note(o.k, to[n], t); o.k.seen = t; }); }
      else if (more && !k.cover) { sizes(k, a); note(k, a, t); k.seen = t; } // it has grown at once
      else if (more) { k.x = l[0].at.x; k.y = l[0].at.y; k.seen = t; }
      else for (const o of l) { // only a part of it is to be seen: the edge that is there says where it is, and its size stays known
        const p = { x: o.at.x, y: o.at.y }; if (o === l[0] && !held.has(o.k)) for (const [of, long] of [['x', 'w'], ['y', 'h']]) { const lo = (a[of] - a[long] / 2) - (p[of] - o.k[long] / 2); const hi = (a[of] + a[long] / 2) - (p[of] + o.k[long] / 2); const e = Math.abs(lo) < Math.abs(hi) ? lo : hi; if (Math.abs(e) <= 8) p[of] += e * 0.5; }
        held.set(o.k, i); o.k.x = p.x; o.k.y = p.y; o.k.seen = t; o.k.cover = o.k.cover || t; if (o === l[0] && t - o.k.cover > 500) { sizes(o.k, a); note(o.k, a, t); delete o.k.cover; }
      }
      out[i] = told(a, k, l.slice(1).map((o) => o.k.id));
    });
    return out;
  }
}
/** The pieces that belong to one thing: a small one close by a larger one and in line with it (a cap over a stripe, a wheel under a car). Two of about one size are two things. */
function together(seen, two = () => false) {
  const g = seen.map((a, n) => ({ all: { ...a, left: a.left ?? a.x - a.w / 2, right: a.right ?? a.x + a.w / 2, top: a.top ?? a.y - a.h / 2, bottom: a.bottom ?? a.y + a.h / 2 }, of: [n] }));
  for (let again = true; again;) {
    again = false;
    for (let i = 0; i < g.length && !again; i++) for (let j = i + 1; j < g.length; j++) {
      const a = g[i].all; const b = g[j].all; const wide = Math.min(a.right, b.right) - Math.max(a.left, b.left); const high = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); const near = Math.max(3, Math.max(a.w, a.h, b.w, b.h) * 0.12);
      if (Math.max(a.size, b.size) < 2 * Math.min(a.size, b.size) || !((wide >= 0.6 * Math.min(a.w, b.w) && -high <= near) || (high >= 0.6 * Math.min(a.h, b.h) && -wide <= near))) continue;
      if (two(a, b)) continue;
      const left = Math.min(a.left, b.left); const right = Math.max(a.right, b.right); const top = Math.min(a.top, b.top); const bottom = Math.max(a.bottom, b.bottom); const of = a.size >= b.size ? [...g[i].of, ...g[j].of] : [...g[j].of, ...g[i].of];
      g[i] = { all: { ...a, left, right, top, bottom, x: (left + right) / 2, y: (top + bottom) / 2, w: right - left, h: bottom - top, size: a.size + b.size }, of }; g.splice(j, 1); again = true; break;
    }
  }
  return g;
}
module.exports = { createTracks, together, line, pace, pairUp };
