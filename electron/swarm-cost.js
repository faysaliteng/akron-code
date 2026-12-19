'use strict';
// ---- Swarm dollar budget ------------------------------------------------------
//
// An optional most-dollars-per-run limit next to the token and minute limits
// (Settings › Orchestrator & Swarm › Swarm budget, or `budgetUsd` on one Swarm
// call). Every model call of the run is priced with usage-estimator (local
// models cost 0). Calls still running count with their latest usage, so a long
// worker is seen before its call ends. At 80% the user is warned once; at 100%
// no new work starts (the run's budget stop, like the token budget) and a clear
// notice says why.
//
// Pure: no provider imports, so it is unit-tested directly.

const usageEstimator = require('./usage-estimator');

const WARN_AT = 0.8;

/** A positive dollar amount, else 0 (no limit). Not rounded: rounding turned a 0.004 budget into 0 = unlimited. */
function usdLimit(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * A model call or Swarm tool call may only TIGHTEN the user's limit (Settings), never raise or lift it.
 * userVal: the limit from Settings (0 / unset = none). modelVal: what the call asked for.
 * A non-finite or <= 0 model value is ignored; with no user limit a positive model value is the limit.
 */
function tightenLimit(userVal, modelVal) {
  const u = Number(userVal);
  const m = Number(modelVal);
  const user = Number.isFinite(u) && u > 0 ? u : 0;
  const model = Number.isFinite(m) && m > 0 ? m : 0;
  if (user && model) return Math.min(user, model);
  return user || model || 0;
}

// A model whose price is not in usage-estimator's table is priced at 5x the estimator's mid-tier fallback
// ($15 in / $75 out per million tokens, the old Opus rate): a budgeted run then stops early rather than
// running unbounded on a model that may cost more than the guess. Local models stay free.
const UNKNOWN_PRICE_FACTOR = 5;
function isPriceKnown(model) {
  const m = String(model || '');
  const p = usageEstimator.priceFor(m);
  return !(p.in === 3 && p.out === 15) || /sonnet/i.test(m);
}

function fmtUsd(n) {
  const v = Number(n) || 0;
  return '$' + (v >= 100 ? v.toFixed(0) : v >= 1 ? v.toFixed(2) : v.toFixed(v >= 0.01 ? 2 : 4));
}

/** Dollar cost of one call's usage on a provider row (0 for local / unknown usage). */
function callCost(provider, usage, model) {
  const p = provider && typeof provider === 'object' ? provider : {};
  const norm = usageEstimator.normalizeCallUsage(usage);
  if (!norm) return 0;
  const m = model || (usage && usage.model) || p.model || '';
  // A subscription (OAuth / CLI) row is priced like its API model: it still spends the plan.
  const where = p.oauthProvider || p.cli ? '' : String(p.baseURL || '');
  const usd = usageEstimator.estimateCostUsd(m, { ...usage, ...norm }, where) || 0;
  // The 5x guard is for hosted API models with a name we do not know. A subscription row (OAuth / CLI, e.g.
  // copilot-auto, cursor-auto) and a row with no model name keep the plain estimate (round 15: Gemini Flash
  // and subscription workers were billed ~50x and stopped small budgets at once).
  const subscription = !!(p.oauthProvider || p.cli);
  return isPriceKnown(m) || subscription || !String(m).trim() ? usd : usd * UNKNOWN_PRICE_FACTOR;
}

/**
 * meter = createCostMeter({ limitUsd, onWarn(info), onLimit(info) })
 *   meter.live(key, usd)   the latest cumulative cost of a call still running
 *   meter.settle(key, usd) that call ended at this cost
 *   meter.total()          dollars spent by the run so far
 * onWarn fires once at WARN_AT of the limit, onLimit once at the limit.
 */
function createCostMeter({ limitUsd = 0, warnAt = WARN_AT, onWarn = null, onLimit = null } = {}) {
  const limit = usdLimit(limitUsd);
  const running = new Map();
  let settled = 0;
  let warned = false;
  let reached = false;
  const total = () => {
    let t = settled;
    for (const v of running.values()) t += v;
    return t;
  };
  const check = () => {
    if (!limit) return;
    const t = total();
    const info = () => ({ spent: t, limit, text: `${fmtUsd(t)} of ${fmtUsd(limit)}` });
    if (!warned && t >= limit * warnAt) {
      warned = true;
      if (typeof onWarn === 'function') { try { onWarn(info()); } catch (_) {} }
    }
    if (!reached && t >= limit) {
      reached = true;
      if (typeof onLimit === 'function') { try { onLimit(info()); } catch (_) {} }
    }
  };
  return {
    limit,
    live(key, usd) {
      const v = Number(usd);
      if (!Number.isFinite(v) || v < 0) return total();
      running.set(String(key), v);
      check();
      return total();
    },
    settle(key, usd) {
      const k = String(key);
      const v = Number(usd);
      running.delete(k);
      if (Number.isFinite(v) && v > 0) settled += v;
      check();
      return total();
    },
    total,
    get warned() { return warned; },
    get reached() { return reached; },
  };
}

module.exports = { WARN_AT, UNKNOWN_PRICE_FACTOR, isPriceKnown, tightenLimit, usdLimit, fmtUsd, callCost, createCostMeter };
