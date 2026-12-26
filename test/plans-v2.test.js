'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plans v2 (item 46u) locked the features only Akron has on Free. The owner's decision of 19 Dec 2026 makes
// every feature free for every account; Pro ($10/month or $96/year) adds only Akron's hosted decision maker.
// This file pins that the old lock plumbing is gone from every place Plans v2 wired it into (IPC guard, tool
// runner, Auto routing, failover, Swarm retries, lanes, REA, the Browser Bot bridge, the Doctor, the renderer).
// Behaviour (a Free payload reaching every former Pro feature) is in test/plans-free-forever.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('main process: no plan gate is left at the old call sites', () => {
  const guard = read('electron/license-guard.js');
  assert.doesNotMatch(guard, /lockedChannel|lockedFor|UpgradeRequiredError/, 'the IPC guard only checks sign-in and the licence');
  assert.match(guard, /if \(!OPEN\.has\(channel\) && !licensed\(\)\) return Promise\.reject\(new LicenseRequiredError\(\)\);\s*return fn\.apply\(this, arguments\);/);
  assert.doesNotMatch(read('electron/tools.js'), /require\('\.\/entitlements'\)/, 'the tool runner has no plan lock');
  const loop = read('electron/agent-loop.js');
  for (const gone of [/autoEntitled/, /failoverEntitled/, /freeSolo/, /soloRow/, /Free plan: one model for every message/, /upgradeMessage/]) assert.doesNotMatch(loop, gone, String(gone));
  assert.match(loop, /const lockedToolFor = \(name\) => \{\s*try \{ return require\('\.\/org-policy'\)\.blockedMcpTool\(name\); \}/, 'external MCP calls still check the organisation policy');
  assert.doesNotMatch(read('electron/swarm.js'), /retryEntitled|entitlements/);
  assert.doesNotMatch(read('electron/lanes.js'), /fullLane|entitlements/);
  assert.doesNotMatch(read('electron/rea.js'), /reaLocked|enforcePlan|entitlements/);
  assert.doesNotMatch(read('electron/rea-gate.js'), /entitlements/);
  assert.doesNotMatch(read('electron/extbridge.js'), /browserBotLocked|enforcePlan|entitlements|Pro and Lifetime/);
  assert.doesNotMatch(read('electron/org-policy.js'), /entitlements/);
  assert.doesNotMatch(read('electron/ipc/ipc-self-heal.js'), /browserBotLocked|entitlements|locked:/);
  assert.doesNotMatch(read('electron/self-heal.js'), /Pro and Lifetime|st\.locked/);
  assert.doesNotMatch(read('electron/mcp-autoconnect.js'), /reaLocked/);
  assert.doesNotMatch(read('electron/ipc/ipc-features.js'), /enforcePlan/);
  const main = read('electron/main.js');
  assert.doesNotMatch(main, /browserBotLocked/);
  assert.ok(main.split('\n').length <= 1598, 'main.js stays within its line budget');
  assert.doesNotMatch(read('electron/preload.js'), /UPGRADE_RE|Pro and Lifetime/, 'the preload no longer turns refusals into Upgrade notices');
});

test('main process: the hosted decision maker stays Pro, decided by the signed sk flag', () => {
  const ipc = read('electron/ipc/ipc-features-2.js');
  assert.match(ipc, /st\.serverKey === true/, 'the picker says "Routing by Akron" only with the Pro key');
  const lic = read('electron/license.js');
  assert.match(lic, /const block = hostedRouterBlock\(\);\n  if \(block\) throw blockedError\(block\); \/\/ no request: Free never calls \/api\/app\/route/);
  assert.match(lic, /const block = hostedRouterBlock\(\);\n  if \(block\) throw blockedError\(block\); \/\/ no request: Free never calls \/api\/app\/rank/);
  assert.match(lic, /const PAID_ONLY_MEMO_MS = 30 \* 60 \* 1000;/, 'the 30-minute refusal cache stays');
});

test('renderer: no lock, no Upgrade button, no trial wording; the account menu offers Pro only for the hosted decision maker', () => {
  assert.equal(fs.existsSync(path.join(ROOT, 'src/utils/plans.js')), false, 'UPGRADE_RE / autoLocked / isUpgradeText are gone');
  const files = [
    'src/components/chat/ModelPickerPopover.jsx', 'src/components/chat/InputBarView.jsx', 'src/components/chat/VmLiveView.jsx',
    'src/components/NotificationCenter.jsx', 'src/components/settings/SettingsModalBody.jsx', 'src/components/settings/ExtendedSettingsPanels.jsx',
    'src/components/sidebar/AccountMenu.jsx', 'src/components/LicenseGate.jsx', 'src/ide/MindMapView.jsx', 'src/ide/debug/useDebugController.js',
  ];
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, /utils\/plans\.js|isUpgradeText|autoLocked|planFree|plan-locked|plan-lock-tag/, f);
    assert.doesNotMatch(src, /Pro and Lifetime|Upgrade to Pro|30-day trial|first 30 days|Your trial/i, f);
    assert.doesNotMatch(src, />Upgrade</, f);
  }
  const menu = read('src/components/sidebar/AccountMenu.jsx');
  assert.match(menu, /const offerPro = Boolean\(acct && !acct\.serverKey\);/);
  assert.match(menu, /label: 'Get Pro: Akron’s hosted decision maker', title: PRO_PITCH, onClick: billing\(acct\.pricingUrl \|\| PRICING_URL\)/);
  assert.match(menu, /const PRICING_URL = 'https:\/\/akroncode\.dev\/pricing\.html';/);
  assert.match(read('src/components/LicenseGate.jsx'), /Akron Code is free, no card needed\./);
  assert.doesNotMatch(read('src/components/LicenseGate.jsx'), /\$2 a month|\$22/, 'no old prices on the sign-in screen');
  assert.match(read('src/components/chat/ModelPickerPopover.jsx'), /onClick=\{selectAutoMode\}>/, 'Auto is one click on every plan');
});
