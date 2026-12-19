// Item 46g: pure helpers for Settings → Usage history (UsageHistorySection.jsx).
import { fmtDate, fmtNumber } from './intl.js';

export const RANGES = [
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: 'month', label: 'This month' },
];

/** { from, to } in ms for a range id, in local time: whole days back from today, or since the 1st. */
export function rangeFor(id, now = Date.now()) {
  const d = new Date(now);
  d.setHours(0, 0, 0, 0);
  if (id === 'month') d.setDate(1);
  else d.setDate(d.getDate() - ((id === '30d' ? 30 : 7) - 1));
  return { from: d.getTime(), to: now };
}

// The unit is picked after rounding, so 999,999 is "1.0M", never "1000k" (hunt 59 r4, item 13), and
// the number is written the way the UI's language writes it.
const TOKEN_UNITS = [[1e3, 'k', 100], [1e6, 'M', 10], [1e9, 'B', Infinity]]; // size, suffix, whole numbers from
const roundTo = (x, d) => Math.round(x * 10 ** d) / 10 ** d;
export function fmtTokens(v) {
  const n = Number(v) || 0;
  const fmt = (x, d) => fmtNumber(x, { minimumFractionDigits: d, maximumFractionDigits: d });
  if (Math.round(n) < 1000) return fmt(Math.round(n), 0);
  for (const [size, suffix, wholeFrom] of TOKEN_UNITS) {
    const q = n / size;
    const d = roundTo(q, 1) >= wholeFrom ? 0 : 1;
    const r = roundTo(q, d);
    if (r < 1000 || suffix === 'B') return fmt(r, d) + suffix;
  }
  return fmt(n, 0);
}

/** "2026-12-05" -> "Dec 5" (local). */
export function dayLabel(key) {
  const [y, m, d] = String(key || '').split('-').map(Number);
  if (!y || !m || !d) return String(key || '');
  return fmtDate(new Date(y, m - 1, d), { month: 'short', day: 'numeric' }); // the UI's language, not the system's
}

/** Bar heights (0..1) for the day chart: each day's tokens against the busiest day. */
export function barScale(days) {
  const list = Array.isArray(days) ? days : [];
  const max = list.reduce((m, d) => Math.max(m, Number(d && d.tokens) || 0), 0);
  return list.map((d) => (max > 0 ? (Number(d && d.tokens) || 0) / max : 0));
}

/** True when the range has nothing recorded. */
export function isEmptyHistory(res) {
  return !res || !res.totals || !(Number(res.totals.runs) > 0);
}
