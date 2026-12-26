'use strict';
/**
 * Shared pieces of the provider adapters. A provider is the one thing SwoopDive needs from a host to
 * think; everything here is plain Node (global fetch), no Akron import, no key ever logged.
 *
 *   provider = {
 *     id, kind, model,
 *     complete({ messages, tools, maxTokens, temperature, signal, onDelta }) → { text, toolCalls, usage, ms, model }
 *     warm()        optional: one tiny request so the first real call is not a cold start
 *     realtime      optional: { available(), open({ instructions, tools, onEvent }) } (Gemini Live, OpenAI Realtime)
 *   }
 *   messages  OpenAI chat shape: { role: system|user|assistant|tool, content: string | [{type:'text',text} | {type:'image_url',image_url:{url}}] }
 *   tools     [{ name, description, parameters (JSON schema) }]
 *   toolCalls [{ id, name, args (object) }]
 */

class ProviderError extends Error {
  constructor(message, { code = 'provider', status = 0, retryable = false } = {}) { super(message); this.name = 'ProviderError'; this.code = code; this.status = status; this.retryable = retryable; }
}

/** Text of a message's content (image parts dropped). */
function textOf(content) {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.filter((p) => p && p.type === 'text').map((p) => String(p.text || '')).join('\n');
  return String(content);
}
/** Image parts of a message's content as `{ mimeType, data }` (base64), from data URLs. */
function imagesOf(content) {
  if (!Array.isArray(content)) return [];
  const out = [];
  for (const p of content) {
    const url = p && p.type === 'image_url' && p.image_url ? String(p.image_url.url || '') : '';
    const m = /^data:([^;,]+);base64,(.+)$/s.exec(url);
    if (m) out.push({ mimeType: m[1], data: m[2] });
  }
  return out;
}
/** Split the system messages off (joined), keep the rest in order. */
function splitSystem(messages) {
  const sys = []; const rest = [];
  for (const m of messages || []) { if (!m) continue; if (m.role === 'system') sys.push(textOf(m.content)); else rest.push(m); }
  return { system: sys.join('\n\n'), rest };
}

/** Read a fetch Response body as Server-Sent Events; yields each `data:` payload (string). */
async function* sseEvents(res, signal = null) {
  const dec = new TextDecoder();
  let buf = '';
  for await (const chunk of res.body) {
    if (signal && signal.aborted) return;
    buf += dec.decode(chunk, { stream: true });
    let idx;
    while ((idx = buf.indexOf('\n\n')) >= 0 || (idx = buf.indexOf('\r\n\r\n')) >= 0) {
      const raw = buf.slice(0, idx);
      buf = buf.slice(idx + (buf[idx] === '\r' ? 4 : 2));
      const data = raw.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
      if (data) yield data;
    }
  }
  const tail = buf.split(/\r?\n/).filter((l) => l.startsWith('data:')).map((l) => l.slice(5).replace(/^ /, '')).join('\n');
  if (tail) yield tail;
}

/** POST JSON; a non-2xx answer is a ProviderError with the status and the first 300 characters of the body. */
async function postJson(url, { headers = {}, body, signal = null, fetchImpl = null, timeoutMs = 0 } = {}) {
  const f = fetchImpl || globalThis.fetch;
  if (typeof f !== 'function') throw new ProviderError('fetch is not available in this runtime', { code: 'no_fetch' });
  let timer = null;
  let sig = signal;
  if (timeoutMs > 0) {
    const ac = new AbortController();
    timer = setTimeout(() => ac.abort(), timeoutMs);
    if (signal) signal.addEventListener('abort', () => ac.abort(), { once: true });
    sig = ac.signal;
  }
  let res;
  try {
    res = await f(url, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }, body: JSON.stringify(body), signal: sig });
  } catch (e) {
    if (timer) clearTimeout(timer);
    if (sig && sig.aborted && !(signal && signal.aborted)) throw new ProviderError('the model did not answer in time', { code: 'timeout', retryable: true });
    throw new ProviderError(`could not reach the model: ${String(e && e.message || e).slice(0, 160)}`, { code: 'network', retryable: true });
  }
  if (!res.ok) {
    if (timer) clearTimeout(timer);
    let text = '';
    try { text = (await res.text()).slice(0, 300); } catch (_) {}
    const status = res.status;
    const code = status === 401 || status === 403 ? 'auth' : status === 404 ? 'not_found' : status === 429 ? 'rate_limit' : status >= 500 ? 'server' : 'http';
    throw new ProviderError(`HTTP ${status} from the model${text ? `: ${text.replace(/\s+/g, ' ')}` : ''}`, { code, status, retryable: status === 429 || status >= 500 });
  }
  return { res, done: () => { if (timer) clearTimeout(timer); } };
}

/** Parse JSON tool arguments that may arrive as a string (or broken: then `{}` plus the raw text). */
function parseArgs(a) {
  if (a && typeof a === 'object') return a;
  const s = String(a == null ? '' : a).trim();
  if (!s) return {};
  try { return JSON.parse(s); } catch (_) { return { _raw: s }; }
}

/** Tool-call accumulator for streamed deltas keyed by index. */
function toolCallCollector() {
  const byIndex = new Map();
  return {
    add(idx, { id, name, args }) {
      const k = Number(idx) || 0;
      const cur = byIndex.get(k) || { id: '', name: '', args: '' };
      if (id) cur.id = id;
      if (name) cur.name += name;
      if (args) cur.args += args;
      byIndex.set(k, cur);
    },
    list() { return [...byIndex.keys()].sort((a, b) => a - b).map((k) => { const c = byIndex.get(k); return { id: c.id || `call_${k}`, name: c.name, args: parseArgs(c.args) }; }).filter((c) => c.name); },
  };
}

module.exports = { ProviderError, textOf, imagesOf, splitSystem, sseEvents, postJson, parseArgs, toolCallCollector };
