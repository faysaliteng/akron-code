'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
require('./helpers/private-home'); // its own home: d2-2 writes a package.json into the (sealed) home folder
// Hunt 58, group d follow-ups (d2): the fixes group d asked for in files it did not own. One test per item.
// Temp folders, stubbed IPC and a sealed home only; nothing is spawned and nothing goes on the network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h58d2-')));
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });
const proj = path.join(tmp, 'proj');
fs.mkdirSync(proj, { recursive: true });

// A page that is not the app's own window (no sender.getURL, so only the frame URL is read).
const UNTRUSTED = { senderFrame: { url: 'https://evil.example/page' } };
const TRUSTED = {}; // a synthetic IPC event with no frame URL counts as the app's own (window-security.js)

// ---- the main-process handlers, registered against a stub ipcMain ----
const handlers = new Map();
{
  const store = require('../electron/store');
  require('../electron/ipc/ipc-features')({
    app: { getVersion: () => '1.0.0', getPath: () => tmp },
    ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
    shell: {}, dialog: {}, BrowserWindow: function () {}, session: {},
    store, workspace: require('../electron/workspace'), mcp: { listTools: () => [], servers: new Map() }, mcpStatus: () => [],
    autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: tmp, scheduler: {}, sandbox: require('../electron/sandbox'),
    secretstore: { get: () => '', set: () => {} }, search: {}, sessionDb: {}, environments: { getState: () => ({}) }, depManager: {},
    updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
    browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
    providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
    winFor: () => null, cwdFor: (d) => d || proj, winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
    hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
    oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
    poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: require('../electron/paths'), describeConnectError: (e) => String(e),
  });
}
// electron is stubbed while the module loads AND registers (some handlers require it lazily).
const ide = {};
{
  const origLoad = Module._load;
  Module._load = function (req, parent, ...r) {
    if (req === 'electron') return { BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null }, webContents: { getAllWebContents: () => [] }, shell: {}, ipcMain: {}, app: { getPath: () => tmp, isPackaged: false } };
    return origLoad.call(this, req, parent, ...r);
  };
  try {
    require('../electron/ide/ipc').register({ ipcMain: { handle: (ch, fn) => { ide[ch] = fn; }, on() {} }, normalizeProvider: (x) => x, hydrateProvider: (x) => x, hydrateOrchestrator: (x) => x, store: { getSettings: () => ({}), setSettings() {} }, broadcast() {} });
  } catch (_) { /* later handlers may need more stubs; the test checks that the debug ones were registered */ }
  finally { Module._load = origLoad; }
}

test('d2-1: ide:dapAdapters answers only the app\'s own window, like ide:dapConfigs', async () => {
  assert.ok(ide['ide:dapAdapters'], 'handler registered');
  const refused = await ide['ide:dapAdapters'](UNTRUSTED, { cwd: proj });
  assert.deepEqual(refused, { ok: false, error: 'Untrusted renderer origin' });
  const cfg = await ide['ide:dapConfigs'](UNTRUSTED, { cwd: proj });
  assert.deepEqual(cfg, refused, 'the same answer as its neighbour');
  const ok = await ide['ide:dapAdapters'](TRUSTED, { cwd: proj });
  assert.notEqual(ok && ok.error, 'Untrusted renderer origin', 'the app\'s own window still gets the list');
});

test('d2-2: devServerDetect/devServerStart refuse a foreign page; Start refuses the home folder and never spawns', async () => {
  const devserver = require('../electron/devserver');
  const spawned = [];
  const origSpawn = devserver._deps.spawn;
  devserver._deps.spawn = (...a) => { spawned.push(a); throw new Error('no spawn in tests'); };
  try {
    assert.deepEqual(await handlers.get('autobot:devServerDetect')(UNTRUSTED, proj), { ok: false, error: 'Untrusted renderer origin' });
    assert.deepEqual(await handlers.get('autobot:devServerStart')(UNTRUSTED, proj), { ok: false, error: 'Untrusted renderer origin' });
    // The (sealed) home folder with a dev script: refused before npm is asked.
    const home = os.homedir();
    const pkg = path.join(home, 'package.json');
    fs.writeFileSync(pkg, JSON.stringify({ scripts: { dev: 'node -e 1' } }));
    try {
      const r = await handlers.get('autobot:devServerStart')(TRUSTED, home);
      assert.equal(r.ok, false);
      assert.match(r.error, /home folder/);
    } finally { fs.rmSync(pkg, { force: true }); }
    assert.equal(spawned.length, 0, 'npm was never started');
    // A project folder still goes through to devserver.start (no package.json here: its own answer).
    const r2 = await handlers.get('autobot:devServerStart')(TRUSTED, proj);
    assert.equal(r2.ok, false);
    assert.match(r2.error, /No dev script/);
    // A non-string folder is not passed on as-is.
    const r3 = await handlers.get('autobot:devServerStart')(TRUSTED, { toString: () => home });
    assert.equal(r3.ok, false);
    assert.equal(spawned.length, 0);
  } finally { devserver._deps.spawn = origSpawn; }
});

test('d2-3: setWorkspace refuses a foreign page and hands a refused folder\'s reason to the renderer, which shows it', async () => {
  const set = handlers.get('autobot:setWorkspace');
  assert.deepEqual(await set(UNTRUSTED, 'c1', proj), { ok: false, error: 'Untrusted renderer origin' });
  assert.equal(await set(TRUSTED, 'c1', proj), proj, 'a usable folder still answers the folder string');
  const refused = await set(TRUSTED, 'c1', os.homedir());
  assert.equal(refused.ok, false);
  assert.equal(refused.refused, true);
  assert.match(refused.error, /home folder/);
  assert.equal(refused.dir, proj, 'the folder the conversation keeps');
  assert.equal(require('../electron/workspace').get('c1').dir, proj, 'nothing changed');
  // The renderer side: the notice is raised and the picker is put back on the kept folder.
  const { workspaceError, applyWorkspaceResult } = await import('../src/utils/workspaceResult.js');
  assert.equal(workspaceError(proj), '');
  assert.match(workspaceError(refused), /home folder/);
  const notices = [];
  const prevWin = global.window;
  const prevCE = global.CustomEvent;
  global.CustomEvent = class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } };
  global.window = { dispatchEvent: (ev) => notices.push(ev) };
  try {
    let back = '';
    assert.equal(applyWorkspaceResult(refused, (d) => { back = d; }), false);
    assert.equal(back, proj);
    assert.equal(notices.length, 1);
    assert.equal(notices[0].type, 'akron:notice');
    assert.match(notices[0].detail.text, /home folder/);
    assert.equal(applyWorkspaceResult(proj, () => { throw new Error('no revert on success'); }), true);
    assert.equal(notices.length, 1);
  } finally { global.window = prevWin; global.CustomEvent = prevCE; }
  // Every picker that sets the folder reads the answer.
  for (const f of ['src/components/chat/InputBarView.jsx', 'src/components/chat/EnvPanelView.jsx', 'src/components/chat/WorkspaceViews.jsx']) {
    const src = fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
    const calls = src.match(/window\.autobot\.setWorkspace\([^)]*\)[^;]*/g) || [];
    assert.ok(calls.length, f);
    for (const c of calls) assert.match(c, /applyWorkspaceResult/, `${f}: ${c}`);
  }
});

test('d2-4: pathArgValues sees arrays and the media/document keys; auto-review reviews them like other path args', () => {
  const { pathArgValues } = require('../electron/tools');
  const vals = pathArgValues('GenerateDocument', { path: 'out.zip', source_dir: 'src', merge_paths: ['a.pdf', 'b.pdf', { x: 1 }], extra_inputs: ['v.mp4'], image_path: 'i.png', mask_path: 'm.png', audio_path: 'a.mp3' });
  assert.deepEqual(vals.sort(), ['a.mp3', 'a.pdf', 'b.pdf', 'i.png', 'm.png', 'out.zip', 'src', 'v.mp4'].sort());
  assert.deepEqual(pathArgValues('Write', { content: 'x' }), []);
  const ar = require('../electron/auto-review');
  const cwd = proj;
  const cred = (tool, args) => ar.ruleStage(tool, args, { cwd });
  assert.equal(cred('GenerateDocument', { format: 'zip', path: 'out.zip', source_dir: '~/.ssh' }).category, 'credentials');
  assert.equal(cred('GenerateDocument', { format: 'zip', path: 'out.zip', source_dir: '~' }).category, 'credentials', 'a folder holding a key store');
  assert.equal(cred('GenerateDocument', { format: 'pdf', path: 'out.pdf', merge_paths: ['a.pdf', '~/.aws/credentials'] }).category, 'credentials');
  assert.equal(cred('EditImage', { path: 'o.png', image_path: '~/.ssh/id_ed25519' }).category, 'credentials');
  assert.equal(cred('EditVideo', { path: 'o.mp4', extra_inputs: ['~/.netrc'] }).category, 'credentials');
  assert.equal(cred('Read', { file: '~/.ssh/id_rsa' }).category, 'credentials', 'every key, not only the first four');
  assert.equal(cred('EditImage', { path: 'o.png', image_path: 'in.png', mask_path: 'm.png' }).verdict, 'run', 'ordinary project media still runs');
  const w = cred('Write', { path: 'ok.txt', filename: path.join(os.homedir(), 'Documents', 'outside.txt'), content: 'x' });
  assert.equal(w.category, 'write_outside', 'a second path key outside the project is reviewed');
  assert.equal(cred('Write', { path: 'ok.txt', content: 'x' }).verdict, 'run');
});

test('d2-5: the Artifacts panel opens a canvas for every name artifacttypes.js keyFor knows, from one mirrored list', async () => {
  const { CANVAS_TYPES, canvasKind } = await import('../src/utils/canvasTypes.js');
  const types = require('../electron/artifacttypes');
  assert.deepEqual(Object.keys(CANVAS_TYPES).sort(), Object.keys(types.TYPES).sort(), 'the same type keys');
  for (const key of Object.keys(types.TYPES)) {
    assert.deepEqual([...CANVAS_TYPES[key]].sort(), [...(types.TYPES[key].aliases || [])].sort(), `${key} aliases match`);
    for (const name of [key, ...types.TYPES[key].aliases]) {
      assert.equal(canvasKind(name), types.keyFor(name), name);
      assert.equal(canvasKind(' ' + name.toUpperCase() + ' '), types.keyFor(name), name + ' (case/space)');
    }
  }
  assert.equal(canvasKind('html'), null);
  assert.equal(canvasKind(''), null);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.doesNotMatch(src, /'artboard', 'slides', 'deck'/, 'no hard-coded canvas list left');
  assert.match(src, /canvasKind\(lang\)/);
  assert.match(src, /canvasKind\(block\.lang\)/);
});

test('d2-6: the Cmd+J port list asks asynchronously and never calls the blocking lookup', async () => {
  const devserver = require('../electron/devserver');
  const jt = require('../electron/jump-targets');
  const origSync = devserver.listenersByOwner;
  const origAsync = devserver.listenersByOwnerAsync;
  let asyncCalls = 0;
  devserver.listenersByOwner = () => { throw new Error('the blocking lookup ran'); };
  devserver.listenersByOwnerAsync = async () => { asyncCalls++; return [{ pid: 4242, port: 5173, cwd: path.join(proj, 'web'), command: 'node' }, { pid: 4243, port: 9000, cwd: tmp, command: 'node' }]; };
  try {
    const p = jt.listPorts([proj]);
    assert.ok(p && typeof p.then === 'function', 'listPorts returns a promise');
    const r = await p;
    assert.equal(asyncCalls, 1);
    assert.deepEqual(r.ports.map((x) => x.port), [5173]);
    devserver.listenersByOwnerAsync = async () => null;
    const none = await jt.listPorts([proj]);
    assert.deepEqual(none.ports, []);
    assert.match(none.note, /cannot be read/);
  } finally { devserver.listenersByOwner = origSync; devserver.listenersByOwnerAsync = origAsync; }
  const hub = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-agent-hub.js'), 'utf8');
  assert.match(hub, /autobot:jumpPorts', wrap\(async \(_e, folders\) => await require\('\.\.\/jump-targets'\)\.listPorts/);
});
