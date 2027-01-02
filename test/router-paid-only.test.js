'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46p / 19 Dec 2026: Akron's hosted decision maker (DeepSeek through akroncode.dev: Auto routing and model
// ranking) is Pro's one extra. On router_paid_only the app routes and ranks with Akron Tiny and its built-in
// rules, or the user's own key, says so once with a one-click "Add a key", never fails the turn, and ships no
// provider key of its own. (A Free licence never even asks: test/plans-free-forever.test.js.)
// Every network call here is a stand-in; nothing reaches akroncode.dev or a provider.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const lic = require('../electron/license');
const tr = require('../electron/task-router');
const autopick = require('../electron/model-autopick');

const SERVER_MSG = lic.PAID_ONLY_MESSAGE;

function fakeServer(answer) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), auth: init && init.headers && init.headers.authorization });
    return answer(String(url));
  };
  return { calls, fetchImpl };
}
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const signedInStore = { get: (k) => (k === 'akron:account-token' ? 'akc_test_token' : ''), set: () => {}, del: () => {} };

test('license.route/rank: a 402 router_paid_only (or the older paid_plan_required) is one error code, remembered, and not asked again', async () => {
  const srv = fakeServer(() => json(402, { error: 'router_paid_only', code: 'router_paid_only', message: SERVER_MSG }));
  lic.configure({ fetch: srv.fetchImpl, version: '1.7.46', secretstore: signedInStore });
  lic.clearServerKeyRefusal();
  try {
    await assert.rejects(lic.route({ prompt: 'hi', roster: {} }), (e) => e.code === 'router_paid_only' && e.status === 402 && /part of Pro \(\$10\/month or \$96\/year\)/.test(e.message));
    assert.strictEqual(srv.calls.length, 1);
    assert.match(lic.serverKeyRefused(), /Auto-Switch Brain/);
    // Remembered: neither routing nor ranking asks the server again this session.
    await assert.rejects(lic.route({ prompt: 'again', roster: {} }), (e) => e.code === 'router_paid_only');
    await assert.rejects(lic.rank({ preset: 'balanced', models: [] }), (e) => e.code === 'router_paid_only');
    assert.strictEqual(srv.calls.length, 1, 'no second request after the refusal');
    // A sign-in, sign-out or licence refresh forgets it.
    lic.clearServerKeyRefusal();
    assert.strictEqual(lic.serverKeyRefused(), '');

    // A 1.7.43-1.7.45 server says paid_plan_required: the same thing.
    const old = fakeServer(() => json(402, { error: 'paid_plan_required', message: 'Pro only.' }));
    lic.configure({ fetch: old.fetchImpl });
    await assert.rejects(lic.rank({ preset: 'balanced', models: [] }), (e) => e.code === 'router_paid_only');
    assert.ok(lic.serverKeyRefused());
    lic.clearServerKeyRefusal();

    // Other failures keep their own code and are not remembered.
    const busy = fakeServer(() => json(429, { error: 'rate_limited', message: 'Too many routing requests.' }));
    lic.configure({ fetch: busy.fetchImpl });
    await assert.rejects(lic.route({ prompt: 'hi', roster: {} }), (e) => e.code === 'rate_limited');
    assert.strictEqual(lic.serverKeyRefused(), '');
  } finally {
    lic.clearServerKeyRefusal();
    lic.configure({ fetch: globalThis.fetch, secretstore: null });
  }
});

test('Auto with no key of its own: router_paid_only falls back to the built-in rules, says so once with "Add a key", never throws', async () => {
  let managedCalls = 0;
  tr.setManagedRouter(async () => {
    managedCalls += 1;
    const e = new Error(SERVER_MSG); e.code = 'router_paid_only'; e.status = 402; throw e;
  });
  tr._resetPaidPlanNotice();
  try {
    const ask = () => tr.dispatchWithDeepSeekFlash({
      prompt: 'Refactor the auth module', words: 'Refactor the auth module',
      availableModels: ['claude-opus-5-5', 'gpt-5.5-mini'],
      autoSwitchConfig: { source: 'openrouter_free', apiKey: '' },
      fetchImpl: async () => { throw new Error('no provider call without a key'); },
    });
    const first = await ask();
    assert.strictEqual(first.via, 'heuristic');
    assert.ok(first.model, 'a model is still picked');
    assert.match(first.notice, /part of Pro[\s\S]*Akron Tiny[\s\S]*own[\s\S]*Auto-Switch Brain/);
    assert.deepStrictEqual(first.noticeAction, { label: 'Add a key', section: 'orchestrator', focus: 'deepseek-router' });
    const second = await ask();
    assert.strictEqual(second.via, 'heuristic');
    assert.strictEqual(second.notice, undefined, 'said once per app session');
    assert.strictEqual(second.noticeAction, undefined);
    assert.strictEqual(managedCalls, 2);

    // The older server code is understood too.
    tr._resetPaidPlanNotice();
    tr.setManagedRouter(async () => { const e = new Error(''); e.code = 'paid_plan_required'; throw e; });
    const legacy = await ask();
    assert.match(legacy.notice, /hosted decision maker is part of Pro \(\$10\/month or \$96\/year\)[\s\S]*Akron Tiny[\s\S]*Auto-Switch Brain/, 'a fallback text when the server sends none');
    assert.strictEqual(legacy.notice, tr.ROUTER_PAID_ONLY_NOTICE);
  } finally {
    tr.setManagedRouter(null);
    tr._resetPaidPlanNotice();
  }
});

test('Auto with a key of the user\'s own never asks akroncode.dev', async () => {
  let managedCalls = 0;
  tr.setManagedRouter(async () => { managedCalls += 1; return null; });
  const provider = [];
  try {
    const out = await tr.dispatchWithDeepSeekFlash({
      prompt: 'Refactor the auth module across services', words: 'Refactor the auth module across services',
      availableModels: ['claude-opus-5-5', 'gpt-5.5-mini'],
      autoSwitchConfig: { source: 'deepseek_api', apiKey: 'test-user-key', baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-v4-flash' },
      fetchImpl: async (url, init) => {
        provider.push({ url: String(url), auth: init.headers.Authorization || init.headers.authorization });
        return json(200, { model: 'deepseek-v4-flash', choices: [{ message: { content: '{"role":"planner","tier":5,"modelId":"claude-opus-5-5","reason":"multi-file"}' } }] });
      },
    });
    assert.strictEqual(managedCalls, 0);
    assert.strictEqual(provider.length, 1);
    assert.match(provider[0].auth, /test-user-key/);
    assert.strictEqual(out.model, 'claude-opus-5-5');
    assert.notStrictEqual(out.via, 'akron-router');
  } finally { tr.setManagedRouter(null); }
});

test('Pick best models: router_paid_only gives the built-in ranking and an "Add a key" hint; an own key ranks under its own name', async () => {
  const rows = [
    { model: 'claude-opus-5-5', oauthProvider: 'anthropic', enabled: true },
    { model: 'gpt-5.5-mini', baseURL: 'https://api.openai.com/v1', apiKey: 'x', enabled: true },
  ];
  const ping = async () => ({ ok: true });
  const refused = await autopick.autopick({
    rows, preset: 'balanced', ping,
    rank: async () => { const e = new Error(SERVER_MSG); e.code = 'router_paid_only'; throw e; },
  });
  assert.strictEqual(refused.ok, true);
  assert.strictEqual(refused.by, 'built-in ranking');
  assert.strictEqual(refused.needsKey, true);
  assert.match(refused.note, /part of Pro \(\$10\/month or \$96\/year\)[\s\S]*Auto-Switch Brain/);
  assert.ok(refused.supervisorKey, 'a supervisor is still chosen');

  // Hunt 58: the prompt names models by anonymous keys (no account or API-key fragment), so the answer uses those.
  const own = await autopick.autopick({
    rows, preset: 'balanced', ping, askLabel: 'OpenRouter (your key)',
    ask: async (p) => {
      const keys = [...p.matchAll(/"key":"([^"]+)"/g)].map((m) => m[1]);
      return JSON.stringify({ supervisor: keys[0], tiers: { [keys[0]]: 'critical', [keys[1]]: 'small' } });
    },
    rank: async () => { throw new Error('the server is not asked when the user has a key'); },
  });
  assert.strictEqual(own.by, 'OpenRouter (your key)');
  assert.strictEqual(own.needsKey, undefined);
});

test('settingsFocus: notice actions are cleaned, and "Add a key" waits for the Auto-Switch Brain card', async () => {
  const sf = await import('../src/utils/settingsFocus.js');
  assert.deepStrictEqual(sf.cleanNoticeAction({ label: 'Add a key', section: 'orchestrator', focus: 'deepseek-router', evil: 1 }), { label: 'Add a key', section: 'orchestrator', focus: 'deepseek-router' });
  assert.strictEqual(sf.cleanNoticeAction({ label: '', section: 'orchestrator' }), null);
  assert.strictEqual(sf.cleanNoticeAction({ label: 'x', section: 'javascript:alert(1)' }), null);
  assert.deepStrictEqual(sf.noticeOpts({ type: 'notice', text: 't', action: { label: 'Add a key', section: 'orchestrator', focus: 'deepseek-router' } }), { action: { label: 'Add a key', section: 'orchestrator', focus: 'deepseek-router' }, kind: 'warning' });
  assert.strictEqual(sf.noticeOpts({ type: 'notice', text: 't' }), undefined);
  sf.requestSettingsFocus('deepseek-router');
  assert.strictEqual(sf.takeSettingsFocus('media-key'), false);
  assert.strictEqual(sf.takeSettingsFocus('deepseek-router'), true);
  assert.strictEqual(sf.takeSettingsFocus('deepseek-router'), false, 'taken once');
});

test('wired: the notice carries its action to a toast button that opens the Auto-Switch Brain card', () => {
  assert.match(read('electron', 'agent-loop.js'), /emit\(\{ type: 'notice', text: autoRoutedMeta\.notice, \.\.\.\(autoRoutedMeta\.noticeAction \? \{ action: autoRoutedMeta\.noticeAction \} : \{\}\) \}\)/);
  assert.match(read('src', 'hooks', 'useAutobotEventStream.js'), /setNotice\(String\(evt\.text \|\| ''\), noticeOpts\(evt\)\)/);
  const nc = read('src', 'components', 'NotificationCenter.jsx');
  assert.match(nc, /runNoticeAction\(activeToast\.action\)/);
  assert.match(nc, /TOAST_ACTION_DURATION_MS/);
  const app = read('src', 'App.jsx');
  assert.match(app, /if \(focus\) requestSettingsFocus\(focus\)/, 'akron:open-settings honours focus');
  assert.match(app, /if \(opts && opts\.focus\) requestSettingsFocus\(opts\.focus\)/, 'the model picker\'s "Use a routing key" lands on the card');
  const card = read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx');
  assert.match(card, /takeSettingsFocus\('deepseek-router'\)/);
  assert.match(card, /data-testid="autoswitch-paid-only-note"/);
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  assert.match(ipc, /paidOnly: !hasKey && serverKeyPaidOnly\(\)/);
  assert.match(ipc, /!lic\.serverKeyRefused\(\)/, 'no "Routing by Akron" after the server said no');
  assert.match(read('src', 'components', 'settings', 'AutoPickCard.jsx'), /result\.needsKey &&/);
});

test('no provider key ships in the app: no DeepSeek, OpenRouter or other sk- key literal in electron/ or src/', () => {
  const KEY_RES = [
    /\bsk-[a-f0-9]{32}\b/, // DeepSeek keys: sk- and 32 hex characters
    /\bsk-or-v1-[a-f0-9]{48,}\b/, // OpenRouter
    /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{32,}\b/, // any other long sk- secret
  ];
  const hits = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === 'node_modules' || ent.name === 'vendor' || ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) { walk(full); continue; }
      if (!/\.(c?m?jsx?|tsx?|json|html|css|md|txt|ya?ml|env|sh)$/i.test(ent.name)) continue;
      const text = fs.readFileSync(full, 'utf8');
      for (const re of KEY_RES) {
        const m = re.exec(text);
        if (m) hits.push(`${path.relative(ROOT, full)}: ${m[0].slice(0, 10)}…`);
      }
    }
  };
  walk(path.join(ROOT, 'electron'));
  walk(path.join(ROOT, 'src'));
  assert.deepStrictEqual(hits, [], 'a provider key literal was found');
  // The managed path sends only the device's sign-in token; the key stays on akroncode.dev.
  const licSrc = read('electron', 'license.js');
  assert.match(licSrc, /authorization: 'Bearer ' \+ token/);
  assert.ok(!/deepseek_key|DEEPSEEK_API_KEY/.test(licSrc), 'license.js never reads a DeepSeek key');
});

// 46p hand round (5 Dec 20:22, trial plan): Pick best models said "Akron ranks them through
// akroncode.dev (no key needed)" on every plan, but the server ranks only for Pro. The card now says so.
test('Pick best models says the akroncode.dev ranking is for Pro, and what other plans get', () => {
  const card = require('fs').readFileSync(require('path').join(__dirname, '..', 'src', 'components', 'settings', 'AutoPickCard.jsx'), 'utf8');
  assert.doesNotMatch(card, /Akron ranks them through akroncode\.dev \(no key needed;/);
  assert.match(card, /On Pro, Akron ranks them through akroncode\.dev \(no key needed\); with your own DeepSeek key, DeepSeek V4\.1 ranks them directly; on other plans with no key, Akron&apos;s built-in ranking is used\./);
});
