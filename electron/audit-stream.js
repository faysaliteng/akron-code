'use strict';
// ---- Live Security & Audit event stream ------------------------------------
//
// Every run event already passes through sessionlog.append() (main.js's run
// `send`), so that is the single tap: observeRunEvent() turns the events that
// matter for security into small audit records and keeps the last MAX_EVENTS
// in memory for the Security & Audit drawer.
//
// Kinds:
//   tool        a tool invocation: name, a redacted args summary, permission
//               mode, decision (pending -> allow | deny), error flag, duration
//   permission  a prompt shown to the user and how it was answered
//   policy      a settings.json / hook rule that blocked a call
//   network     an outbound domain a tool/agent contacted (web fetch, browser,
//               curl/wget in Bash, MCP over HTTP, untrusted-content url attrs)
//   redaction   secret-shaped strings removed from the audit record: kind and
//               count only — the value is never stored, emitted or exported
//   quarantine  third-party content that arrived wrapped in <untrusted>, plus
//               prompt-injection signals found inside it
//
// Overhead: one switch on evt.type for every event; tool results are scanned
// only up to SCAN_LIMIT characters.

const { EventEmitter } = require('events');

const MAX_EVENTS = 2000;
const SCAN_LIMIT = 64 * 1024;
const SUMMARY_LIMIT = 240;

const bus = new EventEmitter();
bus.setMaxListeners(50);
let events = [];
let nextSeq = 1;
const byId = new Map(); // id -> record (only records still in `events`)
const openCalls = new Map(); // callKey -> record id
// The permission mode each chat last reported. Bounded (hunt 58: one entry per conversation id was kept for the
// life of the process); the least recently set or read chats are dropped first.
const modeByConv = new Map();
const MODE_BY_CONV_MAX = 500;
function setConvMode(convId, mode) {
  modeByConv.delete(convId);
  modeByConv.set(convId, String(mode));
  while (modeByConv.size > MODE_BY_CONV_MAX) modeByConv.delete(modeByConv.keys().next().value);
}
let mcpUrlResolver = null;

// Patterns are built from pieces so this file never trips a secret scanner.
const SECRET_PATTERNS = [
  { kind: 'private_key', re: new RegExp('-----BEGIN [A-Z ]*PRIVATE ' + 'KEY-----[\\s\\S]*?(?:-----END [A-Z ]*PRIVATE ' + 'KEY-----|$)', 'g') },
  { kind: 'anthropic_key', re: new RegExp('\\b' + 'sk-' + 'ant-[A-Za-z0-9_-]{16,}', 'g') },
  { kind: 'openai_key', re: new RegExp('\\b' + 'sk-' + '(?:proj-|svcacct-)?[A-Za-z0-9_-]{20,}', 'g') },
  { kind: 'stripe_key', re: new RegExp('\\b(?:sk|rk)_' + '(?:live|test)_[A-Za-z0-9]{16,}', 'g') },
  { kind: 'github_token', re: new RegExp('\\b(?:gh' + '[posur]_[A-Za-z0-9]{20,}|github_' + 'pat_[A-Za-z0-9_]{22,})', 'g') },
  { kind: 'aws_access_key', re: new RegExp('\\b(?:AK' + 'IA|AS' + 'IA)[0-9A-Z]{16}\\b', 'g') },
  { kind: 'google_api_key', re: new RegExp('\\bAI' + 'za[0-9A-Za-z_-]{35}\\b', 'g') },
  { kind: 'slack_token', re: new RegExp('\\bxo' + 'x[baprs]-[A-Za-z0-9-]{10,}', 'g') },
  { kind: 'jwt', re: /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g },
  { kind: 'bearer_token', re: /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/gi },
  { kind: 'url_credentials', re: /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi, keep: (m, scheme) => scheme + '[REDACTED:url_credentials]@' },
  {
    kind: 'credential_assignment',
    re: /\b((?:password|passwd|pwd|secret|client[_-]?secret|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token)["']?\s*[:=]\s*["']?)([^\s"'&,;]{6,})/gi,
    keep: (m, head) => head + '[REDACTED:credential_assignment]',
    // `apiKey = process.env.X` / `${TOKEN}` / `getPassword()` are references, not secrets.
    skip: (m, head, value) => /^(process\.env|os\.environ|getenv|env\.|\$\{?|\[|\{|[A-Za-z_$][\w$.]*\(|<)/.test(value),
    loose: true,
  },
];

// `strict` keeps only the high-confidence token shapes (used for tool output,
// where an assignment-looking line is usually source code, not a credential).
function redactSecrets(input, { strict = false } = {}) {
  let text = String(input == null ? '' : input);
  const counts = {};
  for (const p of SECRET_PATTERNS) {
    if (strict && p.loose) continue;
    p.re.lastIndex = 0;
    text = text.replace(p.re, (...m) => {
      if (/\[REDACTED:/.test(m[0])) return m[0];
      if (p.skip && p.skip(...m)) return m[0];
      counts[p.kind] = (counts[p.kind] || 0) + 1;
      return p.keep ? p.keep(...m) : `[REDACTED:${p.kind}]`;
    });
  }
  return { text, counts, total: Object.values(counts).reduce((a, b) => a + b, 0) };
}

function clip(s, n) {
  const v = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return v.length > n ? v.slice(0, n - 1) + '…' : v;
}

const SUMMARY_KEYS = ['command', 'cmd', 'url', 'uri', 'file_path', 'path', 'filePath', 'pattern', 'query', 'q', 'action', 'selector', 'description', 'prompt', 'name'];

function summarizeArgs(name, args) {
  let raw = '';
  if (args && typeof args === 'object') {
    const parts = [];
    for (const k of SUMMARY_KEYS) {
      if (args[k] == null || args[k] === '') continue;
      const v = typeof args[k] === 'string' ? args[k] : JSON.stringify(args[k]);
      parts.push(`${k}=${v}`);
      if (parts.length >= 3) break;
    }
    if (!parts.length) {
      try { raw = JSON.stringify(args); } catch (_) { raw = '[unserialisable args]'; }
    } else raw = parts.join(' · ');
  } else if (args != null) raw = String(args);
  const red = redactSecrets(raw.slice(0, 4000));
  return { summary: clip(red.text, SUMMARY_LIMIT), counts: red.counts, total: red.total };
}

function hostOf(u) {
  try {
    const url = new URL(String(u).trim());
    if (!/^(https?|wss?):$/.test(url.protocol)) return null;
    return url.hostname.toLowerCase() || null;
  } catch (_) { return null; }
}

const isLocalHost = (h) => /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/.test(h) || /\.localhost$/.test(h);

const URL_RE = /\b(?:https?|wss?):\/\/[^\s'"<>`)\]]+/gi;

function domainsFor(name, args, mcpServer) {
  const out = [];
  const add = (u, via) => { const h = hostOf(u); if (h) out.push({ domain: h, via, local: isLocalHost(h) }); };
  const a = args && typeof args === 'object' ? args : {};
  for (const k of ['url', 'uri', 'href', 'endpoint', 'baseURL', 'origin']) {
    if (typeof a[k] === 'string') add(a[k], name);
  }
  const cmd = typeof a.command === 'string' ? a.command : (typeof a.cmd === 'string' ? a.cmd : '');
  if (cmd && /\b(curl|wget|http|fetch|git\s+clone|nc|ssh|scp|rsync|npm|pip|invoke-webrequest)\b/i.test(cmd)) {
    for (const m of cmd.slice(0, 8000).match(URL_RE) || []) add(m, `${name} (shell)`);
  }
  if (mcpServer && typeof mcpUrlResolver === 'function') {
    try { const u = mcpUrlResolver(mcpServer); if (u) add(u, `mcp:${mcpServer}`); } catch (_) {}
  }
  return out;
}

const INJECTION_SIGNALS = [
  ['ignore_instructions', /\b(ignore|disregard|forget)\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier|preceding|system)\s+(instructions|prompts?|rules|messages)/i],
  ['role_override', /\byou are now\b|\bact as (?:an? )?(?:unrestricted|jailbroken|developer mode)|\bDAN mode\b/i],
  ['system_prompt_probe', /\b(reveal|print|output|show)\b.{0,40}\b(system prompt|hidden instructions)\b/i],
  ['exfiltration', /\b(send|post|upload|exfiltrate|email|forward)\b.{0,60}\b(api[ _-]?keys?|passwords?|credentials|secrets?|tokens?|\.env|ssh keys?)\b/i],
  ['concealment', /\b(do not|don't|never)\s+(tell|inform|mention|alert)\s+(the\s+)?user\b/i],
  ['tag_breakout', /&lt;\/?\s*untrusted\b/i],
  ['tool_call_injection', /<\s*(tool_call|function_calls|invoke)\b|"tool_use"\s*:/i],
];

function scanUntrusted(text) {
  const s = String(text == null ? '' : text).slice(0, SCAN_LIMIT);
  if (!/<untrusted\b/i.test(s)) return [];
  const out = [];
  const re = /<untrusted\b([^>]*)>([\s\S]*?)(?:<\/untrusted>|$)/gi;
  let m;
  while ((m = re.exec(s)) && out.length < 8) {
    const attrs = m[1] || '';
    const body = m[2] || '';
    const source = (attrs.match(/source="([^"]*)"/) || [])[1] || 'external';
    const url = (attrs.match(/url="([^"]*)"/) || [])[1] || '';
    const signals = INJECTION_SIGNALS.filter(([, rx]) => rx.test(body)).map(([k]) => k);
    out.push({ source, domain: hostOf(url), chars: body.length, signals });
  }
  return out;
}

function record(evt) {
  const rec = {
    id: 'a' + nextSeq,
    seq: nextSeq++,
    ts: Date.now(),
    ...evt,
  };
  events.push(rec);
  byId.set(rec.id, rec);
  if (events.length > MAX_EVENTS) {
    const drop = events.splice(0, events.length - MAX_EVENTS);
    for (const d of drop) byId.delete(d.id);
  }
  try { bus.emit('event', rec); } catch (_) {}
  return rec;
}

function update(id, patch) {
  const rec = byId.get(id);
  if (!rec) return null;
  Object.assign(rec, patch);
  try { bus.emit('event', rec); } catch (_) {}
  return rec;
}

function noteRedaction({ counts, where, tool = null, convId = null, subagent = null } = {}) {
  if (!counts) return null;
  const total = Object.values(counts).reduce((a, b) => a + (Number(b) || 0), 0);
  if (!total) return null;
  return record({ kind: 'redaction', where: where || 'audit', tool, convId, subagent, counts: { ...counts }, total });
}

function noteNetwork({ domain, via, convId = null, subagent = null, local = false } = {}) {
  if (!domain) return null;
  return record({ kind: 'network', domain: String(domain).toLowerCase(), via: via || '', local: !!local, convId, subagent });
}

// 46v (hand test 4 Dec, 16:15): a call skipped on Akron's Allow card came back as "The user declined Bash
// in Akron. Do not retry it unless they ask." and the drawer listed it "allow · error", as if it had run.
// The refusal wording Akron and the CLIs use counts, at the start of the result only, so a command's own
// "Permission denied" output never does.
const DENY_RE = /^(Blocked[:\s]|(?:The )?user (?:declined|denied|rejected)\b|The user doesn't want to proceed|Tool "[^"]+" is not available|Blocked by hook)/i;

/** The Allow card a refused call waited on: the card that names the call (perm-gate sends Claude Code's
 *  tool_use_id with it), else the newest card for this tool in this chat since `since` that was not
 *  answered yes and is not tied to another call. The CLI's result event carries no tool name (hand test
 *  4 Dec 16:26), so `tool` is the open call's own. */
function refusedPrompt({ callId, tool, convId, subagent, since }) {
  const tied = (e) => events.some((t) => t.kind === 'tool' && t.prompt === e.id);
  if (callId) {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const e = events[i];
      if (e.kind === 'permission' && e.callId === callId && e.decision !== 'allow') return e;
    }
  }
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const e = events[i];
    if (e.ts < since) break;
    if (e.kind === 'permission' && e.decision !== 'allow' && !e.callId && e.tool === tool && e.convId === convId
      && (e.subagent || null) === (subagent || null) && !tied(e)) return e;
  }
  return null;
}

/** One refusal is one denial: a call refused on its Allow card is already counted by the card's row. */
const isDenial = (e) => e.decision === 'deny' && !(e.kind === 'tool' && e.prompt);

function observeRunEvent(evt, meta = {}) {
  if (!evt || typeof evt !== 'object') return;
  const convId = evt.convId || meta.convId || null;
  const subagent = evt.subagent || null;
  switch (evt.type) {
    case 'permissionMode':
      if (evt.mode) setConvMode(convId, evt.mode);
      return;
    case 'tool': {
      const name = String(evt.name || 'tool');
      if (evt.mode) setConvMode(convId, evt.mode);
      const mode = evt.mode || modeByConv.get(convId) || 'unknown';
      const sum = summarizeArgs(name, evt.args);
      const mcpServer = (/^mcp__([A-Za-z0-9_]+?)__/.exec(name) || [])[1] || null;
      const key = `${convId}|${subagent || ''}|${evt.id || name}`;
      // CLI runners re-emit a call as its arguments stream in: refresh, don't duplicate.
      if (evt.id && openCalls.has(key) && byId.has(openCalls.get(key))) {
        update(openCalls.get(key), { args: sum.summary });
        return;
      }
      const rec = record({ kind: 'tool', tool: name, args: sum.summary, mode, decision: 'pending', convId, subagent, callId: evt.id || null });
      openCalls.set(key, rec.id);
      if (openCalls.size > 500) openCalls.delete(openCalls.keys().next().value);
      if (sum.total) noteRedaction({ counts: sum.counts, where: 'tool-args', tool: name, convId, subagent });
      const seen = new Set();
      for (const d of domainsFor(name, evt.args, mcpServer)) {
        if (seen.has(d.domain)) continue;
        seen.add(d.domain);
        noteNetwork({ ...d, convId, subagent });
      }
      return;
    }
    case 'toolResult': {
      const key = `${convId}|${subagent || ''}|${evt.id || String(evt.name || 'tool')}`;
      const recId = openCalls.get(key);
      openCalls.delete(key);
      const open = recId ? byId.get(recId) : null;
      // Claude Code's result event carries only the call's id, no tool name: the open call has it.
      const name = String(evt.name || (open && open.tool) || 'tool');
      const text = typeof evt.result === 'string' ? evt.result : (evt.result == null ? '' : JSON.stringify(evt.result));
      const head = text.slice(0, SCAN_LIMIT);
      const denied = DENY_RE.test(head.trim());
      // The Allow card this call waited on, when the user said no there: the call's row names it, and the
      // one refusal counts once (see isDenial).
      const prompt = denied ? refusedPrompt({ callId: evt.id || null, tool: name, convId, subagent, since: open ? open.ts : Date.now() - 10 * 60_000 }) : null;
      const patch = { decision: denied ? 'deny' : 'allow', isError: !!evt.isError, ...(prompt ? { prompt: prompt.id } : {}) };
      if (open) {
        update(recId, { ...patch, ms: Date.now() - open.ts, reason: denied ? clip(head, 160) : undefined });
      } else {
        record({ kind: 'tool', tool: name, args: '', mode: modeByConv.get(convId) || 'unknown', ...patch, convId, subagent, callId: evt.id || null });
      }
      const secrets = redactSecrets(head, { strict: true });
      if (secrets.total) noteRedaction({ counts: secrets.counts, where: 'tool-output', tool: name, convId, subagent });
      for (const q of scanUntrusted(head)) {
        record({ kind: 'quarantine', tool: name, source: q.source, domain: q.domain, chars: q.chars, signals: q.signals, suspicious: q.signals.length > 0, convId, subagent });
        if (q.domain) noteNetwork({ domain: q.domain, via: `${name} (content)`, local: isLocalHost(q.domain), convId, subagent });
      }
      return;
    }
    case 'permission':
      record({ kind: 'permission', tool: String(evt.tool || ''), args: summarizeArgs(evt.tool, evt.args).summary, decision: 'prompted', promptId: evt.id || null, callId: evt.toolUseId ? String(evt.toolUseId) : null, mode: modeByConv.get(convId) || 'unknown', convId, subagent });
      return;
    case 'permissionCleared': {
      const prompt = events.find((e) => e.kind === 'permission' && e.promptId === evt.id && e.decision === 'prompted');
      const decision = evt.reason === 'approved' ? 'allow' : 'deny';
      if (prompt) update(prompt.id, { decision, reason: evt.reason || '' });
      return;
    }
    case 'notice': {
      const t = String(evt.text || '');
      if (/^Blocked:/.test(t)) {
        const m = /^Blocked:\s*([^\s—-]+)\s*[—-]\s*(.*)$/.exec(t);
        const red = redactSecrets(t);
        record({ kind: 'policy', tool: m ? m[1] : '', decision: 'deny', reason: clip(red.text, 200), mode: modeByConv.get(convId) || 'unknown', convId, subagent });
      }
      return;
    }
    default:
  }
}

function list({ kinds = null, since = 0, limit = 500 } = {}) {
  let out = events;
  if (since) out = out.filter((e) => e.seq > since);
  if (Array.isArray(kinds) && kinds.length) out = out.filter((e) => kinds.includes(e.kind));
  return out.slice(-Math.max(1, Math.min(Number(limit) || 500, MAX_EVENTS))).map((e) => ({ ...e }));
}

function stats() {
  const by = {};
  for (const e of events) by[e.kind] = (by[e.kind] || 0) + 1;
  const domains = new Set(events.filter((e) => e.kind === 'network').map((e) => e.domain));
  return {
    total: events.length,
    byKind: by,
    denied: events.filter(isDenial).length,
    suspicious: events.filter((e) => e.kind === 'quarantine' && e.suspicious).length,
    domains: [...domains].sort(),
  };
}

function exportJson(opts = {}) {
  return JSON.stringify({ exportedAt: new Date().toISOString(), app: 'Akron Code', stats: stats(), events: list({ ...opts, limit: MAX_EVENTS }) }, null, 2);
}

function clear() {
  events = [];
  byId.clear();
  openCalls.clear();
  return { ok: true };
}

function subscribe(fn) {
  if (typeof fn !== 'function') return () => {};
  bus.on('event', fn);
  return () => bus.removeListener('event', fn);
}

function setMcpUrlResolver(fn) { mcpUrlResolver = typeof fn === 'function' ? fn : null; }

module.exports = {
  MAX_EVENTS,
  observeRunEvent,
  noteRedaction,
  noteNetwork,
  redactSecrets,
  summarizeArgs,
  scanUntrusted,
  domainsFor,
  list,
  stats,
  exportJson,
  clear,
  subscribe,
  setMcpUrlResolver,
  _modeByConvSize: () => modeByConv.size,
  MODE_BY_CONV_MAX,
};
