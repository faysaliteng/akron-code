'use strict';
/**
 * What the user named exactly: a name in quotation marks, a file, "as report-v2". Before a button that saves or exports is pressed the host looks whether such a name was
 * typed, chosen or stands there. It only looks: nothing is filled in, and each name is told once.
 */
const { finds, TO } = require('./people');

const FILE = /^(.{2,60})\.(?:pdf|docx?|odt|ods|odp|rtf|txt|md|csv|xlsx?|pptx?|key|pages|numbers|html?|json|xml|ya?ml|zip|png|jpe?g|gif|webp|heic|svg|tiff?|psd|ai|mp[34]|m4[av]|mov|avi|mkv|webm|wav|aiff?|flac|ogg|blend|obj|fbx|stl|3mf|gltf|glb|dxf|dwg|step|epub|ics|vcf|py|js|ts|css|sql)$/iu;
const QUOTED = /["“”„«»]([^"“”„«»\n]{2,60})["“”«»]|[「『]([^「」『』\n]{2,60})[」』]|(?<![\p{L}\p{N}])['‘]([^'‘’\n]{2,60})['’](?![\p{L}\p{N}])/gu;
/** "Export it as spring-cut": words tied by a stroke behind a word that gives a name, at the end of what is said about it. "As read-only" says how, not what it is called. */
const TIED = '[\\p{L}\\p{N}]+(?:[-_][\\p{L}\\p{N}]+)+'; const CALLED = new RegExp(`(?<!\\p{L})(?:as|named|called|name|als|namens|nenn\\p{L}*|sous|nommée?|como|llamad[oa]|chamad[oa]|come|chiamat[oa]|jako|как)\\s+(${TIED})(?=\\s*(?:$|[.,;:!?)\\n]|(?:and|then|und|dann|et|puis|y|e|en|i|и)\\s))`, 'giu');
/** A sentence in quotation marks is something somebody said or that is to be written, and names nothing. */
const SAID = /[,.!?;:،؟।]\s.*[.!?؟।…]$|[\p{L}\p{M}]{4,}[.!?؟।]\s+\S|^(?:\S+\s+){4,}\S+[.!?؟।…]$|[。！？].|(?:\S+\s+){7,}/u;
const HOW = /^(?:e-|t-|x-)|-(?:only|white|weiß|res|resolution|quality|up|date|life)$/i; const OTHER = /[^\p{Script=Latin}\P{L}]/u;
const fold = (t) => String(t || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}_-]+/gu, ' ').trim();
/** The names in a job, five at most: the last part of a path, and a file without its ending, which many windows do not show. */
function namesIn(job) {
  const t = String(job || ''); const out = new Map(); const add = (x) => { const last = /^(?:~?\/|[a-z]:\\|\\\\)/i.test(x.trim()) ? x.trim().split(/[\\/]/).filter(Boolean).pop() || '' : x.trim(); const f = FILE.exec(last); const n = (f ? f[1] : last).trim(); if (/\p{L}/u.test(n) && fold(n).length > 1 && !out.has(fold(n))) out.set(fold(n), n); };
  for (const m of t.matchAll(QUOTED)) if (!SAID.test(m[1] || m[2] || m[3])) add(m[1] || m[2] || m[3]); const rest = t.replace(QUOTED, ' ');
  for (const w of rest.split(/\s+/)) { const x = w.replace(/^[([{<]+|[)\]}>.,;:!?]+$/g, ''); if (!/:\/\/|@/.test(x) && FILE.test(x.split(/[\\/]/).pop())) add(x.split(/[\\/]/).pop()); }
  for (const m of rest.matchAll(CALLED)) if (!HOW.test(m[1])) add(m[1]); if (OTHER.test(rest)) for (const m of rest.matchAll(new RegExp(`(?<![\\p{L}\\p{N}./@_-])${TIED}(?![\\p{L}\\p{N}./@_-])`, 'gu'))) if (!OTHER.test(m[0]) && !HOW.test(m[0])) add(m[0]); // in Hindi or Russian such a word is a name by itself
  return [...out.values()].slice(0, 5);
}
const titles = (snap) => (snap ? [snap.focusedWindow, ...(snap.windows || []).map((w) => w.title)].filter(Boolean) : []);
const stands = (name, text) => fold(text).includes(fold(name));

const KEEPS = /(?<![\p{L}\p{M}])(?:(?:ex|es|eks)port\p{L}*|экспорт\p{L}*|save|speichern|sichern|enregistrer|guardar|salvar|salva|opslaan|bewaren|zapisz|сохранить|зберегти|kaydet|dışa aktar|render)(?![\p{L}\p{M}])|エクスポート|書き出|导出|匯出|내보내기|保存|儲存|저장|تصدير|حفظ|निर्यात|एक्सपोर्ट|सहेज|सेव|রপ্তানি|এক্সপোর্ট|সংরক্ষণ|সেভ/iu; const NOT_IT = /password|passwor|kennwort|mot de passe|contraseña|later|card/i;
/** A button that saves or exports at once. One with three dots opens a window first, and that one has fields of its own. */
const keeps = (el) => { const t = String((el && el.label) || '').trim(); return /button/i.test(`${(el && el.kind) || ''}`) && !/menu|pop|radio/i.test(el.kind) && !!t && t.split(/\s+/).length <= 4 && !/(?:…|\.{3})$/.test(t) && KEEPS.test(t) && !NOT_IT.test(t); };
const isLine = (e) => /field|combo/i.test(e.kind || '') && !/area|search/i.test(e.kind || '') && !e.secure && e.enabled !== false && !finds(e);
/** The field in the same row as the button, right before it: what stands there is the name of what comes out. */
function besideIt(b, lines) {
  const f = b && b.frame; if (!f) return null; const row = lines.filter((e) => e.frame && e.label && Math.min(e.frame.y + e.frame.h, f.y + f.h) - Math.max(e.frame.y, f.y) > Math.min(e.frame.h, f.h) / 2); const gap = (e) => Math.max(f.x - e.frame.x - e.frame.w, e.frame.x - f.x - f.w);
  const e = row.sort((x, y) => gap(x) - gap(y))[0]; return e && gap(e) < 300 ? { label: e.label, value: String(e.value || '') } : null;
}
/**
 * The names that are still open before such a button, or null. `names`: of the job, neither typed nor clicked so far; `mine(e)`: is this control in the window in front,
 * and none of the browser's own? `told`: what was said already and is not said again.
 */
function gaps({ names = [], snap, mine = () => true, told = new Set(), button = null, words = '' }) {
  const all = (snap && snap.elements) || []; const lines = all.filter((e) => isLine(e) && mine(e)); if (!lines.length) return null; // nothing there that could take a name: the program asks for it later
  const text = [...titles(snap), snap.page, ...all.filter((e) => !e.secure).flatMap((e) => [e.label, e.value, e.whole, e.long]), ...(snap.away || []).map((e) => e.label)].filter(Boolean).join('\n');
  const beside = besideIt(button, lines); const open = names.filter((n) => !stands(n, text)); let missing = open.filter((n) => !told.has(n)); let again = false;
  // Pressed again, and beside the button still stands something else that the job itself names: both cannot be meant for this one field. That is said once more, shorter; then the AI has its way.
  if (!missing.length && beside && beside.value.trim().length > 2 && stands(beside.value.trim(), words)) { missing = open.filter((n) => !told.has(`${n}\n2`)); again = true; }
  if (!missing.length) return null; for (const n of missing) told.add(again ? `${n}\n2` : n);
  return { missing, again, beside, fields: lines.filter((e) => e.label).slice(0, 12).map((e) => `"${e.label}" = "${String(e.value || '')}"`), away: [...new Set((snap.away || []).filter((e) => /field|combo|area/.test(e.kind || '') && e.label && mine(e)).map((e) => `"${e.label}"`))].slice(0, 8) };
}
const gapWords = (g, button) => (g.again ? `"${button}" is still not pressed: "${g.beside.label}", right beside it, reads "${g.beside.value}", so that is what comes out, and the job wants ${g.missing.map((n) => `"${n}"`).join(' and ')}. Type that into "${g.beside.label}" now, put "${g.beside.value}" into the field it belongs to${g.away.length ? ` (out of sight: ${g.away.join(', ')})` : ''}, then press` : `${g.missing.map((n) => `"${n}"`).join(' and ')} from the job stands in no field here, so "${button}" is not pressed yet: ${g.beside ? `the field beside it, "${g.beside.label}", reads "${g.beside.value}", and what comes out will be called that` : 'pressed like this, what comes out gets another name'}. The fields now: ${g.fields.join(', ') || 'without names'}${g.away.length ? `; out of sight: ${g.away.join(', ')}` : ''}. Put it into ${g.beside ? `"${g.beside.label}"` : 'the field that names what comes out'}; what stands there now belongs in another field, perhaps out of sight. Pressing again without that is right only when ${g.beside ? 'it is meant for something else' : 'the program asks for the name afterwards, or when it is meant for something else'}`);

/** The system's own window for saving on the Mac: its field for the name, and the one that comes up to go to a folder. */
const nameField = (snap) => ((snap && snap.elements) || []).find((e) => /^saveAsNameTextField$/im.test(`${e.ident || ''}\n${e.label || ''}`) && e.frame) || null;
const isGoTo = (e) => !!e && /^PathTextField$/im.test(`${e.ident || ''}\n${e.label || ''}`);
/** A path that was typed: '/Users/alex/Work/plan.odt', '~/Work/'. */
const isPath = (text) => /^(?:~\/|\/(?!\/))[^\r\n]*\n?$/.test(String(text || '')) && /[^~/\s]/.test(text);
/** A name alone in the field for the recipient. A messenger knows its people by name; a mail needs an address, unless the program offered the person and they were chosen. */
const MESSENGER = /\b(?:messages|nachrichten|imessage|whatsapp|telegram|signal|slack|discord|teams|messenger|skype|wechat|line)\b/i;
function nameAlone(el, words, app) {
  const t = String(words || '').trim(); if (!el || el.secure || !(TO.test(String(el.label || '').trim()) || /^to recipients$/i.test(String(el.label || '').trim())) || MESSENGER.test(String((app && app.name) || ''))) return '';
  return /@|\d|[,;\n]/.test(t) || !/\p{L}{2}/u.test(t) || t.length > 60 ? '' : `"${t}" stands in "${String(el.label).trim()}" as a name alone. Unless the program offered this person and you chose them, that is no address yet: look it up, in a mail of theirs or in the contacts, before you ask or send.`;
}
/** "Automatic file name extension", ticked: the program puts the ending behind the name itself, and a name typed with it gets it twice. "Hide extension" is something else. */
const addsEnding = (snap) => ((snap && snap.elements) || []).some((e) => /check/i.test(e.kind || '') && /auto/i.test(e.label || '') && /extension|estensione|extensi[oó]n|extensão|erweiterung|endung|suffix/i.test(e.label || '') && /^(?:1|true|on)$/i.test(String(e.value || '')));
const bareName = (name) => String(name).replace(/(?<=[^.\s])\.[a-z][a-z0-9]{1,4}(?=\n?$)/i, '');
module.exports = { nameAlone, addsEnding, bareName, namesIn, stands, titles, keeps, gaps, gapWords, nameField, isGoTo, isPath };
