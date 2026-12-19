// Locale-aware pieces for the chat's numbers and message times (round 21, group r3, finding 13).
// English output is kept exactly as before (tests and the one-line footer rely on it); every other
// UI language gets Intl's own digits, decimal mark, month names and "today" / "5 minutes ago".
// Each function takes the locale, so it stays pure and testable; appHelpers passes appLocale().

export const isEnglishLocale = (locale) => /^en(-|$)/i.test(String(locale || ''));

function safe(make, fallback) {
  try { return make(); } catch (_) { return fallback(); }
}

/** v with exactly `digits` decimals: "1.5" in English, "1,5" in German. */
export function fmtFixed(v, digits, locale) {
  const n = Number(v) || 0;
  if (isEnglishLocale(locale)) return n.toFixed(digits);
  return safe(() => new Intl.NumberFormat(locale, { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(n), () => n.toFixed(digits));
}

/** A whole number with the locale's grouping: "12,345" (en), "12.345" (de). */
export function fmtWhole(v, locale) {
  const n = Math.round(Number(v) || 0);
  return safe(() => new Intl.NumberFormat(locale || 'en-US').format(n), () => String(n));
}

/** "4s" / "2m 5s" in English; the locale's own short units elsewhere ("2 Min., 5 s"). */
export function fmtElapsedFor(ms, locale) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  const m = Math.floor(s / 60);
  if (isEnglishLocale(locale)) return s < 60 ? s + 's' : m + 'm ' + (s % 60) + 's';
  return safe(() => {
    const unit = (u, n) => new Intl.NumberFormat(locale, { style: 'unit', unit: u, unitDisplay: 'narrow' }).format(n);
    return s < 60 ? unit('second', s) : unit('minute', m) + ' ' + unit('second', s % 60);
  }, () => (s < 60 ? s + 's' : m + 'm ' + (s % 60) + 's'));
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const pad2 = (n) => String(n).padStart(2, '0');

function upperFirst(s, locale) {
  const str = String(s || '');
  return safe(() => str.charAt(0).toLocaleUpperCase(locale) + str.slice(1), () => str);
}

/**
 * A message's time as parts: { day, time, near }. `near` marks a day part a narrow chat may drop
 * ("Today", "5m ago"), since the time alone still says when. null for a missing or bad time.
 */
export function messageTimestampParts(ts, format, locale, nowDate) {
  const num = Number(ts);
  if (!Number.isFinite(num) || num <= 0) return null;
  const d = new Date(num);
  if (Number.isNaN(d.getTime())) return null;
  const now = nowDate instanceof Date ? nowDate : new Date();
  const mode = format === 'short' || !format ? 'date-time' : format;
  const hh = d.getHours();
  const mm = pad2(d.getMinutes());
  const yr = d.getFullYear();
  if (mode === 'iso') {
    return { day: '', time: `${yr}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(hh)}:${mm}:${pad2(d.getSeconds())}`, near: false };
  }
  const en = isEnglishLocale(locale);
  const mon = SHORT_MONTHS[d.getMonth()];
  const day = d.getDate();
  const time24 = en ? `${pad2(hh)}:${mm}` : safe(() => new Intl.DateTimeFormat(locale, { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d), () => `${pad2(hh)}:${mm}`);
  const dateShort = (withYear) => (en
    ? (withYear ? `${day} ${mon} ${yr}` : `${day} ${mon}`)
    : safe(() => new Intl.DateTimeFormat(locale, withYear ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' }).format(d), () => `${day} ${mon}${withYear ? ' ' + yr : ''}`));
  const rel = (n, unit) => safe(() => new Intl.RelativeTimeFormat(locale, { numeric: 'auto' }).format(n, unit), () => '');

  if (mode === '12h') {
    if (en) return { day: `${mon} ${day}`, time: `${hh % 12 || 12}:${mm} ${hh >= 12 ? 'PM' : 'AM'}`, near: false };
    return { day: dateShort(false), time: safe(() => new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', hour12: true }).format(d), () => time24), near: false };
  }
  if (mode === '24h') return { day: dateShort(false), time: time24, near: false };
  if (mode === 'relative') {
    const diffSec = Math.max(0, Math.round((now.getTime() - d.getTime()) / 1000));
    if (diffSec < 86400) {
      let label;
      if (diffSec < 45) label = en ? 'just now' : rel(0, 'second');
      else if (diffSec < 3600) label = en ? `${Math.floor(diffSec / 60)}m ago` : rel(-Math.floor(diffSec / 60), 'minute');
      else label = en ? `${Math.floor(diffSec / 3600)}h ago` : rel(-Math.floor(diffSec / 3600), 'hour');
      if (label) return { day: label, time: time24, near: true };
    }
    return { day: dateShort(false), time: time24, near: false };
  }
  const sameDay = yr === now.getFullYear() && d.getMonth() === now.getMonth() && day === now.getDate();
  if (sameDay) {
    const today = en ? 'Today' : upperFirst(rel(0, 'day'), locale);
    if (today) return { day: today, time: time24, near: true };
  }
  return { day: dateShort(yr !== now.getFullYear()), time: time24, near: false };
}

/** The one-line label for parts: "Today · 09:38", or just the time when there is no day. */
export const joinTimestampParts = (p) => (!p ? '' : (p.day ? `${p.day} · ${p.time}` : p.time));
