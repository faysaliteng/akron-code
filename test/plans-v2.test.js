'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 46u (docs/PLANS-V2.md): Free · Pro · Lifetime in the app. Free keeps the app open
// with the features rivals also give away; the features only Akron has answer with an upgrade
// message from the main process (IPC guard, tool runner, Auto routing, failover, Swarm retries, lanes).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const ent = require('../electron/entitlements');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

const FREE = { gate: true, tier: 'free', serverKey: false, billingUrl: 'https://akroncode.dev/app/billing' };
const TRIAL = { gate: true, tier: 'trial', serverKey: false };
const PRO = { gate: true, tier: 'pro', serverKey: true };
const LIFE = { gate: true, tier: 'lifetime', serverKey: false };
const DEV = { gate: false, tier: 'none' };

test('Trial, Pro and Lifetime have every feature; Free has none of the Akron-only ones', () => {
  for (const f of Object.keys(ent.FEATURES)) {
    for (const st of [TRIAL, PRO, LIFE, DEV]) assert.equal(ent.entitled(f, st), true, `${f} on ${st.tier}`);
    assert.equal(ent.entitled(f, FREE), false, `${f} on Free`);
  }
  assert.equal(ent.entitled('chat', FREE), true, 'anything not in the Akron-only list stays open');
  assert.equal(ent.entitled('swarm', FREE), true, 'Swarm when asked is parity with Orca');
  assert.equal(ent.tier(DEV), 'pro', 'a source build without the gate has everything');
});

test('the IPC guard locks the channels that start an Akron-only feature, quietly for background ones', () => {
  assert.deepEqual(ent.lockedChannel('ide:dapStart', FREE), { feature: 'debugger', quiet: false });
  assert.deepEqual(ent.lockedChannel('autobot:mediaStudioGenerate', FREE), { feature: 'media', quiet: false });
  assert.deepEqual(ent.lockedChannel('ide:agentSnapshot', FREE), { feature: 'ide_context', quiet: true });
  for (const ch of ['ide:inlineComplete', 'ide:predictNextEdit', 'ide:lspRequest', 'autobot:vmFrame', 'autobot:proactiveSuggest']) {
    assert.equal(ent.lockedChannel(ch, FREE).quiet, true, `${ch} runs on its own, so it never raises a notice`);
  }
  assert.equal(ent.lockedChannel('ide:inlineEdit', FREE).quiet, false, 'Cmd+K is asked for, so it says why');
  assert.equal(ent.lockedChannel('autobot:mediaStudioCatalog', FREE), null, 'the gallery stays');
  assert.equal(ent.lockedChannel('ide:gitCommit', FREE), null, 'git is parity');
  assert.equal(ent.lockedChannel('ide:dapStart', PRO), null);
  for (const ch of Object.keys(ent.CHANNELS)) assert.ok(ent.FEATURES[ent.CHANNELS[ch]], ch);
});

test('the tool runner answers Akron-only tools with the upgrade message', () => {
  const msg = ent.lockedTool('GenerateImage', {}, FREE);
  assert.match(msg, /Images & Video studio is part of Pro and Lifetime/);
  assert.match(msg, /akroncode\.dev → Billing/);
  assert.equal(ent.lockedTool('Read', {}, FREE), '');
  assert.equal(ent.lockedTool('Swarm', { goal: 'x' }, FREE), '', 'Swarm itself stays');
  assert.match(ent.lockedTool('Swarm', { preset: 'best-of-n' }, FREE), /Best-of-N/);
  assert.equal(ent.lockedTool('GenerateImage', {}, LIFE), '');
  for (const t of Object.keys(ent.TOOLS)) assert.ok(ent.FEATURES[ent.TOOLS[t]], t);
});

test('the guard refuses a locked channel with the upgrade message and answers quiet ones with null', async () => {
  const guardSrc = read('electron/license-guard.js');
  assert.match(guardSrc, /const lock = lockedFor\(channel\);/);
  assert.match(guardSrc, /lock\.quiet \? Promise\.resolve\(null\)/);
  assert.match(guardSrc, /try \{ ent = require\('\.\/entitlements'\); \} catch/, 'lazy, so the protected pair self-test still loads');
  const tools = read('electron/tools.js');
  assert.match(tools, /require\('\.\/entitlements'\)\.lockedTool\(name, args\)/);
});

test('wired: Auto on Free runs one model and says so; no failover; no Swarm retry wave; lanes keep only the basics', () => {
  const loop = read('electron/agent-loop.js');
  assert.match(loop, /routingMode === 'auto' && opts\._chunked !== true && !autoEntitled\(\)/);
  assert.match(loop, /providerList = \[head\];\s*activeIndex = 0;\s*effectiveOrch = null;/);
  assert.match(loop, /const soloRow = !leanPool && !failoverEntitled\(\)/);
  assert.match(loop, /freeSolo = true;/);
  assert.match(loop, /One model for every message \(Free plan\)/, 'the Environment panel names the one model instead of "a fast model"');
  assert.match(read('electron/swarm.js'), /retryEntitled && !\(opts\.signal/);
  assert.match(read('electron/lanes.js'), /if \(fullLane && lane\.copied\.includes\('\.env'\)\)/);
  assert.match(read('electron/ipc/ipc-features-2.js'), /st\.serverKey === true/, 'the picker says "Routing by Akron" only with the Pro key');
});

test('renderer: plan badge, Upgrade in the account menu and on locked notices, Auto locked on Free', async () => {
  const { pathToFileURL } = require('node:url');
  const plans = await import(pathToFileURL(path.join(ROOT, 'src/utils/plans.js')).href);
  assert.equal(plans.isUpgradeText(ent.upgradeMessage('debugger')), true);
  assert.equal(plans.isUpgradeText('Sent to the chat'), false);
  assert.equal(plans.autoLocked(FREE), true);
  assert.equal(plans.autoLocked(PRO), false);
  assert.equal(plans.autoLocked({ gate: false, tier: 'free' }), false);
  const menu = read('src/components/sidebar/AccountMenu.jsx');
  assert.match(menu, /Upgrade to Pro or Lifetime/);
  assert.match(menu, /case 'free': return 'Free';/);
  assert.match(read('src/components/NotificationCenter.jsx'), /isUpgradeText\(activeToast\.text\) &&/);
  const picker = read('src/components/chat/ModelPickerPopover.jsx');
  assert.match(picker, /plan-locked/);
  assert.match(picker, /Upgrade to Pro or Lifetime/);
  assert.doesNotMatch(read('src/components/LicenseGate.jsx'), /\$2 a month|\$22/, 'no old prices on the sign-in screen');
});

test('a refused invoke loses Electron\'s prefix; a plan lock raises the Upgrade notice and stays short inline', () => {
  const src = read('electron/preload.js');
  const body = src.slice(src.indexOf('const UPGRADE_RE'), src.indexOf('const ipcRenderer = new Proxy'));
  const posted = [];
  const clean = new Function('window', `${body}; return cleanInvokeError;`)({ postMessage: (d) => posted.push(d) });
  const locked = clean(new Error(`Error invoking remote method 'autobot:enhancePrompt': Error: ${ent.upgradeMessage('enhancer')}`));
  assert.equal(locked.message, 'The prompt enhancer is part of Pro and Lifetime.');
  assert.equal(posted.length, 1);
  assert.equal(posted[0].type, 'akron:notice');
  assert.equal(posted[0].text, ent.upgradeMessage('enhancer'));
  assert.equal(clean(new Error("Error invoking remote method 'autobot:x': TypeError: boom")).message, 'boom');
  const plain = new Error('plain');
  assert.equal(clean(plain), plain);
  assert.equal(posted.length, 1, 'only plan locks raise the notice');
  assert.match(read('src/App.jsx'), /d\.type === 'akron:notice' && typeof d\.text === 'string'/);
  assert.match(read('src/components/chat/InputBarView.jsx'), /isUpgradeText\(e && e\.message\) \? 'Pro and Lifetime only'/);
});

test('the VM panel says it is locked on Free instead of "Checking…" for ever; the plan notice is rate-limited', () => {
  const vm = read('src/components/chat/VmLiveView.jsx');
  assert.match(vm, /setCap\(\{ ok: false, error: msg, locked: isUpgradeText\(msg\) \}\)/);
  assert.match(vm, /cap\.locked \? 'Pro' : 'Unavailable'/);
  assert.match(vm, /onClick=\{\(\) => openBilling\(\)\}>Upgrade</);
  const src = read('electron/preload.js');
  const body = src.slice(src.indexOf('const UPGRADE_RE'), src.indexOf('const ipcRenderer = new Proxy'));
  const posted = [];
  const clean = new Function('window', `${body}; return cleanInvokeError;`)({ postMessage: (d) => posted.push(d) });
  for (let i = 0; i < 5; i++) clean(new Error(`Error invoking remote method 'autobot:vmProbe': Error: ${ent.upgradeMessage('desktop_vm')}`));
  assert.equal(posted.length, 1, 'five refusals in a row raise one notice');
});

test('a locked debugger says so once in its panel, not again as a red error in the chat', () => {
  assert.match(read('src/ide/debug/useDebugController.js'), /if \(setError && !isUpgradeText\(message\)\) setError\('❌ ' \+ message\);/);
});

test('a locked mind map draws the reason instead of a blank pane', () => {
  const mm = read('src/ide/MindMapView.jsx');
  assert.match(mm, /import \{ isUpgradeText \} from '\.\.\/utils\/plans\.js';/);
  assert.match(mm, /setMarkdown\(isUpgradeText\(msg\)/);
});

test('REA stays locked on Free on every path: direct mcp__rea__ calls, the CLI config, start-up, the panel', async () => {
  assert.match(ent.lockedTool('mcp__rea__open_binary', {}, FREE), /REA reverse-engineering pack is part of Pro and Lifetime/);
  assert.equal(ent.lockedTool('mcp__rea__open_binary', {}, PRO), '');
  assert.equal(ent.lockedTool('mcp__computer__screenshot', {}, FREE), '', 'other MCP tools stay open');
  const loop = read('electron/agent-loop.js');
  assert.match(loop, /name\.startsWith\('mcp__'\) && !localToolNames\.has\(name\) && lockedToolFor\(name, args\)/, 'external MCP calls skip runTool, so the loop checks the lock');
  const cli = read('electron/cli-runner.js');
  assert.doesNotMatch(cli, /isReaRequested\(/, 'every CLI path asks reaWanted, which checks the plan');
  assert.match(read('electron/main.js'), /require\('\.\/rea-gate'\)\.reaWanted\(messages\)/);
  // Functional: with the plan saying no, REA neither attaches to a turn nor starts.
  const gate = require('../electron/rea-gate');
  const rea = require('../electron/rea');
  const orig = ent.entitled;
  try {
    ent.entitled = () => false;
    assert.equal(gate.isReaRequested('reverse engineer this binary with rea'), true);
    assert.equal(gate.reaWanted('reverse engineer this binary with rea'), false);
    await assert.rejects(rea.ensureConnected({ servers: new Map() }), (e) => e && e.code === 'UPGRADE_REQUIRED' && /REA/.test(e.message));
    ent.entitled = () => true;
    assert.equal(gate.reaWanted('reverse engineer this binary with rea'), true);
  } finally { ent.entitled = orig; }
  const panel = read('src/components/settings/SettingsModalBody.jsx');
  assert.match(panel, /reaInfo && reaInfo\.locked\s*\? 'Part of Pro and Lifetime: REA does not start on Free'/);
  assert.match(panel, /reaInfo && reaInfo\.locked && \(\s*<button type="button" className="btn-mini primary" onClick=\{\(\) => openBilling\(\)\}>Upgrade<\/button>/);
});

test('the Browser Bot bridge does not listen on Free, so a hand-loaded extension gets nothing', async () => {
  const bridge = require('../electron/extbridge');
  const orig = ent.entitled;
  try {
    ent.entitled = () => false;
    assert.equal(bridge.browserBotLocked(), true);
    const r = await bridge.start({ port: 0 });
    assert.equal(r.ok, false);
    assert.equal(r.locked, true);
    assert.match(r.error, /Akron Browser Bot is part of Pro and Lifetime/);
    const st = await bridge.status();
    assert.equal(st.locked, true);
    assert.equal(st.running, false);
    assert.equal(st.proxyUrl, '', 'no model proxy address is shown');
    assert.equal(bridge._internal.state.running, false, 'nothing was started');
  } finally { ent.entitled = orig; }
  const main = read('electron/main.js');
  assert.match(main, /if \(!extbridge\.browserBotLocked\(\)\) require\('\.\/browser-ext-installer'\)\.installExternalExtension\(\)/);
  const panel = read('src/components/settings/SettingsModalBody.jsx');
  assert.match(panel, /extStatus && extStatus\.locked \? 'Part of Pro and Lifetime: the Browser Bot does not run on Free'/);
});

test('Cmd+K names what was pressed: the editor AI message covers Tab, next edit and ⌘K', () => {
  assert.equal(ent.lockedChannel('ide:inlineEdit', FREE).feature, 'completion');
  assert.match(ent.upgradeMessage('completion'), /^Editor AI \(Tab completion, next edit and ⌘K\) is part of Pro and Lifetime\./);
});

test('on Free a REA server from the MCP config is not started either (Akron treats any "rea" server as its REA)', () => {
  const rea = require('../electron/rea');
  assert.equal(typeof rea.reaLocked, 'function');
  assert.equal(rea.isReaServerConfig('rea', { command: 'rea', args: ['mcp'] }), true);
  const src = read('electron/mcp-autoconnect.js'); // autoConnectMcp moved out of main.js (11 Dec)
  assert.match(src, /const isRea = rea && typeof rea\.isReaServerConfig === 'function' && rea\.isReaServerConfig\(name, def\);/);
  assert.match(src, /if \(isRea && \(\(!feat\.reaDisabled && mcp\.servers\.has\('rea'\)\) \|\| \(rea\.reaLocked && rea\.reaLocked\(\)\)\)\)/);
});

test('on Free the Doctor neither flags port 8766 nor copies the Browser Bot out', async () => {
  const os = require('node:os');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-doctor-free-'));
  try {
    const doctor = require('../electron/self-heal').createDoctor({
      home,
      deps: {
        portBusy: async () => true, // another app holds 8766: on Free that is no problem of ours
        portOwner: () => ({ name: 'Akron Code', pid: 1 }),
        extBridgeState: () => ({ running: false, shared: false, port: 8766, locked: true }),
        extensionStatus: async () => ({ running: false, connected: false, locked: true }),
      },
    });
    const ports = doctor.checks.find((c) => c.id === 'ports');
    const r = await ports.check();
    assert.equal(r.ok, true, r.detail);
    assert.match(r.detail, /Browser bridge off \(part of Pro and Lifetime\)/);
    const ext = await doctor.checks.find((c) => c.id === 'browser-extension').check();
    assert.equal(ext.ok, true);
    assert.match(ext.detail, /does not run on Free/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  const ipc = read('electron/ipc/ipc-self-heal.js');
  assert.match(ipc, /if \(eb\.browserBotLocked && eb\.browserBotLocked\(\)\) return \{ ok: false, detail: require\('\.\.\/entitlements'\)\.upgradeMessage\('browser_bot'\) \}/);
  assert.match(ipc, /locked: !!\(eb\.browserBotLocked && eb\.browserBotLocked\(\)\)/);
});

test('on Free REA Doctor is refused too, the menu badges say Pro, and the bridge row reports its real state', () => {
  assert.equal(ent.lockedChannel('autobot:reaDoctor', FREE).feature, 'rea');
  const panel = read('src/components/settings/SettingsModalBody.jsx');
  assert.match(panel, /if \(id === 'rea'\) return reaInfo && reaInfo\.locked \? 'Pro'/);
  assert.match(panel, /if \(id === 'browser'\) return extStatus && extStatus\.locked \? 'Pro' : extStatus && extStatus\.extensionConnected \? 'Live' : extStatus && extStatus\.shared \? 'Shared' : '8766';/);
  assert.match(panel, /if \(id === 'server'\) return extStatus && extStatus\.locked \? 'Off' : extStatus && extStatus\.shared \? 'Shared' : '8766';/, 'the Server & Pairing badge does not show a live port on Free');
  assert.match(panel, /!serverMeta \? 'Checking…' : serverMeta\.locked \? 'Off on Free \(part of Pro and Lifetime\)' : serverMeta\.shared \? 'Shared with another Akron Code window'/);
  assert.equal((panel.match(/catch \(e\) \{ setReaDiagOut\(String\(\(e && e\.message\) \|\| e\)\); \} finally \{ setReaBusy\(false\); \}/g) || []).length >= 2, true, 'Doctor and Install show a refusal instead of throwing');
  const ipc = read('electron/ipc/ipc-features-2.js');
  assert.match(ipc, /const st = \(await require\('\.\.\/extbridge'\)\.status\(\)\) \|\| \{\};/);
});

test('a plan change while running stops REA servers and the Browser Bot bridge on Free (start-up may use a cached Pro licence)', async () => {
  const rea = require('../electron/rea');
  const bridge = require('../electron/extbridge');
  const orig = ent.entitled;
  try {
    ent.entitled = (f) => !['rea', 'browser_bot'].includes(f); // Free
    const stoppedIds = [];
    const fake = {
      servers: new Map([
        ['rea', { name: 'rea', rawConfig: { command: 'node', args: ['rea.mjs', 'mcp'] } }],
        ['mcp-cfg-1', { name: 'my-rea', rawConfig: { command: 'rea', args: ['mcp'] } }],
        ['github', { name: 'github', rawConfig: { command: 'npx', args: ['github-mcp'] } }],
      ]),
      disconnect(id) { stoppedIds.push(id); this.servers.delete(id); },
    };
    assert.deepEqual(rea.enforcePlan(fake).sort(), ['mcp-cfg-1', 'rea']);
    assert.deepEqual([...fake.servers.keys()], ['github'], 'other connectors keep running');
    bridge._internal.state.running = true; // as if start-up opened it on the cached Pro licence
    assert.equal(bridge.enforcePlan(), 'stopped');
    assert.equal(bridge._internal.state.running, false);
    assert.equal(bridge.enforcePlan(), '', 'nothing left to stop');
  } finally { ent.entitled = orig; bridge._internal.state.running = false; }
  const ipc = read('electron/ipc/ipc-features.js');
  for (const ch of ['licenseRefresh', 'licenseVerify', 'licensePassword', 'licenseSignOut']) {
    assert.match(ipc, new RegExp(`ipcMain\\.handle\\('autobot:${ch}'[^\\n]*\\.then\\(afterPlanChange\\)\\)`), ch);
  }
  assert.match(ipc, /rea\.enforcePlan\(mcp, \{ start: !store\.getFeatures\(\)\.reaDisabled/);
  assert.match(ipc, /require\('\.\.\/extbridge'\)\.enforcePlan\(\)/);
});
