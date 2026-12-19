'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const lic = require('../electron/license');
const guard = require('../electron/license-guard');

const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const evil = crypto.generateKeyPairSync('ed25519');
function sign(payload, key = kp.privateKey) {
  const p = Buffer.from(JSON.stringify({ v: 1, uid: 1, em: 'a@b.c', did: 'dev-1', act: true, st: 'trialing', pl: null, end: Date.now() + 20 * 86400e3, iat: Date.now(), ...payload })).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), key).toString('base64url');
}
const st = (signed, extra = {}) => ({ email: 'a@b.c', deviceId: 'dev-1', license: { signed, active: true }, ...extra });
const D = (s, now = Date.now()) => lic.decide(s, now, [PUB]);

test('gate: shipped builds with the release switch cannot be turned off by env', () => {
  assert.strictEqual(lic.gateEnabled({}, true, true), true);
  assert.strictEqual(lic.gateEnabled({ AKRON_LICENSE: 'off' }, true, true), true, 'env bypass ignored in release builds');
  assert.strictEqual(lic.gateEnabled({}, true, false), false, 'release switch off -> no gate');
  assert.strictEqual(lic.gateEnabled({}, false, true), false, 'dev runs');
  assert.strictEqual(lic.gateEnabled({ AKRON_LICENSE: 'on' }, false, false), true);
  assert.strictEqual(require('../package.json').akronLicenseGate, true, 'release switch is on');
});

test('only a signed license for this device and account unlocks', () => {
  const now = Date.now();
  assert.strictEqual(D({}, now).allowed, false);
  assert.strictEqual(D(st(sign({}))).allowed, true);
  assert.strictEqual(D(st(sign({}, evil.privateKey))).reason, 'signed-out', 'forged signature');
  assert.strictEqual(D(st(undefined, { license: { active: true, status: 'lifetime', plan: 'lifetime' } })).reason, 'signed-out', 'hand-edited cache');
  const good = sign({});
  const [p, s] = good.split('.');
  const tampered = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), st: 'lifetime', pl: 'lifetime' })).toString('base64url') + '.' + s;
  assert.strictEqual(D(st(tampered)).reason, 'signed-out', 'payload edited');
  assert.strictEqual(D(st(sign({ did: 'other-device' }))).reason, 'signed-out', 'copied from another device');
  assert.strictEqual(D(st(sign({}), { email: 'x@y.z' })).reason, 'signed-out', 'other account');
});

test('signed decisions: expiry, suspension, offline grace, lifetime, clock tricks', () => {
  const now = Date.now();
  const day = 86400e3;
  // Plans v2: a trial or Pro period that ended leaves the app working as Free, never locked.
  assert.deepStrictEqual(D(st(sign({ act: false, st: 'expired' }))), { allowed: true, reason: 'free', tier: 'free' });
  assert.strictEqual(D(st(sign({ act: false, st: 'suspended' }))).reason, 'suspended');
  assert.strictEqual(D(st(sign({ act: false, st: 'suspended' }))).allowed, false, 'a suspended account is still stopped');
  assert.strictEqual(D(st(sign({ iat: now - 2 * day, end: now - day }), { offline: true }), now).reason, 'offline-grace');
  assert.strictEqual(D(st(sign({ iat: now - 2 * day, end: now - day }), { offline: true }), now).tier, 'trial', 'offline: the tier holds through the grace');
  assert.deepStrictEqual(D(st(sign({ iat: now - 9 * day, end: now - day })), now), { allowed: true, reason: 'needs-check', tier: 'free' }, 'after the 7-day grace: Free until the server answers');
  assert.strictEqual(D(st(sign({ iat: now - 90 * day, st: 'lifetime', pl: 'lifetime', end: 0 }), { offline: true }), now).allowed, true, 'lifetime works offline');
  assert.strictEqual(D(st(sign({ iat: now - 20 * day, st: 'active', pl: 'monthly', end: now + 5 * day }), { offline: true }), now).allowed, true, 'paid month works offline until its end');
  assert.strictEqual(D(st(sign({ iat: now + 10 * day })), now).reason, 'needs-check', 'system clock set back');
  assert.strictEqual(D(st(sign({ iat: now + 10 * day })), now).tier, 'free', 'a clock set back gives Free, never a longer trial');
});

test('Plans v2 tiers from the signed licence: ti when present, else status and plan', () => {
  const T = lic.tierOfPayload;
  assert.strictEqual(T({ ti: 'lifetime', st: 'lifetime', act: true }), 'lifetime');
  assert.strictEqual(T({ ti: 'free', st: 'expired', act: false }), 'free');
  assert.strictEqual(T({ st: 'trialing', act: true }), 'trial');
  assert.strictEqual(T({ st: 'active', pl: 'quarterly', act: true }), 'pro');
  assert.strictEqual(T({ st: 'lifetime', pl: 'lifetime', act: true }), 'lifetime');
  assert.strictEqual(T({ st: 'lifetime', pl: 'comp', act: true }), 'pro', 'a gift counts as Pro');
  assert.strictEqual(T({ st: 'lifetime', pl: 'org_comp', act: true }), 'pro');
  assert.strictEqual(T({ st: 'expired', act: false }), 'free');
  assert.strictEqual(T(null), 'none');
  const now = Date.now();
  assert.strictEqual(D(st(sign({ st: 'active', pl: 'yearly', ti: 'pro', sk: true }))).tier, 'pro');
  assert.strictEqual(D(st(sign({ st: 'lifetime', pl: 'lifetime', end: 0, ti: 'lifetime', sk: false }))).tier, 'lifetime');
  assert.strictEqual(D(st(sign({ iat: now - 8 * 3600e3 }))).tier, 'trial');
});

test('main-process guard: every channel except sign-in needs a license', async () => {
  const handlers = {};
  const fake = { handle: (c, f) => { handlers[c] = f; }, on: (c, f) => { handlers['on:' + c] = f; } };
  const prev = process.env.AKRON_LICENSE;
  process.env.AKRON_LICENSE = 'on';
  process.env.AUTOBOT_HOME = process.env.AUTOBOT_HOME || require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'lic-'));
  try {
    guard.install(fake);
    guard.invalidate();
    fake.handle('autobot:chatOnce', async () => 'ran');
    fake.handle('autobot:licenseStatus', async () => 'status');
    let ran = false; fake.on('autobot:agentStart', () => { ran = true; });
    await assert.rejects(handlers['autobot:chatOnce']({}), /Sign in to Akron Code/);
    assert.strictEqual(await handlers['autobot:licenseStatus']({}), 'status');
    handlers['on:autobot:agentStart']({});
    assert.strictEqual(ran, false);
    assert.throws(() => guard.assertLicensed(), (e) => e.code === 'LICENSE_REQUIRED');
    process.env.AKRON_LICENSE = 'off';
    guard.invalidate();
    assert.strictEqual(await handlers['autobot:chatOnce']({}), 'ran', 'dev runs are not gated');
  } finally { if (prev === undefined) delete process.env.AKRON_LICENSE; else process.env.AKRON_LICENSE = prev; guard.invalidate(); }
});

test('sign-in screen passes the brand seal (logo + Akronlogic.com attribution on screen)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'src/components/LicenseGate.jsx'), 'utf8');
  assert.ok(src.includes('<Logo ') && src.includes('Akronlogic.com'), 'brand-guard needs a visible SVG logo and "Akronlogic.com" text, or packaged builds exit with an integrity error');
});

test('brand seal still verifies (package.json author/name/product unchanged)', () => {
  const r = require('../electron/brand-guard').verifyBrandIntegrity();
  assert.deepStrictEqual(r.problems, [], 'brand-guard would stop the packaged app from starting: ' + r.problems.join('; '));
});
