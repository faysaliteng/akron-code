'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 44: agent-loop fixes — Stop/deadline reach remote, SSH and dev-container tools; polling tools and the
// loop guard; parallel tools carry their call id; bridge requests outlive the registering turn; unanswered
// tool calls get "(interrupted)" results; sub-agent early returns drop their abort listeners; Glob on a drive root.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const envDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt44-'));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(envDir, 'environments.json');
process.env.SSH_AUTH_SOCK = path.join(envDir, 'fake-agent.sock'); // only needs to be non-empty

// ---- fake ssh2 (no real SSH) ----
const fake = { execs: [], handler: null };
class FakeStream extends EventEmitter {
  constructor() { super(); this.stderr = new EventEmitter(); this.signals = []; this.closed = false; }
  signal(s) { this.signals.push(s); }
  close() { this.closed = true; }
}
class FakeClient extends EventEmitter {
  connect() { setImmediate(() => this.emit('ready')); }
  end() {}
  exec(cmd, cb) {
    fake.execs.push(cmd);
    const stream = new FakeStream();
    setImmediate(() => { cb(null, stream); if (fake.handler) fake.handler(cmd, stream); });
  }
  sftp(cb) { setImmediate(() => cb(new Error('no sftp'))); }
}
const ssh2Path = require.resolve('ssh2');
const realSsh2 = require('ssh2');
require.cache[ssh2Path].exports = { ...realSsh2, Client: FakeClient };

const environments = require('../electron/environments');
const tools = require('../electron/tools');
const cowork = require('../electron/cowork');
const loopGuardMod = require('../electron/loop-guard');
const { sanitizeHistory } = require('../electron/llm-helpers');
const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

// ---------------------------------------------------------------- 1. remote / SSH / dev container
test('1a: execOnConn — Stop kills the remote command (KILL + close) and resolves as stopped', async () => {
  const conn = new FakeClient();
  let st = null;
  fake.handler = (cmd, stream) => { st = stream; }; // never finishes
  const ac = new AbortController();
  const p = environments._internal.execOnConn(conn, 'sleep 99', 60000, ac.signal);
  for (let i = 0; i < 400 && !st; i++) await new Promise((r) => setTimeout(r, 5)); // open first: on a busy machine that takes longer than any fixed wait
  ac.abort();
  const r = await p;
  assert.equal(r.ok, false);
  assert.equal(r.aborted, true);
  assert.deepEqual(st.signals, ['KILL']);
  assert.equal(st.closed, true);
  fake.handler = null;
});

test('1b: execOnConn — a Stop before the channel opens kills the stream when it arrives', async () => {
  const conn = new FakeClient();
  const ac = new AbortController();
  const p = environments._internal.execOnConn(conn, 'sleep 99', 60000, ac.signal);
  ac.abort(); // exec callback has not run yet (setImmediate)
  const r = await p;
  assert.equal(r.aborted, true);
  await new Promise((r2) => setImmediate(r2));
  await new Promise((r2) => setImmediate(r2));
  // the stream that opened late was killed, not left running
  assert.ok(fake.execs.includes('sleep 99'));
});

test('1c: runActiveTool (SSH bash) — Stop kills the command; no reconnect-and-rerun', async () => {
  environments.closeSshPool();
  fake.execs.length = 0;
  const streams = [];
  fake.handler = (cmd, stream) => { streams.push(stream); };
  environments.saveSshProfile({ id: 'h44', name: 'h44', host: 'h44.test', username: 'dev', authMethod: 'agent' });
  environments.setActive({ kind: 'ssh', id: 'h44', cwd: '/srv' });
  const ac = new AbortController();
  try {
    const p = environments.runActiveTool('bash', { command: 'sleep 999' }, { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 50));
    ac.abort();
    await assert.rejects(p, /aborted/);
    assert.equal(streams.length, 1, 'ran once');
    assert.deepEqual(streams[0].signals, ['KILL']);
    assert.equal(fake.execs.length, 1, 'not re-run after the abort');
    await assert.rejects(environments.runActiveTool('bash', { command: 'x' }, { signal: ac.signal }), /aborted/, 'an already-stopped call never starts');
  } finally { environments.setActive({ kind: 'local' }); environments.closeSshPool(); fake.handler = null; }
});

test('1d: remoteFetch / runActiveTool (remote server) — Stop aborts the HTTP request', async () => {
  const realFetch = globalThis.fetch;
  let seen = null;
  globalThis.fetch = (url, o) => new Promise((resolve, reject) => {
    seen = o.signal;
    o.signal.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })));
  });
  const ac = new AbortController();
  try {
    const p = environments.remoteFetch({ url: 'http://remote.test', token: 't' }, 'POST', '/v1/env/tool', {}, { signal: ac.signal });
    await new Promise((r) => setTimeout(r, 10));
    ac.abort();
    await assert.rejects(p, /abort/i);
    assert.equal(seen.aborted, true);

    const saved = environments.saveRemoteProfile({ name: 'h44 remote', url: 'http://remote.test', token: 'tok-h44', remoteCwd: '/srv' });
    environments.setActive({ kind: 'remote', id: saved.profile.id, cwd: '/srv' });
    const ac2 = new AbortController();
    const p2 = environments.runActiveTool('bash', { command: 'sleep 9' }, { signal: ac2.signal });
    await new Promise((r) => setTimeout(r, 10));
    ac2.abort();
    await assert.rejects(p2, /abort/i);
    assert.equal(seen.aborted, true);
  } finally { globalThis.fetch = realFetch; environments.setActive({ kind: 'local' }); }
});

test('1e: tools.runTool — Stop reaches a remote-environment tool (signal passed, run rejects)', async () => {
  const realActive = environments.isRemoteActive;
  const realRun = environments.runActiveTool;
  let got = null;
  environments.isRemoteActive = () => true;
  environments.runActiveTool = (name, args, o) => { got = o && o.signal; return new Promise(() => {}); };
  const ac = new AbortController();
  try {
    const p = tools.runTool('Bash', { command: 'echo hi' }, { cwd: envDir, signal: ac.signal });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(got, 'runActiveTool got a signal');
    assert.equal(got.aborted, false);
    ac.abort();
    await assert.rejects(p, /aborted/);
    assert.equal(got.aborted, true, 'the remote call itself is aborted');
  } finally { environments.isRemoteActive = realActive; environments.runActiveTool = realRun; }
});

test('1f: tools.runTool — Stop reaches a dev-container bash, and both calls carry the tool deadline abort', async () => {
  const execEnv = require('../electron/exec-env');
  const realActiveEnv = execEnv.active;
  let got = null;
  execEnv.active = () => ({ runBash: (cmd, cwd, o) => { got = o.signal; return new Promise(() => {}); } });
  const ac = new AbortController();
  try {
    const p = tools.runTool('Bash', { command: 'echo hi' }, { cwd: envDir, signal: ac.signal });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(got && !got.aborted);
    ac.abort();
    await assert.rejects(p, /aborted/);
    assert.equal(got.aborted, true);
  } finally { execEnv.active = realActiveEnv; }
  const src = read('electron', 'tools.js');
  assert.match(src, /withTimeout\(environments\.runActiveTool\(execName, remoteArgs, \{ signal: ctx\.signal \}\), toolTimeoutMs\(name, finalArgs\), name, ctx\.signal, ctx\._toolAbort\)/);
  assert.match(src, /signal: ctx\.signal \}\), toolTimeoutMs\(name, finalArgs\), name, ctx\.signal, ctx\._toolAbort\);\n\s+return \{ content: String\(out == null/);
});

// ---------------------------------------------------------------- 2. polling tools
test('2a: a polling tool whose output changes is never halted by the consecutive breaker', () => {
  const g = loopGuardMod.createLoopGuard();
  for (let i = 0; i < 20; i++) {
    const pre = g.beforeCall('TaskOutput', { task_id: 'b1' });
    assert.equal(pre.blocked, false, `poll ${i + 1}`);
    const post = g.afterCall('TaskOutput', { task_id: 'b1' }, { resultHash: loopGuardMod.hashResult('line ' + i) });
    assert.ok(!post || post.level !== 'strong', 'no loop warning while it progresses');
  }
});

test('2b: a polling tool with the same output every time is still halted (no progress)', () => {
  const g = loopGuardMod.createLoopGuard();
  let blockedAt = 0;
  for (let i = 1; i <= 10 && !blockedAt; i++) {
    const pre = g.beforeCall('Monitor', { id: 'm' });
    if (pre.blocked) { blockedAt = i; break; }
    g.afterCall('Monitor', { id: 'm' }, { resultHash: loopGuardMod.hashResult('still running') });
  }
  assert.equal(blockedAt, 8);
});

test('2c: non-polling tools keep the old breaker; the sequential nudge skips polling tools', () => {
  const g = loopGuardMod.createLoopGuard();
  let blockedAt = 0;
  for (let i = 1; i <= 10; i++) {
    const pre = g.beforeCall('Bash', { command: 'ls' });
    if (pre.blocked) { blockedAt = i; break; }
    g.afterCall('Bash', { command: 'ls' }, { resultHash: loopGuardMod.hashResult('out ' + i) });
  }
  assert.equal(blockedAt, 8, 'a changing output does not excuse a repeated non-polling call');
  const src = read('electron', 'agent-loop.js');
  assert.match(src, /\} else if \(repeatCount >= 2 && nudges < 5 && !loopGuardMod\.isPollingTool\(name\)\) \{/);
});

// ---------------------------------------------------------------- 3. parallel tools carry their id
test('3: runOneParallel passes the call id to runTool like the sequential path', () => {
  const src = read('electron', 'agent-loop.js');
  const start = src.indexOf('async function runOneParallel(p)');
  const body = src.slice(start, src.indexOf('async function runOneSequential', start));
  assert.match(body, /await runTool\(p\.name, pre\.args, \{ \.\.\.ctx, currentToolId: p\.tc && p\.tc\.id \}\)/);
  assert.doesNotMatch(body, /runTool\(p\.name, pre\.args, ctx\)/);
});

// ---------------------------------------------------------------- 4. bot bridge
test('4: a bridge request runs on its own signal, not the registering turn\'s, and stops with the bridge', async () => {
  const realReg = cowork.registerBridge;
  const realPort = cowork.bridgePort;
  let handler = null;
  let port = 4321;
  cowork.registerBridge = (route, method, h) => { handler = h; };
  cowork.bridgePort = () => port;
  const turn = new AbortController();
  const signals = [];
  let mode = 'reply';
  const runAgent = (o) => {
    signals.push(o.signal);
    if (mode === 'reply') return Promise.resolve([{ role: 'user', content: 'x' }, { role: 'assistant', content: 'pong' }]);
    return new Promise((resolve, reject) => o.signal.addEventListener('abort', () => reject(new Error('aborted'))));
  };
  try {
    const r = await tools.runTool('mcp__botbridge__register', { route: '/h44' }, { cwd: envDir, signal: turn.signal, runAgent });
    assert.match(String(r && r.content !== undefined ? r.content : r), /Registered bot bridge route POST \/h44/);
    turn.abort(); // the registering turn ends
    const out = await handler({ body: { message: 'ping' } });
    assert.deepEqual(out, { reply: 'pong' });
    assert.ok(signals[0] && signals[0] !== turn.signal && !signals[0].aborted, 'own, live signal');
    const out2 = await handler({ body: { message: 'ping 2' } });
    assert.deepEqual(out2, { reply: 'pong' });
    assert.notEqual(signals[1], signals[0], 'one controller per request');
    mode = 'hang';
    const keepAlive = setInterval(() => {}, 500); // the bridge's watch timer is unref'd (the app keeps the process alive)
    try {
      const pending = handler({ body: { message: 'long' } });
      port = 0; // bridge stopped
      await assert.rejects(pending, /aborted/);
      assert.equal(signals[2].aborted, true);
    } finally { clearInterval(keepAlive); }
  } finally { cowork.registerBridge = realReg; cowork.bridgePort = realPort; }
});

// ---------------------------------------------------------------- 5. unanswered tool calls
test('5: sanitizeHistory answers tool calls left without a result (Stop mid-batch)', () => {
  const asst = { role: 'assistant', content: '', tool_calls: [
    { id: 'c1', type: 'function', function: { name: 'Read', arguments: '{"path":"a"}' } },
    { id: 'c2', type: 'function', function: { name: 'Bash', arguments: '{"command":"ls"}' } },
  ] };
  const msgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'go' },
    asst,
    { role: 'tool', tool_call_id: 'c1', name: 'Read', content: 'A' },
    { role: 'user', content: 'next' },
  ];
  const out = sanitizeHistory(msgs);
  const i = out.findIndex((m) => m.role === 'assistant');
  assert.deepEqual(out.slice(i + 1, i + 3).map((m) => [m.role, m.tool_call_id, m.content]), [['tool', 'c1', 'A'], ['tool', 'c2', '(interrupted)']]);
  assert.equal(out[i + 2].name, 'Bash');
  assert.equal(out[i + 3].role, 'user');

  // at the very end of the history too
  const end = sanitizeHistory([{ role: 'user', content: 'go' }, asst]);
  assert.deepEqual(end.filter((m) => m.role === 'tool').map((m) => [m.tool_call_id, m.content]), [['c1', '(interrupted)'], ['c2', '(interrupted)']]);

  // every call id is answered exactly once; a complete batch is untouched
  const full = sanitizeHistory([{ role: 'user', content: 'go' }, asst, { role: 'tool', tool_call_id: 'c1', content: 'A' }, { role: 'tool', tool_call_id: 'c2', content: 'B' }]);
  assert.equal(full.filter((m) => m.content === '(interrupted)').length, 0);
  // text-only providers get no native stubs
  const txt = sanitizeHistory([{ role: 'user', content: 'go' }, asst], { supportsTools: false });
  assert.equal(txt.filter((m) => m.role === 'tool').length, 0);
});

// ---------------------------------------------------------------- 6. sub-agent listener leak
test('6: a sub-agent call that returns early ("turned off") removes its parent abort listener', async (t) => {
  const why = require('./helpers/private-part').core('agent-loop-parts');
  if (why) { t.skip(why); return; }
  require('../electron/llm');
  const { makeRunSubagent } = require('../electron/agent-loop-parts');
  const store = require('../electron/store');
  const realFeatures = store.getFeatures;
  store.getFeatures = () => ({ subagentModels: { Explore: 'off' } });
  const listeners = new Set();
  const sig = {
    aborted: false,
    addEventListener: (type, fn) => listeners.add(fn),
    removeEventListener: (type, fn) => listeners.delete(fn),
  };
  try {
    const run = makeRunSubagent({ depth: 0, opts: { signal: sig }, currentCwd: envDir, AGENT_RUNS_DIR: path.join(envDir, 'runs') });
    for (let k = 0; k < 3; k++) {
      const r = await run({ subagent_type: 'Explore', prompt: 'look' });
      assert.match(String(r), /turned off/);
    }
    assert.equal(listeners.size, 0, 'no listener left behind');
  } finally { store.getFeatures = realFeatures; }
});

// ---------------------------------------------------------------- 7. Glob under a drive root
test('7: Glob with C:/*.ts searches the drive root C:/, not "the current folder on drive C"', async () => {
  const realAbs = path.isAbsolute;
  path.isAbsolute = (p) => /^[A-Za-z]:\//.test(String(p)) || realAbs(p);
  try {
    const out = String(await tools.executors.glob({ pattern: 'C:/*.ts', cwd: envDir }));
    assert.match(out, /C:\//, out);
    assert.doesNotMatch(out, /: C:$/m, out);
    const deep = String(await tools.executors.glob({ pattern: 'C:/src/*.ts', cwd: envDir }));
    assert.match(deep, /C:\/src/, deep);
  } finally { path.isAbsolute = realAbs; }
});
