'use strict';
/**
 * The pointer stays on a thing that moves, by the live eyes (live-things.js): for a computer whose helper cannot do that by itself. It answers like the `react` of the Mac's helper:
 * start({ x, y, at, hold, click, ms }), status() → { ok, on, spots, why, done, lagMs, lostMs }, stop().
 */
const STEP = 16; const LOST = 1500; const RESTS = 700; /* it has gone somewhere, and it and all that moved with it stand still for so long: that was it */ const PAUSE = 2600; /* it was only lifted and set down again, or has not moved at all: what is announced may still begin */ const UNTOLD = 6000; /* the words it was to wait for do not come */ const STILL = 10; /* points a second */ const AHEAD = 30; /* ms until a move is seen on the screen */

function createChase({ live, hand, shown = null, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  let cur = null;
  async function follow(o, own) {
    const held = live.take({ x: o.x, y: o.y }, o.at); let last = { x: o.x, y: o.y }; let seen = now(); let moved = false; let rest = 0; let down = false; let first = null; let went = false; let cue = o.cue && shown ? 0 : -1; let asking = false; // cue: 0 the words are not there yet, 1 they are, -1 none are waited for
    const ask = () => { if (cue !== 0 || asking) return; asking = true; Promise.resolve().then(() => shown(o.cue)).then((up) => { if (up && cue === 0) cue = 1; }, () => { cue = -1; }).then(() => sleep(80)).then(() => { asking = false; }); };
     const end = now() + (Number(o.ms) || 30000);
    try {
      for (;;) {
        if (own.off) { own.why = 'stopped'; return; } if (now() > end) { own.why = 'time'; return; } const t = now(); const p = held(AHEAD);
        if (p && p.gone) { own.lostMs = t - seen; if (own.lostMs > LOST) { own.why = 'it went out of sight'; return; } await sleep(STEP); continue; }
        if (p) { seen = t; own.lostMs = 0; if (Math.hypot(p.vx, p.vy) > STILL || p.moved >= 6) moved = true; first = first || { x: p.x, y: p.y }; went = Math.hypot(p.x - first.x, p.y - first.y) > 1.2 * Math.max(p.w || 0, p.h || 0, 20); last = { x: Math.round(p.x), y: Math.round(p.y) }; rest = Math.hypot(p.vx, p.vy) > STILL ? 0 : rest || t; } else rest = rest || t; // nothing that moves is there (yet): the place itself is held
        const b = own.spots[own.spots.length - 1];
        if (!o.click && (!b || b[0] !== last.x || b[1] !== last.y || !down)) {
          if (o.hold && !down) { await hand({ do: 'move', ...last }); await hand({ do: 'down', ...last }); down = true; } else await hand({ do: 'move', ...last });
          const l = now() - t; own.lagMs = l; own.lagMax = Math.max(own.lagMax, l);
        }
        if (!b || b[0] !== last.x || b[1] !== last.y) { own.spots.push([last.x, last.y]); if (own.spots.length > 40) own.spots.shift(); }
        if (o.click) ask(); const still = rest ? Math.min(t - rest, live.calm ? live.calm() : Infinity) : 0;
        if (o.click && rest && still >= (cue === 1 ? 60 : cue === 0 ? UNTOLD : moved && went ? RESTS : PAUSE)) { await hand({ do: 'move', ...last }); await hand({ do: 'click', ...last }); own.done = true; own.why = 'done'; return; }
        await sleep(STEP);
      }
    } catch (e) { own.why = String((e && e.message) || e).slice(0, 160); } finally { if (down) await Promise.resolve(hand({ do: 'up', ...last })).catch(() => null); own.on = false; }
  }
  const tell = (c) => (c ? { ok: true, on: c.on, spots: c.spots.slice(-8), why: c.why, done: c.done, lagMs: c.lagMs, lagMax: c.lagMax, lostMs: c.lostMs } : { ok: true, on: false, spots: [], why: '' });
  return {
    async start(o) {
      if (o.x == null || o.y == null) return { ok: false, error: 'say where it is in your picture: follow X Y' };
      if (o.same) { const p = cur && cur.on && cur.held && live.where({ x: o.x, y: o.y }, o.at); const b = p && !p.gone && cur.spots[cur.spots.length - 1]; return { ok: true, same: !!(b && Math.hypot(p.x - b[0], p.y - b[1]) < 24) }; }
      const p = live.where({ x: o.x, y: o.y }, o.at); if (p && p.gone) return { ok: false, code: 'gone', error: 'what moved there is out of sight now; look at the fresh frame' };
      await this.stop(); const own = { on: true, off: false, spots: [], why: '', done: false, lagMs: 0, lagMax: 0, lostMs: 0, held: true }; cur = own; own.run = follow(o, own); return { ok: true, on: true };
    },
    status: async () => tell(cur),
    async stop() { const c = cur; if (c && c.on) { c.off = true; await c.run; } return tell(c); },
  };
}
module.exports = { createChase };
