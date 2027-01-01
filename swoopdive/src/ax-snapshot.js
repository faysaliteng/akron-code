'use strict';
const { siteOf } = require('./vault'); const { cardFields, SAID } = require('./card-fields'); const { framesOf } = require('./human-check');
/**
 * SwoopDive phase 1: a snapshot of one app's accessibility tree with short element ids.
 *
 * The native layer (macOS: the Swift helper's `ax_tree`; later Windows UIA and Linux
 * AT-SPI) answers a flat list of nodes `{i, p, d, role, title, desc, value, ident,
 * placeholder, x, y, w, h, enabled, focused, actions}` plus a snapshot handle. This
 * module is pure JavaScript (no Electron, no native calls) so it is unit-tested with
 * fixtures and shared by every OS adapter:
 *
 *   - picks the elements worth showing the model (controls, fields, links, rows, text
 *     with words) and gives each a short id `e1`, `e2`, … in reading order;
 *   - renders them as compact lines (`[e12] button "Save" (410,220 120×30)`), the
 *     text twin of a set-of-marks overlay, and lists the marks for the HUD to draw;
 *   - fingerprints every element so a later snapshot can say whether `e12` is still
 *     the same control (grounding.js re-matches when the app redrew);
 *   - diffs two snapshots ("did anything change after the click?").
 */

const INTERACTIVE_ROLES = new Set([
  'AXButton', 'AXPopUpButton', 'AXMenuButton', 'AXCheckBox', 'AXRadioButton', 'AXTextField', 'AXTextArea',
  'AXSecureTextField', 'AXComboBox', 'AXLink', 'AXSlider', 'AXIncrementor', 'AXDisclosureTriangle', 'AXMenuItem',
  'AXMenuBarItem', 'AXTab', 'AXSwitch', 'AXToggle', 'AXColorWell', 'AXCell', 'AXRow', 'AXOutlineRow', 'AXSearchField',
  'AXDateField', 'AXTimeField', 'AXStepper', 'AXRadioGroup', 'AXTabGroup', 'AXSegmentedControl',
]);
const TEXT_ROLES = new Set(['AXStaticText', 'AXHeading', 'AXTextField', 'AXTextArea', 'AXValueIndicator']);
const PRESS_LIKE = new Set(['Press', 'Confirm', 'Pick', 'Open', 'ShowMenu', 'Increment', 'Decrement']);
const SECURE_ROLES = new Set(['AXSecureTextField']);
const CLICKED = /^AX(?:Link|Button|PopUpButton|MenuButton|CheckBox|RadioButton|DisclosureTriangle)$/; // what a click by name is meant for
const OVER = /\bAX(?:Sheet|Popover|Menu|Dialog|SystemDialog|ApplicationDialog|ApplicationAlertDialog)\b/; // these lie on top of the rest

/** `AXPopUpButton` → `pop-up button`; `AXStaticText` → `text`. */
function roleWord(role, subrole) {
  const r = String(subrole || role || '').replace(/^AX/, '');
  const map = { StaticText: 'text', TextField: 'field', TextArea: 'text area', PopUpButton: 'pop-up', MenuButton: 'menu button', MenuItem: 'menu item', MenuBarItem: 'menu', CheckBox: 'checkbox', RadioButton: 'radio', DisclosureTriangle: 'disclosure', SecureTextField: 'password field', SearchField: 'search field', OutlineRow: 'row', ComboBox: 'combo box', Image: 'image', Heading: 'heading', Link: 'link', Button: 'button', Tab: 'tab', Row: 'row', Cell: 'cell', Slider: 'slider', Switch: 'switch', Toggle: 'toggle' };
  if (map[r]) return map[r];
  return r.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase() || 'element';
}

const HALF = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g; // an emoji cut in two: the services refuse the whole request because of it
// Names of files often come with loose accents (u and two dots), what an AI writes has them in one sign.
function clip(s, n) { s = String(s == null ? '' : s).normalize('NFC').replace(/\s+/g, ' ').trim(); return (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(HALF, ''); }
/** An identifier is a label only when a person wrote it: `_NS:122`-style auto ids are not words. */
function usefulIdent(id) { const s = String(id || '').trim(); return s && !/^_NS:|^_?[A-Z]{2,}:\d|^\d+$/.test(s) ? s : ''; }
/** A sentence that is longer than a name: told whole. The value of a heading is only its level. */
/** A text that is being written, longer than a name: what is added to it comes at its end, so the end is told as well. */
function writtenOf(n, kind, secure) { const t = String(n.value || '').normalize('NFC').replace(/\s+/g, ' ').trim(); return !secure && t.length > 80 && /^(?:field|text area|search field)$/.test(kind) && /\s/.test(t) ? { written: (t.length > 920 ? `${t.slice(0, 300)} […] ${t.slice(-600)}` : t).replace(HALF, '') } : {}; }
function wholeOf(n, secure) { const t = String((n.role === 'AXHeading' ? n.title || n.desc : n.value || n.title) || '').normalize('NFC'); return TEXT_ROLES.has(n.role) && !secure && t.length > 60 ? { whole: t.slice(0, 600).replace(HALF, '') } : {}; }
function labelOf(n) { return clip(n.title || n.desc || n.placeholder || usefulIdent(n.ident) || '', 60); }
/** Is there anything in this password field? Only yes or no: never the text, never its length. */
function isFilled(n) { return isSecureNode(n) && (n.filled === true || String(n.value || '').length > 0); }
/** How many dots a password field shows, where the system tells: never what it holds. */
function dotsOf(n) { const v = String(n.value || ''); return /^[•●∙*\u2022\u25cf]+$/.test(v) ? { dots: v.length } : {}; }
/** Of a card field: whether anything is in it, and how many digits, so that it can be seen that all of them arrived. Never the content. */
function contentOf(n) { const v = String(n.value || '').trim(); const empty = !v || v === String(n.placeholder || '').trim() || (n.role === 'AXPopUpButton' && !/\d/.test(v)); return { filled: n.filled === true || !empty, digits: empty ? 0 : (v.match(/\p{Nd}/gu) || []).length }; }
const HOLDS_ALL = /^AX(?:Window|WebArea|Group|ScrollArea|SplitGroup|Toolbar|List|Table|Outline|Row)$/;
function isSecureNode(n) { return !!n && (SECURE_ROLES.has(n.role) || SECURE_ROLES.has(n.subrole) || /password|secure/i.test(String(n.subrole || ''))); }
function hasFrame(n) { return Number(n.w) > 0 && Number(n.h) > 0; }
function isPressable(n) { return Array.isArray(n.actions) && n.actions.some((a) => PRESS_LIKE.has(a)); }

/** What the model may want to see: a control, a field, or text that says something. */
function isMarkable(n) {
  if (!hasFrame(n)) return false;
  if (n.role === 'AXWindow' || n.role === 'AXGroup' || n.role === 'AXScrollArea' || n.role === 'AXSplitGroup' || n.role === 'AXToolbar') return false;
  if (INTERACTIVE_ROLES.has(n.role) || isPressable(n)) return true;
  if (TEXT_ROLES.has(n.role)) return Boolean(clip(n.value || n.title || n.desc, 200));
  return false;
}

/** Stable identity of a control across snapshots: role plus its own words, not its position. */
function fingerprint(n) {
  return [n.role || '', n.subrole || '', n.ident || '', n.title || '', n.desc || '', n.placeholder || ''].map((s) => String(s).trim().toLowerCase()).join('|');
}

function center(n) { return { x: Math.round(Number(n.x) + Number(n.w) / 2), y: Math.round(Number(n.y) + Number(n.h) / 2) }; }

/** Reading order: top to bottom in bands of ~24 px, left to right inside a band. */
function readingOrder(a, b) {
  const ba = Math.floor(Number(a.y) / 24), bb = Math.floor(Number(b.y) / 24);
  return ba !== bb ? ba - bb : Number(a.x) - Number(b.x);
}

/**
 * A table whose rows nobody names: Edge on Windows gives the cells of a simple one loose, all in the page itself, in reading order.
 * Three lines of cells with the same columns are a table, and its lines are its rows. A cell that is scrolled out of sight has its words
 * but no place there: its row is counted off by the columns. Cells that can be pressed (a calendar, a board) keep a place of their own each.
 * @returns {Map<number,{row:number,side:string}>} the cells by their number; `side`: out of sight, 'up' or 'down'
 */
function looseRows(nodes, inPage) {
  const out = new Map(); const by = new Map(); const cell = (n) => /^AX(?:Group|Cell)$/.test(n.role) && !isPressable(n) && !n.focused;
  for (const n of nodes) if (n.p >= 0) { if (!by.has(n.p)) by.set(n.p, []); by.get(n.p).push(n); }
  for (const kids of by.values()) {
    if (kids.length < 6 || !kids.some(cell) || !inPage(kids[0])) continue; const lines = [];
    for (let k = 0; k < kids.length; k++) { const n = kids[k]; if (!cell(n) || !hasFrame(n) || n.off) continue; const l = lines[lines.length - 1]; const z = l && l.to === k - 1 && kids[l.to]; if (z && Math.abs(center(z).y - center(n).y) <= 4 && n.x > z.x) { l.to = k; l.x.push(n.x); } else lines.push({ from: k, to: k, x: [n.x] }); }
    const like = (a, b) => b.from === a.to + 1 && a.x.length === b.x.length && a.x.every((x, i) => Math.abs(x - b.x[i]) <= 3);
    for (let a = 0; a < lines.length;) {
      let b = a; while (b + 1 < lines.length && like(lines[b], lines[b + 1])) b++; const many = lines[a].x.length; const named = kids.slice(lines[a].from, lines[b].to + 1).filter((n) => labelOf(n)).length;
      if (b - a >= 2 && many >= 2 && named >= (b - a + 1) * 2) {
        const gone = (k) => kids[k] && cell(kids[k]) && !hasFrame(kids[k]) && !out.has(kids[k].i); const line = (k, side) => { for (let i = 0; i < many; i++) out.set(kids[k + i].i, { row: kids[k].i, side }); }; const whole = (k) => k >= 0 && Array.from({ length: many }, (_, i) => gone(k + i)).every(Boolean);
        for (let l = a; l <= b; l++) line(lines[l].from, ''); for (let k = lines[a].from - many; whole(k); k -= many) line(k, 'up'); for (let k = lines[b].to + 1; whole(k); k += many) line(k, 'down');
      }
      a = b + 1;
    }
  }
  return out;
}
/**
 * Build a snapshot from a native answer.
 * @param {object} raw   `{snap, nodes, app, focusedWindow, inspected, timedOut, truncated, elapsedMs}`
 * @param {object} [o]   `{maxElements=150, now=Date.now()}`
 */
function buildSnapshot(raw, o = {}) {
  const maxElements = Math.max(10, Math.min(600, Number(o.maxElements) || 150));
  const at = Number.isFinite(o.now) ? o.now : Date.now();
  const nodes = Array.isArray(raw && raw.nodes) ? raw.nodes : [];
  const byIndex = new Map(nodes.map((n) => [n.i, n]));
  // Each window root gets a number so a line can say which window a control is in.
  const windows = nodes.filter((n) => n.role === 'AXWindow');
  // A window inside a window is a part of it: a Store app of Windows stands whole in one. Not so where it is told as a window of its own as well, as a dialog is that also stands under its owner (there with its invisible border).
  const within = (n, r) => { for (let q = n, k = 0; q && k < 200; q = q.p >= 0 ? byIndex.get(q.p) : null, k++) if (q === r) return true; return false; }; const close = (a, b) => ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= 34);
  const apart = new Set(windows.filter((w) => w.p >= 0 && windows.some((r) => !(r.p >= 0) && (r.title || '') === (w.title || '') && close(r, w) && !within(w, r))));
  const windowOf = (n) => { let found = null; for (let q = n.p >= 0 ? byIndex.get(n.p) : n, k = 0; q && k < 200; q = q.p >= 0 ? byIndex.get(q.p) : null, k++) if (q.role === 'AXWindow') { found = q; if (apart.has(q)) break; } return found; };
  // An open menu that is a window of its own (Windows); its items can stand in one more window inside it.
  const hangs = (w) => { for (let q = w, k = 0; q && k < 200; q = q.p >= 0 ? byIndex.get(q.p) : null, k++) if (q.popup === true) return true; return false; };
  // The fields for the data of a card, found among all nodes. Their content is told to nobody, and neither are the words in them (Chrome gives a field's text once more, as a child of it).
  const pageOf = (n) => { for (let q = n, k = 0; q && k < 200; q = byIndex.get(q.p), k++) if (q.role === 'AXWebArea' || q.url) return q; return null; }; const cardy = cardFields(nodes, { windowOf, frameOf: (n) => { const p = pageOf(n); return p && pageOf(byIndex.get(p.p)) ? p : null; } });
  if (cardy.size) for (const n of nodes) { if (cardy.has(n.i) || !(n.p >= 0)) continue; for (let q = byIndex.get(n.p), k = 0; q && k < 6; q = byIndex.get(q.p), k++) if (cardy.has(q.i)) { cardy.set(n.i, { inner: true }); break; } }
  const known = String((o && o.covers) || '').split('\n').filter(Boolean); const tellsCard = known.length ? (n) => { const t = [n.title, n.desc, n.value, n.placeholder].join(' ').replace(/[\s-]+/g, ''); return known.some((k) => t.includes(k)); } : () => false; // the number that was typed, shown once more by the page
  // The frames of a check that a person is there ("I am not a robot"), and what lies in them: it is the user's part, and nothing in the list below would tell of it (human-check.js).
  const checks = framesOf(nodes, (n) => !!pageOf(byIndex.get(n.p))); const inCheck = (n) => { if (!checks.length) return false; for (let q = n, k = 0; q && k < 200; q = byIndex.get(q.p), k++) if (checks.includes(q)) return true; return false; };
  // Reading order inside a window; the focused window's elements come first, then the others in order.
  const focusedWin = windows.find((w) => w.title && w.title === String((raw && raw.focusedWindow) || '')) || windows[0] || null;
  const winRank = (n) => { const w = windowOf(n); if (!w) return windows.length + 1; return w === focusedWin ? 0 : windows.indexOf(w) + 1; };
  // What a page has scrolled away comes last: the list is short, and nobody can click it now.
  // A heading or a cell that only holds a link or a button of the same name is not told beside it: its middle can lie in the empty space next to the link, where a click does nothing.
  const said = (n) => clip(n.title || n.desc || n.value || '', 200).toLowerCase(); const doubled = new Set();
  for (const n of nodes) if (n.p >= 0 && CLICKED.test(n.role) && n.enabled !== false && said(n)) for (let q = byIndex.get(n.p), k = 0; q && k < 6 && q.role !== 'AXWindow'; q = byIndex.get(q.p), k++) if (/^AX(?:Heading|Cell)$/.test(q.role) && said(q) === said(n) && q.focused !== true && ((hasFrame(n) && !n.off) || !hasFrame(q) || q.off)) doubled.add(q); // the cell that has the keyboard is told, and what can be seen when its link cannot
  const quiet = (n) => !!(cardy.get(n.i) || {}).inner || (!cardy.has(n.i) && tellsCard(n));
  const picked = nodes.filter((n) => isMarkable(n) && !doubled.has(n) && !quiet(n)).sort((a, b) => (winRank(a) - winRank(b)) || (a.off ? 1 : 0) - (b.off ? 1 : 0) || readingOrder(a, b));
  const inPage = (n) => { for (let q = n, k = 0; q && k < 200; q = byIndex.get(q.p), k++) if (q.role === 'AXWebArea' || q.url || q.nativeRole === 'Document') return true; return false; }; // of the page, not of the browser around it
  const loose = looseRows(nodes, inPage); const rowOf = (n) => { for (let q = n, k = 0; q && k < 12; q = byIndex.get(q.p), k++) { if (/^AX(Row|OutlineRow)$/.test(q.role)) return q.i; if (loose.has(q.i)) return loose.get(q.i).row; } return -1; }; // the cells of one row belong together
  // Controls that are there, but scrolled out of view: nobody can click them now, but their app can bring them into view. Of a password field its name is told, never what is in it. A field is called a field, or nobody could tell it from the caption beside it.
  // What can be seen of something: the part inside every list or page that scrolls round it, and inside its window. A sheet or a popover may be larger than the window it hangs on.
  const seenParts = new Map(); const seenOf = (n) => { if (seenParts.has(n)) return seenParts.get(n); const r = { x: Number(n.x), y: Number(n.y), x2: Number(n.x) + Number(n.w), y2: Number(n.y) + Number(n.h), all: true }; const c = center(n);
    for (let q = byIndex.get(n.p), k = 0; q && k < 200; q = byIndex.get(q.p), k++) {
      if ((q.role === 'AXMenu' && !inPage(q)) || q.nativeRole === 'ComboBox') break; // an open menu lies over everything, and so does the open list of a combo box (Windows: what of it is not open has no place there)
      const f = q.role === 'AXWindow' ? windowOf(n) : q; const last = /^AX(?:Window|Sheet|Popover)$/.test(q.role) || (q.role === 'AXScrollArea' && (byIndex.get(q.p) || {}).role === 'AXComboBox');
      if ((last || q.role === 'AXScrollArea') && hasFrame(f)) { if (c.x < f.x || c.y < f.y || c.x > f.x + f.w || c.y > f.y + f.h) r.all = false; r.x = Math.max(r.x, f.x); r.y = Math.max(r.y, f.y); r.x2 = Math.min(r.x2, f.x + f.w); r.y2 = Math.min(r.y2, f.y + f.h); }
      if (last) break;
    } seenParts.set(n, r); return r; };
  // The middle of a long text or a large picture can lie far below its window: then the middle of what is seen of it is its place.
  const partly = (n) => { const r = seenOf(n); return !r.all && r.x2 - r.x >= 40 && r.y2 - r.y >= 40 ? { x: Math.round((r.x + r.x2) / 2), y: Math.round((r.y + r.y2) / 2) } : null; };
  const outside = (n) => n.off || !hasFrame(n) || (!seenOf(n).all && !partly(n));
  const away = nodes.filter((n) => n.role !== 'AXWindow' && !doubled.has(n) && !quiet(n) && (INTERACTIVE_ROLES.has(n.role) || TEXT_ROLES.has(n.role) || isPressable(n)) && (labelOf(n) || (n.value && !isSecureNode(n))) && outside(n)).slice(0, 600).map((n) => { const w = windowOf(n); return { index: n.i, kind: TEXT_ROLES.has(n.role) && !/^AXText(?:Field|Area)$/.test(n.role) ? 'text' : roleWord(n.role, n.subrole), label: labelOf(n) || (isSecureNode(n) || cardy.has(n.i) ? '' : clip(n.value, 60)), windowIndex: w ? windows.indexOf(w) + 1 : 0, center: hasFrame(n) ? center(n) : null, row: rowOf(n) }; });
  for (const [i, c] of loose) { const n = byIndex.get(i); if (!c.side || quiet(n) || cardy.has(i) || away.length >= 600) continue; const w = windowOf(n); away.push({ index: i, kind: 'text', label: labelOf(n), windowIndex: w ? windows.indexOf(w) + 1 : 0, center: null, row: c.row, side: c.side }); }
  // What lies on top (a sheet, a dialog of the page, an open list) and what has the keyboard is never what is left out when there is too much.
  const over = new Map(); const onTop = (n) => { if (!n) return false; if (over.has(n.i)) return over.get(n.i); over.set(n.i, false); const is = n.popup === true || (n.role !== 'AXWindow' && OVER.test(`${n.role} ${n.subrole || ''}`)) || (n.p >= 0 && onTop(byIndex.get(n.p))); over.set(n.i, is); return is; };
  let must = picked.length > maxElements ? picked.filter((n) => n.focused === true || onTop(n)).slice(0, maxElements) : []; const keep = new Set(must); must = must.length;
  // Areas that say nothing of what is in them: a photo, a map, a drawing.
  const box = focusedWin && hasFrame(focusedWin) ? focusedWin : null; const pictures = box ? nodes.filter((n) => /^AX(?:Image|Canvas|LayoutArea)$/.test(n.role) && hasFrame(n) && !n.off && n.w * n.h >= box.w * box.h * 0.2 && !outside(n)).slice(0, 4).map((n) => ({ x: Number(n.x), y: Number(n.y), w: Number(n.w), h: Number(n.h), ...(labelOf(n) ? { name: labelOf(n) } : {}) })) : [];
  // The line on top of a window with its own title and the buttons that make it small, large or close it (Windows, Linux): that is no headline of what is in the window.
  const bars = new Map(); const barOf = (w) => { if (!w || !hasFrame(w)) return []; if (!bars.has(w)) { const own = nodes.filter((n) => n.role !== 'AXWindow' && hasFrame(n) && Number(n.h) <= 60 && Number(n.y) - Number(w.y) < 48 && windowOf(n) === w && !inPage(n)); const ends = own.filter((n) => n.role === 'AXButton' && Number(n.w) <= 70 && Number(n.y) - Number(w.y) <= 12 && Number(n.x) + Number(n.w) >= Number(w.x) + Number(w.w) - 200);
    bars.set(w, [...own.filter((n) => TEXT_ROLES.has(n.role) && w.title && said(n) === clip(w.title, 200).toLowerCase()), ...(ends.length > 1 ? ends : [])]); } return bars.get(w); };
  const seen = new Set(); let more = false; // left out for lack of room; what is only merged is not missing
  const elements = [];
  for (const n of picked) {
    const kept = keep.has(n); if (kept) must--; else if (keep.size && elements.length >= maxElements - must) { more = true; continue; }
    // Two nodes with the same words at the same spot (a row and its own text) show once; the
    // first in reading order (the container) keeps the id. Unlabelled nodes are never merged.
    const card = cardy.get(n.i) || null; const words = clip(n.title || n.desc || (card ? '' : n.value) || n.placeholder || '', 200).toLowerCase();
    const key = words ? `${outside(n) ? 'off ' : ''}${words}@${Math.round(n.x / 4)},${Math.round(n.y / 4)}` : ''; // what is out of view in one window can be seen in the list that hangs over it
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    if (elements.length >= maxElements) { more = true; break; }
    const win = windowOf(n);
    const secure = isSecureNode(n);
    elements.push({
      id: `e${elements.length + 1}`,
      index: n.i,
      role: n.role,
      subrole: n.subrole || '',
      kind: roleWord(n.role, n.subrole),
      label: labelOf(n), ...wholeOf(n, secure || !!card), ...writtenOf(n, roleWord(n.role, n.subrole), secure || !!card), ...(o.full && !secure && String(n.title || n.desc || '').length > 60 ? { long: clip(n.title || n.desc, 600) } : {}),
      // A password field's value never leaves this module: AppKit gives bullets (a length leak), a
      // "show password" toggle or a custom field gives the secret itself.
      value: secure || card ? '' : clip(n.value || '', 80), ...(Number.isFinite(n.min) && Number.isFinite(n.max) && n.max > n.min ? { min: n.min, max: n.max } : {}),
      placeholder: n.placeholder || '',
      ident: n.ident || '',
      frame: { x: Number(n.x), y: Number(n.y), w: Number(n.w), h: Number(n.h) },
      center: partly(n) || center(n), ...(outside(n) ? { off: true } : win && hasFrame(win) && Number(n.y) < Number(win.y) - 1 ? { above: true } : {}), ...(barOf(win).includes(n) ? { bar: true } : {}), // `above`: it begins over the upper edge of its window, scrolled half away
      enabled: n.enabled !== false,
      focused: n.focused === true, ...(onTop(n) ? { over: true } : {}), ...(inPage(n) ? { page: true } : {}), ...(inCheck(n) ? { check: true } : {}),
      secure,
      ...(secure ? { filled: isFilled(n), ...dotsOf(n) } : {}), ...(card ? { ...card, ...contentOf(n) } : {}),
      actions: Array.isArray(n.actions) ? n.actions.slice() : [],
      pressable: isPressable(n),
      windowIndex: win ? windows.indexOf(win) + 1 : 0,
      ...(rowOf(n) >= 0 ? { row: rowOf(n) } : {}),
      fp: fingerprint(n),
    });
  }
  // Which site a password field belongs to: that of the page (or the frame in it) around the field, as the browser tells it.
  const siteAround = (n) => { for (let q = n, k = 0; q && k < 200; q = byIndex.get(q.p), k++) if (q.role === 'AXWebArea' || q.url) return { page: true, site: siteOf(q.url) }; return { page: false, site: '' }; };
  for (const e of elements) if (e.secure || e.card) Object.assign(e, siteAround(byIndex.get(e.index))); else if (e.page && /field|combo|pop[ -]?up|text ?area/i.test(e.kind)) e.site = siteAround(byIndex.get(e.index)).site;
  const byId = new Map(elements.map((e) => [e.id, e]));
  const app = raw && raw.app && typeof raw.app === 'object' ? raw.app : {};
  // Every password field in the walked tree, not only the ones that made the capped element list (the helper
  // reports them on their own; older helpers do not, then the nodes themselves are scanned).
  const secureFrames = [];
  const addFrame = (f) => { if (f && Number(f.w) > 0 && Number(f.h) > 0) { const r = { x: Number(f.x), y: Number(f.y), w: Number(f.w), h: Number(f.h) }; if (!secureFrames.some((q) => q.x === r.x && q.y === r.y && q.w === r.w && q.h === r.h)) secureFrames.push(r); } };
  for (const n of nodes) if (isSecureNode(n)) addFrame(n);
  const cardFrames = []; for (const n of nodes) if (((cardy.get(n.i) || {}).card || (!cardy.has(n.i) && tellsCard(n))) && hasFrame(n) && !HOLDS_ALL.test(n.role)) { addFrame(n); cardFrames.push({ x: Number(n.x), y: Number(n.y), w: Number(n.w), h: Number(n.h) }); }
  if (raw && Array.isArray(raw.secureFrames)) for (const f of raw.secureFrames) addFrame(f);
  // The focused control, even when it is past the element cap or outside the walk (helper `focus`).
  const focusedEl = elements.find((e) => e.focused) || null;
  const focusedNode = nodes.find((n) => n.focused === true) || null;
  const rf = raw && raw.focus && typeof raw.focus === 'object' ? raw.focus : null;
  let focus = null;
  if (focusedEl) focus = { inView: true, id: focusedEl.id, role: focusedEl.role, subrole: focusedEl.subrole, kind: focusedEl.kind, label: focusedEl.label, placeholder: focusedEl.placeholder, secure: focusedEl.secure, ...(!focusedEl.secure && (focusedEl.value.trim() || (focusedEl.card && focusedEl.filled)) ? { holds: true } : {}), ...siteAround(byIndex.get(focusedEl.index)), ...(focusedEl.secure || focusedEl.card ? { filled: focusedEl.filled } : {}), ...(focusedEl.card ? { card: focusedEl.card, ...(focusedEl.group ? { group: focusedEl.group, of: focusedEl.of } : {}) } : {}), frame: focusedEl.frame };
  else if (focusedNode || rf) {
    const fn = focusedNode || rf;
    focus = { inView: false, id: '', role: String(fn.role || ''), subrole: String(fn.subrole || ''), kind: roleWord(fn.role, fn.subrole), label: labelOf(fn), placeholder: String(fn.placeholder || ''), secure: isSecureNode(fn) || !!(rf && rf.secure), ...(!isSecureNode(fn) && !(rf && rf.secure) && String(fn.value || '').trim() ? { holds: true } : {}), ...(focusedNode ? siteAround(focusedNode) : {}), ...(focusedNode && (cardy.get(focusedNode.i) || {}).card ? { card: cardy.get(focusedNode.i).card } : {}), ...(isFilled(fn) ? { filled: true } : {}), frame: hasFrame(fn) ? { x: Number(fn.x), y: Number(fn.y), w: Number(fn.w), h: Number(fn.h) } : null };
  }
  if (focus && focus.secure && focus.frame) addFrame(focus.frame);
  // A question of the app itself over its front window, as Safari's "Do you want to save this password?" is.
  // On Windows Edge and Chrome ask the same in a small window of their own. It is told as such, with its buttons, so that one of them can be pressed.
  const below = (top) => nodes.filter((n) => { for (let q = byIndex.get(n.p), k = 0; q && k < 40; q = byIndex.get(q.p), k++) if (q === top) return true; return false; });
  const asking = nodes.find((n) => n.role === 'AXSheet' && windowOf(n) === focusedWin) || null; let sheet = null;
  const small = asking ? null : nodes.find((n) => n.role === 'AXWindow' && n.popup === true && String(n.title || '').trim() && below(n).filter((x) => x.role === 'AXButton' && labelOf(x)).length > 1);
  if (small) {
    const inside = below(small); const names = inside.filter((n) => n.role === 'AXButton' && labelOf(n)).map((n) => ({ index: n.i, name: labelOf(n) }));
    sheet = { popup: true, words: clip([small.title, ...inside.filter((n) => n.role === 'AXStaticText' && !quiet(n)).map((n) => String(n.value || n.title || n.desc || ''))].join(' ').trim(), 300), buttons: names.map((x) => x.name), names,
      secure: inside.some((n) => isSecureNode(n) && !isFilled(n)), filled: inside.some(isFilled), frame: hasFrame(small) ? { x: Number(small.x), y: Number(small.y), w: Number(small.w), h: Number(small.h) } : null };
  }
  if (asking) {
    const inside = below(asking);
    sheet = { words: clip(inside.filter((n) => n.role === 'AXStaticText' && !quiet(n)).map((n) => String(n.value || n.title || n.desc || '')).join(' ').trim(), 300), buttons: inside.filter((n) => n.role === 'AXButton').map((n) => labelOf(n)).filter(Boolean),
      secure: inside.some(isSecureNode), frame: hasFrame(asking) ? { x: Number(asking.x), y: Number(asking.y), w: Number(asking.w), h: Number(asking.h) } : null };
  }
  // The site of the page that is open in this window: the largest page that lies in no other.
  const sites = nodes.filter((n) => n.url && hasFrame(n)); const outer = sites.filter((n) => { for (let q = byIndex.get(n.p), k = 0; q && k < 200; q = byIndex.get(q.p), k++) if (q.url) return false; return !focusedWin || windowOf(n) === focusedWin; }).sort((a, b) => b.w * b.h - a.w * a.h)[0];
  // The browser's own list of what was typed into such a field before (Edge and Chrome on Windows): it belongs to the browser, lies wholly over the page and covers the next field.
  const sheetOfPaper = nodes.find((n) => (n.role === 'AXWebArea' || n.nativeRole === 'Document') && hasFrame(n)); const own = sheetOfPaper && nodes.find((n) => n.role === 'AXList' && hasFrame(n) && !inPage(n) && n.y >= sheetOfPaper.y && n.x >= sheetOfPaper.x && n.x + n.w <= sheetOfPaper.x + sheetOfPaper.w && n.y + n.h <= sheetOfPaper.y + sheetOfPaper.h + 2);
  const offers = own ? { x: Number(own.x), y: Number(own.y), w: Number(own.w), h: Number(own.h) } : null;
  // `true`/`false` from a helper that reports it; null when the helper is older and cannot say.
  const focusKnown = raw && typeof raw.focusKnown === 'boolean' ? (raw.focusKnown || !!focus) : (focus ? true : null);
  return {
    snap: String((raw && raw.snap) || ''),
    at,
    app: { name: String(app.name || app.localizedName || ''), bundleId: String(app.bundleId || app.bundle || ''), pid: Number(app.pid) || 0 },
    focusedWindow: String((raw && raw.focusedWindow) || ''),
    ...(raw && raw.silent ? { silent: true } : {}), // the program in front answers nobody: it hangs
    windows: windows.map((w, i) => ({ n: i + 1, title: clip(w.title || '', 80), frame: { x: Number(w.x), y: Number(w.y), w: Number(w.w), h: Number(w.h) }, ...(hangs(w) ? { popup: true } : {}) })),
    // The front window's rectangle in screen points (the live capture is cropped to it when a target app is named).
    windowFrame: focusedWin && Number(focusedWin.w) > 0 ? { x: Number(focusedWin.x), y: Number(focusedWin.y), w: Number(focusedWin.w), h: Number(focusedWin.h) } : null,
    elements, page: outer ? String(outer.url) : '',
    ...(pictures.length ? { pictures } : {}), ...(checks.length ? { checks: checks.map((n) => ({ x: Number(n.x), y: Number(n.y), w: Number(n.w), h: Number(n.h) })) } : {}),
    away,
    secureFrames, ...(cardFrames.length ? { cardFrames } : {}),
    webSoon: Number(raw && raw.webSoon) || 0, // ms until this browser shows what is on its pages
    focus,
    sheet,
    ...(offers ? { offers } : {}),
    focusKnown,
    stats: { nodes: nodes.length, inspected: Number(raw && raw.inspected) || nodes.length, timedOut: Boolean(raw && raw.timedOut), truncated: Boolean(raw && raw.truncated) || more, treeIncomplete: Boolean(raw && (raw.timedOut || raw.truncated)), elapsedMs: Number(raw && raw.elapsedMs) || 0 },
    resolve(id) { return byId.get(String(id || '').trim().toLowerCase()) || null; },
    /**
     * The one element whose own label (else value) is exactly `label`, case-insensitively; a `kind` narrows twins
     * ("9" the button, not "9" the display). Several left → `{ ambiguous: [...] }`; none → null. Press by label lets a
     * small model name a keypad key or a list entry without reading ids off a long view.
     */
    resolveLabel(label, { kind = '' } = {}) {
      const want = String(label == null ? '' : label).trim().toLowerCase();
      if (!want) return null;
      const norm = (v) => String(v == null ? '' : v).trim().toLowerCase();
      let hits = elements.filter((e) => e.enabled !== false && (norm(e.label) === want || (!e.label && norm(e.value) === want)));
      if (!hits.length) hits = elements.filter((e) => e.enabled !== false && norm(e.value) === want);
      if (kind && hits.length > 1) { const k = hits.filter((e) => e.kind === kind); if (k.length) hits = k; }
      if (hits.length > 1) { const pressable = hits.filter((e) => PRESS_LIKE.has(e.role) || e.kind === 'button'); if (pressable.length === 1) hits = pressable; }
      if (hits.length === 1) return hits[0];
      return hits.length ? { ambiguous: hits } : null;
    },
    marks() { return elements.map((e) => ({ id: e.id, x: e.frame.x, y: e.frame.y, w: e.frame.w, h: e.frame.h, label: e.label, focused: e.focused, secure: e.secure })); },
    render(opts) { return renderSnapshot(this, opts); },
  };
}

/** One line per element, the model-facing twin of the marks overlay. */
function renderSnapshot(snapshot, { maxLines = 150, coordinates = true } = {}) {
  const out = [];
  const head = [snapshot.app.name || 'App'];
  if (snapshot.focusedWindow) head.push(`window "${clip(snapshot.focusedWindow, 60)}"`);
  if (snapshot.windows.length > 1) head.push(`${snapshot.windows.length} windows`);
  if (snapshot.silent) head.push('it does not answer: it hangs');
  out.push(head.join(' · '));
  let lines = 0;
  for (const e of snapshot.elements) {
    if (lines >= maxLines) { out.push(`… ${snapshot.elements.length - lines} more elements (ask for a narrower view)`); break; }
    const bits = [`[${e.id}]`, e.kind];
    if (e.label) bits.push(`"${e.label}"`);
    if (e.value && e.value !== e.label) bits.push(`= "${clip(e.value, 40)}"`);
    if (e.placeholder && e.placeholder !== e.label) bits.push(`placeholder "${clip(e.placeholder, 30)}"`);
    if (coordinates) bits.push(`(${e.frame.x},${e.frame.y} ${e.frame.w}×${e.frame.h})`);
    if (snapshot.windows.length > 1 && e.windowIndex) bits.push(`w${e.windowIndex}`);
    if (e.focused) bits.push('focused');
    if (!e.enabled) bits.push('disabled');
    if (e.secure) bits.push(e.filled ? 'secure, filled in' : 'secure'); else if (e.card) bits.push(`${SAID[e.card]}${e.filled ? ', filled in' : ''}`);
    out.push(bits.join(' '));
    lines++;
  }
  if (snapshot.stats.timedOut) out.push('(the tree was read within its time budget; deeper parts may be missing)');
  else if (snapshot.stats.truncated) out.push('(more elements exist; narrow the view or scroll)');
  return out.join('\n');
}

/**
 * Find the element of `next` that is `el` (from an older snapshot): same fingerprint,
 * nearest frame. Returns null when none shares its fingerprint.
 */
function rematch(el, next) {
  if (!el || !next) return null;
  const same = next.elements.filter((e) => e.fp === el.fp);
  if (!same.length) return null;
  same.sort((a, b) => dist(a.center, el.center) - dist(b.center, el.center));
  return same[0];
}
function dist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }

/** What changed between two snapshots, by fingerprint (ids are per snapshot). */
function diffSnapshots(prev, next) {
  // Twins (two "Back" buttons) get an ordinal, so a second one appearing counts as added.
  const keyed = (els) => { const m = new Map(), seen = new Map(); for (const e of els) { const base = `${e.fp}#${e.windowIndex}`; const k = (seen.get(base) || 0) + 1; seen.set(base, k); m.set(`${base}#${k}`, e); } return m; };
  const pf = keyed(prev ? prev.elements : []), nf = keyed(next ? next.elements : []);
  const added = [], removed = [], changed = [];
  for (const [k, e] of nf) {
    const p = pf.get(k);
    if (!p) added.push(e);
    else if (p.value !== e.value || p.focused !== e.focused || p.enabled !== e.enabled) changed.push({ before: p, after: e });
  }
  for (const [k, e] of pf) if (!nf.has(k)) removed.push(e);
  const focusMoved = (prev && prev.focusedWindow) !== (next && next.focusedWindow);
  return { added, removed, changed, focusMoved, any: Boolean(added.length || removed.length || changed.length || focusMoved) };
}

module.exports = { buildSnapshot, renderSnapshot, rematch, diffSnapshots, fingerprint, isMarkable, roleWord, INTERACTIVE_ROLES, PRESS_LIKE };
