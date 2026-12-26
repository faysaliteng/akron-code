'use strict';
/**
 * The live screen as a text that goes on: a model reads the whole screen once, and from then on only what became
 * different, the way a blind person is told what happens. Every model that reads text understands it; nothing told
 * before is taken back, so a service finds all of it in its cache and a model on this computer has only the few new
 * words to read.
 *
 *   Screen 4, only what is different from screen 3:
 *   + "Save" button 410,220             it is new
 *   ~ "Title" text field = "abc" 90,40  the same thing says something else now
 *   > "Next" button 500,600             it is somewhere else now
 *   - "Cancel" button                   it is gone
 */
const HOW = `The screen comes as a text that goes on. "Screen 1, all of it" is the whole view. After that you are told only what is different from the screen before: + is new, ~ says something else now ("before" is what the same thing said until then), > is at another place now, - is gone. The place after "was at" or "at" is the one told before: it says which one is meant when there are several of a name. Everything that is not mentioned is still there, exactly where it was told last. A new "all of it" replaces everything before it. "(covered)": something lies over it, a notice or a question; deal with that first. "(looks like ...?)" after a thing without a name is SwoopDive's own guess from its picture, not its name: click it at its x,y and see whether it did what you expected. "Meanwhile at x,y" tells what stood at a place in between and has left again; "from its beginning" repeats what was told of that place before, with the rest of it. So what shows itself only for a moment does not need an answer of its own each time: do several such looks in one answer, with a wait in between as long as each of them stays, and read afterwards what each showed.`;
const { createCovered } = require('./covered'); const ROUNDS = 12; const NEAR = 6;

/** A way is worked out from the picture each time: a few points more or less are the same way. */
const same = (o, i) => { if (o.line === i.line && o.end === i.end) return true; if (!/^w:/.test(i.id)) return false; const [a, b] = [o, i].map((x) => `${x.line}${x.end}`); const n = (t) => (t.match(/-?\d+/g) || []).map(Number); const [p, q] = [n(a), n(b)]; return a.replace(/-?\d+/g, '') === b.replace(/-?\d+/g, '') && p.every((v, k) => Math.abs(v - q[k]) <= NEAR); };
const far = (a, b) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]));
const fresh = (i, kind) => ({ id: i.id, kind, line: i.line, end: i.end || '', p: i.p, left: i.left, knows: i.knows });

function createScreenStream() {
  let n = 0; let known = []; let away = []; let front = ''; let bar = ''; let notes = {}; let since = 0; let told = 0; let whole = 0; const covered = createCovered();
  const reset = () => { covered.reset(); n = 0; known = []; away = []; front = ''; bar = ''; notes = {}; since = 0; told = 0; whole = 0; };
  /** Which of the known is which of now: of one name the nearest pair first, so that what stayed where it was is not mentioned. */
  const paired = (olds, news) => {
    const by = new Map(); for (const o of olds) { if (!by.has(o.id)) by.set(o.id, []); by.get(o.id).push(o); }
    const all = []; for (const i of news) for (const o of by.get(i.id) || []) all.push([far(o.p, i.p), o.line === i.line && o.end === i.end ? 0 : 1, o, i]);
    all.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const was = new Map(); const used = new Set(); for (const [, , o, i] of all) if (!was.has(i) && !used.has(o)) { was.set(i, o); used.add(o); } return { was, used };
  };
  /**
   * A card that is turned over says another word at the same place. By its name alone it would seem to have come from the other card with that
   * word, and "?" from everywhere. So where several read alike and both places are taken before and after, nothing has moved: it says something else.
   */
  const SAME = 3; const sortOf = (i) => `${i.kind}|${i.line.replace(/"[^"]*"/g, '').replace(/\([^)]*\)/g, '').replace(/ on [a-z ]+ \d+x\d+/, '').replace(/ in [a-z ]+ letters/, '').trim()}`;
  function inPlace(olds, news, was, used) {
    const count = (l) => { const m = new Map(); for (const i of l) m.set(i.id, (m.get(i.id) || 0) + 1); return m; }; const a = count(olds); const b = count(news); const many = (i) => (a.get(i.id) || 0) > 1 || (b.get(i.id) || 0) > 1;
    const at = (l, p, i, not) => l.find((x) => x !== not && far(x.p, p) <= SAME && sortOf(x) === sortOf(i)); const wrong = [];
    for (const [i, o] of was) if (far(o.p, i.p) > NEAR) { const q = at(olds, i.p, i, o); const j = q && at(news, o.p, i, i); if (j && (many(i) || many(q) || many(j))) wrong.push(i); }
    for (const i of wrong) { used.delete(was.get(i)); was.delete(i); }
    const before = new Map(); const taken = new Set(); for (const i of news) { if (was.has(i) || i.kind !== 'controls') continue; const q = olds.find((x) => !used.has(x) && !taken.has(x) && far(x.p, i.p) <= SAME && sortOf(x) === sortOf(i)); const w = q && /"([^"]*)"/.exec(q.line); if (w && /"/.test(i.line)) { before.set(i, w[1]); taken.add(q); } } return { before, taken };
  }
  /**
   * Did a list roll on so far that part of it went by between two screens, unseen? Then nothing of what it shows now was there before, only
   * further up or down. Yes, no, or not known. Only words that stand there once count: "paid" in another row is no sign of the same row.
   */
  function leapt(olds, news) {
    const once = (l) => { const m = new Map(); for (const i of l) if (i.kind !== 'shapes' && i.kind !== 'menu') m.set(i.line, m.has(i.line) ? null : i); return m; }; const [a, b] = [once(olds), once(news)]; const by = new Map(); let both = 0; let came = 0;
    for (const [k, i] of b) { if (!i) continue; const o = a.get(k); if (!o) { came++; continue; } const d = i.p[1] - o.p[1]; if (Math.abs(d) <= NEAR || Math.abs(i.p[0] - o.p[0]) > NEAR) continue; both++; const q = Math.round(d / 3); by.set(q, (by.get(q) || 0) + 1); }
    if (came < 4) return undefined; const most = Math.max(0, ...[...by.keys()].map((q) => (by.get(q) || 0) + (by.get(q + 1) || 0))); return !(most >= 1 && most * 2 >= both);
  }
  /** `only`: nothing is said and nothing counts when nothing is different. */
  const FAR = 3200; let toldFar = new Set(); let unsaid = 0;
  /** The words of a list or a page that are out of sight; each is told once. */
  function further(view, anew) {
    if (anew) toldFar = new Set(); const names = (view.far || []).filter((f) => !toldFar.has(f.line)); const out = []; let left = FAR; let more = 0;
    for (const down of [true, false]) { const l = []; for (const f of names) if (f.down === down) { if (left < f.line.length) { more++; continue; } left -= f.line.length + 2; toldFar.add(f.line); l.push(f.line); } if (l.length) out.push(`Out of sight, further ${down ? 'down' : 'up'} (a click by its name brings a thing into view): ${l.join('; ')}`); }
    unsaid = more; if (more) out.push(`(${more} more out of sight; scroll to read them)`); return out.length ? `\n\n${out.join('\n')}` : '';
  }
  /**
   * Still the same page, whatever moves on it: every control and every text that was told is where it was and says what it said, the keyboard
   * too, and none came. A page full of moving things is told anew from its beginning again and again, and is no other page for that.
   * Bare numbers that count, and words that wander, are such moving things.
   */
  function calmed(view, things, line, count) {
    const words = (x) => /^text = /.test(x.line); const firm = (l) => l.filter((x) => (x.kind === 'controls' && !/^text = "[-+\d.,:%\s]*"/.test(x.line)) || x.kind === 'menu'); const olds = firm(known); if (line !== front || view.elsewhere || (view.news || []).length || (notes.tabs || '') !== (count.tabs || '') || olds.length < 3) return false;
    const now = firm(things.flatMap((p) => (p.full || p.items).map((i) => ({ ...fresh(i, p.kind), told: p.items.includes(i) })))); const { was, used } = paired(olds, now);
    return olds.every((o) => used.has(o)) && now.every((i) => { const o = was.get(i); return o ? (words(i) || far(o.p, i.p) <= NEAR) && o.line === i.line && o.end === i.end : !i.told; });
  }
  /** What stood at a place that is covered again is added to what is told, when something is different. */
  function recalled(view, out, opts) {
    if (!out || !view || !view.text || opts.try) return out; if (next.of !== next.app) { covered.reset(); next.of = next.app; }
    const line = covered.next(view.parts.filter((p) => p.items).flatMap((p) => (p.full || p.items).map((i) => ({ kind: p.kind, line: i.line, p: i.p }))), view.meanwhile); const { leapt: gap } = out;
    return line && !/: nothing is different from screen \d+\.$/.test(out.text) ? { ...out, leapt: gap, text: `${out.text}\n\n${line}` } : out;
  }
  function next(view, opts = {}) {
    if (!view || !view.text || !n) { const out = recalled(view, said(view, opts), opts); return out && { ...out, calm: false }; }
    const things = view.parts.filter((p) => p.items); const f = view.parts.find((p) => p.kind === 'front') || { line: '', app: '' }; const t = view.parts.find((p) => p.kind === 'tabs');
    const calm = next.app === (f.app || '') && calmed(view, things, f.line, { tabs: t && t.n > 1 ? t.line : '' }); const out = recalled(view, said(view, opts), opts); return out && { ...out, calm };
  }
  function said(view, { only = false, try: just = false } = {}) {
    if (!view || !view.text) return only ? null : { text: '', whole: false };
    const things = view.parts.filter((p) => p.items); const f = view.parts.find((p) => p.kind === 'front') || { line: '', app: '' }; const b = (view.parts.find((p) => p.kind === 'bar') || { line: '' }).line; const app = f.app || '';
    const count = {}; for (const p of things) if (p.kind !== 'menu' && p.kind !== 'shapes') count[p.kind] = p.rest || ''; const t = view.parts.find((p) => p.kind === 'tabs'); if (t) count.tabs = t.n > 1 ? t.line : '';
    // What is known from here on is what this text says, with the places it says.
    const old = known; let went; const gap = () => ((view.far || []).length && !unsaid ? false : went); /* what is out of sight has been told in words */ const all = () => { n++; known = things.flatMap((p) => p.items.map((i) => fresh(i, p.kind))); away = (view.news || []).map((i) => fresh(i, 'away')); front = f.line; bar = b; notes = count; since = 0; told = 0; whole = view.text.length; next.app = app; return { text: `Screen ${n}, all of it:\n${view.text}${further(view, true)}`, whole: true, get leapt() { return gap(); } }; };
    if (just && (!n || next.app !== app)) return { text: '', whole: true }; if (!n || next.app !== app || ++since > ROUNDS + (just ? 1 : 0)) return all();
    const out = []; let moved = 0; let last = ''; const list = []; const news = []; const shown = new Set(); for (const p of things) { const cap = new Set(p.items); for (const i of p.full || p.items) { const x = fresh(i, p.kind); news.push(x); if (cap.has(i)) shown.add(x); } }
    const say = (sign, i, more = '') => { if (i.kind !== 'controls' && i.kind !== last) out.push(i.kind === 'menu' ? 'Open menu:' : i.kind === 'shapes' ? 'Shapes:' : 'Text:'); last = i.kind; out.push(`${sign} ${i.line} ${i.p.join(',')}${i.end}${more}`); };
    went = leapt(old, news); const { was, used } = paired(known, news); const { before, taken } = inPlace(known, news.filter((i) => shown.has(i)), was, used);
    // Of a list that is cut another part may be told now: a word that stands there as a control and as text by turns has neither come nor gone.
    const half = (c) => (/^row: /.test(c.line) ? 1e6 : c.left == null ? 0 : c.p[0] - c.left); const twin = (x, l) => x.kind === 'text' && !!(count.controls || notes.controls) && l.some((c) => c.kind === 'controls' && Math.abs(c.p[1] - x.p[1]) <= 40 && Math.abs(c.p[0] - x.p[0]) <= 40 + half(c) && (c.knows || []).includes(x.id.slice(2))); const stays = known.filter((o) => used.has(o));
    for (const o of known) if (!used.has(o) && !taken.has(o) && !twin(o, news)) out.push(`- ${o.line} at ${o.p.join(',')}`);
    for (const i of news) {
      const o = was.get(i); if (before.has(i)) { say('~', i, ` (before: "${before.get(i)}")`); list.push(i); continue; } if (!o) { if (shown.has(i)) { if (!twin(i, stays)) say('+', i); list.push(i); } continue; } // what never was told and is too much now is only counted
      list.push(i); const far1 = far(o.p, i.p) > NEAR; const from = far1 ? `, was at ${o.p.join(',')}` : '';
      if (!same(o, i)) say('~', i, from); else if (far1) { moved++; say('>', i, from); } else { i.p = o.p; if (/^w:/.test(i.id)) i.end = o.end; }
    }
    if (f.line !== front) out.unshift(f.line); if (b !== bar && b) out.push(b);
    for (const k of Object.keys({ ...notes, ...count })) if ((notes[k] || '') !== (count[k] || '')) out.push(count[k] || (k === 'tabs' ? '(1 tabs are open.)' : k === 'text' ? '(0 more lines)' : '(0 more)'));
    // What came up elsewhere and has left again.
    const left = []; for (const o of away) if (!view.outside || view.outside.some((x) => x.id === o.id && far(x.p, o.p) <= 12)) left.push(o); else out.push(`- ${o.line} at ${o.p.join(',')}`);
    if (only && !out.length && !view.elsewhere) { since--; return null; } if (just) { since--; return { text: out.join('\n'), whole: false }; }
    if (view.elsewhere) { out.push(view.elsewhere); left.push(...(view.news || []).map((i) => fresh(i, 'away'))); }
    const text = out.join('\n'); told += text.length;
    if (text.length > view.text.length * 0.5 || moved > 12 || told > whole) return all();
    const more = further(view, false); n++; known = list; away = left; front = f.line; bar = b; notes = count;
    return { text: out.length || more ? `Screen ${n}, only what is different from screen ${n - 1}:\n${text}${more}` : `Screen ${n}: nothing is different from screen ${n - 1}.`, whole: false, leapt: gap() };
  }
  return { next, reset };
}
module.exports = { createScreenStream, HOW };
