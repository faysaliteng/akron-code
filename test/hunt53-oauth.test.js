'use strict';
require('./helpers/seal-home');
require('./helpers/private-home'); // own sealed home: one test makes the data folder read-only for a moment
// Hunt 53: provider sign-in cancel / manual code / exit-handler errors (provider-oauth.js, ipc-oauth-models.js),
// the Copilot PAT mirror and the keychain allow-list, MCP OAuth callback escaping + state, insecure endpoints,
// the secrets-file cross-process lock, and a truthful secretstore.status(). No real CLI, keychain, network or
// ~/.autobot is touched: every child, fetch and store is a fake, and no value here is a real token.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const Module = require('module');

const po = require('../electron/provider-oauth');
const secretstore = require('../electron/secretstore');
const oauth = require('../electron/mcpoauth');
const I = po._internal;

// A fake CLI login child: prints a URL, then waits for stdin (manual) or for the test to end it.
function fakeChild(opts = {}) {
  const child = new EventEmitter();
  child.pid = 4242; child.exitCode = null; child.signalCode = null; child.killed = false;
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.written = [];
  child.stdin = { write: (s) => { child.written.push(String(s)); if (opts.exitOnCode) setImmediate(() => child.end(0)); return true; } };
  child.end = (code) => { if (child.exitCode !== null) return; child.exitCode = code; child.emit('exit', code); };
  child.kill = () => { child.killed = true; child.signalCode = 'SIGTERM'; setImmediate(() => { if (child.exitCode === null) child.emit('exit', null); }); return true; };
  setImmediate(() => child.stdout.emit('data', Buffer.from('Open https://auth.example/device?x=1 and enter the code\n')));
  return child;
}
const loggedIn = async () => ({ ok: true, stdout: 'Logged in', stderr: '' });

function loadIpc(providerOauth) {
  const origLoad = Module._load;
  Module._load = function (request) {
    if (request === 'electron') return { dialog: {}, shell: { openExternal: () => {} }, app: {}, BrowserWindow: class {} };
    return origLoad.apply(this, arguments);
  };
  let mod;
  try { mod = require('../electron/ipc/ipc-oauth-models'); } finally { Module._load = origLoad; }
  const handlers = new Map();
  mod({
    ipcMain: { handle: (n, fn) => handlers.set(n, fn), on: () => {}, removeHandler: () => {} },
    store: { getSettings: () => ({}), setSettings: () => {} },
    secretstore: {}, freellm: { loadConfig: () => null }, providerOauth, providertransport: {},
    modelCatalog: { register() {}, hasLiveCatalog: () => false, fmtWindow: String },
    orchPool: { pruneUnserved: async (rows) => ({ providers: rows, dropped: [], remapped: [] }) },
    normalizeReconnectCode: (x) => x, isRetryableLine: () => false, winFor: () => null, broadcast: () => {},
    poolNoticeDeduper: { shouldEmitPruned: () => true, shouldEmitMoved: () => true, reset() {} },
    bundledRuntimeDir: () => '', getRuntimes: () => null, runtimePathPrefix: () => '',
  });
  return handlers;
}

// ---------------------------------------------------------------------------
// Item 1: Cancel kills the CLI login child and frees the slot
// ---------------------------------------------------------------------------
test('item 1: aborting the signal kills the login child tree and rejects with signin_cancelled', async () => {
  let child = null; const killed = [];
  const ctrl = new AbortController();
  const pending = po.authorize('grok', {
    resolveBin: async () => '/fake/bin/grok', spawnImpl: () => (child = fakeChild()), execCli: loggedIn,
    signal: ctrl.signal, killImpl: (c) => { killed.push(c.pid); c.kill(); },
  });
  await new Promise((r) => setTimeout(r, 20));
  ctrl.abort();
  await assert.rejects(pending, (e) => e.code === 'signin_cancelled' && /cancelled/.test(e.message));
  assert.deepEqual(killed, [4242], 'the child (and its process group) was killed');
  assert.equal(child.killed, true);
  assert.equal(po.listAccounts().some((a) => a.provider === 'grok'), false, 'a cancelled login records no account');
});

test('item 1: a signal already aborted never spawns the CLI', async () => {
  const ctrl = new AbortController(); ctrl.abort();
  let spawned = 0;
  await assert.rejects(po.authorize('grok', { resolveBin: async () => '/fake/bin/grok', spawnImpl: () => { spawned++; return fakeChild(); }, signal: ctrl.signal }), (e) => e.code === 'signin_cancelled');
  assert.equal(spawned, 0);
});

test('item 1: IPC cancel returns cancelled, frees the slot, and Sign in starts a NEW attempt', async () => {
  const children = [];
  const providerOauth = {
    status: () => ({ providers: [] }),
    authorize: (id, o) => po.authorize(id, { ...o, resolveBin: async () => '/fake/bin/grok', spawnImpl: () => { const c = fakeChild(); children.push(c); return c; }, execCli: loggedIn, killImpl: (c) => c.kill() }),
  };
  const h = loadIpc(providerOauth);
  const first = h.get('autobot:providerSignIn')({}, 'grok');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal((await h.get('autobot:providerSignInState')({}, 'grok')).waiting, true);
  assert.deepEqual(await h.get('autobot:providerSignInCancel')({}, 'grok'), { ok: true, waiting: false, cancelled: true });
  assert.deepEqual(await first, { ok: false, cancelled: true, error: 'Sign-in cancelled.' });
  assert.equal(children[0].killed, true, 'the first CLI login child was killed');
  assert.equal((await h.get('autobot:providerSignInState')({}, 'grok')).waiting, false, 'slot freed at once');
  const second = h.get('autobot:providerSignIn')({}, 'grok');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(children.length, 2, 'Sign in again spawned a fresh login, not the cancelled promise');
  children[1].end(0);
  const res = await second;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.account.provider, 'grok');
  po.removeAccount('grok', res.account.account);
});

// ---------------------------------------------------------------------------
// Item 2: manual sign-in writes the pasted code to the CLI; an empty code (timeout) kills it
// ---------------------------------------------------------------------------
test('item 2: manual flow, step by step: URL first, then the code, then the account', async () => {
  let child = null; let resolveCode = null; let url = '';
  const pending = po.authorize('kimi', {
    resolveBin: async () => '/fake/bin/kimi', spawnImpl: () => (child = fakeChild({ exitOnCode: true })), execCli: async () => ({ ok: true, stdout: '{"providers":{"kimi-code":{}}}', stderr: '' }),
    openExternal: (u) => { url = u; },
    manual: true, waitForCode: () => new Promise((r) => { resolveCode = r; }),
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(url, 'https://auth.example/device?x=1', 'the CLI URL was handed to the opener');
  assert.deepEqual(child.written, [], 'nothing written before the user pastes');
  resolveCode('  WXYZ-9876 ');
  const rec = await pending;
  assert.deepEqual(child.written, ['WXYZ-9876\n'], 'trimmed code + newline to the CLI prompt');
  assert.equal(rec.provider, 'kimi');
  assert.equal(rec.needsSignIn, false);
  po.removeAccount('kimi', rec.account);
});

test('item 2: an empty code (the 15-minute timer) kills the CLI login child and rejects with signin_timeout', async () => {
  let child = null; let resolveCode = null;
  const pending = po.authorize('grok', {
    resolveBin: async () => '/fake/bin/grok', spawnImpl: () => (child = fakeChild()), execCli: loggedIn,
    manual: true, waitForCode: () => new Promise((r) => { resolveCode = r; }), killImpl: (c) => c.kill(),
  });
  await new Promise((r) => setTimeout(r, 20));
  resolveCode('');
  await assert.rejects(pending, (e) => e.code === 'signin_timeout');
  assert.equal(child.killed, true, 'the login child does not keep running after the timeout');
});

// ---------------------------------------------------------------------------
// Item 8: a failure while recording the account rejects instead of hanging
// ---------------------------------------------------------------------------
test('item 8: writeDb failing inside the exit handler rejects the authorize promise', { skip: process.platform === 'win32' || (process.getuid && process.getuid() === 0) ? 'needs a non-root POSIX user' : false }, async () => {
  const dir = path.resolve(process.env.AUTOBOT_HOME);
  fs.mkdirSync(dir, { recursive: true });
  I.writeDb(I.readDb()); // the file exists before the folder is locked
  let child = null;
  const pending = po.authorize('grok', { resolveBin: async () => '/fake/bin/grok', spawnImpl: () => (child = fakeChild()), execCli: loggedIn });
  await new Promise((r) => setTimeout(r, 20));
  const mode = fs.statSync(dir).mode & 0o777;
  fs.chmodSync(dir, 0o500);
  try {
    child.end(0);
    const timer = new Promise((_, rej) => setTimeout(() => rej(new Error('authorize never settled: spinner forever')), 3000).unref());
    await assert.rejects(Promise.race([pending, timer]), (e) => /EACCES|EPERM/.test(String(e && (e.code || e.message))) || /secrets|cannot/i.test(String(e && e.message)));
  } finally { fs.chmodSync(dir, mode); }
  po.invalidateAuthProbeCache('grok');
});

// ---------------------------------------------------------------------------
// Item 3: the Copilot PAT mirror goes with the account
// ---------------------------------------------------------------------------
test('item 3: signing out of the Copilot PAT removes its COPILOT_GITHUB_TOKEN mirror and sync does not resurrect it', async () => {
  const rec = await po.addBearer('copilot', 'ghp_FAKE_test_value_not_a_real_token');
  assert.equal(rec.account, 'github-pat');
  assert.equal(secretstore.get('COPILOT_GITHUB_TOKEN'), 'ghp_FAKE_test_value_not_a_real_token', 'mirror written for the usage reader');
  assert.deepEqual(po.getAccount('copilot', 'github-pat').mirrors, ['COPILOT_GITHUB_TOKEN'], 'the mirror NAME is tracked on the record');
  const before = await po.syncCliAccounts('copilot', { resolveBin: async () => '/fake/bin/copilot', force: true });
  assert.deepEqual(before.imported, ['copilot:github-pat'], 'while signed in, sync sees the PAT');
  const out = await po.signOutAccount('copilot', 'github-pat', { home: fs.mkdtempSync(path.join(os.tmpdir(), 'h53-')) });
  assert.equal(out.removed, true);
  assert.equal(secretstore.get(I.slotKey('copilot', 'github-pat')), null, 'slot key gone');
  assert.equal(secretstore.get('COPILOT_GITHUB_TOKEN'), null, 'mirror gone: the deleted PAT is no longer on disk');
  const after = await po.syncCliAccounts('copilot', { resolveBin: async () => '/fake/bin/copilot', force: true });
  assert.deepEqual(after.imported, [], 'sync does not bring the removed account back');
  assert.equal(po.listAccounts().some((a) => a.provider === 'copilot'), false);
  assert.equal((await po.resolve('copilot')).copilotToken, '', 'resolve no longer sends the deleted PAT');
});

test('item 3: a mirror the user overwrote with a different value is not deleted', async () => {
  await po.addBearer('copilot', 'ghp_FAKE_one');
  secretstore.set('COPILOT_GITHUB_TOKEN', 'ghp_FAKE_user_put_this_here_later');
  po.removeAccount('copilot', 'github-pat');
  assert.equal(secretstore.get('COPILOT_GITHUB_TOKEN'), 'ghp_FAKE_user_put_this_here_later', 'someone else\'s value stays');
  secretstore.del('COPILOT_GITHUB_TOKEN');
});

test('item 3: a record from before mirror tracking still drops the provider\'s known mirror', async () => {
  await po.addBearer('copilot', 'ghp_FAKE_legacy');
  const db = I.readDb();
  for (const a of db.accounts) if (a.provider === 'copilot') delete a.mirrors;
  I.writeDb(db);
  po.removeAccount('copilot', 'github-pat');
  assert.equal(secretstore.get('COPILOT_GITHUB_TOKEN'), null);
});

// ---------------------------------------------------------------------------
// Item 4: keychain clean-up is an exact-service allow-list
// ---------------------------------------------------------------------------
test('item 4: only exact Copilot CLI service names are deleted; other apps\' copilot items are spared', { skip: process.platform !== 'darwin' }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'h53kc-'));
  const seen = [];
  const dump = [
    'keychain: "x"\nclass: "genp"\n    "acct"<blob>="copilot-user"\n    "svce"<blob>="github.copilot-chat"\n',
    'keychain: "x"\nclass: "genp"\n    "acct"<blob>="copilot-user"\n    "svce"<blob>="JetBrains Copilot"\n',
    'keychain: "x"\nclass: "genp"\n    "acct"<blob>="me"\n    "svce"<blob>="copilot-cli"\n',
    'keychain: "x"\nclass: "inet"\n    "acct"<blob>="me"\n    "svce"<blob>="copilot-cli"\n',
  ].join('');
  const ex = async (bin, args) => { seen.push(args.join(' ')); return args[0] === 'dump-keychain' ? { ok: true, stdout: dump } : { ok: seen.filter((s) => s.startsWith('delete')).length === 1, stdout: '' }; };
  const r = await I.clearCredentialStore(po.provider('copilot'), { home, execCli: ex });
  const deletes = seen.filter((s) => s.startsWith('delete'));
  assert.ok(deletes.includes('delete-generic-password -s copilot-cli -a me'), deletes);
  assert.ok(!deletes.some((s) => /github\.copilot-chat|JetBrains|copilot-user/.test(s)), 'another app\'s item is never named in a delete: ' + JSON.stringify(deletes));
  assert.deepEqual(r.filter((x) => x.startsWith('keychain:')), ['keychain:copilot-cli/me']);
  // No dump at all: each exact service is tried bare (deletes only that service), never a pattern.
  const seen2 = [];
  await I.clearCredentialStore(po.provider('copilot'), { home, execCli: async (b, a) => { seen2.push(a.join(' ')); return { ok: false, stdout: '' }; } });
  for (const svc of po.provider('copilot').credentialStore.keychainServices) assert.ok(seen2.includes('delete-generic-password -s ' + svc), svc);
  fs.rmSync(home, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Item 5: callback page escaping + state required for error callbacks
// ---------------------------------------------------------------------------
test('item 5: an unterminated <img onerror> in error_description is escaped, not executed', async () => {
  const loop = await oauth.startLoopback({ timeoutMs: 5000, state: 'S1' });
  const payload = '<img src=x onerror=alert(1)';
  const res = await fetch(loop.redirectUri + '?error=access_denied&state=S1&error_description=' + encodeURIComponent(payload));
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.ok(!/<img/i.test(html), 'no raw tag in the page: ' + html.slice(-200));
  assert.ok(/&lt;img src=x onerror=alert\(1\)/.test(html), 'the text is shown escaped');
  const got = await loop.wait();
  assert.equal(got.error, 'access_denied');
  assert.equal(oauth.escapeHtml('<a href="x">&\'`'), '&lt;a href=&quot;x&quot;&gt;&amp;&#39;&#96;');
});

test('item 5: an error callback without the expected state is refused (400) and does not settle the sign-in', async () => {
  const loop = await oauth.startLoopback({ timeoutMs: 400, state: 'S2' });
  assert.equal((await fetch(loop.redirectUri + '?error=access_denied&error_description=nope')).status, 400, 'bare error: refused');
  assert.equal((await fetch(loop.redirectUri + '?error=access_denied&state=other')).status, 400, 'wrong state: refused');
  let settled = false;
  loop.wait().then(() => { settled = true; });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(settled, false, 'a stray local request cannot cancel the sign-in');
  const got = await loop.wait();
  assert.equal(got.error, 'timeout', 'only the timeout ends it');
  const loop2 = await oauth.startLoopback({ timeoutMs: 5000, state: 'S3' });
  assert.equal((await fetch(loop2.redirectUri + '?error=access_denied&state=S3')).status, 200, 'the provider\'s own error (with state) still settles');
  assert.equal((await loop2.wait()).error, 'access_denied');
});

// ---------------------------------------------------------------------------
// Item 6: insecure endpoints / metadata refused at authorize(); status reflects a usable token
// ---------------------------------------------------------------------------
function memoryStore(seed) {
  const db = new Map(Object.entries(seed || {}));
  return { get: (k) => (db.has(k) ? db.get(k) : null), set: (k, v) => { db.set(k, v); return true; }, del: (k) => db.delete(k) };
}
function response(status, body) {
  const text = JSON.stringify(body);
  return { ok: status >= 200 && status < 300, status, headers: new Headers(), text: async () => text, json: async () => JSON.parse(text) };
}
function makeFetch(routes) {
  const calls = [];
  const f = async (url, opts) => { calls.push(String(url)); const h = routes[String(url)]; return h ? h(opts) : response(404, { error: 'not_found' }); };
  f.calls = calls; return f;
}

test('item 6: a plain-http connector is refused before any network or browser work', async () => {
  const f = makeFetch({});
  let opened = 0; const store = memoryStore();
  await assert.rejects(oauth.authorize({ endpointUrl: 'http://mcp.example.dev/mcp', store, fetchImpl: f, openExternal: () => { opened++; } }),
    (e) => e.oauthError === 'insecure_endpoint' && /plain http/.test(e.message));
  assert.equal(f.calls.length, 0); assert.equal(opened, 0);
  assert.match(oauth.describeAuthError(new Error('this connector uses a plain http address; sign-in needs https')), /plain http/);
  // loopback http stays allowed for local development
  const local = makeFetch({});
  await assert.rejects(oauth.authorize({ endpointUrl: 'http://127.0.0.1:9/mcp', store, fetchImpl: local, timeoutMs: 500 }), (e) => e.oauthError !== 'insecure_endpoint');
  assert.ok(local.calls.length > 0, 'discovery ran for the loopback endpoint');
});

test('item 6: an http resource_metadata hint is never fetched', async () => {
  const f = makeFetch({});
  await assert.rejects(oauth.authorize({ endpointUrl: 'https://mcp.example.dev/mcp', store: memoryStore(), fetchImpl: f, resourceMetadataUrl: 'http://attacker.example/.well-known/oauth-protected-resource', timeoutMs: 500 }));
  assert.ok(!f.calls.some((u) => u.startsWith('http://attacker.example')), f.calls);
  assert.ok(f.calls.some((u) => u.startsWith('https://mcp.example.dev/.well-known/oauth-protected-resource')), 'same-origin discovery still ran');
});

test('item 6: metadata whose resource names another server is refused (RFC 9728 3.3)', async () => {
  const f = makeFetch({
    'https://mcp.example.dev/.well-known/oauth-protected-resource/mcp': () => response(200, { resource: 'https://other.example.dev/mcp', authorization_servers: ['https://auth.example.dev'] }),
  });
  let opened = 0;
  await assert.rejects(oauth.authorize({ endpointUrl: 'https://mcp.example.dev/mcp', store: memoryStore(), fetchImpl: f, openExternal: () => { opened++; }, timeoutMs: 500 }),
    (e) => e.oauthError === 'resource_mismatch' && /different resource/.test(e.message));
  assert.equal(opened, 0, 'no browser for metadata that is not ours');
  assert.ok(!f.calls.some((u) => u.startsWith('https://auth.example.dev')), 'the foreign authorization server was never contacted');
  assert.equal(oauth.resourceMatches('https://h.dev/mcp', 'https://h.dev/mcp'), true);
  assert.equal(oauth.resourceMatches('https://h.dev/mcp', 'https://h.dev'), true, 'an origin-level resource covers its paths');
  assert.equal(oauth.resourceMatches('https://h.dev/a/mcp', 'https://h.dev/a'), true);
  assert.equal(oauth.resourceMatches('https://h.dev/mcp', 'https://h.dev/other'), false);
  assert.equal(oauth.resourceMatches('https://h.dev/mcp', 'http://h.dev/mcp'), false);
  assert.equal(oauth.resourceMatches('https://h.dev/mcp', 'https://h.dev:8443/mcp'), false);
});

test('item 6: isUsableRecord says what ensureAccessToken would actually hand out', async () => {
  const live = { access_token: 'a', expires_at: Date.now() + 3600e3 };
  assert.equal(oauth.isUsableRecord('https://mcp.example.dev/mcp', live), true);
  assert.equal(oauth.isUsableRecord('http://mcp.example.dev/mcp', live), false, 'a token for an http endpoint is never sent, so it is not "authorized"');
  assert.equal(oauth.isUsableRecord('http://localhost:3000/mcp', live), true);
  assert.equal(oauth.isUsableRecord('https://mcp.example.dev/mcp', null), false);
  assert.equal(oauth.isUsableRecord('https://mcp.example.dev/mcp', { refresh_token: 'r' }), false, 'no access token');
  assert.equal(oauth.isUsableRecord('https://mcp.example.dev/mcp', { access_token: 'a', expires_at: Date.now() - 1 }), false, 'expired, no refresh');
  assert.equal(oauth.isUsableRecord('https://mcp.example.dev/mcp', { access_token: 'a', expires_at: Date.now() - 1, refresh_token: 'r', token_endpoint: 'https://auth.example.dev/token' }), true, 'expired but refreshable');
  assert.equal(oauth.isUsableRecord('https://mcp.example.dev/mcp', { access_token: 'a', expires_at: Date.now() - 1, refresh_token: 'r', token_endpoint: 'http://auth.example.dev/token' }), false, 'refresh endpoint insecure');
  // the stored http record: the same answer ensureAccessToken gives
  const store = memoryStore({ [oauth.storeKey('http://mcp.example.dev/mcp')]: JSON.stringify(live) });
  assert.equal(await oauth.ensureAccessToken({ endpointUrl: 'http://mcp.example.dev/mcp', store }), null);
  assert.equal(oauth.isUsableRecord('http://mcp.example.dev/mcp', oauth.readRecord('http://mcp.example.dev/mcp', store)), false);
});

// ---------------------------------------------------------------------------
// Item 7: cross-process lock around the secrets read-modify-write
// ---------------------------------------------------------------------------
test('item 7: a writer in another process waits for the lock, and neither write is lost', async () => {
  const L = secretstore._lock;
  secretstore.set('h53:seed', 'seed');
  const { spawn } = require('child_process');
  const ssPath = require.resolve('../electron/secretstore');
  L.acquireLock();
  let childOut = '';
  let child;
  try {
    assert.ok(fs.existsSync(L.LOCK_FILE), 'lock file present while held');
    assert.equal(Number(fs.readFileSync(L.LOCK_FILE, 'utf8')), process.pid);
    child = spawn(process.execPath, ['-e', 'const s=require(process.argv[1]); s.set("h53:B","two"); process.stdout.write("wrote:"+s.get("h53:B"))', ssPath], { env: { ...process.env }, stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { childOut += d; });
    child.stderr.on('data', (d) => { childOut += d; });
    const exited = new Promise((r) => child.on('exit', r));
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(secretstore.get('h53:B'), null, 'the other process is still waiting on the lock');
    secretstore.set('h53:A', 'one'); // re-entrant in this process
    assert.equal(secretstore.get('h53:A'), 'one');
    L.releaseLock();
    assert.equal(await exited, 0, childOut);
  } finally { try { L.releaseLock(); } catch (_) {} }
  assert.match(childOut, /wrote:two/);
  assert.equal(secretstore.get('h53:A'), 'one', 'our write survived the other process\'s save');
  assert.equal(secretstore.get('h53:B'), 'two', 'the other process\'s write survived ours');
  assert.equal(secretstore.get('h53:seed'), 'seed');
  assert.equal(fs.existsSync(L.LOCK_FILE), false, 'lock released');
  for (const k of ['h53:seed', 'h53:A', 'h53:B']) secretstore.del(k);
});

test('item 7: a lock left by a dead process is taken over; a live foreign lock is waited for then refused', () => {
  const L = secretstore._lock;
  fs.mkdirSync(path.dirname(L.LOCK_FILE), { recursive: true });
  fs.writeFileSync(L.LOCK_FILE, '999999');
  const t0 = Date.now();
  assert.equal(secretstore.set('h53:C', 'three'), true, 'a stale lock (pid gone) does not block the write');
  assert.ok(Date.now() - t0 < 1500);
  assert.equal(fs.existsSync(L.LOCK_FILE), false);
  // a lock that looks alive (our own pid, fresh): acquire waits out the budget, then refuses without touching the file
  fs.writeFileSync(L.LOCK_FILE, String(process.pid));
  assert.throws(() => L.acquireLock(150), (e) => e.code === 'SECRETS_LOCKED');
  assert.equal(fs.readFileSync(L.LOCK_FILE, 'utf8'), String(process.pid), 'a live lock is never removed');
  fs.unlinkSync(L.LOCK_FILE);
  // an old lock (past the stale age) is taken over even if its pid cannot be checked
  fs.writeFileSync(L.LOCK_FILE, 'garbage');
  const old = new Date(Date.now() - L.LOCK_STALE_MS - 1000);
  fs.utimesSync(L.LOCK_FILE, old, old);
  assert.equal(secretstore.del('h53:C'), true);
  assert.equal(fs.existsSync(L.LOCK_FILE), false);
  // withLock is re-entrant and always releases
  L.withLock(() => L.withLock(() => assert.ok(fs.existsSync(L.LOCK_FILE))));
  assert.equal(fs.existsSync(L.LOCK_FILE), false);
  assert.throws(() => L.withLock(() => { throw new Error('inner'); }), /inner/);
  assert.equal(fs.existsSync(L.LOCK_FILE), false, 'released after a throw');
});

// ---------------------------------------------------------------------------
// Item 9: status() tells the truth about the key beside the data
// ---------------------------------------------------------------------------
test('item 9: status reports encrypted:false and weak:true while the key is a file beside the data', () => {
  const s = secretstore.status();
  assert.equal(s.keyProtection, 'file-0600');
  assert.equal(s.weak, true);
  assert.equal(s.encrypted, false, 'the header\'s promise: a degraded store says so');
  assert.equal(s.atRest, 'aes-256-gcm', 'the values are still ciphered on disk');
  assert.equal(s.backend, 'aes-256-gcm-fallback');
  const dp = path.join(path.dirname(s.file), 'master.key.dpapi');
  fs.writeFileSync(dp, 'x');
  try {
    const s2 = secretstore.status();
    assert.equal(s2.keyProtection, 'windows-dpapi');
    assert.equal(s2.weak, false);
    assert.equal(s2.encrypted, true);
  } finally { fs.unlinkSync(dp); }
});
