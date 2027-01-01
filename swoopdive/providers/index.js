'use strict';
/**
 * The provider interface and the adapters that implement it. SwoopDive is model-agnostic: the host
 * (Akron, the CLI, any app) builds a provider from a key and a model id and hands it over.
 *
 *   const { createProvider } = require('swoopdive/providers');
 *   const provider = createProvider({ kind: 'openai-compatible', baseUrl: 'https://…/v1', apiKey, model: 'glm-5.3-flash' });
 *
 *   provider.complete({ messages, tools?, maxTokens?, temperature?, signal?, onDelta? })
 *     → { text, toolCalls: [{ id, name, args }], usage, ms, model }
 *   provider.warm?()                  one-token request, so the first real call is not a cold start
 *   provider.realtime?.open({ … })    the live path (Gemini Live, OpenAI Realtime), see ./realtime.js
 *
 * Kinds: anthropic | openai | gemini | openai-compatible | ollama | akron-tiny. Keys come from the
 * host at runtime (an argument), never from this package's files, and are never logged.
 */
const { createAnthropic } = require('./anthropic');
const { createOpenAI } = require('./openai');
const { createGemini } = require('./gemini');
const { createOpenAICompatible } = require('./openai-compatible');
const { createOllama } = require('./ollama');
const { createAkronTiny } = require('./akron-tiny');
const { createRealtime } = require('./realtime');
const base = require('./base');

const KINDS = ['anthropic', 'openai', 'gemini', 'openai-compatible', 'ollama', 'akron-tiny'];

function createProvider(spec = {}) {
  const kind = String(spec.kind || spec.type || '').toLowerCase();
  switch (kind) {
    case 'anthropic': return createAnthropic(spec);
    case 'openai': return createOpenAI(spec);
    case 'gemini': case 'google': return createGemini(spec);
    case 'openai-compatible': case 'compatible': case 'custom': return createOpenAICompatible(spec);
    case 'ollama': case 'local': return createOllama(spec);
    case 'akron-tiny': case 'tiny': return createAkronTiny(spec);
    default: throw new base.ProviderError(`unknown provider kind "${kind}" (one of ${KINDS.join(', ')})`, { code: 'config' });
  }
}

/** Is this object a provider (has `complete`)? */
function isProvider(p) { return !!(p && typeof p.complete === 'function'); }

/**
 * A provider from the environment, for the CLI and scripts:
 *   SWOOPDIVE_PROVIDER  kind (default openai-compatible when a base URL is set, else anthropic/openai/gemini by which key exists)
 *   SWOOPDIVE_API_KEY | ANTHROPIC_API_KEY | OPENAI_API_KEY | GEMINI_API_KEY
 *   SWOOPDIVE_BASE_URL, SWOOPDIVE_MODEL
 * Returns null when nothing is configured. The key is read, used, and not kept anywhere else.
 */
function providerFromEnv(env = process.env, { fetch } = {}) {
  const kind = String(env.SWOOPDIVE_PROVIDER || '').toLowerCase();
  const key = env.SWOOPDIVE_API_KEY || '';
  const model = env.SWOOPDIVE_MODEL || '';
  const baseUrl = env.SWOOPDIVE_BASE_URL || '';
  if (kind) { // a model on this computer or at an address of one's own never gets a key that belongs to another maker
    const own = baseUrl ? '' : kind === 'anthropic' ? env.ANTHROPIC_API_KEY : kind === 'openai' ? env.OPENAI_API_KEY : kind === 'gemini' || kind === 'google' ? env.GEMINI_API_KEY : '';
    return createProvider({ kind, apiKey: key || own || '', model: model || undefined, baseUrl: baseUrl || undefined, ...(fetch ? { fetch } : {}) });
  }
  if (baseUrl) return createProvider({ kind: 'openai-compatible', apiKey: key, baseUrl, model: model || 'default', ...(fetch ? { fetch } : {}) });
  if (env.ANTHROPIC_API_KEY || (key && /^sk-ant-/.test(key))) return createProvider({ kind: 'anthropic', apiKey: env.ANTHROPIC_API_KEY || key, model: model || undefined });
  if (env.OPENAI_API_KEY) return createProvider({ kind: 'openai', apiKey: env.OPENAI_API_KEY, model: model || undefined });
  if (env.GEMINI_API_KEY) return createProvider({ kind: 'gemini', apiKey: env.GEMINI_API_KEY, model: model || undefined });
  return null;
}

module.exports = { createProvider, providerFromEnv, isProvider, KINDS, createAnthropic, createOpenAI, createGemini, createOpenAICompatible, createOllama, createAkronTiny, createRealtime, ...base };
