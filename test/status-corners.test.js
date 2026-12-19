'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 69: the bottom corners. Pure logic of every status-bar segment and its states:
// usage chips (loading, no data, stale, error, at limit, amber at 80%, red at 95%, Used/Left),
// segment visibility saved in settings, keep awake, terminals (stray), updates, the sidebar foot.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const load = () => import(path.join(__dirname, '..', 'src', 'components', 'statusbar', 'corners.js'));
const NOW = 1_800_000_000_000;
const H = 3600 * 1000;
const row = (account, windows, extra = {}) => ({ account, label: account.split(':')[0], windows, at: NOW - 60_000, ...extra });

test('usage level: amber from 80%, red from 95%, none without a figure', async () => {
  const c = await load();
  assert.strictEqual(c.usageLevel(0), 'ok');
  assert.strictEqual(c.usageLevel(0.79), 'ok');
  assert.strictEqual(c.usageLevel(0.8), 'warn');
  assert.strictEqual(c.usageLevel(0.949), 'warn');
  assert.strictEqual(c.usageLevel(0.95), 'crit');
  assert.strictEqual(c.usageLevel(1), 'crit');
  assert.strictEqual(c.usageLevel(null), 'none');
  assert.strictEqual(c.usageLevel(undefined), 'none');
  assert.strictEqual(c.usageLevel('x'), 'none');
});

test('busiest window: the fullest one; a window at its limit counts as full; none without figures', async () => {
  const c = await load();
  const r = row('claude:me', [{ name: '5-hour', used: 0.2, resetAtMs: NOW + H }, { name: 'weekly', used: 0.61, resetAtMs: NOW + 50 * H }]);
  assert.strictEqual(c.busiestWindow(r).name, 'weekly');
  assert.strictEqual(c.busiestWindow(row('x:y', [{ name: 'weekly', used: 0.3 }, { name: '5-hour', used: null, status: 'rejected' }])).used, 1);
  assert.strictEqual(c.busiestWindow(row('x:y', [{ name: 'weekly', used: null }])), null);
  assert.strictEqual(c.busiestWindow(row('x:y', [])), null);
  assert.strictEqual(c.busiestWindow(null), null);
});

test('chip: normal figure, Used and Left', async () => {
  const c = await load();
  const r = row('claude:me', [{ name: '5-hour', used: 0.12, resetAtMs: NOW + H }, { name: 'weekly', used: 0.5, resetAtMs: NOW + 50 * H }], { facts: { plan: 'max' } });
  const used = c.chipFor(r, NOW, 'used');
  assert.deepStrictEqual([used.vendor, used.name, used.text, used.level, used.state, used.mark], ['claude', 'Claude', '50%', 'ok', 'ok', '']);
  assert.match(used.title, /^Claude \(max\): weekly 50% used · lifts /);
  assert.strictEqual(c.chipFor(r, NOW, 'left').text, '50%');
  const r2 = row('chatgpt:codex-cli', [{ name: 'weekly', used: 0.3, resetAtMs: NOW + H }]);
  assert.strictEqual(c.chipFor(r2, NOW, 'left').text, '70%');
  assert.strictEqual(c.chipFor(r2, NOW, 'used').name, 'Codex');
});

test('chip: amber at 80%, red at 95%, at its limit reads 100% used / 0% left in red', async () => {
  const c = await load();
  assert.strictEqual(c.chipFor(row('claude:a', [{ name: 'weekly', used: 0.8 }]), NOW).level, 'warn');
  assert.strictEqual(c.chipFor(row('claude:a', [{ name: 'weekly', used: 0.96 }]), NOW).level, 'crit');
  const lim = c.chipFor(row('claude:a', [{ name: '5-hour', used: 0.4, status: 'rejected', resetAtMs: NOW + H }]), NOW);
  assert.deepStrictEqual([lim.state, lim.level, lim.text], ['limit', 'crit', '100%']);
  assert.match(lim.title, /at its limit · lifts /);
  assert.strictEqual(c.chipFor(row('claude:a', [{ name: '5-hour', status: 'rejected' }]), NOW, 'left').text, '0%');
});

test('chip: no data (no official source) is "--", never a guess', async () => {
  const c = await load();
  const nd = c.chipFor({ account: 'kimi:info', info: true, short: 'in its own window', windows: [], at: NOW }, NOW);
  assert.deepStrictEqual([nd.text, nd.state, nd.level, nd.mark, nd.used], ['--', 'nodata', 'none', '', null]);
  assert.match(nd.title, /^Kimi: no data \(in its own window\)$/);
  const empty = c.chipFor(row('gemini:x', [{ name: 'weekly', used: null }]), NOW);
  assert.strictEqual(empty.state, 'nodata');
});

test('chip: stale reading gets the mark after the number; a limit is never "stale"', async () => {
  const c = await load();
  const old = row('claude:me', [{ name: 'weekly', used: 0.4, resetAtMs: NOW + 90 * H }], { at: NOW - c.STALE_MS - 60_000 });
  const ch = c.chipFor(old, NOW);
  assert.deepStrictEqual([ch.state, ch.mark, ch.text], ['stale', 'after', '40%']);
  assert.match(ch.title, /last read 6 h ago$/);
  const fresh = row('claude:me', [{ name: 'weekly', used: 0.4 }], { at: NOW - c.STALE_MS + 60_000 });
  assert.strictEqual(c.chipFor(fresh, NOW).state, 'ok');
  const oldLimit = row('claude:me', [{ name: 'weekly', status: 'rejected' }], { at: NOW - 10 * c.STALE_MS });
  assert.strictEqual(c.chipFor(oldLimit, NOW).state, 'limit');
});

test('chip: could not be read gets the warning mark before the logo', async () => {
  const c = await load();
  const er = c.chipFor(row('grok:x', [{ name: 'monthly', used: 0.2 }], { error: 'grok usage timed out' }), NOW);
  assert.deepStrictEqual([er.state, er.mark, er.text], ['error', 'before', '--']);
  assert.match(er.title, /could not be read \(grok usage timed out\)/);
  assert.strictEqual(c.chipFor(row('grok:x', [], { status: 'error' }), NOW).state, 'error');
});

test('usage chips: cap, order kept; a narrow bar keeps the chips at 80% or more', async () => {
  const c = await load();
  const rows = ['claude', 'antigravity', 'chatgpt', 'grok', 'kimi', 'copilot', 'cursor', 'zai'].map((v, i) => row(`${v}:a`, [{ name: 'weekly', used: i === 5 ? 0.9 : i === 6 ? 0.97 : 0.1 }]));
  const chips = c.usageChips(rows, NOW, 'used', 7);
  assert.strictEqual(chips.length, 7);
  assert.deepStrictEqual(chips.map((x) => x.vendor), ['claude', 'antigravity', 'chatgpt', 'grok', 'kimi', 'copilot', 'cursor']);
  const narrow = c.chipsForWidth(chips, 3);
  assert.deepStrictEqual(narrow.map((x) => x.vendor), ['claude', 'copilot', 'cursor'], 'hot chips stay, then the first ones, bar order kept');
  assert.deepStrictEqual(c.chipsForWidth(chips, 1).map((x) => x.vendor), ['copilot', 'cursor'], 'never drops a hot chip');
  assert.strictEqual(c.chipsForWidth(chips, 20).length, 7);
  assert.deepStrictEqual(c.usageChips(null, NOW), []);
  assert.deepStrictEqual(c.chipsForWidth(null, 3), []);
});

test('usage panel: every window in reading order with its reset time; account and plan; note for no data', async () => {
  const c = await load();
  (await import(path.join(__dirname, '..', 'src', 'utils', 'intl.js'))).setAppLocale('en-GB'); // liftText writes times the way the UI's language does (hunt 59 r4, item 13); these lines expect en-GB
  const rows = [
    row('claude:you_example.com', [{ name: 'weekly', used: 0.5, resetAtMs: NOW + 50 * H }, { name: '5-hour', used: 0.85, resetAtMs: NOW + 2 * H }, { name: 'weekly (Opus)', status: 'reset' }], { facts: { plan: 'max' } }),
    { account: 'copilot:info', info: true, note: 'Copilot shows its limits only in its own window.', windows: [], at: NOW },
  ];
  const p = c.usagePanelRows(rows, NOW, 'used');
  assert.deepStrictEqual(p[0].windows.map((w) => [w.name, w.text, w.level]), [['5-hour', '85%', 'warn'], ['weekly', '50%', 'ok'], ['weekly (Opus)', 'reset', 'none']]);
  assert.match(p[0].windows[0].lift, /^lifts \d\d:\d\d · in 2h 0m$/);
  assert.strictEqual(p[0].account, 'you_example.com');
  assert.strictEqual(p[0].plan, 'max');
  assert.strictEqual(p[1].account, '', 'the "info" placeholder is not an account');
  assert.match(p[1].note, /only in its own window/);
  assert.strictEqual(c.usagePanelRows(rows, NOW, 'left')[0].windows[0].text, '15%');
});

test('segments: hidden list cleaned, toggled and saved in bar order', async () => {
  const c = await load();
  assert.deepStrictEqual(c.SEGMENTS.map((s) => s.id), ['usage', 'agents', 'keepAwake', 'resources', 'ports', 'updates']);
  assert.deepStrictEqual(c.normalizeHidden(['ports', 'bogus', 'usage', 'ports', 7]), ['usage', 'ports']);
  assert.deepStrictEqual(c.normalizeHidden(undefined), []);
  assert.deepStrictEqual(c.normalizeHidden('ports'), []);
  assert.strictEqual(c.isSegmentVisible({}, 'ports'), true, 'a new segment shows by default');
  assert.strictEqual(c.isSegmentVisible({ statusBarHidden: ['ports'] }, 'ports'), false);
  assert.strictEqual(c.isSegmentVisible(null, 'usage'), true);
  assert.deepStrictEqual(c.toggleSegment([], 'updates'), ['updates']);
  assert.deepStrictEqual(c.toggleSegment(['updates'], 'usage'), ['usage', 'updates']);
  assert.deepStrictEqual(c.toggleSegment(['usage', 'updates'], 'usage'), ['updates']);
  assert.deepStrictEqual(c.toggleSegment(['usage'], 'needsYou'), ['usage'], '"needs you" cannot be hidden');
  assert.deepStrictEqual(c.segmentPatch({ statusBarHidden: ['ports'] }, 'ports'), { statusBarHidden: [] });
  // Round trip through JSON, as the settings file stores it.
  const saved = JSON.parse(JSON.stringify(c.segmentPatch({}, 'resources')));
  assert.strictEqual(c.isSegmentVisible(saved, 'resources'), false);
  assert.strictEqual(c.isSegmentVisible(saved, 'ports'), true);
});

test('keep awake: Off / While agents work / Always, in step with the prevent-sleep switch', async () => {
  const c = await load();
  assert.deepStrictEqual(c.KEEP_AWAKE_MODES.map((m) => m.id), ['off', 'agents', 'always']);
  assert.strictEqual(c.keepAwakeModeOf({}), 'off');
  assert.strictEqual(c.keepAwakeModeOf({ keepAwakeMode: 'agents' }), 'agents');
  assert.strictEqual(c.keepAwakeModeOf({ preventSleep: true }), 'always', 'the Settings switch is "Always"');
  assert.strictEqual(c.keepAwakeModeOf({ preventSleep: true, keepAwakeMode: 'agents' }), 'always');
  assert.strictEqual(c.keepAwakeModeOf({ keepAwakeMode: 'always', preventSleep: false }), 'off', 'the switch turned off in Settings wins');
  assert.deepStrictEqual(c.keepAwakePatch('always'), { keepAwakeMode: 'always', preventSleep: true });
  assert.deepStrictEqual(c.keepAwakePatch('agents'), { keepAwakeMode: 'agents', preventSleep: false });
  assert.deepStrictEqual(c.keepAwakePatch('nonsense'), { keepAwakeMode: 'off', preventSleep: false });
  assert.strictEqual(c.holdAwakeNow('agents', 2), true);
  assert.strictEqual(c.holdAwakeNow('agents', 0), false);
  assert.strictEqual(c.holdAwakeNow('always', 3), false, '"Always" is held by the main process, not this hold');
  assert.strictEqual(c.holdAwakeNow('off', 3), false);
});

test('resources: memory levels; terminals: stray only after a grace period, unowned or mine-but-not-shown', async () => {
  const c = await load();
  assert.strictEqual(c.memoryLevel(0), 'none');
  assert.strictEqual(c.memoryLevel(800 * 1024 ** 2), 'ok');
  assert.strictEqual(c.memoryLevel(3 * 1024 ** 3), 'warn');
  assert.strictEqual(c.memoryLevel(7 * 1024 ** 3), 'crit');
  const sessions = [
    { id: 'pty-1', cwd: '/w/a', shell: 'zsh', owned: true, mine: true },
    { id: 'pty-2', cwd: '/w/b', shell: 'zsh', owned: true, mine: true },
    { id: 'pty-3', cwd: '/w/c', shell: 'bash', owned: false, mine: false },
    { id: 'pty-4', cwd: '/w/d', shell: 'zsh', owned: true, mine: false },
  ];
  const firstSeen = new Map();
  const t0 = c.terminalSummary(sessions, ['pty-1'], { firstSeen, now: NOW });
  assert.deepStrictEqual([t0.total, t0.stray], [4, 0], 'nothing is stray while it may still be opening');
  const t1 = c.terminalSummary(sessions, new Set(['pty-1']), { firstSeen, now: NOW + 20_000 });
  assert.deepStrictEqual(t1.rows.map((r) => [r.id, r.stray]), [['pty-1', false], ['pty-2', true], ['pty-3', true], ['pty-4', false]]);
  assert.strictEqual(t1.stray, 2);
  const t2 = c.terminalSummary(sessions.slice(0, 1), ['pty-1'], { firstSeen, now: NOW + 30_000 });
  assert.deepStrictEqual([t2.total, t2.stray], [1, 0]);
  assert.deepStrictEqual([...firstSeen.keys()], ['pty-1'], 'ended sessions are forgotten');
  assert.deepStrictEqual(c.terminalSummary(null, null), { total: 0, stray: 0, rows: [] });
  assert.strictEqual(c.resourcesText(900 * 1024 ** 2, { total: 2 }), '900 MB · 2 term');
  assert.strictEqual(c.resourcesText(0, { total: 0 }), '');
});

test('ports (renderer side): project list cleaned, count of listening servers', async () => {
  const c = await load();
  assert.deepStrictEqual(c.projectList([{ name: 'Web', cwd: '/w/web' }, { cwd: '/w/web' }, { path: '/w/api' }, '/w/cli', null, { cwd: '' }]),
    [{ name: 'Web', cwd: '/w/web' }, { name: 'api', cwd: '/w/api' }, { name: 'cli', cwd: '/w/cli' }]);
  assert.strictEqual(c.portCount([{ ports: [{}, {}] }, { ports: [{}] }, null, { ports: null }]), 3);
  assert.strictEqual(c.portCount(undefined), 0);
});

test('updates: app, agent CLIs and plugins in one count; missing CLIs are not updates', async () => {
  const c = await load();
  assert.deepStrictEqual(c.updatesSummary({}), { count: 0, items: [] });
  const s = c.updatesSummary({
    app: { updateAvailable: true, latestVersion: '1.7.48', currentVersion: '1.7.47' },
    runtimes: [
      { id: 'claude', label: 'Claude Code', version: '2.1.0', latest: '2.2.0', updateAvailable: true, source: 'installed' },
      { id: 'codex', label: 'Codex', version: '0.9', latest: '0.9', updateAvailable: false, source: 'installed' },
      { id: 'grok', label: 'Grok', version: '', latest: '1.0', updateAvailable: true, source: 'missing' },
    ],
    plugins: { gitPlugins: 2, lsp: 1 },
  });
  assert.strictEqual(s.count, 5);
  assert.deepStrictEqual(s.items.map((i) => [i.kind, i.label, i.from]), [['app', 'Akron 1.7.48', '1.7.47'], ['cli', 'Claude Code 2.2.0', '2.1.0'], ['plugins', '3 plugin and language server updates', '']]);
  assert.strictEqual(c.updatesSummary({ app: { updateAvailable: false } }).count, 0);
  assert.deepStrictEqual(c.pluginUpdateCounts({ ok: true, gitPlugins: { updatesAvailable: 2 }, lsp: { updatesAvailable: 'x' } }), { gitPlugins: 2, lsp: 0 });
  assert.strictEqual(c.pluginUpdateCounts({ ok: false }), null);
  assert.strictEqual(c.pluginUpdateCounts(null), null);
  // Network & Privacy: a switched-off connection is not used; an unknown policy does not block.
  const policy = { optional: [{ id: 'updateCheck', on: true }, { id: 'runtimeUpdates', on: false }] };
  assert.strictEqual(c.netAllowed(policy, 'updateCheck'), true);
  assert.strictEqual(c.netAllowed(policy, 'runtimeUpdates'), false);
  assert.strictEqual(c.netAllowed(policy, 'other'), true);
  assert.strictEqual(c.netAllowed(null, 'runtimeUpdates'), true);
});

test('sidebar foot: Show current chat is disabled with a reason when no chat is open', async () => {
  const c = await load();
  assert.strictEqual(c.revealDisabledReason({ activeId: null }), 'No chat is open');
  assert.strictEqual(c.revealDisabledReason({}), 'No chat is open');
  assert.strictEqual(c.revealDisabledReason({ activeId: 'c1', hasRow: false }), 'The open chat is not in the sidebar list');
  assert.strictEqual(c.revealDisabledReason({ activeId: 'c1' }), '');
});
