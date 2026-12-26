'use strict';
// Akron CyberHunt: the security-research model for verified cybersecurity companies.
//
// It appears as a model option only when the signed licence says this account holds a seat in a
// company akroncode.dev verified (claim `cy`, electron/license.js status().cyber). Replies come from
// POST /api/app/cyberhunt/chat (to the organisation's region server when it has one), which checks
// the verification, the seat, blocks and limits again on every call; no key is on this computer.
// The agent uses it through the `cyberhunt` transport (providertransport.js) like any model: it sends the
// normal tool definitions, the model's tool calls come back and run here through the usual agent loop and
// permission prompts, and each tool step is a new proxy call that is checked again (a company revoked
// mid-turn is refused on its next step).

const MODEL_ID = 'akron-cyberhunt';
const NOT_VERIFIED = 'Akron CyberHunt is available only to verified cybersecurity companies. Your organisation can apply at akroncode.dev → Organisation → CyberHunt.';

let licenseModule = null; // tests
const lic = () => licenseModule || require('./license');
function _setLicense(m) { licenseModule = m; }

/** Is the CyberHunt option shown for this account right now? */
function available() {
  try { return Boolean(lic().status().cyber); } catch (_) { return false; }
}

/** The provider row the model picker adds (null when not verified). Tools run here, under the usual permission prompts. */
function providerRow() {
  if (!available()) return null;
  return { label: 'Akron CyberHunt', model: MODEL_ID, transport: 'cyberhunt', baseURL: '', apiKey: '', oauthProvider: '', oauth: false, supportsTools: true, maxTools: MAX_TOOLS, contextWindow: 128000 };
}

function status() {
  const on = available();
  return { available: on, provider: on ? providerRow() : null, message: on ? '' : NOT_VERIFIED };
}

// The proxy's request limits (website/app/lib/cyberhunt.js LIMITS); this side trims to fit so a long
// agent turn is never refused for its size.
const MAX_TOOLS = 128;
const LIMITS = Object.freeze({ messages: 200, messageChars: 32000, totalChars: 400000, toolCallsPerMessage: 32, toolChars: 16000, toolsChars: 200000 });
const NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const ID_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

const textOf = (content) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.map((p) => {
    if (typeof p === 'string') return p;
    if (!p || typeof p !== 'object') return '';
    if (typeof p.text === 'string') return p.text;
    return p.type === 'image_url' || p.type === 'image' ? '[image]' : '';
  }).filter(Boolean).join('\n') : '');
const clip = (t) => String(t || '').replace(/\u0000/g, '').slice(0, LIMITS.messageChars);

/** The text-only form (no tools): system/user/assistant text, tool results as user text. (pure; tested) */
function flatten(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || !['system', 'user', 'assistant', 'tool'].includes(m.role)) continue;
    let text = textOf(m.content);
    if (m.role === 'tool') text = `Tool result: ${text}`;
    text = clip(text);
    if (!text.trim()) continue;
    const role = m.role === 'tool' ? 'user' : m.role;
    const prev = out[out.length - 1];
    if (prev && prev.role === role && role !== 'system') prev.content = (prev.content + '\n\n' + text).slice(0, LIMITS.messageChars);
    else out.push({ role, content: text });
  }
  while (out.length && out[out.length - 1].role !== 'user') out.pop();
  return out;
}

/**
 * The OpenAI tool shape the proxy passes to the model: assistant tool_calls and `tool` results, each result
 * answering a call of the assistant message before it. A call with a name the proxy cannot take, and any
 * result without its call, become text; a call left without a result gets an empty one. (pure; tested)
 */
function structured(messages) {
  const out = [];
  let pending = null; // { ids: Map(origId -> proxyId), answered: Set(proxyId), calls: [] }
  let seq = 0;
  const closePending = () => {
    if (!pending) return;
    for (const c of pending.calls) if (!pending.answered.has(c.id)) out.push({ role: 'tool', tool_call_id: c.id, content: '(no result)' });
    pending = null;
  };
  const pushText = (role, text) => {
    const t = clip(text);
    if (!t.trim()) return;
    const prev = out[out.length - 1];
    if (prev && prev.role === role && role === 'user') prev.content = (prev.content + '\n\n' + t).slice(0, LIMITS.messageChars);
    else out.push({ role, content: t });
  };
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m || typeof m !== 'object') continue;
    if (m.role === 'tool') {
      const id = pending && pending.ids.get(String(m.tool_call_id || ''));
      if (id && !pending.answered.has(id)) { pending.answered.add(id); out.push({ role: 'tool', tool_call_id: id, content: clip(textOf(m.content)) }); } else {
        closePending();
        pushText('user', `Tool result: ${textOf(m.content)}`);
      }
      continue;
    }
    closePending();
    if (m.role === 'system' || m.role === 'user') { pushText(m.role === 'system' ? 'system' : 'user', textOf(m.content)); continue; }
    if (m.role !== 'assistant') continue;
    const rawCalls = Array.isArray(m.tool_calls) ? m.tool_calls.filter((c) => c && c.function) : [];
    const text = textOf(m.content);
    const usable = rawCalls.length > 0 && rawCalls.length <= LIMITS.toolCallsPerMessage && rawCalls.every((c) => NAME_RE.test(String(c.function.name || '')));
    if (!usable) {
      const said = [text, ...rawCalls.map((c) => `Called ${c.function.name || 'a tool'} ${typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments || {})}`.trim())].filter(Boolean).join('\n');
      pushText('assistant', said);
      continue;
    }
    const ids = new Map();
    const calls = rawCalls.map((c) => {
      const orig = String(c.id || '');
      const id = ID_RE.test(orig) && ![...ids.values()].includes(orig) ? orig : `call_${++seq}`;
      if (orig) ids.set(orig, id);
      const args = typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments || {});
      return { id, type: 'function', function: { name: String(c.function.name), arguments: args.slice(0, LIMITS.messageChars) } };
    });
    out.push({ role: 'assistant', content: clip(text), tool_calls: calls });
    pending = { ids, answered: new Set(), calls };
  }
  closePending();
  while (out.length && out[out.length - 1].role !== 'user' && out[out.length - 1].role !== 'tool') out.pop();
  // Trailing tool results whose assistant was popped cannot happen: an assistant with calls is always followed by its results.
  return out;
}

const sizeOf = (m) => (m.content ? m.content.length : 0) + (m.tool_calls ? m.tool_calls.reduce((n, c) => n + c.function.arguments.length, 0) : 0);

/** Keeps the system messages and the newest turns within the proxy's limits, starting at a user message. (pure; tested) */
function fit(list) {
  const system = list.filter((m) => m.role === 'system');
  const rest = list.filter((m) => m.role !== 'system');
  let budget = LIMITS.totalChars - system.reduce((n, m) => n + sizeOf(m), 0);
  let room = LIMITS.messages - system.length;
  let start = rest.length;
  while (start > 0 && room > 0 && sizeOf(rest[start - 1]) <= budget) { start -= 1; budget -= sizeOf(rest[start]); room -= 1; }
  // Never begin inside a tool step: move forward to a user message.
  while (start < rest.length && rest[start].role !== 'user') start += 1;
  let kept = rest.slice(start);
  if (!kept.length) {
    // The newest turn alone is over the limits: keep it from its user message and shorten the tool results.
    const lastUser = rest.map((m) => m.role).lastIndexOf('user');
    kept = lastUser >= 0 ? rest.slice(lastUser) : rest;
    const max = LIMITS.messages - system.length;
    if (kept.length > max) {
      // Too many steps: the request and the NEWEST steps stay (each from its assistant message on). Keeping the oldest
      // ones gave the model the same old state at every step, so a long turn never ended.
      let from = kept.length - (max - 1);
      while (from < kept.length && kept[from].role !== 'assistant') from += 1;
      kept = [kept[0], ...kept.slice(from)];
    }
    kept = kept.map((m) => ({ ...m }));
    const results = kept.filter((m) => m.role === 'tool');
    const fixed = kept.reduce((n, m) => n + (m.role === 'tool' ? 0 : sizeOf(m)), 0);
    const each = Math.max(200, Math.floor((LIMITS.totalChars - system.reduce((n, m) => n + sizeOf(m), 0) - fixed) / Math.max(1, results.length)));
    for (const m of results) if (m.content.length > each) m.content = m.content.slice(0, each - 30) + '\n…(shortened for CyberHunt)';
  }
  return [...system, ...kept];
}

/** The agent's messages in the form the proxy accepts. With `tools`, tool calls and results keep their shape. (pure; tested) */
function toProxyMessages(messages, { tools = false } = {}) {
  if (!tools) return fit(flatten(messages));
  return fit(structured(messages));
}

/** The agent's tool definitions as OpenAI function tools, within the proxy's limits (count and size). (pure; tested) */
function toProxyTools(tools) {
  const out = [];
  const names = new Set();
  let total = 0;
  for (const t of Array.isArray(tools) ? tools : []) {
    if (out.length >= MAX_TOOLS) break;
    const fn = t && (t.function || t);
    const name = fn && String(fn.name || '');
    if (!NAME_RE.test(name) || names.has(name)) continue;
    const parameters = fn.parameters && typeof fn.parameters === 'object' && !Array.isArray(fn.parameters) ? fn.parameters
      : (fn.input_schema && typeof fn.input_schema === 'object' ? fn.input_schema : { type: 'object', properties: {} });
    const def = { type: 'function', function: { name, description: String(fn.description || '').slice(0, 4000), parameters } };
    const size = JSON.stringify(def).length;
    if (size > LIMITS.toolChars || total + size > LIMITS.toolsChars) continue; // too big for the proxy: not offered (still in the app)
    total += size;
    names.add(name);
    out.push(def);
  }
  return out;
}

/** One reply from the proxy. Throws with a readable message (and .code) when refused. */
async function chat(messages, { maxTokens, tools, signal } = {}) {
  if (!available()) { const e = new Error(NOT_VERIFIED); e.code = 'cyber_not_verified'; throw e; }
  const defs = toProxyTools(tools);
  const list = toProxyMessages(messages, { tools: defs.length > 0 });
  if (!list.length) throw new Error('Nothing to send to CyberHunt: end with a message from the user.');
  const j = await lic().orgCall('POST', '/api/app/cyberhunt/chat', { messages: list, ...(defs.length ? { tools: defs } : {}), ...(maxTokens ? { max_tokens: Math.min(16000, Number(maxTokens) || 0) } : {}) }, { timeoutMs: 240000, signal: signal || null });
  const toolCalls = Array.isArray(j && j.tool_calls) ? j.tool_calls.filter((c) => c && c.function && NAME_RE.test(String(c.function.name || ''))).map((c) => ({
    id: String(c.id || ''), type: 'function', function: { name: String(c.function.name), arguments: typeof c.function.arguments === 'string' ? c.function.arguments : JSON.stringify(c.function.arguments || {}) },
  })) : [];
  return { content: String((j && j.content) || ''), toolCalls, finishReason: toolCalls.length ? 'tool_calls' : String((j && j.finish_reason) || 'stop'), usage: (j && j.usage) || {} };
}

/** providertransport adapter: same contract as every other transport; tool calls go back to the agent loop. */
async function chatAdapter(provider, messages, tools, onDelta, signal, maxTokensOverride) {
  if (signal && signal.aborted) throw new Error('aborted');
  const r = await chat(messages, { maxTokens: maxTokensOverride || (provider && provider.maxTokens) || 0, tools, signal });
  if (signal && signal.aborted) throw new Error('aborted');
  if (r.content && typeof onDelta === 'function') onDelta(r.content, false);
  return { role: 'assistant', content: r.content, tool_calls: r.toolCalls, finish_reason: r.finishReason, model: MODEL_ID, usage: { prompt_tokens: Number(r.usage.prompt_tokens) || 0, completion_tokens: Number(r.usage.completion_tokens) || 0 } };
}

module.exports = { MODEL_ID, NOT_VERIFIED, MAX_TOOLS, LIMITS, available, providerRow, status, toProxyMessages, toProxyTools, chat, chatAdapter, _setLicense };
