'use strict';
// Calendar dates are plain 'YYYY-MM-DD' strings with no time of day.

function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}

function formatDate(date) {
  return date.toISOString().slice(0, 10);
}

function addDays(s, n) {
  const d = parseDate(s);
  d.setDate(d.getDate() + n);
  return formatDate(d);
}

// Same day of the month, n months later (n may be negative).
function addMonths(s, n) {
  const d = parseDate(s);
  d.setMonth(d.getMonth() + n);
  return formatDate(d);
}

// Whole days from a to b (negative when b is before a).
function daysBetween(a, b) {
  return Math.floor((parseDate(b) - parseDate(a)) / 86400000);
}

// 0 = Sunday ... 6 = Saturday
function weekday(s) {
  return new Date(s).getDay();
}

module.exports = { parseDate, formatDate, addDays, addMonths, daysBetween, weekday };
