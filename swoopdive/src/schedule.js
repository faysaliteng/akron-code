'use strict';
/**
 * When is something due? The dates of the plans that SwoopDive keeps for the user, worked out here and never by an AI.
 *   make     what the AI took from the user's words ("fri next week", "18:30", every "2 weeks") becomes a rule, or a question when it is not clear, contradicts itself or lies in the past
 *   next     the next time of such a rule after a moment, right across a change to summer time and back, short months and leap years
 *   told     the same for the user, in their own language, with weekday, date, time and zone
 * A rule goes by the clock on the wall: "every day at 8" is 8 o'clock on every day, however long that day is. Only "in 40 minutes" and "every 20 minutes" count
 * minutes. Every time has a key, the time on the wall; a plan that was done for a key is never done for it again, whatever happens to the clock.
 */
const DAY = 86400000; const MIN = 60000; const FAR = 3700; // days that are looked at for the next time: 29 February can be eight years away
const two = (n) => String(n).padStart(2, '0'); const WD = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const FULL = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']; const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const NTH = { first: 1, '1st': 1, second: 2, '2nd': 2, third: 3, '3rd': 3, fourth: 4, '4th': 4, last: -1 };

// Days, as numbers: no clock and no zone in them.
const dayNo = (y, m, d) => Math.round(Date.UTC(y, m - 1, d) / DAY); const ymd = (n) => { const t = new Date(n * DAY); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };
const weekday = (n) => ((((n + 3) % 7) + 7) % 7) + 1; const week = (n) => Math.floor((n + 3) / 7); const length = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const iso = (n) => { const { y, m, d } = ymd(n); return `${y}-${two(m)}-${two(d)}`; };
/** "2026-02-29" is no day. null then. */
const day = (t) => { const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(String(t || '').trim()); if (!m) return null; const [y, mo, d] = m.slice(1).map(Number); return mo >= 1 && mo <= 12 && d >= 1 && d <= length(y, mo) ? dayNo(y, mo, d) : null; };
const minutes = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '').trim()); return m && +m[2] < 60 && (+m[1] < 24 || (+m[1] === 24 && +m[2] === 0)) ? +m[1] * 60 + +m[2] : null; };
const clock = (n) => `${two(Math.floor(n / 60))}:${two(n % 60)}`;

// The clock on the wall of a zone.
const made = new Map();
const wallOf = (zone) => { let f = made.get(zone); if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); made.set(zone, f); } return f; };
function wall(at, zone) { const p = {}; for (const x of wallOf(zone).formatToParts(new Date(at))) p[x.type] = Number(x.value); return { n: dayNo(p.year, p.month, p.day), min: p.hour * 60 + p.minute, s: p.second }; }
const offset = (at, zone) => { const w = wall(at, zone); return w.n * DAY + w.min * MIN + w.s * 1000 - Math.floor(at / 1000) * 1000; };
const isZone = (z) => { try { wallOf(z); return /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+)*$/.test(z); } catch (_) { return false; } };
/**
 * The moment at which the wall shows this day and minute. In the night in which the clocks go forward some times do not exist: such a one is as much later as the clocks were moved
 * (half past two becomes half past three), `gap`. In the night in which they go back an hour comes twice: the first one counts, unless `second`; `twice` says so.
 */
function moment(n, min, zone, second = false) {
  const want = n * DAY + min * MIN; const all = [...new Set([offset(want - DAY, zone), offset(want + DAY, zone)])]; const good = all.map((o) => want - o).filter((t) => t + offset(t, zone) === want).sort((a, b) => a - b);
  if (!good.length) return { at: want - offset(want - DAY, zone), gap: true }; return { at: good[second && good.length > 1 ? 1 : 0], ...(good.length > 1 ? { twice: good } : {}) };
}

/** Does the rule name this day? */
function names(r, n) {
  if (r.off && r.off.includes(iso(n))) return false; const from = day(r.from); if (n < from || (r.until && n > day(r.until.slice(0, 10)))) return false; const { y, m, d } = ymd(n); const end = length(y, m);
  if (r.kind === 'day') return (n - from) % r.n === 0; if (r.kind === 'minutes') return !r.days || r.days.includes(weekday(n)); if (r.kind === 'week') return r.days.includes(weekday(n)) && (week(n) - week(from)) % r.n === 0;
  if (r.kind === 'month') { const a = ymd(from); if ((y * 12 + m - a.y * 12 - a.m) % r.n) return false; return r.dates.some((x) => (x.last ? d === end : x.nth ? weekday(n) === x.wd && (x.nth > 0 ? Math.ceil(d / 7) === x.nth : d + 7 > end) : d === x.d || (r.short === 'last' && x.d > end && d === end))); }
  if (r.kind === 'year') { if ((y - ymd(from).y) % r.n) return false; return r.dates.some((x) => x.m === m && (x.d === d || (r.short === 'last' && x.d > end && d === end))); } return false;
}
const timesOf = (r) => (r.kind === 'minutes' ? r.times || (r.times = Array.from({ length: Math.floor((r.b - r.a) / r.n) + 1 }, (_, i) => r.a + i * r.n)) : r.times);
const absolute = (r) => r.kind === 'moment' || (r.kind === 'minutes' && r.a == null);
/** What the wall shows now, as a key of this rule. Every key after it is still to come. */
const keyOf = (r, at, zone) => { if (absolute(r)) return new Date(at).toISOString().slice(0, 19); const w = wall(at, r.zone || zone); return `${iso(w.n)}T${clock(w.min)}`; };
/** The next time after the key `after` (or from the beginning), as { key, at, gap?, twice? }, or null when there is none any more. `zone`: the one of this computer; a rule that names a zone of its own goes by that. */
function next(r, after, zone) {
  if (r.kind === 'moment') { const key = keyOf(r, r.at, zone); return !after || key > after ? { key, at: r.at } : null; } const z = r.zone || zone;
  if (r.kind === 'once') { const key = `${r.date}T${clock(r.time)}`; return !after || key > after ? { key, ...moment(day(r.date), r.time, z, r.second) } : null; }
  if (absolute(r)) { const step = r.n * MIN; const from = after ? Date.parse(`${after}Z`) : -Infinity; let k = Math.max(0, Math.floor((from - r.at) / step)); for (; ; k++) { const at = r.at + k * step; const key = keyOf(r, at, zone); if (after && key <= after) continue; if ((r.end && key > r.end) || (r.until && at > moment(day(r.until.slice(0, 10)), r.until.length > 10 ? minutes(r.until.slice(11)) : 1439, z).at + 59999)) return null; if (r.off && r.off.includes(iso(wall(at, z).n))) continue; return { key, at }; } }
  const first = Math.max(day(r.from), after ? day(after.slice(0, 10)) - 1 : -Infinity); const list = timesOf(r);
  for (let n = first; n < first + FAR; n++) {
    if (r.until && n > day(r.until.slice(0, 10))) return null; if (!names(r, n)) continue;
    for (const min of list) {
      const key = `${iso(n)}T${clock(min)}`; if ((after && key <= after) || (r.start && key < r.start)) continue; if ((r.end && key > r.end) || (r.until && r.until.length > 10 && key > r.until)) return null; const m = moment(n, min, z);
      if (m.gap) { const w = wall(m.at, z); if (names(r, w.n) && list.includes(w.min)) continue; } // it would fall on the next one, and both would be done at once
      return { key, ...m };
    }
  }
  return null;
}
/** A plan that comes again, without one day: "not tomorrow". The day as it was said → { ok, rule, day } or a question. */
function without(r, text, { now, zone }) {
  if (r.kind === 'once' || r.kind === 'moment') return no('that plan comes only once; it can be deleted or changed'); const z = r.zone || zone; const w = wall(now, z);
  const comes = (n) => { let x = next(r, absolute(r) ? new Date(moment(n, 0, z).at - 1000).toISOString().slice(0, 19) : `${iso(n - 1)}T24:00`, zone); while (x && x.at <= now) x = next(r, x.key, zone); return !!x && wall(x.at, z).n === n; };
  const d = dayOf(text, w, comes); if (!('n' in d)) return d; if (!comes(d.n)) return no('that plan does not come on that day', `On ${long(d.n)} it does not come. Which day do they mean?`);
  return { ok: true, day: d.n, rule: { ...r, off: [...(r.off || []).filter((t) => day(t) >= w.n), iso(d.n)].sort() } };
}
/** The next few of them. */
function some(r, after, zone, most = 3) { const out = []; for (let k = after; out.length < most;) { const x = next(r, k, zone); if (!x) break; out.push(x); k = x.key; } return out; }

// From the user's words to a rule.
const no = (why, ask = '') => ({ ok: false, why, ...(ask ? { ask } : {}) }); const long = (n) => { const { y, m, d } = ymd(n); return `${FULL[weekday(n) - 1]}, ${d} ${MONTHS[m - 1]} ${y}`; };
const wdOf = (t) => { const i = WD.indexOf(String(t || '').trim().toLowerCase().slice(0, 3)); return i >= 0 && FULL[i].toLowerCase().startsWith(String(t).trim().toLowerCase().replace(/\.$/, '')) ? i + 1 : 0; };
/** A day as it was said → { n } or a question. `ahead(n)`: is the time on that day still to come? */
function dayOf(text, now, ahead) {
  const t = String(text == null ? '' : text).trim().toLowerCase().replace(/\s+/g, ' '); const today = now.n; let m;
  if (t === 'today' || t === 'tonight' || t === '+0') return { n: today };
  if (t === 'tomorrow' || t === '+1') return now.min < 240 && t === 'tomorrow' ? no('it is after midnight', `It is ${clock(now.min)} at night, so “tomorrow” can be ${long(today)}, after the night, or ${long(today + 1)}. Which one do they mean?`) : { n: today + 1 };
  if ((m = /^\+(\d{1,4})(?: days?)?$/.exec(t))) return { n: today + +m[1] };
  if ((m = /^(?:(this|next) )?([a-z]+)(?: (this week|next week|\+(\d{1,2}) weeks?))?$/.exec(t)) && wdOf(m[2])) {
    const w = wdOf(m[2]); const monday = today - weekday(today) + 1; const coming = today + (((w - weekday(today) + 7) % 7) || 7); const in1 = (k) => monday + 7 * k + w - 1;
    if (m[3] === 'next week' || m[4]) return { n: in1(m[4] ? +m[4] : 1) };
    if (m[1] === 'this' || m[3] === 'this week') return in1(0) >= today ? { n: in1(0) } : no('that day is over', `${long(in1(0))} is over already. Do they mean ${long(coming)}?`);
    if (m[1] === 'next') return coming === in1(1) ? { n: coming } : no('“next” can be two days', `“Next ${FULL[w - 1]}” can be ${long(coming)} or ${long(in1(1))}. Which one do they mean?`);
    return w === weekday(today) && ahead(today) ? no('today is that weekday', `Today is a ${FULL[w - 1]}. Do they mean today, ${long(today)}, or ${long(today + 7)}?`) : { n: coming };
  }
  if ((m = /^(\d{1,2})$/.exec(t)) && +m[1] >= 1 && +m[1] <= 31) { const a = ymd(today); for (let i = 0; i < 14; i++) { const y = a.y + Math.floor((a.m - 1 + i) / 12); const mo = ((a.m - 1 + i) % 12) + 1; if (+m[1] > length(y, mo)) continue; const n = dayNo(y, mo, +m[1]); if (n > today || (n === today && ahead(n))) return { n }; } }
  if ((m = /^(\d{1,2})-(\d{1,2})$/.exec(t))) {
    const mo = +m[1]; const d = +m[2]; if (mo < 1 || mo > 12 || d < 1 || d > length(2024, mo)) return no('there is no such day', `There is no day ${d} in month ${mo}. Which date do they mean?`); const y = ymd(today).y; let k = y; while (d > length(k, mo) || dayNo(k, mo, d) < today || (dayNo(k, mo, d) === today && !ahead(today))) k++; const n = dayNo(k, mo, d);
    if (mo === 2 && d === 29 && k > y + 1) return no('29 February comes only in leap years', `The next 29 February is ${long(n)}. Do they mean that one, or another day?`); const was = d <= length(k - 1, mo) ? dayNo(k - 1, mo, d) : -1; return was >= 0 && today - was < 60 ? no('that day was only just', `${long(was)} is over. Do they mean ${long(n)}?`) : { n };
  }
  if ((m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t))) { const n = day(t); return n === null ? no('there is no such day', +m[2] === 2 && +m[3] === 29 ? `${m[1]} is no leap year, so it has no 29 February. Which day do they mean?` : `${MONTHS[+m[2] - 1] || `Month ${m[2]}`} ${m[1]} has no day ${+m[3]}. Which day do they mean?`) : { n }; }
  return no(t ? `the day “${t}” cannot be read` : 'no day');
}
/** Words around an hour that say nothing about morning or evening, in the languages whose clocks run to twelve. What else stands there does. */
const WORDS = (r) => new RegExp(r.source.normalize('NFKC'), r.flags); const BARE = WORDS(/(?<![\p{L}\p{M}])(?:at|by|around|about|from|on|o['’]?\s?clock|every|each|and|the|day|daily|today|tomorrow|next|this|week|month|year|mon|tues?|wednes|thurs?|fri|satur|sun|(?:mon|tues|wednes|thurs|fri|satur|sun)days?|sharp|exactly|half|quarter|past|to|please|a|las?|el|los|todos|días|cada|mañana|hoy|बजे|को|हर|रोज़?|रोज|दिन|कल|आज|परसों|ठीक|साढ़े|सवा|पौने|और|baje|ko|har|roz|din|kal|aaj|টায়|টা|টার|সময়|প্রতিদিন|প্রতি|দিন|রোজ|কাল|আগামীকাল|আজ|ঠিক|সাড়ে|সোয়া|পৌনে|بجے|کو|ہر|روز|دن|کل|آج|الساعة|في|كل|يوم|غدا|غدًا|اليوم|عند|و|والنصف|النصف|والربع|الربع|إلا|ربع|ربعا|بعد|ساڑھے|سوا|پونے|پرسوں|시|반|에|매일|내일|모레|오늘|y|media|cuarto|menos|টো|টোয়|টে|টেয়|পরশু)(?![\p{L}\p{M}])/giu);
/** Weekdays and months in these languages say nothing about it either. */
let names12 = null; const NAMES = () => {
  if (names12) return names12; const all = new Set(); const put = (l, o, d) => all.add(new Intl.DateTimeFormat(l, { ...o, timeZone: 'UTC' }).format(new Date(Date.UTC(2026, d[0], d[1]))).normalize('NFKC').replace(/[^\p{L}\p{M} ]/gu, '').trim());
  for (const l of ['en', 'es', 'hi', 'bn', 'ur', 'ar', 'ko']) { for (let i = 0; i < 7; i++) put(l, { weekday: 'long' }, [0, 1 + i]); for (let i = 0; i < 12; i++) put(l, { month: 'long' }, [i, 1]); }
  names12 = new RegExp(`(?<![\\p{L}\\p{M}])(?:${[...all].filter(Boolean).sort((a, b) => b.length - a.length).join('|')})(?![\\p{L}\\p{M}])`, 'giu'); return names12;
};
/** The hours as words, in the same languages: "at eleven" is as open as "at 11". The longer word stands first. */
const HOURS = [
  /\b(?:(one)|(two)|(three)|(four)|(five)|(six)|(seven)|(eight)|(nine)|(ten)|(eleven)|(twelve))\b/giu, /(?<!\p{L})(?:(una)|(dos)|(tres)|(cuatro)|(cinco)|(seis)|(siete)|(ocho)|(nueve)|(diez)|(once)|(doce))(?!\p{L})/giu,
  /(?<![\p{L}\p{M}])(?:(एक|डेढ़)|(दो|ढाई)|(तीन)|(चार)|(पाँच|पांच)|(छह|छः|छे|छ)|(सात)|(आठ)|(नौ)|(दस)|(ग्यारह)|(बारह))(?![\p{L}\p{M}])/gu, /(?<![\p{L}\p{M}])(?:(এক|দেড়)|(দুই|দু|আড়াই)|(তিন)|(চার)|(পাঁচ)|(ছয়|ছ)|(সাত)|(আট)|(নয়|ন)|(দশ)|(এগারো|এগার)|(বারো|বার))(?=\s?(?:টা|টো|টে))/gu,
  /(?<![\p{L}\p{M}])(?:(ایک|ڈیڑھ)|(دو|ڈھائی)|(تین)|(چار)|(پانچ)|(چھ|چھے)|(سات)|(آٹھ)|(نو)|(دس)|(گیارہ)|(بارہ))(?![\p{L}\p{M}])/gu, /(?:(الواحدة)|(الثانية(?!\s+عشرة?))|(الثالثة)|(الرابعة)|(الخامسة)|(السادسة)|(السابعة)|(الثامنة)|(التاسعة)|(العاشرة)|(الحادية\s+عشرة?)|(الثانية\s+عشرة?))/gu,
  /(?<!\p{L})(?:(한)|(두)|(세)|(네)|(다섯)|(여섯)|(일곱)|(여덟)|(아홉)|(열)|(열한)|(열두))(?=\s?시)/gu,
].map(WORDS);
/** Did the user say only "at 8", in a language in which that is morning or evening? */
function half(said, times, twelve) {
  let t = String(said || '').normalize('NFKC').replace(/\p{Nd}/gu, (c) => { const n = c.codePointAt(0); let v = 0; while (v < 9 && /\p{Nd}/u.test(String.fromCodePoint(n - v - 1))) v++; return String(v); }); for (const r of twelve ? HOURS : []) t = t.replace(r, (m, ...g) => String(g.slice(0, 12).findIndex(Boolean) + 1));
  if (!twelve || !times.length || !times.every((x) => /\d/.test(t) && [Math.floor(x / 60) % 24, (Math.floor(x / 60) + 12) % 24, ...(x % 60 > 30 ? [(Math.floor(x / 60) % 12) + 1] : [])].some((h) => new RegExp(`(?<!\\d)${h}(?!\\d)`).test(t)))) return false; if (/(?<![\d:.])0\d(?::|\b)|(?<!\d)(?:1[3-9]|2[0-4])(?:[:.]\d\d)?(?!\d)/.test(t)) return false; return !/[\p{L}\p{M}]/u.test(t.replace(NAMES(), ' ').replace(BARE, ' ').replace(BARE, ' '));
}
const list = (x) => (x == null || x === '' ? [] : Array.isArray(x) ? x : String(x).split(/\s*,\s*/));
/** "9:05", "09.05" and "9" as they come. */
const timeOf = (t) => { const s = String(t == null ? '' : t).trim(); const m = /^(\d{1,2})(?:[:.h](\d{2}))?$/.exec(s); return m ? minutes(`${m[1]}:${m[2] || '00'}`) : null; };
const UNIT = [[/^(?:m|mins?|minutes?)$/, 1], [/^(?:h|hrs?|hours?)$/, 60], [/^days?$/, 1440], [/^weeks?$/, 10080]];
const span = (t) => { const all = [...String(t || '').toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*([a-z]+)/g)]; let n = 0; for (const [, x, u] of all) { const k = UNIT.find(([e]) => e.test(u)); if (!k) return null; n += x * k[1]; } return all.length && n > 0 ? n : null; };

/**
 * What the AI took from the user's words → { ok: true, rule } or { ok: false, why, ask? }: `ask` is what is to be asked, in English and for the AI to say in the user's language.
 * @param {object} x      { in, day, at, weekday, every, on, between, from, until, times, zone, short, second, said, clear }
 * @param {object} o      { now, zone, twelve: does the language of the user count the hours to twelve? }
 */
function make(x = {}, { now, zone, twelve = false } = {}) {
  const z = x.zone ? String(x.zone).trim() : ''; if (z && !isZone(z)) return no(`“${z}” is no time zone; write it like Asia/Tokyo`); const own = z && z !== zone ? { zone: z } : {}; const w = wall(now, z || zone); const nowKey = `${iso(w.n)}T${clock(w.min)}`;
  const times = list(x.at).map(timeOf); if (times.includes(null)) return no(`the time “${list(x.at).join(', ')}” cannot be read; write it like 18:30`); times.sort((a, b) => a - b); const uniq = [...new Set(times)]; const ahead = (n) => uniq.some((t) => n > w.n || t > w.min);
  if (uniq.length && !x.clear && half(x.said, uniq, twelve) && !(!x.every && /^(?:|today)$/i.test(String(x.day || '')) && uniq.length === 1 && [uniq[0] % 720, (uniq[0] % 720) + 720].filter((t) => t > w.min).length === 1 && uniq[0] > w.min)) { const h = uniq[0] % 720; const l = `${Math.floor(h / 60) || 12}:${two(h % 60)}`; return no('morning or evening was not said', `Is that ${l} in the morning or ${l} in the evening${h < 60 ? ' (noon or midnight)' : ''}?`); }
  if (x.in && !x.every) { const n = span(x.in); if (n === null) return no(`“${x.in}” cannot be read; write it like 40 min or 3 hours`); if (n % 1440 === 0 && !/min|hour|\bh\b/i.test(x.in)) { if (!uniq.length) return no('no time was said', 'At what time of that day?'); return make({ ...x, in: '', day: `+${n / 1440}` }, { now, zone, twelve }); } if (uniq.length) return no('“in” and “at” do not go together; write one of them'); return n > 1440 * 366 * 10 ? no('that is more than ten years away') : { ok: true, rule: { kind: 'moment', at: now + Math.round(n * MIN) } }; }
  if (!x.every) {
    if (x.on || x.between || x.until || x.times) return no('“on”, “between”, “until” and “times” belong to something that comes again; write “every” as well'); if (!uniq.length) return no('no time was said', 'At what time?'); if (uniq.length > 1) return no('several times on one day are several plans; write a plan line for each');
    const min = uniq[0]; const d = x.day == null || x.day === '' ? { n: min > w.min ? w.n : w.n + 1 } : dayOf(x.day, w, ahead); if (!('n' in d)) return d; const bad = wrong(x, d.n); if (bad) return bad; const date = iso(d.n); if (d.n > w.n + 3660) return no('that is more than ten years away', `${long(d.n)} is more than ten years away. Which date do they mean?`);
    const m = moment(d.n, min, z || zone, /^(?:second|2)/i.test(String(x.second || ''))); if (m.at <= now) return no('that has passed', `${clock(min)} on ${long(d.n)} has passed: it is ${long(w.n)}, ${clock(w.min)} now. Which day or time do they mean?`);
    if (m.gap) { const s = wall(m.at, z || zone); return no('that time does not exist', `${clock(min)} does not exist on ${long(d.n)}: in that night the clocks go forward. Do they mean ${clock(s.min)}, or another time?`); } if (m.twice && !x.second) return no('that time comes twice', `${clock(min)} comes twice on ${long(d.n)}, because the clocks go back in that night. Do they mean the first or the second one? (Then write "second":"first" or "second":"second".)`);
    return { ok: true, rule: { kind: 'once', date, time: min, ...(m.twice && /^(?:second|2)/i.test(String(x.second)) ? { second: true } : {}), ...own } };
  }
  const e = /^(?:every )?(?:(\d+|other) )?([a-z]+)$/.exec(String(x.every).trim().toLowerCase().replace(/^(\d+)(?=[a-z])/, '$1 ')); let n = e ? (e[1] === 'other' ? 2 : e[1] ? +e[1] : 1) : 0; let unit = e ? e[2].replace(/s$/, '') : ''; let on = list(x.on).map((t) => String(t).trim().toLowerCase()); if (!n || n > 1000) return no(`“${x.every}” cannot be read; write it like day, 2 weeks, month, 20 min or 3 hours`);
  if (unit === 'weekday' || unit === 'workday') { unit = 'week'; on = WD.slice(0, 5); } if (unit === 'weekend') { unit = 'week'; on = ['sat', 'sun']; } if (wdOf(unit)) { on = [WD[wdOf(unit) - 1]]; unit = 'week'; }
  // From when, and until when.
  const from = x.from || x.day ? dayOf(x.from || x.day, w, ahead) : { n: w.n }; if (!('n' in from)) return from; let until = ''; if (x.until) { const u = /^(\S.*?)[ T](\d{1,2}:\d{2})$/.exec(String(x.until).trim()); const d = dayOf(u ? u[1] : x.until, { ...w, n: w.n }, () => true); if (!('n' in d)) return d; until = `${iso(d.n)}${u ? `T${clock(minutes(u[2]) || 0)}` : ''}`; if (d.n < from.n) return no('it would end before it begins', `It would end on ${long(d.n)}, before it begins on ${long(from.n)}. Until when should it go on?`); }
  const count = x.times == null || x.times === '' ? 0 : Number(x.times); if (!Number.isInteger(count) || count < 0 || count > 10000) return no(`“${x.times}” is no number of times`); if (count && until) return no('it ends on a day or after so many times, not both', 'Should it end on that day, or after that many times?');
  let r = null; const ms = UNIT.slice(0, 2).find(([k]) => k.test(unit));
  if (ms) {
    n *= ms[1]; const days = [...new Set(on.map(wdOf))].sort(); if (days.includes(0)) return no(`“${on.join(', ')}” are no weekdays; write them like mon, thu`); if (!Number.isInteger(n) || n < 1) return no('at least a minute lies between two times'); const b = /^\s*(\d{1,2}(?::\d{2})?)\s*(?:-|–|to|and)\s*(\d{1,2}(?::\d{2})?)\s*$/.exec(String(x.between || '')); if (x.between && !b) return no(`“${x.between}” cannot be read; write it like 09:00-17:00`);
    if (b || days.length) { const a = b ? timeOf(b[1]) : 0; const z1 = b ? timeOf(b[2]) : 1439; if (a === null || z1 === null) return no(`“${x.between}” cannot be read; write it like 09:00-17:00`); if (z1 <= a) return no('it would end before it begins', `From ${clock(a)} until ${clock(z1)} goes over midnight. Which hours of the day do they mean?`); r = { kind: 'minutes', n, a, b: z1, ...(days.length ? { days } : {}), from: iso(from.n) }; } else {
      const first = uniq.length ? moment(from.n, uniq[0], z || zone).at : from.n > w.n ? moment(from.n, 0, z || zone).at : now + n * MIN; if (uniq.length > 1) return no('one “at” is enough: the time of the first one'); let at = first; if (at <= now) at += Math.ceil((now + 1 - at) / (n * MIN)) * n * MIN; r = { kind: 'minutes', n, at, from: iso(from.n) };
    }
  } else {
    if (!uniq.length) return no('no time was said', 'At what time?'); const base = { n, times: uniq, from: iso(from.n) };
    if (unit === 'day') { if (on.length) { const days = [...new Set(on.map(wdOf))].sort(); if (days.includes(0) || n > 1) return no('chosen weekdays are "every":"week" with "on"'); r = { ...base, kind: 'week', n: 1, days }; } else r = { ...base, kind: 'day' }; } else if (unit === 'week') {
      const days = [...new Set(on.map(wdOf))].sort(); if (days.includes(0)) return no(`“${on.join(', ')}” are no weekdays; write them like mon, thu`); if (!days.length && !(x.from || x.day)) return no('no weekday was said', 'On which day of the week?'); r = { ...base, kind: 'week', days: days.length ? days : [weekday(from.n)] };
    } else if (unit === 'month') {
      const dates = []; for (const t of on) { const k = /^(\w+) ([a-z]+)$/.exec(t); const d = Number(t.replace(/(?:st|nd|rd|th|\.)$/, '')); if (/^last(?: day)?$/.test(t)) dates.push({ last: true }); else if (k && NTH[k[1]] && wdOf(k[2])) dates.push({ nth: NTH[k[1]], wd: wdOf(k[2]) }); else if (Number.isInteger(d) && d >= 1 && d <= 31) dates.push({ d }); else return no(`“${t}” is no day of a month; write it like 15, last or first mon`); }
      if (!dates.length) { if (!(x.from || x.day)) return no('no day of the month was said', 'On which day of the month?'); dates.push({ d: ymd(from.n).d }); } const big = Math.max(0, ...dates.map((d) => d.d || 0)); const short = /^(last|skip)$/i.exec(String(x.short || '')); if (big > 28 && !short) return no('not every month has that day', `Not every month has a day ${big}. In a shorter month, on its last day, or not at all? (Then write "short":"last" or "short":"skip".)`); r = { ...base, kind: 'month', dates, ...(big > 28 ? { short: short[1].toLowerCase() } : {}) };
    } else if (unit === 'year') {
      const dates = []; for (const t of on.length ? on : x.from || x.day ? [iso(from.n).slice(5)] : []) { const k = /^(?:\d{4}-)?(\d{1,2})-(\d{1,2})$/.exec(t); if (!k || +k[1] < 1 || +k[1] > 12 || +k[2] < 1 || +k[2] > length(2024, +k[1])) return no(`“${t}” is no day of a year; write it like 05-14`); dates.push({ m: +k[1], d: +k[2] }); } if (!dates.length) return no('no date was said', 'On which date?');
      const leap = dates.some((d) => d.m === 2 && d.d === 29); const short = /^(last|skip)$/i.exec(String(x.short || '')); if (leap && !short) return no('29 February comes only in leap years', 'In years without a 29 February, on the 28th, or not at all? (Then write "short":"last" or "short":"skip".)'); r = { ...base, kind: 'year', dates, ...(leap ? { short: short[1].toLowerCase() } : {}) };
    } else return no(`“${x.every}” cannot be read; write it like day, 2 weeks, month, 20 min or 3 hours`);
    if (n > 1 && !(x.from || x.day)) { const free = { ...r, n: 1 }; const a = next(free, nowKey, z || zone); if (a) r.from = a.key.slice(0, 10); } // every second week begins with the next such day
  }
  if (until) r.until = until; Object.assign(r, own); if (!absolute(r) && r.from <= iso(w.n)) r.start = `${iso(w.n)}T${clock(w.min + 1 > 1439 ? 1439 : w.min + 1)}`; if (r.start && w.min === 1439) delete r.start;
  const start = absolute(r) ? new Date(now).toISOString().slice(0, 19) : nowKey; let a = next(r, start, zone); if (!a) return no('it would never be due', `Until ${long(day((until || iso(w.n)).slice(0, 10)))} there is no such day. Which days do they mean?`);
  if (count) { let k = start; for (let i = 0; i < count; i++) { a = next(r, k, zone); if (!a) break; k = a.key; } r.end = k; } return { ok: true, rule: r };
}
/** A date and a weekday that do not go together. */
function wrong(x, n) { const w = x.weekday ? wdOf(x.weekday) : 0; if (x.weekday && !w) return no(`“${x.weekday}” is no weekday; write it like fri`); return w && w !== weekday(n) ? no('date and weekday do not go together', `${long(n)} is a ${FULL[weekday(n) - 1]}, not a ${FULL[w - 1]}. Which of the two is right?`) : null; }

// For people.
/** A language as Intl reads it. macOS tells English with the habits of Poland as "en-US@rg=plzzzz": that is en-PL, with its clock and the order of its dates. */
const tag = (l) => { const t = String(l || '').trim().replace(/_/g, '-'); const base = t.split(/[@.]/)[0]; const own = /[@;]rg=([a-z]{2})zzzz/i.exec(t); try { return Intl.getCanonicalLocales(own ? `${base.split('-').filter((p, k) => !k || p.length === 4).join('-')}-${own[1].toUpperCase()}` : base)[0] || 'en'; } catch (_) { return 'en'; } };
const localeOf = (lang, system = 'en') => { const l = String(lang || '').trim(); const own = tag(system); return !l || own.toLowerCase().split('-')[0] === l.toLowerCase() ? own : tag(l); };
/** Does this language count the hours to twelve? */
const twelve = (locale) => { try { return /h1[12]/.test(new Intl.DateTimeFormat(locale, { hour: 'numeric' }).resolvedOptions().hourCycle); } catch (_) { return false; } };
const city = (z) => String(z).split('/').pop().replace(/_/g, ' ');
/** A moment as weekday, date and time in the words of the language; with the zone when it is another one than that of this computer. */
function say(at, { locale = 'en', zone, own = '', short = false } = {}) {
  const f = (z, o) => { const t = new Intl.DateTimeFormat(locale, { timeZone: z, ...o }).format(new Date(at)); return /[ap]m/i.test(t) ? t.replace(/ बजे/, '') : t; }; const time = { hour: 'numeric', minute: '2-digit' }; const d = short ? { weekday: 'short', day: 'numeric', month: 'short' } : { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
  const z = own || zone; return `${f(z, { ...d, ...time })}${own && own !== zone ? ` (${city(own)}) = ${f(zone, { ...(wall(at, own).n === wall(at, zone).n ? {} : { weekday: 'short', day: 'numeric', month: 'short' }), ...time })} (${city(zone)})` : ''}`;
}
const and = (l) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`); const th = (n) => `${n}${n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`; const nice = (t) => { const n = day(t.slice(0, 10)); const { y, m, d } = ymd(n); return `${d} ${MONTHS[m - 1]} ${y}${t.length > 10 ? `, ${t.slice(11)}` : ''}`; };
/** The rule in plain English, for the page and for the AI. */
function plain(r, zone) {
  const z = r.zone ? ` (${city(r.zone)} time)` : ''; if (r.kind === 'moment') return `once, ${say(r.at, { locale: 'en-GB', zone })}`; if (r.kind === 'once') return `once, ${long(day(r.date))}, ${clock(r.time)}${r.second ? ' (the second one of that night)' : ''}${z}`; const each = (u) => (r.n === 1 ? `every ${u}` : `every ${r.n} ${u}s`); const at = () => ` at ${and(r.times.map(clock))}`;
  const s = r.kind === 'day' ? each('day') + at() : r.kind === 'week' ? (r.n === 1 ? (r.days.length === 7 ? 'every day' : r.days.join() === '1,2,3,4,5' ? 'Monday to Friday' : `every ${and(r.days.map((d) => FULL[d - 1]))}`) : `every ${r.n} weeks on ${and(r.days.map((d) => FULL[d - 1]))}`) + at() : r.kind === 'month' ? `${each('month')} on the ${and(r.dates.map((d) => (d.last ? 'last day' : d.nth ? `${d.nth < 0 ? 'last' : th(d.nth)} ${FULL[d.wd - 1]}` : th(d.d))))}${r.short ? (r.short === 'last' ? ', in shorter months on the last day,' : ', not in shorter months,') : ''}${at()}`
    : r.kind === 'year' ? `${each('year')} on ${and(r.dates.map((d) => `${d.d} ${MONTHS[d.m - 1]}`))}${r.short ? (r.short === 'last' ? ', in other years on the 28th,' : ', in leap years only,') : ''}${at()}` : `every ${r.n % 60 ? `${r.n} ${r.n === 1 ? 'minute' : 'minutes'}` : r.n === 60 ? 'hour' : `${r.n / 60} hours`}${r.a != null && !(r.a === 0 && r.b === 1439) ? ` from ${clock(r.a)} to ${clock(r.b)}` : ''}${r.days ? `, ${r.days.join() === '1,2,3,4,5' ? 'Monday to Friday' : and(r.days.map((d) => FULL[d - 1]))}` : ''}`;
  return `${s.replace(/^every 1 /, 'every ')}${z}${r.off && r.off.length ? `, not on ${and(r.off.map(nice))}` : ''}${r.until ? `, until ${nice(r.until)}` : r.end ? `, for the last time on ${absolute(r) ? say(Date.parse(`${r.end}Z`), { locale: 'en-GB', zone }) : nice(r.end)}` : ''}`;
}
/** When something that comes again comes for the last time, or 0. */
function lastOf(r, zone) { const end = r.end || (r.until && (r.until.length > 10 ? r.until : `${r.until}T${clock(r.times && r.times.length ? r.times[r.times.length - 1] : 1439)}`)); if (!end) return 0; if (absolute(r) && r.end) return Date.parse(`${r.end}Z`); return moment(day(end.slice(0, 10)), minutes(end.slice(11, 16)), r.zone || zone).at; }
/** For the AI: what day and what time it is here. */
function present(now, zone, locale = 'en') {
  const w = wall(now, zone); const o = Math.round(offset(now, zone) / MIN); const p = new Intl.DateTimeFormat(tag(locale), { day: 'numeric', month: 'numeric', year: 'numeric' }).formatToParts(new Date(Date.UTC(2026, 10, 23))).map((x) => x.type).filter((t) => t === 'day' || t === 'month');
  return `It is ${long(w.n)}, ${clock(w.min)} now, in ${zone} (UTC${o < 0 ? '-' : '+'}${two(Math.floor(Math.abs(o) / 60))}:${two(Math.abs(o) % 60)}). In a date of numbers the ${p[0] === 'day' ? 'day' : 'month'} stands first here.`;
}
module.exports = { make, next, some, without, lastOf, keyOf, wall, moment, say, plain, present, localeOf, tag, twelve, isZone, absolute, city, half, day, iso, clock, minutes, weekday, FULL, WD, MONTHS };
