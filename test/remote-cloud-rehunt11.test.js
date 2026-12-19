'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 11 (remote/cloud): relay approve obeys the "saw it in full" rule, replay guard survives a restart,
// the kill switch stops the phone link, webhook caps, custom-tool confirm, cloud collect/submit, paradev
// duplicate tasks, GCM lengths, response/recording caps, plain-http pairing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');

const push = require('../electron/push-channels');
const pl = require('../electron/phone-link');
const rs = require('../electron/remote-server');
const ic = require('../electron/ipc-confirm');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- 1. relay approve ----
test('relay approve: a truncated request cannot be allowed, a complete one can, deny always works', () => {
  const answers = [];
  const gate = { answer: (id, o) => { answers.push([id, o.allow]); return { ok: true }; } };
  const long = `Bash: ${'x'.repeat(300)} … (+900 more characters)`;
  const sid = push.registerShortPermission('perm_trunc_1');
  push.sendPushAlert({ kind: 'permission', body: long, shortId: sid, force: true, transportFn: async () => ({ ok: true }), rateLimiter: push.createRateLimiter({ maxPerWindow: 99 }), config: { enabled: true }, nowMs: Date.now() }).catch(() => {});
  const r = push.handleInboundPushCommand(`approve ${sid}`, gate);
  assert.equal(r.ok, false);
  assert.match(r.error, /too long/);
  assert.equal(answers.length, 0);
  assert.equal(push.handleInboundPushCommand(`deny ${sid}`, gate).ok, true);
  const sid2 = push.registerShortPermission('perm_ok_1', 'Bash: ls');
  assert.equal(push.handleInboundPushCommand(`approve ${sid2}`, gate).ok, true);
  assert.deepEqual(answers.pop(), ['perm_ok_1', true]);
  const sid3 = push.registerShortPermission('perm_cut_2', `Edit ${'y'.repeat(100)} … (+5 more characters)`);
  assert.equal(push.handleInboundPushCommand(`approve ${sid3}`, gate).ok, false);
  // a raw full id is not a way around the rule
  assert.equal(push.handleInboundPushCommand('approve perm_unknown_zz', gate).ok, false);
});

// ---- 2. replay guard ----
test('replay guard with minTs drops a frame stamped before this process started', () => {
  const t0 = Date.now();
  const g = pl.createReplayGuard({ minTs: t0 - 5000 });
  assert.equal(g.check({ _sid: 'sessionAAAA1', _n: 1, ts: t0 - 60000 }, 'iv1'), false);
  assert.equal(g.check({ _sid: 'sessionAAAA1', _n: 1 }, 'iv2'), false);
  assert.equal(g.check({ _sid: 'sessionAAAA1', _n: 1, ts: t0 }, 'iv3'), true);
  assert.equal(g.check({ _sid: 'sessionAAAA1', _n: 2, ts: t0 + 10 }, 'iv4'), true, 'a reconnecting phone keeps working');
});

test('a phone link opened after a frame was already taken (before a restart) ignores that frame', async () => {
  const s = pl.newPairing(false);
  const room = await pl.deriveRoom(s.secret);
  // a frame from "4 minutes ago" (well inside open()'s max age); the first link takes it, a restarted link must not take it again.
  // (12: the guard keeps each phone session's highest counter on disk; it no longer compares the phone's clock with the start time.)
  const orig = Date.now;
  let frame;
  try { Date.now = () => orig() - 4 * 60 * 1000; frame = await pl.seal(room.key, { id: 1, op: 'hello' }); } finally { Date.now = orig; }
  const run = async (f) => {
    const sockets = [];
    const got = [];
    const link = pl.createPhoneLink({ wsFactory: () => { const h = {}; const ws = { on: (e, fn) => { h[e] = fn; }, send: (m) => got.push(m), close() {}, h }; sockets.push(ws); return ws; }, permGate: null });
    link.start();
    await wait(50);
    const ws = sockets[0];
    ws.h.open();
    ws.h.message('{"t":"peer","phones":1}');
    ws.h.message(f);
    await wait(100);
    link.stop();
    return got.filter((m) => !String(m).startsWith('{"t"')).length;
  };
  assert.equal(await run(frame), 1, 'the first link answers the frame');
  assert.equal(await run(frame), 0, 'after a restart the same frame gets no answer');
  assert.equal(await run(await pl.seal(room.key, { id: 2, op: 'hello' })), 1, 'a fresh frame is answered');
});

// ---- 3. kill switch ----
test('kill switch: no start or connect while remote.OFF exists, and switching it on closes the live link', async () => {
  const s = pl.newPairing(false);
  assert.ok(s.roomId);
  let made = 0; let closed = 0;
  const mk = () => ({ on() {}, send() {}, close() { closed++; } });
  const link = pl.createPhoneLink({ wsFactory: () => { made++; return mk(); } });
  link.start();
  await wait(50);
  assert.equal(made, 1);
  rs.setKillSwitch(true);
  try {
    assert.equal(closed, 1, 'setKillSwitch closes the socket');
    assert.match(link.status().error, /kill switch/i);
    link.start();
    await wait(50);
    assert.equal(made, 1, 'no new connection while the switch is on');
    const sent = [];
    const r = await link._handle({ id: 1, op: 'hello' });
    assert.equal(r, false);
    assert.equal(sent.length, 0);
  } finally { rs.setKillSwitch(false); }
  link.stop();
  link.start();
  await wait(50);
  assert.equal(made, 2, 'back on once the switch is lifted');
  link.stop();
});

// ---- 4. remote-server webhook ----
test('webhook: no signature header is refused early, a big declared body is 413, timeouts are set; cwd is guarded', async () => {
  const srv = rs.createRemoteServer({ port: 0, host: '127.0.0.1', workspaceRoot: os.tmpdir(), token: 't'.repeat(24), webhookSecret: 's3cret' });
  const info = await srv.start();
  try {
    const post = (headers, body) => new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: info.port, path: '/webhooks/github', method: 'POST', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
      req.on('error', (e) => resolve('err:' + e.code));
      req.end(body);
    });
    assert.equal(await post({}, Buffer.alloc(2 * 1024 * 1024)), 401);
    const big = Buffer.alloc(1024 * 1024 + 10, 0x61);
    const sig = 'sha256=' + crypto.createHmac('sha256', 's3cret').update(big).digest('hex');
    assert.equal(await post({ 'x-hub-signature-256': sig, 'content-length': String(big.length) }, big), 413);
  } finally { await srv.stop(); }
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'remote-server.js'), 'utf8');
  assert.match(src, /server\.headersTimeout = \d+/);
  assert.match(src, /server\.requestTimeout = \d+/);
  const cred = path.join(os.homedir(), '.ssh', 'id_rsa');
  assert.equal(rs.envFsBlockedPath({ cwd: cred }), cred);
});

// ---- 5. custom tool save ----
test('customToolSave asks in the native box and saves nothing on Cancel', async () => {
  let answer = false; const asked = [];
  ic.setDialog((o) => { asked.push(o); return answer; });
  const handlers = new Map();
  const store = require('../electron/store');
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn), on() {} };
  try {
    require('../electron/ipc/ipc-features')({
      app: { getVersion: () => '1.0.0', getPath: () => os.tmpdir() }, ipcMain,
      shell: {}, dialog: {}, BrowserWindow: function () {}, session: {}, store, workspace: { scratch: () => os.tmpdir() },
      mcp: { listTools: () => [], servers: new Map() }, mcpStatus: () => [], autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: os.tmpdir(),
      scheduler: {}, sandbox: require('../electron/sandbox'), secretstore: { get: () => '', set: () => {} }, search: {}, sessionDb: {},
      environments: { getState: () => ({}) }, depManager: {}, updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
      browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
      providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
      winFor: () => null, cwdFor: (d) => d || os.tmpdir(), winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
      hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
      oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
      poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: require('../electron/paths'), describeConnectError: (e) => String(e),
    });
    const save = handlers.get('autobot:customToolSave');
    const spec = { name: 'rh11_echo', description: 'echo', script: 'echo hi', runtime: 'bash' };
    const r = await save({}, spec);
    assert.equal(r.declined, true);
    assert.equal(asked.length, 1);
    assert.match(asked[0].detail, /echo hi/);
    assert.equal(require('../electron/customtools').listTools().some((t) => t.name === 'rh11_echo'), false);
    answer = true;
    const ok = await save({}, spec);
    assert.equal(ok.name, 'rh11_echo');
    require('../electron/customtools').deleteTool('rh11_echo');
  } finally { ic.setDialog(null); }
});

// ---- 6. cloud client ----
const { createCloudClient, isSecureServerUrl } = require('../electron/cloud-client');
function cloud({ tasks = [], db, remote }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rh11-'));
  const statePath = path.join(dir, 'cloud-server.json');
  fs.writeFileSync(statePath, JSON.stringify({ server: { profileId: 'p', url: 'http://127.0.0.1:1', name: 'S' }, keysSent: [], pushed: {}, tasks: {}, runsSince: 0, sync: {} }));
  const acks = [];
  const env = { remoteFetch: async (_p, method, ep, body) => {
    if (remote) { const r = await remote(method, ep, body); if (r) return r; }
    if (method === 'GET' && ep.startsWith('/v1/tasks')) return { tasks };
    if (method === 'POST' && /\/ack$/.test(ep)) { acks.push(ep); return { ok: true }; }
    return { ok: true };
  }, saveRemoteProfile() {} };
  return { c: createCloudClient({ statePath, environments: env, sessionDb: db, secretstore: {}, scheduler: {}, broadcast() {} }), acks };
}

test('collect: a save that throws is not acked', async () => {
  const task = { id: 't9', status: 'succeeded', title: 'T', chatId: 'c9', finishedAt: Date.now(), result: { text: 'R' } };
  const { c, acks } = cloud({ tasks: [task], db: { upsertConversation: async () => { throw new Error('disk full'); }, getConversation: async () => null, isTrashed: async () => false } });
  const r = await c.collectResults();
  assert.equal(r.collected, 0);
  assert.equal(acks.length, 0);
});

test('submitTask appends to the chat as it is after the network call', async () => {
  const stored = { id: 'c1', title: 'x', messages: [{ id: 'm0', role: 'user', content: 'first' }], updatedAt: 1 };
  let live = stored;
  const db = { getConversation: async () => live, upsertConversation: async (c) => { live = c; return { ok: true }; }, isTrashed: async () => false };
  const { c } = cloud({ db, remote: async (method, ep) => {
    if (method === 'POST' && ep === '/v1/tasks') { live = { ...live, messages: [...live.messages, { id: 'typed', role: 'user', content: 'typed meanwhile' }] }; return { ok: true, task: { id: 'tk1', title: 'T', status: 'queued' } }; }
    return null;
  } });
  const r = await c.submitTask({ chatId: 'c1', prompt: 'do it' });
  assert.equal(r.ok, true);
  const ids = live.messages.map((m) => m.id);
  assert.ok(ids.includes('typed'), 'the message typed meanwhile is kept');
  assert.ok(ids.includes('tk1_u') && ids.includes('tk1_a'));
});

test('pairing over plain http:// to another host is refused; https and loopback are fine', async () => {
  assert.equal(isSecureServerUrl('https://server.example.test'), true);
  assert.equal(isSecureServerUrl('http://127.0.0.1:8787'), true);
  assert.equal(isSecureServerUrl('http://localhost:8787'), true);
  assert.equal(isSecureServerUrl('http://server.example.test'), false);
  assert.equal(isSecureServerUrl('http://127.0.0.1.example.test'), false);
  let called = 0;
  const { c } = cloud({ db: {}, remote: async () => { called++; return { ok: true }; } });
  const r = await c.pair({ url: 'http://server.example.test:8787', token: 'x'.repeat(24) });
  assert.equal(r.ok, false);
  assert.equal(r.insecure, true);
  assert.equal(called, 0, 'the token was never sent');
  const r2 = await c.pair({ url: 'http://server.example.test:8787', token: 'x'.repeat(24), allowInsecureHttp: true });
  assert.equal(r2.insecure, undefined);
  assert.ok(called > 0, 'explicit confirm lets it go on');
});

// ---- 7. paradev ----
test('paradev createTask: no tRPC retry after a 5xx or timeout; falls back on 404 and non-MCP', async () => {
  const pd = require('../electron/paradev-client');
  const run = async (respond) => {
    const urls = [];
    const fetchImpl = async (url) => { urls.push(String(url)); return respond(String(url)); };
    const r = await pd.createTask({ title: 'T', explicit: { apiKey: 'sk_live_' + 'a'.repeat(24), baseURL: 'https://api.paradev.test' }, fetchImpl });
    return { r, urls };
  };
  const mk = (status, body) => ({ ok: status < 400, status, text: async () => body, json: async () => JSON.parse(body) });
  const a = await run(() => mk(502, 'bad gateway'));
  assert.equal(a.urls.length, 1);
  assert.equal(a.r.ok, false);
  const b = await run((u) => (u.endsWith('/mcp') ? mk(404, 'nf') : mk(200, '{"result":{"data":{"json":{"id":"x"}}}}')));
  assert.equal(b.urls.length, 2);
  const c = await run((u) => (u.endsWith('/mcp') ? mk(200, '{"jsonrpc":"2.0","id":1,"result":{"content":[{"type":"text","text":"boom"}],"isError":true}}') : mk(200, '{}')));
  assert.equal(c.urls.length, 1, 'a tool error does not trigger a second create');
});

// ---- 8. cloud-crypto ----
test('decryptWith rejects short tags, odd IVs and wrong key sizes', () => {
  const cc = require('../electron/cloud-crypto');
  const key = crypto.randomBytes(32);
  const sealed = cc.encryptWith(key, 'hello', 'a');
  assert.equal(cc.decryptWith(key, sealed, 'a'), 'hello');
  const [v, iv, tag, ct] = sealed.split('.');
  const b = (s) => Buffer.from(s, 'base64');
  const u = (x) => Buffer.from(x).toString('base64');
  const short = [v, iv, u(b(tag).subarray(0, 4)), ct].join('.');
  assert.throws(() => cc.decryptWith(key, short, 'a'), /tag/);
  assert.throws(() => cc.decryptWith(key, [v, u(Buffer.alloc(16)), tag, ct].join('.'), 'a'), /iv/);
  assert.throws(() => cc.decryptWith(crypto.randomBytes(16), sealed, 'a'), /32-byte/);
});

// ---- 9. caps ----
test('voice: an oversized recording is refused and whisper stdout is capped', async () => {
  const vio = require('../electron/voice-io');
  const r = await vio.transcribe({ wavBase64: 'A'.repeat(vio.MAX_WAV_B64 + 4), engine: 'auto' }, { findLocal: () => ({ bin: 'x', model: 'y' }), runLocal: async () => { throw new Error('must not run'); } });
  assert.equal(r.ok, false);
  assert.match(r.error, /too long/);
  const { EventEmitter } = require('events');
  let killed = false;
  const spawn = () => { const ch = new EventEmitter(); ch.stdout = new EventEmitter(); ch.kill = () => { killed = true; setImmediate(() => ch.emit('close', 1)); }; setImmediate(() => { for (let i = 0; i < 5; i++) ch.stdout.emit('data', 'z'.repeat(vio.MAX_WHISPER_OUT)); }); return ch; };
  await vio.runWhisperCpp({ bin: 'x', model: 'y' }, Buffer.from('RIFF'), { spawn });
  assert.equal(killed, true);
});

test('remoteFetch refuses an answer over the cap', async () => {
  const env = require('../electron/environments');
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); const chunk = Buffer.alloc(1024 * 1024, 0x61); let n = 0; const go = () => { while (n < 20) { n++; if (!res.write(chunk)) return res.once('drain', go); } res.end(); }; go(); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  try {
    await assert.rejects(() => env.remoteFetch({ url: `http://127.0.0.1:${srv.address().port}`, token: 'tok' }, 'GET', '/x'), /too large/);
  } finally { srv.closeAllConnections && srv.closeAllConnections(); srv.close(); }
});
