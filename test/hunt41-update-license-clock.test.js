'use strict';
// hunt 41: an expired licence must not come back by setting the clock back between its signing and its end.
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const lic = require('../electron/license');

const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const DAY = 86400e3;
function sign(payload) {
  const p = Buffer.from(JSON.stringify({ v: 1, uid: 1, em: 'a@b.c', did: 'dev-1', act: true, st: 'active', pl: 'monthly', end: 0, iat: 0, ...payload })).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), kp.privateKey).toString('base64url');
}
const st = (signed, extra = {}) => ({ email: 'a@b.c', deviceId: 'dev-1', license: { signed, active: true }, ...extra });
const D = (s, now) => lic.decide(s, now, [PUB]);

const T0 = Date.UTC(2026, 11, 1);
const iat = T0, end = T0 + 10 * DAY;
const signed = sign({ iat, end });

test('baseline: inside the paid period it is Pro, after the end it falls back to needs-check (Free)', () => {
  assert.equal(D(st(signed), T0 + 3 * DAY).tier, 'pro');
  assert.equal(D(st(signed), T0 + 3 * DAY).allowed, true);
  const late = D(st(signed), T0 + 20 * DAY);
  assert.equal(late.tier, 'free');
  assert.equal(late.allowed, true, 'never locked out');
});

test('clock set back after the licence expired: the high-water mark forces needs-check, never a block', () => {
  const hw = T0 + 20 * DAY; // this device already saw a time past the end
  const rolled = D(st(signed, { hw }), T0 + 3 * DAY);
  assert.equal(rolled.allowed, true);
  assert.equal(rolled.reason, 'needs-check');
  assert.equal(rolled.tier, 'free');
  // The editable offline flag cannot extend access either.
  const off = D(st(signed, { hw, offline: true }), T0 + 3 * DAY);
  assert.equal(off.tier, 'free');
});

test('small clock drift under the tolerance is not a rollback; a lifetime licence is never downgraded', () => {
  const now = T0 + 3 * DAY;
  assert.equal(D(st(signed, { hw: now + 5 * 60e3 }), now).tier, 'pro');
  const life = sign({ iat, st: 'lifetime', pl: 'lifetime', end: 0 });
  assert.equal(D(st(life, { hw: now + 30 * DAY }), now).tier, 'lifetime');
});

test('status() keeps a high-water mark that survives, and an online check resets it', () => {
  const store = new Map();
  lic.configure({ secretstore: { get: (k) => store.get(k) || '', set: (k, v) => store.set(k, v), del: (k) => store.delete(k) } });
  const t = Date.now();
  lic.resetHighWater(t);
  assert.equal(Number(store.get('akron:license-highwater')), t);
  const future = t + 30 * DAY;
  assert.ok(lic.noteTime(future) >= future, 'moves forward');
  assert.equal(lic.noteTime(t + DAY) >= future, true, 'never moves back when the clock does');
  assert.ok(Number(store.get('akron:license-highwater')) >= future);
  lic.resetHighWater(t); // a successful online check
  assert.equal(Number(store.get('akron:license-highwater')), t);
  lic.configure({ secretstore: null });
});
