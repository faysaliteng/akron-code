'use strict';
// ---- CLI notices -------------------------------------------------------------
//
// A vendor CLI reports "your allowance is spent" the same way it reports an
// answer: as assistant text. Claude Code prints
//     You've hit your weekly limit · resets Dec 3 at 6pm (Europe/Warsaw)
// and exits 0. Akron streamed that into the chat as if it were the reply, once
// per model it failed over to, and counted a Swarm task as done on it.
//
// classify() tells a notice from an answer. A notice never reaches the chat; it
// becomes an error the failover loop understands: whose allowance (the whole
// account or one model family), and when it resets.
//
// Pure module, no Electron imports.

const LIMIT_RE = /(?:you(?:'|’|`)?ve\s+(?:hit|reached)\s+your\s+(?:[\w-]+\s+){0,2}limit|\b(?:usage|weekly|session|5[- ]hour|five[- ]hour|opus|sonnet)\s+limit\s+reached|\busage limit\b[^\n]{0,60}\b(?:reset|try again|upgrade)|\bout of extra usage\b|\b(?:individual|third-party) quota reached\b|\bexhausted your (?:quota|capacity) on this model\b)/i;
const MODEL_RE = /there(?:'|’)?s an issue with the selected model|may not exist or you may not have access to it/i;
const FAMILY_RE = /\b(opus|sonnet|haiku|fable)\b\s+(?:weekly\s+)?limit/i;

// A real answer can quote these words. Only short, notice-shaped text counts,
// unless the CLI itself flagged the message as synthetic.
const MAX_NOTICE_CHARS = 400;

// Hunt 53: a reply under 400 chars that merely mentions "the weekly limit reached banner now clears"
// was classed as a limit, dropped from the chat, and failover treated the account as spent. Unless the
// CLI flagged the message as synthetic, only text shaped like a provider notice counts: no code
// fences, the notice phrase at the very start (after a warning sign, emoji or "Error:"), and either
// a reset time / a known provider tail ("resets", "try again", "for this model", "upgrade"...) or a
// one-liner with nothing else in it.
const LEAD_RE = /^(?:[\s\u26a0\ufe0f\u2757\u274c\u{1F000}-\u{1FAFF}!:*_\-•]+|(?:error|warning|notice)\s*[:\-]\s*)+/iu;
const PROVIDER_TAIL_RE = /\b(?:resets?|try again|retry|upgrade|for this model|on this model|quota|run --model|may not exist|rate limit|plan)\b/i;
function noticeShaped(t) {
  if (/```/.test(t)) return false;
  const lead = t.replace(LEAD_RE, '');
  const m = LIMIT_RE.exec(lead) || MODEL_RE.exec(lead);
  if (!m || m.index !== 0) return false;
  if (lead.length <= 120) return true;
  return PROVIDER_TAIL_RE.test(lead);
}

function classify(text, opts) {
  const t = String(text || '').trim();
  if (!t) return null;
  const synthetic = Boolean(opts && opts.synthetic);
  if (!synthetic && t.length > MAX_NOTICE_CHARS) return null;
  if (!synthetic && !noticeShaped(t)) return null;
  const head = t.slice(0, MAX_NOTICE_CHARS);
  if (LIMIT_RE.test(head)) {
    const fam = FAMILY_RE.exec(head);
    const oneModel = /\b(?:for|on) this model\b/i.test(head);
    return {
      kind: 'limit',
      scope: fam || oneModel ? 'family' : 'account',
      family: fam ? fam[1].toLowerCase() : '',
      window: /weekly|week\b|seven/i.test(head) ? 'weekly' : (/session|5[- ]hour|five[- ]hour/i.test(head) ? 'session' : ''),
      resetAtMs: parseResetMs(head, opts && opts.now),
      text: head.split('\n')[0].slice(0, 200),
    };
  }
  if (MODEL_RE.test(head)) return { kind: 'model', text: head.split('\n')[0].slice(0, 200) };
  return synthetic ? { kind: 'error', text: head.split('\n')[0].slice(0, 300) } : null;
}

// Claude Code's stream-json `rate_limit_event`.
function fromRateLimitEvent(info, nowMs) {
  const i = info || {};
  if (!i.status || i.status === 'allowed' || i.status === 'allowed_warning') return null;
  // The plan's allowance is spent, but the account goes on with extra usage it pays for: the turn runs and its
  // answer counts. It was thrown away and reported as a limit.
  if (i.isUsingOverage === true) return null;
  const type = String(i.rateLimitType || i.status || '');
  const fam = /(opus|sonnet|haiku|fable)/i.exec(type);
  const at = Number(i.resetsAt) > 0 ? Number(i.resetsAt) * (Number(i.resetsAt) < 1e12 ? 1000 : 1) : 0;
  const now = Number(nowMs) || Date.now();
  return {
    kind: 'limit',
    scope: fam ? 'family' : 'account',
    family: fam ? fam[1].toLowerCase() : '',
    window: /seven_day|week/i.test(type) ? 'weekly' : (/five_hour|session/i.test(type) ? 'session' : ''),
    resetAtMs: at > now ? at : 0,
    type,
    text: '',
  };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function tzOffsetMs(utcMs, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }).formatToParts(new Date(utcMs));
    const g = (k) => Number((parts.find((p) => p.type === k) || {}).value);
    return Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'), g('second')) - Math.floor(utcMs / 1000) * 1000;
  } catch (_) {
    return null;
  }
}

// Wall-clock time in a named zone -> the instant. Two passes settle DST edges.
function zonedToUtc(y, mo, d, h, mi, timeZone) {
  const wall = Date.UTC(y, mo, d, h, mi, 0);
  if (!timeZone) return new Date(y, mo, d, h, mi, 0).getTime();
  let off = tzOffsetMs(wall, timeZone);
  if (off == null) return new Date(y, mo, d, h, mi, 0).getTime();
  const off2 = tzOffsetMs(wall - off, timeZone);
  if (off2 != null) off = off2;
  return wall - off;
}

// "resets Dec 3 at 6pm (Europe/Warsaw)" · "resets 6pm" · "resets Mon 11:30am" ·
// "try again in 3 days 4 hours" -> epoch ms, or 0 when the text gives no time.
function parseResetMs(text, nowMs) {
  const t = String(text || '');
  const now = Number(nowMs) || Date.now();

  const rel = /(?:try again|retry|resets?|available)\s+(?:in|after)\s+((?:\d+\s*(?:d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)\b[\s,]*(?:and\s+)?)+)/i.exec(t);
  if (rel) {
    let ms = 0;
    const re = /(\d+)\s*(d|days?|h|hrs?|hours?|m|mins?|minutes?|s|secs?|seconds?)\b/gi;
    let m;
    while ((m = re.exec(rel[1]))) {
      const v = Number(m[1]);
      const u = m[2].toLowerCase();
      ms += u.startsWith('d') ? v * 86400000 : u.startsWith('h') ? v * 3600000 : u.startsWith('m') ? v * 60000 : v * 1000;
    }
    if (ms > 0) return now + ms;
  }

  // "resets …", and Codex's "try again at 5:05 PM" / "try again at Dec 28th, 2026 5:05 PM".
  const m = /(?:resets?(?:\s+(?:at|on))?|(?:try again|available(?: again)?)\s+(?:at|on))\s+(?:(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,)?\s+(?:(20\d{2}),?\s+)?(?:at\s+)?|(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?\s+(?:at\s+)?)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(t);
  if (!m) return 0;
  const tzM = /\(([A-Za-z_]+\/[A-Za-z_+\-/]+|UTC|GMT)\)/.exec(t);
  const timeZone = tzM ? tzM[1] : '';
  let hour = Number(m[5]);
  const minute = Number(m[6] || 0);
  const ap = String(m[7] || '').toLowerCase();
  if (hour > 23 || minute > 59) return 0;
  if (ap === 'pm' && hour < 12) hour += 12;
  if (ap === 'am' && hour === 12) hour = 0;

  // "Today" as the named zone sees it.
  const off = timeZone ? tzOffsetMs(now, timeZone) : null;
  const local = new Date(off == null ? now - new Date(now).getTimezoneOffset() * 60000 : now + off);
  const y = local.getUTCFullYear();
  const mo = local.getUTCMonth();
  const d = local.getUTCDate();

  if (m[1]) {
    const month = MONTHS.indexOf(m[1].toLowerCase());
    const day = Number(m[2]);
    let at = zonedToUtc(Number(m[3]) || y, month, day, hour, minute, timeZone);
    if (!m[3] && at < now - 86400000) at = zonedToUtc(y + 1, month, day, hour, minute, timeZone);
    return at > now ? at : 0;
  }
  if (m[4]) {
    const want = DAYS.indexOf(m[4].toLowerCase());
    let add = (want - local.getUTCDay() + 7) % 7;
    let at = zonedToUtc(y, mo, d + add, hour, minute, timeZone);
    if (at <= now) { add += 7; at = zonedToUtc(y, mo, d + add, hour, minute, timeZone); }
    return at;
  }
  let at = zonedToUtc(y, mo, d, hour, minute, timeZone);
  if (at <= now) at = zonedToUtc(y, mo, d + 1, hour, minute, timeZone);
  return at;
}

function describeReset(resetAtMs, nowMs) {
  const at = Number(resetAtMs) || 0;
  const now = Number(nowMs) || Date.now();
  if (at <= now) return '';
  const mins = Math.round((at - now) / 60000);
  if (mins < 90) return `resets in ${mins} min`;
  if (mins < 36 * 60) return `resets in ${Math.round(mins / 60)} h`;
  return `resets in ${Math.round(mins / 1440)} days`;
}

// One sentence for the failover notice and the log.
function limitMessage(kind, n, nowMs) {
  const who = String(kind || 'provider');
  const name = who.charAt(0).toUpperCase() + who.slice(1);
  const what = n && n.family ? `${n.family} ${n.window || 'usage'} limit` : `${(n && n.window) || 'usage'} limit`;
  const when = describeReset(n && n.resetAtMs, nowMs);
  return `${name} ${what} reached${when ? ' — ' + when : ''}`;
}

module.exports = { classify, fromRateLimitEvent, parseResetMs, describeReset, limitMessage, noticeShaped, LIMIT_RE, MODEL_RE };
