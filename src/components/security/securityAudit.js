// Pure helpers for the Security & Audit drawer (kept out of the JSX so they
// are easy to reason about and test).
import { fmtTime as fmtClock } from '../../utils/intl.js';

export const AUDIT_KINDS = [
  { id: 'tool', label: 'Tools' },
  { id: 'permission', label: 'Permissions' },
  { id: 'policy', label: 'Policy' },
  { id: 'network', label: 'Network' },
  { id: 'redaction', label: 'Redactions' },
  { id: 'quarantine', label: 'Quarantine' },
];

export const MAX_CLIENT_EVENTS = 2000;

// Records arrive as inserts and as updates of an earlier record (a tool call
// gets its decision when its result lands), so merge by id and keep seq order.
export function upsertEvents(prev, batch) {
  if (!Array.isArray(batch) || !batch.length) return prev;
  const map = new Map(prev.map((e) => [e.id, e]));
  for (const e of batch) {
    if (!e || !e.id) continue;
    map.set(e.id, { ...(map.get(e.id) || {}), ...e });
  }
  const out = [...map.values()].sort((a, b) => (a.seq || 0) - (b.seq || 0));
  return out.length > MAX_CLIENT_EVENTS ? out.slice(-MAX_CLIENT_EVENTS) : out;
}

export function eventText(e) {
  if (!e) return '';
  const parts = [e.kind, e.tool, e.args, e.mode, e.decision, e.reason, e.domain, e.via, e.source, e.where, e.subagent];
  if (e.counts) parts.push(Object.keys(e.counts).join(' '));
  if (Array.isArray(e.signals)) parts.push(e.signals.join(' '));
  return parts.filter(Boolean).join(' ').toLowerCase();
}

export function filterEvents(events, { kinds, query, convId } = {}) {
  const q = String(query || '').trim().toLowerCase();
  return events.filter((e) => {
    if (kinds && kinds.size && !kinds.has(e.kind)) return false;
    if (convId && e.convId && e.convId !== convId) return false;
    if (q && !eventText(e).includes(q)) return false;
    return true;
  });
}

/** 46v: a call refused on its Allow card is listed "deny" and names the card (`prompt`); the card's row
 *  already counts that refusal, so it counts once. */
export const isDenial = (e) => !!e && e.decision === 'deny' && !(e.kind === 'tool' && e.prompt);

export function summarize(events) {
  const byKind = {};
  let denied = 0;
  let suspicious = 0;
  let redacted = 0;
  const domains = new Set();
  for (const e of events) {
    byKind[e.kind] = (byKind[e.kind] || 0) + 1;
    if (isDenial(e)) denied++;
    if (e.kind === 'quarantine' && e.suspicious) suspicious++;
    if (e.kind === 'redaction') redacted += Number(e.total) || 0;
    if (e.kind === 'network' && e.domain && !e.local) domains.add(e.domain);
  }
  return { byKind, denied, suspicious, redacted, domains: [...domains].sort() };
}

// Hunt 59 (r1, item 16): in the UI's language (Settings › Language), not the system's.
export function fmtTime(ts) {
  return fmtClock(ts, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function exportFilename(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `akron-audit-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.json`;
}
