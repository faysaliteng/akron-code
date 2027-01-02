'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner's decision, 19 Dec 2026: every app feature is free for every account, for ever. Free accounts get no
// model API from Akron's server except Akron Tiny; Pro ($10/month or $96/year) adds only Akron's hosted decision
// maker (license.route()/rank(), signed flag `sk`). No new trials or lifetime plans, but existing lifetime and
// running trial licences keep decoding and working exactly as before. Every network call here is a stub; nothing
// reaches akroncode.dev or a provider.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-free-forever-'));
process.env.AKRON_ACCOUNT_API = 'http://localhost:9'; // never akroncode.dev; every fetch below is a stub anyway
const test = require('node:test');
const assert = require('node:assert/strict');
const lic = require('../electron/license');
const ent = require('../electron/entitlements');
const guard = require('../electron/license-guard');
const tr = require('../electron/task-router');

const ROOT = path.join(__dirname, '..');
const HOME = process.env.AUTOBOT_HOME;
const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const DAY = 86400e3;
const DID = 'dev-free-0001';
const EM = ['a', 'example.com'].join('@');

// What akroncode.dev signs (website/app/lib/licsign.js): {v, uid, em, did, act, st, pl, ti, sk, end, iat, exp}.
const now0 = Date.now();
const PAYLOADS = {
  free: { act: false, st: 'expired', pl: 'trial', ti: 'free', sk: false, end: 0 },
  trial: { act: true, st: 'trialing', pl: 'trial', ti: 'trial', sk: false, end: now0 + 10 * DAY },
  lifetime: { act: true, st: 'lifetime', pl: 'lifetime', ti: 'lifetime', sk: false, end: 0 },
  proMonthly: { act: true, st: 'active', pl: 'monthly', ti: 'pro', sk: true, end: now0 + 30 * DAY },
  proYearly: { act: true, st: 'active', pl: 'yearly', ti: 'pro', sk: true, end: now0 + 365 * DAY },
  suspended: { act: false, st: 'suspended', pl: 'monthly', ti: 'none', sk: false, end: 0 },
};
function sign(payload, { iat = Date.now(), exp = Date.now() + 30 * DAY } = {}) {
  const body = { v: 1, uid: 1, em: EM, did: DID, iat, ...(exp ? { exp } : {}), ...payload };
  const p = Buffer.from(JSON.stringify(body)).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), kp.privateKey).toString('base64url');
}
function memStore(init = {}) {
  const m = new Map(Object.entries(init));
  return { m, get: (k) => m.get(k) || '', set: (k, v) => m.set(k, v), del: (k) => m.delete(k) };
}
function writeAccount(signed, extra = {}) {
  fs.writeFileSync(path.join(HOME, 'device-id'), DID + '\n');
  fs.writeFileSync(path.join(HOME, 'account.json'), JSON.stringify({ deviceId: DID, email: EM, license: { signed, active: true }, licenseSeenAt: Date.now(), ...extra }));
}
function fakeFetch(answer) {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), auth: init && init.headers && init.headers.authorization });
    const [status, body] = answer(String(url));
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  };
  f.calls = calls;
  return f;
}
const neverFetch = () => fakeFetch(() => [500, { error: 'should_not_be_called' }]);
async function asAccount(kind, fn, { fetch = neverFetch(), signOpts } = {}) {
  const prev = process.env.AKRON_LICENSE;
  process.env.AKRON_LICENSE = 'on';
  writeAccount(sign(PAYLOADS[kind], signOpts));
  lic.configure({ fetch, secretstore: memStore({ 'akron:account-token': 'tok' }), isPackaged: false, testKey: PUB, version: '1.8.50' });
  lic.clearServerKeyRefusal();
  ent.invalidate(); guard.invalidate();
  try { return await fn(fetch); } finally {
    if (prev === undefined) delete process.env.AKRON_LICENSE; else process.env.AKRON_LICENSE = prev;
    lic.clearServerKeyRefusal();
    lic.configure({ fetch: globalThis.fetch, secretstore: null, testKey: null });
    ent.invalidate(); guard.invalidate();
  }
}

// Everything Plans v2 used to lock on Free (its CHANNELS, QUIET and TOOLS tables).
const FORMER_CHANNELS = [
  'autobot:orchestratorAutoPick', 'autobot:duetReview', 'autobot:mediaStudioGenerate', 'autobot:enhancePrompt',
  'autobot:proactiveBrief', 'autobot:proactiveAction', 'autobot:reaConnect', 'autobot:reaInstall', 'autobot:reaDoctor',
  'autobot:getMindmap', 'autobot:curateMemory', 'autobot:setMemoryAutoCurate', 'autobot:vmDiscover', 'autobot:vmProbe',
  'autobot:extBridgeInstallBrowser', 'autobot:extBridgeLaunchBrowser', 'autobot:extBridgeOpenFolder',
  'ide:dapStart', 'ide:dapCommand', 'ide:dapInstallAdapter', 'ide:debugStart', 'ide:debugCommand', 'ide:inlineEdit',
  'ide:lspEnsure', 'ide:lspInstall', 'ide:lspRestart',
  'ide:agentSnapshot', 'ide:lspNotify', 'ide:lspDiagnostics', 'ide:lspRequest', 'ide:inlineComplete', 'ide:inlineEditDelta',
  'ide:predictNextEdit', 'autobot:vmFrame', 'autobot:proactiveSuggest',
];
const FORMER_TOOLS = [
  'GenerateImage', 'create_image', 'EditImage', 'edit_image', 'GenerateVideo', 'generate_video', 'EditVideo', 'edit_video',
  'GenerateDocument', 'generate_document', 'verify_ui', 'preview_deploy', 'Workflow', 'ext_browser', 'rea', 'CodebaseSearch',
  'IdeState', 'IdeDebug', 'IdeProcesses', 'mcp__rea__open_binary',
];

test('a Free licence is allowed and reaches every former Pro feature, tool and IPC channel', async () => {
  await asAccount('free', async () => {
    const st = lic.status();
    assert.equal(st.allowed, true);
    assert.equal(st.tier, 'free');
    assert.equal(st.serverKey, false);
    assert.equal(st.proPeriod, '');
    for (const f of Object.keys(ent.FEATURES)) assert.equal(ent.entitled(f, st), true, f);
    for (const ch of FORMER_CHANNELS) assert.equal(ent.lockedChannel(ch, st), null, ch);
    for (const t of FORMER_TOOLS) assert.equal(ent.lockedTool(t, {}, st), '', t);
    assert.equal(ent.lockedTool('Swarm', { preset: 'best-of-n' }, st), '', 'Best-of-N too');
    assert.deepEqual(ent.summary(st).locked, []);
    assert.equal(ent.summary(st).serverKey, false);
    assert.equal(ent.tier(st), 'free');
    // REA attaches when asked; external MCP calls see only the organisation policy (none here).
    assert.equal(require('../electron/rea-gate').reaWanted('reverse engineer this binary with rea'), true);
    assert.equal(require('../electron/org-policy').mcpCallRefusal('mcp__rea__open_binary'), '');
    assert.equal(typeof require('../electron/extbridge').browserBotLocked, 'undefined');

    // The real IPC guard, with a Free licence: every former Pro channel runs its handler.
    const handlers = {}; const listeners = {};
    const fake = { handle: (c, fn) => { handlers[c] = fn; }, on: (c, fn) => { listeners[c] = fn; } };
    guard.install(fake);
    const ws = require('../electron/window-security');
    const orig = ws.isAllowedIpcSender; ws.isAllowedIpcSender = () => true; // a stub event stands in for the app's window
    try {
      for (const ch of FORMER_CHANNELS) {
        fake.handle(ch, async () => 'ran ' + ch);
        assert.equal(await handlers[ch]({}), 'ran ' + ch, ch);
        let heard = false;
        fake.on(ch, () => { heard = true; });
        listeners[ch]({});
        assert.equal(heard, true, ch + ' (on)');
      }
    } finally { ws.isAllowedIpcSender = orig; }
  });
});

test('the sign-in requirement stays: a suspended account is still blocked by the guard', async () => {
  await asAccount('suspended', async () => {
    const st = lic.status();
    assert.equal(st.allowed, false);
    assert.equal(st.reason, 'suspended');
    const handlers = {};
    const fake = { handle: (c, fn) => { handlers[c] = fn; }, on: () => {} };
    guard.install(fake);
    const ws = require('../electron/window-security');
    const orig = ws.isAllowedIpcSender; ws.isAllowedIpcSender = () => true;
    try {
      fake.handle('autobot:mediaStudioGenerate', async () => 'ran');
      await assert.rejects(handlers['autobot:mediaStudioGenerate']({}), /Sign in to Akron Code/);
    } finally { ws.isAllowedIpcSender = orig; }
  });
});

test('Free, a running trial and Lifetime without sk never call /api/app/route or /api/app/rank', async () => {
  for (const kind of ['free', 'trial', 'lifetime']) {
    await asAccount(kind, async (fetch) => {
      assert.equal(lic.hostedRouterIncluded(), false, kind);
      for (let i = 0; i < 5; i++) {
        await assert.rejects(lic.route({ prompt: 'Refactor the auth module', roster: {} }), (e) => e.code === 'router_paid_only' && e.status === 402 && e.message === lic.PAID_ONLY_MESSAGE);
        await assert.rejects(lic.rank({ preset: 'balanced', models: [] }), (e) => e.code === 'router_paid_only');
      }
      assert.equal(fetch.calls.length, 0, `${kind}: no request at all`);
    });
  }
});

test('Auto on Free: Akron Tiny and the rules decide, the notice says the hosted decision maker is Pro, once, with no request', async () => {
  await asAccount('free', async (fetch) => {
    tr.setManagedRouter(async ({ prompt, roster, timeoutMs }) => lic.route({ prompt, roster }, timeoutMs));
    tr._resetPaidPlanNotice();
    try {
      const ask = () => tr.dispatchWithDeepSeekFlash({
        prompt: 'Refactor the auth module', words: 'Refactor the auth module',
        availableModels: ['claude-opus-5-5', 'gpt-5.5-mini'],
        autoSwitchConfig: { source: 'openrouter_free', apiKey: '' },
        fetchImpl: async () => { throw new Error('no provider call without a key'); },
      });
      const first = await ask();
      assert.equal(first.via, 'heuristic');
      assert.ok(first.model);
      assert.match(first.notice, /^Akron's hosted decision maker is part of Pro \(\$10\/month or \$96\/year\)\. Meanwhile Akron Tiny and the built-in rules decide/);
      assert.doesNotMatch(first.notice, /trial|Lifetime/i);
      assert.deepEqual(first.noticeAction, { label: 'Add a key', section: 'orchestrator', focus: 'deepseek-router' });
      const second = await ask();
      assert.equal(second.notice, undefined, 'said once per app session');
      assert.equal(fetch.calls.length, 0, 'Free never reached /api/app/route');
    } finally { tr.setManagedRouter(null); tr._resetPaidPlanNotice(); }
    assert.match(tr.ROUTER_PAID_ONLY_NOTICE, /part of Pro \(\$10\/month or \$96\/year\)[\s\S]*Akron Tiny/);
  });
});

test('Pro (signed sk) uses the managed router: one request each to /api/app/route and /api/app/rank', async () => {
  const fetch = fakeFetch((url) => (url.endsWith('/api/app/route')
    ? [200, { role: 'coder', tier: 3, modelId: 'claude-opus-5-5', reason: 'multi-file' }]
    : [200, { supervisor: 'm1', tiers: { m1: 'critical' } }]));
  await asAccount('proYearly', async () => {
    const st = lic.status();
    assert.equal(st.tier, 'pro');
    assert.equal(st.serverKey, true);
    assert.equal(st.proPeriod, 'yearly');
    assert.equal(ent.hostedRouter(st), true);
    assert.equal(lic.hostedRouterIncluded(), true);
    const r = await lic.route({ prompt: 'Refactor the auth module', roster: {} });
    assert.equal(r.role, 'coder');
    const k = await lic.rank({ preset: 'balanced', models: [{ id: 'm1', model: 'x' }] });
    assert.equal(k.supervisor, 'm1');
    assert.deepEqual(fetch.calls.map((c) => new URL(c.url).pathname), ['/api/app/route', '/api/app/rank']);
    assert.ok(fetch.calls.every((c) => c.auth === 'Bearer tok'), 'only the device token is sent');
  }, { fetch });
  await asAccount('proMonthly', async () => { assert.equal(lic.status().proPeriod, 'monthly'); });
  // A Pro blob whose lease lapsed (Free until the server signs again) does not call either. Its paid period has
  // not ended, so it is a Pro licence that cannot be confirmed (hunt 60 r22), not an upsell.
  await asAccount('proMonthly', async (f) => {
    assert.equal(lic.status().tier, 'free');
    assert.equal(lic.status().serverKey, false);
    await assert.rejects(lic.route({ prompt: 'x', roster: {} }), (e) => e.code === 'router_pro_unconfirmed');
    assert.equal(f.calls.length, 0);
  }, { signOpts: { iat: Date.now() - 40 * DAY, exp: Date.now() - 10 * DAY } });
});

test('old lifetime and old trial payloads decode exactly as before', () => {
  const now = Date.now();
  const state = (payload, extra = {}) => ({ email: EM, deviceId: DID, license: { signed: sign(payload, extra) }, licenseSeenAt: now });
  const D = (s) => lic.decide(s, now, [PUB]);
  // A lifetime licence from before ti/sk/exp existed.
  const oldLife = D(state({ act: true, st: 'lifetime', pl: 'lifetime', end: 0 }, { iat: now - 3600e3, exp: 0 }));
  assert.deepEqual([oldLife.allowed, oldLife.reason, oldLife.tier], [true, 'active', 'lifetime']);
  // A running trial from before ti/sk/exp existed, and one signed with them.
  const oldTrial = D(state({ act: true, st: 'trialing', pl: null, end: now + 5 * DAY }, { iat: now - 3600e3, exp: 0 }));
  assert.deepEqual([oldTrial.allowed, oldTrial.reason, oldTrial.tier], [true, 'active', 'trial']);
  const newTrial = D(state(PAYLOADS.trial, { iat: now - 3600e3 }));
  assert.deepEqual([newTrial.allowed, newTrial.tier], [true, 'trial']);
  // tierOfPayload reads every existing payload the same way.
  const T = lic.tierOfPayload;
  assert.equal(T({ st: 'trialing', act: true }), 'trial');
  assert.equal(T({ st: 'lifetime', pl: 'lifetime', act: true }), 'lifetime');
  assert.equal(T({ st: 'lifetime', pl: 'comp', act: true }), 'pro');
  assert.equal(T({ st: 'lifetime', pl: 'org_comp', act: true }), 'pro');
  assert.equal(T({ st: 'active', pl: 'quarterly', act: true }), 'pro');
  assert.equal(T({ st: 'expired', act: false }), 'free');
  assert.equal(T({ ti: 'lifetime', st: 'lifetime' }), 'lifetime');
  assert.equal(T(null), 'none');
  // The Pro period comes from the signed plan; nothing else is a Pro period.
  assert.equal(lic.proPeriodOf({ pl: 'monthly' }), 'monthly');
  assert.equal(lic.proPeriodOf({ pl: 'yearly' }), 'yearly');
  assert.equal(lic.proPeriodOf({ pl: 'quarterly' }), 'quarterly');
  assert.equal(lic.proPeriodOf({ pl: 'org_monthly' }), 'monthly');
  assert.equal(lic.proPeriodOf({ pl: 'org_yearly' }), 'yearly');
  assert.equal(lic.proPeriodOf({ pl: 'lifetime' }), '');
  assert.equal(lic.proPeriodOf({ pl: 'trial' }), '');
  // sk decides the hosted decision maker; a payload without sk falls back to "a Pro tier".
  const ok = (tier) => ({ allowed: true, tier });
  assert.equal(lic.serverKeyOf({ sk: true }, ok('lifetime')), true, 'Lifetime bought with the key (grandfathered) keeps it');
  assert.equal(lic.serverKeyOf({ sk: false }, ok('lifetime')), false);
  assert.equal(lic.serverKeyOf({}, ok('pro')), true);
  assert.equal(lic.serverKeyOf({}, ok('trial')), false);
  assert.equal(lic.serverKeyOf({ sk: true }, ok('free')), false, 'a lapsed licence never reaches it');
  assert.equal(lic.serverKeyOf({ sk: true }, { allowed: false, tier: 'none' }), false);
});

test('a lifetime and a running trial still work in the app (every feature, no hosted decision maker, no trial wording)', async () => {
  await asAccount('lifetime', async () => {
    const st = lic.status();
    assert.deepEqual([st.allowed, st.tier, st.serverKey], [true, 'lifetime', false]);
    assert.equal(ent.entitled('media', st), true);
  }, { signOpts: { iat: Date.now() - 3600e3 } });
  await asAccount('trial', async () => {
    const st = lic.status();
    assert.deepEqual([st.allowed, st.tier, st.serverKey], [true, 'trial', false]);
    assert.equal(ent.entitled('debugger', st), true);
  }, { signOpts: { iat: Date.now() - 3600e3 } });
  // A trial past its lease but inside its period: the renewal notice does not call it a trial.
  await asAccount('trial', async () => {
    const st = lic.status();
    assert.equal(st.reason, 'lease-grace');
    assert.match(st.notice, /to renew your licence\./);
    assert.doesNotMatch(st.notice, /trial/i);
  }, { signOpts: { iat: Date.now() - 31 * DAY, exp: Date.now() - DAY } });
});

test('no UI text says trial or "Upgrade to Pro or Lifetime"; the plan badge names Free, Pro (monthly|yearly) or Lifetime', () => {
  const BAD = /Upgrade to Pro or Lifetime|part of Pro and Lifetime|Pro and Lifetime only|30-day trial|first 30 days|trial has ended|Your trial|\bTrial\b/;
  const hits = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) { if (e.name !== 'locales') walk(full); continue; }
      if (!/\.(jsx?|tsx?|css)$/.test(e.name)) continue;
      const text = fs.readFileSync(full, 'utf8');
      // Claude Code compatibility: `/pro-trial-expired` is a CLI command name Akron answers with "not available".
      const scan = text.replace(/case 'pro-trial-expired'[\s\S]*?break;/g, '');
      if (BAD.test(scan)) hits.push(path.relative(ROOT, full));
    }
  };
  walk(path.join(ROOT, 'src'));
  assert.deepEqual(hits, []);
  for (const s of [lic.PAID_ONLY_MESSAGE, tr.ROUTER_PAID_ONLY_NOTICE]) {
    assert.doesNotMatch(s, /trial|Upgrade|Lifetime/i);
    assert.match(s, /\$10\/month or \$96\/year/);
  }
  // planLabelFor (src/components/sidebar/AccountMenu.jsx), loaded on its own.
  const esbuild = require('esbuild');
  const out = esbuild.transformSync(fs.readFileSync(path.join(ROOT, 'src/components/sidebar/AccountMenu.jsx'), 'utf8'), { loader: 'jsx', format: 'cjs', target: 'node20' });
  const mod = { exports: {} };
  const stub = { default: { createElement: () => null }, useState: (v) => [v, () => {}], useEffect: () => {}, useRef: (v) => ({ current: v }) };
  new Function('require', 'module', 'exports', out.code)((id) => (id === 'react' ? stub : id === '../Icon.jsx' ? { Icon: () => null } : id === '../../utils/appHelpers.jsx' ? { useDismiss: () => {} } : id === '../../utils/reloadPage.js' ? { reloadPage: () => {} } : require(id)), mod, mod.exports);
  const L = mod.exports.planLabelFor;
  const acct = (tier, license, extra = {}) => ({ tier, license, ...extra });
  assert.equal(L(acct('free', { status: 'expired', plan: 'trial', active: false })), 'Free');
  assert.equal(L(acct('trial', { status: 'trialing', plan: 'trial', active: true, days_left: 9 })), 'Free', 'a running trial reads as Free');
  assert.equal(L(acct('pro', { status: 'active', plan: 'monthly', active: true }, { proPeriod: 'monthly', serverKey: true })), 'Pro (monthly)');
  assert.equal(L(acct('pro', { status: 'active', plan: 'yearly', active: true }, { proPeriod: 'yearly', serverKey: true })), 'Pro (yearly)');
  assert.equal(L(acct('pro', { status: 'active', plan: 'yearly', active: true }, { serverKey: true })), 'Pro (yearly)', 'falls back to the cached plan');
  assert.equal(L(acct('lifetime', { status: 'lifetime', plan: 'lifetime', active: true }, { serverKey: false })), 'Lifetime');
  assert.equal(L(acct('lifetime', { status: 'lifetime', plan: 'lifetime', active: true }, { serverKey: true })), 'Lifetime + Pro');
  assert.equal(L(acct('pro', { status: 'lifetime', plan: 'comp', active: true }, { serverKey: true })), 'Pro (gift)');
  assert.equal(L(null), '');
});

test('a Free licence as akroncode.dev signs it now (act true, st free, end 0) never needs a check or shows a renewal', () => {
  const now = Date.now();
  const FREE_NOW = { act: true, st: 'free', pl: 'free', ti: 'free', sk: false, end: 0 };
  const state = (iat) => ({ email: EM, deviceId: DID, license: { signed: sign(FREE_NOW, { iat }) }, licenseSeenAt: iat });
  // Fresh, 7 hours old (past the 6-hour recheck) and 20 days old: always plain Free, never 'needs-check'.
  for (const age of [3600e3, 7 * 3600e3, 20 * DAY]) {
    const d = lic.decide(state(now - age), now, [PUB]);
    assert.deepEqual([d.allowed, d.reason, d.tier], [true, 'free', 'free'], `age ${age}`);
  }
  // The suspended check still comes first.
  const s = lic.decide({ email: EM, deviceId: DID, license: { signed: sign({ act: false, st: 'suspended', pl: 'free', ti: 'free', end: 0 }) } }, now, [PUB]);
  assert.equal(s.allowed, false);
});
