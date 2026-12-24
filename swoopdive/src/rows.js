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
/** What stands beside that place now, when it is surely another row; otherwise ''. */
function otherRow(was, items, me) {
  if (!was) return ''; const is = inRow(items.filter((i) => i.name !== me.name), me.y, was.tol); return is.length && !was.words.some((w) => is.includes(w)) ? is.slice(0, 3).join(', ') : '';
}
/** The rows of a snapshot (ax-snapshot.js), in screen points. */
const ofSnapshot = (s) => ((s && s.elements) || []).filter((e) => e.center && !e.secure).map((e) => ({ name: `${e.kind} ${plain(e.label)}`, words: e.label || e.value || '', y: e.center.y, kind: e.kind, w: e.frame ? e.frame.w : 0, h: e.frame ? e.frame.h : 0 }));
/** Without what is of the same kind and size as this one but reads differently: cards or keys side by side are no names of a row, and they may say something else after a click. */
const noPeers = (items, el) => { const f = el && el.frame; const own = f ? plain(el.label) : ''; return f && f.w > 0 ? items.filter((i) => !(i.kind === el.kind && Math.abs(i.w - f.w) <= 2 && Math.abs(i.h - f.h) <= 2 && plain(i.words) !== own)) : items; };
/** The rows of the screen as it was told in words, in pixels of the picture. The place is the last pair of numbers: a row can say "1,200 points" itself. */
const ofLines = (lines) => lines.map((l) => { const m = /^(row: )?(.*) (-?\d+),(-?\d+)(?: [a-z(].*)?$/.exec(l); if (!m) return null; const q = m[1] ? null : /^(?:"(.*?)" )?([a-z][a-z -]*?)?(?: \([a-z ]+\))*(?: = "(.*?)")?(?: in [a-z ]+ letters)?(?: on [a-z ]+ \d+x\d+)?$/.exec(m[2]); return m[1] ? { name: 'row', words: m[2], y: +m[4] } : q ? { name: `${q[2] || 'text'} ${plain(q[1] || q[3])}`, words: q[1] || q[3] || '', y: +m[4] } : null; }).filter(Boolean);
/** The words of that row now stand at another height: the list has moved, whatever its names look like. */
const wentAway = (was, items, me) => !!was && items.some((i) => Math.abs(i.y - me.y) > was.tol && String(i.words || '').split(' | ').some((w) => was.words.includes(plain(w))) && items.some((t) => t.name === me.name && Math.abs(t.y - i.y) <= was.tol));
const FINAL = /\b(?:delete|remove|erase|trash|discard|wipe|uninstall|revoke|unsubscribe|deactivate|cancel)\b/i;
/** What stands beside this control now, when it is surely another row than the one it was meant in; otherwise ''. Where something is taken away for good, everything beside it counts as the name of its row. */
const movedRow = (was, items, el, me) => otherRow(was, FINAL.test(String((el && el.label) || '')) || wentAway(was, items, me) ? items : noPeers(items, el), me);
module.exports = { beside, otherRow, ofSnapshot, ofLines, plain, noPeers, movedRow, BETWEEN };
