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
 * @param {object}   [o.tiny] `{ isReady(), complete({ system, user, schema, maxTokens }), chat(messages, opts) }` — defaults to electron/akron-tiny.js
 * @param {function} [o.getFastProvider] async () → a small/cheap provider for routine steps (optional; Tiny's chat is used when it is ready)
 */
function createModel({ getProvider, getFastProvider = null, chatCompletion = null, tiny = null, maxTokens = 400 } = {}) {
  if (typeof getProvider !== 'function') throw new Error('createModel needs getProvider()');
  const cc = chatCompletion || ((...a) => require('../llm').chatCompletion(...a));
  const tn = tiny || (() => { try { return require('../akron-tiny'); } catch (_) { return null; } })();
  const stats = { main: 0, fast: 0, fastFallbacks: 0 };

  /** Is a fast tier available at all (a fast provider, or Tiny ready)? */
  function hasFast() {
    if (typeof getFastProvider === 'function') return true;
    return !!(tn && typeof tn.isReady === 'function' && tn.isReady() && typeof tn.chat === 'function');
  }

  /**
   * Streamed plan: resolves to the full text; `onDelta(text)` fires per chunk. `tier: 'fast'` plans with the
   * small model (a fast provider if configured, else Akron Tiny's chat, which does not stream: its answer
   * arrives whole); when the fast tier is missing it falls back to the main model and says so in `stats`.
   */
  async function plan({ messages, signal, onDelta, tier = 'main', maxTokens: mt = maxTokens }) {
    if (tier === 'fast') {
      let fp = null;
      if (typeof getFastProvider === 'function') { try { fp = await getFastProvider(); } catch (_) { fp = null; } }
      if (fp) {
        stats.fast++;
        let full = '';
        const res = await cc(fp, messages, null, (text, think) => { if (think) return; if (text) { full += text; try { onDelta && onDelta(text); } catch (_) {} } }, signal, Math.min(mt, 320));
        if (!full && res) { const t = typeof res === 'string' ? res : (res.content || res.text || ''); if (t) { full = String(t); try { onDelta && onDelta(full); } catch (_) {} } }
        return full;
      }
      if (tn && typeof tn.isReady === 'function' && tn.isReady() && typeof tn.chat === 'function') {
        stats.fast++;
        const r = await tn.chat(messages, { maxTokens: Math.min(mt, 320) });
        const t = String((r && r.content) || '');
        if (t) { try { onDelta && onDelta(t); } catch (_) {} }
        return t;
      }
      stats.fastFallbacks++;
    }
    const provider = await getProvider();
    if (!provider) throw Object.assign(new Error('No model is configured. Pick a provider in Settings → Models first.'), { code: 'no_provider' });
    stats.main++;
    let full = '';
    const res = await cc(provider, messages, null, (text, think) => { if (think) return; if (text) { full += text; try { onDelta && onDelta(text); } catch (_) {} } }, signal, mt);
    if (!full && res) {
      const t = typeof res === 'string' ? res : (res.content || res.text || (res.message && res.message.content) || '');
      if (t) full = String(t);
    }
    return full;
  }

  /** A small structured question for Tiny (falls back to the main provider when Tiny is not ready). */
  async function decide({ system, user, schema, maxTokens: mt = 120, tier = 'auto' }) {
    if (tier !== 'main' && tn && typeof tn.isReady === 'function' && tn.isReady()) {
      try { return await tn.complete({ system, user, schema, maxTokens: mt }); } catch (_) {}
    }
    const text = await plan({ messages: [{ role: 'system', content: system + '\nAnswer with JSON only.' }, { role: 'user', content: user }] });
    try { return JSON.parse(String(text).replace(/^```(?:json)?/m, '').replace(/```$/m, '').trim()); } catch (_) { return null; }
  }

  return { plan, decide, hasFast, stats: () => ({ ...stats }) };
}

module.exports = { createModel };
