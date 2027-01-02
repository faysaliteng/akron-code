'use strict';
// Akron Code account & license (akroncode.dev). Every user signs in with an Akron
// account; the app asks the account server which plan it has. Every app feature is free (owner,
// 19 Dec 2026); Pro ($10/month or $96/year) adds only Akron's hosted decision maker (route()/rank()
// below, signed flag `sk`). Lifetime and trials sold before keep working as they were. The device
// token lives in the secret store; the last good answer is cached so a short network outage never locks anyone out (7 days).
//
// Server API (website/app): POST /api/app/auth/start {email} → code by email;
// POST /api/app/auth/verify {email, code, device_name, device_id} → {token, user, license};
// POST /api/app/auth/password {email, password, device_name, device_id} → same;
// GET  /api/app/license (Bearer) → {active, status, plan, trial_ends_at, paid_until, days_left, user}.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// Licenses are Ed25519-signed by akroncode.dev (website/app/lib/licsign.js). Only the
// public key ships here, so neither an edited account.json nor a fake server unlocks the app.
const PROD_KEY = 'MCowBQYDK2VwAyEAyY/Sz2jl1CdTmUGPzhflu4w2U7Omk5XW3OPF8KzRAyo=';
// Local development server only (loopback API); its private key never leaves the developer's machine.
const DEV_KEY = 'MCowBQYDK2VwAyEAcyhaO5RDpMTUm7+wbjzsNFijsuIRMVNmhFeLJVNoDeY=';
const OFFLINE_GRACE_MS = 7 * 24 * 3600 * 1000;
const RECHECK_MS = 6 * 3600 * 1000;
// Hunt 53: a signed licence is a 30-day lease (payload `exp`, website/app/lib/licsign.js). Online, the app renews it
// every 6 hours, so nobody notices; a device kept away from the licence server (a blocked host after a refund,
// chargeback or seat removal) keeps its tier for LEASE_GRACE_MS past the lease, with a notice, then works as Free
// until a check succeeds. A blob signed before `exp` existed counts 30 days from the first time this app saw it.
const LEGACY_LEASE_MS = 30 * 24 * 3600 * 1000;
const LEASE_GRACE_MS = 7 * 24 * 3600 * 1000;
const TOKEN_KEY = 'akron:account-token';
const HIGHWATER_KEY = 'akron:license-highwater';
// A clock that reads earlier than the latest time this device has already seen by more than this is a rollback
// (NTP steps and DST never come close; the 15 minutes also cover a laptop waking with a drifted clock).
const CLOCK_ROLLBACK_TOLERANCE_MS = 15 * 60 * 1000;

const home = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
const stateFile = () => path.join(home(), 'account.json');
const apiBase = () => String(process.env.AKRON_ACCOUNT_API || 'https://akroncode.dev').replace(/\/$/, '');

let deps = { secretstore: null, fetch: globalThis.fetch, version: '0.0.0', isPackaged: false, testKey: null }; // main.js configures the real values first thing
function configure(d = {}) { deps = { ...deps, ...d }; }

const deviceIdFile = () => path.join(home(), 'device-id');
function readDeviceIdFile() {
  try { const v = fs.readFileSync(deviceIdFile(), 'utf8').trim(); return /^[A-Za-z0-9_-]{8,80}$/.test(v) ? v : ''; } catch (_) { return ''; }
}
function writeDeviceIdFile(id) {
  try {
    fs.mkdirSync(path.dirname(deviceIdFile()), { recursive: true });
    const tmp = deviceIdFile() + '.tmp';
    fs.writeFileSync(tmp, id + '\n', { mode: 0o600 });
    fs.renameSync(tmp, deviceIdFile());
  } catch (_) { /* best effort: account.json still carries it */ }
}
// A missing file is a fresh install ({}). Any other read or parse error must never look like one:
// the device id would be re-minted and the signed licence (bound to the old id) would stop matching
// for good. A bad file is kept as account.json.bad; the result is flagged (non-enumerable _bad) so
// callers don't write an empty state over a file that was only unreadable for a moment.
function readState() {
  let s;
  try {
    s = JSON.parse(fs.readFileSync(stateFile(), 'utf8'));
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new SyntaxError('account.json is not an object');
  } catch (e) {
    s = {};
    if (!e || e.code !== 'ENOENT') {
      if (e instanceof SyntaxError) { try { fs.copyFileSync(stateFile(), stateFile() + '.bad'); } catch (_) {} }
      Object.defineProperty(s, '_bad', { value: true, enumerable: false });
    }
  }
  const id = readDeviceIdFile();
  if (id) s.deviceId = id;
  return s;
}
// The latest time this device has seen. Kept in the secret store (not account.json, which a user can edit),
// with account.json only as a fallback where no secret store exists; the larger of the two counts.
let hwCache = 0, hwWrittenAt = 0;
function readHighWater() {
  let v = 0;
  try { const raw = deps.secretstore ? deps.secretstore.get(HIGHWATER_KEY) : ''; const n = Number(raw); if (Number.isFinite(n) && n > 0) v = n; } catch (_) {}
  if (!deps.secretstore) { try { const n = Number(readState().hw); if (Number.isFinite(n) && n > v) v = n; } catch (_) {} }
  return Math.max(v, hwCache);
}
function saveHighWater(t, force = false) {
  hwCache = t;
  if (!force && t - hwWrittenAt < 60 * 1000) return; // at most one write a minute
  hwWrittenAt = t;
  try {
    if (deps.secretstore) deps.secretstore.set(HIGHWATER_KEY, String(t));
    else { const s = readState(); if (!s._bad) { s.hw = t; writeState(s); } }
  } catch (_) {}
}
/** Moves the high-water mark forward to `now` (never back); returns the mark to judge `now` against. */
function noteTime(now = Date.now()) {
  const hw = readHighWater();
  if (now >= hw - CLOCK_ROLLBACK_TOLERANCE_MS && now > hw) saveHighWater(now);
  return Math.max(hw, hwCache);
}
/** After a successful online check the server has vouched for the licence: the mark restarts from this clock. */
function resetHighWater(now = Date.now()) { hwCache = 0; hwWrittenAt = 0; saveHighWater(now, true); }
function writeState(s) {
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  const tmp = stateFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, stateFile());
}
let mintedDeviceId = false; // this process made up a fresh id: the old one (file and account.json) was lost
function deviceId() {
  const s = readState();
  const fromFile = readDeviceIdFile();
  if (fromFile) return fromFile;
  if (s.deviceId) { writeDeviceIdFile(s.deviceId); return s.deviceId; }
  const id = crypto.randomUUID();
  mintedDeviceId = true;
  writeDeviceIdFile(id);
  if (!s._bad) { s.deviceId = id; writeState(s); } // never overwrite a file that could not be read
  return id;
}
/** Adopt the device id the server signed into the licence (kept in both places). */
function adoptDeviceId(id) {
  writeDeviceIdFile(id);
  const s = readState();
  if (!s._bad) { s.deviceId = id; writeState(s); }
}
const deviceName = () => `${os.hostname().replace(/\.local$/, '')} (${process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux'})`;
const getToken = () => { try { return deps.secretstore ? deps.secretstore.get(TOKEN_KEY) || '' : ''; } catch (_) { return ''; } };
// Hunt 45: returns whether the token is really kept (read back). It swallowed every write error before, so a
// sign-in "worked", nothing was stored, and the paid account quietly dropped to Free after the grace period.
const setToken = (t) => {
  try {
    if (!deps.secretstore) return false;
    if (!t) { deps.secretstore.del(TOKEN_KEY); return true; }
    deps.secretstore.set(TOKEN_KEY, t);
    return deps.secretstore.get(TOKEN_KEY) === t;
  } catch (_) { return false; }
};
const TOKEN_STORE_FAILED = 'Your account accepted the sign-in, but Akron Code could not save it on this computer (the secure store refused it). Nothing changed. Restart Akron Code and sign in again; if it keeps happening, write to support@akroncode.dev.';
/** After a successful sign-in answer: keep the token, or fail loudly (never report success without it). */
function finishSignIn(j) {
  if (!j || !j.token || !setToken(j.token)) return { ok: false, code: 'token_store_failed', message: TOKEN_STORE_FAILED };
  const done = { ok: true, ...status(store(j.user, j.license)) };
  tellSignedIn();
  return done;
}

/** Whether the gate applies at all (pure; tested). Dev runs and CI can turn it off. */
function gateEnabled(env = process.env, isPackaged = deps.isPackaged, releaseSwitch = releaseGateSwitch()) {
  // A shipped build with the release switch on can't be talked out of the gate.
  if (isPackaged && releaseSwitch) return true;
  if (env.AKRON_LICENSE === 'off') return false;
  if (env.AKRON_LICENSE === 'on') return true;
  // Release switch (package.json "akronLicenseGate"): turned on only once the account
  // server is live, so no build can lock its users out before they can sign up.
  return !!isPackaged && releaseSwitch;
}
function releaseGateSwitch() { try { return require('../package.json').akronLicenseGate === true; } catch (_) { return false; } }

function trustedKeys() {
  const keys = [PROD_KEY];
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(apiBase())) keys.push(DEV_KEY);
  if (!deps.isPackaged && deps.testKey) keys.push(deps.testKey);
  return keys;
}
/** Verifies a signed license; returns its payload or null (pure given keys; tested). */
function verifySigned(signed, keys = trustedKeys()) {
  const [p, sig] = String(signed || '').split('.');
  if (!p || !sig) return null;
  for (const k of keys) {
    try {
      const pub = crypto.createPublicKey({ key: Buffer.from(k, 'base64'), format: 'der', type: 'spki' });
      if (crypto.verify(null, Buffer.from(p), pub, Buffer.from(sig, 'base64url'))) return JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
    } catch (_) { /* try the next key */ }
  }
  return null;
}

const TIERS = ['trial', 'pro', 'lifetime', 'free'];
/**
 * The tier a signed licence names. Newer licences carry it (ti); older ones are read from their status and
 * plan. Every tier has every feature (19 Dec 2026); the tier only labels the plan. Whether Akron's hosted
 * decision maker is included is the separate signed flag `sk` (serverKeyOf). (tested)
 */
function tierOfPayload(sp) {
  if (!sp) return 'none';
  if (TIERS.includes(sp.ti)) return sp.ti;
  if (sp.st === 'trialing') return 'trial';
  if (sp.st === 'lifetime') return sp.pl === 'comp' || sp.pl === 'org_comp' ? 'pro' : 'lifetime';
  if (sp.st === 'active') return 'pro';
  return sp.act ? 'pro' : 'free';
}

/**
 * Pro's one extra: may this signed licence use Akron's hosted decision maker (license.route()/rank())? The
 * signed `sk` flag says so; a payload from before `sk` existed falls back to "a Pro tier". Only while the
 * licence decision still grants a paid tier (a lapsed or unconfirmed licence is Free here). (pure; tested)
 */
function serverKeyOf(sp, d) {
  if (!sp || !d || !d.allowed || d.tier === 'free' || d.tier === 'none') return false;
  return typeof sp.sk === 'boolean' ? sp.sk : d.tier === 'pro';
}

/** The Pro period a signed licence names ('monthly', 'quarterly', 'yearly'), else ''. Shown in the account menu. */
const PRO_PERIODS = ['monthly', 'quarterly', 'yearly'];
function proPeriodOf(sp) {
  if (!sp) return '';
  const pl = String(sp.pl || '');
  if (PRO_PERIODS.includes(pl)) return pl;
  if (pl === 'org_monthly') return 'monthly';
  if (pl === 'org_yearly') return 'yearly';
  return '';
}

/**
 * When the signed licence's lease ends: its `exp`, or for a blob from before Hunt 53, 30 days from the first time
 * this app saw it (state.licenseSeenAt, written by status()/store()). That time is never taken earlier than the
 * signing time (`iat`, signed) nor from the future (an edited account.json gains nothing); with no usable value the
 * signing time counts. (pure; tested)
 */
function leaseEndOf(sp, state, now = Date.now()) {
  if (Number.isFinite(sp.exp) && sp.exp > 0) return sp.exp;
  const iat = Number(sp.iat) || 0;
  const seen = Number(state && state.licenseSeenAt);
  const first = Number.isFinite(seen) && seen > 0 && seen <= now ? Math.max(seen, iat) : iat;
  return first + LEGACY_LEASE_MS;
}

/** May the app be used, given the cached state, and with which tier? Only the signed license counts. (tested) */
function decide(state, now = Date.now(), keys = trustedKeys()) {
  if (!state || !state.email || !state.license) return { allowed: false, reason: 'signed-out', tier: 'none' };
  const sp = verifySigned(state.license.signed, keys);
  if (!sp || sp.v !== 1 || sp.did !== state.deviceId || String(sp.em || '').toLowerCase() !== String(state.email).toLowerCase()) return { allowed: false, reason: 'signed-out', tier: 'none' };
  // Fields below come from the signed payload, never from the editable cache.
  const lic = { active: sp.act, status: sp.st, plan: sp.pl, end: sp.end };
  if (lic.status === 'suspended' || lic.status === 'unverified') return { allowed: false, reason: lic.status === 'suspended' ? 'suspended' : 'signed-out', tier: 'none' };
  // After a trial or a Pro period the app keeps working as Free: an account in good standing is never
  // locked out, and Free has every feature (only Akron's hosted decision maker is Pro).
  const forever = lic.status === 'lifetime' || lic.plan === 'lifetime';
  // A Free licence (19 Dec 2026: act:true, st/pl/ti 'free', end 0) has nothing to renew or expire: it is Free
  // until the server signs something else, and never "needs a check" (which would show a renewal notice).
  // Hunt 60: checked before the clock test below. A computer whose clock reads before the signing time (a dead
  // CMOS battery, a wrong time zone) turned a Free licence into 'needs-check': planNeedsCheck, and a licence
  // request plus an account.json write every minute for ever (the fresh licence is signed "in the future" too).
  if (!lic.active || lic.status === 'free' || sp.ti === 'free') return { allowed: true, reason: 'free', tier: 'free' };
  // Clock set back before the signing time. Hunt 45: a lifetime licence has no end date, so a wrong clock gains
  // it nothing; it is exempt (a dead CMOS battery dropped Lifetime owners to Free). Every other licence keeps the check.
  if (!forever && sp.iat > now + 36 * 3600 * 1000) return { allowed: true, reason: 'needs-check', tier: 'free' };
  const tier = tierOfPayload(sp);
  // Clock rollback: a licence whose period has ended must not come back to life by setting the date back
  // between its signing and its end. The latest time ever seen (state.hw, kept in the secret store, see
  // highWater()) only moves forward; a clock behind it falls back to "needs check" (Free, never a block)
  // until an online check succeeds and resets it. Lifetime has no end date, so it gains nothing from
  // a rollback and is left alone. The editable `offline` flag below only picks a label, never extends access.
  const hw = Number(state.hw);
  if (!forever && Number.isFinite(hw) && now < hw - CLOCK_ROLLBACK_TOLERANCE_MS) return { allowed: true, reason: 'needs-check', tier: 'free' };
  // Signed in stays signed in until the user signs out. A network problem never takes a feature
  // away early: lifetime always works, a trial or paid period keeps its tier until its own end date
  // even offline (and for the offline grace after it, in case it was renewed meanwhile).
  if (now - sp.iat < RECHECK_MS) return { allowed: true, reason: 'active', tier };
  const end = forever ? Infinity : Number(lic.end) || 0;
  // Hunt 53: past its lease (see leaseEndOf) the licence only holds for LEASE_GRACE_MS more, as 'lease-grace' (the
  // status carries a notice), then the tier is Free until the server signs a new one. Lifetime included: before,
  // a blocked licence host kept Pro until paid_until, or forever.
  const leaseEnd = leaseEndOf(sp, state, now);
  if (now < leaseEnd) {
    if (end > now) return { allowed: true, reason: state.offline ? 'offline' : 'cached', tier };
    if (now - sp.iat < OFFLINE_GRACE_MS) return { allowed: true, reason: 'offline-grace', tier };
    return { allowed: true, reason: 'needs-check', tier: 'free' };
  }
  if (end > now && now < leaseEnd + LEASE_GRACE_MS) return { allowed: true, reason: 'lease-grace', tier, leaseEnd };
  return { allowed: true, reason: 'needs-check', tier: 'free' };
}

/**
 * Phase 10: this device's verified licence payload, or null. Organisation claims live here: `pol`
 * (app policies, electron/org-policy.js), `cy` (CyberHunt: a seat in a verified security company)
 * and `rb` (the organisation's data-region base URL). Only a payload signed for this device and
 * account counts, so editing account.json changes nothing. (tested)
 */
function signedClaims(state = readState(), keys = trustedKeys()) {
  if (!state || !state.email || !state.license) return null;
  const sp = verifySigned(state.license.signed, keys);
  if (!sp || sp.v !== 1 || sp.did !== state.deviceId || String(sp.em || '').toLowerCase() !== String(state.email).toLowerCase()) return null;
  return sp;
}
/** The organisation's region base URL from the signed licence: https only (loopback http for development). */
function regionBase(claims = signedClaims()) {
  const u = claims && typeof claims.rb === 'string' ? claims.rb.replace(/\/+$/, '') : '';
  return /^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(u) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(u) ? u : '';
}

/** Plain-language messages for the account server's error codes. */
function friendly(code, j, status) {
  const M = {
    invalid_credentials: 'Wrong email or password.',
    invalid_request: 'Enter your email and password.',
    invalid_email: 'Enter a valid email address.',
    invalid_code: 'That code is not right. Check the latest email and try again.',
    code_expired: 'That code has expired. Ask for a new one.',
    locked: 'Too many attempts. Wait a few minutes, then try again.',
    cooldown: 'A code was just sent. Wait a minute before asking for another.',
    too_many_codes: 'Too many codes requested. Try again later.',
    device_limit: `Your account is already signed in on ${(j && j.limit) || 3} computers.`,
    suspended: 'This account is suspended. Contact support@akroncode.dev.',
    totp_required: 'Enter the 6-digit code from your authenticator app.',
    totp_invalid: 'That authenticator code is not right.',
    rate_limited: 'Too many attempts. Wait a minute, then try again.',
  };
  if (M[code]) return M[code];
  if (j && j.message) return j.message;
  if (status >= 500) return 'akroncode.dev is having trouble right now. Try again in a minute.';
  return `Sign-in failed (${code || status}).`;
}

async function call(method, pathname, body, token, base = apiBase(), { timeoutMs = 15000, signal = null } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs);
  const r = await deps.fetch(base + pathname, {
    method,
    // No content-type without a body: the server refuses an empty JSON body (a DELETE
    // from "Delete what I shared" failed with 400 that way on 2 Dec 2026).
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), 'user-agent': `AkronCode/${deps.version}`, 'x-akron-app-version': String(deps.version || ''), ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([timeout, signal]) : timeout,
  });
  let j = null;
  try { j = await r.json(); } catch (_) { j = null; }
  if (!r.ok || !j) {
    const code = (j && j.error) || '';
    const err = new Error(friendly(code, j, r.status));
    err.status = r.status;
    err.code = code;
    throw err;
  }
  return j;
}

function store(user, license) {
  clearServerKeyRefusal(); // a sign-in or licence refresh may have changed the plan (item 46p)
  const s = readState();
  s.email = (user && user.email) || s.email;
  s.name = (user && user.name) || s.name || '';
  s.license = license || null;
  s.licenseSeenAt = license ? Date.now() : undefined; // Hunt 53: when this app first saw this licence (legacy lease)
  s.checkedAt = Date.now();
  s.offline = false;
  if (license && license.active) s.lastGoodAt = Date.now();
  writeState(s);
  resetHighWater(Date.now()); // an online check succeeded: a rolled-back clock is forgiven from here
  return s;
}

async function startEmail(email) {
  const e = String(email || '').trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return { ok: false, message: 'Enter a valid email address.' };
  try { await call('POST', '/api/app/auth/start', { email: e }); return { ok: true }; } catch (err) { return { ok: false, message: err.message }; }
}

// Told when this computer signs in (hand test of item 82, 4 Dec 06:40: Remote Control, which waits
// up to a minute between checks while signed out, kept saying "signed out" after a sign-in).
const signedInListeners = new Set();
function onSignedIn(fn) { signedInListeners.add(fn); return () => signedInListeners.delete(fn); }
function tellSignedIn() { for (const fn of signedInListeners) { try { fn(); } catch (_) {} } }

async function verifyCode(email, code, opts = {}) {
  try {
    const j = await call('POST', '/api/app/auth/verify', { email: String(email || '').trim().toLowerCase(), code: String(code || '').trim(), device_name: deviceName(), device_id: deviceId(), ...(opts.totp ? { totp: String(opts.totp).trim() } : {}) });
    return finishSignIn(j);
  } catch (err) { return { ok: false, code: err.code || '', message: err.message }; }
}

async function signInPassword(email, password, opts = {}) {
  try {
    const j = await call('POST', '/api/app/auth/password', { email: String(email || '').trim().toLowerCase(), password: String(password || ''), device_name: deviceName(), device_id: deviceId(), ...(opts.replaceOldest ? { replace_oldest: true } : {}), ...(opts.totp ? { totp: String(opts.totp).trim() } : {}) });
    return finishSignIn(j);
  } catch (err) { return { ok: false, code: err.code || '', message: err.message }; }
}

// Sign-in approved in the browser (POST /api/app/auth/link/start, then /link/poll). The only way in for a member
// of an organisation that requires single sign-on: the server answers sso_required to a code or password
// sign-in, and the person signs in with their identity provider on /app/link and approves this computer.
// Before 1.8.3 the app had no such path, so "Require single sign-on" locked every member out of the app
// (team-admin round, 11 Dec). The poll token stays in this process; the renderer only sees the short code.
let pendingLink = null;
const LINK_FINAL = new Set(['denied', 'expired', 'invalid_poll_token']);
async function startLink() {
  try {
    const j = await call('POST', '/api/app/auth/link/start', { device_id: deviceId(), device_name: deviceName() });
    const url = String(j.verification_url || '');
    let okUrl = false;
    try { okUrl = new URL(url).origin === new URL(apiBase()).origin; } catch (_) { okUrl = false; }
    if (!okUrl || !j.poll_token || !j.user_code) return { ok: false, message: 'akroncode.dev sent an unexpected answer. Try again.' };
    pendingLink = { poll: String(j.poll_token), until: Date.now() + Math.max(60, Number(j.expires_in) || 600) * 1000 };
    return { ok: true, userCode: String(j.user_code), url, interval: Math.min(10, Math.max(2, Number(j.interval) || 3)), expiresIn: Number(j.expires_in) || 600 };
  } catch (err) { return { ok: false, code: err.code || '', message: err.message }; }
}
/** One poll of the pending browser sign-in: { ok: true, …status } once approved, { pending: true } while waiting. */
async function pollLink(opts = {}) {
  if (!pendingLink) return { ok: false, code: 'no_link', message: 'Start the browser sign-in again.' };
  if (Date.now() > pendingLink.until) { pendingLink = null; return { ok: false, code: 'expired', message: 'The browser sign-in expired. Start again.' }; }
  try {
    const j = await call('POST', '/api/app/auth/link/poll', { poll_token: pendingLink.poll, ...(opts.replaceOldest ? { replace_oldest: true } : {}) });
    if (!j.token) return { ok: false, pending: true };
    pendingLink = null;
    return finishSignIn(j);
  } catch (err) {
    const M = { denied: 'The sign-in was denied in the browser.', expired: 'The browser sign-in expired. Start again.', invalid_poll_token: 'The browser sign-in expired. Start again.' };
    // Hunt 45: only the server's final answers end the attempt (website/app/routes/appapi.js /link/poll). A timeout,
    // no network, 5xx or 429 used to throw the poll token away while the browser approval was still good.
    if (LINK_FINAL.has(err.code)) { pendingLink = null; return { ok: false, code: err.code, message: M[err.code] }; }
    if (!err.status || err.status >= 500 || err.status === 429 || err.code === 'rate_limited') {
      return { ok: false, pending: true, retry: true, code: err.code || '', message: err.message };
    }
    // Anything else (device_limit, suspended, an org rule…) keeps the token: the app can poll again, e.g. with replaceOldest.
    return { ok: false, code: err.code || '', message: err.message };
  }
}

async function refresh() {
  const token = getToken();
  if (!token) return status();
  try {
    const j = await call('GET', '/api/app/license', null, token);
    // The server signed this licence for the id it knows this device by. If that differs from the
    // local one (account.json was lost or reset) but the signature is valid and the payload is for
    // this account, adopt it instead of locking a paying user out.
    try {
      // Only when the local id was really lost (account.json unreadable, no licence held yet, or the id was
      // just re-minted). A healthy device whose signed id differs keeps the mismatch: a copied token alone
      // must not take over the first machine's device slot.
      const before = readState();
      const lost = Boolean(before._bad) || !before.license || mintedDeviceId;
      const sp = verifySigned(j && j.license && j.license.signed ? j.license.signed : j && j.signed);
      const em = String((j.user && j.user.email) || readState().email || '').toLowerCase();
      if (sp && sp.v === 1 && typeof sp.did === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(sp.did) && lost && sp.did !== deviceId() && em && String(sp.em || '').toLowerCase() === em) adoptDeviceId(sp.did);
    } catch (_) {}
    store(j.user, j);
  } catch (err) {
    const s = readState();
    if (err.status === 401) { setToken(''); s.license = null; s.email = ''; if (!s._bad) writeState(s); }
    else if (!s._bad) { s.offline = true; writeState(s); }
  }
  return status();
}

async function signOut() {
  // Tell the server first (frees the device slot); never block sign-out on the network.
  const token = getToken();
  if (token) { try { await call('POST', '/api/app/devices/revoke', {}, token); } catch (_) { /* offline: local sign-out still happens */ } }
  setToken('');
  clearServerKeyRefusal();
  const s = readState();
  delete s.email; delete s.name; delete s.license; delete s.checkedAt; delete s.lastGoodAt; delete s.licenseSeenAt;
  writeState(s);
  return status();
}

/**
 * Managed Auto routing (akroncode.dev): the server holds Akron's DeepSeek key and only
 * answers routing questions — it builds its own prompt, returns {role, tier, modelId,
 * reason} and nothing else. Signed-in devices only; null whenever it can't be used.
 */
function routerAvailable() { return Boolean(getToken()) && Boolean(readState().email); }

/**
 * Item 46p / 19 Dec 2026: the server's key (Akron's hosted decision maker) is Pro's one extra. The app does not
 * even ask akroncode.dev unless the signed licence includes it (`sk`, hostedRouterIncluded()); a server that
 * still answers 402 router_paid_only (1.7.43-1.7.45 servers said paid_plan_required) is remembered so the app
 * stops asking on every turn: until a sign-in, sign-out or licence refresh, or 30 minutes.
 */
const PAID_ONLY_CODES = new Set(['router_paid_only', 'paid_plan_required']);
const PAID_ONLY_MESSAGE = "Akron's hosted decision maker is part of Pro ($10/month or $96/year). Meanwhile Akron Tiny and the built-in rules decide, or a key of your own: add a DeepSeek, OpenRouter or FreeLLMAPI key, or pick a model you are signed in to, in Settings → Orchestrator & Swarm → Auto-Switch Brain. Every other feature is free.";
const PAID_ONLY_MEMO_MS = 30 * 60 * 1000;
let paidOnlyRefusal = null; // { message, at }
function serverKeyRefused() {
  if (paidOnlyRefusal && Date.now() - paidOnlyRefusal.at > PAID_ONLY_MEMO_MS) paidOnlyRefusal = null;
  return paidOnlyRefusal ? paidOnlyRefusal.message : '';
}
function clearServerKeyRefusal() { paidOnlyRefusal = null; }
// Hunt 60 r22: a PAYING Pro user whose licence cannot be confirmed right now (clock more than 36 h behind, offline
// past lease + grace, or account.json unreadable for a moment) was told "Akron's hosted decision maker is part of
// Pro ($10/month…)": an upsell to someone who already pays. They get this instead, and the once-per-session paid
// notice is not used up by it.
const PRO_UNCONFIRMED_MESSAGE = "Couldn't confirm your Pro licence. Check the date and time and your connection, then try again.";
const PRO_UNCONFIRMED_CODE = 'router_pro_unconfirmed';
let lastConfirmedProAt = 0; // in memory: this app session saw a licence that includes the hosted decision maker
/** The stored signed licence says Pro's hosted decision maker (signed `sk`, else a Pro period or tier). (pure) */
function storedProOf(sp) {
  if (!sp) return false;
  if (typeof sp.sk === 'boolean') return sp.sk;
  return Boolean(proPeriodOf(sp)) || tierOfPayload(sp) === 'pro';
}
/** Its paid period has not ended by this computer's clock (lifetime and an unknown end count as not ended). */
function periodNotOver(sp, now) {
  if (sp.st === 'lifetime' || sp.pl === 'lifetime') return true;
  const end = Number(sp.end) || 0;
  return end === 0 || end > now;
}
/** null when this device may use Akron's hosted decision maker, else { code, message } saying why not. */
function hostedRouterBlock(now = Date.now()) {
  if (!gateEnabled()) return null;
  const paid = { code: 'router_paid_only', message: PAID_ONLY_MESSAGE };
  const unconfirmed = { code: PRO_UNCONFIRMED_CODE, message: PRO_UNCONFIRMED_MESSAGE };
  let s = null;
  try { s = readState(); } catch (_) { s = null; }
  try {
    if (s && s.license) {
      s.hw = noteTime();
      const sp = verifySigned(s.license.signed);
      const d = decide(s);
      if (serverKeyOf(sp, d)) { lastConfirmedProAt = now; return null; }
      if (d.allowed && d.reason === 'needs-check' && storedProOf(sp) && periodNotOver(sp, now)) return unconfirmed;
      return paid;
    }
  } catch (_) { /* fall through: unreadable */ }
  // account.json unreadable (or the check threw) after this session already saw Pro: not an upsell.
  if ((!s || s._bad) && lastConfirmedProAt) return unconfirmed;
  return paid;
}
/** Whether this device's signed licence includes Akron's hosted decision maker (Pro, `sk`). A source build
 *  without the licence gate leaves the answer to the server, as before. */
function hostedRouterIncluded() { return !hostedRouterBlock(); }
/** A Pro licence on file that cannot be confirmed right now (see hostedRouterBlock). */
function proUnconfirmed() { const b = hostedRouterBlock(); return Boolean(b && b.code === PRO_UNCONFIRMED_CODE); }
function _resetConfirmedPro() { lastConfirmedProAt = 0; }
function blockedError(b) {
  if (b.code !== PRO_UNCONFIRMED_CODE) return paidOnlyError(b.message);
  const e = new Error(b.message);
  e.code = PRO_UNCONFIRMED_CODE;
  return e;
}
function paidOnlyError(message) {
  const e = new Error(String(message || PAID_ONLY_MESSAGE).slice(0, 400));
  e.status = 402;
  e.code = 'router_paid_only';
  return e;
}
/** An error for a failed router call, with the server's code; remembers a paid-only refusal. */
async function routerError(r, what) {
  let body = null;
  try { body = await r.json(); } catch (_) {}
  const code = (body && (body.code || body.error)) || '';
  if (PAID_ONLY_CODES.has(code)) {
    const e = paidOnlyError(body && body.message);
    paidOnlyRefusal = { message: e.message, at: Date.now() };
    return e;
  }
  const e = new Error((body && body.message) || `${what} answered ${r.status}`);
  e.status = r.status;
  e.code = code;
  return e;
}

async function route({ prompt = '', roster = {} } = {}, timeoutMs = 3000) {
  const token = getToken();
  if (!token) return null;
  if (serverKeyRefused()) throw paidOnlyError(serverKeyRefused()); // no request: the server already said no
  const block = hostedRouterBlock();
  if (block) throw blockedError(block); // no request: Free never calls /api/app/route
  // Hunt 47: the prompt leaves this computer, so keys, emails, home paths and phone numbers come out
  // first (tiny-dataset clean()). Fails closed: a scrubber that fails (or empties the text) sends
  // nothing and the caller routes with the local heuristic (null).
  // Only what the person wrote: no note of the last steps and no attached file (user-words.js). Nothing written: no request.
  const raw = require('./user-words').plainWords(String(prompt || ''));
  if (!raw) return null;
  let safe = '';
  try { safe = require('./tiny-dataset').clean(raw, 1200); } catch (_) { safe = ''; }
  if (raw.trim() && !safe) return null;
  const r = await deps.fetch(apiBase() + '/api/app/route', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': `AkronCode/${deps.version}`, authorization: 'Bearer ' + token },
    body: JSON.stringify({ prompt: safe.slice(0, 1200), roster }),
    signal: AbortSignal.timeout(Math.max(300, Math.min(5000, Number(timeoutMs) || 3000))),
  });
  if (!r.ok) throw await routerError(r, 'Router');
  const j = await r.json();
  return j && j.role ? j : null;
}

/**
 * Orchestrator → Pick best models through akroncode.dev (no key on this computer): the server
 * tiers the models that passed the live test. Only anonymous ids (m1…), accounts (A1…), model
 * names and reply times are sent; it answers {supervisor, tiers} for those ids.
 */
async function rank({ preset = 'balanced', models = [], rules = '' } = {}, timeoutMs = 30000) {
  const token = getToken();
  if (!token) return null;
  if (serverKeyRefused()) throw paidOnlyError(serverKeyRefused());
  const block = hostedRouterBlock();
  if (block) throw blockedError(block); // no request: Free never calls /api/app/rank
  const r = await deps.fetch(apiBase() + '/api/app/rank', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': `AkronCode/${deps.version}`, authorization: 'Bearer ' + token },
    body: JSON.stringify({ preset, models, rules: String(rules || '').slice(0, 2000) }),
    signal: AbortSignal.timeout(Math.max(1000, Math.min(45000, Number(timeoutMs) || 30000))),
  });
  if (!r.ok) throw await routerError(r, 'Akron');
  const j = await r.json();
  return j && j.supervisor && j.tiers ? j : null;
}

// Hunt 45: a "needs-check" answer (period over, or the clock looks wrong) asks the server right away instead of
// waiting for the renderer's 6-hour check. At most once a minute, never two at a time, never blocking status().
const NEEDS_CHECK_REFRESH_MS = 60 * 1000;
let lastAutoRefresh = 0, autoRefreshing = false;
function refreshSoon(now = Date.now()) {
  if (autoRefreshing || now - lastAutoRefresh < NEEDS_CHECK_REFRESH_MS || !getToken()) return false;
  lastAutoRefresh = now; autoRefreshing = true;
  const t = setTimeout(() => { Promise.resolve().then(refresh).catch(() => {}).finally(() => { autoRefreshing = false; }); }, 0);
  if (t && typeof t.unref === 'function') t.unref();
  return true;
}

function status() {
  const s = readState();
  // Hunt 53: a licence from before the lease existed is on file from an older version: its 30 days start now (kept).
  if (s.license && !(Number(s.licenseSeenAt) > 0) && !s._bad) { try { s.licenseSeenAt = Date.now(); writeState(s); } catch (_) {} }
  s.hw = noteTime(); // in memory only: the decision sees the latest time this device has seen
  let d = decide(s);
  // Hunt 45: an account and licence on file but no device token (secure store wiped, or the token could not be
  // saved) can never be checked again: the plan silently fell to Free after the grace. Say so and ask to sign in.
  // While the cached licence still allows use, a missing token only adds the message (a one-off failed read of the
  // secure store must not throw a paid user out); once the licence needs the server, the gate asks to sign in.
  const tokenGone = Boolean(deps.secretstore && s.email && s.license && !getToken());
  const needsSignIn = tokenGone && !(d.allowed && d.reason !== 'needs-check');
  if (needsSignIn) d = { allowed: false, reason: 'needs-sign-in', tier: 'none' };
  else if (d.reason === 'needs-check' || d.reason === 'lease-grace') refreshSoon();
  // Hunt 53: past the lease, still on the tier for a few days: say so (the renderer shows `notice`).
  const graceDays = d.reason === 'lease-grace' ? Math.max(1, Math.ceil((d.leaseEnd + LEASE_GRACE_MS - Date.now()) / 86400000)) : 0;
  const notice = graceDays
    ? `Akron Code could not reach the licence server (akroncode.dev) to renew your ${d.tier === 'lifetime' ? 'Lifetime ' : d.tier === 'pro' ? 'Pro ' : ''}licence. It stays on for ${graceDays} more day${graceDays === 1 ? '' : 's'}; after that Akron works as Free (every feature stays) until it can check again. Check your internet connection, firewall and this computer's date and time.`
    : '';
  const gate = gateEnabled();
  let serverKey = false;
  let proPeriod = '';
  try { const sp = s.license ? verifySigned(s.license.signed) : null; serverKey = serverKeyOf(sp, d); if (serverKey) lastConfirmedProAt = Date.now(); proPeriod = d.tier === 'pro' ? proPeriodOf(sp) : ''; } catch (_) {}
  let claims = null;
  try { claims = signedClaims(s); } catch (_) { claims = null; }
  return {
    gate,
    allowed: !gate || d.allowed,
    reason: d.reason,
    ...(tokenGone ? { message: `Akron Code is no longer signed in as ${s.email} on this computer. Sign in again to keep your plan.`, signInAgain: true } : {}),
    // Hunt 60: account.json could not be read (damaged, or locked for a moment by antivirus or a sync tool) while
    // this computer still holds its sign-in. The state looks signed out and has no email, so the sign-in screen
    // never asked the server and a signed-in user had to sign in again; the renderer refreshes on this flag
    // (refresh() rebuilds the file from the server's answer).
    ...(s._bad && !s.email && getToken() ? { stateUnreadable: true } : {}),
    // A paid licence that only needs the server to confirm it (offline too long, or the clock looks wrong).
    planNeedsCheck: d.reason === 'needs-check' && Boolean(claims && claims.act),
    ...(notice ? { notice, leaseOverdue: true } : {}),
    // trial · pro · lifetime · free (none when signed out): a label only, every tier has every feature.
    // serverKey: Pro's hosted decision maker (signed `sk`); proPeriod: monthly · quarterly · yearly for Pro.
    tier: gate ? (d.tier || 'none') : 'pro',
    serverKey: Boolean(serverKey),
    proPeriod,
    // Phase 10: CyberHunt shows only for a seat in a verified company (signed claim `cy`); the
    // server checks the verification again on every CyberHunt call.
    cyber: Boolean(claims && claims.cy === true && d.allowed),
    orgRegion: regionBase(claims),
    email: s.email || '',
    name: s.name || '',
    license: s.license || null,
    offline: !!s.offline,
    accountUrl: apiBase() + '/app',
    signupUrl: apiBase() + '/signup',
    billingUrl: apiBase() + '/app/billing',
    pricingUrl: apiBase() + '/pricing.html',
  };
}

/** A call to akroncode.dev as this signed-in device (Akron Tiny sharing, item 11). */
// `opts`: { timeoutMs, signal } — Akron Tiny passes a signal so a timed-out request is cancelled, not left running.
function authedCall(method, pathname, body, opts) {
  const t = getToken();
  if (!t) { const e = new Error('Sign in to your Akron account first.'); e.status = 401; return Promise.reject(e); }
  return opts ? call(method, pathname, body, t, undefined, opts) : call(method, pathname, body, t);
}
const signedIn = () => Boolean(getToken());
/** A call for organisation data (shared items, CyberHunt): to the org's region server when it has one. */
// `opts`: { timeoutMs, signal } for a call that waits on a model (CyberHunt) rather than the 15 s default.
function orgCall(method, pathname, body, opts) {
  const t = getToken();
  if (!t) { const e = new Error('Sign in to your Akron account first.'); e.status = 401; return Promise.reject(e); }
  return call(method, pathname, body, t, regionBase() || apiBase(), opts || {});
}

/** A call that works signed out too; signed in, the server also knows who asks (plugin reviews: "mine"). */
function publicCall(method, pathname, body) { return call(method, pathname, body, getToken() || null); }

module.exports = { onSignedIn, authedCall, orgCall, signedClaims, regionBase, signedIn, verifySigned, tierOfPayload, serverKeyOf, proPeriodOf, TIERS, routerAvailable, hostedRouterIncluded, hostedRouterBlock, proUnconfirmed, storedProOf, PRO_UNCONFIRMED_MESSAGE, PRO_UNCONFIRMED_CODE, _resetConfirmedPro, route, rank, serverKeyRefused, clearServerKeyRefusal, PAID_ONLY_MESSAGE, configure, gateEnabled, decide, startEmail, verifyCode, signInPassword, startLink, pollLink, refresh, signOut, status, OFFLINE_GRACE_MS, LEGACY_LEASE_MS, LEASE_GRACE_MS, leaseEndOf, publicCall, noteTime, resetHighWater, readHighWater, CLOCK_ROLLBACK_TOLERANCE_MS, refreshSoon, NEEDS_CHECK_REFRESH_MS, TOKEN_STORE_FAILED };
