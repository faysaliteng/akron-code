'use strict';
/**
 * Deepdive's model adapter: the planner speaks to whatever provider the user chose in
 * Akron (electron/llm.js chatCompletion, streamed), with Akron Tiny available for the small
 * yes/no decisions the loop asks (electron/akron-tiny.js). Nothing here knows about the
 * screen; it turns `messages` into streamed text and small questions into JSON answers.
 */

/**
 * @param {object} o
 * @param {function} o.getProvider async () → hydrated provider object (keys resolved) or null
 * @param {function} [o.chatCompletion] (provider, messages, tools, onDelta, signal, maxTokens) — defaults to electron/llm.js
 * @param {object}   [o.tiny] `{ isReady(), complete({ system, user, schema, maxTokens }) }` — defaults to electron/akron-tiny.js
 */
function createModel({ getProvider, chatCompletion = null, tiny = null, maxTokens = 400 } = {}) {
  if (typeof getProvider !== 'function') throw new Error('createModel needs getProvider()');
  const cc = chatCompletion || ((...a) => require('../llm').chatCompletion(...a));
  const tn = tiny || (() => { try { return require('../akron-tiny'); } catch (_) { return null; } })();

  /** Streamed plan: resolves to the full text; `onDelta(text)` fires per chunk. */
  async function plan({ messages, signal, onDelta }) {
    const provider = await getProvider();
    if (!provider) throw Object.assign(new Error('No model is configured. Pick a provider in Settings → Models first.'), { code: 'no_provider' });
    let full = '';
    const res = await cc(provider, messages, null, (text, think) => { if (think) return; if (text) { full += text; try { onDelta && onDelta(text); } catch (_) {} } }, signal, maxTokens);
    if (!full && res) {
      const t = typeof res === 'string' ? res : (res.content || res.text || (res.message && res.message.content) || '');
      if (t) full = String(t);
    }
    return full;
  }

  /** A small structured question for Tiny (falls back to the main provider when Tiny is not ready). */
  async function decide({ system, user, schema, maxTokens: mt = 120 }) {
    if (tn && typeof tn.isReady === 'function' && tn.isReady()) {
      try { return await tn.complete({ system, user, schema, maxTokens: mt }); } catch (_) {}
    }
    const text = await plan({ messages: [{ role: 'system', content: system + '\nAnswer with JSON only.' }, { role: 'user', content: user }] });
    try { return JSON.parse(String(text).replace(/^```(?:json)?/m, '').replace(/```$/m, '').trim()); } catch (_) { return null; }
  }

  return { plan, decide };
}

module.exports = { createModel };
