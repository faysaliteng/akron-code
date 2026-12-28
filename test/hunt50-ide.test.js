'use strict';
require('./helpers/seal-home');
// Hunt 50 IDE fixes: notebook kernel errors / stderr drain / reply marker / safe process / idle reaper,
// debugger + DAP + LSP process trees, one watcher listener per sender, real pty exit status,
// extension id bound to the sender, isTrustedRendererEvent also runs the 46v sender check.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const runner = require('../electron/ide/notebook-runner');
const hasPython = spawnSync('python3', ['-c', 'print(1)'], { encoding: 'utf8' }).status === 0;
const isWin = process.platform === 'win32';

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === 'EPERM'); }
}
async function waitFor(fn, ms = 5000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return fn();
}

// ---------------------------------------------------------------- 1. missing python
test('1. a missing python (ENOENT) answers at once with "Python was not found", and the kernel is dropped', async () => {
  runner._test.setSpawn(() => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough(); proc.stderr = new PassThrough(); proc.stdin = new PassThrough();
    proc.kill = () => true;
    setImmediate(() => { const e = new Error('spawn python3 ENOENT'); e.code = 'ENOENT'; proc.emit('error', e); proc.emit('close', -2, null); });
    return proc;
  });
  try {
    const t0 = Date.now();
    const r = await runner.executeCell({ notebookPath: 'h50-enoent.ipynb', code: '1+1', timeoutMs: 30000 });
    assert.ok(Date.now() - t0 < 2000, 'did not wait for the cell timeout');
    assert.equal(r.ok, false);
    assert.equal(r.error.ename, 'PythonNotFound');
    assert.match(r.error.evalue, /Python was not found/);
    assert.equal(runner.kernelStatus('h50-enoent.ipynb').python, 'stopped');
  } finally { runner.shutdownAllKernels(); runner._test.setSpawn(null); }
});

test('1b. a kernel that dies mid-cell settles the cell with "The kernel stopped" and its stderr tail; a stdin EPIPE does not throw', async () => {
  let proc;
  runner._test.setSpawn(() => {
    proc = new EventEmitter();
    proc.stdout = new PassThrough(); proc.stderr = new PassThrough(); proc.stdin = new PassThrough();
    proc.kill = () => true;
    proc.stdin.on('data', () => setImmediate(() => {
      proc.stderr.write('Fatal Python error: boom\n');
      setImmediate(() => { proc.stdin.emit('error', Object.assign(new Error('EPIPE'), { code: 'EPIPE' })); proc.emit('exit', 1, null); proc.emit('close', 1, null); });
    }));
    return proc;
  });
  try {
    const r = await runner.executeCell({ notebookPath: 'h50-die.ipynb', code: 'x', timeoutMs: 30000 });
    assert.equal(r.error.ename, 'KernelExited');
    assert.match(r.error.evalue, /The kernel stopped/);
    assert.match(r.error.evalue, /Fatal Python error: boom/);
    assert.equal(runner.kernelStatus('h50-die.ipynb').python, 'stopped');
  } finally { runner.shutdownAllKernels(); runner._test.setSpawn(null); }
});

// ---------------------------------------------------------------- 3. reply parser + stderr drain
test('3. the reply parser finds the marker even with child output glued in front', () => {
  const M = runner._test.REPLY_MARK;
  const p = runner._test.parseReplyLine;
  assert.deepEqual(p(`glued-no-newline${M}{"id":"py_1","ok":true}`), { id: 'py_1', ok: true });
  assert.deepEqual(p('{"id":"py_2","ok":true}'), { id: 'py_2', ok: true });
  assert.deepEqual(p('noise{"id":"py_3","ok":false}'), { id: 'py_3', ok: false });
  assert.equal(p('just some output'), null);
  assert.equal(p(''), null);
});

test('3b. real python: 200 KB on stderr and fd-level output without a newline do not hang or hide the reply', { skip: !hasPython || isWin }, async () => {
  try {
    const big = await runner.executeCell({ notebookPath: path.join(os.tmpdir(), 'h50-big.ipynb'), code: 'import sys\nfor _ in range(200):\n    sys.__stderr__.write("e" * 1024 + "\\n")\nsys.__stderr__.flush()\n41 + 1', timeoutMs: 15000 });
    assert.equal(big.error, null, JSON.stringify(big.error));
    assert.equal(big.result, '42');
    const glued = await runner.executeCell({ notebookPath: path.join(os.tmpdir(), 'h50-big.ipynb'), code: 'import os\nos.system("printf glued")\n"after"', timeoutMs: 15000 });
    assert.equal(glued.error, null, JSON.stringify(glued.error));
    assert.equal(glued.result, "'after'");
  } finally { runner.shutdownAllKernels(); }
});

// ---------------------------------------------------------------- 4. safe process in the JS kernel
test('4. the JS kernel gets a safe process: exit/kill/chdir throw, read-only parts work, require("process") is the proxy', async () => {
  const nb = 'h50-js.ipynb';
  try {
    for (const code of ['process.exit(0)', 'process.kill(process.pid)', 'process.abort()', 'process.reallyExit(1)', 'process.chdir("/")', 'process.dlopen({}, "x")', 'process.binding("fs")', 'require("process").exit(1)', 'require("node:process").exit(1)']) {
      const r = await runner.executeCell({ notebookPath: nb, kernel: 'javascript', code });
      assert.equal(r.ok, false, code);
      assert.match(r.error.evalue, /not available in notebooks/, code);
    }
    const ok = await runner.executeCell({ notebookPath: nb, kernel: 'javascript', code: '[typeof process.cwd(), process.platform, process.arch, typeof process.version, typeof process.versions.node, Array.isArray(process.argv), Array.isArray(process.hrtime()), typeof process.memoryUsage().rss, typeof process.env].join(",")' });
    assert.equal(ok.error, null, JSON.stringify(ok.error));
    assert.equal(ok.result, `string,${process.platform},${process.arch},string,string,true,true,number,object`);
    const env = await runner.executeCell({ notebookPath: nb, kernel: 'javascript', code: 'process.env.H50_SET = "1"; "done"' });
    assert.equal(env.ok, true);
    // Hunt 51: a later cell and a spawned child see it. Since the kernel has a process of its own, the app does not.
    assert.equal((await runner.executeCell({ notebookPath: nb, kernel: 'javascript', code: 'process.env.H50_SET' })).result, '1');
    assert.equal(process.env.H50_SET, undefined, 'the app keeps its own');
    const tick = await runner.executeCell({ notebookPath: nb, kernel: 'javascript', code: 'new Promise((r) => process.nextTick(() => r("ticked")))' });
    assert.equal(tick.result, 'ticked');
  } finally { runner.shutdownAllKernels(); }
});

// ---------------------------------------------------------------- 2. idle reaper + pane cleanup
test('2. idle kernels are reaped, busy ones are kept', async () => {
  const nb = 'h50-idle.ipynb';
  try {
    await runner.executeCell({ notebookPath: nb, kernel: 'javascript', code: '1' });
    assert.equal(runner.kernelStatus(nb).javascript, 'idle');
    runner._test.setIdleReapMs(60 * 60 * 1000);
    assert.equal(runner._test.reapIdleKernels(), 0, 'not idle long enough');
    runner._test.setIdleReapMs(0);
    const keep = setInterval(() => {}, 1000);
    const p = runner.executeCell({ notebookPath: nb, kernel: 'javascript', code: 'new Promise(() => {})', timeoutMs: 150 });
    await new Promise((r) => setImmediate(r));
    assert.equal(runner._test.reapIdleKernels(), 0, 'a running cell is not reaped');
    const timedOut = await p;
    clearInterval(keep);
    assert.equal(timedOut.error.ename, 'TimeoutError');
    assert.equal(runner._test.reapIdleKernels(Date.now() + 5), 1); // Hunt 51: idle strictly longer than the limit
    assert.equal(runner.kernelStatus(nb).javascript, 'stopped');
  } finally { runner._test.setIdleReapMs(null); runner.shutdownAllKernels(); }
});

test('2b. NotebookPane stops its kernels after unmount only when its tab is closed', async () => {
  const src = read('src', 'ide', 'NotebookPane.jsx');
  assert.match(src, /return \(\) => scheduleNotebookKernelStop\(nbPath\)/, 'unmount cleanup schedules the stop');
  assert.match(src, /cancelNotebookKernelStop\(nbPath\)/, 'remount cancels it');
  // Run the scheduling helpers as plain JS.
  const start = src.indexOf('const pendingKernelStops');
  const end = src.indexOf('export function NotebookPane(');
  const body = src.slice(start, end).replace(/export function /g, 'function ');
  const mod = new Function('document', `${body}; return { scheduleNotebookKernelStop, cancelNotebookKernelStop };`)(undefined);
  const calls = [];
  const api = { ideNotebookRestart: async (p) => { calls.push(p); return { ok: true }; } };
  mod.scheduleNotebookKernelStop('/w/open.ipynb', { delayMs: 5, isOpen: () => true, api });
  mod.scheduleNotebookKernelStop('/w/closed.ipynb', { delayMs: 5, isOpen: () => false, api });
  mod.scheduleNotebookKernelStop('/w/back.ipynb', { delayMs: 5, isOpen: () => false, api });
  mod.cancelNotebookKernelStop('/w/back.ipynb');
  await new Promise((r) => setTimeout(r, 40));
  assert.deepEqual(calls, [{ notebookPath: '/w/closed.ipynb', kernel: 'python' }, { notebookPath: '/w/closed.ipynb', kernel: 'javascript' }]);
});

// ---------------------------------------------------------------- 5. debugger + DAP kill trees
function grandchildScript(dir) {
  const pidFile = path.join(dir, 'gc.pid');
  const script = path.join(dir, 'parent.js');
  fs.writeFileSync(script, `const { spawn } = require('child_process');
const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid));
setInterval(() => {}, 1000);
`);
  return { script, pidFile };
}

test('5. debugger Stop kills the debuggee grandchildren too', { skip: isWin }, async () => {
  const dbg = require('../electron/ide/debugger');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h50-dbg-'));
  const { script, pidFile } = grandchildScript(dir);
  const session = await dbg._internal.startNodeDebugger({ sessionId: 'h50-dbg', cwd: dir, filePath: script, nodeBin: process.execPath, onEvent: () => {} });
  try {
    // --inspect-brk stops on entry: continue until the grandchild is up.
    for (let i = 0; i < 20 && !fs.existsSync(pidFile); i++) {
      try { await session.command('continue'); } catch (_) {}
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim()), 'grandchild started');
    const gc = Number(fs.readFileSync(pidFile, 'utf8'));
    assert.ok(alive(gc));
    await session.command('stop');
    assert.ok(await waitFor(() => !alive(gc), 5000), 'grandchild ended with the debuggee');
  } finally { try { session.stop(); } catch (_) {} fs.rmSync(dir, { recursive: true, force: true }); }
});

test('5b. a DAP session end kills the adapter tree (debuggee grandchildren)', { skip: isWin }, async () => {
  const { DapSession } = require('../electron/ide/dap-session');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h50-dap-'));
  const { script, pidFile } = grandchildScript(dir);
  const proc = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    assert.ok(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim()));
    const gc = Number(fs.readFileSync(pidFile, 'utf8'));
    const client = new EventEmitter();
    client.close = () => {};
    client.disconnect = async () => {};
    const s = new DapSession({ id: 'h50-dap', adapterId: 'x', conn: { client, proc }, onEvent: () => {}, config: {} });
    s.end();
    assert.ok(await waitFor(() => proc.exitCode != null || proc.signalCode != null, 5000), 'adapter ended');
    assert.ok(await waitFor(() => !alive(gc), 5000), 'grandchild ended');
  } finally { try { proc.kill('SIGKILL'); } catch (_) {} fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 6. LSP shutdown sequence
function fakeLspProc({ answerShutdown }) {
  const proc = new EventEmitter();
  proc.stdout = new PassThrough(); proc.stderr = new PassThrough(); proc.stdin = new PassThrough();
  proc.exitCode = null; proc.signalCode = null;
  proc.frames = []; proc.killed = [];
  proc.stdinEnded = false;
  proc.stdin.on('finish', () => { proc.stdinEnded = true; });
  let buf = Buffer.alloc(0);
  proc.stdin.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    const { msgs, rest } = require('../electron/ide/lsp')._internal.parseFrames(buf);
    buf = rest;
    for (const m of msgs) {
      proc.frames.push(m);
      if (m.method === 'shutdown' && answerShutdown) {
        const json = JSON.stringify({ jsonrpc: '2.0', id: m.id, result: null });
        proc.stdout.write(`Content-Length: ${Buffer.byteLength(json)}\r\n\r\n${json}`);
      }
    }
  });
  proc.kill = (sig) => { proc.killed.push(sig || 'SIGTERM'); proc.exitCode = 0; return true; };
  return proc;
}

test('6. LSP stop sends shutdown, waits for the reply, then exit + stdin end; a silent server is killed after the timeout', async (t) => {
  const lsp = require('../electron/ide/lsp');
  // shutdownServer's timers are unref'd (they must never hold the app open): keep this test alive.
  const keep = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keep));
  const good = fakeLspProc({ answerShutdown: true });
  const t0 = Date.now();
  await lsp._internal.shutdownServer(good, { timeoutMs: 2000, exitGraceMs: 10 });
  assert.ok(Date.now() - t0 < 1000, 'did not wait for the timeout when the server answered');
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(good.frames.map((f) => f.method), ['shutdown', 'exit']);
  assert.equal(good.stdinEnded, true);
  assert.deepEqual(good.killed, ['SIGTERM'], 'still running after exit → killed');

  const silent = fakeLspProc({ answerShutdown: false });
  const t1 = Date.now();
  await lsp._internal.shutdownServer(silent, { timeoutMs: 60, exitGraceMs: 10 });
  assert.ok(Date.now() - t1 >= 50, 'waited for the shutdown timeout');
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(silent.frames.map((f) => f.method), ['shutdown', 'exit']);
  assert.equal(silent.killed.length, 1);

  // LspClient.stop on an initialized client uses the same sequence and rejects pending requests.
  const client = new lsp.LspClient('x', 'x', [], process.cwd(), null, {});
  const p = fakeLspProc({ answerShutdown: true });
  client.proc = p; client.initialized = true;
  const pending = new Promise((resolve, reject) => client.pending.set(99, { resolve, reject }));
  const stopped = client.stop();
  await assert.rejects(pending, /stopped/);
  await stopped;
  assert.equal(client.proc, null);
  assert.deepEqual(p.frames.map((f) => f.method), ['shutdown', 'exit']);
});

test('6b. LSP stop of a real server process kills its whole tree', { skip: isWin }, async (t) => {
  const lsp = require('../electron/ide/lsp');
  const keep = setInterval(() => {}, 1000);
  t.after(() => clearInterval(keep));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h50-lsp-'));
  const { script, pidFile } = grandchildScript(dir);
  const proc = spawn(process.execPath, [script], { stdio: ['pipe', 'pipe', 'pipe'] });
  try {
    assert.ok(await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim()));
    const gc = Number(fs.readFileSync(pidFile, 'utf8'));
    await lsp._internal.shutdownServer(proc, { timeoutMs: 50, exitGraceMs: 10 });
    assert.ok(await waitFor(() => !alive(gc), 5000), 'grandchild ended');
  } finally { try { proc.kill('SIGKILL'); } catch (_) {} fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 7. one destroyed listener per sender
test('7. re-watching keeps one destroyed listener per sender, and it unwatches every folder', async () => {
  const origLoad = Module._load;
  Module._load = function (req, parent, ...r) {
    if (req === 'electron') return { BrowserWindow: { getAllWindows: () => [] }, webContents: { getAllWebContents: () => [] }, shell: {}, ipcMain: {}, app: { getPath: () => os.tmpdir() } };
    return origLoad.call(this, req, parent, ...r);
  };
  let ipcMod;
  try { ipcMod = require('../electron/ide/ipc'); } finally { Module._load = origLoad; }
  const fsWatcher = require('../electron/ide/fs-watcher');
  const orig = { w: fsWatcher.watchWorkspace, u: fsWatcher.unwatchWorkspace };
  const unwatched = [];
  fsWatcher.watchWorkspace = () => ({ ok: true });
  fsWatcher.unwatchWorkspace = (cwd, owner) => { unwatched.push([cwd, owner]); };
  const handlers = {};
  try {
    try {
      ipcMod.register({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on() {} }, normalizeProvider: (x) => x, hydrateProvider: (x) => x, hydrateOrchestrator: (x) => x, store: { getSettings: () => ({}), setSettings() {} }, broadcast() {} });
    } catch (_) { /* later handlers may need more stubs */ }
    assert.ok(handlers['ide:watchWorkspace']);
    const sender = new EventEmitter();
    sender.id = 7; sender.isDestroyed = () => false; sender.send = () => {};
    const e = { sender };
    for (let i = 0; i < 15; i++) await handlers['ide:watchWorkspace'](e, { cwd: i % 2 ? '/a' : '/b' });
    assert.equal(sender.listenerCount('destroyed'), 1);
    sender.emit('destroyed');
    assert.deepEqual(unwatched.sort(), [['/a', 7], ['/b', 7]]);
    // unwatching the last folder removes the listener
    const s2 = new EventEmitter(); s2.id = 8; s2.isDestroyed = () => false; s2.send = () => {};
    await handlers['ide:watchWorkspace']({ sender: s2 }, { cwd: '/c' });
    assert.equal(s2.listenerCount('destroyed'), 1);
    await handlers['ide:unwatchWorkspace']({ sender: s2 }, { cwd: '/c' });
    assert.equal(s2.listenerCount('destroyed'), 0);
  } finally { fsWatcher.watchWorkspace = orig.w; fsWatcher.unwatchWorkspace = orig.u; }
});

// ---------------------------------------------------------------- 8. pty helper exit status
test('8. the pty helper reports the real exit status and drains the last output', { skip: !hasPython || isWin }, async () => {
  const { PY_PTY_HELPER } = require('../electron/ide/pty-python-helper');
  const run = (shArgs) => new Promise((resolve) => {
    const c = spawn('python3', ['-c', PY_PTY_HELPER, '/bin/sh', '80', '24', ...shArgs], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    c.stdout.on('data', (d) => { out += d; });
    c.on('close', (code) => resolve({ code, out }));
    setTimeout(() => { try { c.stdin.end(); } catch (_) {} }, 4000).unref();
  });
  const a = await run(['-c', 'printf tail-output; exit 3']);
  assert.equal(a.code, 3);
  assert.match(a.out, /tail-output/);
  const b = await run(['-c', 'kill -9 $$']);
  assert.equal(b.code, 128 + 9);
  const c = await run(['-c', 'i=0; while [ $i -lt 2000 ]; do echo line$i; i=$((i+1)); done']);
  assert.equal(c.code, 0);
  assert.match(c.out, /line1999/);
});

// ---------------------------------------------------------------- 9. extension id from the sender
test('9. agentic calls take the extension id from the calling webContents, and an empty id is refused', async () => {
  const h = require('../electron/extensionhost');
  const host = h.createExtensionHost({ dataDir: fs.mkdtempSync(path.join(os.tmpdir(), 'h50-ext-')) });
  const handlers = {};
  h.registerIpc({ handle: (c, fn) => { handlers[c] = fn; }, on() {} }, host);
  const agent = h.AGENT_EXTENSION_IDS[0];
  const sender = (url) => ({ send() {}, getURL: () => url });
  // a web page claiming the agent id is refused
  const evil = await handlers[h.CHANNELS.agenticCall]({ sender: sender('https://evil.example/') }, 'agenticMode.enable', {}, { extensionId: agent });
  assert.equal(evil.reason, 'extension');
  // another extension claiming the agent id is refused
  const other = await handlers[h.CHANNELS.agenticCall]({ sender: sender('helio-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/p.html') }, 'agenticMode.enable', {}, { extensionId: agent });
  assert.equal(other.reason, 'extension');
  // the agent extension's own page passes the allowlist (then fails only for the missing bridge)
  const own = await handlers[h.CHANNELS.agenticCall]({ sender: sender(`helio-extension://${agent}/p.html`) }, 'agenticMode.enable', {}, {});
  assert.equal(own.reason, 'unavailable');
  // a window main bound to the agent id passes too
  const bound = sender('chrome-extension://zzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz/p.html');
  host.bindSender(bound, agent);
  assert.equal((await handlers[h.CHANNELS.agenticCall]({ sender: bound }, 'agenticMode.enable', {}, {})).reason, 'unavailable');
  // an explicit empty id no longer skips the allowlist
  assert.equal((await host.agenticCall('agenticMode.enable', {}, { extensionId: '' })).reason, 'extension');
  assert.equal((await host.agenticCall('agenticMode.enable', {}, { extensionId: 'not-an-id' })).reason, 'extension');
});

// ---------------------------------------------------------------- 10. trusted renderer = also an allowed sender
test('10. isTrustedRendererEvent also requires isAllowedIpcSender for real events', () => {
  const ws = require('../electron/window-security');
  const appFile = 'file://' + path.join(ROOT, 'dist', 'index.html');
  const ev = (url, parent = null) => ({ sender: { getURL: () => url }, senderFrame: { url, parent } });
  assert.equal(ws.isTrustedRendererEvent(ev(appFile)), true, 'the app itself');
  assert.equal(ws.isTrustedRendererEvent(ev('file:///tmp/downloaded.html')), false, 'a local html file outside the app');
  assert.equal(ws.isTrustedRendererEvent(ev(appFile, { url: appFile })), false, 'a subframe');
  assert.equal(ws.isTrustedRendererEvent({ sender: { getURL: () => appFile }, senderFrame: null }), false, 'a torn-down frame');
  assert.equal(ws.isTrustedRendererEvent(ev('https://evil.example/')), false);
  // synthetic main-process calls (no sender) keep working
  assert.equal(ws.isTrustedRendererEvent({ senderFrame: { url: 'file:///app/index.html' } }), true);
});

// ---------------------------------------------------------------- 11. OAuth pop-ups
test('11. the in-app OAuth window follows only https: pop-ups', () => {
  const src = read('electron', 'ipc', 'ipc-features.js');
  const i = src.indexOf("w.webContents.setWindowOpenHandler(({ url: pop })");
  assert.ok(i > 0);
  const block = src.slice(i, i + 600);
  assert.match(block, /if \(p\.protocol === 'https:'\) \{/);
  assert.doesNotMatch(block, /'http:'/);
});
