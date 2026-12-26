'use strict';
/**
 * Anthropic Messages API adapter: system as its own field, images as base64 blocks, tools with
 * `input_schema`, streamed through `content_block_start` / `content_block_delta` events.
 */
const { ProviderError, textOf, imagesOf, splitSystem, sseEvents, postJson, toolCallCollector, parseArgs } = require('./base');

function toBlocks(m) {
  if (m.role === 'tool') return [{ type: 'tool_result', tool_use_id: String(m.tool_call_id || ''), content: textOf(m.content) }];
  const blocks = [];
  const text = textOf(m.content);
  if (text) blocks.push({ type: 'text', text });
  for (const im of imagesOf(m.content)) blocks.push({ type: 'image', source: { type: 'base64', media_type: im.mimeType, data: im.data } });
  if (m.role === 'assistant' && Array.isArray(m.tool_calls)) for (const c of m.tool_calls) blocks.push({ type: 'tool_use', id: c.id, name: c.function ? c.function.name : c.name, input: parseArgs(c.function ? c.function.arguments : c.args) });
  return blocks.length ? blocks : [{ type: 'text', text: ' ' }];
}
/** Consecutive same-role messages are merged (the API wants strict alternation). */
function toMessages(rest) {
  const out = [];
  for (const m of rest) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    const blocks = toBlocks(m);
    const last = out[out.length - 1];
    if (last && last.role === role) last.content.push(...blocks); else out.push({ role, content: blocks });
  }
  return out;
}

/**
 * Claude 4.7 and later, and every 5.x, refuse `temperature` (a 400) and most of them always think first: the
 * thinking counts against max_tokens, so a small limit would end before the answer. Low effort keeps it quick.
 */
function newer(model) {
  const m = /claude-(?:opus|sonnet|haiku|fable|mythos)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(String(model || ''));
  return !!m && (Number(m[1]) > 4 || (Number(m[1]) === 4 && Number(m[2] || 0) >= 7));
}
const THINK_ROOM = 2048;

function createAnthropic({ apiKey, model = 'claude-sonnet-5-6', baseUrl = 'https://api.anthropic.com', version = '2023-06-01', fetch: fetchImpl = null, headers = {}, timeoutMs = 60000, now = Date.now } = {}) {
  if (!apiKey) throw new ProviderError('Anthropic needs an API key', { code: 'config' });
  const base = String(baseUrl).replace(/\/+$/, '');
  const hdrs = () => ({ 'x-api-key': apiKey, 'anthropic-version': version, ...headers });

  async function complete({ messages, tools = null, maxTokens = 400, temperature = 0, signal = null, onDelta = null, stream = true } = {}) {
    const t0 = now();
    const { system, rest } = splitSystem(messages);
    const body = newer(model)
      ? { model, max_tokens: maxTokens + THINK_ROOM, output_config: { effort: 'low' }, messages: toMessages(rest), stream }
      : { model, max_tokens: maxTokens, temperature, messages: toMessages(rest), stream };
    if (system) body.system = system;
    if (Array.isArray(tools) && tools.length) body.tools = tools.map((t) => ({ name: t.name, description: t.description || '', input_schema: t.parameters || { type: 'object', properties: {} } }));
    const { res, done } = await postJson(`${base}/v1/messages`, { headers: hdrs(), body, signal, fetchImpl, timeoutMs });
    try {
      if (!stream) {
        const j = await res.json();
        const text = (j.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
        if (text && onDelta) { try { onDelta(text); } catch (_) {} }
        const toolCalls = (j.content || []).filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name, args: b.input || {} }));
        return { text, toolCalls, usage: j.usage || null, ms: now() - t0, model: j.model || model, finish: j.stop_reason || '' };
      }
      let text = '';
      let usage = null;
      let finish = '';
      const tc = toolCallCollector();
      for await (const data of sseEvents(res, signal)) {
        let j; try { j = JSON.parse(data); } catch (_) { continue; }
        const t = j.type;
        if (t === 'error') throw new ProviderError(String((j.error && j.error.message) || 'error'), { code: 'server' });
        if (t === 'content_block_start' && j.content_block && j.content_block.type === 'tool_use') tc.add(j.index, { id: j.content_block.id, name: j.content_block.name });
        else if (t === 'content_block_delta' && j.delta) {
          if (j.delta.type === 'text_delta' && j.delta.text) { text += j.delta.text; if (onDelta) { try { onDelta(j.delta.text); } catch (_) {} } }
          else if (j.delta.type === 'input_json_delta') tc.add(j.index, { args: j.delta.partial_json || '' });
        } else if (t === 'message_delta') { if (j.usage) usage = { ...(usage || {}), ...j.usage }; if (j.delta && j.delta.stop_reason) finish = j.delta.stop_reason; }
        else if (t === 'message_start' && j.message && j.message.usage) usage = j.message.usage;
      }
      return { text, toolCalls: tc.list(), usage, ms: now() - t0, model, finish };
    } finally { done(); }
  }
  async function warm({ signal = null } = {}) {
    const t0 = now();
    try { await complete({ messages: [{ role: 'user', content: 'hi' }], maxTokens: 1, stream: false, signal }); } catch (e) { if (e && e.code === 'auth') throw e; }
    return { ms: now() - t0 };
  }
  return { id: `anthropic:${model}`, kind: 'anthropic', model, baseUrl: base, complete, warm, streams: true, supportsTools: true, supportsImages: true };
}

module.exports = { createAnthropic, toMessages, newer };
