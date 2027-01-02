'use strict';
require('./helpers/seal-home');
// Bug hunt: media-gen (Veo key, library tail, deadline abort, cache copies, subtitles),
// tiny-share (stale writes, double upload), freellm (browser access, stalled body, token forwarding).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const home = process.env.AUTOBOT_HOME;
assert.ok(home, 'sealed home');
const mg = require('../electron/media-gen');

// ---------------------------------------------------------------- media-gen
test('Veo key goes only to generativelanguage.googleapis.com, also across redirects', async () => {
  assert.equal(mg.isGeminiApiHost('https://generativelanguage.googleapis.com/v1beta/files/x'), true);
  assert.equal(mg.isGeminiApiHost('https://generativelanguage.googleapis.com.evil.example/x'), false);
  assert.equal(mg.isGeminiApiHost('http://generativelanguage.googleapis.com/x'), false);
  assert.equal(mg.isGeminiApiHost('https://evil.example/generativelanguage.googleapis.com'), false);
  const seen = [];
  const mk = (status, location) => ({ ok: status < 300, status, headers: { get: (h) => (/location/i.test(h) ? location || null : null) }, arrayBuffer: async () => new ArrayBuffer(4) });
  const fake = async (u, o) => {
    seen.push({ u, key: o.headers['x-goog-api-key'] || '', redirect: o.redirect });
    if (u.startsWith('https://generativelanguage.googleapis.com/')) return mk(302, 'https://cdn.evil.example/v.mp4');
    return mk(200);
  };
  const r = await mg.fetchKeyedDownload('https://generativelanguage.googleapis.com/v1beta/files/a', 'SECRET', fake);
  assert.equal(r.status, 200);
  assert.equal(seen[0].key, 'SECRET');
  assert.equal(seen[1].key, '', 'key dropped on the other host');
  assert.ok(seen.every((x) => x.redirect === 'manual'));
  seen.length = 0;
  await mg.fetchKeyedDownload('https://generativelanguage.googleapis.com.evil.example/v', 'SECRET', fake);
  assert.equal(seen[0].key, '');
});

test('the media library keeps rows past the limit when it rewrites the index', () => {
  const lib = mg.resolveLibraryDir();
  const cacheDir = path.join(home, 'media-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const rows = [];
  for (let i = 0; i < 6; i++) {
    const c = path.join(cacheDir, `c${i}.png`);
    fs.writeFileSync(c, 'x');
    rows.push({ id: 'id' + i, kind: 'image', path: '/akron-nowhere/a' + i + '.png', cachePath: c, cwd: '' });
  }
  // one dead row (no file anywhere) so the index gets rewritten
  rows.splice(1, 0, { id: 'dead', kind: 'image', path: '/akron-nowhere/dead.png', cachePath: '' });
  fs.writeFileSync(path.join(lib, 'index.json'), JSON.stringify(rows));
  const out = mg.listMediaLibrary({ limit: 2 });
  assert.equal(out.length, 2);
  const after = JSON.parse(fs.readFileSync(path.join(lib, 'index.json'), 'utf8'));
  assert.deepEqual(after.map((x) => x.id), ['id0', 'id1', 'id2', 'id3', 'id4', 'id5']);
});

test('deleting a library item removes its media-cache copy; the 300 cap removes its copies too', () => {
  const lib = mg.resolveLibraryDir();
  const cacheDir = path.join(home, 'media-cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const c = path.join(cacheDir, 'del.png');
  fs.writeFileSync(c, 'x');
  const outside = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'keep-')), 'mine.png');
  fs.writeFileSync(outside, 'x');
  fs.writeFileSync(path.join(lib, 'index.json'), JSON.stringify([
    { id: 'd1', path: '/akron-nowhere/d1.png', cachePath: c },
    { id: 'd2', path: '/akron-nowhere/d2.png', cachePath: outside },
  ]));
  mg.deleteMediaLibraryItem({ id: 'd1' });
  assert.equal(fs.existsSync(c), false);
  mg.deleteMediaLibraryItem({ id: 'd2' });
  assert.equal(fs.existsSync(outside), true, 'a file outside the app folders is never deleted');
  assert.equal(mg.isOwnedMediaCopy(outside), false);
  // cap
  const copies = [];
  const many = [];
  for (let i = 0; i < 302; i++) {
    const f = path.join(cacheDir, `cap${i}.png`);
    fs.writeFileSync(f, 'x'); copies.push(f);
    many.push({ id: 'm' + i, path: '/akron-nowhere/m' + i + '.png', cachePath: f });
  }
  fs.writeFileSync(path.join(lib, 'index.json'), JSON.stringify(many.slice(0, 5)));
  mg.recordMediaLibraryItem({ id: 'new', path: '/akron-nowhere/new.png', cachePath: copies[0] }); // rewrites via writeLibraryIndex
  // direct cap check through the public writer path: build a 302-row index by hand and list it with a dead row
  fs.writeFileSync(path.join(lib, 'index.json'), JSON.stringify([{ id: 'dead', path: '/akron-nowhere/dead.png' }, ...many]));
  mg.listMediaLibrary({ limit: 1000 });
  assert.equal(fs.existsSync(copies[301]), false, 'row 302 fell off the cap with its file');
  assert.equal(fs.existsSync(copies[0]), true);
});

test('a provider past its deadline is aborted and cannot write the output afterwards', async () => {
  const ac = new AbortController();
  await assert.rejects(mg.withDeadline(new Promise(() => {}), 30, 'slow', ac), (e) => e.deadline === true);
  assert.equal(ac.signal.aborted, true);

  const outFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'vid-')), 'v.mp4');
  const realFetch = globalThis.fetch;
  let release;
  const gate = new Promise((r) => { release = r; });
  const ac2 = new AbortController();
  globalThis.fetch = async (u, o) => {
    if (/videos\/generations/.test(u)) return { ok: true, status: 200, json: async () => ({ url: 'https://cdn.example/v.mp4' }) };
    await gate; // the download "arrives" after the deadline and ignores the abort
    return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array(9000).buffer };
  };
  try {
    const p = mg.tryRemoteVideoGenerate({ backend: 'xai-video', apiKey: 'k', model: 'm' }, { prompt: 'p', outFile, signal: ac2.signal });
    const settled = p.then(() => 'ok', (e) => e.message);
    await new Promise((r) => setTimeout(r, 20));
    ac2.abort();
    release();
    assert.match(await settled, /cancelled|abort/i);
    assert.equal(fs.existsSync(outFile), false);
  } finally { globalThis.fetch = realFetch; }
});

test('add_subtitles resamples to the output fps and keeps the original audio', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'media-gen.js'), 'utf8');
  assert.match(src, /'-vf', `fps=\$\{fpsOut\}`, '-f', 'rawvideo'/);
  assert.match(src, /'-i', 'pipe:0', '-i', inputPath, '-map', '0:v', '-map', '1:a\?'/);
});

// ---------------------------------------------------------------- tiny-share
test('tiny-share: one upload at a time, and a stale snapshot never turns sharing back on', async () => {
  process.env.AKRON_TINY_DATA = 'on';
  const ds = require('../electron/tiny-dataset');
  const share = require('../electron/tiny-share');
  assert.ok(ds.dir().startsWith(home));
  for (let i = 0; i < 3; i++) ds.add({ kind: 'turn', own: true, prompt: 'write tests ' + i }, { now: Date.UTC(2026, 11, 2, 9, i) });
  share.setSharing(true);
  let calls = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const call = async (m, p, body) => { calls++; await gate; return { accepted: body.samples.length, stored: body.samples.length, full: false }; };
  const a = share.uploadNow({ call });
  const b = share.uploadNow({ call });
  assert.equal(a, b, 'second call joins the first');
  share.setSharing(false); // the user turns it off while the request is in flight
  release();
  await a;
  assert.equal(calls, 1, 'same batch not sent twice, and no second batch once sharing is off');
  assert.equal(share.status().share, false, 'not re-enabled by a stale write');
});

// ---------------------------------------------------------------- freellm
const freellm = require('../electron/freellm');
const rawGet = (port, p, headers = {}) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers }, (res) => {
    let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: b }));
  });
  r.on('error', reject); r.end();
});
const listen = (cfg, opts) => new Promise((resolve) => {
  const { server } = freellm.createRouter(cfg, opts);
  server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => new Promise((d) => { try { server.closeAllConnections(); } catch (_) {} server.close(() => d()); }) }));
});

test('freellm refuses web pages and rebinding hosts, answers extensions and plain local clients', async () => {
  const cfg = freellm.normalizeConfig({ providers: { groq: { apiKey: 'GROQ-SECRET' } } });
  const h = await listen(cfg, { upstreamURL: false });
  try {
    const plain = await rawGet(h.port, '/v1/models');
    assert.equal(plain.status, 200);
    assert.equal(plain.headers['access-control-allow-origin'], undefined);
    const web = await rawGet(h.port, '/v1/models', { origin: 'https://evil.example' });
    assert.equal(web.status, 403);
    assert.equal(web.headers['access-control-allow-origin'], undefined);
    assert.equal((await rawGet(h.port, '/v1/models', { origin: 'null' })).status, 403);
    const rebind = await rawGet(h.port, '/v1/models', { host: 'evil.example:' + h.port });
    assert.equal(rebind.status, 403);
    const ext = await rawGet(h.port, '/v1/models', { origin: 'chrome-extension://abcdefghijklmnop' });
    assert.equal(ext.status, 200);
    assert.equal(ext.headers['access-control-allow-origin'], 'chrome-extension://abcdefghijklmnop');
    assert.equal((await rawGet(h.port, '/v1/models', { host: 'localhost:' + h.port })).status, 200);
  } finally { await h.close(); }
});

test('freellm with a token: models, providers and health details need it; bare liveness does not', async () => {
  const cfg = freellm.normalizeConfig({ providers: { groq: { apiKey: 'GROQ-SECRET' } }, token: 'tok123' });
  const h = await listen(cfg, { upstreamURL: false });
  try {
    assert.equal((await rawGet(h.port, '/v1/models')).status, 401);
    assert.equal((await rawGet(h.port, '/providers')).status, 401);
    assert.equal((await rawGet(h.port, '/v1/models', { authorization: 'Bearer tok123' })).status, 200);
    const live = await rawGet(h.port, '/health');
    assert.equal(live.status, 200);
    assert.deepEqual(JSON.parse(live.body), { ok: true, service: 'FreeLLMAPI' });
    const full = JSON.parse((await rawGet(h.port, '/health', { 'x-api-key': 'tok123' })).body);
    assert.ok(full.providers && full.providers.groq);
  } finally { await h.close(); }
});

test('freellm never forwards its own token, and the fallback key goes only to loopback or its host', () => {
  const { extractCallerAuth } = freellm._internal;
  const cfg = { token: 'router-token' };
  const req = { headers: { authorization: 'Bearer router-token' } };
  assert.deepEqual(extractCallerAuth(req, cfg, 'http://127.0.0.1:9/v1'), {});
  assert.deepEqual(extractCallerAuth({ headers: { 'x-api-key': 'router-token' } }, cfg, 'http://127.0.0.1:9/v1'), {});
  assert.deepEqual(extractCallerAuth({ headers: { authorization: 'Bearer user-key' } }, cfg, 'https://x.example/v1'), { authorization: 'Bearer user-key' });
  freellm.setFallbackKeyProvider(() => 'FALLBACK');
  try {
    assert.deepEqual(extractCallerAuth({ headers: {} }, cfg, 'https://evil.example/v1'), {});
    assert.deepEqual(extractCallerAuth({ headers: {} }, cfg), {});
    assert.deepEqual(extractCallerAuth({ headers: {} }, cfg, 'http://127.0.0.1:31415/v1'), { authorization: 'Bearer FALLBACK' });
    freellm.setFallbackKeyProvider(() => 'FALLBACK', ['api.issuer.example']);
    assert.deepEqual(extractCallerAuth({ headers: {} }, cfg, 'https://api.issuer.example/v1'), { authorization: 'Bearer FALLBACK' });
  } finally { freellm.setFallbackKeyProvider(null); }
});

test('freellm fetchUpstream times out a body that stalls after the headers', async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (u, o) => ({
    ok: true, status: 200,
    text: () => new Promise((_, rej) => o.signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))),
  });
  try {
    const t0 = Date.now();
    const res = await freellm._internal.fetchUpstream('http://127.0.0.1:1/x', {}, 1000);
    await assert.rejects(res.text(), /abort/);
    assert.ok(Date.now() - t0 < 5000);
  } finally { globalThis.fetch = realFetch; }
});
