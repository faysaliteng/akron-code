'use strict';
/**
 * The screen in words, for a model that reads much faster than it looks: the controls of the window in front and the
 * text on the screen, each with its middle in the pixels of the newest picture. Controls come from the accessibility
 * tree, text from the word reader of the computer; both stay on it until the model gets them, like the picture.
 */
const CONTROLS = 90; const TEXTS = 110; const LONG = 170;
const plain = (t) => String(t || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const cut = (t, n) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const inside = (x, y, b) => !!b && x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
const STATE = /segment|check|radio|switch|toggle|tab/;

/**
 * @param {object} o
 * @param {object} o.snapshot   of the app in front (ax-snapshot.js), or null
 * @param {Array}  o.lines      words in the picture `{ text, x, y, w, h }` in screen points, or null
 * @param {Array}  o.menus      `{ title, x, y, w, h, bar, enabled }`, or null
 * @param {object} o.frame      the picture: `{ originX, originY, scale, width, height }`
 * @param {boolean} o.browser   is a browser in front
 * @param {Set}    o.before     the texts outside the front window that were there the last time; is brought up to date
 * @returns {{ text: string, rich: boolean }}  rich: enough to work with, without a picture
 */
function screenWords({ snapshot = null, lines = null, menus = null, frame, browser = false, before = new Set() }) {
  const k = Number(frame.scale) || 1; const at = (x, y) => [Math.round((x - (frame.originX || 0)) * k), Math.round((y - (frame.originY || 0)) * k)]; const seen = (p) => p[0] >= 0 && p[1] >= 0 && p[0] <= frame.width && p[1] <= frame.height;
  const out = []; const snap = snapshot && snapshot.elements ? snapshot : null; const box = snap && snap.windowFrame; const app = (snap && snap.app && snap.app.name) || '';
  const front = snap ? ((snap.elements.find((e) => box && e.windowIndex && inside(e.center.x, e.center.y, box)) || {}).windowIndex || 0) : 0;
  const mine = snap ? snap.elements.filter((e) => !front || !e.windowIndex || e.windowIndex === front) : [];
  if (app) { const c = box ? [at(box.x, box.y), at(box.x + box.w, box.y + box.h)] : null; out.push(`In front: ${app}${snap.focusedWindow ? `, window "${cut(snap.focusedWindow, 80)}"` : ''}${c ? `, from ${c[0].join(',')} to ${c[1].join(',')}` : ''}.`); }

  // The controls. Of a browser's tabs only the one that is open: the others are nobody's business and only cost time.
  const tabs = mine.filter((e) => browser && /^tab/.test(e.kind) && e.kind !== 'tab group'); const bar = browser ? mine.find((e) => /field/.test(e.kind) && /address|url|search bar/i.test(e.label)) : null; const beside = (e) => bar && e !== bar && /pop-up|menu button/.test(e.kind) && Math.abs(e.center.y - bar.center.y) < 14;
  const known = new Set(); const list = [];
  for (const e of mine) {
    if (/^(tab group|ruler|group|scroll area|image|window|cell|row)$/.test(e.kind) && !e.label) continue; if (/^(close|minimize|zoom|full screen) button$/.test(e.kind) || beside(e) || (tabs.includes(e) && e.value !== '1') || (tabs.length && /^(mute tab|close)$/i.test(e.label))) continue;
    const p = at(e.center.x, e.center.y); if (!seen(p)) continue; const words = e.label || ''; const v = e.secure ? '' : String(e.value || '');
    if (!words && !v && !/field|area|button|combo/.test(e.kind)) continue; for (const w of [words, v]) if (plain(w).length > 1) known.add(plain(w));
    const state = STATE.test(e.kind) && /^[01]$/.test(v) ? (v === '1' ? ' (on)' : ' (off)') : v && plain(v) !== plain(words) ? ` = "${cut(v, 80)}"` : '';
    list.push(`${words ? `"${cut(words, 60)}" ` : ''}${e.kind}${state} ${p.join(',')}${e.focused ? ' has the keyboard' : ''}${e.enabled === false ? ' (disabled)' : ''}${e.secure ? ' (password: the user types it)' : ''}`);
  }
  if (list.length) out.push(`Controls:\n${list.slice(0, CONTROLS).join('\n')}${list.length > CONTROLS ? `\n(${list.length - CONTROLS} more)` : ''}`);
  if (tabs.length > 1) out.push(`(${tabs.length} tabs are open.)`);

  // An open menu lies on top; the titles of the menu bar are the way to the rest.
  const open = (menus || []).filter((m) => !m.bar); const titles = (menus || []).filter((m) => m.bar).slice(1);
  if (open.length) out.push(`Open menu:\n${open.slice(0, 80).map((m) => `"${cut(m.title, 60)}" ${at(m.x + m.w / 2, m.y + m.h / 2).join(',')}${m.enabled === false ? ' (disabled)' : ''}`).join('\n')}`);
  if (titles.length) out.push(`Menu bar: ${titles.map((m) => cut(m.title, 24)).join(', ')}.`);

  // The text: what no control has said yet. Outside the window in front only what is new, a dialog or a menu that came up.
  const own = []; const other = []; const now = new Set(); const barEnd = titles.length ? Math.max(...(menus || []).filter((m) => m.bar).map((m) => m.y + m.h)) : 0;
  for (const l of lines || []) {
    const cx = l.x + l.w / 2; const cy = l.y + l.h / 2; const t = plain(l.text); if (!t || (barEnd && cy <= barEnd)) continue; const p = at(cx, cy); const line = `"${cut(l.text, LONG)}" ${p.join(',')}`;
    if (!box || inside(cx, cy, box)) { if (!known.has(t)) own.push(line); } else { const key = `${t}@${Math.round(cx / 12)},${Math.round(cy / 12)}`; now.add(key); if (!before.has(key)) other.push(line); }
  }
  const first = !before.size; before.clear(); for (const x of now) before.add(x);
  if (own.length) out.push(`Text in it:\n${own.slice(0, TEXTS).join('\n')}${own.length > TEXTS ? `\n(${own.length - TEXTS} more lines)` : ''}`);
  if (other.length && !first) out.push(`New elsewhere on the screen:\n${other.slice(0, 40).join('\n')}`);
  return { text: out.join('\n\n'), rich: lines ? list.length + own.length + open.length >= 8 : !browser && list.length >= 12 };
}

/** Reads all three at the same time; what the computer cannot say is left out. */
const inVain = new Set(); // windows of a browser that never said what is on their page
const pageOf = (v) => { const s = v && v.snapshot; const n = s ? (s.elements || []).length : 0; return { n, page: !!s && s.elements.some((e) => e.kind === 'web area'), key: s ? `${(s.app || {}).pid}|${((s.windows || [])[0] || {}).title || ''}` : '' }; };
async function readScreen({ agent, frame, before, isBrowser = () => false, budgetMs = 1200, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const native = agent.native || {}; const quiet = (p) => Promise.resolve(p).catch(() => null);
  const words = async () => { if (typeof native.ocr !== 'function') return null; const t0 = Date.now(); for (let fresh = true; Date.now() - t0 < budgetMs; fresh = false) { const r = await native.ocr({ fresh }); if (r && r.lines) return r.lines; if (!r || !r.pending) return null; await sleep(20); } return null; };
  let [v, lines, m] = await Promise.all([quiet(agent.see({ budgetMs: 500 })), quiet(words()), quiet(typeof native.menus === 'function' ? native.menus({}) : null)]);
  // A browser that Deepdive has just begun to read says what is on its page in a moment: that is worth more than a picture, and faster.
  const soon = v && v.snapshot && v.snapshot.webSoon; if (soon > 0) { await sleep(Math.min(2500, soon)); [v, lines] = await Promise.all([quiet(agent.see({ budgetMs: 500 })), quiet(words())]); }
  // A page that has just been opened is on the picture a moment before its links and buttons have names.
  let at = pageOf(v);
  if (!(soon > 0) && v && v.snapshot && isBrowser(v.snapshot.app || {}) && !at.page && !inVain.has(at.key)) {
    const t0 = Date.now(); let more = null; let waited = 0;
    for (; waited < 1500; waited = Math.max(waited + 60, Date.now() - t0)) { await sleep(60); const next = await quiet(agent.see({ budgetMs: 500 })); if (!next || !next.snapshot) break; const was = at; more = next; at = pageOf(next); if (at.page && was.page && at.n === was.n) break; }
    if (at.page) { v = more; lines = await quiet(words()); } else { if (inVain.size > 200) inVain.clear(); inVain.add(at.key); }
  }
  const snapshot = (v && v.snapshot) || null; const hidden = (snapshot && snapshot.secureFrames) || []; // password fields stay out of it, as they stay out of the pictures
  return screenWords({ snapshot, lines: lines && lines.filter((l) => !hidden.some((f) => l.x < f.x + f.w && l.x + l.w > f.x && l.y < f.y + f.h && l.y + l.h > f.y)), menus: (m && m.items) || null, frame, before, browser: isBrowser((snapshot && snapshot.app) || {}) });
}
module.exports = { screenWords, readScreen };
