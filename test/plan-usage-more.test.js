'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 84 F4 (owner, 4 Dec 11:13 and after: "why cursor and all other plans are not showing? only
// 3? grok not showing also.." / "also kimi zai and others .. all providers"): every provider with
// an account gets a Plan usage row. Fake providers only; nothing here reaches a real one.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pu84f4-'));
const prevHome = process.env.AUTOBOT_HOME;
process.env.AUTOBOT_HOME = HOME;
test.after(() => { if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome; });

const more = require('../electron/plan-usage-more');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const esm = (...p) => import(path.join(__dirname, '..', ...p));

// The shape Z.ai's quota endpoint answers with (percentages and resets, no absolute limits).
const ZAI = {
  code: 200, success: true, msg: 'Operation successful',
  data: {
    level: 'pro',
    limits: [
      { type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 23, nextResetTime: 1796385600000 },
      { type: 'TOKENS_LIMIT', unit: 6, number: 1, percentage: 41, nextResetTime: 1796817600000 },
      { type: 'TIME_LIMIT', unit: 5, number: 1, usage: 1000, currentValue: 37, percentage: 3, nextResetTime: 1798761600000 },
    ],
  },
};

test('Z.ai: the 5-hour, weekly and monthly tool windows and the plan, from its own reply', () => {
  const e = more.zaiEntry(ZAI, 5);
  assert.deepStrictEqual(e.windows.map((w) => [w.name, w.used, w.resetAtMs, w.status]), [
    ['5-hour', 0.23, 1796385600000, 'allowed'],
    ['weekly', 0.41, 1796817600000, 'allowed'],
    ['tool calls (month)', 0.03, 1798761600000, 'allowed'],
  ]);
  assert.strictEqual(e.windows[2].detail, '37 of 1000');
  assert.deepStrictEqual(e.facts, { plan: 'GLM Coding Pro' });
  const full = more.zaiEntry({ ...ZAI, data: { limits: [{ type: 'TOKENS_LIMIT', unit: 3, number: 5, percentage: 100, nextResetTime: 1796385600 }] } });
  assert.deepStrictEqual([full.windows[0].status, full.windows[0].resetAtMs], ['rejected', 1796385600000], 'at 100% it is at its limit; a reset in seconds becomes ms');
  for (const bad of [null, {}, { code: 401, success: false, msg: 'auth' }, { code: 200, success: true, data: {} }, { code: 200, success: true, data: { limits: [{ type: 'OTHER' }] } }]) {
    assert.strictEqual(more.zaiEntry(bad), null, JSON.stringify(bad));
  }
});

test('Moonshot: a pay-as-you-go key shows its balance, no made-up limit', () => {
  const e = more.moonshotEntry({ code: 0, status: true, data: { available_balance: 12.4, voucher_balance: 2, cash_balance: 10.4 } }, 9);
  assert.deepStrictEqual(e, { windows: [], facts: { plan: 'API key', credits: '$12.40 left · $2.00 of it vouchers' }, at: 9 });
  assert.strictEqual(more.moonshotEntry({ code: 1, data: null }), null);
});

test('the key goes only to that provider: raw in Authorization for Z.ai, Bearer for Moonshot', async () => {
  const calls = [];
  const fetchImpl = async (url, opts) => { calls.push({ url: String(url), auth: opts.headers.Authorization }); return { ok: true, json: async () => (String(url).includes('moonshot') ? { data: { available_balance: 3 } } : ZAI) }; };
  const z = await more.fetchZai('zk-test-1', { fetchImpl, now: 1 });
  const k = await more.fetchMoonshot('sk-test-2', { fetchImpl, now: 1 });
  assert.ok(z && k);
  assert.deepStrictEqual(calls, [
    { url: 'https://api.z.ai/api/monitor/usage/quota/limit', auth: 'zk-test-1' },
    { url: 'https://api.moonshot.ai/v1/users/me/balance', auth: 'Bearer sk-test-2' },
  ]);
  assert.strictEqual(await more.fetchZai('', { fetchImpl }), null, 'no key, no call');
  assert.strictEqual(calls.length, 2);
  const failing = async () => ({ ok: false, status: 401, json: async () => ({}) });
  assert.strictEqual(await more.fetchZai('zk', { fetchImpl: failing }), null);
});

test('refreshKeyed: every 10 minutes, records each keyed provider; never under tests without a fake', async () => {
  more._reset();
  assert.strictEqual(more.refreshKeyed({ keys: () => [{ provider: 'zai', apiKey: 'x' }], record: () => {} }), null, 'tests never reach a real provider');
  const recorded = [];
  const fetchImpl = async (url) => ({ ok: true, json: async () => (String(url).includes('moonshot') ? { data: { available_balance: 5 } } : ZAI) });
  const keys = () => [{ provider: 'zai', account: 'coding-plan', apiKey: 'zk' }, { provider: 'kimi', account: 'key1', apiKey: 'sk' }, { provider: 'grok', apiKey: 'g' }];
  const n = await more.refreshKeyed({ keys, record: (acct, e) => recorded.push([acct, e.source, e.windows.length]), now: 1_000_000, fetchImpl });
  assert.strictEqual(n, 2);
  assert.deepStrictEqual(recorded, [['zai:coding-plan', 'zai-api', 3], ['kimi:key1', 'kimi-api', 0]]);
  assert.strictEqual(more.refreshKeyed({ keys, record: () => {}, now: 1_000_000 + 60_000, fetchImpl }), null, 'not again within 10 minutes');
  assert.ok(more.refreshKeyed({ keys, record: () => {}, now: 1_000_000 + 10 * 60_000, fetchImpl }), 'again after 10 minutes');
  more._reset();
});

test('every other provider with an account gets a row that says where its limits are, and a limit Akron saw', () => {
  const providers = [
    { id: 'claude', accounts: [{ account: 'cli' }] },
    { id: 'grok', accounts: [{ account: 'cli' }] },
    { id: 'cursor', label: 'Cursor', accounts: [{ account: 'cli' }] },
    { id: 'copilot', accounts: [{ account: 'cli', needsSignIn: true }] }, // signed out: no row
    { id: 'kimi', accounts: [{ account: 'cli' }] },
    { id: 'zai', accounts: [] }, // no account: no row
  ];
  const rows = [{ account: 'claude:cli', windows: [{ name: '5-hour', used: 0.2 }] }];
  const now = 2_000_000;
  const ledger = [{ key: 'bill|grok:cli', label: 'grok:cli', why: 'usage limit reached', resetAtMs: now + 3_600_000 }, { key: 'bill|cursor', label: 'cursor', resetAtMs: now - 5 }];
  const out = more.infoRows({ providers, rows, ledger, now });
  assert.deepStrictEqual(out.map((r) => r.account), ['grok:info', 'cursor:info', 'kimi:info']);
  const grok = out[0];
  assert.ok(grok.info && /inside grok: type \/usage there/.test(grok.note));
  assert.deepStrictEqual(out.map((r) => r.short), ['type /usage in Grok', "in Cursor's app", 'type /usage in Kimi'], 'the Environment panel says where to look');
  assert.deepStrictEqual(grok.limit, { why: 'usage limit reached', resetAtMs: now + 3_600_000 });
  assert.deepStrictEqual(grok.windows, [{ name: 'limit', key: 'ledger', used: 1, status: 'rejected', resetAtMs: now + 3_600_000 }]);
  assert.strictEqual(out[1].limit, undefined, "a limit whose reset has passed is over");
  assert.deepStrictEqual(out[1].windows, []);
  assert.match(out[2].note, /Kimi Code shows its 5-hour and weekly limits only inside kimi/);
});

test('the screens: the status bar meters only rows with figures; the Environment card and Settings show every row', async () => {
  const sb = await esm('src', 'utils', 'statusBar.js');
  (await esm('src', 'utils', 'intl.js')).setAppLocale('en-GB'); // liftText writes times the way the UI's language does (hunt 59 r4, item 13); these lines expect en-GB
  const now = 3_000_000;
  const rows = [
    { account: 'claude:cli', windows: [{ name: '5-hour', used: 0.2 }] },
    { account: 'grok:info', info: true, windows: [], note: 'x' },
    { account: 'cursor:info', info: true, limit: { resetAtMs: now + 2 * 3600_000 }, windows: [{ name: 'limit', used: 1, status: 'rejected', resetAtMs: now + 2 * 3600_000 }] },
    { account: 'kimi:key1', windows: [], facts: { credits: '$5.00 left' } },
  ];
  assert.deepStrictEqual(sb.meterRows(rows).map((r) => r.account), ['claude:cli', 'cursor:info']);
  assert.strictEqual(sb.infoLine(rows[1], now), 'shown only in its own app');
  assert.strictEqual(sb.infoLine({ ...rows[1], short: '/usage in grok' }, now), '/usage in grok');
  assert.match(sb.infoLine(rows[2], now), /^at its limit · lifts \d\d:\d\d$/);
  assert.strictEqual(sb.infoLine(rows[3], now), '$5.00 left');
  assert.strictEqual(sb.vendorName('zai'), 'Z.ai');
  assert.ok(sb.VENDOR_MODEL.zai);

  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  assert.match(ipc, /more\.refreshKeyed\(\{ keys: \(\) => po\.usageKeys\(\), record: pu\.recordEntry \}\)/);
  assert.match(ipc, /return \[\.\.\.rows, \.\.\.more\.infoRows\(\{ providers, rows, ledger \}\)\];/);
  assert.match(read('src', 'components', 'StatusBar.jsx'), /meterRows\(rows\)\.slice\(0, 6\)/);
  assert.match(read('src', 'components', 'chat', 'PlanUsageCard.jsx'), /plain \? infoLine\(r\) : compactLine\(r\)/);
  assert.match(read('src', 'components', 'settings', 'PlanUsagePanel.jsx'), /if \(row\.info\) \{/);
  // Only keys the owner pasted: usageKeys reads the secret store, never a CLI's own credentials.
  const po = read('electron', 'provider-oauth.js');
  const body = po.slice(po.indexOf('function usageKeys()'), po.indexOf('function resolveCopilotStoredToken'));
  assert.match(body, /secretstore\.get\(slotKey\('zai'/);
  assert.match(body, /a\.provider === 'kimi' && a\.source === 'api-key'/);
  assert.doesNotMatch(body, /credentialStore|\.credentials|oauth|keychain/i);
  assert.match(po, /\n  usageKeys,\n/);
});

// ---------- 84 F8 (owner, 4 Dec 11:38: "why all useage not showing ? no endpoints in cli?") ----------
test('F8 Kimi Code: a Kimi Code key reads the same usages endpoint its own CLI asks (5-hour, weekly, month)', async () => {
  // The shape kimi-code's packages/oauth/src/managed-usage.ts parses.
  const body = { usages: { limit_5h: { used_ratio: 0.31, reset_time: '2026-12-04T15:00:00Z' }, limit_7d: { used_ratio: '0.5', reset_time: '2026-12-08T00:00:00Z' }, limit_month_total: { used_ratio: 1.2 } }, boosterWallet: { balance: { type: 'BOOSTER', amount: 500000000, amountLeft: 125000000 } } };
  const e = more.kimiCodeEntry(body, 7);
  assert.deepStrictEqual(e.windows.map((w) => [w.name, w.used, w.resetAtMs, w.status]), [
    ['5-hour', 0.31, Date.parse('2026-12-04T15:00:00Z'), 'allowed'],
    ['weekly', 0.5, Date.parse('2026-12-08T00:00:00Z'), 'allowed'],
    ['month', 1, 0, 'rejected'],
  ]);
  assert.deepStrictEqual(e.facts, { plan: 'Kimi Code', credits: '$1.25 extra usage left' });
  assert.strictEqual(more.kimiCodeEntry({ usages: {} }), null);
  more._reset();
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push([String(url), o.headers.Authorization]); return { ok: true, json: async () => (String(url).includes('kimi.com') ? body : { data: { available_balance: 2 } }) }; };
  const recorded = [];
  await more.refreshKeyed({ keys: () => [{ provider: 'kimi', account: 'code', apiKey: 'sk-kimi-abc' }, { provider: 'kimi', account: 'platform', apiKey: 'sk-plat' }], record: (a, x) => recorded.push([a, x.windows.length, x.facts.plan]), now: 5_000_000, fetchImpl });
  assert.deepStrictEqual(calls, [['https://api.kimi.com/coding/v1/usages', 'Bearer sk-kimi-abc'], ['https://api.moonshot.ai/v1/users/me/balance', 'Bearer sk-plat']]);
  assert.deepStrictEqual(recorded, [['kimi:code', 3, 'Kimi Code'], ['kimi:platform', 0, 'API key']]);
  more._reset();
});

test('F8 Copilot: GitHub\'s documented billing usage with the owner\'s own token; use only, no made-up allowance', async () => {
  const report = { timePeriod: { year: 2026, month: 12 }, user: 'someone', usageItems: [
    { product: 'Copilot', sku: 'copilot_premium_request', model: 'Claude', unitType: 'requests', grossQuantity: 180, discountQuantity: 180, netQuantity: 0, netAmount: 0 },
    { product: 'Copilot', sku: 'copilot_premium_request', model: 'GPT', unitType: 'requests', grossQuantity: 140, discountQuantity: 120, netQuantity: 20, netAmount: 0.8 },
    { product: 'Actions', sku: 'actions_linux', unitType: 'minutes', grossQuantity: 999, netAmount: 3 },
  ] };
  assert.deepStrictEqual(more.copilotEntry(report, 3), { windows: [], facts: { plan: 'GitHub billing', use: '320 premium requests · $0.80 beyond the plan', useShort: '320 premium requests this month' }, at: 3 });
  assert.deepStrictEqual(more.copilotEntry({ usageItems: [] }, 1).facts.use, 'none used');
  assert.strictEqual(more.copilotEntry({ message: 'Not Found' }), null);
  const calls = [];
  const fetchImpl = async (url, o) => {
    calls.push([String(url), o.headers.Authorization, o.headers['X-GitHub-Api-Version']]);
    if (String(url).endsWith('/user')) return { ok: true, json: async () => ({ login: 'octo-cat' }) };
    if (String(url).includes('/ai_credit/')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: true, json: async () => report };
  };
  const e = await more.fetchCopilotWithToken('ghp_test', { fetchImpl, now: Date.UTC(2026, 11, 4) });
  assert.strictEqual(e.facts.useShort, '320 premium requests this month');
  assert.deepStrictEqual(calls.map((c) => c[0]), [
    'https://api.github.com/user',
    'https://api.github.com/users/octo-cat/settings/billing/ai_credit/usage?year=2026&month=12',
    'https://api.github.com/users/octo-cat/settings/billing/premium_request/usage?year=2026&month=12',
  ]);
  assert.ok(calls.every((c) => c[1] === 'Bearer ghp_test' && c[2] === '2026-03-10'), 'the token goes only to api.github.com');
  const bad = async (url) => ({ ok: true, json: async () => (String(url).endsWith('/user') ? { login: 'x/../evil' } : report) });
  assert.strictEqual(await more.fetchCopilotWithToken('t', { fetchImpl: bad }), null, 'a strange login is never put in a path');
});

test('F8 Grok and the GitHub CLI: their own commands, every 10 minutes; the notes say what they answered', async () => {
  assert.deepStrictEqual(more.grokEntry({ config: { creditUsagePercent: 42, currentPeriod: { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' } } }, 9),
    { windows: [{ name: 'month', key: 'billing_period', used: 0.42, resetAtMs: Date.parse('2027-01-01T00:00:00Z'), status: 'allowed' }], facts: {}, at: 9 });
  assert.strictEqual(more.grokEntry({ creditUsagePercent: 100 }).windows[0].status, 'rejected');
  assert.strictEqual(more.grokEntry({ error: 'x' }), null);
  more._reset();
  assert.strictEqual(more.refreshCliUsage({ record: () => {} }), null, 'tests never start a real CLI');
  const which = (b) => `/bin/${b}`;
  const recorded = [];
  const record = (a, x) => recorded.push([a, x.source, x.windows.length]);
  // On this Mac (4 Dec): grok refuses on its shell route; gh's sign-in lacks the "user" scope.
  const refusing = async (bin, args) => {
    if (bin.endsWith('grok')) return { ok: false, stdout: '', stderr: "Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead." };
    if (args[1] === 'user') return { ok: true, stdout: 'octo-cat\n', stderr: '' };
    return { ok: false, stdout: '{"message":"Not Found"}', stderr: 'gh: Not Found (HTTP 404)\ngh: This API operation needs the "user" scope. To request it, run:  gh auth refresh -h github.com -s user' };
  };
  const seen = [];
  await more.refreshCliUsage({ record, run: async (b, a) => { seen.push([b, ...a].join(' ')); return refusing(b, a); }, which, now: 9_000_000 });
  assert.deepStrictEqual(seen, [
    '/bin/grok usage --json',
    '/bin/gh api user --jq .login',
    '/bin/gh api -H X-GitHub-Api-Version: 2026-03-10 /users/octo-cat/settings/billing/ai_credit/usage?year=1970&month=1',
    '/bin/gh api -H X-GitHub-Api-Version: 2026-03-10 /users/octo-cat/settings/billing/premium_request/usage?year=1970&month=1',
  ]);
  assert.deepStrictEqual(recorded, []);
  const rows = more.infoRows({ providers: [{ id: 'grok', accounts: [{ account: 'cli' }] }, { id: 'copilot', accounts: [{ account: 'cli' }] }], rows: [] });
  assert.match(rows[0].note, /on this computer it still answers that it can't show plan usage here/);
  assert.match(rows[1].note, /gh auth refresh -h github\.com -s user/);
  assert.strictEqual(rows[1].short, 'after one more GitHub sign-in');
  // F10 (hand test 12:02): the notes are plain text: no backticks, and none sends you to Settings from Settings.
  for (const id of ['grok', 'copilot', 'kimi', 'cursor', 'gemini', 'claude', 'chatgpt', 'antigravity']) {
    assert.doesNotMatch(String(more.noteFor(id)), /`/, id);
    assert.doesNotMatch(String(more.noteFor(id)), /in Settings → Models & Accounts/, id);
  }
  assert.match(more.noteFor('kimi'), /sk\u2011kimi\u2011…/, 'the key prefix never breaks across lines');
  assert.strictEqual(more.refreshCliUsage({ record, run: refusing, which, now: 9_000_000 + 60_000 }), null, 'not again within 10 minutes');
  // Once they answer, their figures are recorded.
  const answering = async (bin, args) => {
    if (bin.endsWith('grok')) return { ok: true, stdout: JSON.stringify({ config: { creditUsagePercent: 12, currentPeriod: { end: '2027-01-01T00:00:00Z' } } }), stderr: '' };
    if (args[1] === 'user') return { ok: true, stdout: 'octo-cat\n', stderr: '' };
    return { ok: true, stdout: JSON.stringify({ usageItems: [{ product: 'Copilot', unitType: 'requests', grossQuantity: 7 }] }), stderr: '' };
  };
  await more.refreshCliUsage({ record, run: answering, which, now: 9_000_000 + 10 * 60_000 });
  assert.deepStrictEqual(recorded, [['grok:cli', 'grok-usage', 1], ['copilot:github', 'github-billing', 0]]);
  // A Copilot token given to Akron is used instead of the GitHub CLI; a signed-out provider is not asked.
  const asked = [];
  await more.refreshCliUsage({ record, run: async (b, a) => { asked.push(b); return answering(b, a); }, which, now: 9_000_000 + 30 * 60_000, grok: false, haveCopilotToken: () => true });
  assert.deepStrictEqual(asked, []);
  more._reset();
});

test('F8 the store keeps an entry with facts and no windows (a Moonshot balance was dropped before)', () => {
  const pu = require('../electron/plan-usage');
  pu._reset();
  assert.ok(pu.recordEntry('kimi:platform', { label: 'kimi', windows: [], facts: { plan: 'API key', credits: '$3.00 left' }, source: 'kimi-api', at: 1 }));
  assert.strictEqual(pu.recordEntry('x:y', { windows: [], facts: {} }), null, 'nothing at all is still not kept');
  assert.deepStrictEqual(pu.list(2).map((r) => [r.account, r.facts.credits]), [['kimi:platform', '$3.00 left']]);
  pu._reset();
  const po = read('electron', 'provider-oauth.js');
  const body = po.slice(po.indexOf('function usageKeys()'), po.indexOf('function resolveCopilotStoredToken'));
  assert.match(body, /a\.provider === 'copilot'[\s\S]*resolveCopilotStoredToken\(a\.account\)/);
  assert.match(read('electron', 'ipc', 'ipc-features-2.js'), /more\.refreshCliUsage\(\{ record: pu\.recordEntry, grok: signed\('grok'\), copilot: signed\('copilot'\), haveCopilotToken: /);
  assert.match(read('src', 'components', 'settings', 'PlanUsagePanel.jsx'), /\{f\.use && <div className="pu-fact">This month: \{f\.use\}<\/div>\}/);
  // F9 (hand test 12:01): the Environment card asks again every 30 s, so what a CLI check finds shows without reopening the panel.
  // 84 F12: and at once when new figures arrive; both stop when the card closes.
  assert.match(read('src', 'components', 'chat', 'PlanUsageCard.jsx'), /const t = (?:setInterval|setVisibleInterval)\(load, 30000\);\s*const off = api && api\.onPlanUsageChanged \? api\.onPlanUsageChanged\(load\) : null;[^\n]*\s*return \(\) => \{ alive = false; (?:clearInterval|clearVisibleInterval)\(t\); if \(off\) off\(\); \};/);
});

// Item 84 F11 (hand test 4 Dec, 14:06): after a start Copilot's row read "on github.com" until the
// first check came back, then "after one more GitHub sign-in". The CLIs' last answer is kept on disk.
test('F11: what the CLIs answered last is kept, so a row starts as it was left', async () => {
  const file = path.join(HOME, 'plan-usage-cli.json');
  try { fs.unlinkSync(file); } catch (_) {}
  more._reset();
  const which = (b) => `/usr/local/bin/${b}`;
  const refusing = async (bin, args) => {
    if (bin.endsWith('grok')) return { ok: false, stdout: '', stderr: "Error: can't show your plan's usage here yet. Run /usage inside grok instead." };
    if (args[1] === 'user') return { ok: true, stdout: 'octo-cat\n', stderr: '' };
    return { ok: false, stdout: '', stderr: 'gh: This API operation needs the "user" scope. To request it, run:  gh auth refresh -h github.com -s user' };
  };
  await more.refreshCliUsage({ record: () => {}, run: refusing, which, now: 50_000_000 });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { grok: 'refused', gh: 'scope' }, 'two words, in the test\'s own folder');
  // A new start: the module forgets, the file remembers.
  delete require.cache[require.resolve('../electron/plan-usage-more')];
  const fresh = require('../electron/plan-usage-more');
  assert.strictEqual(fresh.shortFor('copilot'), 'after one more GitHub sign-in', 'right after a start');
  assert.match(fresh.noteFor('grok'), /still answers that it can't show plan usage here/);
  // A Copilot token given to Akron replaces the GitHub CLI's answer.
  await fresh.refreshCliUsage({ record: () => {}, run: refusing, which, now: 60_000_000, grok: false, haveCopilotToken: () => true });
  assert.strictEqual(JSON.parse(fs.readFileSync(file, 'utf8')).gh, '');
  assert.strictEqual(fresh.shortFor('copilot'), 'on github.com');
  // Words it does not know are ignored.
  fs.writeFileSync(file, JSON.stringify({ grok: '<b>x</b>', gh: 'scope' }));
  delete require.cache[require.resolve('../electron/plan-usage-more')];
  const third = require('../electron/plan-usage-more');
  assert.strictEqual(third.shortFor('copilot'), 'after one more GitHub sign-in');
  assert.strictEqual(third.noteFor('grok'), third.WHERE.grok);
  third._reset();
  more._reset();
});

