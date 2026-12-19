'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');

const lsp = require('../electron/ide/lsp');
const dap = require('../electron/ide/dap-session');
const dbg = require('../electron/ide/debugger');

function frame(obj) {
  const body = typeof obj === 'string' ? obj : JSON.stringify(obj);
  return Buffer.from(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
}

// ---- lsp: startClient dedupe and failed-init cleanup ----
test('lsp startClient: concurrent starts after a failed init share one client and orphan no process', async () => {
  const { startClient, activeClients } = lsp._internal;
  activeClients.clear();
  const made = [];
  const stopped = [];
  let attempt = 0;
  const factory = () => {
    const n = ++attempt;
    const c = {
      lastUsed: 0, n,
      start: async () => { await new Promise((r) => setTimeout(r, 10)); },
      stop: () => stopped.push(n),
    };
    made.push(c);
    return c;
  };
  // Seed a broken existing client so both callers hit the failed-init branch.
  const broken = { lastUsed: 0, n: 0, start: async () => { await new Promise((r) => setTimeout(r, 10)); throw new Error('dead'); }, stop: () => stopped.push(0) };
  activeClients.set('k', broken);
  const [a, b] = await Promise.all([startClient('k', factory), startClient('k', factory)]);
  assert.equal(a, b, 'in-flight starts are shared');
  assert.equal(made.length, 1, 'only one replacement client was built');
  assert.ok(a.ok);
  assert.equal(activeClients.get('k'), made[0]);
  assert.deepEqual(stopped, [0]);
  activeClients.clear();
});

test('lsp startClient: a failed start removes only its own client', async () => {
  const { startClient, activeClients } = lsp._internal;
  activeClients.clear();
  const r = await startClient('x', () => ({ lastUsed: 0, start: async () => { throw new Error('nope'); }, stop() {} }));
  assert.equal(r.ok, false);
  assert.equal(activeClients.has('x'), false);
});

// ---- lsp: stdout robustness ----
test('lsp _onStdout: null/primitive bodies and a throwing diagnostics sink do not escape', () => {
  const seen = [];
  const c = Object.create(lsp.LspClient.prototype);
  c.buf = Buffer.alloc(0);
  c.pending = new Map();
  c.id = 's';
  c.onDiagnostics = (e) => { seen.push(e); throw new Error('window destroyed'); };
  const chunk = Buffer.concat([
    frame('null'), frame('42'), frame('"str"'), frame('[1]'),
    frame({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///a.js', diagnostics: [] } }),
    frame({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri: 'file:///b.js', diagnostics: [] } }),
  ]);
  assert.doesNotThrow(() => c._onStdout(chunk));
  assert.equal(seen.length, 2, 'later messages are still processed after a sink throws');
});

// ---- dap: startChild ----
function fakeClient() {
  const c = new EventEmitter();
  c.closed = false;
  c.close = () => { c.closed = true; };
  return c;
}
function makeSession(connectChild) {
  const root = fakeClient();
  return { root, s: new dap.DapSession({ id: 'dbg-hunt', adapterId: 'x', conn: { client: root, connectChild, proc: null }, onEvent: () => {}, config: {}, breakpointsByFile: {} }) };
}

test('dap startChild: a failed launch removes the child and restores the previous active client', async () => {
  const child = fakeClient();
  child.initialize = async () => { throw new Error('launch failed'); };
  const { root, s } = makeSession(async () => child);
  await assert.rejects(() => s.startChild({ request: 'launch' }));
  assert.equal(s.children.length, 0);
  assert.equal(s.active, root);
  assert.equal(child.closed, true);
});

test('dap startChild: a child connected after end() is closed and not kept', async () => {
  const child = fakeClient();
  let release;
  const gate = new Promise((r) => { release = r; });
  const { s } = makeSession(async () => { await gate; return child; });
  const p = s.startChild({});
  s.end();
  release();
  await p;
  assert.equal(child.closed, true);
  assert.equal(s.children.length, 0);
});

// ---- debugger: node session start failure and pending rejection ----
function withFakes(fn) {
  const cp = require('node:child_process');
  const wsLib = require('ws');
  const origSpawn = cp.spawn;
  const origWs = wsLib.WebSocket;
  return fn({ cp, wsLib }).finally(() => { cp.spawn = origSpawn; wsLib.WebSocket = origWs; });
}

function installFakes({ cp, wsLib }, { failMethod, silent } = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.killed = [];
  proc.kill = (sig) => { proc.killed.push(sig); setImmediate(() => proc.emit('exit', null)); };
  cp.spawn = () => {
    setImmediate(() => proc.stderr.emit('data', Buffer.from('Debugger listening on ws://127.0.0.1:1/abc\n')));
    return proc;
  };
  const sockets = [];
  class FakeWs extends EventEmitter {
    constructor() { super(); this.readyState = 1; this.closed = false; this.sent = []; sockets.push(this); setImmediate(() => this.emit('open')); }
    send(raw) {
      const m = JSON.parse(raw);
      this.sent.push(m);
      if (silent) return;
      setImmediate(() => {
        if (m.method === failMethod) this.emit('message', JSON.stringify({ id: m.id, error: { message: 'nope' } }));
        else this.emit('message', JSON.stringify({ id: m.id, result: {} }));
      });
    }
    close() { this.closed = true; this.readyState = 3; this.emit('close'); }
  }
  FakeWs.OPEN = 1;
  wsLib.WebSocket = FakeWs;
  return { proc, sockets };
}

test('debugger: a CDP failure after the socket opens kills the node child and closes the socket', () => withFakes(async (m) => {
  const { proc, sockets } = installFakes(m, { failMethod: 'Debugger.enable' });
  const events = [];
  await assert.rejects(() => dbg._internal.startNodeDebugger({
    sessionId: 'hunt-1', cwd: process.cwd(), filePath: __filename, nodeBin: 'node', onEvent: (e) => events.push(e),
  }), /nope/);
  assert.deepEqual(proc.killed, ['SIGKILL']);
  assert.equal(sockets[0].closed, true);
  await new Promise((r) => setImmediate(r));
  assert.ok(events.some((e) => e.type === 'terminated'), 'the early exit handler reported the end');
}));

test('debugger: pending CDP requests reject immediately when the process exits', () => withFakes(async (m) => {
  const { proc } = installFakes(m, { silent: true });
  const started = dbg._internal.startNodeDebugger({
    sessionId: 'hunt-2', cwd: process.cwd(), filePath: __filename, nodeBin: 'node', onEvent: () => {},
  });
  const t0 = Date.now();
  await new Promise((r) => setTimeout(r, 50));
  proc.emit('exit', 1);
  await assert.rejects(() => started, /exited|closed|failed/);
  assert.ok(Date.now() - t0 < 3000, 'did not wait for the 6 s CDP timeout');
}));
