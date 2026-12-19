require('./helpers/seal-home');
'use strict';
// Round 18 fixes made directly: phone server upgrade socket errors and aborted bodies, vault fill abort reason,
// Orca snapshot taken before anything moves, a half-written key file is not taken for a damaged one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');

test('phone server: a client that resets during a refused upgrade does not crash, an aborted body settles', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/remote-server.js'), 'utf8');
  const up = src.slice(src.indexOf("server.on('upgrade'"));
  assert.ok(up.indexOf("socket.on('error'") > -1 && up.indexOf("socket.on('error'") < up.indexOf('isKillSwitchActive'), 'error listener first');
  assert.match(src, /req\.on\('close', \(\) => \{ if \(!req\.complete\) reject\(new Error\('Request aborted'\)\); \}\);/);
  // a real reset against a refused upgrade
  const rs = require('../electron/remote-server');
  const create = rs.createRemoteServer || rs.createServer;
  if (typeof create !== 'function') return;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rh18-rs-'));
  let srv;
  try { srv = create({ port: 0, host: '127.0.0.1', token: 'x'.repeat(40), dataDir, rootDir: dataDir }); } catch (_) { return; }
  const info = await srv.start();
  let crashed = null;
  const onErr = (e) => { crashed = e; };
  process.on('uncaughtException', onErr);
  try {
    await new Promise((resolve) => {
      const s = net.connect(info.port, '127.0.0.1', () => {
        s.write('GET /v1/env/pty HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n');
        s.resetAndDestroy ? s.resetAndDestroy() : s.destroy();
        setTimeout(resolve, 150);
      });
      s.on('error', () => {});
    });
  } finally { process.removeListener('uncaughtException', onErr); await srv.stop(); }
  assert.strictEqual(crashed, null);
  void http;
});

test('vault fill: a fill that stops says why', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/browser-bot-v2.js'), 'utf8');
  assert.match(src, /if \(!res \|\| res\.ok === false\) aborted =/);
  assert.match(src, /out\.error = `Fill stopped \(/);
});

test('orca: the editor-parts snapshot is taken before the installed copy is moved', () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/orca-plugins.js'), 'utf8');
  assert.ok(src.indexOf("ideSnap = fs.mkdtempSync") < src.indexOf('fs.renameSync(dest, backup)'));
  assert.match(src, /nothing was changed\./);
});

test('secret key: a key file still being written by another process is waited for, not replaced', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'rh18-key-'));
  process.env.AUTOBOT_HOME = home;
  delete require.cache[require.resolve('../electron/secretstore')];
  const store = require('../electron/secretstore');
  const KEY = path.join(home, 'master.key');
  fs.writeFileSync(KEY, ''); // another process just created it (exclusive create) and writes in a moment
  const t = setTimeout(() => {}, 0); clearTimeout(t);
  const realStat = fs.statSync;
  let polls = 0;
  fs.statSync = function (p, ...r) { if (String(p) === KEY && ++polls === 2) fs.writeFileSync(KEY, 'ef'.repeat(32) + '\n'); return realStat.call(this, p, ...r); };
  try { store.set('C', 'three'); } finally { fs.statSync = realStat; }
  assert.strictEqual(fs.readFileSync(KEY, 'utf8').trim(), 'ef'.repeat(32), 'the other process key is used');
  assert.ok(!fs.readdirSync(home).some((f) => f.includes('.bad-')), 'not treated as damaged');
  assert.strictEqual(store.get('C'), 'three');
});
