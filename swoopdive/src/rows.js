'use strict';
/**
 * Two controls that read alike, such as "Remove" in every row of a list: what tells them apart is what stands beside
 * each of them. When the first row is taken away, the next one moves up under the pointer; a click that was planned for
 * the second row would then take the third one.
 */
const BETWEEN = /(?:[^\p{L}\p{Mn}\p{Mc}\p{N}]|[\uFE00-\uFE0F])+/gu; // what is no word: a vowel sign belongs to its word, without it two Hindi, Bengali or Thai names read alike
const plain = (t) => String(t || '').toLowerCase().normalize('NFC').replace(BETWEEN, ' ').trim();
const inRow = (items, y, tol) => [...new Set(items.filter((i) => Math.abs(i.y - y) <= tol).flatMap((i) => String(i.words || '').split(' | ').map(plain)).filter((w) => /\p{L}[\p{L}\p{M}]|\p{N}{2}|\p{Script=Han}/u.test(w)))];
const reach = (items, me) => { const d = items.filter((i) => i.name === me.name).map((i) => Math.abs(i.y - me.y)).filter((x) => x > 6); return d.length ? Math.min(18, Math.min(...d) * 0.45) : 0; };

/** @returns {{ words: string[], tol: number } | null} the words beside this one that stand beside none of its twins; null: no twin, or nothing tells them apart */
function beside(items, me) {
  const tol = reach(items, me); if (!tol) return null; const rest = items.filter((i) => i.name !== me.name);
  const others = new Set(items.filter((i) => i.name === me.name && Math.abs(i.y - me.y) > 6).flatMap((t) => inRow(rest, t.y, tol))); const words = inRow(rest, me.y, tol).filter((w) => !others.has(w)); return words.length ? { words, tol } : null;
}
/** What stands beside that place now, when it is surely another row; otherwise ''. `near`: the things that can tell of another row (`onPage`). */
function otherRow(was, items, me, near = items) {
  if (!was) return ''; const row = (list) => inRow(list.filter((i) => i.name !== me.name), me.y, was.tol); const is = row(near); const all = near === items ? is : row(items); return is.length && !was.words.some((w) => all.includes(w)) ? is.slice(0, 3).join(', ') : '';
}
const PAGE = /^(?:web area|document|text area)$/;
/** Of a control in a web page only what stands in that page can tell of another row: the entries of the browser's own side bar stand at the same height by chance. */
const onPage = (items, el) => {
  const f = el && el.frame; if (!f) return items; const x = f.x + f.w / 2; const y = f.y + f.h / 2; const holds = (p, a, b) => a >= p.x - p.w / 2 && a <= p.x + p.w / 2 && b >= p.y - p.h / 2 && b <= p.y + p.h / 2;
  const page = items.filter((i) => PAGE.test(i.kind) && i.x != null && i.w > 300 && i.h > 200 && holds(i, x, y)).sort((a, b) => b.w * b.h - a.w * a.h)[0]; return page ? items.filter((i) => i === page || i.x == null || holds(page, i.x, i.y)) : items;
};
/** The rows of a snapshot (ax-snapshot.js), in screen points. */
const ofSnapshot = (s) => ((s && s.elements) || []).filter((e) => e.center && !e.secure).map((e) => ({ name: `${e.kind} ${plain(e.label)}`, words: e.label || e.value || '', x: e.center.x, y: e.center.y, kind: e.kind, w: e.frame ? e.frame.w : 0, h: e.frame ? e.frame.h : 0 }));
/** The rows of the window this control stands in. Another window of the same program can lie behind it, and what stands there at the same height is no neighbour. `front`: the number of the window in front. */
const ofWindow = (s, el, front = 0) => {
  const f = el && el.frame; const all = (s && s.elements) || []; const x = f ? f.x + f.w / 2 : NaN; const y = f ? f.y + f.h / 2 : NaN; const name = plain(el && el.label);
  const same = all.filter((e) => e.windowIndex != null && e.center && e.kind === el.kind && Math.abs(e.center.x - x) <= 4 && Math.abs(e.center.y - y) <= 4 && plain(e.label) === name); const mine = same.find((e) => e.windowIndex === front) || same.sort((b, c) => b.windowIndex - c.windowIndex)[0];
  return ofSnapshot(mine ? { elements: all.filter((e) => e.windowIndex == null || e.windowIndex === mine.windowIndex) } : s);
};
/** Without what is of the same kind and size as this one but reads differently: cards or keys side by side are no names of a row, and they may say something else after a click. */
const noPeers = (items, el) => { const f = el && el.frame; const own = f ? plain(el.label) : ''; return f && f.w > 0 ? items.filter((i) => !(i.kind === el.kind && Math.abs(i.w - f.w) <= 2 && Math.abs(i.h - f.h) <= 2 && plain(i.words) !== own)) : items; };
/** The rows of the screen as it was told in words, in pixels of the picture. The place is the last pair of numbers: a row can say "1,200 points" itself. */
const ofLines = (lines) => lines.map((l) => { const m = /^(row: )?(.*) (-?\d+),(-?\d+)(?: [a-z(].*)?$/.exec(l); if (!m) return null; const q = m[1] ? null : /^(?:"(.*?)" )?([a-z][a-z -]*?)?(?: \([a-z ]+\))*(?: = "(.*?)")?(?: in [a-z ]+ letters)?(?: on [a-z ]+ \d+x\d+)?$/.exec(m[2]); return m[1] ? { name: 'row', words: m[2], y: +m[4] } : q ? { name: `${q[2] || 'text'} ${plain(q[1] || q[3])}`, words: q[1] || q[3] || '', y: +m[4] } : null; }).filter(Boolean);
/** The words of that row now stand at another height: the list has moved, whatever its names look like. */
const wentAway = (was, items, me) => !!was && items.some((i) => Math.abs(i.y - me.y) > was.tol && String(i.words || '').split(' | ').some((w) => was.words.includes(plain(w))) && items.some((t) => t.name === me.name && Math.abs(t.y - i.y) <= was.tol));
const FINAL = /\b(?:delete|remove|erase|trash|discard|wipe|uninstall|revoke|unsubscribe|deactivate|cancel)\b/i;
/** What stands beside this control now, when it is surely another row than the one it was meant in; otherwise ''. Where something is taken away for good, everything beside it counts as the name of its row. */
const movedRow = (was, items, el, me) => { const list = FINAL.test(String((el && el.label) || '')) || wentAway(was, items, me) ? items : noPeers(items, el); return otherRow(was, list, me, onPage(list, el)); };
/** What stands in the row of this one, or, with several of its kind in one row (cards side by side), nearer to it than to any other. */
const around = (items, me, tol) => {
  const kin = items.filter((i) => i.name === me.name); const rest = items.filter((i) => i.name !== me.name); if (me.x == null || !kin.some((k) => k.x != null && Math.abs(k.y - me.y) <= 6 && Math.abs(k.x - me.x) > 6)) return inRow(rest, me.y, tol);
  const far = (i, k) => Math.hypot(i.x - k.x, i.y - k.y); return inRow(rest.filter((i) => i.x != null && far(i, me) < 300 && !kin.some((k) => far(i, k) < far(i, me) - 1)), me.y, 300);
};
const loose = (w) => w.replace(/\p{N}+/gu, '#'); // "2 min ago" is "3 min ago" a minute later
const numbered = (w) => /\p{N}/u.test(w); const most = (n, of) => n > 0 && n * 2 > of; const count = (l, have) => l.filter((w) => have.includes(w)).length;
/** What is known of the row of this control before something is waited for. `me`: { name, x, y, h }. `own`: what stands in its row and in no other one, or else all that stands there. */
const mark = (items, me) => {
  const tol = reach(items, me) || Math.max(8, Math.min(18, (me.h || 24) / 2)); const kin = items.filter((i) => i.name === me.name); const words = around(items, me, tol);
  const others = [...new Set(kin.filter((i) => Math.abs(i.y - me.y) > 6 || (i.x != null && me.x != null && Math.abs(i.x - me.x) > 6)).flatMap((k) => around(items, k, tol)))]; const own = words.filter((w) => !others.includes(w)); return { ...me, tol, own: own.length ? own : words, others, twins: kin.map((i) => [i.x, i.y]) };
};
/**
 * After the wait: `{ same }`, that control is still in its row; `{ at }`, the row stands elsewhere now, and it is surely this one; `{ lost, is }`, it is gone or cannot be told from another.
 * A control that was the only one of its name and still is, is itself, whatever stands beside it now; only where something is taken away for good, the words beside it have to be the same ones.
 * A number that has changed ("2 min ago", "45 %") is taken for the same row only where nothing has moved, and never when another row had it before ("Invoice 1043").
 */
function again(was, items, me) {
  const kin = items.filter((i) => i.name === was.name); const here = kin.find((i) => Math.abs(i.y - me.y) <= 6 && (i.x == null || me.x == null || Math.abs(i.x - me.x) <= 6)) || null; if (kin.length <= 1 && was.twins.length <= 1 && !(FINAL.test(was.name) && was.own.length)) return { same: true };
  const still = !!here && was.twins.length === kin.length && was.twins.every(([x, y]) => kin.some((k) => Math.abs(k.y - y) <= 2 && (x == null || Math.abs(k.x - x) <= 2))); const now = around(items, here || me, was.tol); const lost = { lost: true, is: now.slice(0, 3).join(', ') };
  if (!was.own.length) return still ? { same: true } : lost; const solid = was.own.filter((w) => !numbered(w)); const taken = now.some((w) => numbered(w) && was.others.includes(w) && !was.own.includes(w));
  const told = kin.map((k) => { const l = around(items, k, was.tol); return { k, n: count(was.own, l), sure: most(count(was.own, l), was.own.length) || (still && k === here && !taken && most(count(solid, l), solid.length)) }; }).filter((t) => t.sure);
  if (told.length) { const top = Math.max(...told.map((t) => t.n)); const best = told.filter((t) => t.n === top).map((t) => t.k); return best.includes(here) && (best.length === 1 || still) ? { same: true } : best.length === 1 ? { at: { x: best[0].x, y: best[0].y } } : lost; }
  return still && !taken && !solid.length && most(count(was.own.map(loose), now.map(loose)), was.own.length) ? { same: true } : lost;
}
/** Does the row at this height still say what it said? For what belongs to a row without standing in it: the key for a row that was chosen, the entry of a menu that was opened on it. */
const stays = (m, items) => { if (!m || !m.words.length) return true; const l = inRow(items, m.y, m.tol); if (!l.length || most(count(m.words, l), m.words.length)) return true; const solid = m.words.filter((w) => !numbered(w)); return solid.length ? most(count(solid, l), solid.length) : most(count(m.words.map(loose), l.map(loose)), m.words.length); };
const place = (items, y, h) => { const tol = Math.max(8, Math.min(18, (h || 24) / 2)); return { y, tol, words: inRow(items, y, tol) }; };
/**
 * Says of an element whether it belongs to the window in front, or to an open menu over it. A control of a window behind can lie at the very
 * same place: it hides nothing there, and names nothing.
 */
function frontOf(snap) {
  const box = snap && snap.windowFrame; const at = (e) => box && e.windowIndex && e.center && e.center.x >= box.x && e.center.x <= box.x + box.w && e.center.y >= box.y && e.center.y <= box.y + box.h;
  const front = snap && snap.elements ? ((snap.elements.find(at) || {}).windowIndex || 0) : 0; const up = new Set(((snap && snap.windows) || []).filter((w) => w.popup).map((w) => w.n)); // on Windows an open menu or list is a window of its own; it lies over the one in front and belongs to it
  return (e) => !front || !e.windowIndex || e.windowIndex === front || up.has(e.windowIndex);
}
module.exports = { frontOf, mark, again, stays, place, beside, otherRow, ofSnapshot, ofWindow, ofLines, plain, noPeers, movedRow, BETWEEN };
