'use strict';
/**
 * Muscle memory: how a job went well the last time, for the next one like it. The model gets the steps as a tried way,
 * with its first question, and can give the whole job in one call instead of finding the way again; what differs this
 * time it fills in itself. Nothing is repeated blindly: the model decides, and every step is checked as always.
 * Only smooth jobs whose steps have names are kept. Text that was typed is kept only as far as the user's own request
 * said it; passwords never. Where it is kept is the caller's business (the app: in its sealed history, or nowhere).
 */
const { waitsFor } = require('./sending'); const { given, veil, tells } = require('./secrets');
const plain = (t) => String(t || '').toLowerCase().normalize('NFKC');
const wordsOf = (t) => new Set((plain(t).match(/\p{L}[\p{L}\p{M}]+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/gu) || []));
const KEEP = ['action', 'app', 'name', 'combo', 'on', 'hold', 'clicks', 'button', 'hover', 'press', 'text', 'if', 'unless', 'until', 'ms', 'gone'];
const MOST = 40; const LIKE = 0.6;
const upTo = (t, n) => t.slice(0, n).replace(/[\uD800-\uDBFF]$/, ''); // never half an emoji: the services refuse the whole request because of it

/** How often it came back to a control it had left before: going from place to place and starting again is looking for something. "Next" five times running is not. */
function returns(steps) { const at = new Map(); let i = 0; let n = 0; for (const s of steps || []) { if (!s || s.action !== 'click' || !(s.name || s.target)) continue; const k = plain(s.name || s.target); if (at.has(k) && i - at.get(k) > 2) n++; at.set(k, i++); } return n; }
/** What the screen in words said of its controls: a click by place is remembered by the name of what stood there, when nothing else had that name. */
function createPlaces() {
  let at = new Map();
  return {
    told(text, whole = false) { if (whole) at = new Map(); for (const l of String(text || '').split('\n')) { const m = /^"([^"]{1,80})" [a-z][^"=]*?(?:= "[^"]*"[^"]*?)? ?(-?\d+),(-?\d+)(?: |$)/.exec(l.trim()); if (m) at.set(`${m[2]},${m[3]}`, m[1]); } },
    /** Before the step is done: afterwards something else may stand there. It is no part of the step itself, which stays a click by place for whoever carries it out. */
    note(s) { if (!s || s.action !== 'click' || s.name || s.target || s.x == null) return; const name = at.get(`${s.x},${s.y}`); if (name && [...at.values()].filter((v) => v === name).length === 1) Object.defineProperty(s, 'stood', { value: name, enumerable: false }); },
  };
}
/** Did it end with the job done? One that ends with a question may have left the rest of it open; only whether to send or to buy is the last word of a job that is ready. */
const settled = (message) => waitsFor({ said: message }) !== 'ask';
/** The steps of a job as something to go by, or null when they say nothing without the picture they were made on. */
function wayOf(steps, task) {
  const secret = given(task).map(plain).filter((x) => x.length > 2); const said = plain(veil(task)); const out = []; // a password that went into an ordinary field is told apart by the user's own words
  for (const s of steps || []) {
    if (!s || s.action === 'look' || s.action === 'point') continue; if (s.password || s.given || s.card != null || s.address != null || s.each || ['mail', 'react', 'turn', 'drag'].includes(s.action)) return null;
    const x = {}; for (const k of KEEP) if (s[k] !== undefined && s[k] !== '') x[k] = s[k];
    if (['click', 'scroll'].includes(s.action) && !x.name) { if (s.action === 'scroll') continue; const name = s.target || s.stood; if (!name) return null; x.name = String(name); }
    if (x.name) x.name = upTo(String(x.name), 80);
    if (s.action === 'type') { const end = /\n$/.test(String(s.text)) ? '\n' : ''; const t = String(s.text || '').replace(/\n$/, ''); x.text = (t && said.includes(plain(t)) && !secret.some((x) => plain(t).includes(x)) && !tells(t) ? (t.length > 120 ? `${upTo(t, 120)}…` : t) : '…') + end; }
    out.push(x);
  }
  return out.length && out.length <= MOST && !(out.length > 12 && returns(out) > 1) ? out : null; // a search is no way: the next job would make every detour again
}

/** The kept job that is most like this one: the same words but for names and numbers. */
function likeIt(task, kept) {
  const a = wordsOf(task); let best = null; let most = 0; if (!a.size) return null;
  for (const k of kept || []) { if (!k || !Array.isArray(k.way) || !k.way.length) continue; const b = wordsOf(k.task); let both = 0; for (const w of a) if (b.has(w)) both++; const like = both / (a.size + b.size - both); if (like >= LIKE && like > most) { most = like; best = k; } }
  return best;
}
/** What the model is told of it. */
const asHint = (k) => (k ? `(A job like this one went well before: ${JSON.stringify(String(k.task).slice(0, 300))}${k.app ? ` in ${k.app}` : ''}, with these steps: ${JSON.stringify(k.way)}. If that way fits this job too, give all its steps in your first call, with the words and numbers of this job; "…" stands for text that was typed then. If it does not fit, leave it.)` : '');
/** The same way in the hand language, one action per line; a field that was filled in is one line. */
function asLines(way) {
  const out = []; const sure = (t) => String(t).replace(/\n/g, '\\n');
  for (let i = 0; i < way.length; i++) {
    const s = way[i]; const next = way[i + 1]; const last = way[i + 2]; const when = s.if ? `if ${s.if}: ` : s.unless ? `unless ${s.unless}: ` : s.until ? `until ${s.until}: ` : '';
    if (s.action === 'click' && s.name && next && next.action === 'key' && /^(cmd|ctrl)\+a$/.test(next.combo || '') && last && last.action === 'type' && !/\n/.test(last.text || '')) { out.push(`${when}fill ${s.name} = ${last.text}`); i += 2; continue; }
    if (s.hold) { out.push(JSON.stringify(s)); continue; } // the short lines have no word for it, and without the held key it is another click
    if (s.action === 'open') out.push(`${when}open ${s.app}`); else if (s.action === 'click') out.push(`${when}${s.on === true ? 'on' : s.on === false ? 'off' : s.button === 'right' ? 'right' : s.clicks === 2 ? 'double' : s.hover ? 'hover' : s.press ? 'press' : 'click'} ${s.name}${s.press ? ` = ${s.press}${s.press < 200 ? ' ms' : ''}` : ''}`);
    else if (s.action === 'key') out.push(`${when}key ${s.combo}`); else if (s.action === 'type') out.push(`${when}type ${sure(s.text)}`); else if (s.action === 'wait' && s.text) out.push(`${when}${s.gone ? 'gone' : 'wait'} ${s.text}`);
  }
  return out;
}
/** For the hand language: what is told of it. */
const asWay = (k) => { const l = k ? asLines(k.way) : []; return l.length ? `(A job like this one went well before: ${JSON.stringify(String(k.task).slice(0, 300))}${k.app ? ` in ${k.app}` : ''}, with these lines:\n${l.join('\n')}\nIf that way fits this job too, write all its lines at once, with what is different this time; … stands for words you have to put in. If the screen looks different, find your own way.)` : ''; };
module.exports = { createPlaces, settled, returns, wayOf, likeIt, asHint, asLines, asWay };
