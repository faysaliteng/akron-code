'use strict';
/**
 * What is about to go out, as the program reads it itself in the window, and not as an AI puts it: to whom, with which subject, how it begins. A yes to one thing is held to this one, and the card
 * that asks for the yes shows it.
 */
const FIELD = /\bfield\b|text ?(?:area|view)|combo|token/i; const AREA = /text ?(?:area|view)/i; const SAYS = /text|button|link|list item|cell|token/i; const FIND = /search|address (?:bar|and)|url|suche|buscar|recherch|cerca|szukaj|поиск|搜|検索|검색|بحث|खोज|খুঁজ/i;
const word = (list) => new RegExp(`^(?:${list})(?![\\p{L}\\p{M}\\p{N}])`, 'iu'); const only = (list) => `(?:${list})(?=\\s*(?:recipients?|field)?\\s*[:：*]*\\s*$)`; // "To do" is no receiver
const TO = word(`${only('to|an|à|para|a|aan|do|кому|kime|إلى|प्रति')}|recipients?|send to|empfänger|destinataires?|destinatari[oa]s?|ontvangers?|odbiorcy|получател[ьи]|одержувач[іи]?|alıcı(?:lar)?|المستلم|प्राप्तकर्ता|প্রাপক|宛先|받는\\s?사람|收件人`);
const SUBJECT = word('subject|title|betreff|titel|objet|sujet|titre|asunto|título|assunto|oggetto|titolo|onderwerp|temat|tytuł|тема|konu|الموضوع|विषय|বিষয়|বিষয়|件名|제목|主题|主題');
const plain = (t) => String(t || '').normalize('NFC').replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').replace(/\s+/g, ' ').trim(); const low = (t) => plain(t).toLowerCase(); const nameOf = (e) => plain(e.label || e.placeholder);
const mid = (f) => ({ x: f.x + f.w / 2, y: f.y + f.h / 2 }); const far = (a, b) => { const p = mid(a); const q = mid(b); return Math.hypot(p.x - q.x, p.y - q.y); };

/**
 * @param {object} o { view: the newest list of controls, element: what is pressed, focused, front: the number of the window in front (0: not known), title: its title, app, typed: what was typed last }
 * @returns {{ to: string, subject: string, text: string, fields: Object<string, string>, label: string }}
 */
function read({ view = null, element = null, focused = null, front = 0, title = '', app = null, chat = false, typed = '' } = {}) {
  const all = ((view && view.elements) || []).filter((e) => e && e.frame && !e.secure && !e.card && (!front || !e.windowIndex || e.windowIndex === front)); const paged = !!element && all.some((e) => e.page && element.frame && far(e.frame, element.frame) < 2); const list = paged ? all.filter((e) => e.page) : all;
  // Of two mails in one window it is the one over the button.
  const from = (element && element.frame) || (focused && focused.frame) || null; const above = (e) => (e.frame.y < from.y + from.h ? 0 : 1); const near = (x) => (from ? x.sort((a, b) => above(a) - above(b) || far(a.frame, from) - far(b.frame, from)) : x)[0] || null; const filled = list.filter((e) => FIELD.test(e.kind || '') && plain(e.value) && !FIND.test(nameOf(e)));
  // Names that have become little plates of their own stand in the row of "To".
  const beside = (re) => { const l = near(list.filter((e) => re.test(nameOf(e) || plain(e.value)))); if (!l) return ''; const own = filled.includes(l) ? plain(l.value) : ''; const row = own ? [] : list.filter((e) => e !== l && SAYS.test(e.kind || '') && e.frame.x >= l.frame.x && Math.abs(mid(e.frame).y - mid(l.frame).y) < Math.max(12, l.frame.h / 2) && e.frame.x < l.frame.x + 700).sort((a, b) => a.frame.x - b.frame.x).map((e) => plain(e.value || e.label)).filter((t) => t && !/^(?:b?cc|bcc|[×✕xX])$/i.test(t)); return own || [...new Set(row)].slice(0, 4).join(', '); };
  const to = beside(TO) || (chat && title && low(title) !== low(app && app.name) ? plain(title) : ''); const subject = plain((near(filled.filter((e) => SUBJECT.test(nameOf(e)))) || {}).value); const body = filled.filter((e) => !TO.test(nameOf(e)) && !SUBJECT.test(nameOf(e)));
  const text = plain((near(body.filter((e) => AREA.test(e.kind || ''))) || (focused && !focused.secure && plain(focused.value) ? focused : null) || (chat ? near(body) : null) || {}).value) || (chat ? plain(typed) : '');
  const fields = {}; for (const e of filled) { const k = low(nameOf(e)) || `${Math.round(e.frame.x)} ${Math.round(e.frame.y)}`; fields[fields[k] == null ? k : `${k} ${Math.round(e.frame.x)} ${Math.round(e.frame.y)}`] = low(e.value).slice(0, 300); }
  return { to: to.slice(0, 200), subject: subject.slice(0, 200), text: text.slice(0, 300), fields, label: plain(element && element.label).slice(0, 80) };
}
/**
 * Is this once more the thing that has gone out already (it was refused, a field was missing), and not the next one? Another receiver or another subject is another thing. Otherwise most of what
 * stands in the fields has to be as it was. `next.follows`: it is the question that came directly after the press ("Send without a subject?").
 */
/** Surely for somebody else. "Lena" and "Lena Brandt <lena@…>" are one. */
const another = (was, next) => { const a = low(was && was.to); const b = low(next && next.to); return !!a && !!b && !a.includes(b) && !b.includes(a); };
function same(was, next) {
  if (!was || !next) return false; if (next.follows) return true; if (another(was, next) || (!!low(was.subject) && !!low(next.subject) && low(was.subject) !== low(next.subject))) return false;
  const a = was.fields || {}; const b = next.fields || {}; const both = Object.keys(a).filter((k) => b[k] != null); const kept = both.filter((k) => a[k] === b[k]).length; const named = !!low(was.to) && !!low(next.to);
  if (named) return !low(was.text) || !low(next.text) || low(was.text) === low(next.text); return kept >= 2 && kept * 2 >= Object.keys(a).length;
}
module.exports = { read, same, another };
