'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 60 (plans group): defects found in the 1.8.50 plan change (Free forever, Pro = the hosted decision maker).
// Every network call is a stub; nothing reaches akroncode.dev.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt60-plans-'));
process.env.AKRON_ACCOUNT_API = 'http://localhost:9';
const test = require('node:test');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const lic = require('../electron/license');

const ROOT = path.join(__dirname, '..');
const HOME = process.env.AUTOBOT_HOME;
const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const DAY = 86400e3;
const DID = 'dev-hunt60-0001';
const EM = ['b', 'example.com'].join('@');
const KEYS = [PUB];

function sign(payload, { iat = Date.now(), exp = Date.now() + 30 * DAY } = {}) {
  const body = { v: 1, uid: 1, em: EM, did: DID, iat, exp, ...payload };
  const p = Buffer.from(JSON.stringify(body)).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), kp.privateKey).toString('base64url');
}
const FREE = { act: true, st: 'free', pl: 'free', ti: 'free', sk: false, end: 0 };
const PRO = { act: true, st: 'active', pl: 'monthly', ti: 'pro', sk: true, end: Date.now() + 30 * DAY };
function memStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { m, get: (k) => m.get(k) || '', set: (k, v) => m.set(k, v), del: (k) => m.delete(k) };
}
function fakeFetch(answer) {
  const calls = [];
  const f = async (url) => {
    calls.push(String(url));
    const [status, body] = answer(String(url));
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  f.calls = calls;
  return f;
}
async function withLic(opts, fn) {
  const prev = process.env.AKRON_LICENSE;
  process.env.AKRON_LICENSE = 'on';
  lic.configure({ fetch: opts.fetch || fakeFetch(() => [500, { error: 'no' }]), secretstore: opts.store || memStore({ 'akron:account-token': 'tok' }), isPackaged: false, testKey: PUB, version: '1.8.50' });
  try { return await fn(); } finally {
    if (prev === undefined) delete process.env.AKRON_LICENSE; else process.env.AKRON_LICENSE = prev;
    lic.configure({ fetch: globalThis.fetch, secretstore: null, testKey: null });
  }
}

test('hunt60: a Free licence on a computer whose clock reads before the signing time stays plain Free (no needs-check)', () => {
  const iat = Date.now() + 3 * DAY; // the clock is 3 days behind the server
  const state = { email: EM, deviceId: DID, license: { signed: sign(FREE, { iat, exp: iat + 30 * DAY }) } };
  const d = lic.decide(state, Date.now(), KEYS);
  assert.equal(d.reason, 'free');
  assert.equal(d.tier, 'free');
  assert.equal(d.allowed, true);
  // A paid licence keeps the clock check (a rolled-back clock must not extend it).
  const p = lic.decide({ ...state, license: { signed: sign(PRO, { iat, exp: iat + 30 * DAY }) } }, Date.now(), KEYS);
  assert.equal(p.reason, 'needs-check');
  assert.equal(p.tier, 'free');
  // Suspension still wins over Free.
  const s = lic.decide({ ...state, license: { signed: sign({ act: false, st: 'suspended', ti: 'none', sk: false, end: 0 }) } }, Date.now(), KEYS);
  assert.equal(s.allowed, false);
});

test('hunt60: status() of a Free licence with a clock behind asks the server for nothing and flags no plan check', async () => {
  const iat = Date.now() + 3 * DAY;
  fs.writeFileSync(path.join(HOME, 'device-id'), DID + '\n');
  fs.writeFileSync(path.join(HOME, 'account.json'), JSON.stringify({ deviceId: DID, email: EM, license: { signed: sign(FREE, { iat, exp: iat + 30 * DAY }), active: true }, licenseSeenAt: Date.now() }));
  const fetch = fakeFetch(() => [200, {}]);
  await withLic({ fetch }, async () => {
    const st = lic.status();
    assert.equal(st.allowed, true);
    assert.equal(st.reason, 'free');
    assert.equal(st.planNeedsCheck, false);
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(fetch.calls.length, 0, 'no licence request every minute');
  });
});

test('hunt60: an unreadable account.json with the sign-in still held is flagged, and refresh() restores the plan', async () => {
  fs.writeFileSync(path.join(HOME, 'device-id'), DID + '\n');
  fs.writeFileSync(path.join(HOME, 'account.json'), '{"email": "trunc');
  const signed = sign(PRO);
  const fetch = fakeFetch((url) => (url.endsWith('/api/app/license')
    ? [200, { active: true, status: 'active', plan: 'monthly', tier: 'pro', server_key: true, signed, user: { email: EM, name: 'B' } }]
    : [500, { error: 'no' }]));
  await withLic({ fetch }, async () => {
    const st = lic.status();
    assert.equal(st.allowed, false);
    assert.equal(st.stateUnreadable, true, 'the sign-in screen is told to ask the server first');
    const after = await lic.refresh();
    assert.equal(after.allowed, true);
    assert.equal(after.tier, 'pro');
    assert.equal(after.serverKey, true);
    assert.equal(after.stateUnreadable, undefined);
  });
  // Without a held sign-in there is nothing to recover: no flag.
  fs.writeFileSync(path.join(HOME, 'account.json'), '{"email": "trunc');
  await withLic({ store: memStore({}) }, async () => {
    assert.equal(lic.status().stateUnreadable, undefined);
  });
});

test('hunt60: the sign-in screen refreshes on stateUnreadable and no longer says "I\'ve paid"', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/LicenseGate.jsx'), 'utf8');
  assert.match(src, /s0\.gate && \(s0\.email \|\| s0\.stateUnreadable\)/);
  assert.doesNotMatch(src, /I've paid/);
});

test('hunt60: after a licence call finishes, the IPC guard cache is dropped too (not only before it starts)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron/ipc/ipc-features.js'), 'utf8');
  const body = src.slice(src.indexOf('const afterPlanChange'), src.indexOf("ipcMain.handle('autobot:licenseRefresh'"));
  assert.match(body, /require\('\.\.\/license-guard'\)\.invalidate\(\)/);
  // And the guard really keeps a stale answer without it: a call made mid sign-out caches "licensed".
  const guard = require('../electron/license-guard');
  fs.writeFileSync(path.join(HOME, 'device-id'), DID + '\n');
  fs.writeFileSync(path.join(HOME, 'account.json'), JSON.stringify({ deviceId: DID, email: EM, license: { signed: sign(FREE), active: true }, licenseSeenAt: Date.now() }));
  return withLic({}, async () => {
    guard.invalidate();
    assert.equal(guard.licensed(), true);
    fs.writeFileSync(path.join(HOME, 'account.json'), JSON.stringify({ deviceId: DID }));
    assert.equal(guard.licensed(), true, 'cached for 15 s');
    guard.invalidate();
    assert.equal(guard.licensed(), false);
  });
});

test('hunt60: after "Get Pro" or billing, returning to the window checks the licence (once a minute, for 30 minutes)', () => {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, 'src/components/sidebar/AccountMenu.jsx')],
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', logLevel: 'silent',
    external: ['react', 'react/jsx-runtime', 'react-dom'],
  });
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  let t = 1_000_000;
  const c = mod.exports.planReturnCheck({ clock: () => t });
  assert.equal(c.onFocus(), false, 'not armed: no check');
  c.arm();
  assert.equal(c.onFocus(), true, 'first return after opening the billing page');
  t += 10_000; assert.equal(c.onFocus(), false, 'at most once a minute');
  t += 60_000; assert.equal(c.onFocus(), true);
  t += 31 * 60_000; assert.equal(c.onFocus(), false, 'window over');
  const src = fs.readFileSync(path.join(ROOT, 'src/components/sidebar/AccountMenu.jsx'), 'utf8');
  assert.match(src, /Get Pro: Akron’s hosted decision maker', title: PRO_PITCH, onClick: billing\(/);
  assert.match(src, /'Manage account & billing', onClick: billing\(/);
  assert.match(src, /dispatchEvent\(new Event\('akron-license-check'\)\)/);
});
