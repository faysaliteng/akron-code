'use strict';
require('./helpers/seal');
// Where a thing is now that stood somewhere else in the picture the AI saw. Made-up eyes and a made-up clock: no screen, no mouse.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLiveThings, placeAt } = require('../src/live-things');
const { colorOf } = require('../src/colors');

/** A made-up screen of 1400 x 900: things with a place for every moment. The eyes see it 60 times a second, a little blurred; `moving` tells only what has gone some way, as the helpers do. */
function screen(things, { blur = 1, seed = 7, pace = 12 } = {}) {
  let t = 1e6; const t0 = t; let r = seed; const rnd = () => { r = (r * 16807) % 2147483647; return r / 2147483647 - 0.5; }; let asked = 0; let hunts = 0; let over = false; const wake = [];
  const at = (k, ms) => { const p = k.at(ms); return p && { x: p[0], y: p[1], w: p[2] || k.w || 40, h: p[3] || k.h || 40 }; };
  const now = () => t; const sleep = (ms) => new Promise((ok) => { wake.push({ at: t + Math.max(1, ms), ok }); });
  const eyes = async (q) => {
    asked++; await sleep(pace); const f = Math.floor((t - t0) / 16.7); const ms = f * 16.7;
    return { ok: true, frame: f + 1, at: t0 + ms, saw: q.ask.map((a) => things.filter((k) => String(colorOf(k.color)) === String(a.color)).map((k) => at(k, ms)).filter(Boolean).map((p) => { const x = p.x + rnd() * blur; const y = p.y + rnd() * blur; return [x, y, x - p.w / 2, y - p.h / 2, x + p.w / 2, y + p.h / 2, p.w * p.h]; })) };
  };
  const moving = async () => { hunts++; const ms = t - t0; return things.map((k) => { const p = at(k, ms); const q = at(k, ms - 600); return p && q && Math.hypot(p.x - q.x, p.y - q.y) > 6 ? { ...p, vx: (p.x - q.x) / 0.6, vy: (p.y - q.y) / 0.6, color: colorOf(k.color) } : null; }).filter(Boolean); };
  const live = createLiveThings({ eyes, moving, now, sleep, state: () => (over ? 'over' : 'go'), area: () => 1400 * 900 });
  const go = async (ms) => { const end = t + ms; for (;;) { for (let i = 0; i < 12; i++) await null; wake.sort((a, b) => a.at - b.at); if (!wake.length || wake[0].at > end) break; const w = wake.shift(); t = Math.max(t, w.at); w.ok(); } t = end; };
  return { live, go, now, place: (k, ms = t - t0) => at(things[k], ms), t0, asked: () => asked, hunts: () => hunts, end: async () => { over = true; await go(1000); } };
}
const inside = (p, k) => !!p && !p.gone && Math.abs(p.x - k.x) <= k.w / 2 && Math.abs(p.y - k.y) <= k.h / 2;
const swing = (x, y, far, ms, up = 0) => (t) => [x + far * Math.sin(t / ms), y + up * Math.cos(t / ms)];
const bounce = (x0, y0, vx, vy, W = 1300, H = 800) => (t) => { const f = (v, L) => { const m = ((v % (2 * L)) + 2 * L) % (2 * L); return m < L ? m : 2 * L - m; }; return [50 + f(x0 + vx * t / 1000, W), 50 + f(y0 + vy * t / 1000, H)]; };

test('a place in a picture that is 2.5 s old becomes the thing that was there, wherever it is now', async () => {
  let right = 0; let old = 0; let n = 0; const wrong = [];
  for (let seed = 1; seed <= 12; seed++) {
    const things = [0, 1, 2, 3, 4].map((i) => ({ color: ['red', 'red', 'blue', 'green', 'blue'][i], w: 44, h: 44, at: bounce(seed * 131 + i * 270, seed * 77 + i * 190, (i % 2 ? -1 : 1) * (90 + 23 * i + 9 * seed), (i % 3 ? 1 : -1) * (60 + 17 * i + 5 * seed)) }));
    const s = screen(things, { seed }); s.live.start(); await s.go(2500);
    for (let shot = 0; shot < 4; shot++) {
      const taken = s.now(); const was = things.map((_, k) => s.place(k)); await s.go(2500);
      things.forEach((_, k) => { n++; const p = s.live.where(was[k], taken, 20); const real = s.place(k, s.now() + 20 - s.t0); if (inside(p, real)) right++; else wrong.push(`${seed}/${shot}/${k} ${p ? p.gone ? 'gone' : 'another place' : 'unknown'}`); if (inside(was[k], real)) old++; });
    }
    await s.end();
  }
  assert.ok(right / n >= 0.93, `${right} of ${n}; ${wrong.slice(0, 12).join(', ')}`); assert.ok(old / n < 0.1, `the old place itself: ${old} of ${n}`);
});

test('the same spot of a large thing, and one that has come to rest somewhere else', async () => {
  const s = screen([{ color: 'blue', w: 200, h: 100, at: (t) => [200 + Math.min(500, Math.max(0, t - 1000) * 0.25), 300] }]); s.live.start(); await s.go(1800);
  const taken = s.now(); const was = s.place(0); await s.go(4000); const p = s.live.where({ x: was.x + 60, y: was.y - 30 }, taken);
  assert.ok(Math.abs(p.x - 760) < 4 && Math.abs(p.y - 270) < 4, JSON.stringify(p)); assert.ok(Math.hypot(p.vx, p.vy) < 5 && p.moved > 250);
  await s.go(6000); const q = s.live.where(was, taken); assert.ok(q === null || Math.abs(q.x - 700) < 4, 'long at rest: still known, or not told at all'); await s.end();
});

test('a place ahead of a thing on its way is that thing; between two of them nothing is guessed', async () => {
  const s = screen([{ color: 'red', at: (t) => [100 + t * 0.1, 200] }, { color: 'green', at: (t) => [100 + t * 0.1, 600] }]); s.live.start(); await s.go(2500); const taken = s.now(); await s.go(1500);
  assert.ok(inside(s.live.where({ x: 100 + 4000 * 0.1, y: 205 }, taken), s.place(0))); assert.equal(s.live.where({ x: 700, y: 400 }, taken), null); await s.end();
  const two = screen([{ color: 'red', at: (t) => [100 + t * 0.1, 200] }, { color: 'red', at: (t) => [900 - t * 0.1, 210] }]); two.live.start(); await two.go(2500); const at = two.now(); await two.go(1500);
  assert.equal(two.live.where({ x: 500, y: 205 }, at), null); await two.end();
});

test('what has left the screen is told as gone, and what never moved is not spoken of', async () => {
  const s = screen([{ color: 'red', at: (t) => (t < 4000 ? [300 + t * 0.1, 300] : null) }, { color: 'blue', at: () => [900, 300] }, { color: 'red', at: swing(700, 700, 200, 900) }]); s.live.start(); await s.go(3000);
  const taken = s.now(); const was = s.place(0); await s.go(2500); assert.deepEqual(s.live.where(was, taken), { gone: true }); assert.equal(s.live.where({ x: 900, y: 300 }, taken), null); assert.equal(s.live.where({ x: 50, y: 850 }, taken), null); await s.end();
});

test('a thing that is covered for a moment is the same one afterwards', async () => {
  let right = 0; const wrong = [];
  for (let i = 0; i < 10; i++) {
    const way = (t) => [120 + t * (0.08 + i * 0.01), 300 + 60 * Math.sin(t / (700 + 60 * i))]; const s = screen([{ color: 'red', at: (t) => ((t > 3200 && t < 3700 + i * 90) || (t > 5080 && t < 5400) ? null : way(t)) }, { color: 'red', at: (t) => [1200 - t * 0.05, 700] }], { seed: i + 3, pace: 80 }); // as slow as a computer without a graphics card, and covered again in the moment of the click
    s.live.start(); await s.go(2800); const taken = s.now(); const was = s.place(0); await s.go(2500); const p = s.live.where(was, taken); const [x, y] = way(5300); if (inside(p, { x, y, w: 44, h: 44 })) right++; else wrong.push(`${i} ${JSON.stringify(p)} ${Math.round(x)} ${Math.round(y)}`); await s.end();
  }
  assert.ok(right >= 9, `${right} of 10; ${wrong.join(' | ')}`);
});

test('one thing with two names for a while: the name that goes on is followed', async () => {
  // at the edge of the window a piece of it is seen first, then all of it beside the piece, then only all of it
  const way = (t) => [100 + t * 0.18, 300]; const s = screen([{ color: 'red', at: way }, { color: 'red', w: 20, h: 40, at: (t) => (t > 1500 && t < 3200 ? [way(t)[0] + 4, 300] : null) }], { pace: 80 });
  s.live.start(); await s.go(2900); const taken = s.now(); const was = s.place(0); await s.go(2000); assert.ok(inside(s.live.where(was, taken), s.place(0)), JSON.stringify([s.live.where(was, taken), s.place(0), s.live.ways])); await s.end();
});

test('the mark of a list that leaps from row to row, and a line that grows and is wiped, are nothing that moves: a click stays where it was aimed', async () => {
  const rows = [98, 136, 173, 211]; const wrong = []; let n = 0;
  for (const pace of [12, 40, 90]) for (let i = 0; i < 24; i++) {
    // Berry is marked, then Apple, then Apple and Cherry, then Berry to Date in one piece; what is aimed at has been read in the picture before
    const at = [2000, 2300 + 7 * i, 2700 + 11 * i, 4000 + 13 * i]; const seen = (t) => (t < at[0] ? 0 : t < at[1] ? 1 : t < at[2] ? 2 : t < at[3] ? 3 : 4); const bar = (when, y, h = 37) => ({ color: 'blue', w: 300, h, at: (t) => (when.includes(seen(t)) ? [166, y] : null) });
    const one = { color: 'blue', w: 300, h: 37, at: (t) => (seen(t) === 1 || seen(t) === 4 ? [166, rows[1]] : seen(t) === 2 || seen(t) === 3 ? [166, rows[0]] : null) }; const s = screen([one, bar([3], rows[2]), { color: 'blue', w: 6, h: 6, at: swing(1100, 700, 150, 700) }], { seed: i + 2, pace });
    s.live.start(); await s.go(2250); const taken = s.now(); for (const [k, ms] of [[2, 200], [2, 300], [2, 500], [0, 500], [3, 700], [1, 900]]) { await s.go(ms); n++; const p = s.live.where({ x: 166, y: rows[k] }, taken, 60); if (p && (p.gone || p.moved >= 6)) wrong.push(`${pace}/${i} row ${k}: ${p.gone ? 'gone' : Math.round(p.y - rows[k])}`); const c = s.live.where({ x: 98, y: 526 }, taken, 60); if (c && (c.gone || c.moved >= 6)) wrong.push(`${pace}/${i} far away: ${JSON.stringify(c)}`); }
    await s.end();
  }
  for (const pace of [12, 40, 90]) for (let i = 0; i < 12; i++) {
    const long = (t) => Math.min(480, Math.max(0, t - 1500) * 1.2); const line = { color: 'blue', at: (t) => (t > 1510 && t < 2600 + 9 * i ? [98 + long(t) / 2, 440, long(t), 180] : null) }; const s = screen([line, { color: 'blue', w: 6, h: 6, at: swing(1100, 700, 150, 700) }], { seed: i + 5, pace });
    s.live.start(); await s.go(2400); const taken = s.now(); await s.go(700); n++; const p = s.live.where({ x: 110, y: 500 }, taken, 60); if (p && (p.gone || p.moved >= 6)) wrong.push(`line ${pace}/${i}: ${JSON.stringify(p)}`); await s.end();
  }
  // Letters have a rim of that color too: they are seen where the mark is not, and are gone where it is. And a busy machine looks seldom.
  for (const pace of [12, 90, 160, 320]) for (let i = 0; i < 20; i++) {
    let r = 77 + i; const rnd = () => { r = (r * 16807) % 2147483647; return r / 2147483647; }; const when = []; for (let t = 1500; t < 9000; t += 120 + rnd() * 700) when.push({ t, row: Math.floor(rnd() * 4), more: rnd() < 0.3 }); const now1 = (t) => when.filter((w) => w.t <= t).pop() || { row: -1 }; const marked = (t, k) => now1(t).row === k || (now1(t).more && now1(t).row + 1 === k);
    const letters = rows.flatMap((y, k) => [[4, 14], [2, 8], [6, 8], [2, 12], [4, 10], [2, 6]].map(([w, h], j) => { const x = 40 + j * 13 + Math.round(rnd() * 6); return { color: 'blue', w, h, at: (t) => (marked(t, k) ? null : [x, y - 6 + (j % 3) * 4]) }; }));
    const s = screen([...rows.map((y, k) => ({ color: 'blue', at: (t) => (!marked(t, k) || (now1(t).more && now1(t).row + 1 === k) ? null : now1(t).more && k < 3 ? [166, (y + rows[k + 1]) / 2, 300, 75] : [166, y, 300, 37]) })), ...letters, { color: 'blue', w: 6, h: 6, at: swing(1100, 700, 150, 700) }], { seed: i + 3, pace }); s.live.start(); await s.go(3500);
    for (let m = 0; m < 6; m++) { const taken = s.now(); await s.go(300 + rnd() * 900); for (const [x, y] of [[166, rows[m % 4]], [42, rows[(m + 1) % 4] - 6], [98, 526]]) { n++; const p = s.live.where({ x, y }, taken, 60); if (p && (p.gone || p.moved >= 6)) wrong.push(`letters ${pace}/${i} at ${x},${y}: ${p.gone ? 'gone' : `${Math.round(p.x - x)},${Math.round(p.y - y)}`}`); } } await s.end();
  }
  assert.strictEqual(wrong.length, 0, `${wrong.length} of ${n}: ${wrong.slice(0, 8).join(' | ')}`);
});

test('while nothing moves the eyes are not asked at all, and they rest again afterwards', async () => {
  const s = screen([{ color: 'red', at: (t) => [t < 5000 ? 300 : Math.min(600, 300 + (t - 5000) * 0.3), 300] }]); s.live.start(); await s.go(4800); assert.equal(s.asked(), 0); assert.ok(s.hunts() > 8 && s.hunts() < 25, String(s.hunts()));
  await s.go(3000); const busy = s.asked(); assert.ok(busy > 20, String(busy)); await s.go(6000); const later = s.asked(); await s.go(3000); assert.equal(s.asked(), later); await s.end();
});

test('the place at a moment: between two looks, before the first, and not where nobody looked', () => {
  const way = [0, 100, 200, 1200].map((t) => ({ t, x: t, y: 0, w: 10, h: 10 })); assert.equal(placeAt(way, 150).x, 150); assert.equal(Math.round(placeAt(way, -300).x), -300); assert.equal(placeAt(way, 700), null); assert.equal(placeAt(way, 2000), null);
});

// The same in the working loop, on a made-up computer.
const { computer, button, until } = require('./helpers/computer');
function moves(things, o = {}) {
  let pc = null; let frame = 0; const at = (k, t) => { const p = k.at(t - 1000); return p && { x: p[0], y: p[1], w: k.w || 44, h: k.h || 44 }; };
  const native = {
    eyes: async (q) => { const t = pc.now(); return { ok: true, frame: ++frame, at: t, saw: q.ask.map((a) => things.filter((k) => String(colorOf(k.color)) === String(a.color)).map((k) => at(k, t)).filter(Boolean).map((p) => [p.x, p.y, p.x - p.w / 2, p.y - p.h / 2, p.x + p.w / 2, p.y + p.h / 2, p.w * p.h])) }; },
    moving: async () => ({ ok: true, moves: things.map((k) => { const p = at(k, pc.now()); const q = at(k, pc.now() - 600); return p && q && Math.hypot(p.x - q.x, p.y - q.y) > 6 ? { ...p, vx: (p.x - q.x) / 0.6, vy: (p.y - q.y) / 0.6, color: colorOf(k.color) } : null; }).filter(Boolean) }),
    patch: async () => ({ ok: true, known: true, diff: o.diff === undefined ? 0.9 : o.diff }), ...(o.native || {}),
  };
  pc = computer({ controls: o.controls || [], native, changes: false }); pc.at = (k, t = pc.now()) => at(things[k], t); pc.pass = (ms) => { const end = pc.now() + ms; return until(() => pc.now() >= end, 200000); }; return pc;
}
const clicked = (pc) => { const c = pc.calls.filter((x) => x[0] === 'click').pop(); return c && c[1]; };

test('live: a click on an older picture hits the thing where it is by then', async () => {
  let when = 0; const pc = moves([{ color: 'red', at: (t) => [100 + (t * 0.05) % 600, 250] }, { color: 'red', at: (t) => [700 - (t * 0.05) % 600, 400] }], { native: { clickAt: async (o) => { when = pc.now(); pc.calls.push(['click', o]); return { ok: true }; } } });
  await pc.begin('press what moves'); await pc.pass(1500); const f = pc.frames[pc.frames.length - 1]; const was = pc.at(0, f.capturedAt); await pc.pass(2500);
  const r = await pc.do('click', { target: 'the red square', x: Math.round(was.x), y: Math.round(was.y) }); assert.strictEqual(r.ok, true, JSON.stringify(r)); const c = clicked(pc); const is = pc.at(0, when);
  assert.ok(Math.abs(c.x - is.x) <= 22 && Math.abs(c.y - is.y) <= 22, `clicked ${c.x} ${c.y}, it was at ${Math.round(is.x)} ${is.y}`); assert.ok(Math.abs(c.x - was.x) > 60, 'not the old place'); await pc.end();
});

test('live: a control that still stands there is clicked where it stands, whatever went by behind it; what has gone is not clicked at all', async () => {
  const past = [{ color: 'red', at: (t) => [100 + t * 0.05, 250] }]; let pc = moves(past, { diff: 0.05, controls: [button('Play', 250, 250)] }); await pc.begin('play it'); await pc.pass(3000 - (pc.now() - 1000)); 
  const f = { x: 250, y: 250 }; const r = await pc.do('click', { target: 'the round thing', ...f }); assert.strictEqual(r.ok, true, JSON.stringify(r)); assert.deepStrictEqual([clicked(pc).x, clicked(pc).y], [250, 250]); await pc.end();
  pc = moves([{ color: 'red', at: (t) => (t < 4000 ? [100 + t * 0.05, 250] : null) }, { color: 'red', at: (t) => [400 + 200 * Math.sin(t / 900), 450] }]); await pc.begin('press what moves'); await pc.pass(500); const g = pc.frames[pc.frames.length - 1]; const was = pc.at(0, g.capturedAt); await pc.pass(6000);
  const q = await pc.do('click', { target: 'the red square', x: Math.round(was.x), y: 250 }); assert.strictEqual(q.ok, false); assert.strictEqual(q.stale, true); assert.strictEqual(pc.clicks(), 0); await pc.end();
});

test('what lay at a place is under the first thing that closed over it, and goes along with that one, whatever passes there later', async () => {
  const lid = (t) => (t < 2600 ? [300, 250] : t < 2900 ? [300, 250 + (t - 2600) / 6] : t < 4200 ? [300, 300] : [Math.min(700, 300 + (t - 4200) * 0.4), 300]); // set down on it, rests, is moved away
  const other = (t) => [Math.max(120, 700 - Math.max(0, t - 4200) * 0.4), 380 - Math.min(80, Math.max(0, t - 4200) * 0.2)]; const s = screen([{ color: 'red', at: (t) => (t < 1200 ? [300, 300 - Math.min(50, t / 10)] : lid(t)) }, { color: 'red', at: other }]);
  s.live.start(); await s.go(2300); const taken = s.now(); await s.go(4500); const p = s.live.where({ x: 300, y: 312 }, taken); assert.ok(p, 'it is known where it is'); assert.ok(inside(p, s.place(0)), JSON.stringify([p, s.place(0), s.place(1)])); await s.end();
});
