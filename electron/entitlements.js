'use strict';
// Plans v2 (plan item 46u, docs/PLANS-V2.md): which features the account's plan may use.
// The trial, Pro and Lifetime have every feature. Free (after the trial) has the features rivals
// also give away and none of the ones only Akron has. The main process enforces this in three
// places: the IPC guard (license-guard.js, by channel), the agent's tool runner (tools.js, by tool),
// and a few background spots (Auto routing, failover, the Swarm retry wave, lanes). The renderer
// only shows the lock and the Upgrade button, so editing it unlocks nothing.

const lic = require('./license');

/** Every feature only Akron has, with the name the upgrade message uses. */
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

/** IPC channels that start a feature only Akron has. Reading state, listing and cancelling stay open. */
const CHANNELS = {
  'autobot:orchestratorAutoPick': 'ranking',
  'autobot:duetReview': 'review',
  'autobot:mediaStudioGenerate': 'media',
  'autobot:enhancePrompt': 'enhancer',
  'autobot:proactiveBrief': 'proactive',
  'autobot:proactiveAction': 'proactive',
  'autobot:reaConnect': 'rea',
  'autobot:reaInstall': 'rea',
  'autobot:reaDoctor': 'rea',
  'autobot:getMindmap': 'mindmap',
  'autobot:curateMemory': 'curator',
  'autobot:setMemoryAutoCurate': 'curator',
  'autobot:vmDiscover': 'desktop_vm',
  'autobot:vmProbe': 'desktop_vm',
  'autobot:extBridgeInstallBrowser': 'browser_bot',
  'autobot:extBridgeLaunchBrowser': 'browser_bot',
  'autobot:extBridgeOpenFolder': 'browser_bot',
  'ide:dapStart': 'debugger',
  'ide:dapCommand': 'debugger',
  'ide:dapInstallAdapter': 'debugger',
  'ide:debugStart': 'debugger',
  'ide:debugCommand': 'debugger',
  'ide:inlineEdit': 'completion',
  'ide:lspEnsure': 'lsp',
  'ide:lspInstall': 'lsp',
  'ide:lspRestart': 'lsp',
};
/** Channels the renderer calls on its own (while typing, on hover, every frame): on Free they
 *  answer null instead of an error, so no notice pops up for something the user did not ask for. */
const QUIET = {
  'ide:agentSnapshot': 'ide_context',
  'ide:lspNotify': 'lsp',
  'ide:lspDiagnostics': 'lsp',
  'ide:lspRequest': 'lsp',
  'ide:inlineComplete': 'completion',
  'ide:inlineEditDelta': 'completion',
  'ide:predictNextEdit': 'completion',
  'autobot:vmFrame': 'desktop_vm',
  'autobot:proactiveSuggest': 'proactive',
};

/** Agent tools only Akron has. */
const TOOLS = {
  GenerateImage: 'media', create_image: 'media', EditImage: 'media', edit_image: 'media',
  GenerateVideo: 'media', generate_video: 'media', EditVideo: 'media', edit_video: 'media',
  GenerateDocument: 'documents', generate_document: 'documents',
  verify_ui: 'verify',
  preview_deploy: 'preview_deploy',
  Workflow: 'workflow',
  ext_browser: 'browser_bot',
  rea: 'rea',
  CodebaseSearch: 'semantic_search',
  IdeState: 'ide_context',
  IdeDebug: 'ide_context',
  IdeProcesses: 'ide_context',
};

// lic.status() reads the account file; a short cache keeps the tool runner and IPC guard cheap.
let cache = { at: 0, st: null };
function status() {
  const t = Date.now();
  if (cache.st && t - cache.at < 15000) return cache.st;
  let st = null;
  try { st = lic.status(); } catch (_) { st = null; }
  // Hunt 58: a licence file that cannot be read (corrupt, unreadable, a throw in the check) fails closed: the
  // plan is Free while the gate applies. It used to come back null, and tier() read null as "a source build
  // without the gate", so a broken licence file unlocked every Pro feature.
  if (!st || typeof st !== 'object') st = { gate: gateOn(), tier: 'free', reason: 'status-unreadable', statusError: true };
  cache = { at: t, st };
  return st;
}
function invalidate() { cache = { at: 0, st: null }; }
/** Whether the licence gate applies; when even that cannot be told, it does (fail closed). */
function gateOn() { try { return Boolean(lic.gateEnabled()); } catch (_) { return true; } }

/** The account's plan: trial · pro · lifetime · free · none. Only a source build without the gate is pro. */
function tier(st = status()) {
  if (!st || typeof st !== 'object') return gateOn() ? 'free' : 'pro';
  if (st.gate !== true) return 'pro';
  return st.tier || 'none';
}

/** May this account use the feature? Everything but table B is always allowed. */
function entitled(feature, st = status()) {
  if (!FEATURES[feature]) return true;
  return tier(st) !== 'free';
}

/** The message the user and the agent see when a feature is locked. */
function upgradeMessage(feature, st) {
  const what = FEATURES[feature] || 'This feature';
  // Hunt 45: a paid (or trial) licence that only needs the server to confirm it (offline too long, or the clock
  // looks wrong) is not "a trial that ended": say what is really missing.
  let s = st;
  if (s === undefined) { try { s = status(); } catch (_) { s = null; } }
  if (s && s.planNeedsCheck) return `${what} is paused: Akron needs to reach akroncode.dev to confirm your plan. Check your internet connection and that this computer's date and time are right; it comes back by itself once the check succeeds.`;
  return `${what} is part of Pro and Lifetime. Your 30-day trial has ended, so this account is on Free, which keeps everything rivals also give away. Upgrade in your account at akroncode.dev → Billing.`;
}

class UpgradeRequiredError extends Error {
  constructor(feature, st) { super(upgradeMessage(feature, st)); this.code = 'UPGRADE_REQUIRED'; this.feature = feature; }
}
function assertEntitled(feature) { if (!entitled(feature)) throw new UpgradeRequiredError(feature); }

/** For the IPC guard: { feature, quiet } when this channel is locked for the account, else null. */
function lockedChannel(channel, st) {
  const ch = String(channel || '');
  const feature = CHANNELS[ch] || QUIET[ch];
  if (!feature || entitled(feature, st === undefined ? status() : st)) return null;
  return { feature, quiet: Boolean(QUIET[ch]) };
}

/** For the tool runner: the message when this tool (or Swarm preset) is locked, else ''. */
function lockedTool(name, args, st) {
  const s = st === undefined ? status() : st;
  let feature = TOOLS[String(name || '')];
  // REA's own tools reach the model as `mcp__rea__<tool>` (direct calls, ToolSearch hits, or the
  // external-MCP path), not only through the `rea` tool; all of them are REA.
  if (!feature && /^mcp__rea__/.test(String(name || ''))) feature = 'rea';
  if (!feature && name === 'Swarm' && args && String(args.preset || '') === 'best-of-n') feature = 'best_of_n';
  if (!feature || entitled(feature, s)) return '';
  return upgradeMessage(feature, s);
}

/** What the renderer needs to draw locks: the plan and the locked features with their names. */
function summary(st = status()) {
  const t = tier(st);
  const locked = t === 'free' ? Object.keys(FEATURES) : [];
  return { tier: t, serverKey: Boolean(st && st.gate ? st.serverKey : true), locked, names: FEATURES, billingUrl: (st && st.billingUrl) || 'https://akroncode.dev/app/billing' };
}

module.exports = { FEATURES, CHANNELS, QUIET, TOOLS, tier, entitled, assertEntitled, upgradeMessage, lockedChannel, lockedTool, summary, invalidate, UpgradeRequiredError };
