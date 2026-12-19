// Akron Remote: encrypted session sync on the phone (roadmap Phase 7, part 5). The phone's crypto
// (mobile/src/sync-crypto.mjs, WebCrypto) must match the desktop's (electron/cloud-crypto.js, Node
// crypto) byte for byte, both ways, and the phone must join and read a sync group a Mac made, through
// the real server routes (electron/server-api.js + sync-store.js) on a loopback port. No real network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as sc from '../src/sync-crypto.mjs';
import { createPhoneSync, parseInvitation, chatFromEvents, DEVICE_KEY, JOIN_KEY, CACHE_KEY } from '../src/sync-client.mjs';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..', '..');
const cc = require(path.join(ROOT, 'electron', 'cloud-crypto.js'));
const engine = require(path.join(ROOT, 'electron', 'sync-engine.js'));
const { createSyncStore } = require(path.join(ROOT, 'electron', 'sync-store.js'));
const { createServerApi } = require(path.join(ROOT, 'electron', 'server-api.js'));

const fromHex = (h) => Uint8Array.from(Buffer.from(h, 'hex'));
const toHex = (u) => Buffer.from(u).toString('hex');
const PURE = { forcePure: true };

// ---- crypto: the phone's format is the desktop's ----

test('X25519 on BigInt matches RFC 7748 and Node', async () => {
  // RFC 7748 section 5.2, first vector, and section 6.1 (Alice and Bob).
  assert.equal(toHex(sc.x25519Pure(fromHex('a546e36bf0527c9d3b16154b82465edd62144c0ac1fc5a18506a2244ba449ac4'), fromHex('e6db6867583030db3594c1a424b15f7c726624ec26b3353b10a903a6d0ab1c4c'))), 'c3da55379de9c6908e94ea4df28d084f32eccf03491c71f754b4075577a28552');
  const alice = fromHex('77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a');
  const bob = fromHex('5dab087e624a8a4b79e17f8b83800ee66f3bb1292618b6fd1c2f8b27ff88e0eb');
  const nine = new Uint8Array(32); nine[0] = 9;
  const alicePub = sc.x25519Pure(alice, nine);
  assert.equal(toHex(alicePub), '8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a');
  assert.equal(toHex(sc.x25519Pure(bob, alicePub)), '4a5d9d5ba4ce2de1728e3bf480350f25e07e21c947d19e3376f09b3c1e161742');
  // Random keys against Node's own X25519.
  for (let i = 0; i < 5; i++) {
    const a = crypto.generateKeyPairSync('x25519');
    const b = crypto.generateKeyPairSync('x25519');
    const aRaw = sc.rawFromPkcs8(new Uint8Array(a.privateKey.export({ type: 'pkcs8', format: 'der' })));
    const bPubRaw = sc.rawFromSpki(new Uint8Array(b.publicKey.export({ type: 'spki', format: 'der' })));
    const want = crypto.diffieHellman({ privateKey: a.privateKey, publicKey: b.publicKey });
    assert.equal(toHex(sc.x25519Pure(aRaw, bPubRaw)), want.toString('hex'));
    assert.equal(toHex(await sc.x25519(aRaw, bPubRaw)), want.toString('hex'));
  }
});

test('a phone key pair is a real X25519 key pair in Node\'s DER, with the desktop\'s fingerprint', async () => {
  for (const opts of [{}, PURE]) {
    const kp = await sc.generateKeyPair(opts);
    const priv = crypto.createPrivateKey({ key: Buffer.from(kp.privateKey, 'base64'), format: 'der', type: 'pkcs8' });
    const pubFromNode = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' }).toString('base64');
    assert.equal(kp.publicKey, pubFromNode);
    assert.equal(cc.publicKeyOf(kp.privateKey), kp.publicKey);
    assert.equal(await sc.publicKeyOf(kp.privateKey, opts), kp.publicKey);
    assert.equal(await sc.fingerprint(kp.publicKey), cc.fingerprint(kp.publicKey));
    assert.ok(sc.sameFingerprint(await sc.fingerprint(kp.publicKey), cc.fingerprint(kp.publicKey).toUpperCase()));
    assert.equal(sc.sameFingerprint(await sc.fingerprint(kp.publicKey), cc.fingerprint(cc.generateKeyPair().publicKey)), false);
  }
});

test('a box the desktop seals opens on the phone, and one the phone seals opens on the desktop', async () => {
  for (const opts of [{}, PURE]) {
    const phone = await sc.generateKeyPair(opts);
    const gk = crypto.randomBytes(32).toString('base64');
    const box = engine.sealGroupKeyFor(gk, phone.publicKey);
    assert.equal(await sc.openGroupKey(box, phone.privateKey, opts), gk);
    // Wrong purpose, wrong key, a changed byte: all refused.
    await assert.rejects(sc.openSealed(box, phone.privateKey, 'keys', opts), /could not be opened/);
    await assert.rejects(sc.openGroupKey(box, (await sc.generateKeyPair(opts)).privateKey, opts), /could not be opened/);
    const bad = { ...box, ct: Buffer.from(Buffer.from(box.ct, 'base64').map((b, i) => (i === 0 ? b ^ 1 : b))).toString('base64') };
    await assert.rejects(sc.openSealed(bad, phone.privateKey, 'sync-key', opts));
    // The other way round.
    const mac = cc.generateKeyPair();
    const back = await sc.seal({ hello: 'mac', n: 3 }, mac.publicKey, 'sync-key', opts);
    assert.deepEqual(cc.open(back, mac.privateKey, 'sync-key'), { hello: 'mac', n: 3 });
    assert.throws(() => cc.open(back, mac.privateKey, 'keys'));
  }
});

test('records and log ids: desktop and phone agree', async () => {
  const key = crypto.randomBytes(32);
  const u = new Uint8Array(key);
  const text = JSON.stringify({ chatId: 'c1', type: 'message', message: { id: 'm1', role: 'user', content: 'héllo ✓ 你好' } });
  const ct = cc.encryptWith(key, text, 'sync:abc');
  assert.equal(await sc.decryptWith(u, ct, 'sync:abc'), text);
  await assert.rejects(sc.decryptWith(u, ct, 'sync:other'));
  const ct2 = await sc.encryptWith(u, text, 'sync:abc');
  assert.equal(cc.decryptWith(key, ct2, 'sync:abc'), text);
  // No AAD on either side.
  assert.equal(await sc.decryptWith(u, cc.encryptWith(key, 'plain')), 'plain');
  assert.equal(cc.decryptWith(key, await sc.encryptWith(u, 'plain')), 'plain');
  for (const id of ['chat-1', 'c_ü', 'x'.repeat(200)]) assert.equal(await sc.opaqueId(u, id), cc.opaqueId(key, id));
  const logId = cc.opaqueId(key, 'c1');
  const ev = { eid: 'e1', chatId: 'c1', type: 'title', title: 'T', ts: 1 };
  assert.deepEqual(await sc.decryptEvent(u, logId, engine.encryptEvent(key, logId, ev)), ev);
  assert.equal(await sc.decryptEvent(u, 'f'.repeat(40), engine.encryptEvent(key, logId, ev)), null);
});

test('invitations: only a well-formed one is taken', () => {
  const toB64url = (s) => Buffer.from(s).toString('base64url');
  const tok = 'dev_abc123.' + 'a'.repeat(48);
  assert.deepEqual(parseInvitation('akron-sync:1:' + toB64url(JSON.stringify({ u: 'https://srv.example/', d: tok }))), { url: 'https://srv.example', deviceToken: tok });
  assert.throws(() => parseInvitation('akron-pair:1:abc'), /not a sync invitation/);
  assert.throws(() => parseInvitation('akron-sync:1:@@'), /not a sync invitation/);
  assert.throws(() => parseInvitation('akron-sync:1:' + toB64url('{nope')), /damaged/);
  assert.throws(() => parseInvitation('akron-sync:1:' + toB64url(JSON.stringify({ u: 'javascript:alert(1)', d: tok }))), /server address/);
  assert.throws(() => parseInvitation('akron-sync:1:' + toB64url(JSON.stringify({ u: 'https://s', d: 'owner-token' }))), /device token/);
});

test('chatFromEvents merges like the desktop engine', () => {
  const evs = [
    { chatId: 'c', type: 'chat', createdAt: 5, ts: 5, device: 'a' },
    { chatId: 'c', type: 'message', ts: 20, device: 'a', message: { id: 'm2', role: 'assistant', content: 'two', ts: 20, model: 'm' } },
    { chatId: 'c', type: 'message', ts: 10, device: 'b', message: { id: 'm1', role: 'user', content: 'one', ts: 10 } },
    { chatId: 'c', type: 'message', ts: 10, device: 'b', message: { id: 'm1', role: 'user', content: 'dupe', ts: 10 } },
    { chatId: 'c', type: 'title', title: 'Old', ts: 7, device: 'z' },
    { chatId: 'c', type: 'title', title: 'New', ts: 9, device: 'a' },
    { chatId: 'other', type: 'title', title: 'Nope', ts: 99, device: 'a' },
  ];
  const c = chatFromEvents('c', evs);
  assert.equal(c.title, 'New');
  assert.deepEqual(c.messages.map((m) => [m.id, m.content]), [['m1', 'one'], ['m2', 'two']]);
  assert.equal(c.createdAt, 5);
  assert.equal(c.updatedAt, 20);
  const desk = engine.mergeEvents(null, 'c', evs);
  assert.equal(desk.conv.title, c.title);
  assert.deepEqual(desk.conv.messages.map((m) => m.id), c.messages.map((m) => m.id));
});

// ---- end to end: a Mac makes the group, the phone joins and reads ----

function startServer(dataDir) {
  const OWNER = 'owner-token-' + crypto.randomBytes(8).toString('hex');
  const sync = createSyncStore({ dataDir });
  const api = createServerApi({ vault: {}, tasks: {}, sync });
  const sendJson = (res, status, obj) => { const b = JSON.stringify(obj); res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(b) }); res.end(b); };
  const readJsonBody = (req) => new Promise((resolve, reject) => { const ch = []; req.on('data', (c) => ch.push(c)); req.on('end', () => { try { const s = Buffer.concat(ch).toString('utf8').trim(); resolve(s ? JSON.parse(s) : {}); } catch (e) { reject(e); } }); });
  const requests = [];
  // The same dispatch as electron/remote-server.js: the server token for everything, a device token for its sync routes.
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push(req.method + ' ' + url.pathname);
    const bearer = String(req.headers.authorization || '').replace(/^bearer\s+/i, '').trim();
    const authed = bearer === OWNER;
    try {
      if (!authed && !api.acceptsDeviceToken(url.pathname)) return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
      if (await api.handle(req, res, { authed, bearer, sendJson, readJsonBody, url })) return undefined;
      return sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (e) { return sendJson(res, 400, { ok: false, error: e.message }); }
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({ srv, url: `http://127.0.0.1:${srv.address().port}`, OWNER, sync, requests })));
}

async function nodeHttp(method, url, { token, body } = {}) {
  const res = await fetch(url, { method, headers: { Authorization: 'Bearer ' + token, ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data = null; try { data = JSON.parse(text); } catch (_) {}
  return { status: res.status, data };
}
const memStore = () => { const m = new Map(); return { m, get: async (k) => (m.has(k) ? m.get(k) : null), set: async (k, v) => { m.set(k, String(v)); }, remove: async (k) => { m.delete(k); } }; };
const memCache = () => { const m = new Map(); return { m, get: (k) => (m.has(k) ? m.get(k) : null), set: (k, v) => { m.set(k, String(v)); }, remove: (k) => { m.delete(k); } }; };

test('a phone joins the Mac\'s sync group by invitation and reads its chats, decrypted on the phone', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-phone-sync-'));
  const S = await startServer(dir);
  t.after(() => { S.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const owner = (method, p, body) => nodeHttp(method, S.url + p, { token: S.OWNER, body }).then((r) => r.data);

  // The Mac turns sync on (cloud-client.js enableSync): its own key, a new group key.
  const macKeys = engine.newDeviceKeys({ withGroupKey: true });
  const mac = await owner('POST', '/v1/sync/devices', { name: 'Mac', publicKey: macKeys.publicKey, wrappedKey: engine.sealGroupKeyFor(macKeys.groupKey, macKeys.publicKey) });
  assert.equal(mac.ok, true);
  const groupKey = Buffer.from(macKeys.groupKey, 'base64');

  // The Mac syncs two chats through the real engine.
  const convs = {
    c1: { id: 'c1', title: 'Fix the login bug', createdAt: 1000, messages: [{ id: 'u1', role: 'user', content: 'Why does login fail?', ts: 1000 }, { id: 'a1', role: 'assistant', content: [{ type: 'text', text: 'The cookie is not set.' }], ts: 2000, model: 'sonnet' }, { id: 't1', role: 'tool', content: 'hidden', ts: 1500 }] },
    c2: { id: 'c2', title: 'Plan', createdAt: 3000, messages: [{ id: 'u2', role: 'user', content: 'Plan the week', ts: 3000 }] },
  };
  const macEngine = engine.createSyncEngine({
    request: (m, p, b) => nodeHttp(m, S.url + p, { token: mac.deviceToken, body: b }).then((r) => r.data),
    keys: { deviceId: mac.deviceId, groupKey },
    state: {},
    local: { listChanged: async () => Object.values(convs), get: async (id) => convs[id] || null, upsert: async () => {} },
  });
  const pushed = await macEngine.pushLocal();
  assert.ok(pushed >= 6);

  // The phone shows its key; the Mac adds it (cloud-client.js addSyncDevice) and makes the invitation.
  const secure = memStore();
  const cache = memCache();
  const phone = createPhoneSync({ http: nodeHttp, secure, cache });
  const info = await phone.publicInfo();
  assert.equal(info.fingerprint, cc.fingerprint(info.publicKey));
  assert.equal((await phone.publicInfo()).publicKey, info.publicKey, 'the device key is made once and kept');
  assert.deepEqual(await phone.chats(), []);
  assert.equal((await phone.refresh()).ok, false);

  // An invitation made for another key is refused, and nothing is stored.
  const other = cc.generateKeyPair();
  const wrong = await owner('POST', '/v1/sync/devices', { name: 'Other', publicKey: other.publicKey, wrappedKey: engine.sealGroupKeyFor(macKeys.groupKey, other.publicKey) });
  const invFor = (tok) => 'akron-sync:1:' + Buffer.from(JSON.stringify({ u: S.url, d: tok })).toString('base64url');
  const bad = await phone.acceptInvitation(invFor(wrong.deviceToken));
  assert.equal(bad.ok, false);
  assert.match(bad.error, /another device key/);
  assert.equal(secure.m.has(JOIN_KEY), false);

  const added = await owner('POST', '/v1/sync/devices', { name: 'Phone', publicKey: info.publicKey, wrappedKey: engine.sealGroupKeyFor(macKeys.groupKey, info.publicKey) });
  const joined = await phone.acceptInvitation(invFor(added.deviceToken));
  assert.deepEqual(joined, { ok: true, deviceId: added.deviceId, name: 'Phone' });
  const stored = JSON.parse(secure.m.get(JOIN_KEY));
  assert.equal(stored.groupKey, macKeys.groupKey);
  assert.ok(JSON.parse(secure.m.get(DEVICE_KEY)).privateKey);

  const r = await phone.refresh();
  assert.equal(r.ok, true);
  assert.equal(r.fetched, pushed);
  const chats = await phone.chats();
  assert.deepEqual(chats.map((c) => c.title), ['Plan', 'Fix the login bug']);
  const c1 = await phone.chat('c1');
  assert.deepEqual(c1.messages.map((m) => [m.role, m.content]), [['user', 'Why does login fail?'], ['assistant', 'The cookie is not set.']]);
  assert.equal(c1.messages[1].model, 'sonnet');

  // The cache holds ciphertext only.
  const raw = cache.m.get(CACHE_KEY);
  assert.ok(raw && raw.length > 100);
  for (const plain of ['Why does login', 'Plan the week', 'Fix the login', '"chatId"', 'sonnet']) assert.ok(!raw.includes(plain), plain);

  // The phone only reads: the only writes to the logs were the Mac's two.
  assert.equal(S.requests.filter((x) => x.startsWith('POST /v1/sync/logs')).length, Object.keys(convs).length);

  // A new message and a new title on the Mac arrive on the next refresh, and only the new part is fetched.
  convs.c1.messages.push({ id: 'u3', role: 'user', content: 'Thanks', ts: 5000 });
  convs.c1.title = 'Login bug (fixed)';
  await macEngine.pushLocal();
  const before = S.requests.length;
  assert.equal((await phone.refresh()).fetched, 2);
  assert.ok(S.requests.slice(before).every((x) => !x.includes('/logs/' + cc.opaqueId(groupKey, 'c2'))), 'an unchanged chat is not read again');
  assert.equal((await phone.chat('c1')).title, 'Login bug (fixed)');
  assert.equal((await phone.chats())[0].id, 'c1');

  // A fresh start of the app reads the cache, then only what is new.
  const phone2 = createPhoneSync({ http: nodeHttp, secure, cache });
  assert.equal((await phone2.chats()).length, 2);
  assert.equal((await phone2.refresh()).fetched, 0);

  // The server cannot slip in or move events: a record under the wrong key, or another chat's event in this log.
  const logC2 = cc.opaqueId(groupKey, 'c2');
  S.sync.append(logC2, [
    { eid: 'forged000001', ct: cc.encryptWith(crypto.randomBytes(32), JSON.stringify({ chatId: 'c2', type: 'title', title: 'Forged', ts: 9e12 }), 'sync:' + logC2) },
    { eid: 'moved0000001', ct: engine.encryptEvent(groupKey, logC2, { eid: 'x', chatId: 'c1', type: 'title', title: 'Moved', ts: 9e12, device: 'x' }) },
  ], 'evil');
  await phone.refresh();
  assert.equal((await phone.chat('c2')).title, 'Plan');
  assert.equal((await phone.chat('c1')).title, 'Login bug (fixed)');

  // Removed on the Mac: the phone is told, and forgetting clears the join and the cache but keeps its key.
  await owner('DELETE', '/v1/sync/devices/' + added.deviceId);
  await assert.rejects(phone.refresh(), (e) => e.code === 'revoked' && /join again/.test(e.message));
  await phone.forget();
  assert.equal(secure.m.has(JOIN_KEY), false);
  assert.equal(cache.m.has(CACHE_KEY), false);
  assert.equal((await phone.status()).joined, false);
  assert.equal((await phone.publicInfo()).publicKey, info.publicKey);
});

test('a long chat log is read page by page (the server returns 1000 events at a time)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-phone-sync-'));
  const S = await startServer(dir);
  t.after(() => { S.srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const gk = crypto.randomBytes(32);
  const secure = memStore();
  const phone = createPhoneSync({ http: nodeHttp, secure, cache: memCache() });
  const info = await phone.publicInfo();
  const added = S.sync.addDevice({ name: 'Phone', publicKey: info.publicKey, wrappedKey: engine.sealGroupKeyFor(gk.toString('base64'), info.publicKey) });
  const logId = cc.opaqueId(gk, 'big');
  for (let b = 0; b < 6; b++) {
    const events = [];
    for (let i = 0; i < 200; i++) {
      const n = b * 200 + i;
      const ev = { eid: 'e' + String(n).padStart(9, '0'), chatId: 'big', type: 'message', ts: n + 1, device: 'mac', message: { id: 'm' + n, role: n % 2 ? 'assistant' : 'user', content: 'line ' + n, ts: n + 1 } };
      events.push({ eid: ev.eid, ct: engine.encryptEvent(gk, logId, ev) });
    }
    S.sync.append(logId, events, 'mac');
  }
  assert.equal((await phone.acceptInvitation('akron-sync:1:' + Buffer.from(JSON.stringify({ u: S.url, d: added.deviceToken })).toString('base64url'))).ok, true);
  assert.equal((await phone.refresh()).fetched, 1200);
  const c = await phone.chat('big');
  assert.equal(c.messages.length, 1200);
  assert.equal(c.messages[1199].content, 'line 1199');
  assert.equal(S.requests.filter((x) => x.includes('/v1/sync/logs/')).length, 2);
});

test('the app ships the synced chats screen: native.js installs it, messages render as text', () => {
  const native = fs.readFileSync(path.join(HERE, '..', 'src', 'native.js'), 'utf8');
  assert.match(native, /import \{ installSync \} from '\.\/sync-ui\.mjs';/);
  assert.match(native, /installSync\(\{ native: window\.AkronNative, CapacitorHttp \}\)/);
  const ui = fs.readFileSync(path.join(HERE, '..', 'src', 'sync-ui.mjs'), 'utf8');
  assert.match(ui, /d\.textContent = m\.content;/, 'a synced message is never parsed as markup');
  assert.match(ui, /CapacitorHttp\.request\(/);
  assert.match(ui, /'Synced chats'/);
  // Every value put into markup goes through esc().
  for (const m of ui.matchAll(/\$\{([^}]+)\}/g)) {
    const expr = m[1];
    if (/^esc\(|^c\.messages\.length$|^err \?|^list\.length \?|^native\.scan \?|^err$|^Math\.floor\(/.test(expr.trim())) continue;
    assert.fail('unescaped value in markup: ' + expr);
  }
});

test('the bundle the app ships (esbuild, the build-www.mjs targets) carries the sync screen', async () => {
  const { build } = await import('esbuild');
  const r = await build({
    entryPoints: [path.join(HERE, '..', 'src', 'native.js')],
    bundle: true, format: 'iife', target: ['es2020', 'safari15'], write: false, minify: true, logLevel: 'silent',
    define: { __AKRON_FCM_READY__: 'false' },
  });
  const js = r.outputFiles[0].text;
  for (const s of ['Synced chats', 'akron-sync:1:', 'akron-sync-device', '/v1/sync/changes?since=', 'akron-seal-v1:']) assert.ok(js.includes(s), s);
});
