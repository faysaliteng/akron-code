'use strict';
/**
 * Normalized token accounting & deterministic fallback estimation.
 * Ensures every provider response (Anthropic cache splits, Codex responses,
 * Gemini usageMetadata, or gateways omitting SSE `usage`) produces an accurate
 * non-zero `prompt_tokens` / `context_tokens` count for the Context Meter.
 */

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function estimateCharsTokens(chars) {
  const n = Number(chars) || 0;
  return n > 0 ? Math.max(1, Math.ceil(n / 3.8)) : 0;
}

function messageCharLength(m) {
  if (!m || typeof m !== 'object') return 0;
  let total = 0;
  if (typeof m.content === 'string') total += m.content.length;
  else if (Array.isArray(m.content)) {
    for (const part of m.content) {
      if (!part) continue;
      if (typeof part === 'string') total += part.length;
      else if (typeof part.text === 'string') total += part.text.length;
      else if (part.type === 'image_url' || part.type === 'image' || part.type === 'input_image') total += 4000;
      else {
        try { total += JSON.stringify(part).length; } catch (_) {}
      }
    }
  } else if (m.content != null) {
    try { total += JSON.stringify(m.content).length; } catch (_) {}
  }
  if (Array.isArray(m.tool_calls)) {
    try { total += JSON.stringify(m.tool_calls).length; } catch (_) {}
  }
  if (typeof m.reasoning_content === 'string') total += m.reasoning_content.length;
  return total;
}

function estimatePromptTokens(wireMessages = [], tools = null) {
  let chars = 0;
  for (const m of wireMessages || []) chars += messageCharLength(m);
  let toolTokens = 0;
  if (Array.isArray(tools) && tools.length) {
    try {
      const serialized = JSON.stringify(tools);
      toolTokens = estimateCharsTokens(serialized.length);
    } catch (_) {
      toolTokens = tools.length * 140;
    }
  }
  const msgTokens = estimateCharsTokens(chars);
  const total = msgTokens + toolTokens;
  return total > 0 ? Math.max(1, total) : 0;
}

function estimateAssistantTokens(msg) {
  if (!msg || typeof msg !== 'object') return 0;
  let chars = typeof msg.content === 'string' ? msg.content.length : 0;
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
    try { chars += JSON.stringify(msg.tool_calls).length; } catch (_) {}
  }
  if (typeof msg.reasoning_content === 'string') chars += msg.reasoning_content.length;
  return estimateCharsTokens(chars);
}

/**
 * Merge two usage payloads (e.g., Anthropic `message_start` + `message_delta`)
 * without wiping `input_tokens` or cache fields.
 */
function mergeUsageObjects(prev, next) {
  if (!prev || typeof prev !== 'object') return next && typeof next === 'object' ? { ...next } : null;
  if (!next || typeof next !== 'object') return { ...prev };
  const merged = { ...prev };
  for (const [k, v] of Object.entries(next)) {
    if (v == null) continue;
    if (typeof v === 'number') {
      if (v > 0 || !(k in merged)) merged[k] = v;
    } else {
      merged[k] = v;
    }
  }
  return merged;
}

/**
 * Normalize vendor usage into OpenAI-compatible fields while including
 * Anthropic cache-read / cache-creation tokens in `prompt_tokens` / `input_tokens`.
 * Falls back to deterministic estimation when a provider omits `usage`.
 */
function normalizeCallUsage(rawUsage, wireMessages = [], tools = null, assistantMsg = null) {
  const u = rawUsage && typeof rawUsage === 'object' ? { ...rawUsage } : {};

  // Anthropic reports uncached tail in `input_tokens` plus separate cache-read/creation
  // counters (sometimes nested under `cache_creation.ephemeral_*_input_tokens`).
  // OpenAI/Codex/Gemini report total input including cached in `prompt_tokens` / `input_tokens`
  // alongside `prompt_tokens_details.cached_tokens` / `input_tokens_details.cached_tokens` / `cachedContentTokenCount`.
  const baseIn = num(u.prompt_tokens) || num(u.input_tokens);
  const anthCacheRead = num(u.cache_read_input_tokens);
  const nestedCreation = u.cache_creation && typeof u.cache_creation === 'object'
    ? (num(u.cache_creation.ephemeral_5m_input_tokens) + num(u.cache_creation.ephemeral_1h_input_tokens))
    : 0;
  const cacheCreate = Math.max(num(u.cache_creation_input_tokens), nestedCreation);
  const otherCached = num(u.prompt_tokens_details && u.prompt_tokens_details.cached_tokens)
    + num(u.input_tokens_details && u.input_tokens_details.cached_tokens)
    + num(u.cachedContentTokenCount)
    + num(u.cached_tokens);
  const cacheRead = Math.max(anthCacheRead, otherCached);
  // `prompt_tokens` is the whole prompt, cached part included (OpenAI style, and
  // this function's own output). Adding the cache counters to it again counted
  // every cache read twice when a turn's usage was normalized a second time:
  // a Claude Code turn of 204K tokens was shown as 385K (2 Dec 2026).
  const combinedAnthropicIn = num(u.prompt_tokens) > 0 ? 0 : num(u.input_tokens) + anthCacheRead + cacheCreate;

  let promptTokens = Math.max(baseIn, combinedAnthropicIn, otherCached);
  let completionTokens = num(u.completion_tokens) || num(u.output_tokens);
  const reasoningTokens = num(u.reasoning_tokens);
  let estimated = false;

  if (Array.isArray(wireMessages) && wireMessages.length) {
    const wireEst = estimatePromptTokens(wireMessages, tools);
    if (promptTokens <= 0 || (wireEst >= 250 && promptTokens < wireEst * 0.2)) {
      if (wireEst > 0) {
        promptTokens = wireEst;
        estimated = true;
      }
    }
  }
  if (completionTokens <= 0 && assistantMsg) {
    completionTokens = estimateAssistantTokens(assistantMsg);
    if (completionTokens > 0) estimated = true;
  }
  const totalTokens = num(u.total_tokens) > 0 && !estimated
    ? Math.max(num(u.total_tokens), promptTokens + completionTokens)
    : (promptTokens + completionTokens + reasoningTokens);

  if (promptTokens <= 0 && completionTokens <= 0 && totalTokens <= 0) return null;

  return {
    ...u,
    prompt_tokens: promptTokens,
    input_tokens: promptTokens,
    completion_tokens: completionTokens,
    output_tokens: completionTokens,
    total_tokens: totalTokens,
    ...(cacheRead > 0 ? { cache_read_input_tokens: cacheRead } : {}),
    ...(cacheCreate > 0 ? { cache_creation_input_tokens: cacheCreate } : {}),
    ...(reasoningTokens > 0 ? { reasoning_tokens: reasoningTokens } : {}),
    ...(estimated ? { estimated: true } : {}),
  };
}

// Per-million-token list prices (USD), matched by substring against the model
// id. Mirrors src/utils/appHelpers.jsx PRICES so the Team & Routing board and
// the chat cost pill agree; unknown models get a mid-tier frontier rate.
const PRICES = [
  // Claude list prices per million tokens (Anthropic API, Nov 2026); newest versions first, older ids fall through.
  { re: /fable-5-2|mythos-5-2/i, in: 8, out: 40 },
  { re: /fable|mythos/i, in: 10, out: 50 },
  { re: /opus-5-5/i, in: 4, out: 20 },
  { re: /opus-(5|4-[6-8])/i, in: 5, out: 25 },
  { re: /opus/i, in: 15, out: 75 },
  { re: /sonnet-5/i, in: 2, out: 10 },
  { re: /sonnet-4-6/i, in: 3, out: 15 },
  { re: /sonnet/i, in: 3, out: 15 },
  { re: /haiku-5/i, in: 0.1, out: 0.5 },
  { re: /haiku-4-5/i, in: 1, out: 5 },
  { re: /haiku/i, in: 0.8, out: 4 },
  { re: /kimi|moonshot/i, in: 0.6, out: 2.5 },
  { re: /deepseek/i, in: 0.28, out: 0.42 },
  { re: /glm|zhipu/i, in: 0.6, out: 2.2 },
  { re: /gpt-5|gpt5|o[1-4]/i, in: 1.25, out: 10 },
  { re: /gpt-4/i, in: 2.5, out: 10 },
  { re: /gemini.*(pro|ultra)/i, in: 1.25, out: 10 },
  { re: /qwen/i, in: 0.4, out: 1.2 },
  { re: /grok/i, in: 2, out: 10 },
  { re: /command-r/i, in: 2.5, out: 10 },
  { re: /mistral-large/i, in: 2, out: 6 },
];
function priceFor(model) {
  const m = PRICES.find((p) => p.re.test(String(model || '')));
  return m ? { in: m.in, out: m.out } : { in: 3, out: 15 };
}
// List-price estimate. Cached prompt tokens are priced as providers bill them:
// a cache read at a tenth of the input rate, a cache write at 1.25x. Pricing
// every prompt token at the full rate showed "est. $2.23" for a 146K-token turn
// that was mostly cache reads (2 Dec 2026).
const CACHE_READ_FACTOR = 0.1;
const CACHE_WRITE_FACTOR = 1.25;
// Item 61: a model served on this computer (the free-model router on 127.0.0.1:3001, Ollama,
// LM Studio) costs nothing. Before, the free router's "auto" was priced at the frontier rate and a
// free-models run showed dollars in the token chip and the usage history.
const LOCAL_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0)$/i;
function isLocalProvider(p) {
  const s = String(p || '').trim();
  if (!s) return false;
  if (s.toLowerCase() === 'local') return true;
  if (/^https?:\/\//i.test(s)) { try { return LOCAL_HOST.test(new URL(s).hostname); } catch (_) { return false; } }
  return LOCAL_HOST.test(s) || LOCAL_HOST.test(s.replace(/:\d+$/, ''));
}
function estimateCostUsd(model, usage, provider = '') {
  if (provider && isLocalProvider(provider)) return 0;
  const u = usage && typeof usage === 'object' ? usage : {};
  const p = priceFor(model);
  const inT = num(u.prompt_tokens) || num(u.input_tokens);
  const outT = num(u.completion_tokens) || num(u.output_tokens);
  const cr = num(u.cache_read_input_tokens) || num(u.cache_read_tokens);
  const cw = num(u.cache_creation_input_tokens) || num(u.cache_write_tokens);
  const fresh = Math.max(0, inT - cr - cw);
  return ((fresh + cr * CACHE_READ_FACTOR + cw * CACHE_WRITE_FACTOR) / 1e6) * p.in + (outT / 1e6) * p.out;
}

module.exports = {
  priceFor,
  estimateCostUsd,
  isLocalProvider,
  estimateCharsTokens,
  estimatePromptTokens,
  estimateAssistantTokens,
  mergeUsageObjects,
  normalizeCallUsage,
};
