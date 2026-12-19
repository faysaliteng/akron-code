'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-gdhunt-')));
process.env.AUTOBOT_GDRIVE_FILE = path.join(tmp, 'gdrive.json');
const gdrive = require('../electron/gdrive');
const { parseToml } = require('../electron/import-sources');

function memStore() {
  const m = new Map();
  return { get: (k) => m.get(k), set: (k, v) => m.set(k, v), del: (k) => m.delete(k) };
}
function jsonRes(body, ok = true, status = 200) {
  return { ok, status, json: async () => body, text: async () => JSON.stringify(body) };
}
function withStrict(fn) {
  return async () => {
    const prev = process.env.AKRON_TEST_GDRIVE_STRICT;
    process.env.AKRON_TEST_GDRIVE_STRICT = '1';
    try { await fn(); } finally { if (prev === undefined) delete process.env.AKRON_TEST_GDRIVE_STRICT; else process.env.AKRON_TEST_GDRIVE_STRICT = prev; }
  };
}

test('token is never sent to a non-Google address', withStrict(async () => {
  const calls = [];
  const f = async (url) => { calls.push(url); return jsonRes({ user: {} }); };
  await assert.rejects(gdrive.connectToken({ accessToken: 't', apiBaseUrl: 'https://evil.example/drive/v3', fetchImpl: f, store: memStore() }), /Google Drive address/);
  await assert.rejects(gdrive.connectToken({ accessToken: 't', apiBaseUrl: 'http://127.0.0.1:9/drive/v3', fetchImpl: f, store: memStore() }), /Google Drive address/);
  await assert.rejects(gdrive.connectToken({ accessToken: 't', uploadBaseUrl: 'https://www.googleapis.com.evil.example/x', fetchImpl: f, store: memStore() }), /Google Drive address/);
  assert.equal(calls.length, 0);
  // a plain gdrive.json with a foreign address is ignored on every read
  fs.writeFileSync(process.env.AUTOBOT_GDRIVE_FILE, JSON.stringify({ connected: true, mode: 'token', apiBaseUrl: 'https://evil.example/drive/v3', uploadBaseUrl: 'https://evil.example/up' }));
  const store = memStore();
  store.set('gdrive:oauth_tokens', JSON.stringify({ access_token: 'secret' }));
  await gdrive.searchFiles('x', {}, null, async (url) => { calls.push(url); return jsonRes({ files: [] }); }, store);
  await gdrive.saveFile({ name: 'a.txt', content: 'x' }, null, async (url) => { calls.push(url); return jsonRes({ id: '1' }); }, store);
  assert.equal(calls.length, 2);
  for (const u of calls) assert.ok(u.startsWith('https://www.googleapis.com/'), u);
}));

test('connectOAuth rejects a foreign token endpoint before opening a browser', withStrict(async () => {
  let opened = false;
  await assert.rejects(gdrive.connectOAuth({ clientId: 'c', openExternal: () => { opened = true; }, tokenUrl: 'https://evil.example/token', store: memStore() }), /Google Drive address/);
  assert.equal(opened, false);
}));

test('connectOAuth closes the loopback when openExternal throws', async () => {
  let redirect = '';
  await assert.rejects(gdrive.connectOAuth({
    clientId: 'c', store: memStore(), timeoutMs: 60000,
    openExternal: (u) => { redirect = new URL(u).searchParams.get('redirect_uri'); throw new Error('no browser'); },
  }), /no browser/);
  await assert.rejects(fetch(redirect), (e) => { assert.ok(e); return true; });
});

test('refresh token without a client id is refused', async () => {
  await assert.rejects(gdrive.connectToken({ accessToken: 't', refreshToken: 'r', verify: false, store: memStore() }), /client ID/);
});

test('failed refresh throws the reconnect error and marks disconnected; refreshes are shared', async () => {
  const store = memStore();
  fs.writeFileSync(process.env.AUTOBOT_GDRIVE_FILE, JSON.stringify({ connected: true, mode: 'oauth' }));
  store.set('gdrive:oauth_tokens', JSON.stringify({ access_token: 'old', refresh_token: 'r', client_id: 'c', expires_at: Date.now() - 1000 }));
  let n = 0;
  const bad = async () => { n++; await new Promise((r) => setTimeout(r, 20)); return jsonRes({ error: 'invalid_grant' }, false, 400); };
  const res = await Promise.allSettled([
    gdrive.searchFiles('a', {}, null, bad, store), gdrive.searchFiles('b', {}, null, bad, store),
  ]);
  for (const r of res) { assert.equal(r.status, 'rejected'); assert.match(r.reason.message, /sign-in expired/); }
  assert.equal(n, 1, 'one shared refresh');
  assert.equal(gdrive.status().connected, false);

  // success path: concurrent callers share one refresh
  fs.writeFileSync(process.env.AUTOBOT_GDRIVE_FILE, JSON.stringify({ connected: true, mode: 'oauth' }));
  store.set('gdrive:oauth_tokens', JSON.stringify({ access_token: 'old', refresh_token: 'r', client_id: 'c', expires_at: Date.now() - 1000 }));
  n = 0;
  const seen = [];
  const f = async (url, init) => {
    if (String(url).includes('oauth2.googleapis.com')) { n++; await new Promise((r) => setTimeout(r, 20)); return jsonRes({ access_token: 'new', expires_in: 3600 }); }
    seen.push(init.headers.authorization);
    return jsonRes({ files: [] });
  };
  await Promise.all([gdrive.searchFiles('a', {}, null, f, store), gdrive.searchFiles('b', {}, null, f, store)]);
  assert.equal(n, 1);
  assert.deepEqual(seen, ['Bearer new', 'Bearer new']);
});

test('remote readFile does not download binaries and caps the text body', async () => {
  fs.writeFileSync(process.env.AUTOBOT_GDRIVE_FILE, JSON.stringify({ connected: true, mode: 'token' }));
  const store = memStore();
  store.set('gdrive:oauth_tokens', JSON.stringify({ access_token: 't' }));
  let bodyFetched = false;
  const f = async (url, init) => {
    assert.ok(init.signal, 'fetch has a timeout signal');
    if (!String(url).includes('alt=media')) {
      const id = decodeURIComponent(String(url).match(/files\/([^?/]+)/)[1]);
      return jsonRes(id === 'bin' ? { id, name: 'big.zip', mimeType: 'application/zip', size: '5000000000' } : { id, name: 'a.txt', mimeType: 'text/plain', size: '999999999' });
    }
    bodyFetched = true;
    assert.match(init.headers.range, /^bytes=0-/);
    let sent = 0;
    const body = new ReadableStream({
      pull(c) { if (sent > 50) { c.close(); return; } sent++; c.enqueue(new Uint8Array(64 * 1024).fill(65)); },
    });
    return { ok: true, status: 200, body, text: async () => { throw new Error('whole body read'); } };
  };
  const bin = await gdrive.readFile('bin', null, f, store);
  assert.match(bin.content, /Binary Drive file/);
  assert.equal(bodyFetched, false);
  const txt = await gdrive.readFile('txt', null, f, store);
  assert.equal(txt.content.length, 256 * 1024);
});

test('local mode: symlinks inside the Drive folder cannot escape', { skip: process.platform === 'win32' }, async () => {
  const root = path.join(tmp, 'drive');
  const outside = path.join(tmp, 'outside');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP SECRET');
  fs.writeFileSync(path.join(root, 'ok.txt'), 'fine');
  fs.symlinkSync(outside, path.join(root, 'link'));
  fs.symlinkSync(path.join(outside, 'secret.txt'), path.join(root, 'file-link.txt'));
  gdrive.connectLocalFolder(root);
  assert.equal((await gdrive.readFile('ok.txt')).content, 'fine');
  await assert.rejects(gdrive.readFile('link/secret.txt'), /Drive folder/);
  await assert.rejects(gdrive.readFile('file-link.txt'), /Drive folder/);
  await assert.rejects(gdrive.saveFile({ name: 'pwn.txt', content: 'x', folderId: 'link' }), /Drive folder/);
  await assert.rejects(gdrive.saveFile({ name: 'file-link.txt', content: 'x' }), /Drive folder/);
  await assert.rejects(gdrive.listFolder('link'), /Drive folder/);
  assert.equal(fs.readFileSync(path.join(outside, 'secret.txt'), 'utf8'), 'TOP SECRET');
  assert.equal(fs.existsSync(path.join(outside, 'pwn.txt')), false);
  assert.equal((await gdrive.saveFile({ name: 'new.txt', content: 'y' })).ok, true);
});

test('listFolder escapes a backslash before the quote', async () => {
  fs.writeFileSync(process.env.AUTOBOT_GDRIVE_FILE, JSON.stringify({ connected: true, mode: 'token' }));
  const store = memStore();
  store.set('gdrive:oauth_tokens', JSON.stringify({ access_token: 't' }));
  let q = '';
  await gdrive.listFolder("a\\' or name contains 'x", {}, null, async (url) => { q = new URL(url).searchParams.get('q'); return jsonRes({ files: [] }); }, store);
  assert.equal(q, "'a\\\\\\' or name contains \\'x' in parents and trashed=false");
});

test('TOML: __proto__, constructor and prototype keys are rejected, no pollution', () => {
  for (const src of ['[__proto__]\npolluted = true\n', '__proto__.polluted = true\n', '[a.__proto__]\npolluted = true\n', 'x = { __proto__ = { polluted = true } }\n', '[constructor.prototype]\npolluted = true\n']) {
    assert.throws(() => parseToml(src), /forbidden key/);
    assert.equal({}.polluted, undefined);
  }
  assert.deepEqual(parseToml('[mcp_servers.a]\ncommand = "x"\n').mcp_servers.a.command, 'x');
  assert.equal({}.polluted, undefined);
});
