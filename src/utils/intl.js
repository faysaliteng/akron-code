// Locale-aware numbers, dates, times and relative times for the renderer (hunt 57, items 9 and 10).
// The locale is the one the UI is translated into: src/i18n-dom.js sets it in setUiLocale, which
// App.jsx calls with settings.locale, so a Settings › Language change reaches every formatter at
// once. Before that first call it falls back to <html lang> and then to the system language.
let appLocaleCode = '';

export function setAppLocale(code) {
  appLocaleCode = String(code || '').trim();
}

export function appLocale() {
  let code = appLocaleCode;
  if (!code) {
    try { code = String((typeof document !== 'undefined' && document.documentElement && document.documentElement.lang) || ''); } catch (_) { code = ''; }
  }
  if (code && code !== 'en') return code;
  // English: keep the system's English conventions (en-GB writes 18:00, en-US 6:00 PM).
  try {
    const sys = typeof navigator !== 'undefined' && navigator.language;
    if (sys && /^en(-|$)/i.test(sys)) return sys;
  } catch (_) {}
  return 'en';
}

function safe(make, fallback) {
  try { return make(); } catch (_) { return fallback(); }
}

/** 12345 -> "12,345" (en), "12 345" (fr), "١٢٬٣٤٥" (ar). */
export function fmtNumber(n, options) {
  const v = Number(n) || 0;
  return safe(() => new Intl.NumberFormat(appLocale(), options).format(v), () => String(Math.round(v)));
}

/** A date (ms or Date) as the locale writes it; `options` are Intl.DateTimeFormat options. */
export function fmtDate(ts, options) {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return safe(() => new Intl.DateTimeFormat(appLocale(), options || { year: 'numeric', month: 'short', day: 'numeric' }).format(d), () => d.toDateString());
}

/** A clock time as the locale writes it (hour and minute by default). */
export function fmtTime(ts, options) {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return safe(() => new Intl.DateTimeFormat(appLocale(), options || { hour: '2-digit', minute: '2-digit' }).format(d), () => d.toTimeString().slice(0, 5));
}

/** Date and time together, as `new Date(ts).toLocaleString()` used to give but in the UI's language. */
export function fmtDateTime(ts, options) {
  const d = ts instanceof Date ? ts : new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return safe(() => new Intl.DateTimeFormat(appLocale(), options || { dateStyle: 'medium', timeStyle: 'short' }).format(d), () => d.toLocaleString());
}

const REL_UNITS = [
  ['year', 365 * 86400000],
  ['month', 30 * 86400000],
  ['week', 7 * 86400000],
  ['day', 86400000],
  ['hour', 3600000],
  ['minute', 60000],
];

/**
 * "5 minutes ago", "in 3 days", "yesterday" for the time `ts` relative to `now`, in the UI's language.
 * `numeric: 'auto'` gives "yesterday" / "today"; `'always'` gives "1 day ago". Under a minute: "now".
 */
export function fmtRelative(ts, now = Date.now(), { numeric = 'auto', minUnit = 'minute' } = {}) {
  const delta = Number(ts) - Number(now);
  if (!Number.isFinite(delta)) return '';
  const abs = Math.abs(delta);
  let unit = null; let size = 0;
  for (const [u, ms] of REL_UNITS) { if (abs >= ms) { unit = u; size = ms; break; } if (u === minUnit) break; }
  return safe(() => {
    const rtf = new Intl.RelativeTimeFormat(appLocale(), { numeric });
    if (!unit) return rtf.format(0, 'second');
    return rtf.format(Math.round(delta / size) || (delta < 0 ? -1 : 1), unit);
  }, () => (!unit ? 'now' : `${Math.round(abs / size)} ${unit}${Math.round(abs / size) === 1 ? '' : 's'} ${delta < 0 ? 'ago' : 'from now'}`));
}

/** Intl.PluralRules category for `n` in the UI's language ("one", "other", and for Arabic "zero", "two", "few", "many"). */
export function pluralCategory(n) {
  const v = Number(n) || 0;
  return safe(() => new Intl.PluralRules(appLocale()).select(v), () => (v === 1 ? 'one' : 'other'));
}

/** Pick the form for `n` from { one, other, zero?, two?, few?, many? }; falls back to `other`. */
export function pluralPick(n, forms) {
  const f = forms || {};
  const cat = pluralCategory(n);
  return f[cat] != null ? f[cat] : (f.other != null ? f.other : f.one);
}
