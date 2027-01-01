'use strict';
/**
 * What a person asks for in two or three words and for which nobody has to think: "scroll down", "next tab", "open Notes",
 * "press 7". The hands do it at once, no question goes to the AI. Everything else goes to the AI as before, also what only
 * begins like one of these ("open the settings and turn on dark mode"), and so does a request of this kind that brought
 * nothing. The words are matched as a whole; what they mean depends on the app in front: "reload" is a matter for a browser.
 */
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { readLine } = require('./hand-lines');

const POLITE = /^(?:(?:um+|uh+|hey|ok(?:ay)?|please|bitte|por favor|s'il (?:te|vous) pla[iî]t|swoopdive|now|just|can you|could you|would you|kannst du|k[oö]nntest du|puedes|peux-tu)\b[\s,]*)+/iu;
const AFTER = /[\s,]*(?:\b(?:please|for me|now|bitte|jetzt|por favor|s'il (?:te|vous) pla[iî]t)\b[\s,]*)*[.!?…]*\s*$/iu;
const DONE = { en: 'Done.', de: 'Erledigt.', fr: "C'est fait.", es: 'Listo.' };
/** [what is said, language, what is meant]: whole phrases only. */
const PHRASES = [
  [/^(?:scroll|go|move) down(?: the page)?$|^scroll$/, 'en', { scroll: 20 }], [/^(?:scroll|go|move) up(?: the page)?$/, 'en', { scroll: -20 }],
  [/^scroll down (?:a (?:little|bit)|a little bit|slightly)(?: more)?$/, 'en', { scroll: 8 }], [/^scroll up (?:a (?:little|bit)|a little bit|slightly)(?: more)?$/, 'en', { scroll: -8 }],
  [/^(?:page down|scroll down (?:a|one) page|next page down)$/, 'en', { scroll: 25 }], [/^(?:page up|scroll up (?:a|one) page)$/, 'en', { scroll: -25 }],
  [/^(?:nach unten scrollen|scroll(?:e|en)? (?:nach unten|runter)|runter scrollen|runterscrollen)$/, 'de', { scroll: 20 }], [/^(?:nach oben scrollen|scroll(?:e|en)? (?:nach oben|hoch)|hoch scrollen|hochscrollen)$/, 'de', { scroll: -20 }],
  [/^(?:fais |faire )?d[eé]file[rz]? vers le bas$|^descends(?: la page)?$/, 'fr', { scroll: 20 }], [/^(?:fais |faire )?d[eé]file[rz]? vers le haut$|^remonte(?: la page)?$/, 'fr', { scroll: -20 }],
  [/^(?:despl[aá]za(?:te)?|baja)(?: la p[aá]gina)?(?: hacia abajo)?$/, 'es', { scroll: 20 }], [/^(?:sube(?: la p[aá]gina)?|despl[aá]za(?:te)? hacia arriba)$/, 'es', { scroll: -20 }],
  [/^(?:(?:go to |switch to |show )?(?:the )?next tab)$/, 'en', { web: 'next' }], [/^(?:(?:go to |switch to |show )?(?:the )?(?:previous|last) tab)$/, 'en', { web: 'previous' }], [/^(?:open )?(?:a )?new tab$/, 'en', { web: 'new' }],
  [/^n[aä]chster tab$/, 'de', { web: 'next' }], [/^vorheriger tab$/, 'de', { web: 'previous' }], [/^neuer tab$/, 'de', { web: 'new' }], [/^onglet suivant$/, 'fr', { web: 'next' }], [/^onglet pr[eé]c[eé]dent$/, 'fr', { web: 'previous' }], [/^nouvel onglet$/, 'fr', { web: 'new' }],
  [/^(?:pesta[nñ]a siguiente|siguiente pesta[nñ]a)$/, 'es', { web: 'next' }], [/^(?:pesta[nñ]a anterior|anterior pesta[nñ]a)$/, 'es', { web: 'previous' }], [/^nueva pesta[nñ]a$/, 'es', { web: 'new' }],
  [/^(?:reload|refresh)(?: (?:the |this )?(?:page|tab|site|website))?$/, 'en', { web: 'reload' }], [/^(?:seite )?neu laden$|^aktualisieren$/, 'de', { web: 'reload' }], [/^(?:recharge[rz]?|actualise[rz]?)(?: la page)?$/, 'fr', { web: 'reload' }], [/^(?:recarga(?:r)?|actualiza(?:r)?)(?: la p[aá]gina)?$/, 'es', { web: 'reload' }],
  [/^go back(?: (?:a|one) page)?$|^previous page$/, 'en', { web: 'back' }], [/^go forward(?: (?:a|one) page)?$/, 'en', { web: 'forward' }], [/^(?:seite )?zur[uü]ck$/, 'de', { web: 'back' }], [/^page pr[eé]c[eé]dente$/, 'fr', { web: 'back' }], [/^(?:atr[aá]s|p[aá]gina anterior)$/, 'es', { web: 'back' }],
  [/^zoom in(?: (?:a (?:little|bit)|the page))?$/, 'en', { web: 'in' }], [/^zoom out(?: (?:a (?:little|bit)|the page))?$/, 'en', { web: 'out' }], [/^(?:reset (?:the )?zoom|actual size)$/, 'en', { web: 'size' }], [/^(?:vergr[oö](?:ß|ss)ern|gr[oö](?:ß|ss)er)$/, 'de', { web: 'in' }], [/^(?:verkleinern|kleiner)$/, 'de', { web: 'out' }], [/^zoom avant$/, 'fr', { web: 'in' }], [/^zoom arri[eè]re$/, 'fr', { web: 'out' }],
  [/^undo(?: (?:that|it))?$/, 'en', { edit: 'z' }], [/^(?:mach das )?r[uü]ckg[aä]ngig(?: machen)?$/, 'de', { edit: 'z' }], [/^deshacer$/, 'es', { edit: 'z' }], [/^select (?:all|everything)$/, 'en', { edit: 'a' }], [/^copy(?: (?:that|it|this))?$/, 'en', { edit: 'c' }], [/^paste(?: (?:that|it))?$/, 'en', { edit: 'v' }],
];
const OPEN = [[/^(?:open|launch|start|switch to|bring up)(?: up)?\s+(.+)$/i, 'en', /\s*,\s*(?:and\s+)?|\s+and\s+/i], [/^(?:[oö]ffne|starte|wechs(?:le|el) zu)\s+(.+)$/iu, 'de', /\s*,\s*(?:und\s+)?|\s+und\s+/i], [/^(?:ouvre|lance)\s+(.+)$/i, 'fr', /\s*,\s*(?:et\s+)?|\s+et\s+/i], [/^(?:abre|inicia)\s+(.+)$/i, 'es', /\s*,\s*(?:y\s+)?|\s+y\s+/i]];
const PRESS = [[/^(?:press|hit)(?: the)?\s+(.+?)(?: key)?$/i, 'en'], [/^dr[uü]cke?\s+(?:die\s+)?(.+?)(?:-?\s?taste)?$/iu, 'de'], [/^appuie sur\s+(.+)$/i, 'fr'], [/^(?:pulsa|presiona)\s+(.+)$/i, 'es']];
/** Words that make the text after "type" a job of its own: "type a reply to Anna", "type my name into the form". */
const JOB = /^(?:an?|the|my|your|our|his|her|their|its|it|them|me|this|that|these|those|something|some|everything|what|where|out|up|again|faster|slower)\b|["“”„,;]|[.!?]\s|['’]s\s|\b(?:in|into|on|onto|to|then|and|with|about|for|at|press|hit|enter|return|send|again|twice|times|please|now)\b/i;

/** What can mean a text that was written just now as well as the page in front. */
const SIZE = /^(?:vergr[oö](?:ß|ss)ern|gr[oö](?:ß|ss)er|verkleinern|kleiner)$/; const WROTE = /Your talk with the user before this/;
/** What is meant by these words alone, or null: then it is a job for the AI. `context`: what the AI is told with them. */
function meant(task, context = '') {
  const said = String(task || '').normalize('NFC').trim(); if (!said || said.length > 120 || /\n/.test(said)) return null;
  const bare = said.replace(POLITE, '').replace(AFTER, '').trim(); const low = bare.toLowerCase(); if (!bare) return null;
  if (SIZE.test(low) && WROTE.test(context)) return null; for (const [re, lang, what] of PHRASES) if (re.test(low)) return { ...what, said: low, say: DONE[lang] };
  for (const [re, lang, and] of OPEN) { const m = re.exec(bare); if (m) { const parts = m[1].split(and); if (parts.some((x) => /^(?:the|my|den|die|das|le|la|el)\s/i.test(x.trim()) && !/\s(?:app|browser)$/i.test(x.trim()))) return null; const apps = parts.map((x) => x.replace(/^(?:the|my|den|die|das|le|la|el)\s+/i, '').replace(/\s+app$/i, '').trim()).filter(Boolean); return apps.length && apps.length <= 5 ? { apps, say: DONE[lang] } : null; } }
  for (const [re, lang] of PRESS) { const m = re.exec(bare); if (!m) continue; const k = m[1].trim(); if (/^[\p{L}\p{N}]$/u.test(k)) return /\s(?:the|die)\s+\p{L}$/iu.test(bare) ? null : { sign: k.toLowerCase(), say: DONE[lang] }; const x = lang === 'en' && !/=/.test(k) ? readLine(`press ${k}`) : null; const s = x && x.steps && x.steps.length === 1 && x.steps[0]; return s && s.action === 'key' ? { key: s.combo, say: DONE[lang] } : null; }
  { const m = /^type\s+(?:(["“„'])([^"“”„]+)["”“']|(.+))$/i.exec(said.replace(POLITE, '').trim()); if (m) { const t = m[2] || m[3].replace(/\.$/, ''); return m[2] || (!JOB.test(t) && t.split(/\s+/).length <= 8) ? { type: t, say: DONE.en } : null; } }
  return null;
}

/** The programs of a Linux desktop: each .desktop file that a menu would show, with its plain (English) name. The first of two with one file name counts, as in the menus. */
function desktopFiles({ env = process.env, list = fs.readdirSync, read = (f) => fs.readFileSync(f, 'utf8') } = {}) {
  const home = env.HOME || os.homedir(); const { join } = path.posix; const own = env.XDG_DATA_HOME || join(home, '.local/share'); const dirs = [own, join(own, 'flatpak/exports/share'), ...String(env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':'), '/var/lib/flatpak/exports/share', '/var/lib/snapd/desktop'].filter(Boolean); const seen = new Map(); const lang = (/^[a-z]{2,3}(?=[_.@]|$)/.exec(env.LC_ALL || env.LC_MESSAGES || env.LANG || '') || [''])[0]; // own: its name in the user's language
  for (const d of new Set(dirs.map((x) => join(x, 'applications')))) { let l = []; try { l = list(d); } catch (_) { continue; } for (const f of l) { const file = String((f && f.name) || f); if (!file.endsWith('.desktop') || seen.has(file)) continue; let t = ''; try { t = String(read(join(d, file))); } catch (_) { continue; }
    const main = t.split(/^\[(?!Desktop Entry\])/m)[0]; const of = (k) => { const m = new RegExp(`^${k}=(.*)$`, 'm').exec(main); return m ? m[1].trim() : ''; }; seen.set(file, of('Type') === 'Application' && of('Name') && !/^true$/i.test(of('NoDisplay')) && !/^true$/i.test(of('Hidden')) ? { name: of('Name'), own: lang ? of(`Name\\[${lang}\\]`) : '', id: file.slice(0, -8), types: of('MimeType').split(';').filter(Boolean) } : null); } }
  return [...seen.values()].filter(Boolean);
}

let known = null; let knownAt = 0;
/** The apps of this computer: { "text edit" as said: the name it is opened by }. */
function installed({ platform = process.platform, env = process.env, list = fs.readdirSync } = {}) {
  if (known && Date.now() - knownAt < 60000 && list === fs.readdirSync) return known;
  const { join } = platform === 'win32' ? path.win32 : path.posix; const out = new Map(); const add = (n) => { const k = n.normalize('NFC').replace(/[\u200B-\u200F\u2066-\u2069]/g, '').toLowerCase(); if (!out.has(k)) out.set(k, n); const s = k.replace(/\s+/g, ''); if (!out.has(s)) out.set(s, n); };
  const look = (dir, end, deep = 0) => { let l = []; try { l = list(dir, { withFileTypes: true }); } catch (_) { return; } for (const f of l) { if (f.name.toLowerCase().endsWith(end)) add(f.name.slice(0, -end.length)); else if (deep && f.isDirectory()) look(join(dir, f.name), end, deep - 1); } };
  if (platform === 'darwin') { for (const d of ['/Applications', '/System/Applications', join(os.homedir(), 'Applications')]) look(d, '.app', 1); add('Finder'); if (list !== fs.readdirSync || fs.existsSync('/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app')) add('Safari'); }
  else if (platform === 'win32') { for (const d of [env.ProgramData, env.APPDATA]) if (d) look(join(d, 'Microsoft', 'Windows', 'Start Menu', 'Programs'), '.lnk', 2); for (const n of ['Calculator', 'Notepad', 'Paint', 'File Explorer']) add(n); }
  else desktopFiles({ env, list }).forEach((a) => { add(a.name); if (a.own) add(a.own); });
  if (list === fs.readdirSync) { known = out; knownAt = Date.now(); } return out;
}

/** The steps for it where the user is now, or null when it does not fit there. `at`: { browser, typing, names }. */
function stepsFor(m, at, { platform = process.platform, apps = null } = {}) {
  if (!m || !at) return null; const mac = platform === 'darwin'; const mod = mac ? 'cmd' : 'ctrl'; const key = (combo) => [{ action: 'key', combo }];
  const there = (w) => (at.names || []).find((n) => n.toLowerCase() === w.toLowerCase()); if (m.said && there(m.said)) return [{ action: 'click', name: there(m.said) }]; if (m.apps && m.apps.some(there)) return null;
  if (m.scroll) return [{ action: 'scroll', dy: m.scroll }];
  if (m.apps) { const l = m.apps.map((n) => { const all = apps || installed({ platform }); const k = n.toLowerCase(); return /^browser$/i.test(n) ? 'browser' : all.get(k) || all.get(k.replace(/\s+/g, '')); }); return l.every(Boolean) ? l.map((app) => ({ action: 'open', app })) : null; }
  if (m.web) return !at.browser ? null : key({ next: 'ctrl+tab', previous: 'ctrl+shift+tab', new: `${mod}+t`, reload: `${mod}+r`, back: mac ? 'cmd+[' : 'alt+left', forward: mac ? 'cmd+]' : 'alt+right', in: mac ? 'cmd+=' : 'ctrl+plus', out: `${mod}+-`, size: `${mod}+0` }[m.web]);
  if (m.edit) return key(`${mod}+${m.edit}`);
  if (m.sign) return (at.names || []).some((n) => n.toLowerCase() === m.sign.toLowerCase()) && !at.typing ? [{ action: 'click', name: m.sign }] : [{ action: 'type', text: m.sign }];
  if (m.key) return key(m.key);
  if (m.type) return at.typing ? [{ action: 'type', text: m.type }] : null;
  return null;
}

const WITH = "(?:in|with|using|use|open|start|launch|via|into|to|through|im|mit|[oö]ffne|nutze|dans|avec|ouvre|en|con|abre|usa|usando|no|com)";
const NAMED = [[/^(?:apple )?safari$/i, ['Safari']], [/^(?:google )?chrome$/i, ['Google Chrome', 'Chrome']], [/^chromium$/i, ['Chromium']], [/^(?:mozilla )?firefox$/i, ['Firefox', 'Mozilla Firefox']], [/^(?:microsoft )?edge$/i, ['Microsoft Edge']], [/^brave/i, ['Brave Browser', 'Brave']], [/^vivaldi$/i, ['Vivaldi']], [/^opera$/i, ['Opera', 'Opera Browser']], [/^arc$/i, ['Arc']], [/^zen/i, ['Zen', 'Zen Browser']], [/^orion$/i, ['Orion']]];
/** The browser a task asks for ("… in Safari"), by the name it is opened by, when it names one alone and that is on this computer; '' else. "Open browser" then means that one, not the user's usual one. */
function browserIn(task, apps = null) {
  const text = String(task || '').normalize('NFC'); const found = new Set(); const all = apps || installed();
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${WITH}\\s+(?:the\\s+|den\\s+|le\\s+|el\\s+)?((?:Apple |Google |Mozilla |Microsoft )?(?:Safari|Chrome|Chromium|Firefox|Edge|Brave|Vivaldi|Opera|Arc|Zen|Orion)|safari|(?:google )?chrome|chromium|firefox|microsoft edge|vivaldi)(?![\\p{L}\\p{N}])`, 'gu');
  for (const m of text.matchAll(re)) {
    if (/(?<!\p{L})(?:not|never|without|instead of|nicht|statt|pas|sans|sin|n[aã]o)(?!\p{L})|n['’]t\s/iu.test(text.slice(0, m.index).split(/[.,;:!?\n]/).pop())) continue; // "do not open it in Safari"
    const k = NAMED.find(([r]) => r.test(m[1])); const n = k && k[1].find((x) => all.has(x.toLowerCase())); found.add(n || `?${m[1].toLowerCase()}`);
  }
  const [one] = found; return found.size === 1 && !one.startsWith('?') ? all.get(one.toLowerCase()) : '';
}
module.exports = { meant, stepsFor, installed, browserIn };
