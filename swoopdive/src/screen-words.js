'use strict';
/**
 * The screen in words, for a model that reads much faster than it looks: the controls of the window in front and the
 * text on the screen, each with its middle in the pixels of the newest picture. Controls come from the accessibility
 * tree, text from the word reader of the computer; both stay on it until the model gets them, like the picture.
 */
const { nameOfColor } = require('./colors'); const { BETWEEN, frontOf } = require('./rows'); const { lookAt, wordless } = require('./icons'); const { wayOf } = require('./ways'); const { boardIn, sayRows } = require('./board');
const CONTROLS = 90; const SHAPES = 24; const ICONS = 48; const TEXTS = 110; const LONG = 170;
const short = (n) => String(Math.round(n * 1000) / 1000);
const plain = (t) => String(t || '').toLowerCase().normalize('NFC').replace(BETWEEN, '');
const HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g; // an emoji cut in two: the services refuse the whole request because of it
const cut = (t, n) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(HALF, ''); };
const ROUND = 40; // as far from a control its own words may stand: the name beside a box, under a picture
const inside = (x, y, b) => !!b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
const STATE = /segment|check|radio|switch|toggle|tab/;
/** What is left out last when there are more controls than are told: what lies on top or has the keyboard, then what can be used, then what is only text (the word reader still tells that), then what is under something else. */
const rankOf = (e) => (e.covered ? 4 : e.over || e.focused ? 0 : e.enabled === false ? 3 : /^(?:text$|heading|static text)/.test(e.kind) ? 2 : 1);
const HOLDS = /^(web area|group|window|scroll area|tab group|split group|splitter|application|layout area|list|table|outline|row|toolbar|canvas|unknown|sheet|dialog|article|section|main|region)$/; // what others lie in: a shape in it is not told by it

const PALE = /white|gr[ae]y|black/;
const ADDRESS = /^(?:https?|file|about|edge|chrome|ftp|data|blob):\S/i;
const WORDY = /heading|text|link|button|field|item|tab|segment|combo|pop-?up/; // what carries words: a letter in it is no shape of its own

/** What stands there without a name or a word: balls, tiles, pieces on a board. For a model without eyes the only sign of them. */
function shapesIn({ shapes, elements = [], lines = [], box, at, seen, most = SHAPES, said = () => false }) {
  const within = (e) => elements.some((o) => o !== e && o.frame && (o.label || o.value) && o.frame.w * o.frame.h < e.frame.w * e.frame.h * 0.5 && inside(o.frame.x + o.frame.w / 2, o.frame.y + o.frame.h / 2, e.frame));
  // On Windows a browser calls its whole page a text area, with the address as its text. What other things lie in holds them; the shapes on it are no letters of it.
  const holds = (e) => HOLDS.test(e.kind) || (/^(?:text area|document)$/.test(e.kind) && (ADDRESS.test(String(e.value || '')) || (e.frame.w > 200 && e.frame.h > 150 && within(e))));
  const named = elements.filter((e) => e.frame && e.frame.w > 0 && !holds(e)).map((e) => ({ ...e.frame, wordy: WORDY.test(e.kind) && !!(e.label || e.value), mute: MUTE.test(e.kind) && !e.label && !e.value && !said(e) })); const out = [];
  // A piece of a drawing that can be clicked is an image without a name in the tree (a disc in an SVG). Nothing else tells it: it is the shape itself.
  const only = (f, s) => f.mute && s.w * s.h >= f.w * f.h * 0.6 && f.w * f.h >= s.w * s.h * 0.6;
  for (const s of shapes || []) {
    const cx = s.x + s.w / 2; const cy = s.y + s.h / 2; if (box && !inside(cx, cy, box)) continue; const p = at(cx, cy); if (!seen(p)) continue;
    if (box && s.w > box.w * 0.6 && s.h > box.h * 0.6) continue; if (named.some((f) => !only(f, s) && ((inside(cx, cy, f) && (f.wordy || f.w * f.h < s.w * s.h * 12)) || inside(f.x + f.w / 2, f.y + f.h / 2, s)))) continue;
    if (lines.some((l) => (inside(l.x + l.w / 2, l.y + l.h / 2, s) && String(l.text).length > 1) || (inside(cx, cy, l) && s.h <= l.h * 1.4))) continue;
    const even = Math.abs(s.w - s.h) <= Math.max(3, Math.max(s.w, s.h) * 0.15); const form = s.fill >= 0.93 ? 'box' : even && s.fill > 0.7 && s.fill < 0.86 ? 'round' : 'shape';
    out.push({ id: `s:${form}:${nameOfColor(s.color)}`, line: `${nameOfColor(s.color)} ${form} ${s.w}x${s.h}`, p, size: [s.w, s.h], frame: { x: s.x, y: s.y, w: s.w, h: s.h } }); if (out.length >= most) break;
  }
  return out;
}
const MUTE = /^(?:image|graphic|cell|row)$/; // what the list of the controls leaves out when it has no name
const known1 = new Map(); // the ways that were worked out last: a picture that stays as it is costs nothing the second time
const lineOf = (b) => { const key = JSON.stringify([b.x, b.y, b.step, b.rows]); if (!known1.has(key)) { if (known1.size > 12) known1.clear(); known1.set(key, wayOf(b)); } return known1.get(key); };
/**
 * A long bent area with a thing on it, a ball between walls, a train on its track, a knob in a slot: its middle line, from what lies at its
 * one end to what lies at the other, written as a drag is written. It is a way only for what fits into it and lies in its middle: the frame of
 * a window, a stroke in a drawing with a small mark on it, the streets of a map under a large pin are none and are not told.
 */
const fitsIn = (f, w) => { const n = Math.min(f.w, f.h); if (n < w.width * 0.35 || n > w.width * 1.1) return false; const x = f.x + f.w / 2; const y = f.y + f.h / 2; return [w.path, ...w.sides].some((l) => l.some((p, i) => { if (!i) return false; const [a, c] = l[i - 1]; const [dx, dy] = [p[0] - a, p[1] - c]; const u = Math.max(0, Math.min(1, ((x - a) * dx + (y - c) * dy) / (dx * dx + dy * dy || 1))); return Math.hypot(x - a - u * dx, y - c - u * dy) <= w.width * 0.6; })); };
function waysIn({ bands, forms, box, at, k }) {
  const out = []; for (const b of bands || []) {
    if (!Array.isArray(b.rows) || (box && !inside(b.x + b.w / 2, b.y + b.h / 2, box))) continue; const holds = (f) => { const c = [f.x + f.w / 2, f.y + f.h / 2]; const near = b.rows[Math.max(0, Math.min(b.rows.length - 1, Math.round((c[1] - b.y) / (b.step || 1))))] || []; return f.w < b.w * 0.5 && f.h < b.h * 0.5 && c[0] >= b.x - f.w && c[0] <= b.x + b.w + f.w && c[1] >= b.y - f.h && c[1] <= b.y + b.h + f.h && (!near.length || (c[0] >= near[0] - f.w && c[0] <= near[near.length - 1] + f.w)); };
    const on = forms.filter((f) => holds(f.frame)); if (!on.length) continue; const w = lineOf(b); if (!w || !on.some((f) => fitsIn(f.frame, w))) continue; const color = nameOfColor(b.color);
    const lies = (p) => on.map((f) => ({ f, d: Math.max(Math.abs(p[0] - f.frame.x - f.frame.w / 2) - f.frame.w / 2, Math.abs(p[1] - f.frame.y - f.frame.h / 2) - f.frame.h / 2) })).filter((x) => x.d <= w.width * 0.75 && Math.max(x.f.frame.w, x.f.frame.h) <= w.width * 2.5).sort((a, c) => a.d - c.d).map((x) => x.f)[0];
    const l = w.path.map((p) => at(p[0], p[1])); const [a, e] = [lies(w.path[0]), lies(w.path[w.path.length - 1])].map((f, i, all) => (i && f === all[0] ? null : f)); const what = (f) => ` (${f.line.replace(/ \d+x\d+$/, '')})`;
    // At its ends the thing that lies there is what is meant, not the last point of the ground beside it.
    if (a) l[0] = a.p; if (e) l[l.length - 1] = e.p; const go = (p) => p.map((q) => q.join(',')).join(' > '); const sides = w.sides.map((p) => go(p.map((q) => at(q[0], q[1]))));
    out.push({ id: `w:${color}`, line: `${color} way, ${Math.round(w.width * k)} wide, its middle:`, p: l[0], size: [Math.round(b.w * k), Math.round(b.h * k)], way: b, frame: { x: b.x, y: b.y, w: b.w, h: b.h }, end: `${a ? what(a) : ''}${l.slice(1).map((q) => ` > ${q.join(',')}`).join('')}${e ? what(e) : ''}${sides.length ? `; leaving it: ${sides.join('; ')}` : ''}` });
  }
  return out;
}
const MANY = 6;
/**
 * What stands out comes first, as an eye sees it: the one blue tile before 255 grey ones. Many of the same become one line that says where
 * they are, so that a board, a calendar or a keyboard never pushes the one thing that matters off the list.
 */
function standOut(forms) {
  const groups = []; for (const f of forms) { const [w, h] = f.size; let g = groups.find((x) => x.id === f.id && Math.abs(x.w - w) <= 3 && Math.abs(x.h - h) <= 3); if (!g) groups.push(g = { id: f.id, w, h, all: [] }); g.all.push(f); }
  const steps = (v) => { const s = [...v].sort((a, b) => a - b); const out = []; for (const x of s) if (!out.length || x - out[out.length - 1] > 4) out.push(x); return out; }; const one = []; const many = [];
  for (const g of groups) {
    if (g.all.length < MANY) { one.push(...g.all.map((f) => ({ ...f, pale: PALE.test(f.line), n: g.all.length }))); continue; }
    const xs = steps(g.all.map((f) => f.p[0])); const ys = steps(g.all.map((f) => f.p[1])); const way = (v, word) => (v.length > 1 ? `${v.length} ${word} from ${v[0]} to ${v[v.length - 1]}` : `all at ${word === 'across' ? 'x' : 'y'} ${v[0]}`);
    many.push({ id: `g:${g.id}:${Math.round(g.w / 8)}`, line: `${g.all[0].line}: ${g.all.length} of them, ${way(xs, 'across')}, ${way(ys, 'down')}, the first at`, p: g.all.reduce((a, f) => (f.p[1] < a[1] - 4 || (Math.abs(f.p[1] - a[1]) <= 4 && f.p[0] < a[0]) ? f.p : a), g.all[0].p) });
  }
  one.sort((a, b) => a.pale - b.pale || a.n - b.n || b.size[0] * b.size[1] - a.size[0] * a.size[1]); return [...one.map(({ pale, n, ...f }) => f), ...many];
}

/** What a word stands on: the letter A on a red disc is another thing than the letter A in an empty box. */
function groundOf(shapes, box) {
  const fits = (shapes || []).filter((s) => s.w <= 340 && s.h <= 260 && !(box && s.w > box.w * 0.6 && s.h > box.h * 0.6)); const pale = (s) => PALE.test(nameOfColor(s.color));
  // Gray, black and white are what ordinary buttons and pages are made of: they are told where they mean something, on a disc or on a piece as big as the colored ones beside it.
  const vivid = fits.filter((s) => !pale(s)); const round = (s) => Math.min(s.w, s.h) >= 18 && Math.abs(s.w - s.h) <= Math.max(3, Math.max(s.w, s.h) * 0.15) && s.fill > 0.6 && s.fill < 0.88;
  // One lit tile among fifteen gray ones does not make the gray ones pieces: they would be told anew each time it goes on and off.
  const sized = (a, b) => Math.abs(a.w - b.w) <= 2 && Math.abs(a.h - b.h) <= 2; const piece = (s) => { const n = vivid.filter((q) => sized(q, s)).length; return n > 0 && fits.filter((q) => pale(q) && sized(q, s)).length <= n * 4; };
  const all = fits.filter((s) => !pale(s) || round(s) || piece(s)).sort((a, b) => a.w * a.h - b.w * b.h);
  // A big heavy letter is round enough for a disc: what is no larger than the word itself is the word. A control's frame is as high as its line, and a line is higher than its letters.
  const own = (q, w, h, f) => (w ? q.w <= w * 1.2 && q.h <= h * 1.2 : !!f && f.h > q.h * 1.15);
  return (x, y, w = 0, h = 0, f = null) => { const s = all.find((q) => inside(x, y, q) && q.w >= w * 0.9 && q.h >= h * 0.9 && q.w * q.h > w * h * 1.25 && !(pale(q) && own(q, w, h, f))); if (!s) return ''; const even = Math.abs(s.w - s.h) <= Math.max(3, Math.max(s.w, s.h) * 0.15); return ` on ${nameOfColor(s.color)} ${even && s.fill < 0.88 ? 'disc' : 'box'} ${s.w}x${s.h}`; };
}

/** Words of the windows behind: half covered and dim, they are read a little differently each time ("Search or enter", "arch or ent"). That is no news. What was there a moment ago is still known, also when one look missed it. */
/** What a text says, to compare it: its words, or the signs when there is nothing else (★, →, 😀). The pictures of an icon font say nothing. */
const saysOf = (t) => plain(t || '') || String(t || '').replace(/[\p{Co}\s]/gu, '');
const letters = (t) => (String(t).match(/[\p{L}\p{N}]/gu) || []).length;
const pairsOf = (t) => { const s = new Set(); const w = t.replace(BETWEEN, ''); for (let i = 0; i + 1 < w.length; i++) s.add(w.slice(i, i + 2)); return s; };
function alike(before, t, cx, cy) {
  const mine = pairsOf(t); if (!mine.size) return true; const x = Math.round(cx / 12); const y = Math.round(cy / 12);
  for (const k of before) { const i = k.lastIndexOf('@'); const [bx, by] = k.slice(i + 1).split(',').map(Number); if (Math.abs(bx - x) > 10 || Math.abs(by - y) > 1) continue; const its = pairsOf(k.slice(0, i)); if (!its.size) continue; let n = 0; for (const p of mine) if (its.has(p)) n++; if (n / Math.min(mine.size, its.size) >= 0.5) return true; }
  return false;
}
const ages = new WeakMap(); // how many looks ago a line was there last
function remember(before, now) {
  const age = ages.get(before) || new Map(); ages.set(before, age); if (!before.size) age.clear();
  for (const k of [...before]) if (!now.has(k)) { const n = (age.get(k) || 0) + 1; if (n > 4) { before.delete(k); age.delete(k); } else age.set(k, n); }
  for (const k of now) { before.add(k); age.set(k, 0); }
}

/**
 * @param {object} o
 * @param {object} o.snapshot   of the app in front (ax-snapshot.js), or null
 * @param {Array}  o.lines      words in the picture `{ text, x, y, w, h }` in screen points, or null
 * @param {Array}  o.menus      `{ title, x, y, w, h, bar, enabled }`, or null
 * @param {Array}  o.guesses    what things without a name look like, `{ x, y, w, h, of, id, say }` (icons.js), or null. A guess, and told as one
 * @param {object} o.frame      the picture: `{ originX, originY, scale, width, height }`
 * @param {boolean} o.browser   is a browser in front
 * @param {Set}    o.before     the texts outside the front window that were there the last time; is brought up to date
 * @returns {{ text: string, rich: boolean }}  rich: enough to work with, without a picture
 */
function screenWords({ snapshot = null, lines = null, menus = null, shapes = null, bands = null, inks = null, guesses = null, frame, browser = false, before = new Set() }) {
  const k = Number(frame.scale) || 1; const at = (x, y) => [Math.round((x - (frame.originX || 0)) * k), Math.round((y - (frame.originY || 0)) * k)]; const seen = (p) => p[0] >= 0 && p[1] >= 0 && p[0] <= frame.width && p[1] <= frame.height;
  const out = []; const parts = []; const part = (kind, head, items, rest = '', full = items) => { if (items.length) { parts.push({ kind, head, items, full, rest: rest.trim() }); out.push(`${head}\n${items.map((i) => `${i.line} ${i.p.join(',')}${i.end || ''}`).join('\n')}${rest}`); } };
  const snap = snapshot && snapshot.elements ? snapshot : null; const box = snap && snap.windowFrame; const app = (snap && snap.app && snap.app.name) || '';
  const here = frontOf(snap);
  const mine = snap ? snap.elements.filter((e) => here(e) && !e.off) : []; // what a list has scrolled away has a place as well, but something else is seen there
  if (app) { const c = box ? [at(box.x, box.y), at(box.x + box.w, box.y + box.h)] : null; out.push(`In front: ${app}${snap.focusedWindow ? `, window "${cut(snap.focusedWindow, 80)}"` : ''}${c ? `, from ${c[0].join(',')} to ${c[1].join(',')}` : ''}.${snap.silent ? ' It does not answer: this program hangs.' : ''}`); parts.push({ kind: 'front', app, line: out[0] }); }

  // The controls. Of a browser's tabs only the one that is open: the others are nobody's business and only cost time. Tabs, a Close button or an address in the page itself are the page's.
  const tabs = mine.filter((e) => browser && !e.page && /^tab/.test(e.kind) && e.kind !== 'tab group'); const web = browser ? mine.find((e) => e.kind === 'web area' && e.frame && e.frame.w > 200 && e.frame.h > 150) : null; const bar = browser ? mine.find((e) => !e.page && /field/.test(e.kind) && (/address|url|search bar|smart search/i.test(e.label) || (web && e.center.y < web.frame.y))) : null; const beside = (e) => bar && e !== bar && /pop-up|menu button/.test(e.kind) && Math.abs(e.center.y - bar.center.y) < 14;
  // Words painted in a color of their own say so: a warning in red, a word that has to be told by its color. A link is blue anyway.
  const painted = (inks || lines || []).filter((l) => l.ink); const ink = (x, y, f) => { const l = painted.find((q) => (x >= q.x && x <= q.x + q.w && y >= q.y && y <= q.y + q.h) || (f && q.x + q.w / 2 >= f.x && q.x + q.w / 2 <= f.x + f.w && q.y + q.h / 2 >= f.y && q.y + q.h / 2 <= f.y + f.h && q.h > f.h * 0.3)); const c = l ? nameOfColor(l.ink) : ''; return c && !/black|white|gray/.test(c) ? ` in ${c} letters` : ''; };
  // What looks like a small box behind big words is one of their letters: then it says how they are painted.
  const skin = (e, t) => { const a = /^(?:text|heading.*|static text|button)$/.test(e.kind) ? ink(e.center.x, e.center.y, e.frame) : ''; const b = /^(?:text|heading|image|static text)$/.test(e.kind) ? ground(e.center.x, e.center.y, 0, 0, e.kind === 'image' ? null : e.frame) : ''; const m = / on ([a-z ]+) (?:disc|box) (\d+)x(\d+)$/.exec(b); const n = letters(t); if (!m || n < 2 || !e.frame || +m[3] < e.frame.h * 0.4 || +m[3] > e.frame.h * 1.1 || +m[2] >= m[3] * 0.45 * n) return a + b; return a || (/black|white|gray/.test(m[1]) ? '' : ` in ${m[1]} letters`); };
  const looks = (f, ...of) => { const g = f && (guesses || []).find((q) => of.includes(q.of) && Math.abs(q.x - f.x) <= 1 && Math.abs(q.y - f.y) <= 1 && Math.abs(q.w - f.w) <= 1 && Math.abs(q.h - f.h) <= 1); return g ? ` (${g.say})` : ''; };
  const known = new Set(); const places = new Map(); const stands = (w, e) => { if (e.frame) places.set(w, [...(places.get(w) || []), e.frame]); }; const list = []; const ground = groundOf(shapes, box); const single = []; // one letter alone may well stand there twice: it is the same only at the same place
  // Words the tree puts where the word reader sees none are hidden: a list in a page goes on behind its edge.
  const read = (e) => lines.some((l) => l.x < e.frame.x + e.frame.w && l.x + l.w > e.frame.x && l.y < e.frame.y + e.frame.h * 0.8 && l.y + l.h > e.frame.y + e.frame.h * 0.2);
  const hid = (e) => browser && e.kind === 'text' && e.frame && e.frame.h >= 10 && lines && lines.length > 1 && plain(e.label || e.value).length > 2 && !read(e);
  // A row is seen or hidden as a whole: one cell the reader has missed is not hidden.
  const inRow = new Map(); if (browser && lines && lines.length > 1) for (const e of mine) if (e.row != null && e.kind === 'text' && e.frame && e.frame.h >= 10) { const g = inRow.get(e.row) || { n: 0, seen: 0 }; g.n++; if (read(e)) g.seen++; inRow.set(e.row, g); }
  const hidden = mine.filter((e) => { const g = e.kind === 'text' && e.row != null ? inRow.get(e.row) : null; return g && g.n > 1 ? g.seen * 2 < g.n : hid(e); }); const rows = new Map(); for (const e of mine) if (e.row != null && e.kind === 'text' && (e.value || e.label) && !hidden.includes(e)) rows.set(e.row, [...(rows.get(e.row) || []), e]);
  // The buttons of a browser's own bar are named once, in one line: that it loads or offers a translation is nobody's news.
  const tools = bar ? mine.filter((e) => e !== bar && e.label && !tabs.includes(e) && !beside(e) && Math.abs(e.center.y - bar.center.y) < 16 && /button|segment|pop-up|check|toggle/.test(e.kind)) : [];
  for (const e of mine) {
    if (hidden.includes(e) || tools.includes(e)) continue; if (e === bar) { const p = at(box ? box.x + box.w / 2 : e.center.x, e.center.y); const v = String(e.value || e.label || ''); known.add(plain(v)); known.add(plain(e.label || '')); list.push({ rank: 0, knows: [plain(v), plain(e.label || '')], said: '', id: 'c:address', line: `address field${v ? ` = "${cut(v, 80)}"` : ''}`, p: e.frame && Math.abs(p[0] - at(e.center.x, 0)[0]) < e.frame.w * k * 0.4 ? p : at(e.center.x, e.center.y), end: e.focused ? ' has the keyboard' : '' }); continue; }
    const mates = e.kind === 'text' && e.row != null ? rows.get(e.row) : null; if (mates && mates.length > 1) { if (mates[0] !== e) continue; const all = [...mates].sort((a, b) => a.center.x - b.center.x); const p = at(all[0].center.x, all[0].center.y); if (!seen(p)) continue; const w = all.map((x) => cut(x.value || x.label, 60)); for (const x of w) { if (plain(x).length > 1) known.add(plain(x)); } known.add(plain(w.join(''))); list.push({ rank: mates.some((x) => x.over || x.focused) ? 0 : 1, knows: [...w.map(plain).filter((x) => x.length > 1), plain(w.join(''))], id: `c:row:${plain(w.join(''))}`, line: `row: ${w.join(' | ')}`, p, end: '' }); continue; }
    if (e.kind === 'value indicator') continue; // the knob of a slider: the slider says its value
    const like = wordless(e) ? looks(e.frame, 'control') : ''; if (/^(tab group|ruler|group|scroll area|image|window|cell|row)$/.test(e.kind) && !e.label && !like) continue; if (/^(close|minimize|zoom|full screen) button$/.test(e.kind) || beside(e) || (tabs.includes(e) && e.value !== '1') || (tabs.length && !e.page && /^(mute tab|close)$/i.test(e.label))) continue;
    const p = at(e.center.x, e.center.y); if (!seen(p)) continue; const label = (e.label && e.whole) || e.label || ''; const words = like || wordless(e) ? '' : label; /* the sign of an icon font is no name, also when nothing knows it yet */ const v = e.secure || (/^heading/.test(e.kind) && /^[1-6]$/.test(String(e.value || ''))) ? '' : String((!e.label && e.whole) || e.value || '');
    // A heading says its words itself: its text lies in it. The same word beside it, as "urgent" on two cards next to each other, is another one.
    const last = list[list.length - 1]; if (e.kind === 'text' && last && plain(words || v) && last.said === plain(words || v) && Math.abs(last.p[1] - p[1]) <= 6 && (last.frame ? inside(e.center.x, e.center.y, last.frame) : Math.abs(last.p[0] - p[0]) <= 6)) continue;
    if (!words && !v && !like && !/field|area|button|combo/.test(e.kind)) continue; for (const w of [words, v]) if (plain(w).length > 1) { known.add(plain(w)); stands(plain(w), e); } else if (plain(w)) single.push([plain(w), e.center.x, e.center.y]);
    const state = STATE.test(e.kind) && /^[01]$/.test(v) ? (v === '1' ? ' (on)' : ' (off)') : v && saysOf(v) !== saysOf(words) ? ` = "${e.written && (e.focused || e.kind === 'text area') ? cut(e.written, 920) : cut(v, e.whole ? 500 : 80)}"${e.max != null ? ` (${short(e.min)} to ${short(e.max)})` : ''}` : '';
    list.push({ rank: !lines && rankOf(e) === 2 ? 1 : rankOf(e), signs: [words, v].map(plain).filter((w) => w.length === 1).map((w) => [w, e.center.x, e.center.y]), knows: [words, v].map(plain).filter((w) => w.length > 1), said: plain(words || v), frame: e.frame, id: words || !/text$/.test(e.kind) || /field|area/.test(e.kind) ? `c:${label}:${e.kind}` : `c:text:${saysOf(v)}`, line: `${words ? `"${cut(words, e.whole ? 500 : 60)}" ` : ''}${e.kind}${state}${skin(e, words || v)}`, p, left: e.frame ? at(e.frame.x, 0)[0] : undefined, end: `${like}${e.focused ? ' has the keyboard' : ''}${e.enabled === false ? ' (disabled)' : ''}${e.covered ? ' (covered)' : ''}${e.card ? (e.filled ? ' (a card field, filled in)' : ' (a card field)') : e.secure ? ' (password: the user types it)' : ''}` });
  }
  // Too many to tell them all: the order on the screen stays, but what matters least is left out. Its words are not known then: they come with the text.
  let told = list; if (list.length > CONTROLS) {
    const best = new Set([...list.keys()].sort((a, b) => list[a].rank - list[b].rank || a - b).slice(0, CONTROLS)); told = list.filter((_, i) => best.has(i));
    known.clear(); places.clear(); single.splice(0, Infinity, ...told.flatMap((i) => i.signs || [])); for (const i of told) for (const w of i.knows) { known.add(w); if (i.frame) stands(w, i); }
  }
  part('controls', 'Controls:', told, list.length > CONTROLS ? `\n(${list.length - CONTROLS} more)${list.some((i) => /\(covered\)/.test(i.end) && !told.includes(i)) ? '\n(Something lies over the page: some of these are (covered).)' : ''}` : '', list);
  const named = [...new Set(tools.map((e) => cut(e.label, 40)).filter((x) => !/^(?:stop|reload|refresh)\b|transla|reader/i.test(x)))]; if (named.length) out.push(`In the browser's bar: ${named.join(', ')}.`);
  if (tabs.length > 1) out.push(`(${tabs.length} tabs are open.)`); if (browser) parts.push({ kind: 'tabs', line: `(${tabs.length} tabs are open.)`, n: tabs.length });

  // An open menu lies on top; the titles of the menu bar are the way to the rest.
  const open = (menus || []).filter((m) => !m.bar); const titles = (menus || []).filter((m) => m.bar).slice(1);
  const entries = open.map((m) => ({ id: `m:${m.title}`, line: `"${cut(m.title, 60)}"`, p: at(m.x + m.w / 2, m.y + m.h / 2), end: m.enabled === false ? ' (disabled)' : '' })); part('menu', 'Open menu:', entries.slice(0, 80), '', entries);
  if (titles.length) { out.push(`Menu bar: ${titles.map((m) => cut(m.title, 24)).join(', ')}.`); parts.push({ kind: 'bar', line: out[out.length - 1] }); }

  // The text: what no control has said yet. Outside the window in front only what is new, a dialog or a menu that came up.
  const icons = mine.filter((e) => e.frame && /button|image/.test(e.kind)).map((e) => e.frame); // a picture on a button is no word
  const texts = mine.filter((e) => e.written && e.frame && (e.focused || e.kind === 'text area') && !e.covered); const own = []; const other = []; const outside = lines ? [] : null; const now = new Set(); const bars = titles.length ? (menus || []).filter((m) => m.bar) : []; const inBar = (y) => bars.length > 0 && y <= Math.max(...bars.map((m) => m.y + m.h)) && y >= Math.min(...bars.map((m) => m.y)) - 8; // a screen that stands above this one has smaller numbers
  for (const l of lines || []) {
    const cx = l.x + l.w / 2; const cy = l.y + l.h / 2; const t = plain(l.text); if (!t || (t.length <= 2 && /^[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]+$/u.test(t) && icons.some((f) => inside(cx, cy, f))) || inBar(cy) || (bar && inside(cx, cy, box || { x: -1e6, y: -1e6, w: 2e6, h: 2e6 }) && Math.abs(cy - bar.center.y) < 14)) continue; const p = at(cx, cy); const line = { id: `t:${t}`, line: `"${cut(l.text, LONG)}"${ink(cx, cy)}${ground(cx, cy, l.w, l.h)}`, p, left: at(l.x, cy)[0] };
    if (texts.some((e) => inside(cx, cy, e.frame) && plain(e.written).includes(t))) continue; // the field has said it
    // The same word painted at another place, in a picture, is another one: only where a control says it, it is said already.
    const there = places.get(t); const said = known.has(t) && !(there && letters(t) > 2 && !there.some((f) => cx >= f.x - ROUND && cx <= f.x + f.w + ROUND && cy >= f.y - ROUND && cy <= f.y + f.h + ROUND));
    if (!box || inside(cx, cy, box)) { if (!said && !single.some(([w, x, y]) => w === t && Math.abs(x - cx) < 14 && Math.abs(y - cy) < 14)) own.push(line); } else { const key = `${t}@${Math.round(cx / 12)},${Math.round(cy / 12)}`; now.add(key); outside.push(line); if (!before.has(key) && letters(t) > 3 && !alike(before, t, cx, cy)) other.push(line); }
  }
  const first = !before.size; remember(before, now);
  // The words of controls that were left out come after the text nothing else tells.
  if (own.length > TEXTS && told !== list) { const left = new Set(list.filter((i) => !told.includes(i)).flatMap((i) => i.knows)); own.sort((a, b) => left.has(a.id.slice(2)) - left.has(b.id.slice(2))); }
  part('text', 'Text in it:', own.slice(0, TEXTS), own.length > TEXTS ? `\n(${own.length - TEXTS} more lines)` : '', own);
  const forms = shapesIn({ shapes, elements: snap ? snap.elements.filter(here) : [], lines: lines || [], box, at, seen, most: Infinity, said: (e) => !!looks(e.frame, 'control') }); const ways = waysIn({ bands, forms, box, at, k }); forms.splice(0, Infinity, ...forms.filter((f) => !ways.some((w) => ['x', 'y', 'w', 'h'].every((c) => Math.abs(w.frame[c] - f.frame[c]) <= 2)))); const alone = (guesses || []).filter((g) => g.of !== 'control'); const taken = new Set();
  // What was recognised on a box is told with the box; a piece of a drawing that was recognised as a whole is not told for itself.
  const holds = (a, b, by = 2) => b.x >= a.x - by && b.y >= a.y - by && b.x + b.w <= a.x + a.w + by && b.y + b.h <= a.y + a.h + by;
  for (const f of forms) { const g = f.frame.w <= 96 && f.frame.h <= 64 ? alone.filter((q) => holds(f.frame, q)) : []; f.end = g.length === 1 && !taken.has(g[0]) ? ` (${g[0].say})` : ''; if (f.end) taken.add(g[0]); }
  forms.splice(0, Infinity, ...forms.filter((f) => f.end || !alone.some((g) => holds(g, f.frame, 0))));
  // A drawing of thin lines is told only when it looks like something, and not where words are read.
  const drawn = alone.filter((g) => !taken.has(g) && !(lines || []).some((l) => String(l.text).length > 1 && inside(g.x + g.w / 2, g.y + g.h / 2, l) && l.w > g.w * 1.3)).map((g) => ({ id: `s:icon:${g.id}`, line: `icon ${Math.round(g.w)}x${Math.round(g.h)}`, p: at(g.x + g.w / 2, g.y + g.h / 2), size: [Math.round(g.w), Math.round(g.h)], end: ` (${g.say})` })).filter((f) => seen(f.p));
  const like = [...forms.filter((f) => f.end), ...drawn].sort((a, b) => a.p[1] - b.p[1] || a.p[0] - b.p[0]); const plainOnes = standOut(forms.filter((f) => !f.end)); forms.splice(0, Infinity, ...like, ...plainOnes);
  part('shapes', 'Shapes without a name:', [...ways, ...like.slice(0, ICONS), ...plainOnes.slice(0, SHAPES)], '', [...ways, ...forms]);
  if (other.length && !first) out.push(`New elsewhere on the screen:\n${other.slice(0, 40).map((l) => `${l.line} ${l.p.join(',')}`).join('\n')}`);
  const elsewhere = other.length && !first ? out[out.length - 1] : '';
  const all = new Set([...list, ...own, ...forms].map((i) => i.id)); // also what was too much to tell
  // What the page or the list still has where nobody sees it. It is told once, and it never counts as being on the screen.
  const far = []; if (snap) {
    const mid = box ? box.y + box.h / 2 : 0; const some = [...hidden, ...(snap.away || []).filter((e) => here(e) && (e.center || e.side) && !/^(group|image|web area|scroll|window|tab)/.test(e.kind)).map((e) => (e.side ? { ...e, center: { x: e.index, y: e.row * 20 + (e.side === 'up' ? -1e6 : 1e6) } } : e))]; /* a row that has no place: it is told in its order, above or below */ const byRow = new Map();
    for (const e of some) { const w = cut(e.kind === 'text' ? e.value || e.label : e.label, 70); if (!w || (plain(w).length < 2 && e.row == null)) continue; const k = e.row != null && e.row >= 0 ? `r${e.row}` : `${plain(w)}@${Math.round(e.center.y / 10)}`; const g = byRow.get(k); if (!g) byRow.set(k, { y: e.center.y, w: [[e.center.x, w]], cells: !!e.side }); else if (e.row != null && e.row >= 0) g.w.push([e.center.x, w]); }
    const groups = [...byRow.values()].map((g) => ({ ...g, t: g.w.map((x) => plain(x[1])).join('') })); // a cell that its row says already is not said again
    for (const g of groups.filter((x) => !groups.some((q) => q !== x && Math.abs(q.y - x.y) <= 14 && q.t.length > x.t.length && x.w.every((c) => q.t.includes(plain(c[1]))))).sort((a, b) => a.y - b.y)) far.push({ down: g.y > mid, line: g.w.sort((a, b) => a[0] - b[0]).map((x) => x[1]).filter((x, i, l) => g.cells || x !== l[i - 1]).join(' | ') });
  }
  // A large picture, a map or a drawing about which hardly a word was said: whoever has eyes should look at it once.
  const dumb = ((snap && snap.pictures) || []).filter((f) => (!box || inside(f.x + f.w / 2, f.y + f.h / 2, box)) && [...told, ...own, ...forms].filter((i) => { const x = i.p[0] / k + (frame.originX || 0); const y = i.p[1] / k + (frame.originY || 0); return inside(x, y, f); }).length < 3);
  return { ...(dumb.length ? { unseen: `${app}|${dumb.map((f) => [f.name || '', Math.round(f.w / 8), Math.round(f.h / 8)].join(',')).join('|')}` } : {}), text: out.join('\n\n'), parts, far, shapes: forms, elsewhere, news: elsewhere ? other.slice(0, 40) : [], outside, all, rich: lines ? list.length + own.length + open.length >= 8 : !browser && list.length >= 12 };
}

/** The name of a color beside the one that is there at rest: a green lamp that is on is green as well, only lighter. */
const toneOf = (c, rest) => { const n = nameOfColor(c); if (!c || !rest || n !== nameOfColor(rest)) return n; const light = (x) => x[0] * 0.3 + x[1] * 0.59 + x[2] * 0.11; const off = [0, 1, 2].reduce((a, i) => a + Math.abs(c[i] - rest[i]), 0); return off < 60 ? n : `${light(c) > light(rest) ? 'lighter' : 'darker'} ${n}`; };
const PAUSE = 5000; // whatever rests longer than this has come to its end
const FILM = 24; // more changes than this at one place are a film, not a message
/**
 * What came and went between two looks, from the diary of the eyes: a light, a number that stood there for a second, a message. Oldest first, with how long it stood.
 * `kept` is what was told of this job so far. Lights that go on one after the other at the same place are one message, and the looks of the
 * AI cut it into pieces: so when it goes on there, it is told again from its beginning. Another page is a new beginning.
 */
function meanwhile(events, frame, kept = null, page = '', t = Date.now()) {
  // `page` is the app and the address. An address that could not be read this time is no other page.
  if (kept && kept.page !== page) { const [a, b] = [kept.page || '', page].map((x) => { const i = x.indexOf('|'); return i < 0 ? [x, x] : [x.slice(0, i), x.slice(i + 1)]; }); if (!(a[0] === b[0] && (!a[1] || !b[1]))) kept.list = []; if (b[1] || a[0] !== b[0]) kept.page = page; }
  // What stood there when it was told last counts only where one thing follows the other: "now yellow", and then it went out. Where nothing came before it, it may be the first of a row: it is kept, and told when something follows.
  const follows = (e) => kept.list.some((q) => Math.abs(q.c[0] - e.x - e.w / 2) <= Math.max(12, q.w * 0.35) && Math.abs(q.c[1] - e.y - e.h / 2) <= Math.max(10, q.h * 0.35) && Math.abs(t - e.ago - e.ms - q.all[q.all.length - 1].end) <= 800);
  events = (events || []).filter((e) => { if (!e.told) return true; if (!kept) return false; if (follows(e)) return true; if (e.ms <= PAUSE) kept.list.push({ c: [e.x + e.w / 2, e.y + e.h / 2], w: e.w, h: e.h, all: [{ ...e, end: t - e.ago, first: true }] }); return false; });
  const k = Number(frame.scale) || 1; const groups = []; const said = (e, rest) => (e.text ? `"${cut(e.text, 120)}"` : toneOf(e.color, rest));
  for (const e of [...(events || [])].sort((a, b) => b.ago - a.ago)) {
    const c = [e.x + e.w / 2, e.y + e.h / 2]; const near = (g) => Math.abs(g.c[0] - c[0]) <= Math.max(12, Math.min(g.w, e.w) * 0.35) && Math.abs(g.c[1] - c[1]) <= Math.max(10, Math.min(g.h, e.h) * 0.35);
    const g = groups.find(near); if (g) { g.all.push(e); if (e.w * e.h > g.w * g.h) Object.assign(g, { w: e.w, h: e.h, c }); } else groups.push({ c, w: e.w, h: e.h, all: [e] });
  }
  if (kept) {
    const same = (a, b) => Math.abs(a.c[0] - b.c[0]) <= Math.max(12, Math.min(a.w, b.w) * 0.35) && Math.abs(a.c[1] - b.c[1]) <= Math.max(10, Math.min(a.h, b.h) * 0.35) && Math.max(a.w, b.w) <= Math.min(a.w, b.w) * 2 + 8;
    for (const g of groups) {
      const fresh = g.all.map((e) => ({ ...e, end: t - e.ago })); const old = kept.list.find((k) => same(k, g)); let all = fresh;
      if (old && fresh[0].end - fresh[0].ms - old.all[old.all.length - 1].end <= PAUSE) { all = [...old.all, ...fresh]; const rest = all.map((e) => e.ms > PAUSE).lastIndexOf(true); all = rest >= 0 && rest < all.length - 1 ? all.slice(rest + 1) : all; while (all[0].first && toneOf(all[0].color, all[all.length - 1].now) === nameOfColor(all[all.length - 1].now)) all = all.slice(1); } // what it is like at rest is no light
      if (old) kept.list.splice(kept.list.indexOf(old), 1); const row = all.filter((e) => !(kept.after > 0 && e.end - e.ms <= kept.after)); if (row.length) kept.list.push({ c: g.c, w: g.w, h: g.h, all: row.slice(-FILM - 1) }); // the light of one's own click is told, but it begins no row
      if (all.length > fresh.length && all.length <= FILM) { g.all = all; g.again = all.slice(0, -fresh.length).some((e) => !e.first); }
    }
    kept.list = kept.list.slice(-30);
  }
  const lines = []; const isWordy = (g) => g.all.some((e) => e.text && (e.text.match(/[\p{L}\p{N}]/gu) || []).length > 1); const wordyOnes = groups.filter(isWordy);
  for (const g of groups) {
    // A stroke of a letter that changes its color belongs to the words that changed there.
    if (!isWordy(g) && wordyOnes.some((q) => Math.abs(q.c[0] - g.c[0]) <= q.w / 2 + 14 && Math.abs(q.c[1] - g.c[1]) <= q.h / 2 + 14)) continue;
    const wordy = g.all.some((e) => e.text && (e.text.match(/[\p{L}\p{N}]/gu) || []).length > 1); const l = []; const rest = g.all[g.all.length - 1].now; for (const e of g.all) { if (wordy ? !e.text : e.ms < 200) continue; const n = said(e, rest); const last = l[l.length - 1]; if (last && last.n === n && !wordy) last.ms += e.ms; else l.push({ n, ms: e.ms }); }
    // A clock or a counter: where it began and how far it came says it all.
    if (wordy && l.length > 7 && l.filter((x) => /^"[-+\d.,:%\s]+"$/.test(x.n)).length >= l.length * 0.8) l.splice(1, l.length - 2, { n: `… (a running number, ${l.length} seen) …`, ms: 0 });
    const now = nameOfColor(rest); if (!l.length || (!wordy && l.every((x) => x.n === now))) continue;
    lines.push({ wordy, again: g.again, line: `Meanwhile at ${Math.round((g.c[0] - (frame.originX || 0)) * k)},${Math.round((g.c[1] - (frame.originY || 0)) * k)}${g.again ? ', from its beginning' : ''}${l.length > 1 ? ', oldest first' : ''}: ${l.map((x) => (x.ms ? `${x.n} ${(x.ms / 1000).toFixed(1)} s` : x.n)).join(', ')}${wordy ? '' : `; now ${now}`}` });
  }
  const told = lines.filter((x) => x.wordy || x.again); const plainly = lines.filter((x) => !x.wordy); return (plainly.length <= 6 ? lines : told).slice(-40).map((x) => x.line).join('\n'); // when everything moves, only words stand out, and what went on there before
}

/**
 * A page that puts a question over itself does not say so: its fields stand in the tree as before. So it is asked what lies on top at the
 * middle of each control. One and the same thing over several of them, a button or a field among them, is something that lies over the page.
 */
async function markCovered(native, snap, { most = 48, budgetMs = 120 } = {}) {
  if (typeof native.hit !== 'function') return; const web = snap.elements.find((e) => e.kind === 'web area' && e.frame && e.frame.w > 200); if (!web) return;
  const own = snap.elements.filter((e) => e.frame && e.center && e.windowIndex === web.windowIndex && /button|field|text area|check|radio|combo|link|slider/.test(e.kind) && inside(e.center.x, e.center.y, web.frame)).slice(0, most); if (own.length < 2) return;
  const over = new Map(); const t0 = Date.now(); const same = (a, b) => !!a && !!b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  // Asked for all of them at once, a handful at a time: one after the other every look at a page would take a tenth of a second longer.
  const found = new Array(own.length); let next = 0; let late = false; const ask = async () => { while (next < own.length && !late) { if (Date.now() - t0 > budgetMs) { late = true; return; } const i = next++; const e = own[i]; found[i] = await native.hit({ x: Math.round(e.center.x), y: Math.round(e.center.y) }); } };
  await Promise.all(Array.from({ length: 6 }, ask)); if (late) return;
  for (const [i, e] of own.entries()) {
    const h = found[i]; const n = h && h.hit && h.node; if (!n) continue;
    if (same(n.title, e.label) || same(n.desc, e.label) || !(n.w * n.h > e.frame.w * e.frame.h * 4)) continue; const key = `${n.role}@${n.x},${n.y},${n.w},${n.h}`; over.set(key, [...(over.get(key) || []), e]);
  }
  for (const l of over.values()) if (l.length > 1 && l.length < own.length && l.some((e) => /button|field|text area/.test(e.kind))) for (const e of l) e.covered = true;
}

/** When it was last told what came and went, for each agent: what is told now is of the time since then. */
const toldAt = new WeakMap();
/** Reads all three at the same time; what the computer cannot say is left out. */
const inVain = new Set(); // windows of a browser that never said what is on their page (on Windows the page is a document, not a web area)
const pageOf = (v) => { const s = v && v.snapshot; const n = s ? (s.elements || []).length : 0; return { n, page: !!s && s.elements.some((e) => e.kind === 'web area' || e.page), key: s ? `${(s.app || {}).pid}|${((s.windows || [])[0] || {}).title || ''}` : '' }; };
async function readScreen({ agent, frame, before, told = false, kept = null, isBrowser = () => false, budgetMs = 1200, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const native = agent.native || {}; const began = Date.now(); const quiet = (p) => Promise.resolve(p).catch(() => null);
  const words = async () => { if (typeof native.ocr !== 'function') return null; const t0 = Date.now(); for (let fresh = true; Date.now() - t0 < budgetMs; fresh = false) { const r = await native.ocr(fresh ? { fresh, live: 10000 } : { fresh }); if (r && r.lines) return r.lines; if (!r || !r.pending) return null; await sleep(8); } return null; }; // read along from here on: the next time they are there already
  const forms = quiet(typeof native.shapes === 'function' ? native.shapes({ marks: true }) : null);
  // What a button without a name looks like is found out while the words are still being read.
  const looks = async (view) => { const f = (await forms) || {}; const l = await quiet(lookAt(native, { snapshot: (view && view.snapshot) || null, shapes: f.shapes || null, marks: f.marks || null })); return { view, l }; }; const first = quiet(agent.see({ budgetMs: 500, maxElements: 500 })); let icons = first.then(looks);
  let [v, lines, m] = await Promise.all([first, quiet(words()), quiet(typeof native.menus === 'function' ? native.menus({}) : null)]);
  // A browser that SwoopDive has just begun to read says what is on its page in a moment: that is worth more than a picture, and faster.
  const soon = v && v.snapshot && v.snapshot.webSoon; if (soon > 0) { await sleep(Math.min(2500, soon)); [v, lines] = await Promise.all([quiet(agent.see({ budgetMs: 500, maxElements: 500 })), quiet(words())]); }
  // A page that has just been opened is on the picture a moment before its links and buttons have names.
  let at = pageOf(v);
  if (!(soon > 0) && v && v.snapshot && isBrowser(v.snapshot.app || {}) && !at.page && !inVain.has(at.key)) {
    const t0 = Date.now(); let more = null; let waited = 0;
    for (; waited < 1500; waited = Math.max(waited + 60, Date.now() - t0)) { await sleep(60); const next = await quiet(agent.see({ budgetMs: 500, maxElements: 500 })); if (!next || !next.snapshot) break; const was = at; more = next; at = pageOf(next); if (at.page && was.page && at.n === was.n) break; }
    if (at.page) { v = more; lines = await quiet(words()); } else { if (inVain.size > 200) inVain.clear(); inVain.add(at.key); }
  }
  // Where no word reader looks along (Windows), the color of the words is asked for by their places.
  let inks = null; if (!lines && v && v.snapshot && typeof native.shapes === 'function') { const t = (v.snapshot.elements || []).filter((e) => e.frame && e.frame.h >= 8 && /^(?:text|heading.*|static text|button)$/.test(e.kind) && !e.secure).slice(0, 160).map((e) => e.frame); const r = t.length ? await quiet(native.shapes({ boxes: t })) : null; if (r && Array.isArray(r.inks)) inks = t.map((f, i) => ({ ...f, ink: r.inks[i] })).filter((x) => Array.isArray(x.ink)); }
  // What lies over the page, and below what came and went: both are looked up at the same time.
  const lying = v && v.snapshot && isBrowser(v.snapshot.app || {}) ? quiet(markCovered(native, v.snapshot)) : null;
  const snapshot = (v && v.snapshot) || null; const hidden = [...((snapshot && snapshot.secureFrames) || []), ...((snapshot && snapshot.cardsLately) || [])]; // password fields and those for a card stay out of it, as they stay out of the pictures
  // What came and went since the last time it was told.
  const passed = typeof native.diary === 'function' ? quiet(native.diary({ mark: told, ago: Date.now() - began, area: (snapshot && snapshot.windowFrame) || undefined, mask: hidden })) : null;
  await lying; icons = await icons; if (icons.view !== v) icons = await looks(v); // the page came up in between
  const past = await passed; const heard = Date.now();
  // What stood in a field for a card is in the diary as soon as the page goes away, and nobody can tell any more where the field was then. So for the time in which there was one, no words of the diary are told, only lights.
  const cardsAt = snapshot && snapshot.cardsAgo != null ? heard - snapshot.cardsAgo : 0; if (cardsAt && past && past.events && (cardsAt >= (toldAt.get(agent) || 0) - 4000 || heard - cardsAt < 120000)) past.events = past.events.filter((e) => !e.text); if (told && past) toldAt.set(agent, heard);
  // The number of a card that was typed out of the wallet stands in no word that goes out, also where the page or a word reader shows it once more.
  const clean = (x) => { if (!x || typeof agent.veil !== 'function') return x; const t = JSON.stringify(x); const c = agent.veil(t); return c === t ? x : JSON.parse(c); }; if (lines && typeof agent.bares === 'function') lines = lines.filter((l) => !agent.bares(l.text)); lines = clean(lines); if (past && past.events) past.events = clean(past.events);
  const words1 = screenWords({ snapshot, lines: lines && lines.filter((l) => !hidden.some((f) => l.x < f.x + f.w && l.x + l.w > f.x && l.y < f.y + f.h && l.y + l.h > f.y)), menus: (m && m.items) || null, shapes: ((await forms) || {}).shapes || null, bands: ((await forms) || {}).bands || null, inks, guesses: icons.l, frame, before, browser: isBrowser((snapshot && snapshot.app) || {}) });
  const web = snapshot && (snapshot.elements || []).find((e) => e.kind === 'web area' && e.frame && e.frame.w > 200); const bar = web && snapshot.elements.find((e) => /field/.test(e.kind) && e.center && e.center.y < web.frame.y && e.value);
  const board = snapshot && boardIn((snapshot.elements || []).filter(frontOf(snapshot)), frame); words1.board = board ? sayRows(board.rows) : ''; words1.meanwhile = meanwhile(past && past.events, frame, kept, `${((snapshot && snapshot.app) || {}).pid || ''}|${bar ? bar.value : ''}`, heard); return words1;
}
module.exports = { screenWords, markCovered, meanwhile, readScreen, shapesIn, waysIn, standOut, groundOf };
