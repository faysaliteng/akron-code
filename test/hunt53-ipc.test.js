'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
require('./helpers/private-home'); // its own home: it writes settings, skills and the router config
// Hunt 53 (19 Dec 2026): IPC handlers a page script can call. Studio extract/reveal stay inside the project, a
// screenshot id must be the sender's own webview, double Resume / double Run start one swarm / one replay,
// router restarts queue, unfurlMany obeys the link-preview switch, setSettings merges onto fresh settings after
// the box, and the @ file list never walks the home folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h53-')));
process.env.AKRON_SWARM_STATE_DIR = path.join(tmp, 'swarm-state');
process.env.FREELM_DISABLE_COMPAT_PORT = '1'; // the fake router has one port
const proj = path.join(tmp, 'proj');
const outside = path.join(tmp, 'outside');
const downloads = path.join(tmp, 'Downloads');
for (const d of [proj, outside, downloads, path.join(tmp, 'scratch')]) fs.mkdirSync(d, { recursive: true });
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });

const ic = require('../electron/ipc-confirm');
const store = require('../electron/store');
const sandbox = require('../electron/sandbox');
const pathsMod = require('../electron/paths');
const browser = require('../electron/browser');
const asked = [];
let answer = false;
let onAsk = null;
ic.setDialog(async (o) => { asked.push(o); if (onAsk) await onAsk(o); return answer; });
const reset = () => { asked.length = 0; answer = false; onAsk = null; };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

// ---- the features handlers (ipc-features registers ipc-features-2 at its end) ----
const opened = [];
const shown = [];
const handlers = new Map();
require('../electron/ipc/ipc-features')({
  app: { getVersion: () => '1.0.0', getPath: (k) => (k === 'downloads' ? downloads : tmp) },
  ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
  shell: { openPath: (p) => { opened.push(p); return Promise.resolve(''); }, showItemInFolder: (p) => shown.push(p) },
  dialog: {}, BrowserWindow: Object.assign(function () {}, { getAllWindows: () => [] }), session: {},
  store, workspace: { scratch: () => path.join(tmp, 'scratch') }, mcp: { listTools: () => [], servers: new Map() }, mcpStatus: () => [],
  autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: tmp, scheduler: {}, sandbox,
  secretstore: { get: () => '', set: () => {} }, search: {}, sessionDb: {}, environments: { getState: () => ({}) }, depManager: {},
  updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
  browser, gdrive: {}, runAgent: async () => [], providertransport: {},
  providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
  winFor: () => null, cwdFor: (d) => d || proj, winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
  hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
  oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
  poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: pathsMod, describeConnectError: (e) => String(e),
});
const studio = (p) => handlers.get('autobot:studioAction')({ sender: {} }, p);

function makeZip(file) {
  const AdmZip = require('adm-zip');
  const z = new AdmZip();
  z.addFile('a.txt', Buffer.from('A'));
  z.addFile('docs/b.txt', Buffer.from('B'));
  z.writeZip(file);
  return file;
}

// ---------------------------------------------------------------- 1: extract_archive
test('1: extract_archive refuses a destDir outside the project, the home folder and ~/.ssh', async () => {
  const zip = makeZip(path.join(proj, 'pack.zip'));
  for (const dest of [outside, path.join(os.homedir(), '.ssh'), os.homedir()]) {
    const r = await studio({ action: 'extract_archive', path: zip, cwd: proj, destDir: dest });
    assert.equal(r.ok, false, dest);
    assert.equal(fs.existsSync(path.join(dest, 'a.txt')), false, dest);
  }
  const ok = await studio({ action: 'extract_archive', path: zip, cwd: proj, destDir: path.join(proj, 'out') });
  assert.equal(ok.ok, true, ok.error);
  assert.equal(fs.readFileSync(path.join(proj, 'out', 'docs', 'b.txt'), 'utf8'), 'B');
  // the default destination of an archive in Downloads is inside Downloads: allowed
  const dz = makeZip(path.join(downloads, 'dl.zip'));
  const dl = await studio({ action: 'extract_archive', path: dz, cwd: proj });
  assert.equal(dl.ok, true, dl.error);
  assert.equal(fs.existsSync(path.join(downloads, 'dl', 'a.txt')), true);
});

test('1: an entry whose parent is a link leading outside the destination is refused (zip and tar.gz paths)', async () => {
  const zip = makeZip(path.join(proj, 'pack2.zip'));
  const dest = path.join(proj, 'out2');
  fs.mkdirSync(dest, { recursive: true });
  fs.symlinkSync(outside, path.join(dest, 'docs'));
  const r = await studio({ action: 'extract_archive', path: zip, cwd: proj, destDir: dest });
  assert.equal(r.ok, false);
  assert.match(String(r.error), /link/i);
  assert.equal(fs.existsSync(path.join(outside, 'b.txt')), false, 'nothing was written through the link');
  // a file link already at an entry's place is refused too (writeFileSync would follow it)
  const dest3 = path.join(proj, 'out3');
  fs.mkdirSync(dest3, { recursive: true });
  fs.writeFileSync(path.join(outside, 'target.txt'), 'keep');
  fs.symlinkSync(path.join(outside, 'target.txt'), path.join(dest3, 'a.txt'));
  assert.throws(() => require('../electron/doc-studio').extractArchive(zip, dest3), /link/i);
  assert.equal(fs.readFileSync(path.join(outside, 'target.txt'), 'utf8'), 'keep');
  // a tar.gz with a plain destination still extracts
  const tar = Buffer.alloc(512 * 3);
  tar.write('a.txt', 0); tar.write('0000644', 100); tar.write('0000000', 108); tar.write('0000000', 116); tar.write('00000000001', 124); tar.write('00000000000', 136);
  tar.fill(' ', 148, 156); tar.write('0', 156);
  let sum = 0; for (let i = 0; i < 512; i++) sum += tar[i];
  tar.write(sum.toString(8).padStart(6, '0') + '\0 ', 148);
  tar.write('A', 512);
  const tgz = path.join(proj, 'pack.tar.gz');
  fs.writeFileSync(tgz, require('zlib').gzipSync(tar));
  const t = await studio({ action: 'extract_archive', path: tgz, cwd: proj, destDir: path.join(proj, 'out4') });
  assert.equal(t.ok, true, t.error);
  assert.equal(fs.readFileSync(path.join(proj, 'out4', 'a.txt'), 'utf8'), 'A');
});

// ---------------------------------------------------------------- 8: reveal
test('8: reveal shows a file in its folder and opens only a plain directory inside the project', async () => {
  const file = path.join(proj, 'note.txt');
  fs.writeFileSync(file, 'x');
  fs.mkdirSync(path.join(proj, 'Evil.app', 'Contents'), { recursive: true });
  fs.mkdirSync(path.join(proj, 'sub'), { recursive: true });
  opened.length = 0; shown.length = 0;
  assert.equal((await studio({ action: 'reveal', path: file, cwd: proj })).ok, true);
  assert.deepEqual(shown, [file]);
  assert.deepEqual(opened, []);
  // (p.cwd is the conversation's project folder, as for autobot:writeFile, so only the home folder, a drive root,
  // a bundle, a file or a missing path are refused here.)
  for (const cwd of [path.join(proj, 'Evil.app'), file, os.homedir(), path.parse(tmp).root, path.join(proj, 'missing')]) {
    const r = await studio({ action: 'reveal', path: path.join(proj, 'gone.png'), cwd });
    assert.equal(r.ok, false, cwd);
  }
  assert.deepEqual(opened, [], 'no bundle, file, outside or missing path was opened');
  const ok = await studio({ action: 'reveal', path: path.join(proj, 'gone.png'), cwd: path.join(proj, 'sub') });
  assert.equal(ok.ok, true);
  assert.deepEqual(opened, [path.join(proj, 'sub')]);
});

// ---------------------------------------------------------------- 9: browserScreenshot
test('9: browserScreenshot with an id captures only a webview the sender hosts', async () => {
  const sender = { id: 'sender' };
  const img = { toPNG: () => Buffer.from('png'), getSize: () => ({ width: 1, height: 1 }), toDataURL: () => 'data:image/png;base64,' };
  const captured = [];
  const emulated = [];
  const mainWc = { id: 1, getType: () => 'window', isDestroyed: () => false, capturePage: async () => { captured.push('main'); return img; }, enableDeviceEmulation: async () => { emulated.push('main'); }, disableDeviceEmulation: async () => {}, setVisualZoomLevelLimits: async () => {}, executeJavaScript: async () => 100 };
  const guest = { id: 2, getType: () => 'webview', hostWebContents: sender, isDestroyed: () => false, capturePage: async () => { captured.push('guest'); return img; } };
  const map = new Map([[1, mainWc], [2, guest]]);
  browser._setWebContentsForTests({ fromId: (n) => map.get(n) || null });
  try {
    const shot = handlers.get('autobot:browserScreenshot');
    const r1 = await shot({ sender }, true, 1);
    assert.equal(r1.ok, false, 'the main window is not a webview');
    const r2 = await shot({ sender: { id: 'other' } }, false, 2);
    assert.equal(r2.ok, false, 'another window\'s sender does not own this webview');
    assert.deepEqual(captured, []);
    assert.deepEqual(emulated, [], 'no device emulation was changed on the main window');
    const r3 = await shot({ sender }, false, 2);
    assert.equal(r3.ok, true, r3.error);
    assert.deepEqual(captured, ['guest']);
    try { fs.rmSync(r3.path, { force: true }); } catch (_) {}
  } finally { browser._setWebContentsForTests(null); }
});

// ---------------------------------------------------------------- 2: swarm Resume twice
test('2: two quick Resume clicks start one swarm (host path) and queue one chat message (chat path)', async () => {
  const swarmControl = require('../electron/swarm-control');
  const swarmState = require('../electron/swarm-state');
  const sh = new Map();
  let existsResolvers = [];
  let existsAnswer = false;
  const sessionDb = { conversationExists: () => new Promise((r) => existsResolvers.push(() => r(existsAnswer))) };
  require('../electron/ipc/ipc-swarm-control')({ ipcMain: { handle: (ch, fn) => sh.set(ch, fn) }, BrowserWindow: { getAllWindows: () => [] }, store, runAgent: async () => [], hydrateProvider: async (p) => p, oneLine: (e) => String((e && e.message) || e), sessionDb });
  const ctl = (payload, sender) => sh.get('autobot:swarmControl')({ sender }, payload);
  const launches = [];
  swarmControl.setLauncher((st) => new Promise((res) => { launches.push(st.id); setTimeout(() => res({ answer: 'done' }), 40); }));
  try {
    assert.equal(swarmState.save({ id: 'run1', goal: 'g', tasks: [{ id: 't1' }], results: {}, chat: { convId: 'c1' } }), true);
    // host path: the chat is gone
    existsAnswer = false;
    const p1 = ctl({ action: 'resume-run', stateId: 'run1' });
    const p2 = ctl({ action: 'resume-run', stateId: 'run1' });
    const r2 = await p2;
    assert.equal(r2.ok, false);
    assert.match(r2.error, /still running/);
    for (const r of existsResolvers.splice(0)) r();
    const r1 = await p1;
    assert.equal(r1.ok, true, r1.error);
    assert.equal(r1.started, true);
    await tick(80);
    assert.deepEqual(launches, ['run1'], 'one launch, not two, on the same worktrees');
    // the reservation is released when the run ends: a new resume launches again
    const again = ctl({ action: 'resume-run', stateId: 'run1' });
    await tick(0);
    for (const r of existsResolvers.splice(0)) r();
    assert.equal((await again).ok, true);
    await tick(80);
    assert.equal(launches.length, 2);
    // chat path: the chat exists, one message is queued
    existsAnswer = true;
    const sent = [];
    const sender = { send: (ch, evt) => sent.push(evt), isDestroyed: () => false };
    assert.equal(swarmState.save({ id: 'run2', goal: 'g', tasks: [{ id: 't1' }], results: {}, chat: { convId: 'c2' } }), true);
    const q1 = ctl({ action: 'resume-run', stateId: 'run2' }, sender);
    const q2 = ctl({ action: 'resume-run', stateId: 'run2' }, sender);
    assert.match((await q2).error, /still running/);
    for (const r of existsResolvers.splice(0)) r();
    const a1 = await q1;
    assert.equal(a1.queued, true, a1.error);
    assert.equal(sent.length, 1, 'one resume message in the chat');
    // released after queuing: a third click reports the waiting request instead of "still running"
    const q3 = await ctl({ action: 'resume-run', stateId: 'run2' }, sender);
    assert.equal(q3.queued, true);
    assert.match(q3.text, /already waiting/);
    assert.equal(sent.length, 1);
    // an error path releases the reservation too
    assert.equal(swarmState.save({ id: 'run3', goal: 'g', tasks: [{ id: 't1' }], results: { t1: { status: 'done' } } }), true);
    assert.match((await ctl({ action: 'resume-run', stateId: 'run3' })).error, /nothing to resume/);
    assert.match((await ctl({ action: 'resume-run', stateId: 'run3' })).error, /nothing to resume/);
  } finally { swarmControl._reset(); }
});

// ---------------------------------------------------------------- 3: desktop skill Run twice
test('3: a second Run during the approval card is refused; a refused card frees the slot', { skip: process.platform !== 'darwin' && 'macOS only' }, async () => {
  const ds = require('../electron/desktop-skills');
  const dsTools = require('../electron/desktop-skill-tools');
  const ba = require('../electron/bridge-approval');
  const origReplay = dsTools.replayByName;
  const origGrant = ba.ensureComputerGrant;
  let replays = 0;
  let releaseReplay = null;
  dsTools.replayByName = async () => { replays += 1; await new Promise((r) => { releaseReplay = r; }); return { ok: true }; };
  const grants = [];
  ba.ensureComputerGrant = () => new Promise((r) => grants.push(r));
  const dh = new Map();
  const events = [];
  delete require.cache[require.resolve('../electron/ipc/ipc-desktop-skills')];
  require('../electron/ipc/ipc-desktop-skills').register({ ipcMain: { handle: (ch, fn) => dh.set(ch, fn) }, electron: {}, computer: {}, computeruse: {}, pendingComputerUseRef: { waiters: new Map() }, broadcast: (e) => events.push(e), store: { getFeatures: () => ({}), invalidateSkillsCache() {} } });
  try {
    const saved = ds.saveDesktopSkill({ title: 'Hunt53 flow', steps: [{ action: 'key', keys: 'cmd+s', app: 'Notes' }] });
    assert.equal(saved.ok, true, saved.error);
    const run = () => dh.get('autobot:desktopSkills')({}, 'run', { name: saved.name });
    const p1 = run();
    await tick(0);
    assert.equal(grants.length, 1, 'the card is up');
    const r2 = await run();
    assert.equal(r2.ok, false);
    assert.match(r2.error, /already replaying/);
    assert.equal(grants.length, 1, 'no second card');
    grants[0](true);
    await tick(0);
    assert.equal(replays, 1);
    releaseReplay();
    assert.equal((await p1).ok, true);
    // a refused card leaves nothing running
    const p3 = run();
    await tick(0);
    grants[1](false);
    const r3 = await p3;
    assert.equal(r3.ok, false);
    assert.match(r3.error, /did not allow/);
    const p4 = run();
    await tick(0);
    assert.equal(grants.length, 3, 'the next Run reaches the card again');
    grants[2](false);
    await p4;
    assert.equal(replays, 1);
  } finally {
    dsTools.replayByName = origReplay;
    ba.ensureComputerGrant = origGrant;
  }
});

// ---------------------------------------------------------------- 4 + 10: router restarts and listener settings
function makeRuntimes() {
  const CONFIG_FILE = path.join(tmp, 'freellm-' + Date.now() + '.json');
  const st = { listening: 0, starts: 0, inUse: 0 };
  const delay = (ms) => new Promise((r) => setTimeout(r, ms));
  const freellm = {
    CONFIG_FILE, PROVIDER_IDS: [], PROVIDERS: {},
    loadConfig: () => { try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch (_) { return {}; } },
    normalizeConfig: (c) => { const s = c && typeof c === 'object' ? c : {}; return { host: String(s.host || '127.0.0.1'), port: Number(s.port) || 3999, token: String(s.token || ''), providers: { ...(s.providers || {}) } }; },
    saveConfig: (c, f) => { fs.writeFileSync(f, JSON.stringify(c)); return f; },
    isConfigured: () => false, setFallbackKeyProvider() {}, isLoopbackHostname: (h) => /^(127\.|localhost$|::1$)/.test(String(h || '').toLowerCase()),
    start: async () => {
      st.starts += 1;
      await delay(15);
      if (st.listening > 0) { st.inUse += 1; const e = new Error('listen EADDRINUSE'); e.code = 'EADDRINUSE'; throw e; }
      st.listening += 1;
      return { port: 3999, url: 'http://127.0.0.1:3999/v1', config: {}, stop: async () => { await delay(5); st.listening -= 1; } };
    },
  };
  const h = new Map();
  const ctrl = require('../electron/ipc/ipc-runtimes')({
    app: { getPath: () => tmp }, ipcMain: { handle: (ch, fn) => h.set(ch, fn) },
    store: { getSettings: () => ({}), getOrchestrator: () => ({ enabled: false, providers: [] }) },
    workspace: { scratch: () => path.join(tmp, 'scratch') }, shells: {}, freellm, createRuntimes: () => ({}), providertransport: {},
    runAgent: async () => [], hydrateProvider: async (p) => p, hydrateOrchestrator: async (o) => ({ orch: o, dead: [] }), validateOrchestrator: async (o) => o,
    freellmFallbackApiKey: () => '', oneLine: (e) => String((e && e.message) || e), broadcast() {}, mcp: { servers: new Map() }, autoConnectMcp: async () => {},
    sessionDb: {}, notificationService: { notify() {} }, proactivity: { loadState: () => ({}), isInQuietHours: () => false }, gdrive: { status: () => ({ connected: false }) },
    depManager: {}, pluginsDir: tmp,
  });
  return { h, ctrl, st, freellm };
}

test('4: saves close together restart the router one after another; the live handle is never dropped', async () => {
  const { h, ctrl, st } = makeRuntimes();
  const save = (patch) => h.get('autobot:freellmSave')({ sender: {} }, patch);
  reset();
  const [a, b, c] = await Promise.all([save({ providers: { x: { apiKey: 'k1' } } }), save({ providers: { x: { apiKey: 'k2' } } }), save({ port: 3999 })]);
  assert.equal(a.ok && b.ok && c.ok, true);
  await ctrl._freellmRestartsSettled();
  assert.equal(st.starts, 3, 'every save restarted the router');
  assert.equal(st.inUse, 0, 'no start ran while another listener was up');
  assert.equal(st.listening, 1);
  assert.ok(ctrl._freellmHandle(), 'the live handle is kept');
  assert.equal((await ctrl.freellmStatus()).running, true);
  // a later save still stops the running router (the old bug lost the handle, so keys never took effect)
  await save({ providers: { x: { apiKey: 'k3' } } });
  await ctrl._freellmRestartsSettled();
  assert.equal(st.starts, 4);
  assert.equal(st.listening, 1);
  assert.ok(ctrl._freellmHandle());
  ctrl.stopFreeLLM();
});

test('10: a non-loopback host or a token from the page needs the native box; loopback saves without one', async () => {
  const { h, ctrl, freellm } = makeRuntimes();
  const save = (patch) => h.get('autobot:freellmSave')({ sender: {} }, patch);
  reset();
  const r = await save({ host: '0.0.0.0' });
  assert.equal(r.ok, false);
  assert.equal(r.declined, true);
  assert.equal(asked.length, 1);
  assert.ok(asked[0].lines.some((l) => /0\.0\.0\.0/.test(l) && /network/.test(l)));
  assert.notEqual(freellm.normalizeConfig(freellm.loadConfig()).host, '0.0.0.0');
  reset();
  const t = await save({ token: 'page-chosen-token' });
  assert.equal(t.ok, false);
  assert.equal(asked.length, 1);
  assert.equal(freellm.normalizeConfig(freellm.loadConfig()).token, '');
  reset();
  const lo = await save({ host: 'localhost', providers: { x: { apiKey: 'k' } } });
  assert.equal(lo.ok, true, lo.error);
  assert.equal(asked.length, 0, 'a loopback host asks nothing');
  reset();
  answer = true;
  const ok = await save({ host: '0.0.0.0' });
  assert.equal(ok.ok, true);
  assert.equal(asked.length, 1);
  assert.equal(freellm.normalizeConfig(freellm.loadConfig()).host, '0.0.0.0');
  await ctrl._freellmRestartsSettled();
  ctrl.stopFreeLLM();
});

// ---------------------------------------------------------------- 5: unfurlMany
test('5: unfurlMany obeys the link-preview switch like unfurl', async () => {
  const netPolicy = require('../electron/net-policy');
  const calls = [];
  const electron = {
    BrowserWindow: Object.assign(function () {}, { getAllWindows: () => [], fromWebContents: () => null }),
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} }, shell: {}, screen: {},
    app: { getVersion: () => '0.0.0', name: 'Akron Code', on() {} },
    ipcMain: { handle: (ch, fn) => wh.set(ch, fn), on() {} },
    session: { fromPartition: () => ({ protocol: { handle() {}, isProtocolHandled: () => true }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, on() {}, extensions: { getAllExtensions: () => [] } }), defaultSession: { protocol: { handle() {}, isProtocolHandled: () => true }, setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, setDevicePermissionHandler() {}, on() {} } },
    dialog: {},
  };
  const wh = new Map();
  const file = require.resolve('../electron/ipc/ipc-windows-extensions');
  const origLoad = Module._load;
  Module._load = function (request) { if (request === 'electron') return electron; return origLoad.apply(this, arguments); };
  delete require.cache[file];
  let reg;
  try { reg = require(file); } finally { Module._load = origLoad; delete require.cache[file]; }
  reg({
    windows: new Set(), artifactWindows: new Map(), extensionWindows: new Map(), windowIconProps: () => ({}), winFor: () => null,
    findMainWindow: () => null, focusMainWindow() {}, createWindow() {}, createTray() {}, store: { getSettings: () => ({}) },
    artifactcanvas: { isCanvas: () => false, canvasHtml: () => '' }, artifactstore: { keyFor: () => 'k', get: () => null },
    artifacttypes: { faviconDataUri: () => '', documentTitle: (l, n) => n || 'Artifact', windowTitle: (l, n) => n || 'Artifact' },
    extHost: { scan() {}, installed: () => ({ ok: true, manifest: {}, name: 'Ext' }), extensionDir: () => null, detachSink() {}, servePage: () => ({ ok: true, body: '', mime: 'text/html' }), extensions: new Map() },
    extensionhost: { normalizeExtensionId: (x) => String(x || ''), safeExtensionPath: (p) => p, sanitizeError: (e) => String(e && e.message), registerIpc() {} },
    unfurlMod: { unfurl: async (u) => { calls.push(['one', u]); return { ok: true, url: u }; }, unfurlMany: async (urls) => { calls.push(['many', urls]); return urls.map((u) => ({ ok: true, url: u })); } },
    compliance: {}, computeruse: {}, brandGuard: {}, broadcast() {}, pendingComputerUseRef: { waiters: new Map() },
    mcp: { servers: new Map(), callTool: async () => ({}) }, gdrive: { status: () => ({ connected: false }) }, computer: {}, oneLine: String, describeConnectError: String,
  });
  try {
    netPolicy._setFeaturesSource(() => ({ net_linkPreviews: false }));
    assert.deepEqual(await wh.get('autobot:unfurlMany')({}, ['https://198.51.100.7/a', 'https://198.51.100.7/b']), []);
    assert.equal(await wh.get('autobot:unfurl')({}, 'https://198.51.100.7/a'), null);
    assert.deepEqual(calls, [], 'nothing was fetched with previews off');
    netPolicy._setFeaturesSource(() => ({ net_linkPreviews: true }));
    const r = await wh.get('autobot:unfurlMany')({}, ['https://198.51.100.7/a']);
    assert.equal(r.length, 1);
    assert.equal(calls.length, 1);
  } finally { netPolicy._setFeaturesSource(null); }
});

// ---------------------------------------------------------------- 6: setSettings merges onto fresh settings
test('6: a save from another window during the confirm box is kept', async () => {
  store.setSettings({ uiSettings: { theme: 'light', fontSize: 12 }, autoApproveAgentTools: false });
  reset();
  answer = true;
  onAsk = async () => { store.setSettings({ uiSettings: { ...(store.getSettings().uiSettings || {}), theme: 'dark' } }); };
  const r = await handlers.get('autobot:setSettings')({ sender: { send() {} } }, { autoApproveAgentTools: true, uiSettings: { fontSize: 14 } });
  assert.equal(asked.length, 1, 'the loosening asked');
  assert.notEqual(r.declined, true);
  const s = store.getSettings();
  assert.equal(s.uiSettings.theme, 'dark', 'the other window\'s theme survives the box');
  assert.equal(s.uiSettings.fontSize, 14, 'this window\'s change is saved');
  assert.equal(s.autoApproveAgentTools, true);
  store.setSettings({ autoApproveAgentTools: false });
});

// ---------------------------------------------------------------- 7: listWorkspaceFiles
test('7: the @ file list skips build/cache folders, never lists the home folder or a drive root, and stays bounded', async () => {
  const p7 = path.join(tmp, 'proj7');
  for (const d of ['src', 'node_modules/x', 'release-1.0', '.cache', 'build', 'Library/Caches/foo']) fs.mkdirSync(path.join(p7, d), { recursive: true });
  for (const f of ['src/a.js', 'node_modules/x/b.js', 'release-1.0/c.js', '.cache/d.js', 'build/e.js', 'Library/Caches/foo/f.js', 'top.js']) fs.writeFileSync(path.join(p7, f), '');
  const list = handlers.get('autobot:listWorkspaceFiles');
  const r = await list({}, p7, 'js');
  assert.deepEqual(r.map((x) => x.path).sort(), ['src/a.js', 'top.js']);
  const withDirs = await list({}, p7, '', { dirs: true });
  assert.ok(withDirs.some((x) => x.dir && x.path === 'src/'));
  assert.ok(!withDirs.some((x) => x.dir && /^(node_modules|build|release-1\.0|\.cache)\//.test(x.path)));
  assert.deepEqual(await list({}, os.homedir(), 'a'), [], 'the home folder is never walked');
  assert.deepEqual(await list({}, path.parse(tmp).root, 'a'), [], 'a drive root is never walked');
  // bounded: a tree of 2,300 folders with a query that matches nothing returns (the visit cap), and quickly
  const big = path.join(tmp, 'big');
  fs.mkdirSync(big);
  for (let i = 0; i < 2300; i++) fs.mkdirSync(path.join(big, 'd' + i));
  fs.writeFileSync(path.join(big, 'd2299', 'needle.txt'), '');
  const t0 = Date.now();
  assert.deepEqual(await list({}, big, 'nothing-matches-this'), []);
  assert.ok(Date.now() - t0 < 5000);
});
