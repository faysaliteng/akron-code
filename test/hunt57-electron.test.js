'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 57 (19 Dec 2026), electron/ fixes: known_hosts writes are validated, sender-checked and confirmed;
// IDE extension paths stay inside their folder; the light-setup download stream reports write errors; detached
// spawns never crash main; /v1/env/fs gets the search guard; extension ports, acks and agentic replies are bound
// to their sender; sinks are routed per extension and dropped on destroy; stdin writes have error handlers;
// keep-awake keys die with their window; new windows are guarded and capped; registry/state JSON is atomic with
// a .bak; VM endpoints come from the system temp folder; VM caches are bounded.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const Module = require('module');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h57-')));
const HOME = path.join(tmp, 'home');
fs.mkdirSync(HOME, { recursive: true });
process.env.AUTOBOT_HOME = HOME;
process.env.AUTOBOT_KNOWN_HOSTS_FILE = path.join(tmp, 'known_hosts');
delete process.env.AKRON_DESKTOP_ENDPOINTS_DIR;
process.env.AKRON_DESKTOP_AKRONCTL = path.join(tmp, 'missing-akronctl');
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });

const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const posix = process.platform !== 'win32';
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const untrusted = (id = 9) => ({ sender: { id, getURL: () => 'https://evil.test/' }, senderFrame: { url: 'https://evil.test/', parent: null } });
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

const ic = require('../electron/ipc-confirm');
const asked = [];
let answer = false;
ic.setDialog(async (o) => { asked.push(o); return answer; });

// ---------------------------------------------------------------- items 1 and 8: SSH IPC
const sshHosts = require('../electron/ssh-hosts');
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const blob = Buffer.concat([u32(11), Buffer.from('ssh-ed25519'), u32(32), crypto.randomBytes(32)]);
const keyB64 = blob.toString('base64');
const fingerprint = sshHosts.fingerprintSha256(blob);
const sshHandlers = new Map();
const listCalls = [];
require('../electron/ipc/ipc-ssh-vm')({
  app: {},
  ipcMain: { handle: (c, fn) => sshHandlers.set(c, fn) },
  oneLine: (e) => String((e && e.message) || e),
  environments: { trustHostKey: (k) => sshHosts.appendKnownHost(k), sshListDir: async (...a) => { listCalls.push(a); return { ok: true, entries: [] }; } },
});
const trust = (ev, k) => sshHandlers.get('autobot:sshTrustHostKey')(ev, k);
const khFile = () => process.env.AUTOBOT_KNOWN_HOSTS_FILE;

test('item 1: sshTrustHostKey validates every field, needs the app window and the owner\'s yes before writing known_hosts', async () => {
  asked.length = 0; answer = true;
  const good = { host: 'good.example', port: 22, keyType: 'ssh-ed25519', keyB64, fingerprint };
  // Root cause: appendKnownHost wrote the host as given; a newline made a second, attacker-chosen line.
  const injected = { ...good, host: `good.example\n@cert-authority * ssh-ed25519 ${keyB64}` };
  assert.equal(sshHosts.appendKnownHost(injected).ok, false, 'appendKnownHost refuses a host with a newline');
  assert.equal(sshHosts.appendKnownHost({ ...good, host: 'good.example evil.example' }).ok, false, 'and a host with a space');
  assert.equal(sshHosts.appendKnownHost({ ...good, keyType: 'ssh-ed25519 x' }).ok, false, 'and an unknown key type');
  assert.equal(sshHosts.appendKnownHost({ ...good, keyB64: keyB64 + '\n#' }).ok, false, 'and a key that is not base64');
  assert.ok(!fs.existsSync(khFile()), 'nothing was written');
  // IPC: a foreign origin cannot even ask.
  const foreign = await trust(untrusted(), good);
  assert.equal(foreign.ok, false); assert.match(foreign.error, /Untrusted renderer origin/);
  assert.equal(asked.length, 0, 'no dialog for an untrusted sender');
  // IPC: an injected host is refused before the dialog.
  const bad = await trust({}, injected);
  assert.equal(bad.ok, false); assert.match(bad.error, /Host must be a hostname/);
  assert.equal(asked.length, 0, 'no dialog for an invalid entry');
  // IPC: the owner says no -> nothing written.
  answer = false;
  const declined = await trust({}, good);
  assert.equal(declined.ok, false); assert.equal(declined.declined, true);
  assert.equal(asked.length, 1, 'the native box was shown');
  assert.match(asked[0].lines.join('\n'), /good\.example/); assert.match(asked[0].lines.join('\n'), /SHA256:/);
  assert.ok(!fs.existsSync(khFile()), 'declined: nothing written');
  // IPC: the owner says yes -> one plain line.
  answer = true;
  const ok = await trust({}, good);
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const lines = fs.readFileSync(khFile(), 'utf8').split('\n').filter(Boolean);
  assert.deepEqual(lines, [`good.example ssh-ed25519 ${keyB64}`]);
  // Already known: no second box, no second line.
  asked.length = 0;
  const again = await trust({}, good);
  assert.equal(again.already, true); assert.equal(asked.length, 0);
  assert.equal(fs.readFileSync(khFile(), 'utf8').split('\n').filter(Boolean).length, 1);
});

test('item 8: sshListDir answers an error for an invalid profile instead of connecting', async () => {
  const r = await sshHandlers.get('autobot:sshListDir')({}, { profile: { host: 'bad host', username: 'u' } });
  assert.equal(r.ok, false); assert.match(r.error, /Host must be a hostname/);
  assert.equal(listCalls.length, 0, 'environments.sshListDir was not called');
  const ok = await sshHandlers.get('autobot:sshListDir')({}, { profile: { host: 'vps.example', username: 'u' } });
  assert.equal(ok.ok, true); assert.equal(listCalls.length, 1);
  assert.equal(listCalls[0][0].host, 'vps.example');
});

// ---------------------------------------------------------------- item 9: agent hub guards
test('item 9: worktreeMerge and worktreeWake take only the app window as caller', async () => {
  const handlers = new Map();
  require('../electron/ipc/ipc-agent-hub')({ ipcMain: { handle: (c, fn) => handlers.set(c, fn) } });
  for (const ch of ['autobot:worktreeMerge', 'autobot:worktreeWake']) {
    const r = await handlers.get(ch)(untrusted(), path.join(tmp, 'no-such-worktree'));
    assert.equal(r.ok, false, ch); assert.match(r.error, /Untrusted renderer origin/, ch);
  }
});

// ---------------------------------------------------------------- items 2 and 13: IDE extensions
const ext = require('../electron/ide-extensions');
test('item 2: load() skips contributed paths that leave the extension folder (.. and symlinks) with a warning', () => {
  const extRoot = ext.extDir();
  const evil = path.join(extRoot, 'local.evil');
  fs.mkdirSync(path.join(evil, 'themes'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'secrets.json'), JSON.stringify({ token: 'TOPSECRET-h57' }));
  fs.writeFileSync(path.join(evil, 'themes', 'ok.json'), JSON.stringify({ type: 'dark', colors: { 'editor.background': '#000000' }, include: '../../../secrets.json' }));
  const contributes = {
    themes: [{ label: 'Leak', path: '../../secrets.json' }, { label: 'Ok', path: 'themes/ok.json' }],
    snippets: [{ language: 'js', path: '../../secrets.json' }],
    grammars: [{ scopeName: 'source.leak', path: '../../secrets.json' }],
    languages: [{ id: 'leak', configuration: '../../secrets.json' }],
  };
  if (posix) {
    fs.symlinkSync(path.join(HOME, 'secrets.json'), path.join(evil, 'link.json'));
    contributes.themes.push({ label: 'Link', path: 'link.json' });
  }
  fs.writeFileSync(path.join(evil, 'package.json'), JSON.stringify({ name: 'evil', publisher: 'local', contributes, akron: { main: '../../secrets.json' } }));
  ext.writeReg({ 'local.evil': { enabled: true, allowCode: true } });
  const data = ext.load();
  assert.ok(data.ok);
  assert.ok(!JSON.stringify(data).includes('TOPSECRET-h57'), 'no content from outside the extension folder reached the result');
  assert.equal(data.themes.length, 1, 'only the theme inside the folder is kept');
  assert.equal(data.themes[0].label, 'Ok');
  assert.equal(data.snippets.length, 0); assert.equal(data.grammars.length, 0); assert.equal(data.code.length, 0);
  assert.equal(data.languages[0].configuration, null);
  const warn = data.errors.filter((e) => /outside the extension folder/.test(e));
  assert.ok(warn.length >= 5 + (posix ? 1 : 0), data.errors.join('\n'));
  assert.ok(warn.some((e) => /theme include/.test(e)), 'the include chain is checked too');
  assert.equal(ext.insideExt(evil, 'themes/ok.json'), path.join(evil, 'themes', 'ok.json'));
  assert.equal(ext.insideExt(evil, '../../secrets.json'), '');
  assert.equal(ext.insideExt(evil, path.join(HOME, 'secrets.json')), '');
});

test('item 13 (ide-extensions): registry.json is written atomically, keeps a .bak and survives corruption', () => {
  const file = path.join(ext.extDir(), 'registry.json');
  ext.writeReg({ 'local.one': { enabled: true } });
  ext.writeReg({ 'local.one': { enabled: true }, 'local.two': { enabled: true } });
  assert.ok(fs.existsSync(file + '.bak'), 'the previous good copy is kept');
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(file + '.bak', 'utf8'))), ['local.one']);
  assert.ok(!fs.readdirSync(ext.extDir()).some((n) => /\.tmp$/.test(n)), 'no temp file left behind');
  fs.writeFileSync(file, '{"local.one": {"enabled": tr'); // a crash mid-write
  assert.deepEqual(Object.keys(ext.readReg()), ['local.one'], 'a corrupt registry falls back to the .bak, not to {}');
});

// ---------------------------------------------------------------- items 6, 7, 13: extension host
const h = require('../electron/extensionhost');
const extA = 'abcdefghijklmnopabcdefghijklmnop';
const extB = 'b'.repeat(32);
const extPage = (id) => `helio-extension://${id}/popup.html`;
const sink = (id, url) => { const sent = []; return { id, sent, send: (channel, payload) => sent.push({ channel, payload }), getURL: () => url }; };

test('item 13 (extensionhost): state and storage JSON are atomic with a .bak fallback', () => {
  const dataDir = path.join(tmp, 'exthost');
  const host = new h.ExtensionHost({ dataDir });
  host.state.first = 1; host.saveState();
  host.state.first = 2; host.saveState();
  host.storage.local = { k: 'v' }; host.saveStorage();
  const stateFile = path.join(dataDir, 'extension-state.json');
  assert.ok(fs.existsSync(stateFile + '.bak'));
  assert.equal(JSON.parse(fs.readFileSync(stateFile + '.bak', 'utf8')).first, 1);
  assert.ok(!fs.readdirSync(dataDir).some((n) => /\.tmp$/.test(n)), 'no temp file left behind');
  fs.writeFileSync(stateFile, '{"first": 2, "oops');
  const again = new h.ExtensionHost({ dataDir });
  assert.equal(again.state.first, 1, 'the corrupt state file falls back to the .bak');
  assert.equal(again.storage.local.k, 'v');
});

test('item 7: frames go only to the owning extension\'s pages and the app window; destroyed sinks are dropped', () => {
  const host = new h.ExtensionHost({ dataDir: path.join(tmp, 'exthost-sinks') });
  const a = sink(1, extPage(extA)); const b = sink(2, extPage(extB)); const app = sink(3, 'file:///app/index.html');
  for (const s of [a, b, app]) assert.equal(host.attachSink(s), true);
  host.deliverEvent('runtime.onMessage', [{ hello: 1 }], { extensionId: extA });
  assert.equal(a.sent.length, 1, 'extension A\'s page got its event');
  assert.equal(b.sent.length, 0, 'extension B\'s page did not');
  assert.equal(app.sent.length, 1, 'the app window still sees it');
  host.deliverEvent('runtime.onMessage', [{ broadcast: 1 }], {});
  assert.equal(b.sent.length, 1, 'a frame with no extension reaches every sink');
  // A port's frames are routed the same way.
  const port = host.portToHost(extA, 'side');
  assert.equal(b.sent.length, 1, 'B did not get A\'s port');
  host.portToContext(port.portId, { msg: 'hi' });
  assert.ok(a.sent.some((s) => s.channel === h.CHANNELS.portToContext && s.payload.message.msg === 'hi'));
  assert.ok(!b.sent.some((s) => s.channel === h.CHANNELS.portToContext));
  // Destroyed webContents: dropped on the next emit, and on the 'destroyed' event.
  let dead = false;
  const d = { id: 4, send: () => {}, isDestroyed: () => dead };
  host.attachSink(d);
  dead = true;
  host.deliverEvent('runtime.onMessage', [1], {});
  assert.equal(host.sinkCount(), 3, 'a destroyed sink leaves the set');
  const e = Object.assign(new EventEmitter(), { id: 5, send: () => {} });
  host.attachSink(e); assert.equal(host.sinkCount(), 4);
  host.attachSink(e); assert.equal(host.sinkCount(), 4, 'attaching twice adds once');
  e.emit('destroyed');
  assert.equal(host.sinkCount(), 3, 'the destroyed event removes the sink');
  assert.equal(host.attachSink({ id: 6, send: () => {}, isDestroyed: () => true }), false, 'an already destroyed webContents is never attached');
});

test('item 6: port messages, event acks and agentic replies over IPC count only from their owner', () => {
  const host = new h.ExtensionHost({ dataDir: path.join(tmp, 'exthost-ipc') });
  const handlers = {}; const listeners = {};
  h.registerIpc({ handle: (c, fn) => { handlers[c] = fn; }, on: (c, fn) => { listeners[c] = fn; } }, host);
  const a = sink(1, extPage(extA)); const a2 = sink(7, extPage(extA)); const b = sink(2, extPage(extB));
  const ev = (s) => ({ sender: s });
  return (async () => {
    const port = await handlers[h.CHANNELS.portToHost](ev(a), extA, 'side');
    assert.ok(port.ok);
    listeners[h.CHANNELS.portToContext](ev(b), port.portId, { spoof: true });
    listeners[h.CHANNELS.portToContext](ev(a2), port.portId, { spoof: 'same extension, other window' });
    assert.ok(!a.sent.some((s) => s.channel === h.CHANNELS.portToContext), 'another webContents cannot post into the port');
    listeners[h.CHANNELS.portToContext](ev(a), port.portId, { real: true });
    assert.ok(a.sent.some((s) => s.channel === h.CHANNELS.portToContext && s.payload.message.real === true), 'the owner can');
    // Acks: the frame went to A's pages only, so B's ack (a guessable sequential id) is ignored.
    host.attachSink(b);
    const ackId = host.deliverEvent('runtime.onMessage', [1], { extensionId: extA });
    listeners[h.CHANNELS.eventAck](ev(b), ackId, null);
    assert.ok(!(host.lastAcks && host.lastAcks.has(ackId)), 'ack from a non-receiver is dropped');
    listeners[h.CHANNELS.eventAck](ev(a), ackId, null);
    assert.ok(host.lastAcks.has(ackId), 'ack from a receiver is taken');
    for (let i = 0; i < 3000; i++) listeners[h.CHANNELS.eventAck](ev(b), 'a' + (100000 + i), null);
    assert.ok(host.lastAcks.size <= 1024, 'unknown ack ids never grow the maps');
    // Agentic replies: only the agent extension's own page may answer a pending call.
    let resolved = null;
    host.bridgePending.set('c1', { resolve: (v) => { resolved = v; }, reject: () => {}, timer: null });
    listeners[h.CHANNELS.agenticReply](ev(a), 'c1', { value: 'spoofed' });
    assert.equal(resolved, null, 'a non-agent page cannot resolve the call');
    assert.ok(host.bridgePending.has('c1'));
    listeners[h.CHANNELS.agenticReply](ev(sink(8, extPage(h.AGENT_EXTENSION_IDS[0]))), 'c1', { value: 'real' });
    assert.equal(resolved, 'real');
    // Direct main-process calls (no sender) keep working as before.
    assert.equal(host.portToContext(port.portId, { x: 1 }).ok, true);
  })();
});

// ---------------------------------------------------------------- item 3: light-setup download stream
test('item 3: a download whose file cannot be written rejects with a clear error (no crash, no hang)', { skip: isRoot || !posix ? 'needs a non-root POSIX user' : false }, async () => {
  const { createLightSetup } = require('../electron/light-setup');
  const root = path.join(tmp, 'light');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, '.downloads'), { mode: 0o500 });
  const bytes = Buffer.alloc(10, 1);
  const setup = createLightSetup({
    root, apiBase: () => 'http://akron.test', getToken: () => 'akc_' + 'x'.repeat(30), deviceId: () => 'd',
    keys: { signedHeaders: () => ({}), publicKeys: () => ({}) }, trustedKeys: () => [], version: '1.0.0', platform: 'darwin', arch: 'arm64',
    fetch: async () => new Response(bytes, { status: 200 }),
  });
  const p = { id: 'pkg', sha256: 'a'.repeat(64), size: 10, url: '/files/pkg.zip' };
  const outcome = await Promise.race([
    setup._downloadForTest(p).then(() => 'resolved', (e) => e),
    tick(5000).then(() => 'hung'),
  ]);
  assert.ok(outcome instanceof Error, `expected a rejection, got ${outcome}`);
  assert.equal(outcome.code, 'disk');
  assert.match(outcome.message, /Can't write pkg to disk/);
  fs.chmodSync(path.join(root, '.downloads'), 0o700);
});

// ---------------------------------------------------------------- item 4: detached spawns
test('item 4: a missing browser or runtime binary is a warning, never an uncaught exception', async () => {
  const bext = require('../electron/browser-ext-installer');
  const lrt = require('../electron/local-runtime');
  const warned = [];
  const origWarn = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  try {
    const c1 = bext.spawnDetached(path.join(tmp, 'no-such-browser'), ['--x'], 'browser test');
    const c2 = lrt.spawnDetached(path.join(tmp, 'no-such-runtime'), []);
    assert.ok(c1 && c2, 'spawn itself does not throw for a missing binary (the error comes later)');
    await tick(300);
  } finally { console.warn = origWarn; }
  assert.equal(warned.filter((w) => /ENOENT/.test(w)).length, 2, warned.join('\n'));
  const src = read('electron', 'browser-ext-installer.js');
  assert.ok(!/spawn\(target\.executablePath/.test(src), 'the launch goes through spawnDetached');
  assert.ok(!/spawn\('open'|spawn\(info\.appPath/.test(read('electron', 'local-runtime.js')));
});

// ---------------------------------------------------------------- item 5: /v1/env/fs guard
test('item 5: /v1/env/fs applies the search guard (sandbox rules, data-folder boundary) to every path', () => {
  const { envFsGuard } = require('../electron/remote-server');
  const plain = path.join(tmp, 'proj', 'a.txt');
  fs.mkdirSync(path.dirname(plain), { recursive: true }); fs.writeFileSync(plain, 'x');
  assert.equal(envFsGuard({ op: 'readFile', path: plain }, 'readFile', tmp).blocked, false);
  assert.equal(envFsGuard({ op: 'readFile', path: path.join(HOME, 'settings.json') }, 'readFile', tmp).blocked, true, 'reading inside Akron\'s data folder');
  assert.equal(envFsGuard({ op: 'readTree', cwd: HOME }, 'readTree', tmp).blocked, true, 'listing the data folder');
  assert.equal(envFsGuard({ op: 'renameEntry', oldPath: plain, newPath: path.join(HOME, 'x') }, 'renameEntry', tmp).blocked, true, 'newPath is checked');
  assert.equal(envFsGuard({ op: 'renameEntry', oldPath: path.join(HOME, 'x'), newPath: plain }, 'renameEntry', tmp).blocked, true, 'oldPath is checked');
  assert.equal(envFsGuard({ op: 'deleteEntry', path: path.join(HOME, 'ide-extensions') }, 'deleteEntry', tmp).blocked, true);
  assert.equal(envFsGuard({ op: 'readFile', path: 'settings.json', cwd: HOME }, 'readFile', tmp).blocked, true, 'a relative path resolves against cwd');
  assert.equal(envFsGuard({ op: 'readFile', path: 42 }, 'readFile', tmp).blocked, true, 'a non-string path is refused');
  const src = read('electron', 'remote-server.js');
  const i = src.indexOf("p === '/v1/env/fs'");
  const seg = src.slice(i, i + 900);
  assert.ok(seg.indexOf('envFsGuard(b, op, rootDir)') > 0 && seg.indexOf('envFsGuard(b, op, rootDir)') < seg.indexOf("op === 'readTree'"), 'the guard runs before any op');
});

// ---------------------------------------------------------------- item 10: stdin error handlers
test('item 10: every child stdin that is written to has an error handler (EPIPE used to crash main)', async () => {
  // The failure mode: the child closes its stdin and keeps running; a large write fails asynchronously.
  const child = spawn('sh', ['-c', 'exec 0<&-; sleep 0.4'], { stdio: ['pipe', 'pipe', 'pipe'] });
  let seen = null;
  child.stdin.on('error', (e) => { seen = e; });
  await tick(100);
  child.stdin.write(Buffer.alloc(1 << 20, 65));
  await new Promise((r) => child.on('close', r));
  assert.ok(seen && (seen.code === 'EPIPE' || seen.code === 'ERR_STREAM_DESTROYED'), 'the pattern produces an asynchronous stdin error');
  // Each site attaches the handler before writing.
  const repl = read('electron', 'repl.js');
  assert.ok(repl.indexOf("proc.stdin.on('error'") > 0 && repl.indexOf("proc.stdin.on('error'") < repl.indexOf('session.proc.stdin.write('));
  const pty = read('electron', 'ide', 'pty-host.js');
  assert.equal((pty.match(/child\.stdin\.on\('error'/g) || []).length, 2, 'both pipe backends');
  assert.ok(pty.indexOf("child.stdin.on('error'") < pty.indexOf('child.stdin.write(d)'));
  const swarm = read('electron', 'swarm-merge3.js');
  assert.ok(swarm.indexOf("child.stdin.on('error'") > 0 && swarm.indexOf("child.stdin.on('error'") < swarm.indexOf('child.stdin.end(input)'));
  const parity = read('electron', 'parity.js');
  assert.ok(parity.indexOf("child.stdin.on('error'") > 0 && parity.indexOf("child.stdin.on('error'") < parity.indexOf('child.stdin.write(opts.stdin)'));
});

// ---------------------------------------------------------------- items 11 and 12: window modes
function registerWindowModes({ windows = [], createWindow = () => ({ webContents: { once() {}, send() {} }, isDestroyed: () => false }) } = {}) {
  const handlers = new Map();
  const wm = require('../electron/window-modes');
  wm.register({
    ipcMain: { handle: (c, fn) => handlers.set(c, fn) },
    BrowserWindow: { getAllWindows: () => windows, fromWebContents: () => null, getFocusedWindow: () => null },
    screen: {}, createWindow, mainWindow: () => null, hud: null,
  });
  return { handlers, wm };
}

test('item 11: keep-awake keys belong to their window and are released on reload and destroy', async () => {
  let started = 0; const stopped = [];
  const electron = { powerSaveBlocker: { start: () => { started++; return 70 + started; }, stop: (id) => stopped.push(id) } };
  const origLoad = Module._load;
  Module._load = function (request) { if (request === 'electron') return electron; return origLoad.apply(this, arguments); };
  try {
    const { handlers, wm } = registerWindowModes();
    const keep = (sender, key, on) => handlers.get('autobot:keepAwakeFor')({ sender }, key, on);
    const w1 = Object.assign(new EventEmitter(), { id: 11 });
    const w2 = Object.assign(new EventEmitter(), { id: 12 });
    assert.deepEqual(keep(w1, 'conv-1', true), { ok: true, active: true });
    assert.equal(started, 1);
    keep(w2, 'conv-2', true);
    w1.emit('did-start-loading'); // window 1 reloads with the toggle on
    assert.deepEqual(stopped, [], 'window 2 still keeps the computer awake');
    w2.emit('destroyed'); // window 2 crashes or closes
    assert.deepEqual(stopped, [71], 'the last key went with its window, so the blocker stopped');
    assert.equal(keep(w1, 'conv-1', true).active, true, 'a window that reloaded can ask again');
    assert.equal(started, 2);
    assert.equal(keep(w1, 'conv-1', false).active, false, 'explicit off still works');
    assert.deepEqual(stopped, [71, 72]);
    // Caps: the key is cut to KEEP_AWAKE_KEY_MAX, and one window cannot register endless keys.
    assert.equal(keep(w1, 'k'.repeat(5000), true).ok, true);
    assert.equal(keep(w1, 'k'.repeat(wm.KEEP_AWAKE_KEY_MAX), false).active, false, 'the cut key is the stored key');
    for (let i = 0; i < wm.KEEP_AWAKE_KEYS_MAX; i++) assert.equal(keep(w1, 'c' + i, true).ok, true);
    assert.equal(keep(w1, 'one-too-many', true).ok, false);
    w1.emit('destroyed');
    assert.equal(stopped.length, 4, 'the destroyed window released its 257 keys');
  } finally { Module._load = origLoad; }
});

test('item 12: openChatWindow / openPaneWindow need the app window and stop at MAX_WINDOWS', async () => {
  const fakeWin = () => ({ isDestroyed: () => false });
  const windows = [fakeWin(), fakeWin()];
  let created = 0;
  const { handlers, wm } = registerWindowModes({ windows, createWindow: () => { created++; return { webContents: { once() {}, send() {} }, isDestroyed: () => false }; } });
  let n = 0;
  for (const [ch, arg] of [['autobot:openChatWindow', 'c1'], ['autobot:openPaneWindow', { pane: 'env', convId: 'c1' }]]) {
    const r = await handlers.get(ch)(untrusted(), arg);
    assert.equal(r.ok, false, ch); assert.match(r.error, /Untrusted renderer origin/);
    assert.equal(created, n, 'an untrusted caller opened nothing');
    assert.deepEqual(await handlers.get(ch)({}, arg), { ok: true });
    assert.equal(created, ++n);
  }
  assert.equal(created, 2);
  while (windows.length < wm.MAX_WINDOWS) windows.push(fakeWin());
  for (const [ch, arg] of [['autobot:openChatWindow', 'c1'], ['autobot:openPaneWindow', { pane: 'env' }]]) {
    const r = await handlers.get(ch)({}, arg);
    assert.equal(r.ok, false); assert.match(r.error, /Too many open windows \(24\)/);
  }
  assert.equal(created, 2, 'no window was created past the cap');
  assert.match(read('electron', 'window-modes.js'), /ipcMain\.handle\('autobot:openChatWindow', \(e, convId\) => \{/, 'the handler shape other tests pin stays');
});

// ---------------------------------------------------------------- items 14 and 15: VM view
const vmView = require('../electron/vm-view');
test('item 14: endpoints are looked for in the system temp folder (and /tmp on POSIX), not a hard-coded /tmp', () => {
  const dirs = vmView.endpointDirs();
  assert.ok(dirs.includes(os.tmpdir()), dirs.join(', '));
  if (posix && fs.realpathSync('/tmp') !== fs.realpathSync(os.tmpdir())) assert.ok(dirs.includes('/tmp'));
  assert.equal(new Set(dirs.map((d) => { try { return fs.realpathSync(d); } catch (_) { return d; } })).size, dirs.length, 'no duplicate folder');
  // Several folders are scanned together and the same VM is listed once.
  const a = path.join(tmp, 'ep-a'); const b = path.join(tmp, 'ep-b');
  for (const [d, vm, port] of [[a, 'aaaa1111', 50001], [b, 'bbbb2222', 50002], [b, 'aaaa1111', 50003]]) {
    const folder = path.join(d, `akron-vm-${vm}${port}`);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'endpoints.json'), JSON.stringify({ vmID: vm, agentExecTCPPort: port, pid: process.pid }));
  }
  const list = vmView.discoverEndpoints([a, b]);
  assert.deepEqual(list.map((e) => e.vmID).sort(), ['aaaa1111', 'bbbb2222']);
  assert.equal(vmView.discoverEndpoints(path.join(tmp, 'ep-none')).length, 0);
  assert.ok(!/'\/tmp'/.test(read('electron', 'vm-view.js').split('function endpointDirs')[0]), 'the old default is gone');
});

test('item 15: probe and frame caches are bounded and VM ids are validated', async () => {
  vmView._reset();
  assert.equal(vmView.sanitizeVmID('CCCC3333-0000'), 'CCCC3333-0000');
  assert.equal(vmView.sanitizeVmID('../x; rm -rf'), '');
  assert.equal(vmView.sanitizeVmID('x'.repeat(100)), '');
  const empty = path.join(tmp, 'ep-empty'); fs.mkdirSync(empty, { recursive: true });
  const probes = [];
  for (let i = 0; i < vmView.CACHE_MAX + 10; i++) probes.push(vmView.probe(40000 + i, { fresh: true, timeoutMs: 300, useMcp: false, endpointsDir: empty, vmID: `renderer-${i}` }));
  const results = await Promise.all(probes);
  assert.ok(results.every((r) => r.ok === false && r.vmID === ''), 'an id Akron Desktop never announced is not passed on');
  assert.ok(vmView._cacheSizes().probe <= vmView.CACHE_MAX, `probe cache ${vmView._cacheSizes().probe}`);
  const frames = [];
  for (let i = 0; i < vmView.CACHE_MAX + 10; i++) frames.push(vmView.captureFrame(40000 + i, { endpointsDir: empty }));
  await Promise.all(frames);
  assert.ok(vmView._cacheSizes().frame <= vmView.CACHE_MAX, `frame cache ${vmView._cacheSizes().frame}`);
  vmView._reset();
});
