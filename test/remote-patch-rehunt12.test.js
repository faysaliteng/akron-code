'use strict';
require('./helpers/seal-home');
// Re-hunt 12 (remote/patch): /v1/env/search guard, phone replay guard without clock agreement, kill-switch
// clear, forward() records phoneSawAll, short-id collisions, readCapped cancel, webhook 413, apply-patch fixes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const push = require('../electron/push-channels');
const pl = require('../electron/phone-link');
const rs = require('../electron/remote-server');
const search = require('../electron/ide/search');
const { applyPatchToWorkspace, applyChunksToText } = require('../electron/apply-patch');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (n) => fs.mkdtempSync(path.join(os.tmpdir(), `akron-rh12-${n}-`));
const post = (port, p, body, token) => new Promise((resolve, reject) => {
  const data = JSON.stringify(body);
  const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), Authorization: 'Bearer ' + token } }, (res) => {
    let t = ''; res.on('data', (c) => { t += c; }); res.on('end', () => resolve({ status: res.statusCode, json: (() => { try { return JSON.parse(t); } catch (_) { return null; } })() }));
  });
  req.on('error', reject); req.end(data);
});

// ---- 1. /v1/env/search ----
test('env search guard: credential store, absolute and escaping files are refused', async () => {
  const root = tmp('s');
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello\n');
  const store = path.join(process.env.AUTOBOT_HOME, 'secrets.json');
  fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });
  fs.writeFileSync(store, 'hello-secret\n');
  const outside = path.join(tmp('o'), 'victim.txt');
  fs.writeFileSync(outside, 'hello\n');
  const token = 't'.repeat(24);
  const srv = rs.createRemoteServer({ port: 0, host: '127.0.0.1', workspaceRoot: root, token });
  const info = await srv.start();
  try {
    let r = await post(info.port, '/v1/env/search', { query: 'hello', cwd: process.env.AUTOBOT_HOME }, token);
    assert.equal(r.status, 403);
    r = await post(info.port, '/v1/env/search', { op: 'replace', query: 'hello', replacement: 'X', cwd: root, files: [store] }, token);
    assert.equal(r.status, 403);
    assert.equal(fs.readFileSync(store, 'utf8'), 'hello-secret\n');
    r = await post(info.port, '/v1/env/search', { op: 'replace', query: 'hello', replacement: 'X', cwd: root, files: [outside] }, token);
    assert.equal(r.json.ok, false);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'hello\n');
    r = await post(info.port, '/v1/env/search', { op: 'replace', query: 'hello', replacement: 'X', cwd: root, files: ['../' + path.basename(path.dirname(outside)) + '/victim.txt'] }, token);
    assert.equal(r.json.ok, false);
    assert.equal(fs.readFileSync(outside, 'utf8'), 'hello\n');
    // a search from the parent folder must not list the key store
    r = await post(info.port, '/v1/env/search', { query: 'hello-secret', cwd: path.dirname(process.env.AUTOBOT_HOME), forceJs: true }, token);
    assert.equal(r.status, 200);
    assert.equal((r.json.matches || []).filter((m) => /secrets\.json$/.test(m.file)).length, 0);
    // a normal replace still works
    r = await post(info.port, '/v1/env/search', { op: 'replace', query: 'hello', replacement: 'bye', cwd: root, files: ['a.txt'] }, token);
    assert.equal(r.json.filesChanged, 1);
  } finally { await srv.stop(); }
});

test('replaceInWorkspace refuses absolute and escaping files itself', async () => {
  const d = tmp('r');
  const e = path.join(tmp('e'), 'x.txt');
  fs.writeFileSync(e, 'a');
  for (const f of [e, '../x.txt']) {
    const r = await search.replaceInWorkspace({ cwd: d, query: 'a', replacement: 'b', files: [f] });
    assert.equal(r.ok, false);
  }
  assert.equal(fs.readFileSync(e, 'utf8'), 'a');
});

// ---- 2. replay guard without clock agreement ----
test('phone replay guard: counters persist across a restart, a slow phone clock is not ignored', async () => {
  const { key } = await pl.deriveRoom(Buffer.alloc(32, 7).toString('base64url'));
  const mk = () => pl.createPhoneLink({ wsFactory: () => ({ on() {}, send() {}, close() {} }) });
  // the frames: from a phone session, counters 1 and 2, stamped 3 minutes in the past (a slow phone)
  const frame = async (n, ts) => {
    const iv = require('crypto').randomBytes(12);
    const pt = Buffer.from(JSON.stringify({ id: n, op: 'hello', ts, _sid: 'phone-session-abc', _n: n }));
    const ct = Buffer.from(await require('crypto').webcrypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, pt));
    return JSON.stringify({ v: 1, iv: iv.toString('base64'), c: ct.toString('base64') });
  };
  const store = (() => { let saved = []; return { load: () => saved, save: (e) => { saved = e; } }; })();
  const slow = Date.now() - 3 * 60 * 1000;
  const g1 = pl.createReplayGuard({ persist: store });
  const f1 = await frame(1, slow); const f2 = await frame(2, slow);
  assert.ok(await pl.open(key, f1, { guard: g1 }), 'slow clock accepted');
  assert.ok(await pl.open(key, f2, { guard: g1 }));
  // restart: new guard, same store
  const g2 = pl.createReplayGuard({ persist: store });
  assert.equal(await pl.open(key, f1, { guard: g2 }), null, 'replay after restart refused');
  assert.equal(await pl.open(key, f2, { guard: g2 }), null);
  assert.ok(await pl.open(key, await frame(3, slow), { guard: g2 }), 'a fresh counter still passes');
  // a frame older than the 10-minute freshness window reports itself
  let stale = 0;
  assert.equal(await pl.open(key, await frame(9, Date.now() - 30 * 60 * 1000), { guard: g2, onStale: () => { stale++; } }), null);
  assert.equal(stale, 1);
  assert.ok(mk());
});

test('phone-link no longer compares the phone clock with its start time', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'phone-link.js'), 'utf8');
  assert.doesNotMatch(src, /minTs: Date\.now\(\)/);
});

// ---- 3. kill switch clear ----
test('clearing the kill switch notifies listeners; phone-link restarts and clears the error', async () => {
  pl.newPairing(false);
  let made = 0;
  const link = pl.createPhoneLink({ wsFactory: () => { made++; return { on() {}, send() {}, close() {} }; } });
  const seen = [];
  const off = rs.onKillSwitch((a) => seen.push(a));
  link.start(); await wait(50);
  assert.equal(made, 1);
  rs.setKillSwitch(true);
  assert.match(link.status().error, /kill switch/i);
  rs.setKillSwitch(false);
  await wait(80);
  off();
  assert.deepEqual(seen, [true, false]);
  assert.equal(made, 2, 'autostart after the switch is cleared');
  assert.equal(link.status().error, '');
  link.stop();
  // not on before: stays off
  const link2 = pl.createPhoneLink({ wsFactory: () => { made++; return { on() {}, send() {}, close() {} }; } });
  const before = made;
  rs.setKillSwitch(true); rs.setKillSwitch(false); await wait(50);
  assert.equal(made, before);
  assert.ok(link2);
});

// ---- 4. forward records phoneSawAll before the early return ----
test('forward records a permission card as seen in full even with no phone connected', async () => {
  pl.newPairing(false);
  const answers = [];
  const link = pl.createPhoneLink({ permGate: { answer: (id, o) => { answers.push([id, o.allow]); return { ok: true }; } } });
  link.forward('c1', { type: 'permission', id: 'p1', summary: 'Bash: ls' });
  const r = await link._handle({ id: 1, op: 'permission', permId: 'p1', allow: true });
  assert.equal(r, false); // no socket, so the reply is not sent, but the gate was reached
  assert.deepEqual(answers, [['p1', true]]);
  link.forward('c1', { type: 'permission', id: 'p2', summary: 'x'.repeat(900) });
  await link._handle({ id: 2, op: 'permission', permId: 'p2', allow: true });
  assert.equal(answers.length, 1, 'a long request cannot be allowed');
});

// ---- 5. short id collisions ----
test('registerShortPermission never overwrites a different request on a collision', () => {
  const crypto = require('crypto');
  // find two ids sharing the first 6 hex of sha256 (24-bit): birthday search, ~4k tries expected
  const seen = new Map(); let a = null; let b = null;
  for (let i = 0; i < 400000 && !b; i++) {
    const id = 'perm_' + i;
    const h = crypto.createHash('sha256').update(id).digest('hex').slice(0, 6);
    if (seen.has(h)) { a = seen.get(h); b = id; } else seen.set(h, id);
  }
  assert.ok(b, 'found a collision');
  const s1 = push.registerShortPermission(a);
  const s2 = push.registerShortPermission(b);
  assert.notEqual(s1, s2);
  assert.equal(push.resolveShortPermission(s1), a);
  assert.equal(push.resolveShortPermission(s2), b);
  assert.equal(push.registerShortPermission(a), s1, 'same id keeps its short id');
});

// ---- 6. readCapped cancel + webhook 413 ----
test('readCapped cancels the body when content-length is over the cap', async () => {
  const env = require('../electron/environments');
  const fn = env.readCapped || env._readCapped;
  if (typeof fn !== 'function') { // not exported: check the source instead
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'environments.js'), 'utf8');
    assert.match(src, /res\.body\.cancel\(\)/);
    return;
  }
  let cancelled = false;
  const res = { headers: { get: () => '999999999' }, body: { cancel: async () => { cancelled = true; } } };
  await assert.rejects(fn(res, 10), /too large/);
  assert.equal(cancelled, true);
});

test('webhook over-cap body without content-length gets a 413 reply', async () => {
  const srv = rs.createRemoteServer({ port: 0, host: '127.0.0.1', workspaceRoot: os.tmpdir(), token: 't'.repeat(24), webhookSecret: 's3cret' });
  const info = await srv.start();
  try {
    const status = await new Promise((resolve) => {
      const req = http.request({ host: '127.0.0.1', port: info.port, path: '/webhooks/github', method: 'POST', headers: { 'x-hub-signature-256': 'sha256=00', 'Transfer-Encoding': 'chunked' } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', () => resolve('error'));
      req.write(Buffer.alloc(600 * 1024, 65)); req.write(Buffer.alloc(600 * 1024, 65)); req.end();
    });
    assert.equal(status, 413);
  } finally { await srv.stop(); }
});

// ---- 7. apply-patch ----
const P = (body) => `*** Begin Patch\n${body}\n*** End Patch`;

test('apply-patch refuses binary and non-UTF-8 files', () => {
  const d = tmp('b');
  fs.writeFileSync(path.join(d, 'a.bin'), Buffer.from([0x61, 0x0a, 0x00, 0x62, 0x0a]));
  fs.writeFileSync(path.join(d, 'l1.txt'), Buffer.from([0x61, 0x0a, 0xe9, 0x0a]));
  for (const f of ['a.bin', 'l1.txt']) {
    const before = fs.readFileSync(path.join(d, f));
    const r = applyPatchToWorkspace({ patch: P(`*** Update File: ${f}\n@@\n a\n+z`), cwd: d });
    assert.equal(r.ok, false);
    assert.match(r.error, /binary or non-UTF-8/);
    assert.ok(fs.readFileSync(path.join(d, f)).equals(before));
  }
});

test('apply-patch: empty file + end-of-file insert has no leading blank line', () => {
  const d = tmp('e');
  fs.writeFileSync(path.join(d, 'e.txt'), '');
  const r = applyPatchToWorkspace({ patch: P('*** Update File: e.txt\n@@\n+one\n+two\n*** End of File'), cwd: d });
  assert.equal(r.ok, true, r.error);
  assert.equal(fs.readFileSync(path.join(d, 'e.txt'), 'utf8'), 'one\ntwo\n');
  assert.equal(applyChunksToText('', [{ lines: [{ op: '+', text: 'x' }], eof: true }], 'f').content, 'x\n');
  assert.equal(applyChunksToText('', [], 'f').content, '');
});

test('apply-patch: hard links with two names keep both names on a case-only move', () => {
  const d = tmp('h');
  const a = path.join(d, 'Foo.txt'); const b = path.join(d, 'foo.txt');
  fs.writeFileSync(a, 'a\nb\n');
  try { fs.linkSync(a, b); } catch (_) { return; }
  if (fs.readdirSync(d).length < 2) return; // case-insensitive file system: not the same scenario
  const r = applyPatchToWorkspace({ patch: P('*** Update File: Foo.txt\n*** Move to: foo.txt\n@@\n a\n-b\n+c'), cwd: d });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(fs.readdirSync(d).sort(), ['Foo.txt', 'foo.txt']);
  assert.equal(fs.readFileSync(a, 'utf8'), 'a\nc\n');
});

test('apply-patch: a failed second rename of a case-only move puts the original name back', () => {
  const d = tmp('c');
  fs.writeFileSync(path.join(d, 'Foo.txt'), 'a\n');
  if (!fs.existsSync(path.join(d, 'foo.txt'))) return; // case-sensitive FS: the dance is not used
  const real = fs.renameSync; let n = 0;
  fs.renameSync = (x, y) => { n++; if (n === 2) throw new Error('boom'); return real(x, y); };
  try {
    assert.throws(() => applyPatchToWorkspace({ patch: P('*** Update File: Foo.txt\n*** Move to: foo.txt\n@@\n a\n+b'), cwd: d }), /boom/);
  } finally { fs.renameSync = real; }
  assert.deepEqual(fs.readdirSync(d), ['Foo.txt']);
});
