// Item 50: the status bar along the bottom of the window (Orca-style): plan
// meters per account, running agents, memory. Pure helpers.
import { fmtDate, fmtTime } from './intl.js';
import { tf } from '../i18n-dom.js';

/** Time until a reset: '12m', '2h 48m', '4d 6h'; '' when unknown or passed. */
export function untilText(resetAtMs, now = Date.now()) {
  const ms = Number(resetAtMs) - now;
  if (!(ms > 0)) return '';
  const mins = Math.max(1, Math.round(ms / 60000));
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ${mins % 60}m`;
  return `${Math.floor(hrs / 24)}d ${hrs % 24}h`;
}

/** One window as '42% 2h 48m' (or 'at limit', 'reset'). */
export function meterText(w, now = Date.now()) {
  if (!w) return '';
  if (w.status === 'rejected') return `at limit${w.resetAtMs ? ` ${untilText(w.resetAtMs, now)}` : ''}`.trim();
  if (w.status === 'reset') return 'reset';
  const pct = w.used == null ? '' : `${Math.round(w.used * 100)}%`;
  return [pct, untilText(w.resetAtMs, now)].filter(Boolean).join(' ');
}

/** Windows in reading order: the 5-hour one, then weekly, then the rest (monthly, per model). */
export function orderWindows(windows) {
  const ws = Array.isArray(windows) ? windows : [];
  const order = (w) => (/5-hour|session/.test(w.name) ? 0 : /^weekly$/.test(w.name) ? 1 : /weekly/.test(w.name) ? 2 : 3);
  return [...ws].sort((a, b) => order(a) - order(b));
}

/**
 * One entry per kind of window (item 84): Antigravity reports a 5-hour and a weekly bucket
 * per model group; the meter shows the fullest of each kind. Reading order as orderWindows.
 */
export function windowGroups(windows) {
  const groups = new Map();
  for (const w of Array.isArray(windows) ? windows : []) {
    if (!w) continue;
    const base = String(w.name || '').split(' · ')[0] || 'limit';
    const kind = w.kind || base;
    const g = groups.get(kind);
    const u = w.status === 'rejected' ? 1 : Number(w.used) || 0;
    if (!g) { groups.set(kind, { ...w, name: base, kind, used: w.used == null ? null : Number(w.used), parts: 1 }); continue; }
    g.parts += 1;
    const gu = g.status === 'rejected' ? 1 : Number(g.used) || 0;
    if (u > gu) Object.assign(g, { used: w.used, status: w.status, resetAtMs: w.resetAtMs });
  }
  return orderWindows([...groups.values()]);
}

/** The account row: the 5-hour window, then the weekly one. */
export function accountMeter(row, now = Date.now()) {
  const ws = Array.isArray(row && row.windows) ? row.windows : [];
  const sorted = windowGroups(ws).slice(0, 2);
  const top = ws.reduce((m, w) => (w.status === 'rejected' ? 1 : Math.max(m, Number(w.used) || 0)), 0);
  return { text: sorted.map((w) => meterText(w, now)).filter(Boolean).join(' · '), used: Math.min(1, top), hot: top >= 0.8 };
}

const SHORT = { '5-hour': '5h', weekly: 'week', monthly: 'month', daily: 'day', session: 'session', 'tool calls (month)': 'tools' };
/** A narrow line for the Environment panel: '12% 5h · 40% week · lifts Thu 18:00'. */
export function compactLine(row, now = Date.now()) {
  const gs = windowGroups(row && row.windows).slice(0, 2);
  if (!gs.length) return '';
  const parts = gs.map((w) => {
    const n = tf(SHORT[w.name] || w.name);
    if (w.status === 'rejected') return tf('at limit ({window})', { window: n });
    if (w.status === 'reset') return `${n} reset`;
    return w.used == null ? n : `${Math.round(w.used * 100)}% ${n}`;
  });
  const hot = [...gs].sort((a, b) => (b.status === 'rejected') - (a.status === 'rejected') || (Number(b.used) || 0) - (Number(a.used) || 0))[0];
  const lift = hot ? liftShort(hot.resetAtMs, now) : '';
  return [...parts, lift].filter(Boolean).join(' · ');
}

/**
 * Item 84 F4: the short line of a row with no figures (electron/plan-usage-more.js): a provider whose
 * figures stay in its own window ('in its own window'), one Akron saw at its limit ('at its limit ·
 * lifts Thu 18:00'), or a key with a balance ('$12.40 left').
 */
export function infoLine(row, now = Date.now()) {
  const r = row || {};
  if (r.limit) {
    return [tf('at its limit'), liftShort(r.limit.resetAtMs, now)].filter(Boolean).join(' · ');
  }
  if (r.facts && !(r.windows || []).length && (r.facts.useShort || r.facts.use || r.facts.credits)) return r.facts.useShort || r.facts.use || r.facts.credits;
  return r.info ? (r.short || 'shown only in its own app') : '';
}
/** Rows the status bar draws a meter for: those with windows (a limit Akron saw counts as one). */
export function meterRows(rows) {
  return (Array.isArray(rows) ? rows : []).filter((r) => r && Array.isArray(r.windows) && r.windows.length);
}

/** '1.2 GB', '840 MB'. */
export function memoryText(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '';
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  return `${Math.round(n / 1024 ** 2)} MB`;
}

// Item 84: every signed-in subscription, not only Claude. A row's account starts with
// Akron's provider id ("claude:…", "chatgpt:codex-cli", "antigravity:…").
export const VENDOR_MODEL = { claude: 'claude', codex: 'gpt-5', chatgpt: 'gpt-5', openai: 'gpt-5', antigravity: 'gemini', gemini: 'gemini', grok: 'grok', kimi: 'kimi', copilot: 'copilot', cursor: 'cursor-auto', zai: 'glm-coding-plan' };
const VENDOR_NAMES = { claude: 'Claude', codex: 'Codex', chatgpt: 'Codex', openai: 'Codex', antigravity: 'Antigravity', gemini: 'Gemini', grok: 'Grok', kimi: 'Kimi', copilot: 'Copilot', cursor: 'Cursor', opencode: 'OpenCode', zai: 'Z.ai' };

export function vendorOf(row) {
  const k = String((row && (row.account || row.label)) || '').split(':')[0].toLowerCase();
  return k || 'claude';
}
export function vendorName(v) {
  const k = String(v || '').toLowerCase();
  return VENDOR_NAMES[k] || (k ? k[0].toUpperCase() + k.slice(1) : 'Plan');
}

/** 'lifts Thu 18:00', without the time left; '' when it has passed. */
function liftShort(resetAtMs, now) { return Number(resetAtMs) > now ? tf('lifts {when}', { when: liftWhen(Number(resetAtMs), now) }) : ''; }

/** When a window lifts: 'lifts 14:20 · in 2h 10m', 'lifts Thu 18:00 · in 6d 8h', 'lifts 2 Jan · in 28d 4h'. */
export function liftText(resetAtMs, now = Date.now()) {
  const t = Number(resetAtMs);
  if (!(t > now)) return '';
  return tf('lifts {when} · in {left}', { when: liftWhen(t, now), left: untilText(t, now) });
}
function liftWhen(t, now) {
  const at = new Date(t);
  // The UI's language writes the day and time (hunt 59 r4, item 13: always en-GB before).
  const hm = fmtTime(at);
  const days = (t - now) / 86400000;
  return at.toDateString() === new Date(now).toDateString() ? hm
    : days < 6.5 ? `${fmtDate(at, { weekday: 'short' })} ${hm}`
      : fmtDate(at, { day: 'numeric', month: 'short' });
}
