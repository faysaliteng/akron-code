'use strict';
require('./helpers/seal');
// The pointer stays on a thing that moves, by the live eyes: what a Windows PC does where the Mac's helper follows by itself. Made-up eyes, hand and clock.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createLiveThings } = require('../src/live-things');
const { createChase } = require('../src/live-chase');
const { colorOf } = require('../src/colors');

function rig(things) {
  let t = 1e6; const t0 = t; let over = false; const wake = []; const did = []; const now = () => t; const sleep = (ms) => new Promise((ok) => { wake.push({ at: t + Math.max(1, ms), ok }); }); let f = 0;
  const at = (k, ms) => { const p = k.at(ms); return p && { x: p[0], y: p[1], w: 44, h: 44 }; };
  const live = createLiveThings({ now, sleep, state: () => (over ? 'over' : 'go'), area: () => 1e6,
    eyes: async (q) => { await sleep(14); const ms = t - t0 - 12; return { ok: true, frame: ++f, at: t0 + ms, saw: q.ask.map((a) => things.filter((k) => String(colorOf(k.color)) === String(a.color)).map((k) => at(k, ms)).filter(Boolean).map((p) => [p.x, p.y, p.x - 22, p.y - 22, p.x + 22, p.y + 22, 1900])) }; },
    moving: async () => things.map((k) => { const p = at(k, t - t0); const q = at(k, t - t0 - 600); return p && q && Math.hypot(p.x - q.x, p.y - q.y) > 6 ? { ...p, vx: 0, vy: 0, color: colorOf(k.color) } : null; }).filter(Boolean) });
  const chase = createChase({ live, now, sleep, hand: async (q) => { await sleep(3); did.push({ ...q, t: t - t0 }); return { ok: true }; } });
  const go = async (ms) => { const end = t + ms; for (;;) { for (let i = 0; i < 14; i++) await null; wake.sort((a, b) => a.at - b.at); if (!wake.length || wake[0].at > end) break; const w = wake.shift(); t = Math.max(t, w.at); w.ok(); } t = end; };
  return { live, chase, go, did, now, place: (k, ms = t - t0) => at(things[k], ms), t0, end: async () => { over = true; await go(2500); } };
}
const swing = (x, y, far, ms) => (t) => [x + far * Math.sin(t / ms), y + far / 3 * Math.cos(t / ms * 1.3)];

test('the pointer stays on a thing that moves, with the button held, for longer than its way is remembered', async () => {
  const s = rig([{ color: 'red', at: swing(600, 400, 260, 900) }, { color: 'red', at: swing(600, 760, 260, 700) }]); s.live.start(); await s.go(2500); const at = s.now(); const was = s.place(0); await s.go(2000);
  const st = s.chase.start({ x: was.x, y: was.y, at, hold: true, ms: 30000 }); await s.go(50); assert.equal((await st).ok, true); await s.go(20000);
  const moves = s.did.filter((d) => d.do === 'move'); const off = moves.slice(3).map((d) => { const p = s.place(0, d.t + 15); return Math.hypot(d.x - p.x, d.y - p.y); }).sort((a, b) => a - b);
  assert.ok(moves.length > 400, `${moves.length} moves`); assert.ok(off[Math.floor(off.length * 0.95)] < 22, `on it: ${off[Math.floor(off.length / 2)].toFixed(1)}, ${off[Math.floor(off.length * 0.95)].toFixed(1)}`); assert.equal(s.did.filter((d) => d.do === 'down').length, 1);
  const e = s.chase.stop(); await s.go(100); await e; assert.equal(s.did[s.did.length - 1].do, 'up'); assert.equal((await s.chase.status()).on, false); await s.end();
});

test('it is clicked once it has come to rest, and let go of when it has gone', async () => {
  let s = rig([{ color: 'blue', at: (t) => (t < 6000 ? [200 + t * 0.08, 300] : [680, 300]) }]); s.live.start(); await s.go(2500); const at = s.now(); const was = s.place(0); await s.go(1500);
  let st = s.chase.start({ x: was.x + 10, y: was.y, at, click: true, ms: 20000 }); await s.go(20); await st; await s.go(1500); assert.equal(s.did.length, 0, 'not while it moves'); await s.go(2500); const c = s.did.find((d) => d.do === 'click'); assert.ok(c && Math.abs(c.x - 690) <= 4 && Math.abs(c.y - 300) <= 4, JSON.stringify(c)); assert.equal((await s.chase.status()).done, true); await s.end();
  s = rig([{ color: 'blue', at: (t) => (t < 5000 ? [200 + t * 0.08, 300] : null) }, { color: 'blue', at: swing(600, 700, 150, 800) }]); s.live.start(); await s.go(2500); const was2 = s.place(0); const at2 = s.now(); await s.go(500);
  st = s.chase.start({ x: was2.x, y: was2.y, at: at2, hold: true, ms: 20000 }); await s.go(20); await st; await s.go(6000); const e = await s.chase.status(); assert.equal(e.on, false); assert.match(e.why, /out of sight/); assert.equal(s.did[s.did.length - 1].do, 'up'); await s.end();
});

test('a thing that has not moved yet is held where it is, and followed when it goes', async () => {
  const s = rig([{ color: 'green', at: (t) => [t < 6000 ? 300 : 300 + (t - 6000) * 0.1, 300] }]); s.live.start(); await s.go(3000); const st = s.chase.start({ x: 300, y: 300, at: s.now() - 500, hold: true, ms: 20000 }); await s.go(20); assert.equal((await st).ok, true); await s.go(8000);
  const l = s.did.filter((d) => d.do === 'move').pop(); const p = s.place(0, l.t); assert.ok(Math.abs(l.x - p.x) < 22, `${l.x} ${p.x}`); const e = s.chase.stop(); await s.go(100); await e; const u = s.did[s.did.length - 1]; assert.equal(u.do, 'up'); assert.ok(Math.abs(u.x - s.place(0, u.t).x) < 22 && Math.abs(u.y - 300) < 4, `let go of at its place, not elsewhere: ${JSON.stringify(u)}`); await s.end();
});

test('a thing that was only lifted and set down again is not clicked yet: only when it has gone somewhere and all that moves has come to rest', async () => {
  const way = (t) => (t < 1000 ? [200, 300] : t < 1300 ? [200, 300 - (t - 1000) / 6] : t < 1800 ? [200, 250] : t < 2100 ? [200, 250 + (t - 1800) / 6] : t < 3300 ? [200, 300] : t < 4300 ? [200 + (t - 3300) * 0.4, 300] : [600, 300]); // up, down, 1.2 s of rest, then off to its new place
  const last = (t) => (t < 4300 ? [800, 500] : t < 5600 ? [800 - (t - 4300) * 0.2, 500] : [540, 500]); const r = rig([{ color: 'red', at: way }, { color: 'red', at: last }]); r.live.start(); await r.go(1700); const p = r.place(0); await r.chase.start({ x: p.x, y: p.y, at: r.now(), click: true, ms: 20000 });
  await r.go(8000); const c = r.did.filter((d) => d.do === 'click'); assert.equal(c.length, 1); assert.ok(c[0].t > 5600, `not before the other one rests too: ${c[0].t}`); assert.ok(Math.abs(c[0].x - 600) < 20 && Math.abs(c[0].y - 300) < 20, JSON.stringify(c)); await r.end();
});
