'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert/strict');
const ap = require('../electron/model-autopick');

const ROWS = [
  { model: 'claude-fable-5-2', oauthProvider: 'claude:me' },
  { model: 'claude-haiku-5-5', oauthProvider: 'claude:me' },
  { model: 'claude-opus-5-5-low', oauthProvider: 'antigravity:me' },
  { model: 'gpt-5.4', oauthProvider: 'chatgpt:me' },
  { model: 'kimi-k3', oauthProvider: 'kimi:me' },
  { model: 'glm-5.3-flash', oauthProvider: 'zai:me' },
  { model: 'gemma4:latest', baseURL: 'http://127.0.0.1:11434/v1' },
];
const ping = async (r) => (r.oauthProvider === 'antigravity:me' ? { ok: false, error: 'Your AI credits balance is too low to continue.' } : { ok: true });

test('live test: dead accounts are never picked; every tier and a supervisor are filled', async () => {
  const progress = [];
  const out = await ap.autopick({ rows: ROWS, preset: 'quality', ping, onProgress: (e) => progress.push(e) });
  assert.equal(out.tested, ROWS.length);
  assert.equal(progress.length, ROWS.length);
  const dead = out.results.find((x) => x.model === 'claude-opus-5-5-low');
  assert.equal(dead.ok, false);
  assert.match(dead.error, /credits/);
  assert.equal(dead.tier, null);
  const tiers = new Set(out.results.filter((x) => x.ok).map((x) => x.tier));
  for (const t of ['small', 'heavy', 'critical']) assert.ok(tiers.has(t), 'tier ' + t);
  const sup = out.results.find((x) => x.supervisor);
  assert.ok(sup && sup.ok && sup.tier === 'critical', 'supervisor is a live critical model');
  assert.equal(out.by, 'built-in ranking');
});

test('free preset tests only free/local models', async () => {
  const out = await ap.autopick({ rows: ROWS, preset: 'free', ping });
  assert.deepEqual(out.results.map((x) => x.model), ['gemma4:latest']);
});

test('DeepSeek refinement is used when valid, ignored when it names unknown models', async () => {
  const good = await ap.autopick({ rows: ROWS, preset: 'balanced', ping, ask: async (prompt) => {
    const keys = [...prompt.matchAll(/"key":"([^"]+)"/g)].map((m) => m[1]);
    return JSON.stringify({ supervisor: keys.find((k) => k.includes('gpt-5.4')), tiers: Object.fromEntries(keys.map((k) => [k, 'heavy'])) });
  } });
  assert.equal(good.by, 'DeepSeek V4.1');
  assert.ok(good.results.find((x) => x.supervisor).model === 'gpt-5.4');
  const bad = await ap.autopick({ rows: ROWS, preset: 'balanced', ping, ask: async () => '{"supervisor":"made-up","tiers":{}}' });
  assert.equal(bad.by, 'built-in ranking');
});

test('a model that never answers counts as failed (timeout), and Apply unticks it and sets tiers + supervisor', async () => {
  const slow = await ap.autopick({ rows: ROWS.slice(0, 2), preset: 'fast', timeoutMs: 50, ping: (r) => (r.model.includes('haiku') ? new Promise(() => {}) : { ok: true }) });
  const hung = slow.results.find((x) => x.model.includes('haiku'));
  assert.equal(hung.ok, false);
  assert.match(hung.error, /no reply/);
  const orch = { enabled: false, activeIndex: 0, providers: ROWS.map((r) => ({ ...r, tier: 'heavy' })) };
  const pick = await ap.autopick({ rows: ROWS, preset: 'quality', ping });
  const next = ap.applyToOrchestrator(orch, pick);
  assert.equal(next.enabled, true);
  assert.equal(next.providers.find((r) => r.model === 'claude-opus-5-5-low').enabled, false);
  assert.equal(next.providers[next.activeIndex].model, pick.results.find((x) => x.supervisor).model);
  assert.equal(next.providers.length, ROWS.length, 'nothing removed');
});

test('rules on the real 15:28 result: Fable supervises (not the fastest), critical is scarce, older Opus drops a tier, small is cheap and fast', () => {
  const mk = (model, account, ms) => ({ key: account + '#' + model, model, account, ok: true, ms, capability: ap.capability(model) });
  const live = [
    mk('deepseek-reasoner', 'https://api.deepseek.com/v1|abc123', 700),
    mk('claude-fable-5-2', 'oauth|claude:me', 1500),
    mk('claude-opus-4-8', 'oauth|claude:me', 1700),
    mk('claude-opus-4-6', 'oauth|claude:me', 2300),
    mk('claude-opus-5-5', 'oauth|claude:me', 4300),
    mk('cursor-grok-4.6-low', 'oauth|cursor:me', 8100),
    mk('cursor-grok-4.5-high', 'oauth|cursor:me', 11500),
    mk('deepseek-chat', 'https://api.deepseek.com/v1|abc123', 400),
    mk('cursor-gpt-5.3-codex-low', 'oauth|cursor:me', 7000),
    mk('claude-haiku-5-5', 'oauth|claude:me', 2000),
  ];
  for (const preset of ['balanced', 'quality', 'fast']) {
    const { supervisorKey, tiers } = ap.assign(live, preset);
    assert.equal(supervisorKey, 'oauth|claude:me#claude-fable-5-2', preset + ': strongest model supervises');
    const crit = Object.values(tiers).filter((t) => t === 'critical').length;
    assert.ok(crit >= 1 && crit <= 3, preset + ': critical is scarce, got ' + crit);
    assert.notEqual(tiers['oauth|claude:me#claude-opus-4-6'], 'critical', 'older Opus is not critical next to 5.5');
    assert.ok(Object.values(tiers).filter((t) => t === 'heavy').length >= 3, preset + ': most workers are heavy');
    assert.ok(Object.values(tiers).includes('small'));
  }
});

test('PICKER.md: default when missing, saved edits are read back, reset restores, and the file reaches DeepSeek', async () => {
  const fs = require('fs'); const os = require('os'); const path = require('path');
  process.env.AKRON_PICKER_MD = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-picker-')), 'PICKER.md');
  assert.equal(ap.readPickerRules(), ap.DEFAULT_PICKER_MD);
  ap.writePickerRules(ap.DEFAULT_PICKER_MD + '\n- Prefer Cursor for coding.\n');
  assert.match(ap.readPickerRules(), /Prefer Cursor for coding/);
  let seen = '';
  await ap.autopick({ rows: [{ model: 'gpt-5.4', oauthProvider: 'chatgpt:me' }], ping: async () => ({ ok: true }), rules: ap.readPickerRules(), ask: async (p) => { seen = p; return '{}'; } });
  assert.match(seen, /PICKER INSTRUCTIONS[\s\S]*Prefer Cursor for coding/);
  assert.equal(ap.writePickerRules(null).isDefault, true);
  delete process.env.AKRON_PICKER_MD;
});

test('owner, 2 Dec: with no DeepSeek key of your own, akroncode.dev ranks them (anonymous ids only)', async () => {
  let sent = null;
  const out = await ap.autopick({ rows: ROWS, preset: 'balanced', ping, rules: 'Prefer Claude for review.', rank: async (req) => {
    sent = req;
    const ids = req.models.map((m) => m.id);
    return { supervisor: ids[ids.length - 1], tiers: Object.fromEntries(ids.map((id, i) => [id, i === ids.length - 1 ? 'critical' : 'heavy'])) };
  } });
  assert.equal(out.by, 'Akron (akroncode.dev)');
  assert.equal(out.note, '');
  assert.ok(sent.models.every((m) => /^m\d+$/.test(m.id) && /^A\d+$/.test(m.account)), 'no keys or accounts leave the computer');
  assert.ok(!JSON.stringify(sent).includes(':me'), 'account names stay here');
  assert.equal(sent.rules, 'Prefer Claude for review.');
  assert.ok(sent.models.some((m) => m.sub === true), 'subscriptions are flagged');
  const sup = out.results.find((x) => x.supervisor);
  assert.ok(sup && sup.ok, 'the supervisor is a live model, mapped back from its id');
  // The server is down: the built-in ranking, with a plain note.
  const down = await ap.autopick({ rows: ROWS, preset: 'balanced', ping, rank: async () => { throw new Error('Akron answered 503'); } });
  assert.equal(down.by, 'built-in ranking');
  assert.match(down.note, /Akron's ranking is unavailable \(Akron answered 503\)/);
  // Your own key wins: the server is not asked.
  let asked = false;
  await ap.autopick({ rows: ROWS, preset: 'balanced', ping, ask: async () => '{}', rank: async () => { asked = true; return null; } });
  assert.equal(asked, false);
  // Signed out and no key: no note asking for a key.
  const none = await ap.autopick({ rows: ROWS, preset: 'balanced', ping });
  assert.equal(none.note, '');
});

test('wired: the IPC passes the server ranking only without a key and when Akron routing is on; the Settings card says so', () => {
  const fs = require('fs'); const path = require('path');
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  // Item 46p: "a key of your own" is any Auto-Switch Brain source (or a DeepSeek key saved earlier), not only DeepSeek.
  assert.match(read('electron', 'ipc', 'ipc-features-2.js'), /const rank = !ask && managedRouterOn\(\) \? \(req\) => require\('\.\.\/license'\)\.rank\(req\) : null;/);
  assert.match(read('electron', 'license.js'), /apiBase\(\) \+ '\/api\/app\/rank'/);
  const card = read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx');
  assert.match(card, /const managed = Boolean\(snapshot && snapshot\.managed\) && !hasKey;/);
  assert.ok(card.includes("'● Ready · by Akron (akroncode.dev)'") && card.includes("'Built-in rules (offline)'"));
  assert.ok(!card.includes("'Not Configured'"), 'no "Not Configured" when routing works without a key');
  assert.ok(card.includes('Your own ${srcMeta.title} key (optional)'));
  assert.match(card, /const showKeyUi = !managed \|\| ownKeyOpen;/, 'signed in: the source choices and key fields are folded away');
  assert.match(card, /\{showKeyUi && \(<>\n\s+<div className="deepseek-source-tabs"/);
  assert.ok(card.includes("{ownKeyOpen ? 'Hide own key settings' : 'Use your own key instead'}"));
  assert.match(card, /<details className="deepseek-how-box">\n\s+<summary>How it works<\/summary>/, 'the long explanation is collapsed');
  assert.match(read('src', 'App.jsx'), /keys: 'orchestrator [^']*auto-switch auto switch brain[^']*pick best models/, 'Settings search finds Auto-Switch and Pick best models');
  assert.ok(!read('src', 'components', 'settings', 'AutoPickCard.jsx').includes('ranks them when its key is saved'));
});
