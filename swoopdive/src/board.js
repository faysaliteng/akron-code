'use strict';
/**
 * Things in rows with one place empty, where only what stands beside that place can go there: a sliding puzzle, letters or pictures with names
 * that have to come into an order. The way there is twenty moves long and nobody finds it by looking, but a computer does in a moment. So the AI
 * says how they shall stand, and the hands look how they stand, find the way and click it. Nothing here knows which order is the right one.
 */
const EMPTY = /^(?:_+|□|⬜|\(?(?:empty|blank|gap|hole|space|none|nothing)\)?)$/i; const plain = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();

/** "1 3 / 2 _" as rows of names, '' for the empty place. Names of several words are parted by | or a comma. Null when it is no such thing. */
function readRows(t) {
  const rows = String(t || '').trim().replace(/^\[+|\]+$/g, '').split(/\s*(?:\/|;|\n|\]\s*,\s*\[)\s*/).map((r) => r.replace(/^[|\s]+|[|\s]+$/g, '')).filter(Boolean).map((r) => (r.includes('|') ? r.split('|') : r.includes(',') ? r.split(',') : r.split(/\s+/)).map((x) => x.trim().replace(/^["“'‘](.*)["”'’]$/, '$1').trim()).map((x) => (EMPTY.test(x) ? '' : x)));
  const all = rows.flat(); return all.length >= 4 && all.length <= 100 && all.filter((x) => !x).length === 1 ? rows : null;
}
/** Rows as they are said, the same way they are read. */
const sayRows = (rows) => { const wide = rows.flat().some((x) => /[\s,/|;]/.test(x)); return rows.map((r) => r.map((x) => x || '_').join(wide ? ' | ' : ' ')).join(' / '); };

/** Numbers that lie close together are one row or column. */
function lanes(l, near) { const out = []; for (const v of [...l].sort((a, b) => a - b)) { const g = out[out.length - 1]; if (g && v - g[g.length - 1] <= near) g.push(v); else out.push([v]); } return out.map((g) => g.reduce((a, b) => a + b, 0) / g.length); }
const even = (l, size) => { if (l.length < 2) return false; const d = l.slice(1).map((v, i) => v - l[i]); const m = d.reduce((a, b) => a + b, 0) / d.length; return d.every((x) => Math.abs(x - m) <= Math.max(3, m * 0.12)) && m >= size * 0.9 && m <= size * 1.7; };
/** `items`: `{ name, kind, x, y, w, h }`. The board that things of one size make when they fill evenly spaced rows and columns but for one place: `{ rows, at }`, `at[r][c]` the middle of each place. */
function boardOf(items, least = 5) {
  let left = items.filter((i) => i.name && i.w >= 12 && i.h >= 12); let best = null;
  while (left.length >= Math.max(3, least)) {
    // Of one kind and size, and each the neighbour of another one: a button of that size somewhere else does not belong to them. A long table is none, and is not gone through.
    const a = left[0]; const size = (b) => a.kind === b.kind && Math.abs(a.w - b.w) <= a.w * 0.12 + 2 && Math.abs(a.h - b.h) <= a.h * 0.12 + 2; const alike1 = left.filter(size); if (alike1.length < Math.max(3, least) || alike1.length > 120) { left = left.filter((b) => !size(b)); continue; }
    const like = [a]; const rest = new Set(alike1); rest.delete(a); for (const q of like) for (const b of rest) if ((Math.abs(q.x - b.x) <= a.w * 1.75 && Math.abs(q.y - b.y) <= a.h * 0.3) || (Math.abs(q.y - b.y) <= a.h * 1.75 && Math.abs(q.x - b.x) <= a.w * 0.3)) { like.push(b); rest.delete(b); } const mine = new Set(like); left = left.filter((b) => !mine.has(b)); if (like.length < Math.max(3, least) || like.length > 99) continue;
    const xs = lanes(like.map((b) => b.x), a.w * 0.3); const ys = lanes(like.map((b) => b.y), a.h * 0.3); if (xs.length < 2 || ys.length < 2 || xs.length * ys.length !== like.length + 1 || !even(xs, a.w) || !even(ys, a.h)) continue;
    const near = (l, v) => l.reduce((m, q, i) => (Math.abs(q - v) < Math.abs(l[m] - v) ? i : m), 0); const rows = ys.map(() => xs.map(() => '')); let two = false; for (const b of like) { const r = near(ys, b.y); const c = near(xs, b.x); if (rows[r][c]) two = true; rows[r][c] = b.name; }
    if (!two && (!best || like.length > best.n)) best = { n: like.length, rows, at: ys.map((y) => xs.map((x) => [Math.round(x), Math.round(y)])) };
  }
  return best && { rows: best.rows, at: best.at };
}
/** The board among the controls of a window (`elements`, as the tree gives them), its places on the picture `frame`. `names`: only things that are called so. */
function boardIn(elements, frame, names = null) {
  const k = Number(frame && frame.scale) || 1; const only = names && new Set(names.map(plain)); const seen = new Set(); const items = [];
  for (const e of elements || []) { const name = String(e.label || e.value || '').replace(/\s+/g, ' ').trim(); if (!name || name.length > 60 || e.off || !e.frame || e.secure || (only && !only.has(plain(name)))) continue; const x = (e.frame.x + e.frame.w / 2 - (frame.originX || 0)) * k; const y = (e.frame.y + e.frame.h / 2 - (frame.originY || 0)) * k; const id = `${plain(name)}@${Math.round(x / 8)},${Math.round(y / 8)}`; if (seen.has(id)) continue; seen.add(id); items.push({ name, kind: /button|link|cell/.test(e.kind || '') ? 'press' : e.kind, x, y, w: e.frame.w * k, h: e.frame.h * k }); } // a button and the word on it are one thing
  return boardOf(items, names ? 3 : 5);
}

/** The cheapest way on, or a good one at once with a `weight` above 1. `s`: a number on each place, 0 the empty one; `cost(v, i)`: how far number v on place i is from where it belongs; `over(s)`: is it done; `fixed`: places that stay as they are. */
function search(s0, R, C, { weight, most, cost, over, fixed = null }) {
  const heap = []; let low = Infinity; let kept = 1; const add = (q) => { const f = Math.round((q.g + weight * q.h) * 2); (heap[f] = heap[f] || []).push(q); if (f < low) low = f; }; const key = (s) => String.fromCharCode(...s);
  const best = new Map([[key(s0), 0]]); add({ s: s0, z: s0.indexOf(0), g: 0, h: s0.reduce((n, v, i) => n + cost(v, i), 0), up: null });
  for (;;) {
    while (low < heap.length && !(heap[low] && heap[low].length)) low++; if (low >= heap.length || kept > most) return null; const q = heap[low].pop(); if (best.get(key(q.s)) < q.g) continue;
    if (!q.h && over(q.s)) { const l = []; for (let x = q; x.up; x = x.up) l.push(x.z); return { way: l.reverse(), s: q.s }; }
    const r = Math.floor(q.z / C); const c = q.z % C;
    for (const [y, x] of [[r - 1, c], [r + 1, c], [r, c - 1], [r, c + 1]]) { const i = y * C + x; if (y < 0 || x < 0 || y >= R || x >= C || (fixed && fixed.has(i)) || (q.up && q.up.z === i)) continue; const s = q.s.slice(); const v = s[i]; s[q.z] = v; s[i] = 0; const g = q.g + 1; const k = key(s); if (best.has(k) && best.get(k) <= g) continue; best.set(k, g); kept++; add({ s, z: i, g, h: q.h - cost(v, i) + cost(v, q.z), up: q }); }
  }
}
/** The places to click, one after the other, `[row, column]` each, until `rows` stand as `wanted`; [] when they do, null when there is no way. The shortest one up to nine places, a good one on larger boards. */
function wayTo(rows, wanted) {
  const R = rows.length; const C = rows[0].length; const n = R * C; const from = rows.flat().map(plain); const to = wanted.flat().map(plain); if (from.length !== n || to.length !== n || R < 2 || C < 2 || [...from].sort().join('\n') !== [...to].sort().join('\n')) return null;
  const dist = (i, j) => Math.abs(Math.floor(i / C) - Math.floor(j / C)) + Math.abs((i % C) - (j % C));
  // Each thing gets the place it goes to; of several with one name, the nearest that is free.
  const goal = new Array(n).fill(-1); const taken = new Set(); const pairs = []; from.forEach((x, i) => to.forEach((y, j) => { if (x === y) pairs.push([dist(i, j), i, j]); })); for (const [, i, j] of pairs.sort((a, b) => a[0] - b[0])) if (goal[i] < 0 && !taken.has(j)) { goal[i] = j; taken.add(j); }
  // Half of all orders can never be reached, unless two things have the same name and can change parts. That is known without trying.
  const empty = from.indexOf(''); let odd = dist(empty, goal[empty]) % 2; const seen = new Set(); for (let i = 0; i < n; i++) for (let j = i, k = 0; !seen.has(j); j = goal[j], k++) { seen.add(j); if (k) odd ^= 1; }
  if (odd) { const i = from.findIndex((x, k) => x && from.indexOf(x) !== k); if (i < 0) return null; const k = from.indexOf(from[i]); [goal[i], goal[k]] = [goal[k], goal[i]]; }
  // The number of a thing is the place it goes to, and one more; the empty place is 0 and belongs to `home`.
  let s = goal.map((j, i) => (i === empty ? 0 : j + 1)); const home = goal[empty]; let way = []; const all = (v, i) => (v ? dist(i, v - 1) : 0); const done = (x) => x.every((v, i) => (v ? v === i + 1 : i === home)); const fixed = new Set(); let top = 0; let bottom = R; let left = 0; let right = C;
  // A large board is put right from its edges, one row or column at a time, away from where the empty place shall be, until a small one is left.
  const edge = (places) => {
    const need = places.map((i) => i + 1); const lots = need.length > 2 ? [...need.slice(0, -2).map((v) => [v]), need.slice(-2)] : [need]; const had = [];
    for (const lot of lots) { had.push(...lot); const mine = new Set(had); const f = search(s.map((v) => (!v || mine.has(v) ? v : 999)), R, C, { weight: 1.5, most: 200000, cost: (v, i) => (v && v !== 999 ? dist(i, v - 1) : 0), over: () => true, fixed }); if (!f) return false; for (const i of f.way) { const z = s.indexOf(0); s = s.slice(); s[z] = s[i]; s[i] = 0; } way.push(...f.way); }
    places.forEach((i) => fixed.add(i)); return true;
  };
  while ((bottom - top) * (right - left) > 12) {
    const across = bottom - top >= right - left; const r0 = Math.floor(home / C); const c0 = home % C; const range = (a, b) => Array.from({ length: b - a }, (_, k) => a + k);
    const lane = across ? (r0 !== top ? top++ : --bottom) : c0 !== left ? left++ : --right; if (!edge(across ? range(left, right).map((c) => lane * C + c) : range(top, bottom).map((r) => r * C + lane))) return null;
  }
  // There is one, that is known by now: what the shorter search does not find in time, a rougher one does.
  let end = null; for (const weight of n <= 9 ? [1, 3] : [1.5, 3, 8]) if ((end = search(s, R, C, { weight, most: weight < 3 ? 150000 : 400000, cost: all, over: done, fixed }))) break; return end ? [...way, ...end.way].map((i) => [Math.floor(i / C), i % C]) : null;
}
/** The order that is wanted, in the shape the board has: written in one row it is meant all the same. */
const shaped = (wanted, rows) => { const all = wanted.flat(); const C = rows[0].length; return all.length === rows.length * C ? rows.map((_, r) => all.slice(r * C, r * C + C)) : null; };
/** What does not fit in an order that is wanted, in words, or '' when it is made of just the things on the board: said before anything is clicked. */
function amiss(rows, wanted) {
  const count = (l) => l.reduce((m, x) => m.set(plain(x), (m.get(plain(x)) || 0) + 1), new Map()); const [is, will] = [rows, wanted].map((r) => count(r.flat().filter(Boolean))); const say = (x) => `“${x}”`; const few = (l) => l.slice(0, 6).map(say).join(', ') + (l.length > 6 ? ' and more' : '');
  const gone = [...is.keys()].filter((x) => !will.has(x)); const strange = [...will.keys()].filter((x) => !is.has(x)); const more = [...will.keys()].filter((x) => is.has(x) && will.get(x) > is.get(x)); const less = [...is.keys()].filter((x) => will.has(x) && will.get(x) < is.get(x));
  return [gone.length && `${few(gone)} ${gone.length > 1 ? 'are' : 'is'} missing in it`, strange.length && `${few(strange)} ${strange.length > 1 ? 'are' : 'is'} not on the board`, more.length && `${few(more)} ${more.length > 1 ? 'stand' : 'stands'} in it too often`, less.length && `${few(less)} ${less.length > 1 ? 'stand' : 'stands'} in it too seldom`].filter(Boolean).join(', ');
}
const alike = (a, b) => a.flat().map(plain).join('\n') === b.flat().map(plain).join('\n');
module.exports = { readRows, sayRows, boardOf, boardIn, wayTo, shaped, amiss, alike };
