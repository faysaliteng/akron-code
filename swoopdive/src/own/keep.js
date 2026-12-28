'use strict';
/**
 * "Keep it, without an AI": a job that an AI did, and that went well, becomes the plain steps of the user's own list (steps.js).
 *
 * The engine tells each action once it is over (`onDid` of createAgent), with the name of the control it really met. `createTrail` keeps of it only what a step needs, in memory:
 * no picture, and never what went into a field for a password or a card. `keepOf` then leaves out what did not lead to the result (what failed, what was taken back, what was
 * done twice, a look at another page and back), turns what the order had named into values that can be asked for, and says honestly where the AI had decided something itself.
 */
const W = require('./words'); const { fold, isPath } = W; const { write, read, SITE } = require('./steps'); const { asItems } = require('./record'); const { settled } = require('../habits');
const MOST = 400; const NEVER = new Set(['look', 'point', 'move', 'say', 'ask', 'done', 'confirm', 'yours', 'pause']); const KNOWS = new Set(['click', 'type', 'key', 'open', 'scroll', 'drag', 'wait']);
const LISTED = /^(?:row|cell|table row|outline row|list item|link|text|static text|heading|image|tree item)$/; const GOES = /^(?:link|tab|radio button|row|cell|table row|outline row|list item|tree item|menu bar item|menu item|button|image|text|static text|heading)$/; const CHECK = /check|switch|toggle/; const POPUP = /pop.?up|menu button|combo/;
const one = (t, n = 200) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);

/** What a step needs to know of an action, or null. `x`: { name, args, res, met: { el, of, focused, view, app, pt }, app, at, secret }. */
function noteOf(x) {
  const { name, args: a = {}, res = {}, met = {}, at = 0, secret = '' } = x; if (NEVER.has(name) || (name === 'click' && a.hover)) return null; const app = met.app || x.app || {}; const v = met.view || null; const el = met.el || null; const f = met.focused || null;
  const n = { at, ok: res.ok !== false, do: KNOWS.has(name) ? name : 'other', app: String(app.name || ''), place: v ? [app.name || '', v.focusedWindow || '', v.page || ''].join('|') : '', words: v ? wordsOf(v) : [] };
  if (name === 'click') {
    const by = met.of || el || {}; n.name = one(a.name || (el && el.label) || by.label || '', 80); n.kind = String((el && el.kind) || by.kind || ''); n.role = String((el && el.role) || by.role || ''); n.how = a.button === 'right' ? 'right' : Number(a.clicks) >= 2 ? 'double' : ''; if (el && el.secure) n.secure = true;
    const was = CHECK.test(n.kind) && el && /^[01]$/.test(String(el.value)) ? String(el.value) === '1' : undefined; if (typeof a.on === 'boolean') n.on = !a.on; else if (was !== undefined) n.on = was;
    if (met.pt && v && v.windowFrame) { n.x = Math.round(met.pt.x - v.windowFrame.x); n.y = Math.round(met.pt.y - v.windowFrame.y); }
    if (!a.name && n.name && met.pt && v) { const l = (v.elements || []).filter((e) => fold(e.label) === fold(n.name) && e.frame && !e.off).sort((p, q) => (Math.abs(p.center.y - q.center.y) < Math.min(p.frame.h, q.frame.h) / 2 ? p.center.x - q.center.x : p.center.y - q.center.y)); const i = l.findIndex((e) => met.pt.x >= e.frame.x && met.pt.x <= e.frame.x + e.frame.w && met.pt.y >= e.frame.y && met.pt.y <= e.frame.y + e.frame.h); if (l.length > 1 && i >= 0) n.nth = i + 1; }
  } else if (name === 'type') {
    n.into = f ? one(f.label, 80) : ''; n.role = f ? String(f.role || '') : ''; const own = f && v ? (v.elements || []).find((e) => e.id === f.id) : null; if (own && !own.secure && String(own.value || '').trim()) n.filled = true;
    if (secret || (f && f.secure)) { n.secret = secret === 'card' ? 'card' : 'password'; if (secret === 'card') { n.part = String(a.part || (a.address != null ? 'address' : 'number')); n.card = one(a.card || a.address || '', 60); } else n.saved = !!a.password; n.site = one(v && v.page ? hostOf(v.page) : '', 80); n.enter = /\n$/.test(String(a.text || '')); return n; }
    n.text = String(a.text || '').slice(0, 20000); if (!n.ok && res.typed > 0) n.typed = Number(res.typed);
  } else if (name === 'key') n.combo = String(a.combo || '').toLowerCase().replace(/\s+/g, ''); else if (name === 'open') n.what = String(a.app || ''); else if (name === 'scroll') { n.dy = Number(a.dy) || 0; n.dx = Number(a.dx) || 0; } else if (name === 'wait') { if (!a.text) return null; n.text = one(a.text, 80); n.gone = a.gone === true; } else if (name === 'drag') { n.name = one((el && el.label) || a.name || '', 80); n.kind = String((el && el.kind) || ''); if (a.value != null) n.value = one(a.value, 40); }
  return n;
}
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (_) { return ''; } };
/** Words by which one could tell that a window or a page is there: what is written on it, not what somebody filled in. */
const wordsOf = (v) => (v.elements || []).filter((e) => e.label && !e.secure && !e.off && /heading|button|text|link|tab/.test(e.kind) && !/field|area/.test(e.kind)).map((e) => one(e.label, 60)).filter((t) => t.length > 2 && t.length < 40 && /\p{L}{3}/u.test(t) && !/\d/.test(t)).slice(0, 80);

function createTrail() { let l = []; return { note(x) { if (l.length >= MOST) { l.cut = true; return; } let n = null; try { n = noteOf(x); } catch (_) { n = null; } if (n) l.push(n); }, list: () => l.slice(), cut: () => !!l.cut, clear() { l = []; }, worth: () => l.some(acts) }; }
const acts = (n) => n.ok && ['click', 'type', 'key', 'open', 'drag', 'other'].includes(n.do);

// ---- what did not lead to the result ----------------------------------------------------------------------------------------------------------------------
const ALL = /^(?:cmd|ctrl)\+a$/; const UNDO = /^(?:cmd|ctrl)\+z$/; const REDO = /^(?:cmd|ctrl)\+(?:shift\+z|y)$/; const BACK = /^(?:cmd\+(?:\[|left)|alt\+left|cmd\+w|ctrl\+w|cmd\+t|ctrl\+t|cmd\+l|ctrl\+l|escape|esc)$/; const WIPES = /^(?:backspace|delete|forwarddelete)$/;
const same = (a, b) => a.app === b.app && a.into && fold(a.into) === fold(b.into);
function straight(list) {
  const out = []; const undone = [];
  for (const n of list) {
    const top = out[out.length - 1];
    if (!n.ok) { if (n.do === 'type' && n.typed > 0 && n.text) out.push({ ...n, ok: true, text: n.text.slice(0, n.typed), half: true }); continue; }
    if (n.do === 'type' && top && top.half && !n.secret) { out.pop(); out.push({ ...n, text: `${top.text}${n.text}`, into: n.into || top.into }); continue; }
    if (n.do === 'key' && UNDO.test(n.combo)) { const last = [...out].reverse().find((x) => ['type', 'click', 'key'].includes(x.do)); if (last) { out.splice(out.indexOf(last), 1); undone.push(last); } continue; }
    if (n.do === 'key' && REDO.test(n.combo)) { const back = undone.pop(); if (back) out.push(back); continue; }
    if (n.do === 'key' && /^esc(?:ape)?$/.test(n.combo) && top && top.do === 'click' && (top.how === 'right' || /menu|pop.?up/.test(top.kind))) { out.pop(); continue; } // a menu that was opened and put away
    if (n.do === 'key' && WIPES.test(n.combo) && top && top.do === 'key' && ALL.test(top.combo)) { out.pop(); const i = out.map((x) => x.do === 'type' && !x.secret && x.app === n.app).lastIndexOf(true); if (i >= 0 && i === out.length - 1) out.splice(i, 1); continue; } // written, and emptied again
    out.push(n);
  }
  // A field that was filled in twice, before anything was pressed: the last one counts.
  for (let i = out.length - 1; i >= 0; i--) { const a = out[i]; if (a.do !== 'type' || a.secret || /\n$/.test(a.text) || !a.into) continue; for (let j = i + 1; j < out.length; j++) { const b = out[j]; if (b.do === 'type' && same(a, b) && !b.secret) { let k = i; if (k && out[k - 1].do === 'key' && ALL.test(out[k - 1].combo)) k--; if (k && out[k - 1].do === 'click' && fold(out[k - 1].name) === fold(a.into)) k--; out.splice(k, i - k + 1); break; } if (b.do === 'open' || b.do === 'other' || (b.do === 'click' && !/field|area|combo/.test(b.kind)) || (b.do === 'key' && !ALL.test(b.combo) && b.combo !== 'tab') || (b.do === 'type' && /\n$/.test(b.text || ''))) break; } }
  return wandered(out);
}
/** It went somewhere, looked, and came back to where it had been: nothing of that is needed the next time. */
function wandered(list) {
  const goes = (n, next) => (n.do === 'click' ? GOES.test(n.kind) && !n.how && !!next && !!next.place && next.place !== n.place : n.do === 'key' ? BACK.test(n.combo) : ['scroll', 'wait'].includes(n.do)); const out = list.slice();
  for (let i = 0; i < out.length; i++) {
    if (!out[i].place) continue; let end = i; while (end < out.length && goes(out[end], out[end + 1])) end++; // as far as it only went about
    let away = false; let back = 0; for (let j = i + 1; j <= Math.min(end, out.length - 1); j++) { if (!out[j].place) continue; if (out[j].place !== out[i].place) away = true; else if (away) back = j; } if (back > i + 1) { out.splice(i, back - i); i--; }
  }
  while (out.length && ['scroll', 'wait'].includes(out[out.length - 1].do)) out.pop();
  return out.filter((n, i) => !(n.do === 'open' && out[i + 1] && out[i + 1].do === 'open' && fold(out[i + 1].what) === fold(n.what)));
}

// ---- what the order had named, and what the AI decided -----------------------------------------------------------------------------------------------------
const lettersOf = (t) => fold(t).match(/[\p{L}\p{M}\p{N}]+/gu) || [];
const stands = (order, t) => { const o = ` ${lettersOf(order).join(' ')} `; const x = lettersOf(t).join(' '); return !!x && o.includes(` ${x} `); };
/** Mostly words of the order, put another way: "cheap flights oslo". */
const madeOf = (order, t) => { const o = new Set(lettersOf(order)); const w = lettersOf(t); return w.length > 0 && w.length <= 12 && w.filter((x) => o.has(x)).length / w.length >= 0.8; };
const KINDS = [[/^\S+@\S+\.\p{L}{2,}$/u, 'Email'], [/^(?:\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\.?|\d{1,2}\.? \p{L}{3,}(?: \d{4})?|\p{L}{3,} \d{1,2}(?:, \d{4})?)$/u, 'Date'], [/^[$€£¥]\s?\d[\d.,]*$|^\d[\d.,]*\s?(?:[$€£¥]|usd|eur|euro|dollars?)$/iu, 'Amount'], [/^\d[\d.,]*$/, 'Number']];
function named(t, label, taken) {
  let n = one(label, 40).replace(/[^\p{L}\p{M}\p{N} _-]/gu, ' ').replace(/\s+/g, ' ').trim(); if (!n || n.split(' ').length > 4 || /^(?:search|address and search bar|text|message body|document)$/i.test(n)) n = /search/i.test(n) ? 'Search' : (KINDS.find(([re]) => re.test(String(t).trim())) || [0, 'Text'])[1];
  if (Object.values(W.BUILT).flat().includes(fold(n))) n = `The ${n.toLowerCase()}`; const has = (x) => [...taken.keys()].some((k) => fold(k) === fold(x)); if (!has(n)) return n; for (let i = 2; ; i++) if (!has(`${n} ${i}`)) return `${n} ${i}`;
}
const titleOf = (order) => { const t = one(order, 300).split(/(?<=[.!?;:])\s|\n/)[0].replace(/^(?:please|can you|could you|bitte|kannst du)\s+/i, '').replace(/[.!?;:,]+$/, ''); const s = t.length <= 46 ? t : `${t.slice(0, 46).replace(/\s+\S*$/, '')}…`; return s ? s[0].toUpperCase() + s.slice(1) : 'A job of yours'; };
const HARD = '\uE000'; const END = '\uE001'; // around the name of a value, until the line is written

/**
 * @param {object[]} trail   what `createTrail` kept
 * @param {object} o         order: the user's words; platform, home, browser, isBrowser; said: what the AI said at the end; sealed: nothing of what the AI wrote itself may be in it (for the history)
 * @returns { ok, name, lines, notes: [{ at, kind: 'value'|'decided'|'place'|'hand'|'secret', said, lines: { always, ask, ai } }], first } or { ok: false, why }
 */
function keepOf(trail, { order = '', platform = process.platform, home = '', browser = '', isBrowser = require('../gate').isBrowser, said = '', sealed = false } = {}) {
  const list = straight(trail || []); if (!list.some(acts)) return { ok: false, why: 'Nothing was done in this job that could be repeated.' };
  const taken = new Map(); const events = []; const mac = platform === 'darwin'; const slot = (t, label) => { for (const [n, x] of taken) if (x.value === t) return n; const n = named(t, label, taken); taken.set(n, { value: t }); return n; }; const hard = (n) => `${HARD}${n}${END}`;
  const fromOrder = (t) => { const s = String(t).trim(); return s.length > 0 && s.length <= 200 && !/\n/.test(s) && (stands(order, s) || (s.length > 3 && madeOf(order, s))); }; let way = []; let pop = ''; let all = false; let went = '';
  if (list[0].app && list[0].do !== 'open') events.push({ evt: 'start', app: list[0].app });
  for (let i = 0; i < list.length; i++) {
    const n = list[i]; const e = { note: n, app: n.app, at: 0 }; const next = list[i + 1]; if (n.app && n.app !== went && n.do !== 'open') { if (went) events.push({ evt: 'app', app: n.app, note: null }); went = n.app; }
    // After a click that brings another window or page, letters and keys wait until something of it is there. A click by name waits by itself.
    const before = i ? list[i - 1] : null; if (before && ['type', 'key'].includes(n.do) && !n.secret && (before.do === 'click' || (before.do === 'open' && !/^[^/\\]+$/.test(before.what))) && n.place && before.place && n.place !== before.place && !(n.do === 'type' && n.into && !/area/i.test(n.role))) { const old = new Set(before.words); const come = n.words.find((w) => !old.has(w) && !stands(order, w)); if (come) events.push({ evt: 'line', app: n.app, line: write.shows(come), as: 'wait', note: null }); }
    if (n.do === 'click') {
      const menu = /menu bar item/.test(n.kind); const entry = /menu item/.test(n.kind); if (menu) { way = [n.name]; pop = ''; } else if (entry) way = [...way, n.name]; else way = []; const role = menu ? 'AXMenuBarItem' : entry ? 'AXMenuItem' : POPUP.test(n.kind) ? 'AXPopUpButton' : CHECK.test(n.kind) ? 'AXCheckBox' : n.role || 'AXButton'; const of = entry && way.length === 1 ? pop : ''; if (!entry) pop = POPUP.test(n.kind) ? n.name : '';
      let label = n.name; if (label && LISTED.test(n.kind) && !n.nth && typeof n.on !== 'boolean') { if (fromOrder(label)) { const name = slot(label, ''); label = hard(name); e.value = name; } else if (/\d/.test(label) || label.split(' ').length > 3 || /row|cell|list item/.test(n.kind)) { e.decided = `chose “${label}”`; e.fixed = label; } }
      events.push({ ...e, evt: 'click', role, name: label, button: n.how === 'right' ? 'right' : 'left', count: n.how === 'double' ? 2 : 1, x: n.x, y: n.y, ...(n.nth ? { nth: n.nth } : {}), ...(typeof n.on === 'boolean' ? { on: n.on } : {}), ...(entry ? { path: way.slice(), of } : {}), ...(n.secure ? { secure: true } : {}) }); all = false; continue;
    }
    way = []; if (n.do !== 'key') pop = '';
    if (n.do === 'key') { all = ALL.test(n.combo); events.push({ ...e, evt: 'key', combo: n.combo.replace(/^enter$/, 'return').replace(/^esc$/, 'escape') }); continue; }
    if (n.do === 'open') { const m = /^(.+?) in ([^/\\]+)$/.exec(n.what.trim()); const what = isPath(m ? m[1] : n.what) ? (m ? m[1] : n.what).trim() : n.what.trim(); const file = isPath(what); let name = what; if (file && stands(order, what.split(/[\\/]/).pop())) { const s = slot(what, 'File'); taken.get(s).file = true; name = hard(s); e.value = s; } events.push({ ...e, evt: 'open', what: file ? (/[\\/]$/.test(what) || !/\.[\p{L}\p{N}]{1,8}$/u.test(what) ? 'folder' : 'file') : SITE.test(what) ? 'site' : 'app', name, app: file && m ? m[2] : '', now: next && next.app ? next.app : '' }); went = next && next.app ? next.app : went; continue; }
    if (n.do === 'wait') { events.push({ ...e, evt: 'line', line: n.gone ? write.gone(n.text) : write.shows(n.text), as: 'wait' }); continue; }
    if (n.do === 'scroll') { if (next && next.do === 'click' && next.name && !next.nth) continue; events.push({ ...e, evt: 'scroll', dy: -n.dy * 10, dx: -n.dx * 10 }); continue; }
    if (n.do === 'type') {
      if (n.secret) { const line = n.secret === 'card' ? (n.part === 'address' ? write.me('Fill in your address') : write.card(n.part === 'holder' ? 'name' : n.part, n.card)) : n.saved ? write.password(n.site) : write.me('Type your password'); events.push({ ...e, evt: 'line', line, as: 'secret', keepsField: true }); if (n.enter) events.push({ ...e, evt: 'key', combo: 'return' }); continue; }
      const enter = /\n$/.test(n.text); const text = n.text.replace(/\n$/, ''); const opens = before && before.do === 'key' && /^(?:cmd|ctrl)\+[lt]$/.test(before.combo); const barNow = isBrowser(n.app) && (opens || /address|search bar|smart search|url/i.test(n.into)) && !/\n/.test(text); let put = text;
      if (barNow && SITE.test(text.trim())) { events.push({ ...e, evt: 'text', name: n.into || 'Address', role: 'AXTextField', put, whole: put, keys: put, bar: true }); if (enter) events.push({ ...e, evt: 'key', combo: 'return' }, { evt: 'page', url: /^https?:/i.test(text) ? text.trim() : `https://${text.trim()}`, note: n }); continue; }
      if (text.trim()) { if (fromOrder(text)) { const name = slot(text.trim(), n.into); put = hard(name); e.value = name; } else { e.decided = `wrote “${one(text, 70)}${text.length > 70 ? '…' : ''}”`; e.fixed = text; } }
      const line1 = /field|combo|search/i.test(n.role) && !/area/i.test(n.role); const whole = all || !n.filled; events.push({ ...e, evt: 'text', name: whole || !line1 ? n.into : '', role: line1 ? 'AXTextField' : n.role || 'AXTextArea', put, keys: put, ...(whole ? { whole: put } : {}), bar: barNow || undefined }); if (enter) events.push({ ...e, evt: 'key', combo: 'return' }); all = false; continue;
    }
    if (n.do === 'drag') { events.push({ ...e, evt: 'line', as: 'hand', line: write.me(n.value ? `Set “${n.name || 'the slider'}” to ${n.value}` : `Drag “${n.name || 'it'}” to its place`), hand: true }); continue; }
    events.push({ ...e, evt: 'line', as: 'hand', line: write.ai('do what comes here'), hand: true });
  }
  const items = asItems(events, { platform, home, browser, isBrowser, finish: (t) => t.replace(new RegExp(`${HARD}([^${END}]*)${END}`, 'g'), '{$1}'), given: (l) => W.valuesIn(l).map((v) => [...taken].find(([k]) => fold(k) === fold(v))).filter(Boolean).map(([k, v]) => write.ask(k, '', v.file ? 'file' : '')) });
  const lines = []; const notes = []; const used = new Set(); const words = [];
  for (const x of items) {
    const f = x.from || {}; const { line } = x; const at = lines.length; for (const v of W.valuesIn(line)) used.add([...taken.keys()].find((k) => fold(k) === fold(v)) || '');
    if (x.kind === 'text' && f.decided && f.evt === 'text') { const name = named('', f.name || 'Text', taken); const ask = line.replace(W.quote(String(f.fixed).replace(/\r?\n/g, '{new line}')), W.quote(`{${name}}`)); const usual = one(f.fixed, 200) === String(f.fixed).trim() ? f.fixed.trim() : ''; const ai = write.ai(`${f.name ? `Fill in ${f.name}` : 'Write the text'} here as in: ${one(order, 160).replace(/["{}]/g, '')}`); if (ask !== line) { const kept = sealed ? ask : line; taken.set(name, { value: sealed ? '' : usual, spare: true }); if (sealed) used.add(name); lines.push(kept); notes.push({ at, kind: 'decided', said: `Here the AI ${sealed ? 'wrote something itself' : f.decided}.`, now: sealed ? 'ask' : 'always', lines: { ...(sealed ? {} : { always: line }), ask, ai }, asks: write.ask(name, sealed ? '' : usual), slot: [name, sealed ? '' : usual] }); words.push(name); continue; } }
    if (x.kind === 'click' && f.decided && f.evt === 'click') { const name = named('', 'Choice', taken); taken.set(name, { value: f.fixed, spare: true }); lines.push(sealed ? line.replace(W.quote(f.fixed), W.quote(`{${name}}`)) : line); if (sealed) { taken.get(name).value = ''; used.add(name); } notes.push({ at, kind: 'decided', said: `Here the AI ${sealed ? 'chose something itself' : f.decided}.`, now: sealed ? 'ask' : 'always', lines: { ...(sealed ? {} : { always: line }), ask: line.replace(W.quote(f.fixed), W.quote(`{${name}}`)), ai: write.ai(`Choose here as in: ${one(order, 160).replace(/["{}]/g, '')}`) }, asks: write.ask(name, sealed ? '' : f.fixed), slot: [name, sealed ? '' : f.fixed] }); continue; }
    lines.push(line);
    if (/ at -?\d+, -?\d+ in the window$/.test(line)) notes.push({ at, kind: 'place', said: 'This has no name, so it is clicked by its place. That is not sure.' }); else if (f.hand || x.left || x.kind === 'me') notes.push({ at, kind: 'hand', said: 'This cannot be repeated without an AI. You do it yourself here, or let an AI do only this step.', lines: { ask: line, ai: write.ai(`Do this step of: ${one(order, 160).replace(/["{}]/g, '')}`) }, now: line.startsWith('Let the AI') ? 'ai' : 'ask' }); else if (x.kind === 'secret') notes.push({ at, kind: 'secret', said: 'Taken from what you have kept on this computer. It does not stand in the job.' });
  }
  const first = [...taken].filter(([n]) => used.has(n)).map(([n, v]) => ({ name: n, value: v.value, line: write.ask(n, v.value, v.file ? 'file' : '') })); const by = first.length; for (const x of notes) x.at += by; const done = [...first.map((x) => x.line), ...lines];
  for (const [i, x] of first.entries()) notes.unshift({ at: i, kind: 'value', name: x.name, value: x.value, said: x.value ? `“${one(x.value, 60)}” came from your order. It is asked for at the start, with that as the answer already there.` : 'It is asked for at the start.' });
  const tells = said && /\d/.test(said) && !/^\W*(?:done|fertig|erledigt)\W*$/i.test(said); const r = read(done, { platform }); return { ok: true, name: titleOf(order), lines: done, notes: notes.sort((a, b) => a.at - b.at), first: r.first, ready: r.ok, ...(tells && !sealed ? { told: one(said, 300) } : {}), left: (trail || []).length - list.length };
}

/** One of the three ways for a step in which the AI had decided something: `how` is 'always', 'ask' or 'ai'. Lines and notes as they are then. */
function decide(kept, at, how) {
  const note = kept.notes.find((n) => n.at === at && n.lines); if (!note || !note.lines[how] || note.now === how) return kept; const lines = kept.lines.slice(); let notes = kept.notes.map((n) => ({ ...n })); const me = notes.find((n) => n.at === at && n.lines);
  if (me.now === 'ask' && me.asks && lines.includes(me.asks)) { const i = lines.indexOf(me.asks); lines.splice(i, 1); notes = notes.filter((n) => n.at !== i); for (const n of notes) if (n.at > i) n.at--; } const here = notes.find((n) => n.said === me.said && n.lines === me.lines); lines[here.at] = me.lines[how]; here.now = how;
  if (how === 'ask' && me.asks) { lines.unshift(me.asks); for (const n of notes) n.at++; notes.unshift({ at: 0, kind: 'value', name: me.slot[0], value: me.slot[1], said: 'It is asked for at the start.' }); } return { ...kept, lines, notes };
}
/** A value that is asked for becomes a fixed one again: it stands in the steps as it was. */
function fix(kept, name) { const d = kept.notes.find((n) => n.slot && n.lines && n.lines.always && fold(n.slot[0]) === fold(name)); if (d) return decide(kept, d.at, 'always'); const v = kept.notes.find((n) => n.kind === 'value' && n.name && fold(n.name) === fold(name)); if (!v || !v.value) return kept; const lines = kept.lines.slice(); lines.splice(v.at, 1); const put = lines.map((l) => l.replace(W.VALUE, (m, n) => (fold(n.trim()) === fold(name) ? v.value.replace(/"/g, '\\"') : m))); return { ...kept, lines: put, notes: kept.notes.filter((n) => n !== v).map((n) => ({ ...n, at: n.at > v.at ? n.at - 1 : n.at })) }; }
/** Once for each row of a table: what was asked for at the start comes out of its columns instead. */
function perRow(kept, file, columns) {
  const names = kept.notes.filter((n) => n.kind === 'value' && n.name).map((n) => n.name); const cols = (columns || []).filter(Boolean); if (!cols.length) return { ...kept, why: 'This table has no names in its first line.' }; const of = new Map(names.map((n, i) => [n, cols.find((c) => fold(c) === fold(n)) || (names.length <= cols.length ? cols[i] : '')]).filter(([, c]) => c)); if (!of.size) return { ...kept, why: 'Nothing in this job changes from row to row.' };
  const drop = new Set(kept.notes.filter((n) => n.kind === 'value' && of.has(n.name)).map((n) => n.at)); const top = kept.lines.filter((l, i) => !drop.has(i) && /^Ask me for /.test(l)); const rest = kept.lines.filter((l, i) => !drop.has(i) && !/^Ask me for /.test(l)).map((l) => l.replace(W.VALUE, (m, n) => { const k = [...of.keys()].find((x) => fold(x) === fold(n.trim())); return k ? `{${of.get(k)}}` : m; }));
  return { ...kept, lines: [...top, `For each row of ${W.quote(file)}`, ...rest, 'End'], notes: [] };
}
/** Is there a button for it at all? Only after a job that went well and did something. */
const worth = (out, trail) => !!out && out.status === 'done' && settled(out.message) && (trail || []).some(acts);
module.exports = { createTrail, noteOf, straight, keepOf, decide, fix, perRow, worth };
