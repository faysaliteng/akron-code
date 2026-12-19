'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 52: LSP start/stop races, notebook idle reaping and stdout bounds, the pty helper's hangup order,
// and the pty exit code an app-closed terminal reports.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');

const isWin = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(20); }
  return !!fn();
}

// ---------------------------------------------------------------- 1. LSP start/stop races
// A tiny LSP server: logs one line per start, answers initialize and shutdown, exits on `exit`.
function fakeServer(dir) {
  const starts = path.join(dir, 'starts.log');
  const script = path.join(dir, 'server.js');
  fs.writeFileSync(script, `
const fs = require('fs');
fs.appendFileSync(${JSON.stringify(starts)}, process.pid + '\\n');
let buf = Buffer.alloc(0);
const send = (m) => { const b = Buffer.from(JSON.stringify(m)); process.stdout.write('Content-Length: ' + b.length + '\\r\\n\\r\\n'); process.stdout.write(b); };
process.stdin.on('data', (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const h = buf.indexOf('\\r\\n\\r\\n'); if (h < 0) return;
    const len = Number(/Content-Length: (\\d+)/i.exec(buf.slice(0, h).toString())[1]);
    if (buf.length < h + 4 + len) return;
    const m = JSON.parse(buf.slice(h + 4, h + 4 + len).toString()); buf = buf.slice(h + 4 + len);
    if (m.method === 'initialize') send({ jsonrpc: '2.0', id: m.id, result: { capabilities: {} } });
    else if (m.method === 'shutdown') send({ jsonrpc: '2.0', id: m.id, result: null });
    else if (m.method === 'exit') process.exit(0);
  }
});
process.stdin.on('end', () => process.exit(0));
`);
  return { script, starts, count: () => (fs.existsSync(starts) ? fs.readFileSync(starts, 'utf8').split('\n').filter(Boolean).length : 0) };
}

test('1a. stop() during initialize, then start(): the old rejection does not clear the new initPromise (no second server)', { skip: isWin }, async () => {
  const { LspClient } = require('../electron/ide/lsp');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-lsp-'));
  const srv = fakeServer(dir);
  let exits = 0;
  const c = new LspClient('h52', process.execPath, [srv.script], dir, null, { onExit: () => { exits++; } });
  try {
    const first = c.start();
    first.catch(() => {});
    c.stop(); // rejects the pending initialize; its .catch settles after the next start()
    const second = c.start();
    assert.notEqual(second, first);
    await assert.rejects(first, /stopped/);
    // The old initialize's catch has run by now: it must not have wiped the new promise.
    assert.equal(c.initPromise, second, 'the new initPromise survives the old rejection');
    const third = c.start();
    assert.equal(third, second, 'a third start() reuses the running start instead of spawning again');
    await second;
    assert.equal(c.initialized, true);
    assert.ok(await waitFor(() => srv.count() === 2), 'exactly two servers were started');
    await sleep(200);
    assert.equal(srv.count(), 2);
    assert.equal(exits, 0, "the stopped server's close did not run onExit");
  } finally { await c.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('1b. a stopped server closing late is a no-op; the running server dying on its own is still handled', { skip: isWin }, async () => {
  const { LspClient } = require('../electron/ide/lsp');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-lsp-'));
  const srv = fakeServer(dir);
  let exits = 0;
  const c = new LspClient('h52', process.execPath, [srv.script], dir, null, { onExit: () => { exits++; } });
  try {
    await c.start();
    const p1 = c.proc;
    const closed1 = new Promise((r) => p1.once('close', r));
    await c.stop(); // this.proc is null now
    await closed1;
    await sleep(20);
    assert.equal(exits, 0, 'onExit does not run for a server stop() already took down');
    assert.equal(c.initPromise, null);

    await c.start();
    const p2 = c.proc;
    c.docs.set('file:///x', { version: 1, text: '', languageId: 'js' });
    const closed2 = new Promise((r) => p2.once('close', r));
    p2.kill('SIGKILL'); // dies on its own
    await closed2;
    await sleep(20);
    assert.equal(exits, 1, 'a crash of the live server still runs onExit');
    assert.equal(c.proc, null);
    assert.equal(c.initPromise, null);
    assert.equal(c.initialized, false);
    assert.equal(c.docs.size, 0);
  } finally { await c.stop(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('1c. a spawn that throws does not leave a rejected initPromise cached', async () => {
  const { LspClient } = require('../electron/ide/lsp');
  const c = new LspClient('h52', 'x', [], '\u0000bad-cwd', null, {});
  await assert.rejects(c.start());
  assert.equal(c.initPromise, null, 'the next start() tries again');
});

// ---------------------------------------------------------------- 2/3. notebook kernel
const runner = require('../electron/ide/notebook-runner');

/** A stub Python kernel whose replies the test releases by hand. */
function stubKernel() {
  const state = { proc: null, requests: [] };
  runner._test.setSpawn(() => {
    const proc = new EventEmitter();
    proc.stdout = new PassThrough(); proc.stderr = new PassThrough(); proc.stdin = new PassThrough();
    proc.pid = 0; proc.exitCode = null; proc.signalCode = null;
    proc.kill = () => { setImmediate(() => proc.emit('exit', null, 'SIGKILL')); return true; };
    proc.stdin.on('data', (d) => { for (const line of String(d).split('\n').filter(Boolean)) state.requests.push(JSON.parse(line)); });
    state.proc = proc;
    return proc;
  });
  state.reply = (req, extra = {}) => state.proc.stdout.write(`\n${runner._test.REPLY_MARK}${JSON.stringify({ id: req.id, ok: true, stdout: '', stderr: '', result: null, images: [], error: null, ...extra })}\n`);
  return state;
}

test('2a. a busy kernel is refreshed by the reaper, so a cell longer than the idle limit is not reaped right after it ends', async () => {
  const k = stubKernel();
  const T0 = Date.now();
  const MIN = 60 * 1000;
  try {
    const run = runner.executeCell({ notebookPath: 'h52-long.ipynb', code: 'long()', timeoutMs: 10 * 60 * MIN });
    assert.ok(await waitFor(() => k.requests.length === 1));
    assert.equal(runner._test.reapIdleKernels(T0 + 31 * MIN), 0, 'busy: skipped');
    assert.equal(runner._test.reapIdleKernels(T0 + 45 * MIN), 0, 'still busy');
    k.reply(k.requests[0], { stdout: 'done\n' });
    const r = await run;
    assert.equal(r.stdout, 'done\n');
    // The next sweep a minute after it finished must not reap it.
    assert.equal(runner._test.reapIdleKernels(T0 + 46 * MIN), 0, 'not reaped a minute after a long cell');
    assert.equal(runner._test.kernelCount(), 1);
    assert.equal(runner._test.reapIdleKernels(T0 + 76 * MIN), 1, 'reaped after a real idle window');
  } finally { runner._test.setSpawn(null); runner.shutdownAllKernels(); }
});

test('2b. a run that settles stamps lastUsed (no sweep ran during the cell)', async () => {
  const k = stubKernel();
  const realNow = Date.now;
  let fake = realNow();
  const T0 = fake;
  const MIN = 60 * 1000;
  Date.now = () => fake;
  try {
    const run = runner.executeCell({ notebookPath: 'h52-settle.ipynb', code: 'x', timeoutMs: 10 * 60 * MIN });
    assert.ok(await waitFor(() => k.requests.length === 1));
    fake = T0 + 40 * MIN; // the cell ran for 40 minutes
    k.reply(k.requests[0]);
    await run;
    assert.equal(runner._test.reapIdleKernels(T0 + 41 * MIN), 0, 'the finished run counts as use');
    assert.equal(runner._test.reapIdleKernels(T0 + 71 * MIN), 1);
  } finally { Date.now = realNow; runner._test.setSpawn(null); runner.shutdownAllKernels(); }
});

test('3a. stdout without newlines (progress bars) stays bounded and linear; a reply after it still parses', () => {
  const got = [];
  const reader = runner._test.createReplyLineReader((l) => got.push(runner._test.parseReplyLine(l)), null, { junkMax: 64 * 1024, replyMax: 1024 * 1024 });
  const bar = '\r[#####     ] 50%'.repeat(256); // 4 KB, no newline
  const t0 = Date.now();
  for (let i = 0; i < 5000; i++) reader.push(bar); // ~20 MB of carriage-return output
  assert.ok(reader.pendingLength() <= 64 * 1024 + bar.length, `bounded (${reader.pendingLength()})`);
  assert.ok(Date.now() - t0 < 5000, 'no quadratic re-split');
  const mark = runner._test.REPLY_MARK;
  // A marker split across chunks right after the junk is still found.
  reader.push(bar + '\n' + mark.slice(0, 3));
  reader.push(mark.slice(3) + JSON.stringify({ id: 'py_1', ok: true, stdout: 'hi' }) + '\n');
  const replies = got.filter(Boolean);
  assert.equal(replies.length, 1);
  assert.equal(replies[0].stdout, 'hi');
});

test('3b. a big legitimate reply (stdout + base64 images) is kept whole even past the junk limit', () => {
  const got = [];
  const reader = runner._test.createReplyLineReader((l) => got.push(runner._test.parseReplyLine(l)), null, { junkMax: 64 * 1024, replyMax: 8 * 1024 * 1024 });
  const big = 'x'.repeat(2 * 1024 * 1024);
  const img = Buffer.alloc(1024 * 1024, 7).toString('base64');
  const line = runner._test.REPLY_MARK + JSON.stringify({ id: 'py_2', ok: true, stdout: big, images: [img] });
  reader.push('stray child output glued in front ');
  for (let i = 0; i < line.length; i += 65536) reader.push(line.slice(i, i + 65536));
  reader.push('\n');
  const r = got.filter(Boolean);
  assert.equal(r.length, 1);
  assert.equal(r[0].stdout.length, big.length);
  assert.equal(r[0].images[0], img);
});

test('3c. a reply past the hard limit fails only its own cell with a clear message', async () => {
  const oversize = [];
  const got = [];
  const reader = runner._test.createReplyLineReader((l) => got.push(l), (id) => oversize.push(id), { junkMax: 1024, replyMax: 64 * 1024 });
  reader.push(runner._test.REPLY_MARK + '{"id": "py_9_abc", "ok": true, "stdout": "');
  for (let i = 0; i < 40; i++) reader.push('y'.repeat(4096));
  assert.ok(reader.pendingLength() < 64 * 1024, 'the oversize reply is not kept');
  reader.push('"}\n' + runner._test.REPLY_MARK + '{"id": "py_10"}\n');
  assert.deepEqual(oversize, ['py_9_abc']);
  assert.equal(got.length, 1, 'the next reply is read normally');
  assert.equal(runner._test.parseReplyLine(got[0]).id, 'py_10');

  // Through a real (stubbed) kernel: the cell gets OutputTooLarge and the kernel keeps working.
  const k = stubKernel();
  try {
    const run = runner.executeCell({ notebookPath: 'h52-huge.ipynb', code: 'print(huge)' });
    assert.ok(await waitFor(() => k.requests.length === 1));
    const head = `\n${runner._test.REPLY_MARK}{"id": "${k.requests[0].id}", "ok": true, "stdout": "`;
    k.proc.stdout.write(head);
    const chunk = 'z'.repeat(1024 * 1024);
    for (let i = 0; i < 65; i++) k.proc.stdout.write(chunk);
    k.proc.stdout.write('"}\n');
    const r = await run;
    assert.equal(r.ok, false);
    assert.match(JSON.stringify(r.outputs), /OutputTooLarge|larger than 64 MB/);
    const next = runner.executeCell({ notebookPath: 'h52-huge.ipynb', code: '1' });
    assert.ok(await waitFor(() => k.requests.length === 2));
    k.reply(k.requests[1], { result: '1' });
    assert.equal((await next).ok, true, 'the same kernel runs the next cell');
  } finally { runner._test.setSpawn(null); runner.shutdownAllKernels(); }
});

// ---------------------------------------------------------------- 4. pty helper hangup order
let py = null;
try { execFileSync('python3', ['-c', 'import pty'], { stdio: 'ignore' }); py = 'python3'; } catch (_) {}

function runHelper(args, { endStdinAfterMs = null } = {}) {
  const { PY_PTY_HELPER } = require('../electron/ide/pty-python-helper');
  return new Promise((resolve, reject) => {
    const child = spawn(py, ['-u', '-c', PY_PTY_HELPER, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stdout.on('data', () => {});
    child.stderr.on('data', () => {});
    let endedAt = 0;
    if (endStdinAfterMs != null) setTimeout(() => { endedAt = Date.now(); child.stdin.end(); }, endStdinAfterMs);
    const t = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('helper did not exit')); }, 10000);
    child.on('exit', (code) => { clearTimeout(t); resolve({ code, ms: endedAt ? Date.now() - endedAt : 0 }); });
  });
}

test('4a. stdin closing while the shell runs hangs it up at once (no 1 s stall) and reports the hangup', { skip: isWin || !py, timeout: 20000 }, async () => {
  const r = await runHelper(['/bin/cat', '80', '24', '-u'], { endStdinAfterMs: 500 });
  assert.ok(r.ms < 700, `exited ${r.ms} ms after stdin closed (was over 1000 ms)`);
  assert.equal(r.code, 129, 'cat ended by the hangup: 128 + SIGHUP');
});

test('4b. the shell exiting on its own still reports its real code (EOF path unchanged)', { skip: isWin || !py, timeout: 20000 }, async () => {
  const r = await runHelper(['/bin/sh', '80', '24', '-c', 'echo bye; exit 3']);
  assert.equal(r.code, 3);
});

// ---------------------------------------------------------------- 5. exit code of an app-closed terminal
test('5. a python-pty terminal reports the shell exit code, and 0 when the app itself closed it', { skip: isWin || !py, timeout: 30000 }, async () => {
  const ptyMod = require('../electron/ide/pty');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'h52-pty-'));
  const open = () => {
    let done;
    const exited = new Promise((r) => { done = r; });
    const res = ptyMod.createPty({ cwd, cols: 80, rows: 24 }, { onData: () => {}, onExit: (_id, code) => done(code) });
    return { id: res.id, backend: res.backend, exited };
  };
  try {
    const a = open();
    if (a.backend !== 'python-pty') { ptyMod.killPty(a.id); return; }
    await sleep(800);
    ptyMod.writePty(a.id, 'exit 7\n');
    assert.equal(await a.exited, 7, 'the real code of a shell that exited by itself');

    const b = open();
    await sleep(800);
    ptyMod.killPty(b.id);
    assert.equal(await b.exited, 0, 'a terminal the app closed is not reported as failed');
  } finally { try { ptyMod.killAll && ptyMod.killAll(); } catch (_) {} fs.rmSync(cwd, { recursive: true, force: true }); }
});
