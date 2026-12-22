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

// `chars` are Latin-equivalent characters (token-estimate.js weightedLength): CJK/Thai/Arabic text counts ~3.8 each.
const { weightedLength, unitsToTokens } = require('./token-estimate');

function estimateCharsTokens(chars) {
  return unitsToTokens(chars);
}

function messageCharLength(m) {
  if (!m || typeof m !== 'object') return 0;
  let total = 0;
  if (typeof m.content === 'string') total += weightedLength(m.content);
  else if (Array.isArray(m.content)) {
    for (const part of m.content) {
      if (!part) continue;
      if (typeof part === 'string') total += weightedLength(part);
      else if (typeof part.text === 'string') total += weightedLength(part.text);
      else if (part.type === 'image_url' || part.type === 'image' || part.type === 'input_image') total += 4000;
      else {
        try { total += weightedLength(JSON.stringify(part)); } catch (_) {}
      }
    }
  } else if (m.content != null) {
    try { total += weightedLength(JSON.stringify(m.content)); } catch (_) {}
  }
  if (Array.isArray(m.tool_calls)) {
    try { total += weightedLength(JSON.stringify(m.tool_calls)); } catch (_) {}
  }
  if (typeof m.reasoning_content === 'string') total += weightedLength(m.reasoning_content);
  return total;
}

function estimatePromptTokens(wireMessages = [], tools = null) {
  let chars = 0;
  for (const m of wireMessages || []) chars += messageCharLength(m);
  let toolTokens = 0;
  if (Array.isArray(tools) && tools.length) {
    try {
      const serialized = JSON.stringify(tools);
      toolTokens = estimateCharsTokens(weightedLength(serialized));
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
  let chars = typeof msg.content === 'string' ? weightedLength(msg.content) : 0;
  if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
    try { chars += weightedLength(JSON.stringify(msg.tool_calls)); } catch (_) {}
  }
  if (typeof msg.reasoning_content === 'string') chars += weightedLength(msg.reasoning_content);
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
  // A reply made on this computer (Akron Tiny: usage { local: true }) used no tokens. Estimating
  // one showed "155 tokens" under a Tiny reply (item 115 rounds, 6 Dec).
  if (u.local === true || (assistantMsg && assistantMsg.local === true)) {
    return { ...u, prompt_tokens: 0, input_tokens: 0, completion_tokens: 0, output_tokens: 0, total_tokens: 0, local: true };
  }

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
  // Hunt 47: reasoning is part of completion_tokens for OpenAI-style usage (completion_tokens_details,
  // Codex output_tokens_details, Cursor): adding it again counted it twice. Only a transport that
  // reports it apart from the output (Gemini's thoughtsTokenCount, flagged reasoning_separate) adds it.
  const extraReasoning = u.reasoning_separate === true ? reasoningTokens : 0;
  const totalTokens = num(u.total_tokens) > 0 && !estimated
    ? Math.max(num(u.total_tokens), promptTokens + completionTokens)
    : (promptTokens + completionTokens + extraReasoning);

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
  { re: /opus-5-[56]/i, in: 4, out: 20 },
  { re: /opus-(5|4-[5-8])/i, in: 5, out: 25 },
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
  { re: /gemini.*(flash|lite|neon)/i, in: 0.3, out: 2.5 },
  { re: /qwen/i, in: 0.4, out: 1.2 },
  { re: /grok/i, in: 2, out: 10 },
  { re: /command-r/i, in: 2.5, out: 10 },
  { re: /mistral-large/i, in: 2, out: 6 },
  { re: /mistral|codestral|devstral|ministral/i, in: 0.4, out: 2 },
  { re: /llama/i, in: 0.2, out: 0.6 },
];
function priceFor(model) {
  const m = PRICES.find((p) => p.re.test(String(model || '').replace(/(claude-[a-z]+-\d)\.(\d)/i, '$1-$2'))); // gateways write claude-opus-5.6
  return m ? { in: m.in, out: m.out } : { in: 3, out: 15 };
}
// List-price estimate. Cached prompt tokens are priced as providers bill them:
// a cache read at a tenth of the input rate, a cache write at 1.25x. Pricing
// every prompt token at the full rate showed "est. $2.23" for a 146K-token turn
// that was mostly cache reads (2 Dec 2026).
// Hunt 47: Anthropic bills a 1-hour cache write at 2x the input rate (the 5-minute one at 1.25x);
// usage that splits them (cache_creation.ephemeral_1h_input_tokens) is priced that way.
// Hunt 61: the newest Claude models read their cache cheaper still (Anthropic's price page, Dec 2026).
const cacheReadFactor = (model) => {
  const m = String(model || '').replace(/(\d)\.(\d)/g, '$1-$2');
  if (/(fable|mythos)-5-[12]/i.test(m)) return 0.025;
  return /(opus|sonnet)-5-[56]/i.test(m) ? 0.05 : 0.1;
};
const CACHE_WRITE_FACTOR = 1.25;
const CACHE_WRITE_1H_FACTOR = 2;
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
  // Google bills thinking tokens as output but reports them apart from candidatesTokenCount (flagged
  // reasoning_separate by the transport). OpenAI's completion_tokens already includes reasoning: not added there.
  const outT = (num(u.completion_tokens) || num(u.output_tokens)) + (u.reasoning_separate === true ? num(u.reasoning_tokens) : 0);
  const cr = num(u.cache_read_input_tokens) || num(u.cache_read_tokens);
  const nested = u.cache_creation && typeof u.cache_creation === 'object' ? u.cache_creation : {};
  const cw1h = num(nested.ephemeral_1h_input_tokens) || num(u.cache_creation_1h_input_tokens);
  const cw = Math.max(num(u.cache_creation_input_tokens) || num(u.cache_write_tokens), cw1h + num(nested.ephemeral_5m_input_tokens));
  const cw1hPart = Math.min(cw, cw1h);
  const fresh = Math.max(0, inT - cr - cw);
  return ((fresh + cr * cacheReadFactor(model) + (cw - cw1hPart) * CACHE_WRITE_FACTOR + cw1hPart * CACHE_WRITE_1H_FACTOR) / 1e6) * p.in + (outT / 1e6) * p.out;
}

/**
 * Hunt 47: a turn's cost, model by model. A turn that failed over (or a team) used several models;
 * pricing all its tokens at the last model's rate was wrong both ways. `totals.byModel` rows are
 * { model, provider, prompt, completion, cacheRead, cacheWrite, costUsd?, costReported? }; a row
 * whose CLI priced its own calls keeps that figure. Without rows, the whole turn at one rate.
 */
function turnCostUsd(totals, fallbackModel = '', fallbackProvider = '') {
  const t = totals && typeof totals === 'object' ? totals : {};
  const rows = t.byModel && typeof t.byModel === 'object' ? Object.values(t.byModel).filter((r) => r && typeof r === 'object') : [];
  if (!rows.length) return estimateCostUsd(fallbackModel || t.model, t, fallbackProvider || t.provider || '');
  let sum = 0;
  for (const r of rows) {
    if (r.costReported === true && Number.isFinite(Number(r.costUsd))) { sum += Math.max(0, Number(r.costUsd)); continue; }
    sum += estimateCostUsd(r.model || fallbackModel, {
      prompt_tokens: num(r.prompt), completion_tokens: num(r.completion),
      cache_read_input_tokens: num(r.cacheRead), cache_creation_input_tokens: num(r.cacheWrite),
      ...(num(r.cacheWrite1h) ? { cache_creation_1h_input_tokens: num(r.cacheWrite1h) } : {}),
    }, r.provider || '');
  }
  return sum;
}

module.exports = {
  priceFor,
  cacheReadFactor,
  estimateCostUsd,
  turnCostUsd,
  isLocalProvider,
  estimateCharsTokens,
  estimatePromptTokens,
  estimateAssistantTokens,
  mergeUsageObjects,
  normalizeCallUsage,
};
