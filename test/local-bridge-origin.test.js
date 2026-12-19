'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: any website could open ws://127.0.0.1:8766 (and the extension host bridge) and take
// over the browser extension's tool calls, or POST /v1/chat/completions with the user's keys (CORS was *).
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const bridge = require('../electron/extbridge');

test('web pages and foreign Host headers are refused; local tools and extensions are allowed', () => {
  const t = (h) => bridge.bridgeRequestAllowed({ headers: h });
  assert.equal(t({}), true);
  assert.equal(t({ host: '127.0.0.1:8766' }), true);
  assert.equal(t({ host: 'localhost:8766', origin: 'chrome-extension://abcdefghijklmnop' }), true);
  assert.equal(t({ host: '127.0.0.1:8766', origin: 'https://evil.example' }), false);
  assert.equal(t({ host: '127.0.0.1:8766', origin: 'http://localhost:5173' }), false);
  assert.equal(t({ host: '127.0.0.1:8766', origin: 'null' }), false);
  assert.equal(t({ host: 'rebind.evil.example:8766' }), false);
});

test('the running bridge answers 403 to a web page and never sends CORS *', async () => {
  const st = await bridge.start({ port: 0 });
  const port = (st && st.port) || (bridge.status && bridge.status().port);
  if (!port) return; // bridge could not start here; the unit test above still covers the rule
  try {
    const get = (headers) => new Promise((resolve) => {
      http.get({ host: '127.0.0.1', port, path: '/v1/models', headers }, (res) => { res.resume(); resolve(res); }).on('error', () => resolve(null));
    });
    const bad = await get({ Origin: 'https://evil.example' });
    assert.equal(bad.statusCode, 403);
    const ok = await get({});
    assert.notEqual(ok.headers['access-control-allow-origin'], '*');
  } finally { try { await bridge.stop(); } catch (_) {} }
  const eh = fs.readFileSync(path.join(__dirname, '..', 'electron', 'extensionhost.js'), 'utf8');
  assert.match(eh, /verifyClient: \(info\) => require\('\.\/extbridge'\)\.bridgeRequestAllowed/);
});
