// Item 46g: pure helpers for Settings → Usage history (UsageHistorySection.jsx).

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

export function fmtTokens(v) {
  const n = Number(v) || 0;
  if (n >= 1e9) return (n / 1e9).toFixed(1) + 'B';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1) + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : 1) + 'k';
  return String(Math.round(n));
}

/** "2026-12-05" -> "Dec 5" (local). */
export function dayLabel(key) {
  const [y, m, d] = String(key || '').split('-').map(Number);
  if (!y || !m || !d) return String(key || '');
  return new Date(y, m - 1, d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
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
