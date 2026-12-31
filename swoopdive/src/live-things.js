'use strict';
/**
 * Where a thing is now that stood somewhere else in the picture the AI saw. An answer takes a second or more, and by then a thing that moves has gone on. So while a job runs, the eyes
 * follow whatever moves on the screen, and a place in an older picture becomes the thing that was there, wherever it is now. Nothing is asked of the eyes while nothing moves.
 */
const { createTracks } = require('./tracks'); const { createForetell } = require('./foretell');
const { colorOf, nameOfColor, shadesOf } = require('./colors');

const KEPT = 12000; /* so long the way of a thing is known: longer than an answer takes */ const RESTS = 3000; const MOST = 6; const HUNT = 250; const LOOK = 33; const NEAR = 8; const SHORT = 350; /* unseen for less than this it is still there, by the way it went */

/** Where a thing with this way was at that moment: between two looks in the middle of both, before the first one by the speed it came with. */
function placeAt(way, t) {
  const first = way[0]; const last = way[way.length - 1];
  if (t >= last.t) return t - last.t <= 400 ? last : null;
  if (t < first.t) {
    const b = way.find((p) => p.t - first.t >= 120); if (!b || first.t - t > 1600) return null; const s = (b.t - first.t) / 1000; const back = (t - first.t) / 1000;
    return { t, x: first.x + (b.x - first.x) / s * back, y: first.y + (b.y - first.y) / s * back, w: first.w, h: first.h };
  }
  let lo = 0; let hi = way.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (way[m].t <= t) lo = m; else hi = m; }
  const p = way[lo]; const q = way[hi]; if (q.t - p.t > 700) return t - p.t <= 250 ? p : q.t - t <= 250 ? q : null; const k = q.t === p.t ? 0 : (t - p.t) / (q.t - p.t);
  return { t, x: p.x + (q.x - p.x) * k, y: p.y + (q.y - p.y) * k, w: p.w, h: p.h };
}

/**
 * Has this thing gone some way by itself since `from`? What goes is seen at one place after the other, all of it goes the same way, and it stays about as large as it was. The mark of a list leaps from row to row
 * between two looks, a line that is drawn or a bar that fills only grows at one end, and a rim of a letter that has the color of the mark is no thing that became the mark: a place in a picture is not to be carried along with those.
 * `told`: somebody has said that it moves and wants it followed, so two like steps are enough.
 */
function goes(way, from, told = false) {
  const l = way.filter((p, i) => p.t >= from || (i + 1 < way.length && way[i + 1].t >= from)); const both = (a, b) => (a * b > 0 ? Math.sign(a) * Math.min(Math.abs(a), Math.abs(b)) : 0); const steps = [];
  for (let i = 1; i < l.length; i++) { const p = l[i - 1]; const q = l[i]; const dx = q.x - p.x; const dy = q.y - p.y; const w = (q.w - p.w) / 2; const h = (q.h - p.h) / 2; const s = [dx - w, dx + w, dy - h, dy + h]; const x = both(s[0], s[1]); const y = both(s[2], s[3]); const dt = Math.max(1, q.t - p.t); steps.push({ s, far: Math.hypot(x, y), vx: x / dt, vy: y / dt, other: Math.abs(q.w - p.w) > 5 + Math.max(p.w, q.w) * 0.3 || Math.abs(q.h - p.h) > 5 + Math.max(p.h, q.h) * 0.3 }); }
  const alike = (a, b) => !!b && !b.other && b.far >= 2 && Math.hypot(a.vx - b.vx, a.vy - b.vy) <= 0.8 * Math.max(Math.hypot(a.vx, a.vy), Math.hypot(b.vx, b.vy)); let went = [0, 0, 0, 0]; let most = 0; const share = told ? 0.6 : l.length > 1 && (l[l.length - 1].t - l[0].t) / (l.length - 1) > 120 ? 0.3 : 0.45; // a busy computer looks seldom: then it takes more looks to be sure
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]; if (s.other || (s.far >= 3 && !alike(s, steps[i - 1]) && !alike(s, steps[i + 1]))) { went = [0, 0, 0, 0]; most = 0; continue; } // a leap, with nothing like it before or after, or something else under the same name: from here it is looked at anew
    most = Math.max(most, s.far); went = went.map((v, k) => v + s.s[k]); const far = Math.hypot(both(went[0], went[1]), both(went[2], went[3])); if (far >= 6 && most < far * share) return true; // left, right, top and bottom, each over the whole way: the eyes see an edge a little here and a little there. No single step makes up a large part of it
  }
  return false;
}

/**
 * @param {(q: object) => Promise} o.eyes    { ask: [{ color, wide }], after, wait } → { frame, at, saw }, in points of the screen
 * @param {() => Promise} o.moving           what moves now: [{ x, y, w, h, vx, vy, color: [r, g, b] }]
 * @param {() => string} o.state             'go', 'wait' (somebody else has the screen, or it is hidden) or 'over'
 * @param {() => number} o.area              how large the screen is, in points
 */
function createLiveThings({ eyes, moving, state, area = () => Infinity, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const colors = new Map(); let looks = 0; let frame = 0; let running = null; let hunted = -1e9; let idle = 0; // for so many looks nothing has moved

  const hunt = async () => {
    hunted = now(); const l = (await moving()) || []; idle = l.length ? 0 : idle + 1;
    for (const m of l) {
      if (!Array.isArray(m.color) || m.w * m.h > area() / 4) continue; const name = nameOfColor(m.color); if (!name || !colorOf(name)) continue;
      const c = colors.get(name); if (c) { c.moved = now(); continue; }
      if (colors.size >= MOST) { const old = [...colors.entries()].sort((a, b) => a[1].moved - b[1].moved)[0]; if (now() - old[1].moved < 1000) continue; colors.delete(old[0]); }
      colors.set(name, { ask: { color: colorOf(name), wide: shadesOf(name) }, track: createTracks(), things: new Map(), moved: now(), looked: 0, on: true });
    }
    for (const [name, c] of colors) { c.on = now() - c.moved < RESTS; if (!c.on && now() - c.moved > KEPT + RESTS) colors.delete(name); }
  };
  const look = async () => {
    const on = [...colors.values()].filter((c) => c.on); if (!on.length) return false;
    const e = await eyes({ ask: on.map((c) => c.ask), after: frame, wait: LOOK }); if (!e || e.ok === false || !e.saw || e.frame === frame) return true; frame = e.frame; looks++;
    on.forEach((c, i) => {
      const seen = (Array.isArray(e.saw[i]) ? e.saw[i] : []).map(([x, y, x0, y0, x1, y1, n]) => ({ x, y, w: x1 - x0, h: y1 - y0, left: x0, top: y0, right: x1, bottom: y1, size: n })).filter((a) => a.w * a.h <= area() / 4);
      c.looked = e.at; for (const a of c.track(seen, e.at)) {
        let k = c.things.get(a.id); if (!k) { k = { way: [], fore: createForetell() }; c.things.set(a.id, k); } k.way.push({ t: e.at, x: a.x, y: a.y, w: a.w, h: a.h }); k.vx = a.vx || 0; k.vy = a.vy || 0; k.fore.saw({ t: e.at, x: a.x, y: a.y, w: a.w, h: a.h, vx: k.vx, vy: k.vy }); while (k.way.length > 2 && e.at - k.way[0].t > KEPT) k.way.shift();
      }
      for (const [id, k] of c.things) if (e.at - k.way[k.way.length - 1].t > KEPT) c.things.delete(id);
    });
    return true;
  };
  async function run() {
    for (;;) {
      const s = state(); if (s === 'over') return; if (s !== 'go') { await sleep(100); continue; }
      try { if (now() - hunted >= (idle > 8 ? HUNT * 2 : HUNT)) await hunt(); if (!(await look())) await sleep(120); else await sleep(8); } catch (_) { await sleep(looks ? 500 : 120); } // the eyes may be shut for a moment, or not open yet
    }
  }

  /** The thing itself, at this moment and so many ms on. */
  const present = (c, k, ms) => { const p = k.way[k.way.length - 1]; const f = c.on && k.fore.at(p.t + Math.max(0, Math.min(400, now() + ms - p.t))); return { x: f ? f.x : p.x, y: f ? f.y : p.y, w: p.w, h: p.h }; }; // it need not go straight on
  /** Something goes over a thing for a moment (the pointer, another thing), and it is taken for a new one afterwards: the one that began where this one would have been is it. Two such ones: nobody knows. */
  function heir(c, k) {
    for (let i = 0; i < 6; i++) {
      const end = k.way[k.way.length - 1]; if (c.looked - end.t <= SHORT) return k; const l = [];
      for (const q of c.things.values()) {
        const b = q.way[0]; const dt = b.t - end.t; if (q === k || dt > 1200 || q.way[q.way.length - 1].t <= end.t) continue; const s = dt / 1000;
        if (dt < 0) { const p = placeAt(q.way, end.t); const off = p ? Math.hypot(p.x - end.x, p.y - end.y) : Infinity; if (off <= Math.max(end.w, end.h) / 2) l.push({ q, off }); continue; } // two names for one thing for a while
        const off = Math.hypot(b.x - end.x - k.vx * s, b.y - end.y - k.vy * s); if (off <= Math.max(end.w, end.h) + Math.hypot(k.vx, k.vy) * Math.abs(s) / 2) l.push({ q, off });
      }
      l.sort((a, b) => a.off - b.off); if (!l.length || (l[1] && l[1].off < l[0].off * 2 + 8)) return k; k = l[0].q;
    }
    return k;
  }
  /**
   * What stood at `pt` in a picture taken at `at`: { x, y, vx, vy, moved } is that same spot of it now (and `ms` later), { gone: true } when it is out of sight, null when nothing that moves was there.
   * A place ahead of a thing on its way is that thing too, when it is the only one: that is how somebody aims who knows that the picture is old.
   */
  function where(pt, at, ms = 0) { const hit = find(pt, at); return hit ? tell(hit, ms) : null; }
  function find(pt, at, told = false) {
    if (!pt || !Number.isFinite(at)) return null; let best = null; const ahead = [];
    for (const c of colors.values()) for (const k of c.things.values()) {
      const then = placeAt(k.way, at); if (!then || !goes(k.way, at - 600, told)) continue; const off = Math.max(Math.abs(pt.x - then.x) - then.w / 2, Math.abs(pt.y - then.y) - then.h / 2);
      if (off <= NEAR) { const size = then.w * then.h; const rank = (c.looked - k.way[k.way.length - 1].t > SHORT ? 4e6 : 0) + Math.max(0, off) * 1e6 + size; /* one that is still seen comes first */ if (!best || rank < best.rank) best = { c, k, then, rank, pt }; continue; }
      const p = present(c, k, 0); if (Math.hypot(p.x - then.x, p.y - then.y) < 12) continue;
      const passed = k.way.some((q) => q.t >= at && Math.abs(pt.x - q.x) <= q.w / 2 && Math.abs(pt.y - q.y) <= q.h / 2) || [100, 300, 600, 1000].some((d) => { const q = present(c, k, 0); return Math.abs(pt.x - q.x - k.vx * d / 1000) <= q.w / 2 && Math.abs(pt.y - q.y - k.vy * d / 1000) <= q.h / 2; });
      if (passed) ahead.push({ c, k, then: { ...then, x: pt.x, y: pt.y }, from: then, pt });
    }
    if (best || ahead.length < 2) return best || ahead[0] || null;
    // Several went over that place since. What lay there is under the first of them that closed over it, and goes along with that one, whatever passes there later.
    const over = ahead.map((h) => { const q = h.k.way.find((w) => w.t >= at && Math.abs(pt.x - w.x) <= w.w / 2 && Math.abs(pt.y - w.y) <= w.h / 2); return { h, t: q ? q.t : Infinity }; }).sort((a, b) => a.t - b.t);
    return over[0].t < Infinity && over[1].t - over[0].t >= 120 ? over[0].h : null;
  }
  function tell(hit, ms) {
    const { c, then, pt } = hit; const k = hit.k = heir(c, hit.k); if (c.looked - k.way[k.way.length - 1].t > SHORT) return { gone: true };
    const p = present(c, k, ms); const share = (v, half) => Math.max(-0.8, Math.min(0.8, half ? v / half : 0)); // the same spot of it, never at its very edge
    const x = p.x + share(pt.x - then.x, then.w / 2) * p.w / 2; const y = p.y + share(pt.y - then.y, then.h / 2) * p.h / 2; const from = hit.from || then;
    return { x, y, w: p.w, h: p.h, vx: c.on ? k.vx : 0, vy: c.on ? k.vy : 0, moved: Math.hypot(p.x - from.x, p.y - from.y) };
  }
  /** The thing at `pt` in a picture taken at `at`, kept hold of: (ms) → where it is then, as `where` tells it, for as long as it is wanted. Also one that only begins to move later. */
  function take(pt, at) {
    let hit = null; let last = pt; let since = at; const from = pt;
    return (ms = 0) => {
      if (hit && colors.get(hit.name) !== hit.c) { hit = null; since = now(); } // it rested for long and its color was let go of: it is known again by where it lies
      if (!hit) { hit = find(last, since, true); if (hit) hit.name = [...colors.entries()].find(([, c]) => c === hit.c)[0]; else { since = Math.max(since, now() - 1500); return null; } }
      const p = tell(hit, ms); if (p && !p.gone) { last = { x: p.x, y: p.y }; since = now(); p.moved = Math.hypot(p.x - from.x, p.y - from.y); } return p;
    };
  }
  /** For how many ms nothing of what is followed has moved. */
  const calm = () => { let last = -Infinity; for (const c of colors.values()) for (const k of c.things.values()) { const e = k.way[k.way.length - 1]; for (let i = k.way.length - 2; i >= 0; i--) if (Math.hypot(k.way[i].x - e.x, k.way[i].y - e.y) >= 4) { last = Math.max(last, k.way[i + 1].t); break; } } return now() - last; };
  return { take, calm, start() { if (!running) running = run().finally(() => { running = null; }); return running; }, where, get looks() { return looks; }, get ways() { return [...colors].flatMap(([name, c]) => [...c.things].map(([id, k]) => { const a = k.way[0]; const b = k.way[k.way.length - 1]; return `${name} ${id}: ${Math.round(a.x)},${Math.round(a.y)} ${a.w}x${a.h} ${Math.round(a.t - c.looked)} ms to ${Math.round(b.x)},${Math.round(b.y)} ${b.w}x${b.h} ${Math.round(b.t - c.looked)} ms`; })); }, get following() { return [...colors.values()].reduce((n, c) => n + (c.on ? c.things.size : 0), 0); } };
}
module.exports = { createLiveThings, placeAt, goes };
