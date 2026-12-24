'use strict';
/**
 * SwoopDive's model layer: the planner's `plan` and the judge's `decide` over the provider interface
 * (swoopdive/providers). Two providers at most: `provider` (the main model) and `fastProvider` (a small,
 * quick one for routine steps and the judge's fast tier). Nothing here knows about the screen.
 */
const { isProvider } = require('../providers');

/**
 * @param {object} o
 * @param {object} o.provider       the main provider (required)
 * @param {object} [o.fastProvider] a fast provider for routine steps (optional)
 * @param {number} [o.maxTokens]
 */
function createModel({ provider, fastProvider = null, maxTokens = 400, now = Date.now } = {}) {
  if (!isProvider(provider)) throw Object.assign(new Error('No model is configured. Pick a provider in Settings → Models first.'), { code: 'no_provider' });
  const fast = isProvider(fastProvider) && fastProvider !== provider ? fastProvider : null;
  const stats = { main: 0, fast: 0, fastFallbacks: 0, warm: null };

  function hasFast() { return !!fast && (typeof fast.isReady !== 'function' || fast.isReady()); }

  /**
   * Streamed plan: resolves to the full text; `onDelta(text)` fires per chunk (a provider that answers
   * whole fires it once). `tier: 'fast'` uses the fast provider; without one (or when it is not ready)
   * the main model stands in and `stats.fastFallbacks` counts it.
   */
  async function plan({ messages, signal, onDelta, tier = 'main', maxTokens: mt = maxTokens } = {}) {
    let p = provider;
    if (tier === 'fast') { if (hasFast()) { p = fast; stats.fast++; } else { stats.fastFallbacks++; stats.main++; } } else stats.main++;
    const r = await p.complete({ messages, maxTokens: p === fast ? Math.min(mt, 320) : mt, temperature: 0, signal, onDelta });
    return String((r && r.text) || '');
  }

  /** A small structured question (JSON answer); the fast provider first unless `tier: 'main'`. */
  async function decide({ system, user, schema = null, maxTokens: mt = 120, tier = 'auto', timeoutMs = 0, signal = null } = {}) {
    if (tier !== 'main' && hasFast() && typeof fast.decide === 'function') {
      try { return await fast.decide({ system, user, schema, maxTokens: mt, timeoutMs }); } catch (_) {}
    }
    const p = tier !== 'main' && hasFast() ? fast : provider;
    const r = await p.complete({ messages: [{ role: 'system', content: `${system}\nAnswer with JSON only.` }, { role: 'user', content: user }], maxTokens: mt, temperature: 0, signal });
    try { return JSON.parse(String(r.text || '').replace(/^```(?:json)?/m, '').replace(/```$/m, '').trim()); } catch (_) { return null; }
  }

  /** Pre-warm both providers in parallel (a one-token request each); failures are noted, never thrown. */
  async function warm({ signal = null } = {}) {
    const t0 = now();
    const one = async (p) => { if (!p || typeof p.warm !== 'function') return null; try { const r = await p.warm({ signal }); return { ok: true, ms: (r && r.ms) || now() - t0 }; } catch (e) { return { ok: false, ms: now() - t0, error: String(e && e.message || e).slice(0, 120) }; } };
    const [main, fst] = await Promise.all([one(provider), one(fast)]);
    stats.warm = { at: now(), main, fast: fst };
    return stats.warm;
  }

  return { plan, decide, warm, hasFast, stats: () => ({ ...stats }), provider: () => provider, fastProvider: () => fast };
}

module.exports = { createModel };
