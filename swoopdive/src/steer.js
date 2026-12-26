'use strict';
/**
 * Steering: something on the screen moves with the arrow keys, and it has to get to something else, round what is in its way. A model
 * cannot be asked for every move, so it says what goes where, and the hands do it picture by picture: find the thing, find the goal, plan
 * the way over the free ground, press one key, see what it did. Nothing here knows a game; it only sees colored shapes.
 */
const { nameOfColor } = require('./colors');
const KEYS = { arrows: { u: 'up', d: 'down', l: 'left', r: 'right' }, wasd: { u: 'w', d: 's', l: 'a', r: 'd' } };
const WAYS = { u: [0, -1], d: [0, 1], l: [-1, 0], r: [1, 0] }; const BACK = { u: 'd', d: 'u', l: 'r', r: 'l' };
const mid = (s) => ({ x: s.x + s.w / 2, y: s.y + s.h / 2 }); const far = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const tint = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
const holds = (s, p) => p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h;
/** The smallest shape at a place, or the one right beside it. */
function shapeAt(shapes, p) {
  const on = shapes.filter((s) => holds(s, p)).sort((a, b) => a.w * a.h - b.w * b.h)[0]; const near = shapes.filter((s) => s.w < 200 && s.h < 200).map((s) => ({ s, d: far(mid(s), p) })).sort((a, b) => a.d - b.d)[0];
  return on && on.w < 240 && on.h < 240 ? on : near && near.d < 60 ? near.s : on || null;
}
/** What something stands on: the smallest big shape round it. */
const groundOf = (shapes, p, size) => shapes.filter((s) => s.w > size * 2.5 && s.h > size * 2.5 && holds(s, p)).sort((a, b) => a.w * a.h - b.w * b.h)[0] || null;
/** What stands at a place, by the color it was told in: the look is a moment old, and what moves has gone on since. Then it is the only one of that color on the same ground.
 * `late`: nothing has that color any more, but something small stands right there: then it glows, or its color lies between two names. */
function found(shapes, p, color, small, late) {
  const fits = (s) => !!s && (!small || (s.w < 240 && s.h < 240)); const on = shapeAt(shapes, p); if (fits(on) && (!color || nameOfColor(on.color) === color)) return on;
  const l = color ? shapes.filter((s) => s.w < 240 && s.h < 240 && nameOfColor(s.color) === color).filter((s) => { const g = groundOf(shapes, p, Math.max(s.w, s.h)); return !g || holds(g, mid(s)); }) : []; return l.length === 1 ? l[0] : fits(on) && (!color || (late && !l.length && on.w < 240 && on.h < 240)) ? on : null;
}
const hue = (s) => nameOfColor(s.color).replace(/^(?:light|dark) /, '');
const kin = (s, m) => tint(s.color, m.color) <= 60 && s.w <= m.w * 1.6 && s.w >= m.w * 0.6 && s.h <= m.h * 1.6 && s.h >= m.h * 0.6;

/** `times`: how many of them it goes to; 0: to the one that was named, and on as long as another one comes up when it got there. */
function createSteer({ from, to, looks = '', goalLooks = '', times: often = 1, keys = 'arrows', lostMs = 1500, slowMs = 600, nextMs = 500 }) {
  const open = !often; const times = often || 1; let stood = []; let room = null; // `stood`: what was there already of that kind when it got to one; `room`: the ground both stand on
  const names = KEYS[keys] || KEYS.arrows; let me = null; let goal = null; let got = 0; let heading = ''; let step = 0; let movedAt = 0; let alone = 0; let press = null; let lost = 0; let none = 0; let idle = 0; let presses = 0; let trial = 0; let steps = false; let away = 0; let since = 0; let before = null; let own = 0; let glides = false; let bare = 0; let upon = 0; let home = null; let jumps = 0; let near = false; let last = []; let led = false;
  /** The first move of the shortest way from the thing to the goal; without a way the move with the most room. */
  function plan(shapes, here, there, cell) {
    const field = shapes.filter((s) => s.w > cell * 2.5 && s.h > cell * 2.5 && holds(s, here) && holds(s, there)).sort((a, b) => a.w * a.h - b.w * b.h)[0] || null;
    const walls = shapes.filter((s) => s !== me && s !== goal && !holds(s, here) && !holds(s, there) && Math.max(s.w, s.h) >= cell * 0.35 && (!field || s.w * s.h < field.w * field.h * 0.7) && !kinGoal(s)).map((s) => ({ x: s.x + Math.min(s.w, cell) * 0.12, y: s.y + Math.min(s.h, cell) * 0.12, w: s.w - Math.min(s.w, cell) * 0.24, h: s.h - Math.min(s.h, cell) * 0.24 }));
    const half = cell * 0.36; const free = (i, j) => { const x = here.x + i * cell; const y = here.y + j * cell; if (field && (x < field.x + cell * 0.3 || y < field.y + cell * 0.3 || x > field.x + field.w - cell * 0.3 || y > field.y + field.h - cell * 0.3)) return false; return !walls.some((s) => x + half > s.x && x - half < s.x + s.w && y + half > s.y && y - half < s.y + s.h); };
    // What draws a tail behind it cannot turn right round; what has had nothing behind it for a while can.
    const tail = !!heading && !free(...WAYS[BACK[heading]]); bare = tail ? 0 : bare + 1; const order = [heading, 'r', 'l', 'u', 'd'].filter((w, i, a) => w && a.indexOf(w) === i && !(alone && bare < 8 && w === BACK[heading])); const seen = new Set(['0,0']); const todo = []; const room = {};
    for (const w of order) { const [i, j] = WAYS[w]; if (free(i, j)) { seen.add(`${i},${j}`); todo.push({ i, j, w }); room[w] = 1; } }
    for (let k = 0; k < todo.length && k < 6000; k++) {
      const q = todo[k]; if (Math.abs(here.x + q.i * cell - there.x) <= cell * 0.55 && Math.abs(here.y + q.j * cell - there.y) <= cell * 0.55) return q.w;
      for (const w of [q.w, 'r', 'l', 'u', 'd']) { const i = q.i + WAYS[w][0]; const j = q.j + WAYS[w][1]; const id = `${i},${j}`; if (Math.abs(i) > 70 || Math.abs(j) > 70 || seen.has(id) || !free(i, j)) continue; seen.add(id); room[q.w]++; todo.push({ i, j, w: q.w }); }
    }
    return Object.keys(room).sort((a, b) => room[b] - room[a])[0] || '';
  }
  const comes = (s) => !open || !stood.some((q) => far(mid(q), mid(s)) <= 6);
  const kinGoal = (s) => !!goal && kin(s, goal) && !(me && kin(s, me));
  const same2 = (a, b) => Math.abs(a.w - b.w) <= b.w * 0.15 + 1 && Math.abs(a.h - b.h) <= b.h * 0.15 + 1; const wayOf = (a, b) => { const dx = b.x - a.x; const dy = b.y - a.y; return Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'r' : 'l') : dy > 0 ? 'd' : 'u'; };
  /**
   * What was pointed at can be a piece that is only pulled along, the body behind a head: then the keys turn something else, and it comes after.
   * It is known by its walk: this piece steps to where another one of its size just stood, and that one has gone on another way. A box that is
   * pushed goes on the same way as the one that pushes it, so it never leads. Gives `{ from, now }` of what leads, or null.
   */
  function leader(shapes, was, here) {
    const size = Math.max(me.w, me.h); const jump = far(here, was); if (jump < size * 0.6 || jump > size * 2.2) return null;
    if (!shapes.some((s) => kin(s, goal) && far(mid(s), mid(goal)) <= 6)) return null; // everything was laid out anew: another page, or the goal was reached
    const ahead = last.find((s) => same2(s, me) && !(goal && kin(s, goal) && !kin(s, me)) && far(mid(s), here) <= size * 0.3); if (!ahead) return null;
    const on = shapes.filter((s) => kin(s, ahead) && same2(s, ahead) && !last.some((q) => kin(q, s) && far(mid(q), mid(s)) <= size * 0.3)).filter((s) => { const d = far(mid(s), here); return d >= jump * 0.6 && d <= jump * 1.4; });
    return on.length === 1 && wayOf(mid(ahead), mid(on[0])) !== wayOf(was, here) ? { from: mid(ahead), now: on[0] } : null;
  }
  /** One picture: `{ key }` to press now, `{ end, ok }` when it is over, `{}` to go on watching. */
  function see(shapes, t) { const v = look(shapes, t); last = shapes.filter((s) => s.w < 240 && s.h < 240); room = me && goal && !lost && !none && !away ? groundOf(shapes.filter((s) => holds(s, mid(goal))), mid(me), Math.max(me.w, me.h)) : null; return v; }
  /** The part of the screen in which all of it happens, once that is known: a small picture comes much faster than a large one. Null: the whole screen has to be looked at. */
  const area = () => { if (!room) return null; const m = Math.round(Math.max(me.w, me.h, step, 24)); return { x: room.x - m, y: room.y - m, w: room.w + 2 * m, h: room.h + 2 * m }; };
  function look(shapes, t) {
    if (!me) { // the first picture can be a half drawn one: it has to be the same thing twice, and nothing there means nothing for a moment
      since = since || t; const late = t - since >= 200; const a = found(shapes, from, looks, true, late); const b = found(shapes, to, goalLooks, false, late);
      if (!a || !b || a === b) { before = null; return t - since < 300 ? {} : { end: !a ? 'there is nothing to steer at the first place' : !b ? 'there is nothing to reach at the second place' : 'both places are the same thing', ok: false }; }
      if (!before || !kin(a, before)) { before = a; return {}; } me = a; goal = b; home = mid(a); movedAt = t;
    }
    let was = mid(me); const like = shapes.filter((s) => kin(s, me)).sort((a, b) => far(mid(a), was) - far(mid(b), was)); let next = like[0];
    // A picture can come while the page is half drawn. Something far off is only it when it has its color, stands on the same ground, and is still there a moment later.
    if (next && far(mid(next), was) > Math.max(me.w, me.h, step) * 2.2) { const ground = groundOf(shapes.filter((s) => !kin(s, goal) && holds(s, home)), mid(goal), Math.max(me.w, me.h)); next = like.find((s) => hue(s) === hue(me) && (!ground || holds(ground, mid(s)))); if (next) { away = away || t; if (t - away < 90) return {}; } } else if (next) away = 0;
    if (!next) { // both are gone right after they met: that was the last one, and the page went on
      lost = lost || t; const met = far(was, mid(goal)) <= (step || Math.max(me.w, me.h) + 2) * 1.7; if (met && got + 1 >= times && t - lost > 120) { got++; return { end: '', ok: true }; }
      if (t - lost <= lostMs) return {}; if (met) got++; return { end: 'it is no longer on the screen', ok: false };
    } lost = 0; away = 0;
    // All pieces in one color: something new of its kind right beside it, while its own place stays taken, is where it has gone.
    if (far(mid(next), was) < Math.max(me.w, me.h) * 0.3) { const size = Math.max(me.w, me.h); const born = like.filter((s) => { const d = far(mid(s), was); return d >= size * 0.6 && d <= size * 1.6 && !last.some((q) => kin(q, s) && far(mid(q), mid(s)) <= size * 0.3); }); if (born.length === 1 && last.length) next = born[0]; }
    const first = leader(shapes, was, mid(next)); if (first) { was = first.from; next = first.now; heading = ''; alone = 0; trial = 0; own = 0; }
    const here = mid(next); const jump = far(here, was); const going = press ? press.way : heading; me = next; const size = Math.max(me.w, me.h);
    if (jump >= Math.max(3, size * 0.08)) {
      const dx = here.x - was.x; const dy = here.y - was.y; const way = Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'r' : 'l') : dy > 0 ? 'd' : 'u';
      if (jump <= size * 2.2) { heading = way; if (jump > size * 0.6) step = step ? (step + jump) / 2 : jump; own = press ? jump : own + jump;
        if (!press) { if (alone || own > Math.max(size, step) * 1.5) alone++; else glides = true; } else if (!alone && !steps && press.way === way) trial = t; } // more than one place without a key: it goes by itself. Less: it glides to the next one
      else { heading = ''; alone = 0; trial = 0; jumps++; near = far(was, mid(goal)) <= (step || size + 2) * 1.7; } // a longer jump: it was put back to the start
      movedAt = t; press = null; idle = 0;
    }
    // Got there: right at the goal when that went. Also when everything was laid out anew at that very moment and it stands somewhere else by now: then its next step was the goal.
    const cell = step || size + 2; const old = mid(goal); const goals = shapes.filter((s) => s !== me && kin(s, goal) && !kin(s, me)); const same = goals.find((s) => far(mid(s), old) <= Math.max(6, cell * 0.2));
    if (same) { goal = same; none = 0; } else {
      if (far(here, old) <= cell * 1.7 || (going && far(was, old) <= cell * 1.7 && far({ x: was.x + WAYS[going][0] * cell, y: was.y + WAYS[going][1] * cell }, old) <= cell * 0.75)) { got++; if (!open && got >= times) return { end: far(here, old) <= cell * 1.7 ? '' : 'everything was laid out anew', ok: true }; const ground = groundOf(shapes, here, cell); if (open) stood = last.filter((s) => kin(s, goal) && far(mid(s), old) > Math.max(6, cell * 0.2)); const on = goals.filter((s) => (!ground || holds(ground, mid(s))) && comes(s)); const n = (on.length || open ? on : goals).sort((a, b) => far(mid(a), here) - far(mid(b), here))[0]; if (n) goal = n; else { goal = { ...goal, x: -1e5, y: -1e5 }; none = t; } }
      else if (none && open && got) { const n = goals.filter(comes).sort((a, b) => far(mid(a), here) - far(mid(b), here))[0]; if (n) { goal = n; none = 0; } else if (t - none > nextMs) return { end: '', ok: true }; }
      else if (goals.length) { goal = goals.sort((a, b) => far(mid(a), old) - far(mid(b), old))[0]; none = 0; } else { none = none || t; if (t - none > lostMs) return got ? { end: 'there is no other one', ok: true } : { end: 'the goal is no longer on the screen', ok: false }; }
      if (none) return {};
    }
    const there = mid(goal);
    // A goal that can still be seen under the thing: standing on it is having got there, also when nothing on the page answers.
    if (same && holds(goal, here) && far(here, there) <= cell * 0.55) { upon = upon || t; if (t - upon > 400) { got++; return open || got >= times ? { end: '', ok: true } : { end: 'it stands on it and nothing else comes', ok: false }; } if (!alone) return {}; } else upon = 0;
    const want = plan(shapes, here, there, cell);
    if (press && t - press.at < (alone ? slowMs : 220)) return {}; // the key before has not shown yet what it does
    if (glides && !alone && movedAt === t) return {}; // still on its way to the next place
    if (press && alone && press.way === want && far(here, there) <= cell * 1.7 && t - movedAt < 3000) return {}; // it stands still right before the goal, and the turn was told already
    // Does it go on by itself, or one step for each key? That is found out once, by waiting. What goes by itself then only gets a key when it has to turn:
    // one key too many can land on the page that comes next.
    if (trial && !alone && !steps && want === heading) { if (t - trial < slowMs * 1.5) return {}; steps = true; }
    if (!want) return t - movedAt > 4000 ? { end: 'there is no free way', ok: false } : {};
    // It goes there by itself. When it stands still right before the goal, it has most likely got there, and what comes next is on its way.
    if (want === heading && alone && t - movedAt < (far(here, there) <= cell * 1.7 ? 3000 : slowMs * 1.6)) return {};
    // No key moves it, and one single thing of its size touches it, the only one of its kind: that is the one that listens.
    if (press && press.way === want && idle >= 3 && !step && !heading && !led) { led = true; const size = Math.max(me.w, me.h); const by = shapes.filter((s) => s !== me && same2(s, me) && !kin(s, goal) && far(mid(s), here) <= size * 1.2); if (by.length === 1 && shapes.filter((s) => s !== me && kin(s, by[0])).length === 1) { me = by[0]; press = null; idle = 0; movedAt = t; return {}; } }
    if (press && press.way === want && ++idle > 14) return { end: `the ${keys === 'wasd' ? 'letters' : 'arrow keys'} do not move it`, ok: false };
    press = { way: want, at: t }; presses++; return { key: names[want] };
  }
  /** The page is gone. What was right before it when that happened, it has reached. `late`: that was found out only after the new page had been seen. */
  const left = (late) => { if (late && jumps) { if (near) got++; near = false; } else if (me && goal && far(mid(me), mid(goal)) <= (step || Math.max(me.w, me.h) + 2) * 1.7) got++; return got; };
  return { see, area, left, still: (t) => (movedAt ? t - movedAt : 0), gone: () => lost > 0, done: () => got, jumps: () => jumps, presses: () => presses };
}
module.exports = { createSteer, shapeAt };
