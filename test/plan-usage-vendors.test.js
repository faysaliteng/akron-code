'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 84: plan usage for every signed-in provider, not only Claude. Codex (its session
// log and Akron's app-server), Antigravity (`agy usage --json`), the meters that group
// a provider's windows, and a stale row of last week hidden.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

// One temp data folder for the whole file, restored only at the very end (tests never
// touch the owner's real ~/.autobot).
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pu84-'));
const prevHome = process.env.AUTOBOT_HOME;
process.env.AUTOBOT_HOME = HOME;
test.after(() => { if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome; });

const pu = require('../electron/plan-usage');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const esm = (...p) => import(path.join(__dirname, '..', ...p));

test('the data file is in the temp folder', () => {
  assert.ok(pu.file().startsWith(HOME), pu.file());
});

test('window lengths are named the way people say them', () => {
  assert.deepStrictEqual(pu.windowFromMinutes(300), { name: '5-hour', key: 'five_hour' });
  assert.deepStrictEqual(pu.windowFromMinutes(10080), { name: 'weekly', key: 'seven_day' });
  assert.strictEqual(pu.windowFromMinutes(43200).name, 'monthly');
  assert.strictEqual(pu.windowFromMinutes(1440).name, 'daily');
  assert.strictEqual(pu.windowFromMinutes(4320).name, '3-day');
  assert.strictEqual(pu.windowFromMinutes(120).name, '2-hour');
  assert.strictEqual(pu.windowFromMinutes(0).name, 'limit');
});

test("Codex's rate_limits: a paid plan's 5-hour and weekly windows, a free plan's month, a hit limit", () => {
  const paid = pu.codexEntry({ primary: { used_percent: 12, window_minutes: 300, resets_at: 1764850000 }, secondary: { used_percent: 41, window_minutes: 10080, resets_at: 1765300000 }, plan_type: 'plus', credits: { has_credits: false, unlimited: false, balance: null } }, 5);
  assert.deepStrictEqual(paid.windows.map((w) => [w.name, w.used]), [['weekly', 0.41], ['5-hour', 0.12]]);
  assert.strictEqual(paid.windows[1].resetAtMs, 1764850000 * 1000);
  assert.deepStrictEqual(paid.facts, { plan: 'plus' });
  const free = pu.codexEntry({ primary: { used_percent: 3, window_minutes: 43200, resets_at: 1767000000 }, plan_type: 'free' });
  assert.strictEqual(free.windows[0].name, 'monthly');
  const hit = pu.codexEntry({ primary: { used_percent: 100, window_minutes: 300, resets_at: 1 }, secondary: { used_percent: 60, window_minutes: 10080, resets_at: 2 }, rate_limit_reached_type: 'primary', credits: { unlimited: true } });
  assert.strictEqual(hit.windows.find((w) => w.name === '5-hour').status, 'rejected');
  assert.strictEqual(hit.windows.find((w) => w.name === 'weekly').status, '');
  assert.strictEqual(hit.facts.credits, 'unlimited');
  assert.strictEqual(pu.codexEntry(null), null);
  assert.strictEqual(pu.codexEntry({}), null);
});

test("Codex's newest session log tail gives the latest figures; tests never read the real ~/.codex", () => {
  const codexHome = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-codexhome-'));
  const day = path.join(codexHome, 'sessions', '2026', '12', '04');
  fs.mkdirSync(day, { recursive: true });
  const line = (ts, used) => JSON.stringify({ timestamp: ts, type: 'event_msg', payload: { type: 'token_count', rate_limits: { primary: { used_percent: used, window_minutes: 300, resets_at: 1764850000 }, secondary: { used_percent: 20, window_minutes: 10080, resets_at: 1765300000 }, plan_type: 'pro' } } });
  fs.writeFileSync(path.join(day, 'rollout-2026-12-04T09-00-00-a.jsonl'), [JSON.stringify({ type: 'session_meta' }), line('2026-12-04T09:01:00Z', 10), line('2026-12-04T09:05:00Z', 15), ''].join('\n'));
  const got = pu.readCodexLatest({ codexHome });
  assert.strictEqual(got.windows.find((w) => w.name === '5-hour').used, 0.15);
  assert.strictEqual(got.at, Date.parse('2026-12-04T09:05:00Z'));
  pu._reset();
  assert.strictEqual(pu.refreshCodex({ now: Date.now() }), null, 'no codexHome under AKRON_TEST: skipped');
  const rec = pu.refreshCodex({ now: Date.now(), codexHome });
  assert.strictEqual(rec.account, pu.CODEX_ACCOUNT);
  assert.strictEqual(rec.facts.plan, 'pro');
  assert.strictEqual(rec.source, 'codex-log');
});

test("Akron's Codex app-server snapshot (camelCase) is recorded the same way", () => {
  pu._reset();
  const snap = { rateLimits: { limitId: 'codex', primary: { usedPercent: 33, windowDurationMins: 300, resetsAt: 1764850000 }, secondary: { usedPercent: 7, windowDurationMins: 10080, resetsAt: 1765300000 }, credits: { hasCredits: true, unlimited: false, balance: '12.50' }, planType: 'plus', rateLimitReachedType: null } };
  const e = pu.codexSnapshotEntry(snap, 9);
  assert.deepStrictEqual(e.windows.map((w) => [w.name, w.used]), [['5-hour', 0.33], ['weekly', 0.07]]);
  assert.deepStrictEqual(e.facts, { plan: 'plus', credits: '12.50' });
  const rec = pu.recordCodexSnapshot(snap.rateLimits, { now: 10 });
  assert.strictEqual(rec.source, 'codex-app-server');
  assert.strictEqual(pu.recordCodexSnapshot({}), null);
  const src = read('electron', 'codex-app-server.js');
  assert.match(src, /method === 'account\/rateLimits\/updated'[\s\S]{0,120}recordCodexSnapshot\(p\)/);
  assert.match(src, /request\('account\/rateLimits\/read', \{\}, 5000\)/);
});

// Shaped like a real `agy usage --json` (4 Dec 2026), no account details in it.
const AGY = {
  status: 'SUCCESS',
  command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [
      { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.70, reset_time: '2026-12-08T15:47:43Z' },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 0.97, reset_time: '2026-12-04T13:10:00Z' },
    ] },
    { name: 'Claude and GPT models', buckets: [
      { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.95, reset_time: '2026-12-09T08:00:00Z' },
      { id: '3p-5h', window: '5h', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
    ] },
  ] } },
};

test("agy's usage buckets become windows per model group; an unused bucket's 1970 reset is ignored", () => {
  const e = pu.agyEntry(AGY, 1);
  const by = Object.fromEntries(e.windows.map((w) => [w.key, w]));
  assert.strictEqual(by['gemini-weekly'].name, 'weekly · Gemini');
  assert.ok(Math.abs(by['gemini-weekly'].used - 0.30) < 1e-9);
  assert.strictEqual(by['gemini-5h'].name, '5-hour · Gemini');
  assert.strictEqual(by['gemini-5h'].kind, 'five_hour');
  assert.strictEqual(by['3p-weekly'].name, 'weekly · Claude and GPT');
  assert.strictEqual(by['3p-5h'].resetAtMs, 0);
  assert.strictEqual(by['3p-5h'].used, 0);
  assert.strictEqual(e.windows[0].key, 'gemini-weekly', 'most used first');
  assert.strictEqual(pu.agyEntry({ command: { data: { groups: [] } } }), null);
  assert.strictEqual(pu.agyEntry(null), null);
  const empty = pu.agyEntry({ command: { data: { groups: [{ name: 'Gemini Models', buckets: [{ id: 'x', window: '5h', remaining_fraction: 0, reset_time: '2026-12-04T13:10:00Z' }] }] } } });
  assert.strictEqual(empty.windows[0].status, 'rejected');
});

test('refreshAntigravity: never the real CLI under tests; records; backs off after a failure; a turn asks again sooner', async () => {
  pu._reset();
  const T0 = Date.parse('2026-12-04T10:00:00Z');
  assert.strictEqual(pu.refreshAntigravity({ now: T0 }), null, 'no runner under AKRON_TEST: skipped');
  let calls = 0;
  const run = async () => { calls += 1; return AGY; };
  const rec = await pu.refreshAntigravity({ now: T0, run, resolveBin: async () => '/fake/agy' });
  assert.strictEqual(rec.account, pu.AGY_ACCOUNT);
  assert.strictEqual(rec.source, 'agy-usage');
  assert.strictEqual(pu.refreshAntigravity({ now: T0 + 5 * 60000, run }), null, 'within 10 minutes: not asked again');
  pu.noteAntigravityTurn();
  const again = await pu.refreshAntigravity({ now: T0 + 2 * 60000, run, resolveBin: async () => '/fake/agy' });
  assert.ok(again, 'a minute after an Antigravity turn it asks again');
  assert.strictEqual(calls, 2);
  // A failure (not signed in): once an hour after that.
  const bad = async () => null;
  assert.strictEqual(await pu.refreshAntigravity({ now: T0 + 20 * 60000, run: bad, resolveBin: async () => '/fake/agy' }), null);
  assert.strictEqual(pu.refreshAntigravity({ now: T0 + 40 * 60000, run: bad }), null, 'backing off');
  const src = read('electron', 'plan-usage.js');
  assert.match(src, /delete env\.GEMINI_API_KEY/, 'an API key would put agy in API mode, where usage refuses');
  assert.match(src, /\['usage', '--json'\]/);
  assert.match(read('electron', 'cli-runner.js'), /resolved\.kind === 'antigravity'[\s\S]{0,80}noteAntigravityTurn\(\)/);
});

test("last week's copy of a subscription is hidden; a passed reset reads reset with no time", () => {
  pu._reset();
  const now = Date.parse('2026-12-04T10:00:00Z');
  const week = 7 * 86400000;
  const nextThu = Date.parse('2026-12-10T17:00:00Z');
  pu.recordEntry('claude:claude-cli', { windows: [{ name: 'weekly', key: 'seven_day', used: 0.5, resetAtMs: nextThu - week, status: '' }], at: now - 8 * 86400000 });
  pu.recordEntry('claude:me_example.com', { windows: [{ name: 'weekly', key: 'seven_day', used: 0.02, resetAtMs: nextThu, status: '' }], at: now - 60000 });
  pu.recordEntry('chatgpt:old', { windows: [{ name: '5-hour', key: 'five_hour', used: 0.9, resetAtMs: now - 3600000, status: '' }], at: now - 86400000 });
  const rows = pu.list(now);
  assert.deepStrictEqual(rows.map((r) => r.account), ['claude:me_example.com', 'chatgpt:old']);
  const old = rows[1].windows[0];
  assert.strictEqual(old.status, 'reset');
  assert.strictEqual(old.used, 0);
  assert.strictEqual(old.resetAtMs, 0, 'no "resets Thu 18:00" for a time already past');
});

test('meters: one per kind of window (the fullest), a compact line, names and lift times', async () => {
  const sb = await esm('src', 'utils', 'statusBar.js');
  (await esm('src', 'utils', 'intl.js')).setAppLocale('en-GB'); // liftText writes times the way the UI's language does (hunt 59 r4, item 13); these lines expect en-GB
  const now = Date.parse('2026-12-04T10:00:00Z');
  const ag = pu.agyEntry(AGY, now);
  const groups = sb.windowGroups(ag.windows);
  assert.deepStrictEqual(groups.map((g) => g.name), ['5-hour', 'weekly']);
  assert.strictEqual(groups[0].parts, 2);
  assert.ok(Math.abs(groups[1].used - 0.30) < 1e-9, 'weekly shows the fuller Gemini bucket');
  assert.match(sb.accountMeter({ windows: ag.windows }, now).text, /^3% \S+.* · 30% /);
  assert.match(sb.compactLine({ windows: ag.windows }, now), /^3% 5h · 30% week · lifts /);
  assert.strictEqual(sb.compactLine({ windows: [{ name: '5-hour', used: 1, status: 'rejected', resetAtMs: now + 3600000 }] }, now).startsWith('at limit (5h)'), true);
  assert.strictEqual(sb.compactLine({ windows: [] }, now), '');
  assert.strictEqual(sb.vendorName('chatgpt'), 'Codex');
  assert.strictEqual(sb.vendorName('antigravity'), 'Antigravity');
  assert.strictEqual(sb.vendorOf({ account: 'antigravity:agy-cli' }), 'antigravity');
  assert.strictEqual(sb.liftText(now - 1, now), '');
  assert.match(sb.liftText(now + 2 * 3600000, now), /^lifts \d\d:\d\d · in 2h 0m$/);
  assert.match(sb.liftText(now + 3 * 86400000, now), /^lifts [A-Z][a-z]{2} \d\d:\d\d · in 3d 0h$/);
  assert.match(sb.liftText(now + 20 * 86400000, now), /^lifts \d{1,2} [A-Z][a-z]{2} · in 20d 0h$/);
  assert.deepStrictEqual(sb.orderWindows([{ name: 'monthly' }, { name: 'weekly (Opus)' }, { name: 'weekly' }, { name: '5-hour' }]).map((w) => w.name), ['5-hour', 'weekly', 'weekly (Opus)', 'monthly']);
});

test('the screens: every provider in the status bar, Environment and Settings; no made-up rings', () => {
  const ext = read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx');
  assert.doesNotMatch(ext, /SvgLimitRing|Monthly Budget/, 'the rings counted chat messages, not any limit');
  assert.match(ext, /<PlanUsageList /);
  const acc = read('src', 'components', 'settings', 'SettingsSections.jsx');
  assert.match(acc, /<PlanUsageList vendor=\{pv\.id\}/);
  const card = read('src', 'components', 'chat', 'PlanUsageCard.jsx');
  assert.match(card, /compactLine\(r\)/);
  assert.match(card, /vendorName\(v\)/);
  const bar = read('src', 'components', 'StatusBar.jsx');
  assert.match(bar, /meterRows\(rows\)\.slice\(0, 6\)/, 'F4: meters only for rows with figures');
});

test('Settings rows: one grid per provider so bars line up (F1); only the first letter raised (F2)', () => {
  const panel = read('src', 'components', 'settings', 'PlanUsagePanel.jsx');
  assert.match(panel, /<div className="pu-wins">\{orderWindows\(row\.windows\)/);
  const css = read('src', 'styles', 'app-3-panels.css');
  assert.match(css, /\.pu-wins \{ display: grid; grid-template-columns: max-content 90px max-content minmax\(0, 1fr\);/);
  assert.match(css, /\.pu-win \{ display: contents; \}/);
  assert.doesNotMatch(css, /\.pu-win-name \{[^}]*text-transform: capitalize/, '"Claude And GPT" came from capitalize');
  assert.match(css, /\.pu-win-name::first-letter \{ text-transform: uppercase; \}/);
});
