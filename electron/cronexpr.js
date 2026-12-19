'use strict';
// Minimal 5-field cron parser (local time), matching the semantics Claude Code
// uses for CronCreate: "minute hour day-of-month month day-of-week".
//
//   *  *  *  *  *     any
//   0  9  *  *  1-5   weekdays at 09:00
//   */15 * * * *      every 15 minutes
//   30 8 1 * *        the 1st of each month at 08:30
//
// Supports: numbers, `*`, ranges `a-b`, lists `a,b,c`, steps `*/n` and `a-b/n`.
// Day-of-week accepts 0-7 (0 and 7 are both Sunday). Field names (sun, mon…) are
// accepted for month and day-of-week. Returns the next fire time strictly after
// `from`, or null if the expression can never fire (e.g. `0 0 30 2 *`).

const DOW_NAMES = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const MON_NAMES = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

function parseField(expr, min, max, names, opts) {
  const isDow = !!(opts && opts.dow);
  const values = new Set();
  const parts = String(expr || '').trim().split(',');
  for (const rawPart of parts) {
    let part = rawPart.trim().toLowerCase();
    if (!part) return { ok: false, error: `empty item in "${expr}"` };
    let step = 1;
    let hasStep = false;
    const slash = part.split('/');
    if (slash.length === 2) {
      part = slash[0];
      if (!/^\d+$/.test(slash[1])) return { ok: false, error: `bad step in "${rawPart}"` };
      step = parseInt(slash[1], 10);
      hasStep = true;
      if (!Number.isFinite(step) || step < 1) return { ok: false, error: `bad step in "${rawPart}" (step must be 1 or more)` };
    } else if (slash.length > 2) {
      return { ok: false, error: `bad field "${rawPart}"` };
    }
    if (part === '?') part = '*';
    let lo, hi;
    if (part === '*') { lo = min; hi = isDow ? 6 : max; }
    else if (part.includes('-')) {
      const ends = part.split('-');
      if (ends.length !== 2) return { ok: false, error: `bad range "${rawPart}"` };
      lo = resolveToken(ends[0], min, max, names);
      hi = resolveToken(ends[1], min, max, names);
      // SUN as the end of a day-of-week range is 7 (MON-SUN, FRI-SUN).
      if (isDow && ends[1].trim() === 'sun') hi = 7;
    } else {
      lo = resolveToken(part, min, max, names);
      hi = lo;
      // `5/10` means "from 5 to max, every 10".
      if (hasStep && lo != null) hi = max;
    }
    if (lo == null || hi == null) {
      if (/[lw#]/.test(part) && !(names && names[part] != null)) {
        return { ok: false, error: `"${rawPart}": L, W and # are not supported` };
      }
      return { ok: false, error: `bad value in "${rawPart}" (allowed ${min}-${max})` };
    }
    if (lo > hi) return { ok: false, error: `reversed range in "${rawPart}"` };
    for (let v = lo; v <= hi; v += step) values.add(isDow ? v % 7 : v);
  }
  if (!values.size) return { ok: false, error: 'empty field' };
  return { ok: true, values };
}

function resolveToken(t, min, max, names) {
  const s = String(t).trim().toLowerCase();
  if (names && Object.prototype.hasOwnProperty.call(names, s)) return names[s];
  if (!/^\d+$/.test(s)) return null;
  const v = parseInt(s, 10);
  if (v < min || v > max) return null;
  return v;
}

function detectLocalTimezone() {
  let timeZone = 'UTC';
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch (_) {}
  let offsetLabel = 'GMT+0';
  try {
    const offMin = -new Date().getTimezoneOffset();
    const sign = offMin >= 0 ? '+' : '-';
    const abs = Math.abs(offMin);
    const hh = Math.floor(abs / 60);
    const mm = abs % 60;
    offsetLabel = mm ? `GMT${sign}${hh}:${String(mm).padStart(2, '0')}` : `GMT${sign}${hh}`;
  } catch (_) {}
  return { timeZone, offsetLabel, display: `${timeZone} · ${offsetLabel}` };
}

function splitCronTz(expr) {
  let raw = String(expr || '').trim();
  let timeZone = null;
  const m = /^CRON_TZ=([^\s]+)\s+(.+)$/.exec(raw);
  if (m) {
    timeZone = m[1].trim();
    raw = m[2].trim();
  }
  return { raw, timeZone };
}

const _tzFormatters = new Map();
function getTzParts(ms, timeZone) {
  let fmt = _tzFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour12: false,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      weekday: 'short',
    });
    _tzFormatters.set(timeZone, fmt);
  }
  const parts = fmt.formatToParts(new Date(ms));
  const map = {};
  for (const p of parts) map[p.type] = p.value;
  const dowMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const hourNum = Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    dom: Number(map.day),
    hour: hourNum === 24 ? 0 : hourNum,
    minute: Number(map.minute),
    dow: dowMap[map.weekday] != null ? dowMap[map.weekday] : 0,
  };
}

// Vixie: a day field counts as a star when its first character is `*` (so `*/2` is a star, and day-of-month AND day-of-week apply).
function isStarField(f) { const x = String(f).trim(); return x.charAt(0) === '*' || x === '?'; }

function parse(expr) {
  const { raw, timeZone } = splitCronTz(expr);
  if (timeZone) {
    try { new Intl.DateTimeFormat('en-US', { timeZone }); } catch (_) { return { ok: false, error: `invalid CRON_TZ "${timeZone}"` }; }
  }
  const fields = String(raw || '').trim().split(/\s+/);
  if (fields.length !== 5) return { ok: false, error: 'cron must have exactly 5 fields: minute hour day-of-month month day-of-week' };
  const minute = parseField(fields[0], 0, 59, null);
  if (!minute.ok) return { ok: false, error: 'minute: ' + minute.error };
  const hour = parseField(fields[1], 0, 23, null);
  if (!hour.ok) return { ok: false, error: 'hour: ' + hour.error };
  const dom = parseField(fields[2], 1, 31, null);
  if (!dom.ok) return { ok: false, error: 'day-of-month: ' + dom.error };
  const month = parseField(fields[3], 1, 12, MON_NAMES);
  if (!month.ok) return { ok: false, error: 'month: ' + month.error };
  const dow = parseField(fields[4], 0, 7, DOW_NAMES, { dow: true });
  if (!dow.ok) return { ok: false, error: 'day-of-week: ' + dow.error };
  return {
    ok: true,
    spec: {
      minute: minute.values, hour: hour.values, dom: dom.values, month: month.values, dow: dow.values,
      domStar: isStarField(fields[2]), dowStar: isStarField(fields[4]),
      minStar: isStarField(fields[0]), hourStar: isStarField(fields[1]),
      timeZone: timeZone || null,
    },
  };
}

const MIN = 60000;
const HOUR = 3600000;
function wallMin(pt) { return Date.UTC(pt.year, pt.month - 1, pt.dom, pt.hour, pt.minute) / MIN; }
function tzOffsetMs(t, tz) { return wallMin(getTzParts(t, tz)) * MIN - t; }

function dayMatches(s, month, dom, dow) {
  if (!s.month.has(month)) return false;
  const domOk = s.dom.has(dom);
  const dowOk = s.dow.has(dow);
  if (s.domStar || s.dowStar) return domOk && dowOk; // a star field (incl. */n) means AND with the other
  return domOk || dowOk; // Vixie: both restricted means either may match
}

/**
 * Next fire time strictly after `from` (epoch ms), or null (never fires, e.g. Feb 30).
 * Works on wall-clock time in the CRON_TZ zone, or the machine zone without one.
 * DST: a fixed time that falls in a spring-forward gap fires at the first minute after
 * the gap; a fixed time that happens twice in a fall-back fires once (first pass).
 * Wildcard minute/hour jobs (`* * * * *`, `0 * * * *`) run on every real matching minute.
 */
function next(expr, from) {
  const p = typeof expr === 'string' ? parse(expr) : expr;
  if (!p || !p.ok) return null;
  const s = p.spec;
  let tz = s.timeZone || null;
  if (!tz) { try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch (_) { tz = 'UTC'; } }
  const fixed = !s.minStar && !s.hourStar;
  let t = Math.floor((from == null ? Date.now() : from) / MIN) * MIN + MIN;
  const limit = t + 9 * 366 * 24 * HOUR; // covers Feb 29 across a skipped century leap year
  const mins = [...s.minute].sort((a, b) => a - b);
  for (let guard = 0; t <= limit && guard < 4000000; guard++) {
    const pt = getTzParts(t, tz);
    if (fixed) {
      // Spring-forward: t is the first minute after a gap and a skipped wall time matches.
      const before = wallMin(getTzParts(t - MIN, tz));
      const nowWall = wallMin(pt);
      if (nowWall - before > 1) {
        for (let w = before + 1; w < nowWall; w++) {
          const d = new Date(w * MIN);
          if (dayMatches(s, d.getUTCMonth() + 1, d.getUTCDate(), d.getUTCDay()) && s.hour.has(d.getUTCHours()) && s.minute.has(d.getUTCMinutes())) return t;
        }
      }
    }
    // A jump that crosses a UTC-offset change (a DST gap, also 30-minute ones) would skip the first
    // minute after it, where the gap check above must run: step one minute instead.
    const jump = (ms) => {
      if (fixed && tzOffsetMs(t + ms, tz) !== tzOffsetMs(t, tz)) t += MIN; else t += ms;
    };
    if (!dayMatches(s, pt.month, pt.dom, pt.dow)) {
      const remaining = (23 - pt.hour) * 60 + (60 - pt.minute);
      jump((remaining > 60 ? remaining - 60 : remaining) * MIN);
      continue;
    }
    if (!s.hour.has(pt.hour)) { jump((60 - pt.minute) * MIN); continue; }
    if (!s.minute.has(pt.minute)) {
      const nm = mins.find((m) => m > pt.minute);
      jump((nm != null ? nm - pt.minute : 60 - pt.minute) * MIN);
      continue;
    }
    if (fixed) {
      // Fall-back: skip the second pass of a wall time that already happened once.
      const probe = t - HOUR;
      const oOld = tzOffsetMs(probe, tz);
      const oNow = tzOffsetMs(t, tz);
      if (oOld > oNow && tzOffsetMs(t - (oOld - oNow), tz) === oOld) { t += MIN; continue; }
    }
    return t;
  }
  return null;
}

function validate(expr) {
  const p = parse(expr);
  if (!p.ok) return p;
  if (next(p, Date.now()) == null) return { ok: false, error: 'expression can never fire' };
  return { ok: true };
}

function describe(expr) {
  const p = parse(expr);
  if (!p.ok) return expr;
  const s = p.spec;
  const fmt = (set, fn) => [...set].sort((a, b) => a - b).map(fn).join(',');
  const mins = fmt(s.minute, (m) => String(m).padStart(2, '0'));
  const hrs = fmt(s.hour, (h) => String(h).padStart(2, '0'));
  const days = s.dowStar ? '' : ' on ' + fmt(s.dow, (x) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][x]);
  return `${hrs}:${mins}${days}${s.timeZone ? ` (${s.timeZone})` : ''}`;
}

module.exports = { parse, next, validate, describe, detectLocalTimezone, splitCronTz };
