'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const rs = require('../electron/remote-server');
const pi = require('../electron/phone-invite');

const PAIRING = { roomId: 'ab'.repeat(16), secret: 'S'.repeat(43), enabled: true };
const mk = () => {
  const sockets = [];
  const wsFactory = () => { const s = { sent: [], on() {}, send: (t) => s.sent.push(t), close() {} }; sockets.push(s); return s; };
  const timers = { setTimeout: () => ({}), clearTimeout() {} };
  return { sockets, inv: pi.createInvites({ readPairing: () => PAIRING, wsFactory, timers }) };
};

test('kill switch: no invite is made while it is on', () => {
  rs.setKillSwitch(true);
  try {
    const { inv } = mk();
    assert.strictEqual(inv.qr().off, true);
    assert.strictEqual(inv.link().off, true);
    assert.strictEqual(inv.status().open, 0);
  } finally { rs.setKillSwitch(false); }
});

test('kill switch: closeAll on the listener voids open invites; a late join is refused', async () => {
  const { inv } = mk();
  inv.qr(); inv.link();
  assert.strictEqual(inv.status().open, 2);
  const off = rs.onKillSwitch((a) => { if (a) inv.closeAll(); });
  rs.setKillSwitch(true);
  try { assert.strictEqual(inv.status().open, 0); } finally { rs.setKillSwitch(false); off(); }
  assert.strictEqual(inv.qr().off, undefined, 'works again once cleared');
  inv.closeAll();
});

test('ipc-phone wires the kill switch (listener + both handlers)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-phone.js'), 'utf8');
  assert.match(src, /onKillSwitch\([^)]*\)/);
  assert.match(src, /invites\.closeAll\(\)/);
  assert.strictEqual((src.match(/if \(killed\(\)\) return \{ ok: false, error: KILL_ERR \}/g) || []).length, 2);
  assert.match(src, /Remote access is switched off \(kill switch\)/);
});
