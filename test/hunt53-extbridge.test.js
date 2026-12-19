'use strict';
require('./helpers/seal-home');
// Hunt 53: the Browser Bot bridge (electron/extbridge.js, electron/tools/browser-executors.js, resources/akron-browser-bot).
//  1. The extension connected to whatever answered on 127.0.0.1:8766 and the desktop trusted a (forgeable) Origin
//     header. Now both sides prove the per-install secret: ext_hello (nonce) -> ext_hello_challenge (desktop proof)
//     -> ext_auth (extension proof) -> ext_hello_ack; nothing is acted on before that.
//  2. POST /v1/ext/tool and GET /v1/ext/tabs took any loopback caller and skipped the tool guards. Now they need
//     Authorization: Bearer <secret> and run the same preflight as the ext_browser tool.
//  3. A bridge command with no tabId acted on the person's active tab. Now: the bot's own tabs, else a new tab.
//  4. "Read-only" scripts that read cookies / storage / password fields ran without approval; file: was not restricted.
//  5. A socket close left its pending commands hanging for 35 s; stop() cleared them without settling.
//  6. No maxPayload, no client caps, unauthenticated sockets stayed forever.
//  7. A nested browser_batch reached the extension whole (inner navigate + pay click unchecked).
//  8. sidepanel_* skipped the preflight; history went to any loopback caller.
//  9. The page could forge the console/network replies the model reads (window.postMessage).
// 10. read_page (filter "all") listed hidden inputs with their values (CSRF/session tokens).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { pathToFileURL } = require('url');
const { EventEmitter } = require('node:events');
const bridge = require('../electron/extbridge');
const bx = require('../electron/tools/browser-executors');
const v2 = require('../electron/browser-bot-v2');

const ROOT = path.join(__dirname, '..');
const EXT = path.join(ROOT, 'resources', 'akron-browser-bot');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const { state, attachSocket, sendExtensionRequest, serverProof, clientProof, MAX_BRIDGE_CLIENTS, MAX_UNAUTH_CLIENTS, MAX_PAYLOAD_BYTES, DISCONNECTED_MESSAGE, BRIDGE_KEY_FILE } = bridge._internal;
const realId = () => [...bridge._internal.shippedExtensionIds()][0];

function fakeSocket() {
  const ws = new EventEmitter();
  ws.readyState = 1; ws.sent = []; ws.closedWith = null;
  ws.send = (m) => { ws.sent.push(JSON.parse(m)); };
  ws.close = (code) => { ws.closedWith = code; ws.readyState = 3; ws.emit('close'); };
  return ws;
}
const reset = () => { for (const c of [...state.clients]) { try { c.close(); } catch (_) {} } state.clients.clear(); state.activeSocket = null; state.pending.clear(); state.authTimeoutMs = 0; };
const msg = (ws, o) => ws.emit('message', JSON.stringify(o));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function request(port, { method = 'GET', path: p = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const h = { ...headers };
    if (body) h['Content-Type'] = 'application/json';
    const req = http.request({ host: '127.0.0.1', port, method, path: p, headers: h }, (res) => {
      let raw = '';
      res.on('data', (c) => { raw += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: raw }));
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
  });
}

/* ---------------- bug 1: desktop side ---------------- */
test('bug 1: a forged pinned Origin is not trusted; a hello without secret or nonce is closed', () => {
  reset();
  const forged = fakeSocket();
  attachSocket(forged, { headers: { origin: 'chrome-extension://' + realId() }, url: '/' });
  assert.ok(state.clients.has(forged), 'may connect');
  assert.equal(state.activeSocket, null, 'but is not the Browser Bot yet');
  msg(forged, { type: 'ext_hello', version: '9.9.9', product: 'Akron Browser Bot' });
  assert.equal(forged.closedWith, 1008);
  assert.equal(state.activeSocket, null);
});

test('bug 1: challenge-response: the desktop proves the key first, the right ext_auth makes the peer active, a wrong one is closed', () => {
  reset();
  const ws = fakeSocket();
  attachSocket(ws, { headers: { origin: 'chrome-extension://' + realId() }, url: '/' });
  const nonce = crypto.randomBytes(24).toString('base64url');
  msg(ws, { type: 'ext_hello', version: '1.6.19', nonce });
  assert.equal(ws.sent.length, 1);
  const ch = ws.sent[0];
  assert.equal(ch.type, 'ext_hello_challenge');
  assert.match(ch.nonce, /^[A-Za-z0-9_-]{16,128}$/);
  assert.equal(ch.proof, serverProof(nonce, ch.nonce), 'HMAC(secret, server label + both nonces)');
  assert.equal(state.activeSocket, null, 'not active before ext_auth');
  // Commands from an unauthenticated peer are ignored.
  const before = state.extensionVersion;
  msg(ws, { type: 'ext_status_result', version: '0.0.1' });
  assert.equal(state.extensionVersion, before);
  // Wrong proof: closed.
  const bad = fakeSocket();
  attachSocket(bad, { headers: {}, url: '/' });
  msg(bad, { type: 'ext_hello', version: '1.6.19', nonce });
  msg(bad, { type: 'ext_auth', proof: 'f'.repeat(64) });
  assert.equal(bad.closedWith, 1008);
  assert.equal(state.activeSocket, null);
  // Right proof: active, acknowledged.
  msg(ws, { type: 'ext_auth', proof: clientProof(ch.nonce, nonce) });
  assert.equal(state.activeSocket, ws);
  assert.equal(ws.__akronTrusted, true);
  assert.equal(ws.sent[1].type, 'ext_hello_ack');
  assert.equal(ws.sent[1].ok, true);
  assert.equal(state.extensionVersion, '1.6.19');
  // A replayed ext_auth on a fresh socket (no challenge) is refused.
  const replay = fakeSocket();
  attachSocket(replay, { headers: {}, url: '/' });
  msg(replay, { type: 'ext_auth', proof: clientProof(ch.nonce, nonce) });
  assert.equal(replay.closedWith, 1008);
  reset();
});

test('bug 1: a local client with the secret (token / header / Bearer) is still trusted at once', () => {
  reset();
  const s = bridge.bridgeSecret();
  const a = fakeSocket();
  attachSocket(a, { headers: { authorization: 'Bearer ' + s }, url: '/' });
  assert.equal(state.activeSocket, a);
  reset();
});

test('bug 1: an older Browser Bot that cannot authenticate is asked to reload before it is closed', () => {
  reset();
  state.reloadAttemptedForVersion = '';
  const old = fakeSocket();
  attachSocket(old, { headers: { origin: 'chrome-extension://' + realId() }, url: '/' });
  msg(old, { type: 'ext_hello', product: 'Akron Browser Bot', version: '1.6.17' });
  assert.ok(old.sent.some((m) => m.type === 'ext_reload'), JSON.stringify(old.sent));
  assert.equal(old.closedWith, 1008);
  reset();
});

test('bug 1: the desktop writes bridge-key.json (0600) into the extension folder it maintains', () => {
  const files = bridge.provisionBridgeKey();
  assert.ok(files.length >= 1, 'at least the standalone folder');
  for (const f of files) {
    assert.equal(path.basename(f), BRIDGE_KEY_FILE);
    const data = JSON.parse(fs.readFileSync(f, 'utf8'));
    assert.equal(data.bridgeKey, bridge.bridgeSecret());
    if (process.platform !== 'win32') assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    assert.ok(fs.existsSync(path.join(path.dirname(f), 'manifest.json')));
  }
  // Never into the bundled source folder.
  assert.equal(fs.existsSync(path.join(EXT, BRIDGE_KEY_FILE)), false);
});

/* ---------------- bug 1: extension side ---------------- */
test('bug 1: shared/bridge.js computes the same proofs, acts on nothing before the ack and never sends the key', async () => {
  const lib = await import(pathToFileURL(path.join(EXT, 'shared', 'bridge.js')).href);
  const key = crypto.randomBytes(32).toString('hex');
  const hmac = (label, a, b) => crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(`${label}\n${a}\n${b}`).digest('hex');
  const auth = lib.createBridgeAuth({ getKey: async () => key, version: '1.6.19' });
  const hello = auth.hello();
  assert.equal(hello.type, 'ext_hello');
  assert.match(hello.nonce, /^[A-Za-z0-9_-]{16,128}$/);
  assert.equal(JSON.stringify(hello).includes(key), false, 'the key is never sent');
  assert.equal(auth.isAuthenticated(), false);
  // A command before authentication is not handled by the authenticator (the worker drops it).
  assert.equal(await auth.handle({ type: 'ext_tool', tool: 'execute_javascript' }), null);
  // A fake desktop (wrong proof) is rejected.
  const sn = crypto.randomBytes(24).toString('base64url');
  const fake = lib.createBridgeAuth({ getKey: async () => key });
  const r1 = await fake.handle({ type: 'ext_hello_challenge', nonce: sn, proof: 'ab'.repeat(32) });
  assert.match(r1.reject, /did not prove/);
  // The real desktop: proof checks out, the mirror proof goes back, the ack authenticates.
  const r2 = await auth.handle({ type: 'ext_hello_challenge', nonce: sn, proof: hmac('akron-bridge-server', hello.nonce, sn) });
  assert.equal(r2.send.proof, hmac('akron-bridge-client', sn, hello.nonce));
  assert.equal(auth.isAuthenticated(), false, 'not before the ack');
  const r3 = await auth.handle({ type: 'ext_hello_ack', ok: true, active: true });
  assert.equal(r3.authenticated, true);
  assert.equal(auth.isAuthenticated(), true);
  // No key stored: refuses rather than trusting the port.
  const none = lib.createBridgeAuth({ getKey: async () => '' });
  assert.match((await none.handle({ type: 'ext_hello_challenge', nonce: sn, proof: 'ab'.repeat(32) })).reject, /no bridge key/);
  // An ack without a challenge never authenticates.
  const early = lib.createBridgeAuth({ getKey: async () => key });
  assert.match((await early.handle({ type: 'ext_hello_ack', ok: true })).reject, /before challenge/);
  assert.equal(early.isAuthenticated(), false);
  // Parity with the desktop's own HMAC.
  assert.equal(await lib.serverProof(bridge.bridgeSecret(), 'a'.repeat(20), 'b'.repeat(20)), serverProof('a'.repeat(20), 'b'.repeat(20)));
});

test('bug 1 (shape): the service worker gates every bridge command and the model list on the handshake', () => {
  const sw = read('resources/akron-browser-bot/background/service-worker.js');
  assert.match(sw, /createBridgeAuth\(\{ getKey: loadBridgeKey/);
  assert.match(sw, /socket\.send\(JSON\.stringify\(auth\.hello\(\)\)\)/);
  assert.doesNotMatch(sw, /type:\s*"ext_hello",\s*product/, 'the old hello (no nonce) is gone');
  const onOpen = sw.slice(sw.indexOf('onOpen: (socket) => {'), sw.indexOf('onMessage: handleBridgeMessage'));
  assert.doesNotMatch(onOpen, /token|bridgeKey|loadBridgeKey\(\)/, 'the key never travels in a message');
  assert.match(sw, /if \(!auth\.isAuthenticated\(\)\) \{/);
  assert.match(sw, /if \(!auth\) return;/);
  assert.match(sw, /chrome\.runtime\.getURL\(BRIDGE_KEY_FILE\)/);
  assert.match(sw, /if \(!bridgeAuthenticated\) return \{ synced: false, unauthenticated: true \}/);
  assert.match(sw, /onClose: \(\) => \{\s*bridgeAuthenticated = false;/);
  // The gate sits before ext_reload, ext_status, ext_sidepanel and ext_tool.
  const gate = sw.indexOf('if (!auth.isAuthenticated()) {');
  for (const t of ['"ext_reload"', '"ext_status"', '"ext_sidepanel"', '"ext_tool"']) assert.ok(sw.indexOf(`message?.type === ${t}`) > gate, t);
  const opts = read('resources/akron-browser-bot/options/options.js');
  assert.match(opts, /autobot_bridge_key/);
  assert.match(read('resources/akron-browser-bot/options/options.html'), /id="s-bridge-key"/);
});

/* ---------------- bug 2 ---------------- */
test('bug 2: /v1/ext/tool and /v1/ext/tabs need the bridge secret; with it the tool runs through the preflight', async () => {
  reset();
  const started = await bridge.start({ port: 0 });
  assert.ok(started && started.ok, JSON.stringify(started));
  const port = started.port;
  const auth = { Authorization: 'Bearer ' + bridge.bridgeSecret() };
  const origPre = bx.extBrowserPreflight;
  const origBatch = bx.runExtBatch;
  try {
    const r1 = await request(port, { method: 'POST', path: '/v1/ext/tool', body: { action: 'execute_javascript', code: 'document.cookie' } });
    assert.equal(r1.status, 401, 'no secret: refused');
    const r2 = await request(port, { path: '/v1/ext/tabs' });
    assert.equal(r2.status, 401);
    const r3 = await request(port, { path: '/v1/ext/tabs', headers: { Authorization: 'Bearer ' + 'f'.repeat(64) } });
    assert.equal(r3.status, 401, 'a wrong secret is refused');
    const r4 = await request(port, { path: '/v1/ext/tabs', headers: auth });
    assert.equal(r4.status, 200, r4.body);
    assert.equal(JSON.parse(r4.body).ok, true);
    // Authenticated: the same preflight as the ext_browser tool runs, and a refusal is a 403 (nobody can answer a card here).
    const calls = [];
    bx.extBrowserPreflight = async (action, args, tabId, execCtx) => { calls.push({ action, args, execCtx }); return 'BLOCKED: test gate'; };
    const r5 = await request(port, { method: 'POST', path: '/v1/ext/tool', headers: auth, body: { action: 'click', selector: '#pay', tabId: 7 } });
    assert.equal(r5.status, 403, r5.body);
    assert.match(JSON.parse(r5.body).error, /BLOCKED: test gate/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].action, 'click');
    assert.equal(calls[0].args.selector, '#pay');
    assert.equal(calls[0].execCtx.interactive, false, 'fail closed: no user to ask');
    // A batch goes step by step through runExtBatch.
    bx.runExtBatch = async (args) => ({ results: [], blocked: `Step 1 (${args.actions[0].name}) was not run. test` });
    const r6 = await request(port, { method: 'POST', path: '/v1/ext/tool', headers: auth, body: { action: 'browser_batch', args: { actions: [{ name: 'navigate', args: { url: 'https://shop.example.test/checkout' } }, { name: 'click', args: { selector: '#pay' } }] } } });
    assert.equal(r6.status, 403);
    assert.match(JSON.parse(r6.body).error, /Step 1 \(navigate\)/);
    // Health stays open (the extension probes it before connecting).
    assert.equal((await request(port, { path: '/v1/health' })).status, 200);
    // maxPayload (bug 6) on the live server.
    assert.equal(state.wss.options.maxPayload, MAX_PAYLOAD_BYTES);
    assert.equal(MAX_PAYLOAD_BYTES, 8 * 1024 * 1024);
  } finally {
    bx.extBrowserPreflight = origPre;
    bx.runExtBatch = origBatch;
    await bridge.stop();
  }
});

/* ---------------- bug 5 ---------------- */
test('bug 5: a socket close rejects its pending commands at once; stop() settles the rest', async () => {
  reset();
  const s = bridge.bridgeSecret();
  const a = fakeSocket();
  attachSocket(a, { headers: {}, url: '/?token=' + s });
  assert.equal(state.activeSocket, a);
  const p1 = sendExtensionRequest({ type: 'ext_tool', tool: 'read_page' }, 60000);
  const id1 = a.sent[0].request_id;
  assert.ok(state.pending.has(id1));
  const t0 = Date.now();
  a.close();
  await assert.rejects(p1, new RegExp(DISCONNECTED_MESSAGE));
  assert.ok(Date.now() - t0 < 1000, 'no 35 s wait');
  assert.equal(state.pending.size, 0);
  // Another socket's pending request is untouched by a different socket closing.
  const b = fakeSocket(); const c = fakeSocket();
  attachSocket(b, { headers: {}, url: '/?token=' + s });
  attachSocket(c, { headers: { origin: 'moz-extension://two' }, url: '/?token=' + s });
  state.activeSocket = b;
  const p2 = sendExtensionRequest({ type: 'ext_status' }, 60000);
  c.close();
  assert.equal(state.pending.size, 1, 'b still waits');
  await bridge.stop();
  await assert.rejects(p2, new RegExp(DISCONNECTED_MESSAGE));
  assert.equal(state.pending.size, 0);
  reset();
});

/* ---------------- bug 6 ---------------- */
test('bug 6: caps on handshaking and total sockets; an unauthenticated socket is closed after the auth timeout', async () => {
  reset();
  const s = bridge.bridgeSecret();
  const unauth = [];
  for (let i = 0; i < MAX_UNAUTH_CLIENTS; i++) { const w = fakeSocket(); attachSocket(w, { headers: {}, url: '/' }); unauth.push(w); }
  assert.ok(unauth.every((w) => w.closedWith === null));
  const extra = fakeSocket();
  attachSocket(extra, { headers: {}, url: '/' });
  assert.equal(extra.closedWith, 1013, 'one handshaking socket too many');
  assert.equal(state.clients.has(extra), false);
  const trustedOk = fakeSocket();
  attachSocket(trustedOk, { headers: {}, url: '/?token=' + s });
  assert.equal(trustedOk.closedWith, null, 'a trusted socket is not held back by the handshake cap');
  while (state.clients.size < MAX_BRIDGE_CLIENTS) { const w = fakeSocket(); attachSocket(w, { headers: {}, url: '/?token=' + s }); }
  const over = fakeSocket();
  attachSocket(over, { headers: {}, url: '/?token=' + s });
  assert.equal(over.closedWith, 1013, 'total cap');
  reset();
  state.authTimeoutMs = 40;
  const slow = fakeSocket();
  attachSocket(slow, { headers: {}, url: '/' });
  await sleep(120);
  assert.equal(slow.closedWith, 1008, 'closed without authenticating');
  assert.equal(state.clients.has(slow), false);
  const quick = fakeSocket();
  attachSocket(quick, { headers: {}, url: '/' });
  msg(quick, { type: 'ext_hello', version: '1.0.0', token: s });
  await sleep(120);
  assert.equal(quick.closedWith, null, 'authenticated in time: stays');
  reset();
});

/* ---------------- bug 3 (shape) ---------------- */
test('bug 3 (shape): no tabId means the bot\'s own tab or a new one, never the person\'s active tab; switch/close only own tabs', () => {
  const sw = read('resources/akron-browser-bot/background/service-worker.js');
  const pick = sw.slice(sw.indexOf('async function pickDefaultWebTabId'), sw.indexOf('async function bridgeTargetTabId'));
  assert.doesNotMatch(pick, /lastFocusedWindow|active: true|t\.active/, 'the active tab is never a default');
  assert.match(pick, /bridgeTaskTabIds/);
  const target = sw.slice(sw.indexOf('async function bridgeTargetTabId'), sw.indexOf('function createBridgePort'));
  assert.match(target, /chrome\.tabs\.create\(\{ url: "about:blank", active: false \}\)/);
  assert.match(target, /bridgeTaskTabIds\.add\(tab\.id\)/);
  assert.match(sw, /tabId = await bridgeTargetTabId\(null\)/, 'ext_tool uses it');
  assert.equal((sw.match(/await bridgeTargetTabId\(\)/g) || []).length, 2, 'sidepanel_open and sidepanel_send');
  // sidepanel_history only reads: it never opens a tab to do so.
  const hist = sw.slice(sw.indexOf('if (action === "sidepanel_history")'), sw.indexOf('if (action === "sidepanel_stop")'));
  assert.match(hist, /await pickDefaultWebTabId\(\)/);
  assert.doesNotMatch(hist, /bridgeTargetTabId/);
  // A tab the desktop names is tracked as "given" before the tool runs (so close_tab/switch_tab on it keep working).
  assert.match(sw, /if \(Number\.isInteger\(tabId\)\) bridgeTaskTabIds\.add\(tabId\);/);
});

/* ---------------- bug 4 ---------------- */
test('bug 4: scripts that touch cookies, storage or credential fields always ask; field values are never "read-only"; file: is restricted', async () => {
  const YES = async () => `Q\n\n{"answers":{"script":"${bx.RUN_APPROVE}"}}`;
  const NO = async () => 'Q\n\n{"answers":{"script":"No, do not run it"}}';
  const counter = (fn) => { const f = async (q) => { f.n++; return fn(q); }; f.n = 0; return f; };
  for (const code of ['document.cookie', 'localStorage.getItem("sid")', 'sessionStorage.length', 'indexedDB.databases()',
    'navigator.credentials.get({password:true})', 'document.querySelector("input[type=password]").value', 'document.querySelector("#pwd").value',
    'document.querySelector("[autocomplete=cc-number]").value']) {
    assert.equal(bx.jsSensitivity(code), 'secret', code);
  }
  assert.equal(bx.jsSensitivity('document.querySelector("#card").value'), 'fields');
  assert.equal(bx.jsSensitivity('new FormData(document.forms[0])'), 'fields');
  assert.equal(bx.jsSensitivity('document.title'), null);
  assert.equal(bx.jsSensitivity('Array.from(document.querySelectorAll("input")).map(i => i.name).join(",")'), null);
  const plain = { url: 'https://plain.example.test/page', title: 'Plain', text: 'Hello', hasCardField: false, found: false, labels: [], submitLike: false, focusOnly: false, tag: 'BODY' };
  const checkout = { ...plain, url: 'https://shop.example.test/checkout', title: 'Checkout', text: 'Card number', hasCardField: true };
  const io = (p) => ({ callTool: async (t) => (t === 'list_tabs' ? { tabs: [{ id: 1, active: true, url: p.url, title: p.title }] } : p) });
  // A cookie read on an ordinary page: asks; declined -> blocked; nobody to ask -> blocked; approved -> runs.
  let ask = counter(NO);
  let r = await bx.extBrowserPreflight('execute_javascript', { code: 'document.cookie' }, 1, { askUser: ask }, io(plain));
  assert.match(String(r), /BLOCKED: the page script was not run.*cookies, web storage/);
  assert.equal(ask.n, 1);
  r = await bx.extBrowserPreflight('execute_javascript', { code: 'document.cookie' }, 1, {}, io(plain));
  assert.match(String(r), /BLOCKED/);
  ask = counter(YES);
  r = await bx.extBrowserPreflight('execute_javascript', { code: 'localStorage.getItem("token")' }, 1, { askUser: ask }, io(plain));
  assert.equal(r, null);
  assert.equal(ask.n, 1);
  // A password field's .value is never a free read, even outside checkout.
  ask = counter(NO);
  r = await bx.extBrowserPreflight('execute_javascript', { code: 'document.querySelector("input[type=password]").value' }, 1, { askUser: ask }, io(plain));
  assert.match(String(r), /BLOCKED/);
  assert.equal(ask.n, 1);
  // A card field's .value on a checkout page is no longer "read-only": it asks (pay card); a title read still does not.
  const payNo = counter(async () => 'Q\n\n{"answers":{"pay":"No, do not pay"}}');
  r = await bx.extBrowserPreflight('execute_javascript', { code: 'document.querySelector("#card").value' }, 1, { askUser: payNo }, io(checkout));
  assert.match(String(r), /BLOCKED/);
  assert.equal(payNo.n, 1);
  const none = counter(NO);
  assert.equal(await bx.extBrowserPreflight('execute_javascript', { code: 'document.title' }, 1, { askUser: none }, io(checkout)), null);
  assert.equal(none.n, 0);
  // Off a checkout page a plain field read proceeds without a card.
  assert.equal(await bx.extBrowserPreflight('execute_javascript', { code: 'document.querySelector("#q").value' }, 1, { askUser: none }, io(plain)), null);
  assert.equal(none.n, 0);
  // The in-app pane (checkoutGuard) applies the same rule.
  const inApp = counter(NO);
  r = await bx.checkoutGuard('js', { code: 'document.cookie' }, { askUser: inApp }, { executeJS: async () => ({ ok: true, result: plain }), getURL: () => plain.url, getTitle: () => plain.title });
  assert.match(String(r), /BLOCKED/);
  assert.equal(inApp.n, 1);
  // Restricted schemes in the extension.
  const tools = read('resources/akron-browser-bot/background/tools.js');
  const m = /const RESTRICTED = (\/[^\n]+\/i);/.exec(tools);
  assert.ok(m, 'RESTRICTED found');
  const re = eval(m[1]); // eslint-disable-line no-eval
  for (const u of ['file:///Users/x/tax.html', 'chrome-extension://abc/x.html', 'about:blank', 'data:text/html,hi', 'chrome://settings']) assert.ok(re.test(u), u);
  assert.equal(re.test('https://example.test/'), false);
  assert.match(read('resources/akron-browser-bot/background/service-worker.js'), /chrome-extension\|moz-extension\|file\|data\|blob\|javascript\):\/i/);
});

/* ---------------- bug 7 ---------------- */
test('bug 7: a nested browser_batch is refused; flat steps keep being checked one at a time', async () => {
  const sent = [];
  const callTool = async (t, a) => { sent.push(t); return { ok: true, url: 'https://plain.example.test/', title: 'x', hasCardField: false, found: false, tabs: [] }; };
  const r = await bx.runExtBatch({ actions: [
    { name: 'navigate', args: { url: 'https://shop.example.test/checkout' } },
    { name: 'browser_batch', args: { actions: [{ name: 'navigate', args: { url: 'https://shop.example.test/pay' } }, { name: 'click', args: { selector: '#pay' } }] } },
    { name: 'click', args: { selector: '#after' } },
  ] }, 3, { askUser: async () => 'no' }, { callTool });
  assert.match(r.blocked, /Step 2 \(browser_batch\) was not run\. Nested batches are not allowed/);
  assert.equal(r.results.length, 1, 'the first step ran, nothing after the refusal');
  assert.deepEqual(sent.filter((t) => t !== 'execute_javascript' && t !== 'list_tabs'), ['navigate']);
  // The desktop tool path still sends batches through runExtBatch (per-step preflight), never as one message.
  assert.match(read('electron/tools.js'), /bx\.runExtBatch\(mergedArgs, tabId, askCtx/);
});

/* ---------------- bug 8 ---------------- */
test('bug 8: sidepanel_send / sidepanel_open go through the preflight (checkout gate, vault prompt); history needs auth', async () => {
  v2.forgetVaultFilled(); bx.forgetPages();
  const plain = { url: 'https://plain.example.test/page', title: 'Plain', text: 'Hello', hasCardField: false, found: false, labels: [], submitLike: false, focusOnly: false, tag: 'BODY' };
  const checkout = { ...plain, url: 'https://shop.example.test/checkout', title: 'Checkout', text: 'Card number', hasCardField: true };
  const io = (p) => ({ callTool: async (t) => (t === 'list_tabs' ? { tabs: [{ id: 1, active: true, url: p.url, title: p.title }] } : p) });
  // On a payment page starting a task asks; without a user it is refused.
  let r = await bx.extBrowserPreflight('sidepanel_send', { prompt: 'buy it now' }, 1, {}, io(checkout));
  assert.match(String(r), /BLOCKED: .*start a side-panel task.*checkout page/);
  r = await bx.extBrowserPreflight('sidepanel_open', {}, 1, {}, io(checkout));
  assert.match(String(r), /BLOCKED/);
  // On an ordinary page it proceeds.
  assert.equal(await bx.extBrowserPreflight('sidepanel_send', { prompt: 'summarize this page' }, 1, {}, io(plain)), null);
  // A prompt that carries a vault value out is refused.
  const SECRET = 'Pw' + crypto.randomBytes(6).toString('hex') + '!x';
  v2.rememberVaultFilled('ext', 'https://login.example.test', SECRET);
  r = await bx.extBrowserPreflight('sidepanel_send', { prompt: `log in with ${SECRET}` }, 1, {}, io(plain));
  assert.match(String(r), /Blocked: the side-panel prompt contains a value the vault filled/);
  v2.forgetVaultFilled();
  // History goes to an authenticated caller only: the HTTP route refuses without the secret (bug 2 test) and the
  // extension answers ext_tool only after the handshake (bug 1 shape test).
  const sw = read('resources/akron-browser-bot/background/service-worker.js');
  assert.ok(sw.indexOf('if (!auth.isAuthenticated()) {') < sw.indexOf('message.tool.startsWith("sidepanel_")'));
});

/* ---------------- bug 9 (shape) ---------------- */
test('bug 9 (shape): console/network replies travel over a MessageChannel the page never holds, not window.postMessage', () => {
  const overlay = read('resources/akron-browser-bot/content/agent-overlay.js');
  const hooks = read('resources/akron-browser-bot/content/page-hooks.js');
  assert.doesNotMatch(overlay, /window\.postMessage\(\{ __autobot_request/, 'requests no longer go to the page');
  assert.doesNotMatch(overlay, /d\.__autobot_reply\b[^\n]*\n[^\n]*e\.source/, 'no window-level reply listener');
  assert.match(overlay, /new MessageChannel\(\)/);
  assert.match(overlay, /window\.postMessage\(\{ __autobot_port_offer: 1 \}, "\*", \[channel\.port2\]\)/);
  assert.match(overlay, /port\.postMessage\(\{ __autobot_request: kind, __autobot_reqid: reqid \}\)/);
  assert.doesNotMatch(hooks, /window\.postMessage\(\{ __autobot_reply/, 'replies never go through the window');
  assert.match(hooks, /__autobot_port_offer/);
  assert.match(hooks, /stopNow\.call\(e\)/, 'the offer is stopped before any page listener');
  assert.match(hooks, /const portPost = MessagePort\.prototype\.postMessage;/, 'captured at document_start');
  assert.match(hooks, /portPost\.call\(port, \{ __autobot_reply: d\.__autobot_reqid, payload \}\)/);
  const manifest = JSON.parse(read('resources/akron-browser-bot/manifest.json'));
  const hooksEntry = manifest.content_scripts.find((c) => c.js.includes('content/page-hooks.js'));
  assert.equal(hooksEntry.run_at, 'document_start');
  assert.equal(hooksEntry.world, 'MAIN');
  // Installed copies reload to the fixed version.
  const [a, b, c] = manifest.version.split('.').map(Number);
  assert.ok(a > 1 || b > 6 || c >= 19, manifest.version);
});

/* ---------------- bug 10 (shape) ---------------- */
test('bug 10 (shape): hidden inputs never show their value in read_page', () => {
  const overlay = read('resources/akron-browser-bot/content/agent-overlay.js');
  assert.match(overlay, /else if \(inputType === "hidden"\) \{\s*if \(el\.value\) bits\.push\('value="\[hidden\]"'\);/);
  const snap = overlay.slice(overlay.indexOf('if (tag === "input") {'), overlay.indexOf('if (tag === "select") {'));
  assert.ok(snap.indexOf('inputType === "hidden"') < snap.indexOf('bits.push(`value=${JSON.stringify(String(el.value)'), 'the hidden check comes before the plain value');
});
