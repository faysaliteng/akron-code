'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 111 (item 92 F2, 5 Dec 2026): with two Akron copies on one Mac, the second one could not bind
// the free-model router's port 3001, probed it, got 401 "invalid router token" (the router belongs to
// the first copy and wants its token) and still counted it as a shared router, so every "auto (free)"
// turn of the second copy was refused. Now it shares only when its own token works there; otherwise it
// starts its own router on the next free port and every local-router call goes there.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function freshUrlModule() {
  delete require.cache[require.resolve('../electron/local-router-url')];
  return require('../electron/local-router-url');
}

test('routeLocal leaves every URL alone until this copy\'s router has moved', () => {
  const r = freshUrlModule();
  assert.strictEqual(r.localRouterBase(), 'http://127.0.0.1:3001/v1');
  assert.strictEqual(r.routeLocal('http://127.0.0.1:3001/v1/chat/completions'), 'http://127.0.0.1:3001/v1/chat/completions');
  assert.strictEqual(r.routeLocal('http://localhost:3001/v1/'), 'http://localhost:3001/v1/');
});

test('once moved, calls to the default local router (127.0.0.1 or localhost :3001) go to this copy\'s router; others do not', () => {
  const r = freshUrlModule();
  r.setLocalRouterBase('http://127.0.0.1:3002/v1');
  assert.strictEqual(r.localRouterBase(), 'http://127.0.0.1:3002/v1');
  assert.strictEqual(r.routeLocal('http://127.0.0.1:3001/v1/chat/completions'), 'http://127.0.0.1:3002/v1/chat/completions');
  assert.strictEqual(r.routeLocal('http://localhost:3001/v1/'), 'http://127.0.0.1:3002/v1/');
  assert.strictEqual(r.routeLocal('http://LOCALHOST:3001'), 'http://127.0.0.1:3002');
  for (const other of ['http://127.0.0.1:31415/v1/chat/completions', 'http://127.0.0.1:30011/v1', 'https://api.openai.com/v1/chat/completions', 'http://localhost:11434/v1/']) {
    assert.strictEqual(r.routeLocal(other), other, other);
  }
  r.setLocalRouterBase('');
  assert.strictEqual(r.routeLocal('http://127.0.0.1:3001/v1'), 'http://127.0.0.1:3001/v1', 'back on 3001: nothing rewritten');
});

test('a 401 or 403 from the router on 3001 means another copy owns it; 200 means it can be shared', () => {
  const r = freshUrlModule();
  assert.strictEqual(r.belongsToAnotherCopy(401), true);
  assert.strictEqual(r.belongsToAnotherCopy(403), true);
  assert.strictEqual(r.belongsToAnotherCopy(200), false);
  assert.strictEqual(r.belongsToAnotherCopy(404), false);
});

test('a token probe reads the router\'s answer: invalid JSON = our token works; 401/403 or "no model" = start our own', () => {
  const r = freshUrlModule();
  assert.strictEqual(r.probeVerdict(400, '{"error":{"message":"invalid JSON body"}}'), 'share');
  assert.strictEqual(r.probeVerdict(401, '{"error":{"message":"invalid router token"}}'), 'own');
  assert.strictEqual(r.probeVerdict(403, ''), 'own');
  assert.strictEqual(r.probeVerdict(400, 'no AI model is connected yet — open Settings'), 'own');
  assert.strictEqual(r.probeVerdict(404, 'not found'), 'unknown');
  assert.strictEqual(r.hasMoved(), false);
  r.setLocalRouterBase('http://127.0.0.1:3003/v1');
  assert.strictEqual(r.hasMoved(), true);
});

test('the router start probes the taken port with a token before it shares anything, and never shares a router that refuses it', () => {
  const src = read('electron', 'ipc', 'ipc-runtimes.js');
  assert.ok(!/r\.ok \|\| r\.status === 401 \|\| r\.status === 403/.test(src), 'a 401 no longer counts as shared');
  const probeAt = src.indexOf("localRouterUrl.probeRouter(`http://127.0.0.1:${port}/v1`, hdr)");
  const extAt = src.indexOf('freellm.probeExternalHealth(cfg || {}, hdr)');
  assert.ok(probeAt > 0 && extAt > 0 && probeAt < extAt, 'the token probe runs before the external-router check (the other copy\'s :31415 listener answers that one)');
  assert.match(src, /if \(verdict === 'share'\) \{\s*freellmSharedUrl = /);
  assert.match(src, /if \(verdict === 'own'\) \{\s*const upstream = await localRouterUrl\.pickOwnUpstream\(/);
  assert.match(src, /freellm\.start\(\{ configPath: freellm\.CONFIG_FILE, port: alt, upstreamURL: upstream \}\)/);
  assert.match(src, /localRouterUrl\.setLocalRouterBase\(own\.url\);/);
  assert.match(src, /localRouterUrl\.setLocalRouterBase\(Number\(handle\.port\) === 3001 \? '' : handle\.url\);/, 'back on 3001 clears the moved address');
  assert.match(src, /if \(!localRouterUrl\.hasMoved\(\) && typeof freellm\.probeExternalHealth === 'function'\)/, 'status shows this copy\'s own router');
});

test('every local-router call asks for this copy\'s address', () => {
  assert.match(read('electron', 'llm.js'), /routeLocal\(provider\.baseURL \+ 'chat\/completions'\)/);
  assert.match(read('electron', 'main.js'), /routeLocal\(p\.baseURL \+ 'chat\/completions'\)/);
  assert.match(read('electron', 'main.js'), /const routerBase = extHealth \|\| require\('\.\/local-router-url'\)\.localRouterBase\(\);/);
  assert.match(read('electron', 'task-router.js'), /routeLocal\(`\$\{targetBase\}\/chat\/completions`\)/);
  assert.match(read('electron', 'task-router.js'), /effectiveBase = require\('\.\/local-router-url'\)\.localRouterBase\(freellmCfg\.port \|\| 3001\);/);
  assert.match(read('electron', 'ipc', 'ipc-features-2.js'), /fetch\(require\('\.\.\/local-router-url'\)\.routeLocal\(/);
  assert.match(read('electron', 'ide', 'fim.js'), /routeLocal\(/);
  assert.match(read('electron', 'provider-hydrate.js'), /\.map\(require\('\.\/local-router-url'\)\.routeLocal\)/);
  assert.match(read('electron', 'ipc', 'ipc-oauth-models.js'), /\.map\(require\('\.\.\/local-router-url'\)\.routeLocal\)/);
});

test('the real routers: copy B\'s probe says "own" at copy A\'s router, A\'s says "share", and B\'s own router never answers "invalid router token"', async () => {
  const freellm = require('../electron/freellm');
  const r = freshUrlModule();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-two-routers-'));
  const cfgA = path.join(dir, 'a.json');
  fs.writeFileSync(cfgA, JSON.stringify({ token: 'token-of-copy-a', providers: { groq: { apiKey: 'test-not-a-real-key' } } }));
  const a = await freellm.start({ configPath: cfgA, port: 0, host: '127.0.0.1', upstreamURL: false });
  try {
    // The probe posts a body that is not JSON: no model is called either way.
    assert.strictEqual(await r.probeRouter(a.url, { authorization: 'Bearer token-of-copy-b' }), 'own');
    assert.strictEqual(await r.probeRouter(a.url, { authorization: 'Bearer token-of-copy-a' }), 'share');
    // GET /models used to answer anyone (which is why the old check counted A's router as shared); it now needs the token too.
    const m = await fetch(`${a.url}/models`, { headers: { authorization: 'Bearer token-of-copy-b' } });
    assert.strictEqual(m.status, 401);
    // A's router is no upstream for B; nothing listening is skipped too.
    assert.strictEqual(await r.pickOwnUpstream([a.url, 'http://127.0.0.1:9/v1'], { authorization: 'Bearer token-of-copy-b' }), false);
    // B cannot take A's port, but starts its own router elsewhere; with no keys it says so plainly.
    await assert.rejects(freellm.start({ configPath: cfgA, port: a.port, host: '127.0.0.1' }), (e) => e.code === 'EADDRINUSE');
    const b = await freellm.start({ config: { token: 'token-of-copy-b', providers: {} }, port: 0, host: '127.0.0.1', upstreamURL: false });
    try {
      assert.notStrictEqual(b.port, a.port);
      const res = await fetch(`${b.url}/chat/completions`, { method: 'POST', headers: { authorization: 'Bearer token-of-copy-b', 'content-type': 'application/json' }, body: JSON.stringify({ model: 'auto', messages: [{ role: 'user', content: 'hi' }] }) });
      const text = await res.text();
      assert.notStrictEqual(res.status, 401, text);
      assert.ok(!/invalid router token/i.test(text), text);
    } finally { await b.stop(); }
  } finally { await a.stop(); }
});
