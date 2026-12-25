'use strict';
/**
 * Plans: what the user wants done at another time, once or again and again. The AI understands their words, in any language, and writes a line such as
 *   plan add {"kind":"remind","words":"The oven is ready.","in":"40 min","said":"in 40 minutes","lang":"en"}
 * What stands in it is looked at here before it is kept: the time is worked out by schedule.js, the words for the time have to be the user's own, a message needs
 * somebody to go to and an app, a call in which SwoopDive speaks has to begin with who speaks. What is missing or unclear comes back as a question for the user.
 */
const schedule = require('./schedule'); const { given, speaks } = require('./secrets');
const KINDS = ['remind', 'message', 'mail', 'call', 'do']; const SENDS = new Set(['message', 'mail', 'call']); const VERBS = 'add|change|yes|pause|go|now|skip|delete|back|list';
const TIME = ['in', 'day', 'at', 'weekday', 'every', 'on', 'between', 'from', 'until', 'times', 'zone', 'short', 'second', 'clear'];
const line = (t, n) => String(t == null ? '' : t).replace(/\s+/g, ' ').trim().slice(0, n); const text = (t, n) => String(t == null ? '' : t).replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').trim().slice(0, n);

/** For the AI, with every job of the app. */
const HOW = `You can plan: something is done later, or again and again, by itself. When the user wants that, do nothing of it now, and write one line (all of it in one line) and then done with nothing before the |:
plan add {"kind":"message","to":["Kim Berg"],"by":"Signal","words":"The keys are with the neighbour.","day":"+2","at":"18:30","said":"the day after tomorrow at half past six in the evening","lang":"en"}
"kind": message; mail (also "subject", and "address" when they gave one); call ("words" only when you are to speak in it, whole sentences that begin with whose AI assistant is calling); remind ("words": what they are told then); do ("do": any other job, told so that it is understood then without this talk).
The time, as they said it; you work out no date, the program does. "in":"40 min" or "3 hours". Or "at":"18:30" in 24 hours (24:00 is the midnight at the end of that day) with "day": today, tomorrow, +2, fri, this fri, next fri, fri next week, 15 (the next 15th), 05-14, 2027-05-14; a weekday said together with a date goes into "weekday":"fri". Without a day it is the next time the clock shows that.
Again and again: "every":"day", "2 days", "week", "month", "year", "20 min" or "3 hours"; "on":["mon","thu"], for a month [1], ["last"] or ["first mon"], for a year ["05-14"]; "at" can be a list; "between":"09:00-17:00"; "from" and "until": a day; "times":5. "zone":"Asia/Tokyo" only when they mean the clock of another place.
"said": their own words for the time, copied as they stand. "lang": the language they speak. "clear": only when they said an hour without morning or evening and what is to be done leaves no doubt: what tells it.
plan change 3 {…}   only what is new, with "said"; plan pause 3 {"said":"…"}, and so go (on again), now (do it at once, besides), skip (leave out the next time, or one that was missed; with "day" the times on that day), delete (3, or all), back (a deleted one), yes; "said" is what they said for it. plan list {"lang":"en"} shows them all.
The program puts weekday, date, time, person and words above your sentence, exact and in "lang", so your sentence says none of them. When a plan waits for their yes, it is one short question whether it is right like this; a remind waits for nothing, so there it is no question.
Guess nothing: when their words, your talk and your memory leave open to whom, in which app, the day, the hour, whether morning or evening, or which of several plans they mean, or when two things they said do not go together, write no plan line but done | and one short question. Words that they leave to you, you write now, whole, so that they can read them; what can only be known then is a do. A do cannot change plans. Paying, deleting and passwords always wait for their yes at that time: say so.`;

/** `plan add {…}`, `plan change 3 {…}`, `plan list`: { op, n, x } or what is wrong with it. */
function readPlan(t) {
  const m = new RegExp(`^(${VERBS})\\b[\\s:#]*(all|\\d+)?[\\s:|,]*(\\{[\\s\\S]*\\})?\\s*$`, 'i').exec(String(t || '').trim()); if (!m) return { op: 'odd', why: 'that plan line cannot be read' };
  let x = {}; if (m[3]) { try { x = JSON.parse(m[3]); } catch (_) { try { x = JSON.parse(m[3].replace(/,\s*\}$/, '}')); } catch (_2) { return { op: 'odd', why: 'the {…} of that plan line is no JSON in one line; a quotation mark in the words is written \\"' }; } } } if (!x || typeof x !== 'object' || Array.isArray(x)) x = {};
  const op = m[1].toLowerCase(); return { op, n: m[2] ? (/^all$/i.test(m[2]) ? 'all' : Number(m[2])) : x.plan ? Number(x.plan) : 0, x };
}

/** Words that ask for something later: when they are there and nothing was planned, the AI is asked once whether it forgot to. */
const LATER = new RegExp([/\bremind\w*|\bschedul\w*|\breminder|\b(?:every|each) (?:day|week|month|morning|evening|hour)\b|\bwake me\b/, /\berinner\w*|\bjede[nrs]? (?:tag|woche|monat|morgen|abend|stunde)\b|\bplane\b|\bweck\w* mich\b/, /\brappel\w*|\bprogramme\w*|\bchaque (?:jour|semaine|mois|matin|soir)\b/, /\brecu[eé]rda\w*|\bav[ií]sa\w*|\bprograma\w*|\bcada (?:d[ií]a|semana|mes|mañana)(?![\p{L}])/, /\blembr\w+|\bagend\w+|\btod[oa]s? (?:os |as )?(?:dias?|semanas?)\b/, /\bricorda\w*|\bogni (?:giorno|settimana|mese|mattina)\b/, /\bherinner\w*|\belke (?:dag|week|maand)\b/, /\bprzypom\w*|\bzaplanuj|\bco(?:dziennie| tydzień| miesiąc)(?![\p{L}])/, /напомн|нагада|запланир|кажд(?:ый день|ую неделю)|щодня/, /\bhat[ıi]rlat|\bher (?:gün|hafta|ay|sabah)(?![\p{L}])/, /\bingatkan|\bsetiap (?:hari|minggu)\b|\bnhắc|mỗi ngày|\bnikumbushe|\bipaalala|\bpåminn|\bmuistuta/, /याद दिला|हर (?:दिन|रोज|हफ्ते|महीने)|रोज़?ाना/, /মনে করিয়ে|প্রতিদিন|প্রতি (?:সপ্তাহে|মাসে)/, /یاد دلا|ہر روز|یادم بنداز|ذك[ّ]?رني|كل (?:يوم|أسبوع|شهر)|תזכיר|כל יום/, /நினைவூட்டு|గుర్తు చేయ|เตือน|ทุกวัน/, /提醒|每天|每周|每週|每月|リマインド|毎日|毎週|毎月|教えて|알려 ?줘|매일|매주|매달/].map((x) => x.source).join('|'), 'iu');
const meant = (t) => LATER.test(String(t || ''));

/** Are these words the user's own? Numbers and letters count, not the signs between them. */
const bare = (t) => String(t || '').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
function theirs(said, all) { const w = bare(said); if (!w) return false; const h = bare(all.join('\n')); if (` ${h} `.includes(` ${w} `) || (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Hangul}]/u.test(w) && h.replace(/ /g, '').includes(w.replace(/ /g, '')))) return true; const own = new Set(h.split(' ')); const each = w.split(' '); return each.filter((k) => /\d/.test(k)).every((k) => own.has(k)) && each.filter((k) => own.has(k)).length >= Math.ceil(each.length * 0.7); }

const no = (why, ask = '') => ({ ok: false, why, ...(ask ? { ask } : {}) }); const MAILER = /mail|outlook|thunderbird/i;
/**
 * The deed of a plan out of the line, or what is missing. `was`: the plan that is changed.
 * @param {object} o { publicOf(contact) → is it the line of a public emergency service?, saysAI: RegExp, heard: what the user said }
 */
function deedOf(x, { was = null, publicOf = () => false, saysAI = null, heard = [] } = {}) {
  const kind = String(x.kind || (was && was.kind) || (x.do ? 'do' : '')).toLowerCase(); if (!KINDS.includes(kind)) return no(`“kind” is one of ${KINDS.join(', ')}`); const old = was || {}; const get = (k, n, f = line) => f(x[k] !== undefined ? x[k] : old[k], n);
  const to = (x.to !== undefined ? [].concat(x.to) : old.to || []).map((t) => line(t, 80)).filter(Boolean).slice(0, 10); const d = { kind, to: kind === 'do' || kind === 'remind' ? [] : to, by: get('by', 80), address: get('address', 200), subject: kind === 'mail' ? get('subject', 300) : '', words: kind === 'do' ? '' : get('words', 8000, text), do: kind === 'do' ? get('do', 4000, text) : '', lang: get('lang', 12) || 'en' };
  if (kind === 'do' && !d.do) return no('“do” is missing: the job, told so that it is understood then'); if (kind === 'remind' && !d.words) return no('“words” is missing: what the user is told then', 'What should they be reminded of?');
  if (SENDS.has(kind)) {
    if (kind === 'message' && (x.subject || MAILER.test(d.by) || (/@.+\./.test(d.address) && !d.by))) return no('that is a mail: write it with "kind":"mail" and its "subject"'); if (kind === 'mail' && x.subject === undefined && !old.subject) return no('“subject” is missing: theirs, or a short one that you write');
    if (!d.to.length && d.address) d.to = [d.address]; if (!d.to.length) return no('nobody is named', 'To whom?'); if (kind === 'call' && d.to.length > 1) return no('one call is one plan; write a plan line for each');
    if (!d.by) { if (kind === 'mail') d.by = ''; else return no('no app is named', kind === 'call' ? 'With which app or on which page should the call be made, or is there a number for the phone?' : 'In which app?'); }
    if (kind !== 'call' && !d.words) return no('the words are missing', 'What should be written?'); if (d.to.some((name) => publicOf({ name, number: d.address, page: d.by }))) return no('that is the line of a public emergency service, and SwoopDive never calls or writes to those by itself: tell the user so, and that they have to call it themselves');
    if (kind === 'call' && d.words && saysAI && !saysAI.test(d.words)) return no('in that call you speak yourself, and the first sentence does not say that an AI does: begin “words” with whose AI assistant is calling, in the language of the call'); const hard = d.address.replace(/[^\p{L}\p{N}@.]/gu, '').toLowerCase(); if (d.address && x.address !== undefined && !heard.join(' ').replace(/[^\p{L}\p{N}@.]/gu, '').toLowerCase().includes(hard)) return no('the user never said that address or number', 'Which address or number is it?');
  }
  const all = [d.words, d.do, d.subject].join('\n'); if (given(all).length || (speaks(all) && /\d{3,}|•/.test(all))) return no('passwords and codes are not kept in a plan: tell the user so'); return { ok: true, deed: d };
}

const quote = (t) => `“${t}”`; const short = (t, n) => { const s = line(t, n + 1); return s.length > n ? `${s.slice(0, n - 1).trim()}…` : s; };
/** What it does, to whom and with which words, without a word of any language of ours. */
const deedIn = (t, n = 0) => (t.kind === 'do' ? (n ? short(t.do, n) : t.do) : [[t.by, `${t.to.join(', ')}${t.address && !t.to.includes(t.address) ? ` (${t.address})` : ''}`].filter(Boolean).join(', '), [t.subject ? quote(t.subject) : '', t.words ? quote(n ? short(t.words, n) : t.words) : ''].filter(Boolean).join(' ')].filter(Boolean).join(': '));
/** In plain English, for the page, the bar and the AI. */
const inShort = (t, n = 90) => ({ remind: () => `Reminder: ${short(t.words, n).replace(/\.$/, '')}`, message: () => `Message to ${t.to.join(', ')}${t.by ? ` on ${t.by}` : ''}`, mail: () => `Mail to ${t.to.join(', ')}`, call: () => `Call ${t.to.join(', ')}${t.by ? ` with ${t.by}` : ''}`, do: () => short(t.do, n) }[t.kind]());
/** The line above the AI's sentence: when, exactly, and what. Of a plan that comes again its next three times. */
function facts(t, { zone, locale = 'en', at = 0, after = '' }) {
  const loc = schedule.localeOf(t.lang, locale); const o = { locale: loc, zone, own: t.rule.zone || '' }; const next = t.rule.kind === 'once' || t.rule.kind === 'moment' ? [] : schedule.some(t.rule, after, zone, 3); const first = next.length ? next[0].at : at; const last = schedule.lastOf(t.rule, zone);
  return `${first ? schedule.say(first, o) : '–'}${next.slice(1).map((x) => ` · ${schedule.say(x.at, { ...o, short: true })}`).join('')}${next.length === 3 ? ' …' : ''}${last && next.length === 3 ? ` → ${schedule.say(last, { ...o, short: true })}` : ''}\n${deedIn(t)}`;
}
/** What a yes is for: exactly this person, these words, this app and this time. Whatever is changed in one of them needs a new one. */
const seal = (t) => JSON.stringify([t.kind, t.to, t.address, t.by, t.subject, t.words, t.do, t.rule]);
module.exports = { HOW, meant, readPlan, deedOf, theirs, facts, deedIn, inShort, seal, SENDS, KINDS, TIME, short };
