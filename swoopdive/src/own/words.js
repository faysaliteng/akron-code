'use strict';
/**
 * What the steps of a job without an AI are written with, before anything is understood of them: quotation marks of every kind, names in braces that stand for a value,
 * paths, keys. English and German. Nothing here touches the computer.
 */
const fold = (s) => String(s == null ? '' : s).normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/ß/g, 'ss').replace(/\s+/g, ' ').trim();

const CLOSES = { '"': ['"', '”', '“'], '“': ['”', '"', '“'], '„': ['“', '”', '"'], '«': ['»'], '»': ['«', '»'], '‹': ['›'], '‘': ['’'], '‚': ['‘', '’'], "'": ["'"] };
const EDGE = /[\s,.;:!?)]/;
/**
 * The line without what stands in quotation marks: each of those is a sign for itself, so that a comma or a word in it is never taken for a part of the order.
 * Any pair is fine: "x", “x”, „x“, «x», ‘x’. A quotation mark inside of one is written \". → { s, q, open }: `open`, one of them has no end.
 */
function cut(line) {
  const t = String(line == null ? '' : line).replace(/[\u0001\u0002]/g, ''); let s = ''; const q = []; let open = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i]; const ends = CLOSES[c]; const single = c === "'" || c === '‘' || c === '‚'; if (!ends || (single && i > 0 && !/[\s(:,]/.test(t[i - 1]))) { s += c; continue; }
    let to = -1; for (const e of ends) { for (let k = i + 1; k < t.length; k++) { if (t[k] !== e) continue; if (t[k - 1] === '\\' && t.indexOf(e, k + 1) > 0) continue; if (single && k + 1 < t.length && !EDGE.test(t[k + 1])) continue; to = k; break; } if (to > 0) break; }
    if (to < 0) { if (!single) open = true; s += c; continue; }
    q.push(t.slice(i + 1, to).replace(/\\(["“”„«»])/g, '$1')); s += `\u0001${q.length - 1}\u0002`; i = to;
  }
  return { s: s.replace(/\s+/g, ' ').trim(), q, open };
}
/** What was cut out, put back. */
const back = (t, q) => String(t == null ? '' : t).replace(/\u0001(\d+)\u0002/g, (_, n) => q[Number(n)]);
const isQuoted = (t) => /^\s*\u0001\d+\u0002\s*$/.test(String(t));
/** For a line that is written: the text in quotation marks. */
const quote = (t) => `"${String(t).replace(/"/g, '\\"')}"`;

// ---- values -----------------------------------------------------------------------------------------------------------------------------------------------
const VALUE = /\{([\p{L}\p{N}_][\p{L}\p{N}\p{M} _.-]{0,59})\}/gu;
/** Names that are always there, by every way to write them. */
const BUILT = { date: ['date', 'today', 'datum', 'heute'], time: ['time', 'now', 'uhrzeit', 'zeit'], year: ['year', 'jahr'], month: ['month', 'monat'], day: ['day', 'tag'], weekday: ['weekday', 'wochentag'], clipboard: ['clipboard', 'zwischenablage'], 'new line': ['new line', 'line break', 'neue zeile', 'zeilenumbruch'], tab: ['tab', 'tabulator'] };
/** Those that a loop brings. */
const LOOPS = { line: ['line', 'zeile'], number: ['number', 'nummer'], file: ['file', 'datei'], 'file name': ['file name', 'filename', 'dateiname'], 'file ending': ['file ending', 'ending', 'dateiendung', 'endung'], 'file date': ['file date', 'dateidatum'] };
const ALIAS = new Map([...Object.entries(BUILT), ...Object.entries(LOOPS)].flatMap(([k, l]) => l.map((x) => [x, k])));
const key = (name) => { const f = fold(name).replace(/_/g, ' '); return ALIAS.get(f) || f; };
const valuesIn = (t) => [...String(t || '').matchAll(VALUE)].map((m) => m[1].trim());
const isValue = (t) => { const m = /^\{([^{}]+)\}$/.exec(String(t || '').trim()); return m ? m[1].trim() : ''; };
/** Puts the values in. What a value brings is only text: braces in it are not looked at again. `miss` hears of a name nobody knows. */
const fill = (t, get, miss = () => '') => String(t == null ? '' : t).replace(VALUE, (all, n) => { const v = get(key(n)); return v === undefined || v === null ? miss(n.trim(), all) : String(v); });

// ---- paths ------------------------------------------------------------------------------------------------------------------------------------------------
const FOLDERS = { downloads: ['downloads', 'download'], desktop: ['desktop', 'schreibtisch'], documents: ['documents', 'dokumente'], pictures: ['pictures', 'photos', 'bilder', 'fotos'], movies: ['movies', 'films', 'filme', 'videos'], music: ['music', 'musik'], home: ['home', 'home folder', 'mein ordner'] };
const KNOWN = new Map(Object.entries(FOLDERS).flatMap(([k, l]) => l.map((x) => [x, k])));
/** Does it look like a place on the disk? "~/a", "/a", "C:\a", "Downloads", "Downloads/a", "{folder}/a". */
function isPath(t) { const s = String(t || '').trim(); return /^(?:~(?=[\\/]|$)|\/(?!\/)|[a-z]:[\\/]|\\\\[^\\])/i.test(s) || /^\{[^{}]+\}[\\/]/.test(s) || KNOWN.has(fold(s.split(/[\\/]/)[0])) && (/[\\/]/.test(s) || KNOWN.has(fold(s))); }

// ---- keys -------------------------------------------------------------------------------------------------------------------------------------------------
const KEYS = { enter: 'return', return: 'return', eingabe: 'return', eingabetaste: 'return', '⏎': 'return', '↩': 'return', esc: 'escape', escape: 'escape', tab: 'tab', tabulator: 'tab', '⇥': 'tab', space: 'space', spacebar: 'space', leertaste: 'space', delete: 'delete', del: 'delete', entf: 'delete', entfernen: 'delete', backspace: 'backspace', rucktaste: 'backspace', loschtaste: 'backspace', '⌫': 'backspace', up: 'up', down: 'down', left: 'left', right: 'right', '↑': 'up', '↓': 'down', '←': 'left', '→': 'right', hoch: 'up', runter: 'down', links: 'left', rechts: 'right', home: 'home', pos1: 'home', end: 'end', ende: 'end', pageup: 'pageup', pagedown: 'pagedown', plus: 'plus', minus: 'minus', volumeup: 'volumeup', volumedown: 'volumedown', mute: 'mute', playpause: 'playpause', nexttrack: 'nexttrack', previoustrack: 'previoustrack' };
const TWO = { 'page up': 'pageup', 'page down': 'pagedown', 'bild auf': 'pageup', 'bild hoch': 'pageup', 'bild ab': 'pagedown', 'bild runter': 'pagedown', 'arrow up': 'up', 'up arrow': 'up', 'arrow down': 'down', 'down arrow': 'down', 'arrow left': 'left', 'left arrow': 'left', 'arrow right': 'right', 'right arrow': 'right', 'pfeil hoch': 'up', 'pfeil nach oben': 'up', 'pfeil runter': 'down', 'pfeil nach unten': 'down', 'pfeil links': 'left', 'pfeil nach links': 'left', 'pfeil rechts': 'right', 'pfeil nach rechts': 'right', 'space bar': 'space', 'volume up': 'volumeup', 'volume down': 'volumedown', 'play pause': 'playpause', 'next track': 'nexttrack', 'previous track': 'previoustrack', 'pos 1': 'home' };
const MODS = { cmd: 'cmd', command: 'cmd', befehl: 'cmd', '⌘': 'cmd', ctrl: 'ctrl', control: 'ctrl', strg: 'ctrl', steuerung: 'ctrl', '⌃': 'ctrl', alt: 'alt', option: 'alt', opt: 'alt', wahl: 'alt', '⌥': 'alt', shift: 'shift', umschalt: 'shift', umschalttaste: 'shift', '⇧': 'shift', win: 'win', windows: 'win', super: 'win' };
/** "Cmd+S", "⌘ S", "Strg-C", "page down" → the way the engine writes it, or ''. A job made on a Mac runs on Windows too: there ⌘ is Ctrl. */
function combo(text, platform = process.platform) {
  let t = fold(text).replace(/^(?:the|die|den|das) /, '').replace(/ (?:key|keys|taste|tasten)$/, '').replace(/([⌘⌃⌥⇧])\s*/g, '$1+').replace(/\s*\+\s*/g, '+').replace(/ plus /g, '+'); if (/^.-.$|^(?:\p{L}+-)+.\w*$/u.test(t)) t = t.replace(/-/g, '+');
  for (const [k, v] of Object.entries(TWO)) if (t === k || t.endsWith(`+${k}`) || t.endsWith(` ${k}`)) t = t.slice(0, -k.length) + v; const parts = t.split(/[+\s]+/).filter(Boolean); if (/\+$/.test(t.trim()) && parts.length) parts.push('plus'); if (!parts.length) return '';
  const last = Object.hasOwn(KEYS, parts[parts.length - 1]) ? KEYS[parts[parts.length - 1]] : parts[parts.length - 1]; if (!/^(?:[\p{L}\p{N},.;/[\]'=-]|f(?:[1-9]|1\d|2[0-4]))$/u.test(last) && !Object.values(KEYS).includes(last)) return '';
  const mods = parts.slice(0, -1).map((m) => (Object.hasOwn(MODS, m) ? MODS[m] : '')); if (!mods.every(Boolean)) return ''; const mac = platform === 'darwin'; const own = mods.map((m) => (mac ? (m === 'win' ? 'cmd' : m) : m === 'cmd' ? 'ctrl' : m)); if (new Set(own).size !== own.length) return ''; return [...own, last].join('+');
}
/** For people: ⌘ S on a Mac, Ctrl + S elsewhere. */
function spell(c, platform = process.platform) { const mac = platform === 'darwin'; const M = mac ? { cmd: '⌘', ctrl: '⌃', alt: '⌥', shift: '⇧' } : { ctrl: 'Ctrl', alt: 'Alt', shift: 'Shift', win: 'Windows' }; return String(c).split('+').map((p) => M[p] || { pageup: 'Page Up', pagedown: 'Page Down', volumeup: 'Volume Up', volumedown: 'Volume Down' }[p] || (p.length === 1 ? p.toUpperCase() : p[0].toUpperCase() + p.slice(1))).join(mac ? ' ' : ' + '); }

const NUMBERS = { a: 1, an: 1, one: 1, once: 1, ein: 1, eine: 1, einen: 1, einmal: 1, two: 2, twice: 2, zwei: 2, zweimal: 2, three: 3, drei: 3, dreimal: 3, four: 4, vier: 4, five: 5, funf: 5, six: 6, sechs: 6, seven: 7, sieben: 7, eight: 8, acht: 8, nine: 9, neun: 9, ten: 10, zehn: 10, twelve: 12, zwolf: 12, fifteen: 15, twenty: 20, zwanzig: 20, thirty: 30, dreissig: 30, half: 0.5, halbe: 0.5 };
const number = (t) => { const f = fold(t); if (/^\d+(?:[.,]\d+)?$/.test(f)) return Number(f.replace(',', '.')); return Object.hasOwn(NUMBERS, f) ? NUMBERS[f] : NaN; };
/** A number as people and pages write it: "1.234,56 €", "$1,234.56", "12". NaN when there is none. */
function amount(t) {
  const m = /-?\d[\d.,' \u00a0\u202f]*/.exec(String(t == null ? '' : t)); if (!m) return NaN; let s = m[0].replace(/[' \u00a0\u202f]/g, '').replace(/[.,]+$/, ''); const c = s.lastIndexOf(','); const d = s.lastIndexOf('.');
  if (c >= 0 && d >= 0) s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, ''); else if (c >= 0) s = /^-?\d{1,3}(?:,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(/,(?=.*,)/g, '').replace(',', '.'); else if ((s.match(/\./g) || []).length > 1 || /^-?[1-9]\d{0,2}\.\d{3}$/.test(s)) s = s.replace(/\./g, ''); return Number(s);
}
module.exports = { fold, cut, back, isQuoted, quote, VALUE, BUILT, LOOPS, key, valuesIn, isValue, fill, isPath, KNOWN, FOLDERS, combo, spell, number, amount };
