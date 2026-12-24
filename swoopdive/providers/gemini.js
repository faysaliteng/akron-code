'use strict';
/**
 * Google Gemini adapter: `streamGenerateContent` over SSE for turns (system instruction, inline images,
 * function declarations → functionCall parts), and the Live API websocket for the realtime path
 * (video frames + microphone in, function calls out), through ./realtime.
 */
const { ProviderError, textOf, imagesOf, splitSystem, sseEvents, postJson, parseArgs } = require('./base');
const { createRealtime } = require('./realtime');

function toContents(rest) {
  const out = [];
  for (const m of rest) {
    const role = m.role === 'assistant' ? 'model' : 'user';
    const parts = [];
    if (m.role === 'tool') parts.push({ functionResponse: { name: String(m.name || 'tool'), response: { result: textOf(m.content) } } });
    else {
      const text = textOf(m.content);
      if (text) parts.push({ text });
      for (const im of imagesOf(m.content)) parts.push({ inlineData: { mimeType: im.mimeType, data: im.data } });
      if (m.role === 'assistant' && Array.isArray(m.tool_calls)) for (const c of m.tool_calls) parts.push({ functionCall: { name: c.function ? c.function.name : c.name, args: parseArgs(c.function ? c.function.arguments : c.args) } });
    }
    if (!parts.length) parts.push({ text: ' ' });
    const last = out[out.length - 1];
    if (last && last.role === role) last.parts.push(...parts); else out.push({ role, parts });
  }
  return out;
}

function createGemini({ apiKey, model = 'gemini-3-flash', baseUrl = 'https://generativelanguage.googleapis.com', liveModel = 'gemini-2.5-flash-native-audio-preview', fetch: fetchImpl = null, WebSocketImpl = null, headers = {}, timeoutMs = 60000, now = Date.now } = {}) {
  if (!apiKey) throw new ProviderError('Gemini needs an API key', { code: 'config' });
  const base = String(baseUrl).replace(/\/+$/, '');
  // The key goes in a header, never in the URL (URLs end up in logs).
  const hdrs = () => ({ 'x-goog-api-key': apiKey, ...headers });

  async function complete({ messages, tools = null, maxTokens = 400, temperature = 0, signal = null, onDelta = null, stream = true } = {}) {
    const t0 = now();
    const { system, rest } = splitSystem(messages);
    const body = { contents: toContents(rest), generationConfig: { maxOutputTokens: maxTokens, temperature } };
    if (system) body.systemInstruction = { parts: [{ text: system }] };
    if (Array.isArray(tools) && tools.length) body.tools = [{ functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description || '', parameters: t.parameters || { type: 'object', properties: {} } })) }];
    const url = `${base}/v1beta/models/${encodeURIComponent(model)}:${stream ? 'streamGenerateContent?alt=sse' : 'generateContent'}`;
    const { res, done } = await postJson(url, { headers: hdrs(), body, signal, fetchImpl, timeoutMs });
    try {
      const take = (j, text, calls) => {
        const cand = j.candidates && j.candidates[0];
        const parts = (cand && cand.content && cand.content.parts) || [];
        for (const p of parts) {
          if (p.text) { text.v += p.text; if (onDelta) { try { onDelta(p.text); } catch (_) {} } }
          if (p.functionCall) calls.push({ id: p.functionCall.id || `call_${calls.length}`, name: p.functionCall.name, args: p.functionCall.args || {} });
        }
        return cand && cand.finishReason ? cand.finishReason : '';
      };
      const text = { v: '' }; const calls = []; let usage = null; let finish = '';
      if (!stream) { const j = await res.json(); finish = take(j, text, calls); usage = j.usageMetadata || null; }
      else for await (const data of sseEvents(res, signal)) {
        let j; try { j = JSON.parse(data); } catch (_) { continue; }
        if (j.error) throw new ProviderError(String(j.error.message || 'error'), { code: 'server' });
        const f = take(j, text, calls); if (f) finish = f;
        if (j.usageMetadata) usage = j.usageMetadata;
      }
      return { text: text.v, toolCalls: calls, usage, ms: now() - t0, model, finish };
    } finally { done(); }
  }
  async function warm({ signal = null } = {}) {
    const t0 = now();
    try { await complete({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 1, stream: false, signal }); } catch (e) { if (e && e.code === 'auth') throw e; }
    return { ms: now() - t0 };
  }
  const p = { id: `gemini:${model}`, kind: 'gemini', model, baseUrl: base, complete, warm, streams: true, supportsTools: true, supportsImages: true };
  p.realtime = createRealtime({ backend: 'gemini', apiKey, model: liveModel, WebSocketImpl });
  return p;
}

module.exports = { createGemini, toContents };
