'use strict';
/**
 * "Show me once": the user does a job by hand, and what they did becomes steps in plain words. The computer's helper says what was clicked and typed (`--record`), by the names of the controls;
 * here it is turned into lines of the list (steps.js) that the user reads and changes before anything is kept. Nothing leaves the computer, nothing is written to the disk.
 *
 * Password fields are not read by the helper at all. What was typed into a field for a payment card, or is the number of one, is thrown away here at once: `safe` lets it no further than one event.
 * The step then says that the user is asked.
 */
const { write, read } = require('./steps'); const { fold } = require('./words'); const { partOf, SAID } = require('../card-fields'); const { cards } = require('../secrets'); const gate = require('../gate');
const FIELDS = new Set(['AXTextField', 'AXTextArea', 'AXComboBox', 'AXSearchField', 'field', 'text']); const LINE = new Set(['AXTextField', 'AXComboBox', 'AXSearchField', 'field']);
/** Codes that are another one each time: to type the old one again would be useless. */
const ONCE = /(?:\b|_)(?:one[- ]?time|verification|security|sms|otp|2fa|two[- ]factor|authenticat\p{L}*|passcode|tan|pin|cvc|cvv)(?:\b|_)|einmal|bestätigungscode|prüfcode|sicherheitscode|código de (?:verificación|seguridad)|code de (?:vérification|sécurité)/iu;
const ADDRESS = /^(?:address(?: and search)?(?: bar| field)?|search or (?:enter|type).*(?:address|url|website).*|smart search field|location|url|adress- und suchleiste|adresse.*|adresszeile|intelligentes suchfeld|barre d.adresse.*|barra de direcciones.*|barra degli indirizzi.*|barra de endereço.*|adres.*zoekbalk)$/iu;
const SITE = /^(?:https?:\/\/)?(?:localhost|(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,}|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?(?:[/?#]\S*)?$/iu; const ORDER = ['', 'first', 'second', 'third', 'fourth', 'fifth']; const LONG = 80; const WAITS = 8000; const SCROLL = 150;
const host = (u) => { try { return new URL(/^[a-z]+:\/\//i.test(u) ? u : `https://${u}`).hostname.replace(/^www\./, '').toLowerCase(); } catch (_) { return ''; } };
/** The address as one would write it: without what a shop or an ad has hung on to follow the visitor. */
const clean = (u) => { try { const x = new URL(u); for (const k of [...x.searchParams.keys()]) if (/^(?:utm_|gclid|fbclid|gs_|sca_|ei$|ved$|oq$|sclient$|source$|sourceid$|client$|rls$|aqs$|sxsrf$|uact$)/i.test(k)) x.searchParams.delete(k); return x.href; } catch (_) { return u; } };

/** A page that is a file on this computer. */
const onDisk = (u) => { try { return require('node:url').fileURLToPath(new URL(u.split(/[?#]/)[0])); } catch (_) { return u; } };

/** An event without what must not be kept. The text of a card field, and everything with a card number in it, ends here. */
function safe(e) {
  if (e.evt !== 'text' && !(e.evt === 'key' && e.put)) return e; const label = [e.name, e.title && e.evt === 'secret' ? e.title : ''].filter(Boolean); const p = e.name ? partOf(label) : null; const t = [e.whole, e.put, e.keys].filter(Boolean).join('\n'); const part = p && (p.sure || p.part !== 'holder') && !p.bare ? p.part : cards(t).length ? 'number' : '';
  if (part) return { evt: 'card', part, name: e.name || '', app: e.app, by: e.by, at: e.at }; if (e.name && ONCE.test(e.name)) return { evt: 'code', name: e.name, app: e.app, by: e.by, at: e.at }; return e;
}

/** All that was done, as lines. `browser`: the browser that opens a web address by itself; `isBrowser(name)`. */
const asLines = (events, o) => asItems(events, o).map((x) => x.line);
/** The same with what each line comes from: [{ line, kind, from: event, left: what could not be written as a step }]. */
function asItems(events, { platform = process.platform, home = '', browser = '', isBrowser = gate.isBrowser, finish = (l) => l, given = () => [] } = {}) {
  const out = []; let app = ''; let due = null; let copied = false; const been = new Set(); let menu = null; let last = 0; let asked = false; let leaves = ''; /* on the way to another program: what was in front needs no step for that */ const top = () => out[out.length - 1]; const mac = platform === 'darwin';
  const drop = (f) => { let x = null; while (out.length && f(top())) x = out.pop(); return x; }; const short = (t) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); return s.length <= LONG ? s : ''; }; const place = (p) => (home && (p === home || p.startsWith(`${home}/`) || p.startsWith(`${home}\\`)) ? `~${p.slice(home.length).replace(/\\/g, '/')}` : p);
  const push = (line, x = {}, e = {}) => { const gap = last && e.at ? e.at - last : 0; if (gap > WAITS && x.waits && out.length) out.push({ line: write.shows(x.waits, Math.ceil(gap / 1000) * 3), kind: 'wait' }); out.push({ line, from: e, ...x }); if (e.at) last = e.at; };
  /** The program that is worked in now, only when something is done there: looking at a window is no step. */
  const here = (next = '') => { if (leaves) return; if (!due || !due.app) { due = null; return; } const { app: a, url } = due; due = null; if (a === app) return; app = a; if (isBrowser(a) && /^file:/i.test(url || '') && !been.has(a) && !next) { been.add(a); push(write.file(place(onDisk(url))), { kind: 'file', app: a }); return; } if (isBrowser(a) && /^https?:/i.test(url || '') && !been.has(a) && !next) { been.add(a); push(write.site(clean(url), browser && a !== browser ? a : ''), { kind: 'site' }); return; } been.add(a); if (next === 'site') return; push(write.open(a), { kind: 'open', app: a }); };
  const ask = (text) => { drop((x) => x.kind === 'click' && x.field); push(write.me(text), { kind: 'me' }); asked = true; };

  const F = {
    start: (e) => { due = { app: e.app, url: e.url }; }, app: (e) => { leaves = '';
      const way = []; while (out.length && way.length < 4 && ['key', 'text'].includes(top().kind)) way.unshift(out.pop()); const i = way.findIndex((x) => ['cmd+space', 'cmd+tab', 'alt+tab', 'win'].includes(x.combo)); // the way to it: Cmd+Space and its name, or Cmd+Tab
      const typed = i >= 0 ? way.slice(i).filter((x) => x.kind === 'text').map((x) => fold(x.text)).join('') : ''; const fits = i >= 0 && (!typed || fold(e.app).startsWith(typed) || fold(e.app).split(/\s+/).some((w) => w.startsWith(typed))); out.push(...(fits ? way.slice(0, i) : way));
      if (top() && ['file', 'open'].includes(top().kind) && (top().app === e.app || (top().kind === 'file' && e.at - last < 6000))) { app = e.app; due = null; return; } due = { app: e.app, url: e.url };
    },
    click(e) {
      leaves = '';
      const how = e.button === 'right' ? 'right' : e.count >= 2 ? 'double' : ''; const name = short(e.name); const role = e.role || ''; const dir = /\/$/.test(e.file || ''); const again = (x) => x.kind === 'click' && Math.abs(x.x - e.x) < 6 && Math.abs(x.y - e.y) < 6 && !x.how;
      if (role === 'AXDockItem' || role === 'taskbar') { if (e.file && !/\.app\/?$/i.test(e.file)) { push(dir ? write.folder(place(e.file.replace(/\/$/, ''))) : write.file(place(e.file)), { kind: 'file' }, e); return; } if (name) { app = name; due = null; push(write.open(name), { kind: 'open', app: name }, e); } return; }
      if (e.app && e.app !== app && due && due.app !== e.app) due = { app: e.app, url: due.url }; here(); if (how === 'double') drop((x) => again(x) || (x.kind === 'click' && x.how === 'double' && x.x === e.x));
      if (how === 'double' && e.file) { const p = place(e.file.replace(/\/$/, '')); push(/\.app$/i.test(p) ? write.open(name.replace(/\.app$/i, '')) : dir ? write.folder(p) : write.file(p), { kind: 'file', app: /\.app$/i.test(p) ? name.replace(/\.app$/i, '') : '' }, e); return; }
      if (role === 'AXMenuBarItem') { menu = name; push(write.click(name), { kind: 'menu', name }, e); return; }
      if (role === 'AXMenuItem') { const way = (e.path || [name]).map(short).filter(Boolean); if (!way.length) return; drop((x) => x.kind === 'menu' || (x.kind === 'click' && x.opens && !!e.of)); if (e.of) { push(write.pick(way[way.length - 1], short(e.of)), { kind: 'pick' }, e); return; } drop((x) => x.kind === 'click' && x.item && way.slice(0, -1).includes(x.name)); push(write.click(way.join(' > ')), { kind: 'click', item: true, name: way[way.length - 1] }, e); menu = null; return; }
      if (/\brobot\b|captcha|\bhuman\b/i.test(e.name || '')) { push(write.me('Show that you are a person'), { kind: 'me' }, e); return; }
      if (e.secure) return; const field = FIELDS.has(role); const at = { kind: 'click', how, x: e.x, y: e.y, name, field, opens: ['AXPopUpButton', 'AXMenuButton', 'list'].includes(role), waits: name && !field ? name : '' };
      if (typeof e.on === 'boolean' && name && !how) { push(write.tick(name, !e.on), at, e); return; } if (!name) { if (e.x === undefined) return; push(write.place(e.x, e.y, how), at, e); return; } if (field && e.nth) { push(write.place(e.x, e.y, how), at, e); return; }
      if (e.nth > 5) { push(write.place(e.x, e.y, how), at, e); return; } push(e.nth ? write.click(name, how).replace(/^(\S+) /, `$1 the ${ORDER[e.nth]} `) : write.click(name, how), at, e);
    },
    text(e) {
      if (leaves === 'tab') leaves = '';
      const bar = isBrowser(e.app || '') && (ADDRESS.test(e.name || '') || e.bar); here(bar ? 'site' : ''); const line = LINE.has(e.role); const name = short(e.name); const whole = line && name && e.whole !== undefined; let text = whole ? e.whole : e.put && !(e.loose && e.cut > e.put.length) ? e.put : e.keys || e.put || ''; if (bar && e.whole) text = e.whole; text = String(text).replace(/\r\n?/g, '\n'); if (top() && top().then === 'return') text = text.replace(/^\n/, ''); if (!text) return; /* the line that Return has begun is said already */
      if (name && line && top() && top().then === 'tab') { top().line = top().bare; top().then = ''; } if (name && line) drop((x) => (x.kind === 'click' && x.field && (x.name === name || !x.name)) || (x.kind === 'key' && ['tab', mac ? 'cmd+a' : 'ctrl+a'].includes(x.combo) && x.times === 1)); else drop((x) => x.kind === 'click' && x.field && x.name && !line && false);
      push(write.type(text, line && name && !bar ? name : ''), { kind: 'text', text, bar, unsure: !!e.loose && e.put === undefined }, e);
    },
    key(e) {
      const c = e.combo; const C = mac ? 'cmd' : 'ctrl'; if (['cmd+space', 'win'].includes(c)) leaves = 'search'; else if (['cmd+tab', 'alt+tab'].includes(c)) leaves = 'tab'; else if (leaves === 'tab' || c === 'escape') leaves = ''; if ((c === `${C}+l` || c === `${C}+t`) && isBrowser((due && due.app) || app)) here('site'); else here();
      if (c === `${C}+c`) { copied = true; push('Copy', { kind: 'copy' }, e); return; } if (c === `${C}+x`) copied = true;
      if (c === `${C}+v`) { if (copied || !e.put) push('Paste', { kind: 'paste' }, e); else push(write.type(e.put, LINE.has(e.role) ? short(e.name) : ''), { kind: 'text', text: e.put }, e); return; }
      const t = top(); if (t && t.kind === 'text' && !t.then && !t.bar && ['return', 'tab'].includes(c)) { t.then = c; t.bare = t.line; t.line = `${t.line} and press ${c === 'tab' ? 'Tab' : 'Return'}`; if (e.at) last = e.at; return; } if (asked && t && t.kind === 'me' && ['return', 'tab'].includes(c)) return;
      if (t && t.kind === 'key' && t.combo === c) { t.times++; t.line = write.key(c, t.times, platform); if (e.at) last = e.at; return; } push(write.key(c, 1, platform), { kind: 'key', combo: c, times: 1 }, e);
    },
    page(e) {
      const i = out.map((x) => x.kind === 'text' && x.bar).lastIndexOf(true); if (i < 0 || out.length - i > 2) return; const t = out[i].text.trim(); out.splice(i); drop((x) => (x.kind === 'key' && [`${mac ? 'cmd' : 'ctrl'}+l`, `${mac ? 'cmd' : 'ctrl'}+t`].includes(x.combo)) || (x.kind === 'click' && x.field) || (x.kind === 'open' && isBrowser(x.app)));
      const typed = SITE.test(t); const u = typed && host(t) === host(e.url) ? t : e.url && /^https?:/i.test(e.url) ? clean(e.url) : t; const a = app || (due && due.app) || ''; push(write.site(u, browser && a && a !== browser ? a : ''), { kind: 'site' }, e); due = null; been.add(a);
    },
    scroll(e) { here(); const down = Math.abs(e.dy) >= Math.abs(e.dx || 0); const n = down ? e.dy : e.dx; const way = down ? (n < 0 ? 'down' : 'up') : n < 0 ? 'right' : 'left'; const t = top(); const far = Math.abs(n); if (t && t.kind === 'scroll' && t.way === way) { t.far += far; t.line = write.scroll(way, Math.max(1, Math.round(t.far / SCROLL))); return; } push(write.scroll(way, Math.max(1, Math.round(far / SCROLL))), { kind: 'scroll', way, far }, e); },
    drag(e) { const thing = !!e.from && !FIELDS.has(e.role) && e.role !== 'AXStaticText' && !['AXWindow', 'AXSplitter', 'AXScrollBar'].includes(e.role); if (e.role === 'AXSlider' || !thing) { if (FIELDS.has(e.role) || e.role === 'AXStaticText') { drop((x) => x.kind === 'click' && x.name === short(e.from)); push(write.me('Mark the words you want'), { kind: 'me' }, e); } return; } drop((x) => x.kind === 'click' && x.name === short(e.from)); push(write.me(`Drag “${short(e.from)}”${e.to && e.to !== e.from ? ` to “${short(e.to)}”` : ''}`), { kind: 'me' }, e); },
    /** What an AI did in words of its own: opened something by its name, waited for a text, used what the user keeps (keep.js). */
    open(e) { if (e.what === 'app') { app = e.name; due = null; push(write.open(e.name), { kind: 'open', app: e.name }, e); return; } due = null; if (e.what === 'site') push(write.site(e.name, e.app && e.app !== browser && !isBrowser(e.app) ? '' : e.app && browser && e.app !== browser ? e.app : ''), { kind: 'site' }, e); else push(e.what === 'folder' ? write.folder(place(e.name)) : write.file(place(e.name), e.app || ''), { kind: 'file', app: e.app || '' }, e); if (e.now) app = e.now; },
    line(e) { here(); push(e.line, { kind: e.as || 'line' }, e); },
    secret: (e) => { here(); const what = e.unseen ? 'Type what belongs here, a text or a password' : 'Type your password'; ask(e.by === 'click' || e.unseen && e.by !== 'key' ? what : `${what}${e.unseen ? ',' : ''} and press Return`); }, card: (e) => { here(); ask(`Fill in the ${SAID[e.part] || 'card number'}`); }, code: (e) => { here(); ask(`Type the code into “${short(e.name) || 'the field'}”`); },
  };
  for (const e of events) { if (e.evt !== 'secret' && e.evt !== 'card' && e.evt !== 'code' && !(e.evt === 'key' && ['return', 'tab'].includes(e.combo))) asked = false; if (Object.hasOwn(F, e.evt)) F[e.evt](e); } void menu;
  /** What the list would not understand is left to the user, in words, and not left out in silence. */
  return out.map((y) => { const x = { ...y, line: finish(y.line) }; const r = read([...given(x.line), x.line], { platform }); return r.ok || r.lines[r.lines.length - 1].ok ? x : { ...x, line: write.me(`Do this by hand: ${x.line.replace(/["\\{}]/g, '')}`.slice(0, 200)), left: x.line }; });
}

/**
 * @param {object} o   listen(own, onLine, onEnd) → { stop() }: starts the helper; own() the numbers of SwoopDive's own programs, whose windows are left out; platform, home, now
 */
function createRecorder(o) {
  const now = o.now || Date.now; let on = null; const lines = (s) => asLines(s.events, { platform: o.platform, home: o.home, browser: s.browser });
  return {
    on: () => !!on,
    /** Listens from now on. `onStep(text, all)`: what was understood last. */
    async start(onStep = () => {}, onEnd = () => {}) {
      if (on) return { ok: false, error: 'It is recording already.' }; const s = { events: [], browser: '', at: now(), said: '', closed: null }; on = s; s.gone = new Promise((r) => { s.closed = r; }); let up; const ready = new Promise((r) => { up = r; });
      const take = (e) => { if (e.evt === 'ready') { s.browser = e.browser || ''; up({ ok: true }); return; } /* and which browser opens an address by itself */ if (e.evt === 'error') { up({ ok: false, error: e.error, access: e.code === 'no_access' || e.code === 'no_tap' }); return; } if (e.evt === 'end') return; if (s.events.length >= 5000) return; s.events.push({ ...safe(e), at: now() }); const l = lines(s); const t = l[l.length - 1] || ''; if (`${l.length} ${t}` !== s.said) { s.said = `${l.length} ${t}`; onStep(t, l); } };
      try { s.ear = o.listen(o.own ? o.own() : [], take, () => { s.closed(); up({ ok: false, error: 'What listens could not be started.' }); if (on === s && !s.over) { on = null; onEnd(lines(s)); } }); } catch (e) { on = null; return { ok: false, error: e.message }; }
      const r = await Promise.race([ready, new Promise((f) => { setTimeout(() => f({ ok: false, error: 'What listens did not answer.' }), 5000).unref?.(); })]); if (!r.ok) { s.over = true; on = null; try { s.ear.stop(); } catch (_) { /* it is gone already */ } } return r;
    },
    /** What was still being typed is heard to its end, then it is over. */
    async stop() { const s = on; if (!s) return { ok: false, error: 'Nothing is being recorded.' }; s.over = true; try { s.ear.stop(); } catch (_) { /* it is gone already */ } await Promise.race([s.gone, new Promise((f) => { setTimeout(f, 1500).unref?.(); })]); on = null; const l = lines(s); s.events = []; return { ok: true, lines: l, ms: now() - s.at }; },
  };
}
/** The helper of this computer as an ear: `--record` and SwoopDive's own numbers, a line for each thing that was done. */
function ear({ bin, args = [], spawn = require('node:child_process').spawn }) {
  return (own, onLine, onEnd) => { const c = spawn(bin(), [...args, '--record', own.join(',')], { stdio: ['pipe', 'pipe', 'ignore'] }); let buf = ''; let over = false; const end = () => { if (!over) { over = true; onEnd(); } }; c.stdout.setEncoding('utf8'); c.stdout.on('data', (d) => { buf += d; for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) { const l = buf.slice(0, i).trim(); buf = buf.slice(i + 1); let e = null; try { e = JSON.parse(l); } catch (_) { continue; } if (e && e.evt) onLine(e); } }); c.stdin.on('error', () => {}); c.on('error', end); c.on('close', end); return { stop: () => c.stdin.end(), pid: c.pid }; };
}
/** Which program listens on this system, or null. It is the helper that is there already, started a second time. */
function recordHelper(platform = process.platform) {
  if (platform === 'darwin') return { bin: () => { const b = require('../helper-client').locateHelper(); if (!b) throw new Error('The helper of SwoopDive is missing.'); return b; } };
  if (platform === 'win32') { const { scriptPath, spawnWin, REL } = require('../win-helper'); return { bin: () => scriptPath(REL), spawn: spawnWin }; }
  if (platform === 'linux') { const { locate, spawnLinux, SCRIPT } = require('../linux-helper'); return { bin: () => { const p = locate(); if (!p || p.endsWith(SCRIPT)) throw new Error('The helper of SwoopDive is missing.'); return p; }, spawn: spawnLinux }; } // the small script that stands in for the program cannot listen
  return null;
}
module.exports = { createRecorder, asLines, asItems, safe, ear, recordHelper };
