'use strict';
// Akron Code account & license (akroncode.dev). Every user signs in with an Akron
// account; the app asks the account server which plan it has (30-day trial, then Free,
// Pro or Lifetime: docs/PLANS-V2.md). The device token lives in the secret store; the last
// good answer is cached so a short network outage never locks anyone out (7 days).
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
const TOKEN_KEY = 'akron:account-token';

const home = () => process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
const stateFile = () => path.join(home(), 'account.json');
const apiBase = () => String(process.env.AKRON_ACCOUNT_API || 'https://akroncode.dev').replace(/\/$/, '');

let deps = { secretstore: null, fetch: globalThis.fetch, version: '0.0.0', isPackaged: false, testKey: null }; // main.js configures the real values first thing
function configure(d = {}) { deps = { ...deps, ...d }; }

function readState() { try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')) || {}; } catch (_) { return {}; } }
function writeState(s) {
  fs.mkdirSync(path.dirname(stateFile()), { recursive: true });
  const tmp = stateFile() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, stateFile());
}
function deviceId() {
  const s = readState();
  if (s.deviceId) return s.deviceId;
  s.deviceId = crypto.randomUUID();
  writeState(s);
  return s.deviceId;
}
const deviceName = () => `${os.hostname().replace(/\.local$/, '')} (${process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : 'Linux'})`;
const getToken = () => { try { return deps.secretstore ? deps.secretstore.get(TOKEN_KEY) || '' : ''; } catch (_) { return ''; } };
const setToken = (t) => { try { if (deps.secretstore) { if (t) deps.secretstore.set(TOKEN_KEY, t); else deps.secretstore.del(TOKEN_KEY); } } catch (_) {} };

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
 * Plans v2 (item 46u, docs/PLANS-V2.md): the tier a signed licence grants. Newer licences carry it (ti);
 * older ones are read from their status and plan. Trial, Pro and Lifetime have every feature; Free has
 * the features rivals also give away. (tested)
 */
function tierOfPayload(sp) {
  if (!sp) return 'none';
  if (TIERS.includes(sp.ti)) return sp.ti;
  if (sp.st === 'trialing') return 'trial';
  if (sp.st === 'lifetime') return sp.pl === 'comp' || sp.pl === 'org_comp' ? 'pro' : 'lifetime';
  if (sp.st === 'active') return 'pro';
  return sp.act ? 'pro' : 'free';
}

/** May the app be used, given the cached state, and with which tier? Only the signed license counts. (tested) */
function decide(state, now = Date.now(), keys = trustedKeys()) {
  if (!state || !state.email || !state.license) return { allowed: false, reason: 'signed-out', tier: 'none' };
  const sp = verifySigned(state.license.signed, keys);
  if (!sp || sp.v !== 1 || sp.did !== state.deviceId || String(sp.em || '').toLowerCase() !== String(state.email).toLowerCase()) return { allowed: false, reason: 'signed-out', tier: 'none' };
  // Fields below come from the signed payload, never from the editable cache.
  const lic = { active: sp.act, status: sp.st, plan: sp.pl, end: sp.end };
  if (lic.status === 'suspended' || lic.status === 'unverified') return { allowed: false, reason: lic.status === 'suspended' ? 'suspended' : 'signed-out', tier: 'none' };
  // After the trial or a Pro period the app keeps working as Free (Plans v2): an account in good
  // standing is never locked out, it only loses the features only Akron has.
  if (sp.iat > now + 36 * 3600 * 1000) return { allowed: true, reason: 'needs-check', tier: 'free' }; // clock set back
  if (!lic.active) return { allowed: true, reason: 'free', tier: 'free' };
  const tier = tierOfPayload(sp);
  // Signed in stays signed in until the user signs out. A network problem never takes a feature
  // away early: lifetime always works, a trial or paid period keeps its tier until its own end date
  // even offline (and for the offline grace after it, in case it was renewed meanwhile).
  if (now - sp.iat < RECHECK_MS) return { allowed: true, reason: 'active', tier };
  const end = lic.status === 'lifetime' || lic.plan === 'lifetime' ? Infinity : Number(lic.end) || 0;
  if (end > now) return { allowed: true, reason: state.offline ? 'offline' : 'cached', tier };
  if (now - sp.iat < OFFLINE_GRACE_MS) return { allowed: true, reason: 'offline-grace', tier };
  return { allowed: true, reason: 'needs-check', tier: 'free' };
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

async function call(method, pathname, body, token) {
  const r = await deps.fetch(apiBase() + pathname, {
    method,
    // No content-type without a body: the server refuses an empty JSON body (a DELETE
    // from "Delete what I shared" failed with 400 that way on 2 Dec 2026).
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), 'user-agent': `AkronCode/${deps.version}`, 'x-akron-app-version': String(deps.version || ''), ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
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
  s.checkedAt = Date.now();
  s.offline = false;
  if (license && license.active) s.lastGoodAt = Date.now();
  writeState(s);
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
    setToken(j.token);
    const done = { ok: true, ...status(store(j.user, j.license)) };
    tellSignedIn();
    return done;
  } catch (err) { return { ok: false, code: err.code || '', message: err.message }; }
}

async function signInPassword(email, password, opts = {}) {
  try {
    const j = await call('POST', '/api/app/auth/password', { email: String(email || '').trim().toLowerCase(), password: String(password || ''), device_name: deviceName(), device_id: deviceId(), ...(opts.replaceOldest ? { replace_oldest: true } : {}), ...(opts.totp ? { totp: String(opts.totp).trim() } : {}) });
    setToken(j.token);
    const done = { ok: true, ...status(store(j.user, j.license)) };
    tellSignedIn();
    return done;
  } catch (err) { return { ok: false, code: err.code || '', message: err.message }; }
}

async function refresh() {
  const token = getToken();
  if (!token) return status();
  try {
    const j = await call('GET', '/api/app/license', null, token);
    store(j.user, j);
  } catch (err) {
    const s = readState();
    if (err.status === 401) { setToken(''); s.license = null; s.email = ''; writeState(s); }
    else { s.offline = true; writeState(s); }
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
  delete s.email; delete s.name; delete s.license; delete s.checkedAt; delete s.lastGoodAt;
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
 * Item 46p: the server's key is for paid plans only. A trial, Free or Lifetime account hears 402
 * router_paid_only (1.7.43-1.7.45 servers said paid_plan_required). The refusal is remembered so the
 * app stops asking on every turn: until a sign-in, sign-out or licence refresh, or 30 minutes.
 */
const PAID_ONLY_CODES = new Set(['router_paid_only', 'paid_plan_required']);
const PAID_ONLY_MESSAGE = "Akron's routing model comes with Pro (monthly, quarterly or yearly). On the trial, Free or Lifetime, Auto and model ranking use your own key: add a DeepSeek, OpenRouter or FreeLLMAPI key, or pick a model you are signed in to, in Settings → Orchestrator & Swarm → Auto-Switch Brain. With no key, Akron's built-in rules pick the model.";
const PAID_ONLY_MEMO_MS = 30 * 60 * 1000;
let paidOnlyRefusal = null; // { message, at }
function serverKeyRefused() {
  if (paidOnlyRefusal && Date.now() - paidOnlyRefusal.at > PAID_ONLY_MEMO_MS) paidOnlyRefusal = null;
  return paidOnlyRefusal ? paidOnlyRefusal.message : '';
}
function clearServerKeyRefusal() { paidOnlyRefusal = null; }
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
  const r = await deps.fetch(apiBase() + '/api/app/route', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': `AkronCode/${deps.version}`, authorization: 'Bearer ' + token },
    body: JSON.stringify({ prompt: String(prompt || '').slice(0, 1200), roster }),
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

function status() {
  const s = readState();
  const d = decide(s);
  const gate = gateEnabled();
  let serverKey = false;
  try { const sp = s.license ? verifySigned(s.license.signed) : null; serverKey = sp && typeof sp.sk === 'boolean' ? sp.sk : d.tier === 'pro'; } catch (_) {}
  return {
    gate,
    allowed: !gate || d.allowed,
    reason: d.reason,
    // Plans v2: trial · pro · lifetime · free (none when signed out). A source build without the
    // gate has every feature.
    tier: gate ? (d.tier || 'none') : 'pro',
    serverKey: Boolean(serverKey),
    email: s.email || '',
    name: s.name || '',
    license: s.license || null,
    offline: !!s.offline,
    accountUrl: apiBase() + '/app',
    signupUrl: apiBase() + '/signup',
    billingUrl: apiBase() + '/app/billing',
  };
}

/** A call to akroncode.dev as this signed-in device (Akron Tiny sharing, item 11). */
function authedCall(method, pathname, body) {
  const t = getToken();
  if (!t) { const e = new Error('Sign in to your Akron account first.'); e.status = 401; return Promise.reject(e); }
  return call(method, pathname, body, t);
}
const signedIn = () => Boolean(getToken());

module.exports = { onSignedIn, authedCall, signedIn, verifySigned, tierOfPayload, TIERS, routerAvailable, route, rank, serverKeyRefused, clearServerKeyRefusal, PAID_ONLY_MESSAGE, configure, gateEnabled, decide, startEmail, verifyCode, signInPassword, refresh, signOut, status, OFFLINE_GRACE_MS };
