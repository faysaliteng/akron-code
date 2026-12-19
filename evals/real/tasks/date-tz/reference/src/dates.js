'use strict';
// Calendar dates are plain 'YYYY-MM-DD' strings with no time of day.
// All arithmetic is done in UTC, so the machine's time zone and its
// daylight-saving changes never matter.

const DAY_MS = 86400000;

function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new RangeError(`not a date: ${s}`);
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(s, n) {
  const d = parseDate(s);
  d.setUTCDate(d.getUTCDate() + n);
  return formatDate(d);
}

// Same day of the month, n months later (n may be negative); clamps to the
// last day of a shorter month.
function addMonths(s, n) {
  const d = parseDate(s);
  const months = d.getUTCFullYear() * 12 + d.getUTCMonth() + n;
  const year = Math.floor(months / 12);
  const month = months - year * 12;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return formatDate(new Date(Date.UTC(year, month, Math.min(d.getUTCDate(), lastDay))));
}

// Whole days from a to b (negative when b is before a).
function daysBetween(a, b) {
  return Math.round((parseDate(b) - parseDate(a)) / DAY_MS);
}

// 0 = Sunday ... 6 = Saturday
function weekday(s) {
  return parseDate(s).getUTCDay();
}

module.exports = { parseDate, formatDate, addDays, addMonths, daysBetween, weekday };
