'use strict';
/**
 * The generic adapter: any server that speaks the OpenAI chat-completions API (OpenAI itself, Ollama,
 * vLLM, LM Studio, OpenRouter, ullmapi and the like). Base URL + key + model id; streamed; tools as
 * `tools` / `tool_calls`. A base URL is normalised to end in one slash so `chat/completions` resolves.
 */
const { ProviderError, sseEvents, postJson, toolCallCollector, parseArgs } = require('./base');

function normalizeBase(u, fallback) {
  let s = String(u || fallback || '').trim();
  if (!s) throw new ProviderError('a base URL is needed', { code: 'config' });
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  return s.replace(/\/+$/, '') + '/';
}

/**
 * @param {object} o
 * @param {string} o.baseUrl   e.g. https://api.example.com/v1
 * @param {string} [o.apiKey]  sent as `Authorization: Bearer …`; optional for a local server
 * @param {string} o.model
 * @param {object} [o.headers] extra headers
 * @param {function} [o.fetch] fetch implementation (tests)
 * @param {string} [o.kind]    'openai-compatible' (default), 'openai', 'ollama' — for the record only
 * @param {number} [o.timeoutMs] per request (default 60 s)
 */
function createOpenAICompatible({ baseUrl, apiKey = '', model, headers = {}, fetch: fetchImpl = null, kind = 'openai-compatible', name = '', timeoutMs = 60000, now = Date.now } = {}) {
  const base = normalizeBase(baseUrl, '');
  if (!model) throw new ProviderError('a model id is needed', { code: 'config' });
  const hdrs = () => ({ ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}), ...headers });
  const url = base + 'chat/completions';

  function toolsOut(tools) {
    if (!Array.isArray(tools) || !tools.length) return undefined;
    return tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} } } }));
  }

  async function complete({ messages, tools = null, maxTokens = 400, temperature = 0, signal = null, onDelta = null, stream = true } = {}) {
    const t0 = now();
    const body = { model, messages, max_tokens: maxTokens, temperature, stream };
    const tl = toolsOut(tools);
    if (tl) body.tools = tl;
    if (stream) body.stream_options = { include_usage: true };
    const { res, done } = await postJson(url, { headers: hdrs(), body, signal, fetchImpl, timeoutMs });
    try {
      if (!stream || !/text\/event-stream/i.test(res.headers.get('content-type') || '')) {
        const j = await res.json();
        const ch = (j.choices && j.choices[0]) || {};
        const msg = ch.message || {};
        const text = String(msg.content || '');
        if (text && onDelta) { try { onDelta(text); } catch (_) {} }
        const toolCalls = (msg.tool_calls || []).map((c, i) => ({ id: c.id || `call_${i}`, name: c.function && c.function.name, args: parseArgs(c.function && c.function.arguments) })).filter((c) => c.name);
        return { text, toolCalls, usage: j.usage || null, ms: now() - t0, model: j.model || model, finish: ch.finish_reason || '' };
      }
      let text = '';
      let usage = null;
      let finish = '';
      let seenModel = '';
      const tc = toolCallCollector();
      for await (const data of sseEvents(res, signal)) {
        if (data === '[DONE]') break;
        let j; try { j = JSON.parse(data); } catch (_) { continue; }
        if (j.usage) usage = j.usage;
        if (j.model) seenModel = j.model;
        if (j.error) throw new ProviderError(String(j.error.message || j.error), { code: 'server' });
        const ch = (j.choices && j.choices[0]) || null;
        if (!ch) continue;
        if (ch.finish_reason) finish = ch.finish_reason;
        const d = ch.delta || {};
        if (d.content) { text += d.content; if (onDelta) { try { onDelta(d.content); } catch (_) {} } }
        if (Array.isArray(d.tool_calls)) for (const c of d.tool_calls) tc.add(c.index, { id: c.id, name: c.function && c.function.name, args: c.function && c.function.arguments });
      }
      return { text, toolCalls: tc.list(), usage, ms: now() - t0, model: seenModel || model, finish };
    } finally { done(); }
  }

  /** A one-token request: opens the connection and loads the model (local servers) before the first real turn. */
  async function warm({ signal = null } = {}) {
    const t0 = now();
    try { await complete({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 1, stream: false, signal }); } catch (e) { if (e && e.code === 'auth') throw e; }
    return { ms: now() - t0 };
  }

  /** The server's model list (ids), for a picker; empty when the server has none. */
  async function listModels({ signal = null } = {}) {
    const f = fetchImpl || globalThis.fetch;
    const res = await f(base + 'models', { headers: hdrs(), signal });
    if (!res.ok) throw new ProviderError(`HTTP ${res.status} listing models`, { code: res.status === 401 ? 'auth' : 'http', status: res.status });
    const j = await res.json();
    return (Array.isArray(j.data) ? j.data : Array.isArray(j.models) ? j.models : []).map((m) => String(m.id || m.name || '')).filter(Boolean);
  }

  return { id: name || `${kind}:${model}`, kind, model, baseUrl: base, complete, warm, listModels, streams: true, supportsTools: true, supportsImages: true };
}

module.exports = { createOpenAICompatible, normalizeBase };
