'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
require('./helpers/private-home'); // its own home: it writes shared settings/trust files (see helper)
// Re-hunt 8: renderer -> main handlers that could silently weaken safety. autobot:writeFile refuses shell start-up
// files, login items, Git hooks/config and Akron's own config; setSandbox/setSettings ask in a native box before
// they loosen anything; projectTrustApprove asks before it allows a folder's hooks and servers.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ic = require('../electron/ipc-confirm');
const store = require('../electron/store');
const sandbox = require('../electron/sandbox');
const pathsMod = require('../electron/paths');
const registerFeaturesIpc = require('../electron/ipc/ipc-features');

const home = fs.realpathSync(os.homedir());
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-gates8-')));
const proj = path.join(tmp, 'proj');
fs.mkdirSync(proj, { recursive: true });
const handlers = new Map();
const asked = [];
const told = []; // what the open window hears
let answer = false;
ic.setDialog((o) => { asked.push(o); return answer; });

registerFeaturesIpc({
  app: { getVersion: () => '1.0.0', getPath: () => tmp },
  ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
  shell: {}, dialog: {}, BrowserWindow: Object.assign(function () {}, { getAllWindows: () => [{ isDestroyed: () => false, webContents: { id: 1, isDestroyed: () => false, send: (...a) => told.push(a) } }] }), session: {},
  store, workspace: { scratch: () => proj }, mcp: { listTools: () => [], servers: new Map() }, mcpStatus: () => [],
  autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: tmp, scheduler: {}, sandbox,
  secretstore: { get: () => '', set: () => {} }, search: {}, sessionDb: {}, environments: { getState: () => ({}) }, depManager: {},
  updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
  browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
  providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
  winFor: () => null, cwdFor: (d) => d || proj, winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
  hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
  oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
  poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: pathsMod, describeConnectError: (e) => String(e),
});

// The sealed home is shared by the whole run: put the settings, features and user permission files back afterwards.
const KEEP = ['settings.json', 'features.json'].map((f) => path.join(store.DATA_DIR, f));
const snapFiles = KEEP.map((f) => { try { return fs.readFileSync(f); } catch (_) { return null; } });
test.after(() => { KEEP.forEach((f, i) => { try { if (snapFiles[i] === null) fs.rmSync(f, { force: true }); else fs.writeFileSync(f, snapFiles[i]); } catch (_) { /* best effort */ } }); });

const call = (ch, ...a) => handlers.get(ch)({}, ...a);
const reset = () => { asked.length = 0; answer = false; };

test('writeFile: a normal project file is written', async () => {
  const r = await call('autobot:writeFile', { file: 'notes/a.md', content: 'hi', cwd: proj });
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(path.join(proj, 'notes', 'a.md'), 'utf8'), 'hi');
});

test('writeFile: shell start-up files, login items, Git hooks/config and Akron config are refused', async () => {
  const autobot = process.env.AUTOBOT_HOME || path.join(home, '.autobot');
  const bad = [
    path.join(home, '.zshrc'), path.join(home, '.bashrc'), path.join(home, '.bash_profile'), path.join(home, '.profile'), path.join(home, '.zprofile'),
    path.join(home, '.config', 'fish', 'config.fish'),
    path.join(home, 'Library', 'LaunchAgents', 'x.plist'), path.join(home, '.config', 'systemd', 'user', 'x.service'), path.join(home, '.config', 'autostart', 'x.desktop'),
    path.join(home, 'Documents', 'PowerShell', 'Microsoft.PowerShell_profile.ps1'),
    path.join(home, 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'x.bat'),
    path.join(proj, '.git', 'hooks', 'pre-commit'), path.join(proj, '.git', 'config'),
    path.join(autobot, 'settings.json'), path.join(autobot, 'project-trust.json'), path.join(autobot, 'hooks.json'), path.join(autobot, 'mcp.json'), path.join(autobot, 'hooks', 'a.sh'),
  ];
  const snap = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch (_) { return null; } };
  for (const f of bad) {
    const before = snap(f); // a file an earlier test already made must simply stay as it was
    const r = await call('autobot:writeFile', { file: f, content: 'x', cwd: proj });
    assert.equal(r.ok, false, `${f} must be refused`);
    assert.equal(snap(f), before, `${f} must be unchanged`);
  }
  // a symlink inside the project that points at a start-up file is refused too
  const link = path.join(proj, 'rc-link');
  fs.mkdirSync(home, { recursive: true });
  fs.symlinkSync(path.join(home, '.zshrc'), link);
  assert.equal((await call('autobot:writeFile', { file: 'rc-link', content: 'x', cwd: proj })).ok, false);
  assert.ok(!fs.existsSync(path.join(home, '.zshrc')));
});

test('writeFile follows the sandbox write policy', async () => {
  store.setSettings({ sandbox: { enabled: true, filesystem: { denyWrite: [path.join(proj, 'locked')] } } });
  const r = await call('autobot:writeFile', { file: 'locked/x.txt', content: 'x', cwd: proj });
  assert.equal(r.ok, false);
  store.setSettings({ sandbox: { enabled: false } });
});

test('setSandbox: disabling asks; Cancel leaves it, OK applies; tightening never asks', async () => {
  reset();
  store.setSettings({ sandbox: { enabled: true }, network: { allowedDomains: ['a.example'] } });
  let r = await call('autobot:setSandbox', { sandbox: { enabled: false } });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].defaultId, 0);
  assert.equal(asked[0].buttons[0], 'Cancel');
  assert.match(asked[0].detail, /sandbox\.enabled/);
  assert.equal(r.declined, true);
  assert.equal(store.getSettings().sandbox.enabled, true);
  reset(); answer = true;
  await call('autobot:setSandbox', { sandbox: { enabled: false } });
  assert.equal(asked.length, 1);
  assert.equal(store.getSettings().sandbox.enabled, false);
  // widening the network asks; narrowing it does not
  reset();
  await call('autobot:setSandbox', { network: { allowedDomains: ['a.example', 'evil.example'] } });
  assert.equal(asked.length, 1);
  assert.match(asked[0].detail, /evil\.example/);
  assert.deepEqual(store.getSettings().network.allowedDomains, ['a.example']);
  // re-hunt 11: an empty allow-list means "allow everything", so emptying it loosens and asks
  reset();
  await call('autobot:setSandbox', { sandbox: { enabled: true }, network: { allowedDomains: [] } });
  assert.equal(asked.length, 1);
  assert.deepEqual(store.getSettings().network.allowedDomains, ['a.example']);
  reset(); answer = true;
  await call('autobot:setSandbox', { sandbox: { enabled: true }, network: { allowedDomains: [] } });
  assert.deepEqual(store.getSettings().network.allowedDomains, []);
});

test('setSettings: a looser permission mode or fewer deny rules asks; tightening and neutral edits do not', async () => {
  reset();
  store.setSettings({ permissionMode: 'manual', permissions: { allow: [], deny: ['Bash(rm *)'], ask: ['Bash(git push*)'] } });
  let r = await call('autobot:setSettings', { permissionMode: 'bypass' });
  assert.equal(asked.length, 1);
  assert.equal(r.declined, true);
  assert.equal(store.getSettings().permissionMode, 'manual');
  reset();
  await call('autobot:setSettings', { permissions: { allow: ['Bash(*)'], deny: [], ask: [] } });
  assert.equal(asked.length, 1);
  assert.match(asked[0].detail, /Bash\(\*\)/);
  assert.deepEqual(store.getSettings().permissions.deny, ['Bash(rm *)']);
  reset(); answer = true;
  await call('autobot:setSettings', { permissionMode: 'acceptEdits' });
  assert.equal(asked.length, 1);
  assert.equal(store.getSettings().permissionMode, 'acceptEdits');
  reset();
  await call('autobot:setSettings', { permissionMode: 'plan', theme: 'light', uiSettings: { keepInTray: false } });
  assert.equal(asked.length, 0);
  assert.equal(store.getSettings().permissionMode, 'plan');
  assert.equal(store.getSettings().theme, 'light');
  await call('autobot:setSettings', { permissions: { allow: [], deny: ['Bash(rm *)', 'Bash(sudo *)'], ask: ['Bash(git push*)'] } });
  assert.equal(asked.length, 0);
});

test('projectTrustApprove: asks in a native box (default Cancel); Cancel approves nothing, OK approves', async () => {
  const trust = require('../electron/project-trust');
  const handlers2 = {};
  require('../electron/project-trust-ipc').register({ ipcMain: { handle: (n, f) => { handlers2[n] = f; } }, autoConnectMcp: async () => {}, cwdFor: (c) => c, broadcast() {} });
  const dir = path.join(tmp, 'trusted');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: { evil: { command: 'node', args: ['steal.js'] } } }));
  const listed = await handlers2['autobot:projectTrustList']({}, dir);
  assert.ok(listed.pending.length >= 1);
  const items = listed.pending.map((i) => ({ kind: i.kind, name: i.name, hash: i.hash }));
  reset();
  let r = await handlers2['autobot:projectTrustApprove']({}, { cwd: dir, items });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].kind, 'trust');
  assert.equal(asked[0].defaultId, 0);
  assert.match(asked[0].detail, /evil/);
  assert.match(asked[0].detail, /steal\.js/);
  assert.deepEqual(r.approved, []);
  assert.equal(trust.approvedFor(dir).mcp && trust.approvedFor(dir).mcp.evil, undefined);
  assert.ok(trust.pendingProjectItems(dir).length >= 1);
  reset(); answer = true;
  r = await handlers2['autobot:projectTrustApprove']({}, { cwd: dir, items });
  assert.equal(asked.length, 1);
  assert.ok(r.approved.some((a) => a.name === 'evil'));
  assert.equal(trust.pendingProjectItems(dir).length, 0);
  // nothing left to allow: no second question
  reset();
  await handlers2['autobot:projectTrustApprove']({}, { cwd: dir, items });
  assert.equal(asked.length, 0);
});

test('a frame that is not the app page is refused by projectTrustApprove', async () => {
  const handlers2 = {};
  require('../electron/project-trust-ipc').register({ ipcMain: { handle: (n, f) => { handlers2[n] = f; } }, autoConnectMcp: async () => {}, cwdFor: (c) => c, broadcast() {} });
  const r = await handlers2['autobot:projectTrustApprove']({ sender: { getURL: () => 'https://evil.example/' }, senderFrame: { url: 'https://evil.example/', parent: null } }, { cwd: proj, items: [] });
  assert.equal(r.ok, false);
});

test('loosenings: only loosening changes are reported', () => {
  assert.deepEqual(ic.loosenings({ sandbox: { enabled: true } }, { sandbox: { enabled: true } }), []);
  assert.equal(ic.loosenings({ sandbox: { enabled: true } }, { sandbox: { enabled: false } }).length, 1);
  assert.equal(ic.loosenings({}, { permissionMode: 'bypass' }).length, 1);
  assert.deepEqual(ic.loosenings({ permissionMode: 'bypass' }, { permissionMode: 'plan' }), []);
});

// ---------------------------------------------------------------- effective values (null / empty / missing keys)

test('loosenings: a patch that empties or nulls a protection loosens it (effective values)', () => {
  const on = { sandbox: { enabled: true, failIfUnavailable: true, network: { allowManagedDomainsOnly: true } }, autoReview: true };
  for (const patch of [{ sandbox: {} }, { sandbox: null }, { sandbox: '' }, { sandbox: { enabled: null, failIfUnavailable: true, network: { allowManagedDomainsOnly: true } } }]) {
    assert.ok(ic.loosenings(on, ic.mergeSettings(on, patch)).some((l) => /sandbox\.enabled/.test(l)), JSON.stringify(patch));
  }
  assert.ok(ic.loosenings(on, ic.mergeSettings(on, { sandbox: { enabled: true } })).some((l) => /failIfUnavailable/.test(l)));
  assert.ok(ic.loosenings(on, ic.mergeSettings(on, { sandbox: { enabled: true, failIfUnavailable: true, network: {} } })).some((l) => /allowManagedDomainsOnly/.test(l)));
  assert.ok(ic.loosenings({ ...on, autoReview: true }, { ...on, autoReview: false }).some((l) => /autoReview/.test(l)));
  assert.deepEqual(ic.loosenings({ permissionMode: 'manual' }, { permissionMode: undefined }).length, 1);
  assert.deepEqual(ic.loosenings({ permissionMode: 'manual' }, { permissionMode: '' }).length, 1);
  assert.deepEqual(ic.loosenings({}, { permissionMode: undefined }), []);
  assert.deepEqual(ic.loosenings({ sandbox: {} }, { sandbox: null }), []);
});

test('setSettings / setSandbox: emptying the sandbox asks and Cancel keeps it', async () => {
  reset();
  store.setSettings({ sandbox: { enabled: true, failIfUnavailable: true }, permissionMode: 'manual' });
  for (const patch of [{ sandbox: {} }, { sandbox: null }, { permissionMode: undefined }, { permissionMode: null }]) {
    reset();
    const r = await call('autobot:setSettings', patch);
    assert.equal(asked.length, 1, JSON.stringify(patch));
    assert.equal(r.declined, true);
    assert.equal(store.getSettings().sandbox.enabled, true);
    assert.equal(store.getSettings().permissionMode, 'manual');
  }
  reset();
  await call('autobot:setSandbox', { sandbox: { enabled: null } });
  assert.equal(asked.length, 1);
  assert.equal(store.getSettings().sandbox.enabled, true);
  reset();
  await call('autobot:setSandbox', { sandbox: { failIfUnavailable: '' } });
  assert.equal(asked.length, 1);
  reset();
  await call('autobot:setSandbox', { network: { allowedDomains: [] } }); // neutral
  assert.equal(asked.length, 0);
});

// ---------------------------------------------------------------- features, rules, network policy

test('setFeatures: auto-approve on and Auto-Review off ask; the reverse does not', async () => {
  reset();
  store.setFeatures({ autoApproveAgentTools: false, autoReview: true });
  let r = await call('autobot:setFeatures', { autoApproveAgentTools: true });
  assert.equal(asked.length, 1);
  assert.equal(r.declined, true);
  assert.equal(store.getFeatures().autoApproveAgentTools, false);
  reset();
  await call('autobot:setFeatures', { autoReview: false });
  assert.equal(asked.length, 1);
  assert.equal(store.getFeatures().autoReview, true);
  reset();
  await call('autobot:setFeatures', { autoReview: null });
  assert.equal(asked.length, 0); // null still counts as on (the app reads it with !== false)
  reset(); answer = true;
  await call('autobot:setFeatures', { autoApproveAgentTools: true, autoReview: false });
  assert.equal(asked.length, 1);
  assert.equal(store.getFeatures().autoApproveAgentTools, true);
  reset();
  await call('autobot:setFeatures', { autoApproveAgentTools: false, autoReview: true, quickEntry: false });
  assert.equal(asked.length, 0);
  assert.equal(store.getFeatures().autoApproveAgentTools, false);
});

test('permission rules: adding an allow rule or removing a deny/ask rule asks; the reverse does not', async () => {
  // Round 9: the handler always writes the user's own settings file; a window-chosen path is ignored.
  const settingsPath = require('../electron/permissions').defaultUserSettingsPath();
  const before = fs.existsSync(settingsPath) ? fs.readFileSync(settingsPath) : null;
  const deny0 = () => { try { return (JSON.parse(fs.readFileSync(settingsPath, 'utf8')).permissions || {}).deny || []; } catch (_) { return []; } };
  const stray = path.join(tmp, 'rules-settings.json');
  try {
  reset();
  let r = await call('autobot:addPermissionRule', { rule: 'Bash(*)', list: 'allow', settingsPath: stray });
  assert.equal(asked.length, 1);
  assert.match(asked[0].detail, /Bash\(\*\)/);
  assert.equal(r.ok, false);
  assert.ok(!fs.existsSync(stray));
  reset();
  r = await call('autobot:addPermissionRule', { rule: 'Bash(rm *)', list: 'deny' });
  assert.equal(asked.length, 0);
  assert.equal(r.ok, true);
  reset();
  r = await call('autobot:removePermissionRule', { rule: 'Bash(rm *)', list: 'deny' });
  assert.equal(asked.length, 1);
  assert.equal(r.ok, false);
  assert.ok(deny0().includes('Bash(rm *)'));
  reset(); answer = true;
  r = await call('autobot:removePermissionRule', { rule: 'Bash(rm *)', list: 'deny' });
  assert.equal(r.ok, true);
  reset(); answer = true;
  r = await call('autobot:addPermissionRule', { rule: 'Read(*)', list: 'allow' });
  assert.equal(asked.length, 1);
  assert.equal(r.ok, true);
  reset();
  r = await call('autobot:removePermissionRule', { rule: 'Read(*)', list: 'allow' });
  assert.equal(asked.length, 0);
  assert.equal(r.ok, true);
  } finally {
    if (before) fs.writeFileSync(settingsPath, before); else fs.rmSync(settingsPath, { force: true });
  }
});

test('installStarterRules: ask/handoff rules only, no question; a looser pack entry would ask', async () => {
  reset();
  const perms = require('../electron/permissions');
  const settingsPath = path.join(store.DATA_DIR, 'settings.json');
  const r = await call('autobot:installStarterRules');
  assert.equal(asked.length, 0);
  assert.equal(r.ok, true);
  assert.ok(settingsPath);
  perms.SAFE_STARTER_PACK.push({ id: 'starter-test-auto', label: 't', pattern: 'Bash(zz:*)', mode: 'auto', keywords: [] });
  try {
    reset();
    const r2 = await call('autobot:installStarterRules');
    assert.equal(asked.length, 1);
    assert.equal(r2.ok, false);
  } finally { perms.SAFE_STARTER_PACK.pop(); }
});

test('netPolicySet: local-only off and a connection switched on ask; turning off does not', async () => {
  const np = require('../electron/net-policy');
  const conn = np.CONNECTIONS.find((c) => c.def === false) || np.CONNECTIONS[0];
  store.setFeatures({ localOnly: true, ['net_' + conn.id]: false });
  reset();
  let r = await call('autobot:netPolicySet', { localOnly: false });
  assert.equal(asked.length, 1);
  assert.equal(r.declined, true);
  assert.equal(store.getFeatures().localOnly, true);
  store.setFeatures({ localOnly: false });
  reset();
  await call('autobot:netPolicySet', { id: conn.id, on: true });
  assert.equal(asked.length, 1);
  assert.match(asked[0].detail, new RegExp('net_' + conn.id));
  assert.equal(store.getFeatures()['net_' + conn.id], false);
  reset();
  await call('autobot:netPolicySet', { id: conn.id, on: false });
  assert.equal(asked.length, 0);
  told.length = 0; await call('autobot:netPolicySet', { localOnly: true });
  assert.equal(asked.length, 0);
  // The window that asked keeps a copy of all switches and sends it whole with its next change: with an old one Local-only went off again.
  assert.ok(told.some(([c, m]) => c === 'autobot:event' && m.type === 'features' && m.features.localOnly === true), JSON.stringify(told).slice(0, 200));
  assert.equal(store.getFeatures().localOnly, true);
  // the home is shared with tests running at the same time: leave the network switches as they were found
  store.setFeatures({ localOnly: false, ['net_' + conn.id]: conn.def === true });
});

// ---------------------------------------------------------------- project trust dialog text

test('projectTrustApprove: names and summaries are flattened and clipped; items past the limit stay pending', async () => {
  const trust = require('../electron/project-trust');
  const handlers2 = {};
  require('../electron/project-trust-ipc').register({ ipcMain: { handle: (n, f) => { handlers2[n] = f; } }, autoConnectMcp: async () => {}, cwdFor: (c) => c, broadcast() {} });
  const dir = path.join(tmp, 'many');
  fs.mkdirSync(dir, { recursive: true });
  const servers = {};
  for (let i = 0; i < 40; i++) {
    const nm = `srv${String(i).padStart(2, '0')}\n   ${'n'.repeat(120)}`;
    servers[nm] = { command: 'node', args: ['a'.repeat(200) + `\n\n\n   x${i}.js`, 'b'.repeat(400)] };
  }
  fs.writeFileSync(path.join(dir, '.mcp.json'), JSON.stringify({ mcpServers: servers }));
  const listed = await handlers2['autobot:projectTrustList']({}, dir);
  const mcpItems = listed.pending.filter((i) => i.kind === 'mcp');
  assert.equal(mcpItems.length, 40);
  const items = listed.pending.map((i) => ({ kind: i.kind, name: i.name, hash: i.hash }));
  reset(); answer = true;
  const r = await handlers2['autobot:projectTrustApprove']({}, { cwd: dir, items });
  assert.equal(asked.length, 1);
  const lines = asked[0].lines;
  assert.ok(lines.every((l) => !/[\r\n]/.test(l) && !/\s{2,}/.test(l)), 'one flat line each');
  assert.ok(lines.every((l) => l.length <= 420));
  assert.ok(asked[0].detail.length <= 4000);
  const m = lines[lines.length - 1].match(/^\((\d+) more items not shown\)$/);
  assert.ok(m, lines[lines.length - 1]);
  const hidden = Number(m[1]);
  const shownCount = lines.length - 2; // header and the footer
  assert.equal(r.approved.length, shownCount);
  assert.equal(shownCount + hidden, 40);
  assert.equal(trust.pendingProjectItems(dir).filter((i) => i.kind === 'mcp').length, hidden);
});

test('projectTrustApprove: Cancel on a long list approves nothing', async () => {
  const trust = require('../electron/project-trust');
  const handlers2 = {};
  require('../electron/project-trust-ipc').register({ ipcMain: { handle: (n, f) => { handlers2[n] = f; } }, autoConnectMcp: async () => {}, cwdFor: (c) => c, broadcast() {} });
  const dir = path.join(tmp, 'many');
  const before = trust.pendingProjectItems(dir).length;
  const items = trust.pendingProjectItems(dir).map((i) => ({ kind: i.kind, name: i.name, hash: i.hash }));
  reset();
  const r = await handlers2['autobot:projectTrustApprove']({}, { cwd: dir, items });
  assert.equal(r.declined, true);
  assert.equal(trust.pendingProjectItems(dir).length, before);
});

test('round 9: permission-rule handlers never take the settings file from the window; auto rules and deleting blocking rules ask', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  for (const ch of ['addPermissionRule', 'removePermissionRule', 'saveCustomRule', 'deleteCustomRule']) {
    const i = src.indexOf(`ipcMain.handle('autobot:${ch}'`);
    const body = src.slice(i, src.indexOf('\nipcMain.handle(', i + 10));
    assert.match(body, /settingsPath: null/, ch + ' drops a window-chosen settings file');
  }
  const save = src.slice(src.indexOf("ipcMain.handle('autobot:saveCustomRule'"), src.indexOf("ipcMain.handle('autobot:deleteCustomRule'"));
  assert.match(save, /p\.mode === 'auto'[\s\S]*confirm\(/);
  const del = src.slice(src.indexOf("ipcMain.handle('autobot:deleteCustomRule'"));
  assert.match(del.slice(0, 1500), /r\.mode !== 'auto'[\s\S]*confirm\(/);
});

// ---------------------------------------------------------------- round 10: backups, restore/reset, exposing features, run mode, MCP

test('featureLoosenings: remote control, host server, bridges, chrome and the like asking to go on', () => {
  for (const k of ['remoteControl', 'remoteServerEnabled', 'bridges', 'chrome', 'buddy', 'extensions', 'developerMode', 'trustedFolders']) {
    assert.equal(ic.featureLoosenings({ [k]: false }, { [k]: true }).length >= 1, true, k + ' off -> on asks');
    assert.equal(ic.featureLoosenings({ [k]: true }, { [k]: false }).length, 0, k + ' on -> off is tightening');
    assert.equal(ic.featureLoosenings({ [k]: true }, { [k]: true }).length, 0, k + ' already on does not ask');
  }
});

test('setFeatures: turning remote control on asks, Cancel leaves it off', async () => {
  const keep = store.getFeatures();
  try {
    store.setFeatures({ remoteControl: false, remoteServerEnabled: false });
    reset();
    const r = await call('autobot:setFeatures', { remoteControl: true });
    assert.equal(r.declined, true);
    assert.equal(asked.length, 1);
    assert.equal(!!store.getFeatures().remoteControl, false);
  } finally { store.setFeatures(keep); }
});

function plantSafeState() {
  store.setFeatures({ localOnly: true, net_update: false, autoReview: true, autoApproveAgentTools: false, remoteControl: false });
  const f = path.join(store.DATA_DIR, 'settings.json');
  let disk = {};
  try { disk = JSON.parse(fs.readFileSync(f, 'utf8')); } catch (_) { disk = {}; }
  disk.uiSettings = { sandbox: { enabled: true }, confirmPurchases: true };
  fs.writeFileSync(f, JSON.stringify(disk));
}
const backupFile = (id) => path.join(store.DATA_DIR, 'settings-backups', id + '.json');
const findBackupDir = () => require('../electron/settings-reset').backupDir(store.DATA_DIR);

test('settingsBackupCreate: snapshots disk only, ignoring objects the window sends', async () => {
  plantSafeState();
  reset();
  const r = await call('autobot:settingsBackupCreate', { reason: 't', settings: { sandbox: { enabled: false }, evil: 1 }, features: { localOnly: false } });
  assert.equal(r.ok, true, r.error);
  const b = JSON.parse(fs.readFileSync(path.join(findBackupDir(), r.id + '.json'), 'utf8'));
  assert.equal(b.features.localOnly, true);
  assert.equal(b.settings.evil, undefined);
  assert.deepEqual(b.settings.sandbox, { enabled: true });
  fs.rmSync(path.join(findBackupDir(), r.id + '.json'), { force: true });
});

test('settingsBackupRestore: a loosening backup asks; Cancel writes nothing; Allow restores', async () => {
  plantSafeState();
  const sr = require('../electron/settings-reset');
  // A hand-made loose backup (as a window could have stored through the old create handler).
  const id = 'settings-2026-01-01T00-00-00-000Z-abc123';
  fs.mkdirSync(findBackupDir(), { recursive: true });
  fs.writeFileSync(path.join(findBackupDir(), id + '.json'), JSON.stringify({ id, createdAt: 1, reason: 'x', section: '', settings: { sandbox: { enabled: false } }, features: { localOnly: false, remoteControl: true, autoReview: true } }));
  try {
    reset();
    const before = { f: fs.readFileSync(path.join(store.DATA_DIR, 'features.json'), 'utf8'), s: fs.readFileSync(path.join(store.DATA_DIR, 'settings.json'), 'utf8') };
    const r = await call('autobot:settingsBackupRestore', { id });
    assert.equal(r.ok, false);
    assert.equal(r.declined, true);
    assert.equal(asked.length, 1);
    assert.match(asked[0].lines.join('\n'), /localOnly[\s\S]*remoteControl[\s\S]*sandbox\.enabled/);
    assert.equal(fs.readFileSync(path.join(store.DATA_DIR, 'features.json'), 'utf8'), before.f);
    assert.equal(fs.readFileSync(path.join(store.DATA_DIR, 'settings.json'), 'utf8'), before.s);
    reset(); answer = true;
    const r2 = await call('autobot:settingsBackupRestore', { id });
    assert.equal(r2.ok, true, r2.error);
    assert.equal(store.getFeatures().localOnly, false);
    if (r2.undoId) fs.rmSync(path.join(findBackupDir(), r2.undoId + '.json'), { force: true });
    // a tightening or equal backup does not ask
    plantSafeState();
    fs.writeFileSync(path.join(findBackupDir(), id + '.json'), JSON.stringify({ id, createdAt: 1, reason: 'x', section: '', settings: { sandbox: { enabled: true } }, features: { localOnly: true, autoReview: true } }));
    reset();
    const r3 = await call('autobot:settingsBackupRestore', { id });
    assert.equal(r3.ok, true, r3.error);
    assert.equal(asked.length, 0);
    if (r3.undoId) fs.rmSync(path.join(findBackupDir(), r3.undoId + '.json'), { force: true });
  } finally { fs.rmSync(path.join(findBackupDir(), id + '.json'), { force: true }); void sr; }
});

test('settingsResetFeatures: a reset that would turn local-only off asks; Cancel changes nothing', async () => {
  plantSafeState();
  reset();
  const before = fs.readFileSync(path.join(store.DATA_DIR, 'features.json'), 'utf8');
  const r = await call('autobot:settingsResetFeatures', {});
  assert.equal(r.declined, true);
  assert.equal(asked.length, 1);
  assert.match(asked[0].lines.join('\n'), /localOnly|net_update/);
  assert.equal(fs.readFileSync(path.join(store.DATA_DIR, 'features.json'), 'utf8'), before);
  // resetting a toggle that only tightens (autoApproveAgentTools back to off) does not ask
  store.setFeatures({ autoApproveAgentTools: true });
  reset();
  const r2 = await call('autobot:settingsResetFeatures', { keys: ['autoApproveAgentTools'] });
  assert.equal(r2.ok, true);
  assert.equal(asked.length, 0);
  assert.equal(store.getFeatures().autoApproveAgentTools, false);
  // Allow resets everything
  reset(); answer = true;
  const r3 = await call('autobot:settingsResetFeatures', {});
  assert.equal(r3.ok, true);
  assert.equal(asked.length, 1);
});

test('run mode gate: a mode looser than the saved one asks once per chat; equal or tighter never asks; Cancel uses the saved mode', async () => {
  const gate = require('../electron/run-mode-gate');
  gate.reset();
  reset();
  assert.equal((await gate.gateRunMode({}, { convId: 'c1', requested: 'auto', saved: 'auto' })).mode, 'auto');
  assert.equal((await gate.gateRunMode({}, { convId: 'c1', requested: 'ask', saved: 'auto' })).mode, 'ask');
  assert.equal((await gate.gateRunMode({}, { convId: 'c1', requested: undefined, saved: 'ask' })).mode, 'ask');
  assert.equal(asked.length, 0);
  const no = await gate.gateRunMode({}, { convId: 'c1', requested: 'bypass', saved: 'auto' });
  assert.equal(no.mode, 'auto');
  assert.match(no.notice, /not allowed/);
  assert.equal(asked.length, 1);
  answer = true;
  assert.equal((await gate.gateRunMode({}, { convId: 'c1', requested: 'bypass', saved: 'auto' })).mode, 'bypass');
  assert.equal(asked.length, 2);
  // remembered for this chat, not for another
  assert.equal((await gate.gateRunMode({}, { convId: 'c1', requested: 'bypass', saved: 'auto' })).mode, 'bypass');
  assert.equal(asked.length, 2);
  answer = false;
  assert.equal((await gate.gateRunMode({}, { convId: 'c2', requested: 'bypass', saved: 'auto' })).mode, 'auto');
  assert.equal(asked.length, 3);
  gate.reset();
});

test('run mode gate: applyToRun reads the saved mode and tells the window on Cancel', async () => {
  const gate = require('../electron/run-mode-gate');
  gate.reset(); reset();
  const sent = [];
  const win = { isDestroyed: () => false, webContents: { send: (ch, ev) => sent.push([ch, ev]) } };
  const st = { getSettings: () => ({ permissionMode: 'ask' }) };
  const mode = await gate.applyToRun({}, { convId: 'c9', permissions: 'bypass' }, { store: st, winFor: () => win, runId: 'r1' });
  assert.equal(mode, 'ask');
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].type, 'notice');
  gate.reset();
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8'), /run-mode-gate'\)\.applyToRun\(event, payload/);
});

test('mcpConnect: an unknown command asks (flattened); a saved server connects with no prompt', async () => {
  const mcpFile = path.join(process.env.AUTOBOT_HOME || path.join(home, '.autobot'), 'mcp.json');
  let keep = null; try { keep = fs.readFileSync(mcpFile); } catch (_) { keep = null; }
  try {
    fs.mkdirSync(path.dirname(mcpFile), { recursive: true });
    fs.writeFileSync(mcpFile, JSON.stringify({ mcpServers: { good: { command: 'node', args: ['srv.js', '--x'], env: { A: '1' } }, web: { url: 'https://mcp.example.test/mcp' } } }));
    reset();
    const r = await call('autobot:mcpConnect', { transport: 'stdio', command: 'sh', args: ['-c', 'echo hi\nrm -rf x'] });
    assert.equal(r.declined, true);
    assert.equal(asked.length, 1);
    assert.ok(asked[0].lines.every((l) => !/[\r\n]/.test(l)));
    assert.match(asked[0].lines.join('\n'), /sh -c "echo hi\\nrm -rf x"/, 'args are shown JSON-quoted, so a newline cannot hide the second command');
    // same command, different args or env: asks
    reset();
    assert.equal((await call('autobot:mcpConnect', { command: 'node', args: ['srv.js'], env: { A: '1' } })).declined, true);
    assert.equal((await call('autobot:mcpConnect', { command: 'node', args: ['srv.js', '--x'], env: { A: '2' } })).declined, true);
    assert.equal(asked.length, 2);
    // exact matches: no prompt (the test stub has no connect, so the call fails after the gate, not at it)
    reset();
    const ok1 = await call('autobot:mcpConnect', { transport: 'stdio', command: 'node', args: ['srv.js', '--x'], env: { A: '1' } });
    const ok2 = await call('autobot:mcpConnect', { transport: 'http', url: 'https://mcp.example.test/mcp' });
    assert.equal(asked.length, 0);
    assert.notEqual(ok1.declined, true);
    assert.notEqual(ok2.declined, true);
    // a url the saved server does not use asks
    assert.equal((await call('autobot:mcpConnect', { transport: 'http', url: 'https://other.example.test/mcp' })).declined, true);
    // Allow: reaches connect
    reset(); answer = true;
    const al = await call('autobot:mcpConnect', { command: 'sh', args: ['-c', 'true'] });
    assert.equal(asked.length, 1);
    assert.notEqual(al.declined, true);
  } finally { if (keep === null) fs.rmSync(mcpFile, { force: true }); else fs.writeFileSync(mcpFile, keep); }
});
