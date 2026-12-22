'use strict';
/**
 * Akron Tiny as a provider: the host hands over its Tiny client (`{ isReady(), chat(messages, { maxTokens }),
 * complete({ system, user, schema, maxTokens, timeoutMs }) }`); nothing here knows how it signs in. Tiny
 * answers whole (no stream), so `onDelta` fires once with the full text.
 */
const { ProviderError } = require('./base');

function createAkronTiny({ tiny, now = Date.now } = {}) {
  if (!tiny || typeof tiny.chat !== 'function') throw new ProviderError('createAkronTiny needs the host\'s Tiny client', { code: 'config' });
  const ready = () => (typeof tiny.isReady === 'function' ? !!tiny.isReady() : true);
  async function complete({ messages, maxTokens = 320, signal = null, onDelta = null } = {}) {
    if (!ready()) throw new ProviderError('Akron Tiny is not ready (not signed in, or offline)', { code: 'tiny_off', retryable: true });
    const t0 = now();
    const r = await tiny.chat(messages, { maxTokens, signal });
    const text = String((r && r.content) || '');
    if (text && onDelta) { try { onDelta(text); } catch (_) {} }
    return { text, toolCalls: [], usage: (r && r.usage) || null, ms: now() - t0, model: 'akron-tiny', finish: '' };
  }
  /** Tiny's structured question, when the host client has one (the judge's fast tier uses it). */
  async function decide({ system, user, schema, maxTokens = 120, timeoutMs = 1500 } = {}) {
    if (!ready()) throw new ProviderError('Akron Tiny is not ready', { code: 'tiny_off', retryable: true });
    if (typeof tiny.complete === 'function') return tiny.complete({ system, user, schema, maxTokens, timeoutMs });
    const r = await complete({ messages: [{ role: 'system', content: `${system}\nAnswer with JSON only.` }, { role: 'user', content: user }], maxTokens });
    try { return JSON.parse(r.text.replace(/^```(?:json)?/m, '').replace(/```$/m, '').trim()); } catch (_) { return null; }
  }
  return { id: 'akron-tiny', kind: 'akron-tiny', model: 'akron-tiny', complete, decide, isReady: ready, warm: async () => ({ ms: 0 }), streams: false, supportsTools: false, supportsImages: false };
}

module.exports = { createAkronTiny };
