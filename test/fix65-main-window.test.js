'use strict';
require('./helpers/seal-home');
// Hunt 65: main-process work that held the window. WSL at start (freeze 2), the file tree (6), the Browser page (9), the
// terminal host (10); and runs of another window that a new window took for its own (chat 1).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-fix65-win-')));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

// ---- WSL ----

test('the environment state never waits for wsl.exe on the main thread, and the first answer still has the distros', async () => {
  const wsl = require('../electron/wsl-env');
  const environments = require('../electron/environments');
  const LIST = Buffer.from('\ufeff  NAME      STATE           VERSION\r\n* Ubuntu    Running         2\r\n', 'utf16le');
  let blocking = 0; let background = 0; let answer = () => {};
  wsl._setProbe({ available: () => true }); // "Windows with WSL"; the lists come from the calls below
  wsl._setDeps({
    available: () => true,
    execFileSync: () => { blocking++; return LIST; },
    execFile: (_f, _a, _o, cb) => { background++; answer = () => cb(null, LIST); },
  });
  try {
    assert.deepEqual(environments.getState().wsl, { available: true, distros: [] }, 'answers at once with what is known');
    assert.deepEqual([blocking, background], [0, 1]);
    const first = environments.getStateReady();
    setImmediate(() => answer());
    assert.equal((await first).wsl.distros[0].name, 'Ubuntu');
    assert.equal(environments.getState().wsl.distros[0].name, 'Ubuntu');
    assert.deepEqual([blocking, background], [0, 1], 'one background look, no blocking one');
    // A WSL that hangs: the window gets its state without the distros.
    wsl._setDeps({ execFile: () => {} });
    assert.deepEqual((await environments.getStateReady({ waitMs: 60 })).wsl, { available: true, distros: [] });
    assert.equal(blocking, 0);
  } finally { wsl._setProbe(null); wsl._setDeps(null); }
  assert.match(read('electron', 'ipc', 'ipc-features-2.js'), /ipcMain\.handle\('autobot:envGetState', \(\) => environments\.getStateReady\(\)\)/);
});

// ---- file tree ----

test('the IDE reads the file tree without holding the main thread, and gets the same tree', async () => {
  const fw = require('../electron/ide/fs-watcher');
  const ws = path.join(base, 'ws');
  for (const f of ['b.txt', 'A.txt', 'é.txt', 'Zed/one.js', 'zed2/Two.js', 'zed2/deep/three.js', 'node_modules/x/i.js', 'log/skip.log', 'dist/out.js']) {
    fs.mkdirSync(path.dirname(path.join(ws, f)), { recursive: true });
    fs.writeFileSync(path.join(ws, f), 'x');
  }
  fs.writeFileSync(path.join(ws, '.gitignore'), '*.log\n');
  for (const opts of [{}, { maxEntries: 4 }, { maxDepth: 1 }, { includeIgnored: true }, { exclude: ['**/*.js'] }]) {
    assert.deepEqual(await fw.readTreeAsync(ws, opts), fw.readTree(ws, opts), JSON.stringify(opts));
  }
  assert.deepEqual(fw.readTree(ws).nodes.map((x) => x.name), ['log', 'Zed', 'zed2', '.gitignore', 'A.txt', 'b.txt', 'é.txt']);
  assert.equal((await fw.readTreeAsync(path.join(base, 'nope'))).ok, false);
  const realList = fs.readdirSync;
  let sync = 0;
  fs.readdirSync = function counted(...a) { sync++; return realList.apply(this, a); };
  try { await fw.readTreeAsync(ws); } finally { fs.readdirSync = realList; }
  assert.equal(sync, 0, 'no blocking folder listing');
  assert.match(read('electron', 'ide', 'ipc.js'), /return fsWatcher\.readTreeAsync\(/);
});

// ---- Browser page ----

test('browsers are looked up beside the main thread with the same answer as the blocking look', async () => {
  const installer = require('../electron/browser-ext-installer');
  const pf = path.join(base, 'pf');
  const fsMod = { existsSync: (p) => /chrome\.exe$|msedge\.exe$/.test(p) && p.startsWith(pf) };
  const opts = { platform: 'win32', homeDir: base, env: { ProgramFiles: pf }, fsMod };
  const REG = '\r\nHKEY_CURRENT_USER\\Software\\...\\UserChoice\r\n    ProgId    REG_SZ    MSEdgeHTM\r\n\r\n';
  const asked = [];
  const a = await installer.detectBrowsersAsync({ ...opts, execImpl: (cmd, o, cb) => { asked.push([cmd, o.timeout, o.windowsHide]); setImmediate(() => cb(null, REG)); } });
  assert.deepEqual(a, installer.detectBrowsers({ ...opts, execSyncImpl: () => REG }));
  assert.equal(a.defaultBrowser.id, 'edge');
  assert.equal(asked.length, 1);
  assert.match(asked[0][0], /^reg query/);
  assert.deepEqual(asked[0].slice(1), [2000, true]);
  const failed = await installer.detectBrowsersAsync({ ...opts, execImpl: (_c, _o, cb) => cb(new Error('no reg')) });
  assert.deepEqual(failed, installer.detectBrowsers({ ...opts, execSyncImpl: () => { throw new Error('no reg'); } }));
});

test('the bridge status asked every 3 s looks at the disk and the browsers once; an install or launch makes it look again', async (t) => {
  const installer = require('../electron/browser-ext-installer');
  const bridge = require('../electron/extbridge');
  const saved = { s: installer.syncStandaloneExtension, d: installer.detectBrowsersAsync, b: installer.detectBrowsers, now: Date.now };
  t.after(() => { installer.syncStandaloneExtension = saved.s; installer.detectBrowsersAsync = saved.d; installer.detectBrowsers = saved.b; Date.now = saved.now; bridge.forgetBrowserFacts(); });
  let syncs = 0; let looks = 0;
  installer.syncStandaloneExtension = () => { syncs++; return { ok: true, extensionDir: base, version: `1.${syncs}` }; };
  installer.detectBrowsersAsync = async () => { looks++; return { defaultBrowser: { id: 'edge' }, installedBrowsers: [{ id: 'edge' }], preferredChromiumBrowser: null }; };
  installer.detectBrowsers = () => { throw new Error('the blocking look is not for status()'); };
  bridge.forgetBrowserFacts();
  const both = await Promise.all([bridge.status(), bridge.status()]);
  for (let i = 0; i < 5; i++) await bridge.status();
  assert.deepEqual([syncs, looks], [1, 1]);
  assert.equal(both[0].defaultBrowser.id, 'edge');
  assert.equal(both[1].installedBrowsers.length, 1);
  Date.now = () => saved.now() + 6 * 60 * 1000;
  assert.equal((await bridge.status()).defaultBrowser.id, 'edge', 'an older answer is given at once');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([syncs, looks], [2, 2], 'while it is read again');
  bridge.forgetBrowserFacts();
  await bridge.status();
  assert.deepEqual([syncs, looks], [3, 3]);
  const src = read('electron', 'ipc', 'ipc-features.js');
  for (const ch of ['extBridgeInstallBrowser', 'extBridgeLaunchBrowser']) assert.match(src.split(`'autobot:${ch}'`)[1].slice(0, 400), /forgetBrowserFacts\(\)/, ch);
});

// ---- terminal host ----

test('the terminal host can be started from a worker thread, and a failed start falls back', { skip: process.platform === 'win32' && 'POSIX paths' }, async () => {
  const { createClient, spawnInWorker, readHostInfo } = require('../electron/ide/pty-host-client');
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
  const dir = fs.mkdtempSync(path.join(base, 'h-'));
  let direct = 0;
  const hc = createClient({ dir, nodeBin: process.execPath, inWorker: true, spawnImpl: () => { direct++; return { unref() {} }; } });
  await hc.connect();
  const { pid } = readHostInfo(dir);
  try {
    assert.equal(direct, 0, 'the calling thread started nothing');
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(alive(pid), 'the host outlives the worker');
    assert.equal(await hc.shutdown(), true);
  } finally { if (alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch (_) {} } }
  await assert.rejects(spawnInWorker(path.join(base, 'no-such-program'), [], { detached: true, stdio: 'ignore' }), /ENOENT/);
  const other = createClient({ dir: fs.mkdtempSync(path.join(base, 'h-')), nodeBin: path.join(base, 'no-such-node'), inWorker: true, startTimeoutMs: 100, spawnImpl: () => { direct++; return { unref() {} }; } });
  await assert.rejects(other.connect(), /did not start/);
  assert.equal(direct, 1);
});

// ---- runs of other windows ----

test('activeRuns: every window learns which runs are alive, only the owner\'s are its own, and a closed owner\'s run is taken over', () => {
  const handlers = new Map();
  const win = (id) => ({ id, gone: false, isDestroyed() { return this.gone; } });
  const a = win('a'); const b = win('b');
  const runs = new Map();
  const nothing = new Proxy(function () {}, { get: (_t, k) => (k === Symbol.toPrimitive ? () => '' : nothing), apply: () => nothing });
  const ctx = new Proxy({ runs, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} }, BrowserWindow: { fromWebContents: (wc) => wc.win, getAllWindows: () => [a, b] } }, { get: (t, k) => (k in t ? t[k] : nothing) });
  // Only this handler is needed: registration may stop at the first piece that wants the real app.
  try { require('../electron/ipc/ipc-features')(ctx); } catch (_) {}
  const ask = (w) => handlers.get('autobot:activeRuns')({ sender: { win: w } });
  runs.set('r1', { convId: 'c1', owner: a });
  runs.set('r2', { convId: 'c2', owner: b });
  runs.set('r3', { convId: 'c3', owner: a, cancelled: true });
  assert.deepEqual(ask(a), [{ runId: 'r1', convId: 'c1', mine: true }, { runId: 'r2', convId: 'c2', mine: false }]);
  assert.deepEqual(ask(b), [{ runId: 'r1', convId: 'c1', mine: false }, { runId: 'r2', convId: 'c2', mine: true }]);
  a.gone = true;
  assert.deepEqual(ask(b).map((r) => r.mine), [true, true], 'its window is closed: the one that asks gets it');
  assert.equal(runs.get('r1').owner, b, 'and its events (main.js sends to runEntry.owner)');
  runs.set('r4', { convId: 'c4' }); // an entry without an owner keeps the old answer
  assert.equal(ask(b).find((r) => r.runId === 'r4').mine, true);
});
