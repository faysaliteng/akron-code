'use strict';
/**
 * How far the whole picture has slid: a page that scrolls, a map that is dragged, a game that goes along with whoever walks. Whoever remembers a place by its x and y alone takes the same
 * thing for a new one as soon as the picture has slid. It is told by a few lines of the picture: the same colors stand there again, only further on. What moves in it by itself, or is new
 * in it, counts little, since each point can speak only a little against a place.
 *
 * It is always compared with a picture that lies well back, so that a slow slide is not lost in the rounding from one picture to the next.
 */
const MOST = 45; // so much one point can speak against
const light = (b) => { const n = Math.floor(b.length / 3); const l = new Float64Array(n); for (let i = 0; i < n; i++) l[i] = b[i * 3] * 0.35 + b[i * 3 + 1] * 0.45 + b[i * 3 + 2] * 0.2; return l; };
/** How badly one line fits to the one before when it has gone `d` points on. */
function off(a, b, d, step) {
  let sum = 0; let n = 0; const m = Math.min(a.length, b.length); for (let i = Math.max(0, d); i < Math.min(m, m + d); i += step) { const x = Math.abs(b[i] - a[i - d]); sum += x > MOST ? MOST : x; n++; } return n ? sum / n : MOST;
}
/** The way that most lines agree on. Each line speaks for itself: what lies further back slides more slowly, what lies on top of it stands still, and their lines fit elsewhere. null: too short. */
function way(was, is, near) {
  const n = Math.min(...was.map((l) => l.length), ...is.map((l) => l.length)); if (n < 24) return null; const most = Math.floor(n * 0.45); const step = Math.max(1, Math.floor(n / 240)); const wide = Math.max(1, Math.floor(n / 300)); const ways = []; for (let d = -most; d <= most; d += wide) ways.push(d);
  const lines = was.map((a, k) => { const l = ways.map((d) => off(a, is[k], d, step)); return { a, b: is[k], l, usual: l.reduce((x, y) => x + y, 0) / l.length }; }).filter((x) => x.usual >= 3); if (!lines.length) return { d: 0, exact: 0, v: 0, plain: true, fits: true };
  for (const l of lines) { // of two ways that fit as well the one nearer to the last one
    const best = (list) => list.reduce((x, [d, v0]) => { const v = v0 + (l.usual * 0.06 * Math.abs(d - near)) / most; return !x || v < x.v ? { d, v } : x; }, null); const c = best(ways.map((d, i) => [d, l.l[i]])).d; const by = []; for (let d = Math.max(-most, c - wide); d <= Math.min(most, c + wide); d++) by.push([d, off(l.a, l.b, d, 1)]); l.d = best(by).d; l.v = off(l.a, l.b, l.d, 1) / l.usual;
  }
  // What went along with it so far goes on: a line that fits close to the last way is believed first. Only when none does, most of the lines have to agree on another one.
  for (const l of lines) if (Math.abs(l.d - near) > 60) { let c = null; for (let d = Math.max(-most, Math.round(near) - 60); d <= Math.min(most, Math.round(near) + 60); d++) { const v = off(l.a, l.b, d, step); if (!c || v < c.v) c = { d, v }; } if (c && c.v < l.usual * 0.45 && c.v < l.v * l.usual * 4 + 0.6) { l.d = c.d; l.v = off(l.a, l.b, c.d, 1) / l.usual; } }
  const mean = (g) => g.reduce((x, l) => x + l.v, 0) / g.length; const good = lines.filter((l) => l.v < (Math.abs(l.d - near) <= 60 ? 0.45 : 0.35)); const group = (l) => good.filter((m) => Math.abs(m.d - l.d) <= 2); const most1 = (list) => list.map(group).reduce((x, g) => (!x || g.length > x.length || (g.length === x.length && Math.abs(g[0].d) > Math.abs(x[0].d)) ? g : x), null);
  const here = most1(good.filter((l) => Math.abs(l.d - near) <= 60)); const there = most1(good.filter((l) => Math.abs(l.d - near) > 60 && group(l).length >= 2 && group(l).length >= was.length * 0.5)); const agree = here && here.length >= lines.length * 0.3 && !(there && there.length > here.length && mean(there) < mean(here) * 0.5) ? here : there; if (!agree) return { d: 0, exact: 0, v: 1, fits: false, lost: good.length === 0 && lines.length > 1 };
  const best = { d: agree.map((l) => l.d).sort((x, y) => x - y)[agree.length >> 1] }; const v = agree.reduce((x, l) => x + l.v, 0) / agree.length;
  // Between two whole points: only the lines that agree have a say.
  const sum = (d) => agree.reduce((x, l) => x + off(l.a, l.b, d, 1), 0); const l = sum(best.d - 1); const r = sum(best.d + 1); const bend = l + r - 2 * sum(best.d); const more = agree.length && bend > 1e-6 && Math.abs(best.d) < most ? Math.max(-0.5, Math.min(0.5, (l - r) / (2 * bend))) : 0;
  return { d: best.d, exact: best.d + more, v, fits: true };
}
/** One part of the screen. feed({ rows, columns }): some lines of the new picture, each as r, g, b, r, g, b, … → { x, y, cuts }: how far it has slid since the first one, and how often it has become quite another picture. */
function createSlide() {
  let key = null; let last = null; let at = { x: 0, y: 0 }; let near = { x: 0, y: 0 }; let cuts = 0; let odd = 0;
  const between = (a, b, n) => {
    const x = way(a.rows, b.rows, n.x); const y = way(a.columns, b.columns, n.y); if ((!x || x.plain) && (!y || y.plain)) return { plain: true }; // a wall of one color says nothing
    const fx = x && x.fits && !x.plain; const fy = y && y.fits && !y.plain; if (!fx && !fy) return null;
    if (fx && fy) return x.d === 0 && y.d === 0 ? { x: 0, y: 0 } : y.d === 0 || (x.d !== 0 && x.v <= y.v) ? { x: x.exact, y: 0 } : { x: 0, y: y.exact };
    // Only one way fits. That it did not slide along that way says nothing: sky above and ground below stand there in every picture of a place.
    if (fx) return x.d !== 0 ? { x: x.exact, y: 0 } : y && !y.plain ? null : { x: 0, y: 0 }; return y.d !== 0 ? { x: 0, y: y.exact } : x && !x.plain ? null : { x: 0, y: 0 };
  };
  const told = () => ({ x: Math.round((at.x + near.x) * 10) / 10, y: Math.round((at.y + near.y) * 10) / 10, cuts });
  return {
    feed({ rows, columns }) {
      const now = { rows: rows.map(light), columns: columns.map(light) }; if (!key) { key = now; last = now; return told(); }
      let d = between(key, now, near); if (!d && last !== key) { const e = between(last, now, { x: 0, y: 0 }); if (e && !e.plain) { at = { x: at.x + near.x, y: at.y + near.y }; key = last; d = e; } }
      if (d && d.plain) return told();
      if (!d) { if (++odd < 2) return told(); odd = 0; cuts++; at = { x: 0, y: 0 }; near = { x: 0, y: 0 }; key = now; last = now; return told(); } // one picture that fits nowhere may be a flash
      odd = 0; near = d; last = now; const far = Math.max(Math.abs(d.x) / rows[0].length, Math.abs(d.y) / columns[0].length) * 3; if (far > 0.25) { at = { x: at.x + d.x, y: at.y + d.y }; near = { x: 0, y: 0 }; key = now; } return told();
    },
  };
}
module.exports = { createSlide, way };
