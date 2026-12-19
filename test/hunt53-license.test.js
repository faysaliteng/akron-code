'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 53: a signed licence is a 30-day lease (`exp`, website/app/lib/licsign.js). Past it the tier holds for a
// 7-day grace with a notice, then the app works as Free until the server signs a new one; a blob signed before
// `exp` existed counts 30 days from the first time this app saw it, so nobody is locked out at update time.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h53-lic-'));
process.env.AKRON_ACCOUNT_API = 'http://127.0.0.1:9'; // never akroncode.dev; every fetch below is a stub
const test = require('node:test');
const assert = require('node:assert/strict');
const lic = require('../electron/license');

const HOME = process.env.AUTOBOT_HOME;
const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const DAY = 86400e3;
const DID = 'dev-h53-0001';
const now = Date.now();
function sign(payload) {
  const p = Buffer.from(JSON.stringify({ v: 1, uid: 1, em: 'a@b.c', did: DID, act: true, st: 'active', pl: 'monthly', ti: 'pro', end: now + 300 * DAY, iat: now - DAY, ...payload })).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), kp.privateKey).toString('base64url');
}
const st = (signed, extra = {}) => ({ email: 'a@b.c', deviceId: DID, license: { signed, active: true }, ...extra });
const D = (s, t = now) => lic.decide(s, t, [PUB]);
const writeAccount = (extra = {}) => {
  fs.writeFileSync(path.join(HOME, 'device-id'), DID + '\n');
  fs.writeFileSync(path.join(HOME, 'account.json'), JSON.stringify({ deviceId: DID, email: 'a@b.c', ...extra }));
};
const readAccount = () => JSON.parse(fs.readFileSync(path.join(HOME, 'account.json'), 'utf8'));
function withGate(fn) {
  const prev = process.env.AKRON_LICENSE;
  process.env.AKRON_LICENSE = 'on';
  return Promise.resolve().then(fn).finally(() => { if (prev === undefined) delete process.env.AKRON_LICENSE; else process.env.AKRON_LICENSE = prev; });
}

test('fresh licence with exp ahead: unchanged (cached tier, offline label, Free after the period as before)', () => {
  assert.equal(lic.LEASE_GRACE_MS, 7 * DAY);
  assert.deepEqual(D(st(sign({ iat: now - 2 * DAY, exp: now + 28 * DAY }))), { allowed: true, reason: 'cached', tier: 'pro' });
  assert.equal(D(st(sign({ iat: now - 2 * DAY, exp: now + 28 * DAY }), { offline: true })).reason, 'offline');
  assert.equal(D(st(sign({ iat: now - 2 * 3600e3, exp: now + 30 * DAY }))).reason, 'active', 'inside the 6-hour recheck window');
  // Period over inside the lease: the old rules (7-day offline grace from iat, then Free).
  assert.equal(D(st(sign({ iat: now - 2 * DAY, exp: now + 28 * DAY, end: now - DAY }))).reason, 'offline-grace');
  assert.deepEqual(D(st(sign({ iat: now - 9 * DAY, exp: now + 21 * DAY, end: now - DAY }))), { allowed: true, reason: 'needs-check', tier: 'free' });
});

test('past exp but within the 7-day grace: tier kept as lease-grace; past the grace: Free until a check (Lifetime too)', () => {
  const g = D(st(sign({ iat: now - 32 * DAY, exp: now - 2 * DAY })));
  assert.equal(g.reason, 'lease-grace');
  assert.equal(g.tier, 'pro');
  assert.equal(g.allowed, true);
  assert.equal(g.leaseEnd, now - 2 * DAY);
  assert.deepEqual(D(st(sign({ iat: now - 38 * DAY, exp: now - 8 * DAY }))), { allowed: true, reason: 'needs-check', tier: 'free' }, 'grace over: Free, never a block');
  // Lifetime: no end date, but the lease still applies (a blocked licence host no longer means Lifetime forever).
  const life = { st: 'lifetime', pl: 'lifetime', ti: 'lifetime', end: 0 };
  assert.equal(D(st(sign({ ...life, iat: now - 20 * DAY, exp: now + 10 * DAY }))).tier, 'lifetime');
  assert.equal(D(st(sign({ ...life, iat: now - 33 * DAY, exp: now - 3 * DAY }))).reason, 'lease-grace');
  assert.deepEqual(D(st(sign({ ...life, iat: now - 40 * DAY, exp: now - 10 * DAY }))), { allowed: true, reason: 'needs-check', tier: 'free' });
  // A trial past its lease but still inside its period behaves the same.
  const trial = D(st(sign({ st: 'trialing', pl: null, ti: 'trial', iat: now - 31 * DAY, exp: now - DAY, end: now + 5 * DAY })));
  assert.equal(trial.reason, 'lease-grace');
  assert.equal(trial.tier, 'trial');
  // Suspended / inactive answers come first, lease or not.
  assert.equal(D(st(sign({ act: false, st: 'suspended', exp: now - 10 * DAY }))).reason, 'suspended');
  assert.deepEqual(D(st(sign({ act: false, st: 'expired', exp: now - 10 * DAY }))), { allowed: true, reason: 'free', tier: 'free' });
});

test('legacy blob without exp: 30 days from the first sight, never from the future and never before iat', () => {
  const legacy = (extra) => sign({ iat: now - 60 * DAY, ...extra }); // signed long ago, no exp
  const sp = { iat: now - 60 * DAY };
  assert.equal(lic.leaseEndOf({ exp: now + 5 }, {}, now), now + 5, 'exp wins when present');
  assert.equal(lic.leaseEndOf(sp, { licenseSeenAt: now - 10 * DAY }, now), now - 10 * DAY + lic.LEGACY_LEASE_MS);
  assert.equal(lic.leaseEndOf(sp, {}, now), now - 60 * DAY + lic.LEGACY_LEASE_MS, 'no record: counted from the signing time');
  assert.equal(lic.leaseEndOf(sp, { licenseSeenAt: now + DAY }, now), now - 60 * DAY + lic.LEGACY_LEASE_MS, 'a future (edited) time is ignored');
  assert.equal(lic.leaseEndOf(sp, { licenseSeenAt: now - 90 * DAY }, now), now - 60 * DAY + lic.LEGACY_LEASE_MS, 'never before iat');
  assert.deepEqual(D(st(legacy(), { licenseSeenAt: now - 10 * DAY })), { allowed: true, reason: 'cached', tier: 'pro' }, 'first seen 10 days ago: fine');
  assert.equal(D(st(legacy(), { licenseSeenAt: now - 31 * DAY })).reason, 'lease-grace', 'first seen 31 days ago: grace');
  assert.deepEqual(D(st(legacy(), { licenseSeenAt: now - 38 * DAY })), { allowed: true, reason: 'needs-check', tier: 'free' });
  // A legacy blob seen for the first time just now (an update landing on an offline machine) is good for 30 days.
  assert.equal(D(st(legacy({ iat: now - DAY }), {})).reason, 'cached');
  assert.equal(D(st(legacy({ iat: now - DAY }), { licenseSeenAt: now - 20 * DAY })).reason, 'cached', 'seen "before" it was signed: the signing time counts');
});

test('status(): records the first sight of a legacy blob, says so in lease-grace, and asks the server right away', async () => {
  await withGate(async () => {
    lic.configure({ secretstore: null, fetch: async () => { throw new Error('offline'); }, isPackaged: false, testKey: PUB });
    // 1. An older version left a licence without exp and no licenseSeenAt: status() writes the time once.
    writeAccount({ license: { signed: sign({ iat: now - 50 * DAY }), active: true } });
    let s = lic.status();
    assert.equal(s.tier, 'pro');
    assert.equal(s.reason, 'cached');
    const seen = readAccount().licenseSeenAt;
    assert.ok(Math.abs(seen - Date.now()) < 5000, 'first sight recorded');
    assert.equal(s.notice, undefined);
    lic.status();
    assert.equal(readAccount().licenseSeenAt, seen, 'recorded once, not moved');
    // 2. Past the lease, inside the grace: the tier holds and the status carries a visible notice.
    writeAccount({ license: { signed: sign({ iat: now - 33 * DAY, exp: now - 3 * DAY }), active: true }, licenseSeenAt: now - 33 * DAY });
    s = lic.status();
    assert.equal(s.reason, 'lease-grace');
    assert.equal(s.tier, 'pro');
    assert.equal(s.allowed, true);
    assert.equal(s.leaseOverdue, true);
    assert.match(s.notice, /could not reach the licence server/);
    assert.match(s.notice, /Pro licence/);
    assert.match(s.notice, /\b4 more days\b/);
    assert.equal(s.planNeedsCheck, false);
    // 3. Past the grace: Free, with the paused-plan flag the entitlements use, no notice.
    writeAccount({ license: { signed: sign({ iat: now - 40 * DAY, exp: now - 10 * DAY }), active: true }, licenseSeenAt: now - 40 * DAY });
    s = lic.status();
    assert.equal(s.reason, 'needs-check');
    assert.equal(s.tier, 'free');
    assert.equal(s.planNeedsCheck, true);
    assert.equal(s.notice, undefined);
  });
});

test('refresh(): a new licence from the server restarts the lease clock; sign-out clears it', async () => {
  await withGate(async () => {
    const store = new Map([['akron:account-token', 'tok']]);
    const secretstore = { get: (k) => store.get(k) || '', set: (k, v) => store.set(k, v), del: (k) => store.delete(k) };
    writeAccount({ license: { signed: sign({ iat: now - 40 * DAY, exp: now - 10 * DAY }), active: true }, licenseSeenAt: now - 40 * DAY });
    const fresh = sign({ iat: Date.now(), exp: Date.now() + 30 * DAY });
    lic.configure({ secretstore, fetch: async () => ({ ok: true, status: 200, json: async () => ({ user: { email: 'a@b.c', name: 'A' }, active: true, status: 'active', plan: 'monthly', tier: 'pro', signed: fresh }) }), isPackaged: false, testKey: PUB });
    assert.equal(lic.status().tier, 'free', 'before the refresh: Free');
    const s = await lic.refresh();
    assert.equal(s.tier, 'pro');
    assert.equal(s.reason, 'active');
    assert.ok(Math.abs(readAccount().licenseSeenAt - Date.now()) < 5000);
    await lic.signOut();
    assert.equal(readAccount().licenseSeenAt, undefined);
    assert.equal(readAccount().license, undefined);
  });
});
