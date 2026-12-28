'use strict';
/**
 * "Ask me before you delete": which steps take something away, and what the program itself can read of it in the window: how many things, and their names. A yes to one deletion is held to this one.
 * It is only asked where the user has chosen so; the usual three seconds go by the rules of gate.js alone.
 */
const { floorCategory } = require('./gate'); const rows = require('./rows');
const TEXT = /field|text ?(?:area|view)|combo/i; const LISTS = /^(?:list|table|outline|row|cell|list item|tree|tree item|grid|collection)$/i; const SHEETS = /\b(?:numbers|excel|sheets|calc|tabellen|libreoffice)\b/i;
const REPLACE = /^\W*(?:replace|overwrite|ersetzen|überschreiben|remplacer|écraser|reemplazar|sobrescribir|sustituir|substituir|sostituisci|sovrascrivi|vervang(?:en)?|overschrijven|zastąp|nadpisz|заменить|перезаписать|замінити|перезаписати|değiştir|üzerine yaz|استبدال|बदलें|প্রতিস্থাপন(?: করুন)?|置き換える|上書き(?:する|保存)?|대치|바꾸기|덮어쓰기|替换|替換|覆盖|覆蓋|取代)(?: (?:all|it|alle|tout|todo|tutto|the file.*))?\W*$/iu;
const EXISTS = /exist|vorhanden|esiste|bestaat al|istnieje|существует|існує|zaten var|موجود|पहले से|আগে থেকে|既に|すでに|存在|已有|이미/iu;
const BIN = /^\W*(?:recycle |waste ?)?(?:bin|trash)\W*$|^\W*(?:papierkorb|corbeille|papelera(?: de reciclaje)?|lixeira|lixo|cestino|prullenmand|prullenbak|kosz|корзина|кошик|çöp(?: sepeti)?|سلة المهملات|ट्रैश|ゴミ箱|废纸篓|回收站|垃圾桶|휴지통)\W*$/iu;
const LEAVE = /^\W*(?:cancel|keep|abbrechen|behalten|annuler|conserver|cancelar|annulla|annuleren|anuluj|отмена|скасувати|iptal|إلغاء|रद्द करें|বাতিল|キャンセル|取消|취소)\b/iu;
/** Lines of a terminal that take files or programs away. */
const SHELL = /(?:^|[\s;&|(`])(?:rm|rmdir|unlink|shred|srm|trash|del|erase|rd|remove-item|mkfs\S*|kill|killall|pkill|taskkill|stop-process)(?=\s|$)|\bfind\b[^;|]*\s-delete\b|\bgit\s+clean\b|\bdiskutil\s+erase|\bformat\s+\w:/i; const KILLS = /(?:^|[\s;&|(`])(?:kill|killall|pkill|taskkill|stop-process)(?=\s|$)/i;
const said = (e) => String((e && (e.label || e.value)) || '').replace(/\s+/g, ' ').trim();

/**
 * How does this step take something away? 'delete', 'empty', 'replace', 'unsaved', 'quit' (by force) or ''. `about`: the words of an open question; `line`: what stands in the terminal, for the Return after it;
 * `end`: what lies where a drag ends; `yes`: does this label only agree ("OK")?
 */
function how({ command = {}, element = null, focused = null, end = null, verdict = {}, app = null, about = '', line = '', terminal = false, yes = () => false } = {}) {
  const cmd = String(command.cmd || ''); const k = String(command.combo || '').toLowerCase().replace(/\s+/g, '').replace(/command|meta/g, 'cmd').replace(/option|opt(?!ion)/g, 'alt').replace(/backspace/g, 'delete'); const enters = cmd === 'key' && /^(?:return|enter|space)$/.test(k); const writes = !!focused && TEXT.test(`${focused.kind || ''} ${focused.role || ''}`);
  if (terminal) return (cmd === 'type' && /\n/.test(String(command.text || ''))) || (enters && k !== 'space') ? (SHELL.test(`${line}${cmd === 'type' ? command.text : ''}`) ? (KILLS.test(`${line}${cmd === 'type' ? command.text : ''}`) ? 'quit' : 'delete') : '') : '';
  if (cmd === 'drag') return end && BIN.test(said(end)) ? 'delete' : '';
  if (cmd === 'key' && !enters) {
    if (/esc/.test(k)) return /cmd/.test(k) && /alt/.test(k) && /shift/.test(k) ? 'quit' : ''; if (!/delete$|^del$/.test(k)) return ''; const mods = k.split('+').slice(0, -1).sort().join('+'); if (writes && mods !== 'cmd+shift') return ''; // in a field it only takes letters away
    if (/^(?:alt\+)?cmd\+shift$/.test(mods)) return 'empty'; if (mods) return ['cmd', 'alt+cmd'].includes(mods) || verdict.category === 'delete' ? 'delete' : ''; return verdict.category === 'delete' || (!!focused && LISTS.test(focused.kind || '') && !SHEETS.test(String((app && app.name) || ''))) ? 'delete' : '';
  }
  const on = enters ? focused : ['click', 'double', 'press'].includes(cmd) ? element : null; if (!on && !enters) return ''; const label = said(on); if (enters && writes) return '';
  if (verdict.rule === 'force-quit') return 'quit'; if (verdict.rule === 'unsaved') return 'unsaved'; if (REPLACE.test(label)) return about && EXISTS.test(about) ? 'replace' : '';
  if (about && !LEAVE.test(label) && (yes(label) || (enters && k !== 'space' && !(on && /button/.test(on.kind || ''))))) { if (EXISTS.test(about) && /replace|ersetz|rempla|reempla|substitu|sostitu|vervang|zast[ąe]p|замен|замін|değiştir|استبدال|बदल|置き換|上書|대치|替|覆/iu.test(about)) return 'replace'; if (floorCategory(about) === 'delete') return 'delete'; }
  return verdict.category === 'delete' ? (/empty|leeren|vider|vaciar|esvaziar|svuota|legen|opróżnij|очист|boşalt|إفراغ|खाली|空にする|清空|비우기/iu.test(label) ? 'empty' : 'delete') : '';
}

const QUOTED = /[“„«"「『‘‚]([^“”„«»"「」『』‘’‚]{1,120})[”“»"」』’‘]/gu; const THINGS = /(?<![\p{L}\p{N}.,])(\d{1,6})\s+(?:selected\s+|ausgewählte\s+)?(items?|files?|folders?|photos?|pictures|videos?|messages?|e?-?mails?|conversations?|notes?|documents?|events?|contacts?|songs?|objects?|objekte?|dateien?|ordner|fotos?|nachrichten|éléments?|fichiers?|elementos?|archivos?|itens|arquivos?|elementi|bestanden|elementy|plik(?:i|ów)|объект\p{L}*|файл\p{L}*)(?!\p{L})/iu;
const ENGLISH = /^(?:items?|files?|folders?|photos?|pictures|videos?|messages?|e?-?mails?|conversations?|notes?|documents?|events?|contacts?|songs?|objects?)$/i;
/** The arguments of the first deleting command in a line, without its switches. */
const args = (line) => { const l = String(line || '').split(/[\r\n]/).filter((x) => x.trim()).pop() || ''; const m = SHELL.exec(l); if (!m) return []; return (l.slice(m.index + m[0].length).split(/[;|&]/)[0].match(/"[^"]*"|'[^']*'|\S+/g) || []).map((x) => x.replace(/^["']|["']$/g, '')).filter((x) => x && !/^-|^\/[a-z]$/i.test(x)); };
/** The words of the row that this button or key belongs to, as they stand there. Only where other rows have the same button: a single one says nothing of a row. */
function rowNames(view, on, front) {
  if (!view || !on || !on.frame || !on.label) return []; const me = { name: `${on.kind} ${rows.plain(on.label)}`, x: on.frame.x + on.frame.w / 2, y: on.frame.y + on.frame.h / 2, h: on.frame.h }; const list = rows.ofWindow(view, on, front); const m = rows.mark(list, me); if (m.twins.length < 2) return [];
  const own = list.filter((i) => !/button|check|menu/.test(i.kind) && i.words && m.own.includes(rows.plain(i.words))).sort((a, b) => (a.x || 0) - (b.x || 0)); return own.length ? [String(own[0].words)] : [];
}
/** @returns {{ how: string, names: string[], count: number, noun: string, label: string, where: string, app: string, line: string, dialog: string }} what can be read of it; count 0: not known */
function read({ how: way = 'delete', view = null, element = null, focused = null, front = 0, title = '', app = null, about: words = '', sheet = false, line = '', behind = [], dialog = '' } = {}) {
  const about = sheet || /[?？؟]/.test(words) ? words : ''; // in a small window all that stands there was read: "3 items" at its foot is no question
  const on = element && element.label ? element : focused; const label = said(on).slice(0, 80); let names = line ? args(line) : [...String(about).matchAll(QUOTED)].map((m) => m[1].trim()).filter((n) => n && rows.plain(n) !== rows.plain(label) && !BIN.test(n) && rows.plain(n) !== rows.plain(app && app.name)); const c = line ? null : THINGS.exec(about);
  if (way === 'quit' && !line && !names.length) names = [...String(about).matchAll(QUOTED)].map((m) => m[1].trim()); if (!names.length && !line && !about) names = rowNames(view, element, front); if (!names.length && behind.length) names = [((view && view.elements) || []).map(said).find((t) => rows.plain(t) === behind[0]) || behind[0]]; names = [...new Set(names)].slice(0, 200);
  return { how: way, names, count: Math.max(c ? Number(c[1]) : 0, names.length), noun: c && ENGLISH.test(c[2]) ? c[2].toLowerCase() : '', label, where: String(title || '').trim().slice(0, 80), app: String((app && app.name) || ''), line: String(line || '').trim().slice(0, 200), dialog };
}
const low = (x) => rows.plain(x); const meets = (a, b) => a.names.some((x) => b.names.some((y) => low(x) === low(y)));
/** Surely another thing than the one before. */
const another = (was, next) => !!was && !!next && !!(was.names || []).length && !!(next.names || []).length && !meets(was, next);
/** Is it the same deletion once more (it was not taken), or the question that came directly after it ("Delete “a.pdf”?")? Otherwise it is the next one. */
const same = (was, next) => !!was && !!next && !another(was, next) && (!!next.follows || ((was.names || []).length > 0 && (next.names || []).length > 0));
module.exports = { how, read, same, another, BIN, REPLACE };
