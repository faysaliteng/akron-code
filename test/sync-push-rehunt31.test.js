'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const os = require('os');
const sync = require('../electron/settings-sync');
const push = require('../electron/push-channels');

function applyUi(local, incoming) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sync31-'));
  process.env.AUTOBOT_HOME = home;
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify({ uiSettings: local }));
  const written = [];
  sync.configure({ now: () => 1, store: { setSettings: (p) => written.push(p) } });
  const r = sync.apply('settings', { uiSettings: incoming }, { device: 'B' });
  return { r, written };
}

test('pulling an empty browserAllowUrls over a non-empty local list is held', () => {
  const { r } = applyUi({ browserAllowUrls: ['https://a.com'] }, { browserAllowUrls: [] });
  assert.ok(r.pending.some((p) => p.sub === 'browserAllowUrls'));
});

test('emptying browserDenyUrls is still held; tightening is not', () => {
  assert.ok(applyUi({ browserDenyUrls: ['x.com'] }, { browserDenyUrls: [] }).r.pending.some((p) => p.sub === 'browserDenyUrls'));
  assert.ok(!applyUi({ browserAllowUrls: ['a.com', 'b.com'] }, { browserAllowUrls: ['a.com'] }).r.pending.some((p) => p.sub === 'browserAllowUrls'));
});

const cfg = { enabled: true, webhook: { enabled: true, url: 'https://hook.invalid/x' } };
const limiter = { tryConsume: () => ({ allowed: true }) };

test('push alert redacts secrets in title and body', async () => {
  const sent = [];
  await push.sendPushAlert({ kind: 'info', title: 'run sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123', body: 'curl -H "Authorization: Bearer sk-abcdefghijklmnopqrstuvwxyz0123456789"', config: cfg, force: true, rateLimiter: limiter, transportFn: async (u, h, b) => { sent.push(b); return { ok: true }; } });
  assert.equal(sent.length, 1);
  assert.ok(!/sk-abcdefghijkl|sk-ant-api03-abcdef/.test(sent[0]), sent[0]);
});

test('short permission ids are single use and expire', () => {
  const answered = [];
  const gate = { answer: (id, o) => { answered.push(id); return { ok: true }; } };
  const sid = push.registerShortPermission('perm-full-1', 'short');
  assert.equal(push.handleInboundPushCommand(`approve ${sid}`, gate).ok, true);
  assert.equal(push.handleInboundPushCommand(`approve ${sid}`, gate).ok, false);
  assert.equal(answered.length, 1);
  const sid2 = push.registerShortPermission('perm-full-2', 'short');
  const real = Date.now;
  Date.now = () => real() + 16 * 60 * 1000;
  try { assert.equal(push.handleInboundPushCommand(`approve ${sid2}`, gate).ok, false); } finally { Date.now = real; }
  assert.equal(answered.length, 1);
});
