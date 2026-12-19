'use strict';
// Plans (owner, 19 Dec 2026): every feature of the app is free for every account, for ever.
// Free accounts bring their own model keys or CLIs; Akron's server answers them only through
// Akron Tiny (the small router). Pro ($10/month or $96/year) adds one thing: Akron's hosted
// decision maker (DeepSeek through akroncode.dev, license.route()/rank()), gated by the signed
// `sk` flag in the licence, never by this module. Lifetime and running trials keep working as
// before. Nothing here locks a feature any more; the module stays so callers (and older
// plug-ins) that still ask get "yes". The sign-in requirement and the licence gate
// (license.js decide(), license-guard.js) are unchanged: a suspended or unverified account is
// still blocked.

const lic = require('./license');

/** The features that were once plan-locked (Plans v2), kept for callers that list them. None is locked now. */
const FEATURES = {
  auto: 'Auto mode (a model picked for each message)',
  ranking: 'Pick best models',
  failover: 'Failover to the next model in the middle of a reply',
  review: 'The second-model review',
  best_of_n: 'Best-of-N',
  lsp: 'Language servers',
  debugger: 'The debugger',
  completion: 'Editor AI (Tab completion, next edit and ⌘K)',
  semantic_search: 'Semantic code search',
  media: 'The Images & Video studio',
  documents: 'The document studio',
  browser_bot: 'The Akron Browser Bot',
  desktop_vm: 'Akron Desktop VM',
  lanes: 'Lanes',
  verify: 'The verification tools',
  preview_deploy: 'Preview deploys',
  enhancer: 'The prompt enhancer',
  proactive: 'The Proactive tab',
  rea: 'The REA reverse-engineering pack',
  swarm_auto: 'Automatic Swarm retries on another model',
  workflow: 'Workflow scripts',
  mindmap: 'The project mind map',
  curator: 'The memory curator',
  ide_context: 'The agent reading the IDE',
};

// lic.status() reads the account file; a short cache keeps callers cheap.
let cache = { at: 0, st: null };
function status() {
  const t = Date.now();
  if (cache.st && t - cache.at < 15000) return cache.st;
  let st = null;
  try { st = lic.status(); } catch (_) { st = null; }
  if (!st || typeof st !== 'object') st = { gate: gateOn(), tier: 'free', reason: 'status-unreadable', statusError: true };
  cache = { at: t, st };
  return st;
}
function invalidate() { cache = { at: 0, st: null }; }
function gateOn() { try { return Boolean(lic.gateEnabled()); } catch (_) { return true; } }

/** The account's plan: trial · pro · lifetime · free · none. A source build without the gate is pro. */
function tier(st = status()) {
  if (!st || typeof st !== 'object') return gateOn() ? 'free' : 'pro';
  if (st.gate !== true) return 'pro';
  return st.tier || 'none';
}

/** May this account use the feature? Always: every feature is free. */
function entitled() { return true; }
/** Kept for old callers: nothing to assert. */
function assertEntitled() {}
/** For the IPC guard: no channel is plan-locked. */
function lockedChannel() { return null; }
/** For the tool runner: no tool is plan-locked. */
function lockedTool() { return ''; }

/** Whether Akron's hosted decision maker (managed router) is part of this account's plan: the signed `sk` flag. */
function hostedRouter(st = status()) {
  if (!st || typeof st !== 'object') return false;
  if (st.gate !== true) return true;
  return st.serverKey === true;
}

/** What the renderer needs: the plan, whether the hosted decision maker is included, and nothing locked. */
function summary(st = status()) {
  return {
    tier: tier(st),
    serverKey: hostedRouter(st),
    locked: [],
    names: FEATURES,
    billingUrl: (st && st.billingUrl) || 'https://akroncode.dev/app/billing',
    pricingUrl: (st && st.pricingUrl) || 'https://akroncode.dev/pricing.html',
  };
}

module.exports = { FEATURES, tier, entitled, assertEntitled, lockedChannel, lockedTool, hostedRouter, summary, invalidate };
