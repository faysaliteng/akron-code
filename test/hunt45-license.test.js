'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 45: licensing fixes. A token that could not be saved, a lost token, a browser sign-in that gave up on the
// first network hiccup, the device limit in browser sign-in, update channels for a signed-out app, the clock rules
// for Lifetime, an immediate check on needs-check, and the Free message for a paid plan that only needs a check.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h45-lic-'));
process.env.AKRON_ACCOUNT_API = 'http://127.0.0.1:9'; // never akroncode.dev; every fetch below is a stub anyway
const test = require('node:test');
const assert = require('node:assert/strict');
const lic = require('../electron/license');
const ent = require('../electron/entitlements');
const guard = require('../electron/license-guard');

const ROOT = path.join(__dirname, '..');
const HOME = process.env.AUTOBOT_HOME;
const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const DAY = 86400e3;
const DID = 'dev-h45-0001';
function sign(payload) {
  const p = Buffer.from(JSON.stringify({ v: 1, uid: 1, em: 'a@b.c', did: DID, act: true, st: 'active', pl: 'monthly', end: Date.now() + 20 * DAY, iat: Date.now(), ...payload })).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), kp.privateKey).toString('base64url');
}
function memStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { m, get: (k) => m.get(k) || '', set: (k, v) => m.set(k, v), del: (k) => m.delete(k) };
}
function writeAccount(extra = {}) {
  fs.writeFileSync(path.join(HOME, 'device-id'), DID + '\n');
  fs.writeFileSync(path.join(HOME, 'account.json'), JSON.stringify({ deviceId: DID, email: 'a@b.c', ...extra }));
}
const readAccount = () => { try { return JSON.parse(fs.readFileSync(path.join(HOME, 'account.json'), 'utf8')); } catch (_) { return {}; } };
function fakeFetch(script) {
  const calls = [];
  const f = async (url, init) => {
    const p = new URL(url).pathname; const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ p, body });
    const out = script(p, body, calls.length);
    if (out instanceof Error) throw out;
    const [status, j] = out;
    return { ok: status >= 200 && status < 300, status, json: async () => j };
  };
  f.calls = calls;
  return f;
}
function withGate(fn) {
  const prev = process.env.AKRON_LICENSE;
  process.env.AKRON_LICENSE = 'on';
  return Promise.resolve().then(fn).finally(() => { if (prev === undefined) delete process.env.AKRON_LICENSE; else process.env.AKRON_LICENSE = prev; });
}

test('1a: a sign-in whose token cannot be saved fails loudly and stores nothing', async () => {
  fs.rmSync(path.join(HOME, 'account.json'), { force: true });
  const answer = [200, { token: 'akc_tok', user: { email: 'a@b.c' }, license: { signed: sign({}), active: true } }];
  const broken = { get: () => '', set: () => { throw new Error('keychain locked'); }, del: () => {} };
  lic.configure({ fetch: fakeFetch(() => answer), secretstore: broken, isPackaged: false, testKey: PUB });
  for (const r of [await lic.signInPassword('a@b.c', 'pw'), await lic.verifyCode('a@b.c', '123456')]) {
    assert.equal(r.ok, false, 'no success without a stored token');
    assert.equal(r.code, 'token_store_failed');
    assert.match(r.message, /could not save it on this computer/);
  }
  assert.equal(readAccount().email, undefined, 'no account written for a sign-in that did not stick');
  // A store that "accepts" the write but keeps nothing is caught by the read-back.
  const forgetful = { get: () => '', set: () => true, del: () => {} };
  lic.configure({ secretstore: forgetful });
  assert.equal((await lic.signInPassword('a@b.c', 'pw')).code, 'token_store_failed');
  // A working store signs in.
  const ok = memStore();
  lic.configure({ secretstore: ok });
  const good = await lic.signInPassword('a@b.c', 'pw');
  assert.equal(good.ok, true);
  assert.equal(ok.m.get('akron:account-token'), 'akc_tok');
});

test('1b: email + licence on file but no token → needs-sign-in with a message the gate shows (status and refresh)', async () => {
  await withGate(async () => {
    // While the cached licence still allows use, a missing token (maybe a one-off failed read) only adds the
    // message: a paid user is not thrown out.
    writeAccount({ license: { signed: sign({}), active: true } });
    const f = fakeFetch(() => [200, {}]);
    lic.configure({ fetch: f, secretstore: memStore(), isPackaged: false, testKey: PUB });
    const ok = lic.status();
    assert.equal(ok.allowed, true);
    assert.equal(ok.signInAgain, true);
    assert.match(ok.message, /no longer signed in as a@b\.c/);
    // Once the licence needs the server (paid period over), the gate asks to sign in instead of a silent Free.
    writeAccount({ license: { signed: sign({ end: Date.now() - 30 * DAY, iat: Date.now() - 40 * DAY }), active: true } });
    const st = lic.status();
    assert.equal(st.reason, 'needs-sign-in');
    assert.equal(st.allowed, false, 'the sign-in screen shows instead of a silent drop to Free');
    assert.match(st.message, /no longer signed in as a@b\.c/);
    const r = await lic.refresh();
    assert.equal(r.reason, 'needs-sign-in');
    assert.equal(f.calls.length, 0, 'nothing to ask the server without a token');
    // With the token back (and a current licence), the same account is Pro again.
    writeAccount({ license: { signed: sign({}), active: true } });
    lic.configure({ secretstore: memStore({ 'akron:account-token': 'tok' }) });
    const back = lic.status();
    assert.equal(back.reason, 'active');
    assert.equal(back.allowed, true);
    assert.equal(back.tier, 'pro');
  });
  const gate = fs.readFileSync(path.join(ROOT, 'src', 'components', 'LicenseGate.jsx'), 'utf8');
  assert.match(gate, /st\.reason !== 'needs-sign-in'/, 'needs-sign-in shows the sign-in form, not "Check your account"');
  assert.match(gate, /st\.reason !== 'needs-sign-in' \? '' : st\.signInAgain && st\.email\s*\? tf\([^\n]*\n\s*: \(st\.message/);
});

test('2: browser sign-in keeps polling through timeouts, offline, 5xx and 429; only denied/expired/invalid_poll_token end it', async () => {
  const store = memStore();
  const start = (p) => (p.endsWith('/start') ? [200, { user_code: 'ABCD-EFGH', poll_token: 'pt', interval: 3, expires_in: 600, verification_url: 'http://127.0.0.1:9/app/link?code=ABCD-EFGH' }] : null);
  const steps = [new TypeError('fetch failed'), [503, { error: 'maintenance' }], [429, { error: 'rate_limited' }], [500, null],
    [200, { token: 'akc_link', user: { email: 'a@b.c' }, license: { signed: sign({}), active: true } }]];
  let i = 0;
  lic.configure({ fetch: fakeFetch((p) => start(p) || steps[i++]), secretstore: store, isPackaged: false, testKey: PUB });
  assert.equal((await lic.startLink()).ok, true);
  for (let k = 0; k < 4; k++) {
    const r = await lic.pollLink();
    assert.equal(r.ok, false);
    assert.equal(r.pending, true, `transient failure ${k} keeps waiting`);
  }
  const done = await lic.pollLink();
  assert.equal(done.ok, true, 'the same approval still signs in');
  assert.equal(store.m.get('akron:account-token'), 'akc_link');
  for (const [status, code] of [[403, 'denied'], [410, 'expired'], [404, 'invalid_poll_token']]) {
    lic.configure({ fetch: fakeFetch((p) => start(p) || [status, { error: code }]) });
    await lic.startLink();
    const r = await lic.pollLink();
    assert.equal(r.code, code);
    assert.ok(!r.pending);
    assert.equal((await lic.pollLink()).code, 'no_link', `${code} ends the attempt`);
  }
});

test('3: device limit in browser sign-in: the same approval re-polls with replaceOldest, no password needed', async () => {
  const store = memStore();
  const f = fakeFetch((p, body) => {
    if (p.endsWith('/start')) return [200, { user_code: 'ABCD-EFGH', poll_token: 'pt', interval: 3, expires_in: 600, verification_url: 'http://127.0.0.1:9/app/link?code=ABCD-EFGH' }];
    if (!body.replace_oldest) return [409, { error: 'device_limit', limit: 3 }];
    return [200, { token: 'akc_rep', user: { email: 'a@b.c' }, license: { signed: sign({}), active: true } }];
  });
  lic.configure({ fetch: f, secretstore: store, isPackaged: false, testKey: PUB });
  await lic.startLink();
  const lim = await lic.pollLink();
  assert.equal(lim.code, 'device_limit');
  const r = await lic.pollLink({ replaceOldest: true });
  assert.equal(r.ok, true);
  assert.equal(f.calls.at(-1).body.replace_oldest, true);
  assert.equal(f.calls.at(-1).body.poll_token, 'pt', 'same poll token, no new browser approval');
  const gate = fs.readFileSync(path.join(ROOT, 'src', 'components', 'LicenseGate.jsx'), 'utf8');
  assert.match(gate, /licenseLinkPoll\(\{ replaceOldest: true \}\)/);
  assert.match(gate, /setLinkLimit\(Boolean\(r && r\.code === 'device_limit'\)\)/);
  assert.match(gate, /Sign out the oldest computer/);
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  assert.match(preload, /licenseLinkPoll: \(opts\) => ipcRenderer\.invoke\('autobot:licenseLinkPoll', opts \|\| \{\}\)/, 'preload passes the options through');
});

test('4: a signed-out app can check, download and install updates; the sign-in screen offers it', async () => {
  for (const ch of ['autobot:updateCheck', 'autobot:updateDownload', 'autobot:updateApply']) assert.ok(guard.OPEN.has(ch), ch);
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  for (const ch of ['updateCheck', 'updateDownload', 'updateApply']) assert.match(preload, new RegExp(`'autobot:${ch}'`), 'channel names match the preload');
  const handlers = {};
  const fake = { handle: (c, fn) => { handlers[c] = fn; }, on: () => {} };
  await withGate(async () => {
    lic.configure({ secretstore: memStore() });
    fs.rmSync(path.join(HOME, 'account.json'), { force: true });
    guard.install(fake);
    guard.invalidate();
    fake.handle('autobot:updateCheck', async () => 'checked');
    fake.handle('autobot:chatOnce', async () => 'ran');
    // The guard's sender check needs a trusted frame; a stub event stands in for the app's own window.
    const ws = require('../electron/window-security');
    const orig = ws.isAllowedIpcSender; ws.isAllowedIpcSender = () => true;
    try {
      assert.equal(await handlers['autobot:updateCheck']({}), 'checked');
      await assert.rejects(handlers['autobot:chatOnce']({}), /Sign in to Akron Code/);
    } finally { ws.isAllowedIpcSender = orig; guard.invalidate(); }
  });
  const gate = fs.readFileSync(path.join(ROOT, 'src', 'components', 'LicenseGate.jsx'), 'utf8');
  assert.match(gate, /Check for updates/);
  assert.match(gate, /api\(\)\.updateCheck\(\{\}\)/);
  assert.match(gate, /<UpdateLink \/>/);
});

test('5a: Lifetime is exempt from the "signed in the future" clock check; every other licence keeps it', () => {
  const now = Date.now();
  const st = (signed) => ({ email: 'a@b.c', deviceId: DID, license: { signed } });
  const future = now + 3 * DAY; // the clock reads 3 days before the signing time
  const life = lic.decide(st(sign({ st: 'lifetime', pl: 'lifetime', end: 0, iat: future })), now, [PUB]);
  assert.equal(life.tier, 'lifetime');
  assert.notEqual(life.reason, 'needs-check');
  const monthly = lic.decide(st(sign({ iat: future })), now, [PUB]);
  assert.equal(monthly.reason, 'needs-check');
  assert.equal(monthly.tier, 'free');
  const trial = lic.decide(st(sign({ st: 'trialing', pl: 'trial', iat: future })), now, [PUB]);
  assert.equal(trial.reason, 'needs-check');
});

test('5b: needs-check asks the server right away, at most once a minute', async () => {
  writeAccount({ license: { signed: sign({ iat: Date.now() - 30 * DAY, end: Date.now() - 20 * DAY }), active: true } });
  const f = fakeFetch(() => [503, { error: 'maintenance' }]);
  lic.configure({ fetch: f, secretstore: memStore({ 'akron:account-token': 'tok' }), isPackaged: false, testKey: PUB });
  const st = lic.status();
  assert.equal(st.reason, 'needs-check');
  lic.status(); lic.status();
  await new Promise((r) => setTimeout(r, 30));
  const licenseCalls = () => f.calls.filter((c) => c.p === '/api/app/license').length;
  assert.equal(licenseCalls(), 1, 'one immediate check, not one per status()');
  lic.status();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(licenseCalls(), 1, 'debounced inside the minute');
  assert.equal(lic.refreshSoon(Date.now() + lic.NEEDS_CHECK_REFRESH_MS + 1000), true, 'allowed again after a minute');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(licenseCalls(), 2);
  // No token: nothing to ask.
  lic.configure({ secretstore: memStore() });
  assert.equal(lic.refreshSoon(Date.now() + 10 * lic.NEEDS_CHECK_REFRESH_MS), false);
});

test('8: a paid licence that only needs a check is flagged as such, and nothing is locked (every feature is free)', () => {
  writeAccount({ license: { signed: sign({ iat: Date.now() - 30 * DAY, end: Date.now() - 20 * DAY }), active: true } });
  lic.configure({ fetch: fakeFetch(() => [503, {}]), secretstore: memStore({ 'akron:account-token': 'tok' }), isPackaged: false, testKey: PUB });
  const prev = process.env.AKRON_LICENSE;
  process.env.AKRON_LICENSE = 'on';
  let st;
  try { st = lic.status(); } finally { if (prev === undefined) delete process.env.AKRON_LICENSE; else process.env.AKRON_LICENSE = prev; }
  assert.equal(st.tier, 'free');
  assert.equal(st.planNeedsCheck, true);
  assert.equal(st.serverKey, false, 'an unconfirmed licence does not reach the hosted decision maker');
  // 19 Dec 2026: every feature is free, so a licence waiting for its check locks nothing either.
  assert.equal(ent.entitled('media', st), true);
  assert.equal(ent.lockedTool('GenerateImage', {}, st), '');
  assert.equal(ent.lockedChannel('autobot:mediaStudioGenerate', st), null);
  assert.equal(typeof ent.upgradeMessage, 'undefined', 'no upgrade message any more');
});

test('gate: a code_required answer (many wrong passwords for the account) moves to the email-code step', () => {
  const gate = fs.readFileSync(path.join(ROOT, 'src', 'components', 'LicenseGate.jsx'), 'utf8');
  assert.match(gate, /r\.code === 'code_required'\) \{ setEmail\(em\); setMode\('code'\); setStep\('code'\);/);
});
