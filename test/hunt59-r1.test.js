'use strict';
require('./helpers/seal-home');
// Hunt 59 (round 21, group r1): renderer fixes. Stale async answers dropped (marketplaces, pull
// requests, AGENTS.md, worktrees, notepads), the activity inbox keeping close-together events,
// settings that do what they say, IME-safe Enter, locale-aware dates and numbers, translatable
// counts, right-to-left glyphs, honest copy/save results and the small fixes of item 20.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const esbuild = require('esbuild');

const R = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(R, ...p), 'utf8');

// Loads a renderer module's exports in Node: JSX through esbuild, relative imports stubbed unless mapped.
function load(rel, { map = {}, react = null } = {}) {
  const loader = rel.endsWith('.jsx') ? 'jsx' : 'js';
  const out = esbuild.transformSync(read(rel), { loader, format: 'cjs', target: 'node20', jsx: 'automatic' });
  const mod = { exports: {} };
  const fakeReact = react || {
    default: { createElement: () => null }, useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v }), useCallback: (fn) => fn, useMemo: (fn) => fn(), memo: (c) => c,
  };
  const req = (id) => {
    if (id === 'react') return fakeReact;
    if (id === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'f' };
    if (map[id]) return map[id];
    if (id.startsWith('.')) return new Proxy({}, { get: () => () => null });
    return require(id);
  };
  new Function('require', 'module', 'exports', out.code)(req, mod, mod.exports);
  return mod.exports;
}
const H = load('src/utils/r1-hunt59.js');
const intl = load('src/utils/intl.js');
const I = load('src/utils/r1-i18n.js', { map: { './intl.js': intl } });
const deferred = () => { let resolve; const p = new Promise((r) => { resolve = r; }); return { p, resolve }; };

test('1: removing the first marketplace never re-opens the removed tab', () => {
  const list = [{ id: 'a' }, { id: 'b' }];
  assert.equal(H.validOpenId(list, 'b'), 'b');
  assert.equal(H.validOpenId([{ id: 'b' }], 'a'), 'b', 'a removed id moves to the first tab left');
  assert.equal(H.validOpenId([], 'a'), '');
  assert.equal(H.validOpenId(list, ''), 'a');
  const src = read('src', 'components', 'customizations', 'ClaudeMarketplaces.jsx');
  assert.match(src, /setList\(\(l\) => l\.filter\(\(x\) => x\.id !== m\.id\)\);\s*\n\s*if \(openId === m\.id\) setOpenId\(''\);/);
  assert.match(src, /const next = validOpenId\(list, openId\); if \(next !== openId\) setOpenId\(next\);/);
});

test('2: a marketplace tab shows only its own plugins, and a slow earlier answer is dropped', async () => {
  const seq = H.createRequestSeq();
  let data = null;
  const answers = { A: deferred(), B: deferred() };
  const loadPlugins = async (id) => { const req = seq.next(); const r = await answers[id].p; if (seq.isCurrent(req)) data = { ...r, id }; };
  const a = loadPlugins('A'); const b = loadPlugins('B');
  answers.B.resolve({ plugins: ['b1'] }); await b;
  answers.A.resolve({ plugins: ['a1'] }); await a;
  assert.deepEqual(data, { plugins: ['b1'], id: 'B' }, 'tab A answered last but B was asked last');
  assert.equal(H.dataFor({ id: 'A', plugins: [] }, 'B'), null, 'A\'s cards never show under tab B');
  assert.ok(H.dataFor({ id: 'B' }, 'B'));
  const src = read('src', 'components', 'customizations', 'ClaudeMarketplaces.jsx');
  assert.match(src, /setData\(r && r\.ok \? \{ \.\.\.r, id \} : null\)/);
  assert.match(src, /const data = dataFor\(rawData, openId\);/);
});

test('3: an API key typed for one integration is cleared when the drawer opens another or closes', () => {
  const src = read('src', 'components', 'customizations', 'CustomizationsHub.jsx');
  assert.match(src, /useEffect\(\(\) => \{ setCfgKey\(''\); \}, \[detailPickId\]\);/);
  assert.match(src, /onClick=\{\(\) => \{ setCfgKey\(''\); setDetailEntry\(null\); \}\}/);
});

test('4: the details drawer follows the live catalog, so Add turns into Remove after a reload', () => {
  const clicked = { id: 'github', name: 'GitHub', installed: false };
  const byId = new Map([['github', { ...clicked, installed: true }]]);
  assert.equal(H.liveEntry(clicked, byId).installed, true);
  assert.equal(H.liveEntry(clicked, new Map()).installed, false, 'falls back to the clicked entry');
  assert.equal(H.liveEntry(null, byId), null);
  const src = read('src', 'components', 'customizations', 'CustomizationsHub.jsx');
  assert.match(src, /const detail = useMemo\(\(\) => liveEntry\(detailEntry, catalogById\), \[detailEntry, catalogById\]\);/);
  assert.match(src, /onClick=\{\(\) => togglePlugin\(detail\)\}/, 'the drawer acts on the live entry');
});

test('5: a late pull request status from the previous folder never drives Merge in the new one', async () => {
  const src = read('src', 'components', 'chat', 'IssuesPrCard.jsx');
  assert.match(src, /if \(seqRef\.current\.isCurrent\(req\)\) setStatus\(r && r\.ok \? \{ \.\.\.r, cwd: forCwd \} : null\)/);
  assert.match(src, /const own = status && status\.cwd === cwd \? status : null;/);
  assert.match(src, /if \(!pr \|\| merging \|\| !own\) return;/);
  assert.match(src, /status\.cwd !== cwd \|\| !autoMergeReady\(status\)/, 'auto-merge needs a status for this folder');
  // The guard itself: an answer for an older request is ignored.
  const seq = H.createRequestSeq();
  const first = seq.next(); const second = seq.next();
  assert.equal(seq.isCurrent(first), false);
  assert.equal(seq.isCurrent(second), true);
  seq.cancel();
  assert.equal(seq.isCurrent(second), false, 'cancel drops the one in flight too');
});

test('6: "Pull requests to review" never shows or reviews another folder\'s pull requests', () => {
  const src = read('src', 'components', 'chat', 'PrReviewList.jsx');
  assert.match(src, /const list = rawList && rawList\.cwd === cwd \? rawList : null;/);
  assert.match(src, /useEffect\(\(\) => \{ seqRef\.current\.cancel\(\); setList\(null\); setActive\(null\); \}, \[cwd\]\);/);
  assert.match(src, /\{active && active\.cwd === cwd && <PrReviewModal/);
});

test('7: two agents finishing within 400 ms both reach the inbox', () => {
  const timers = [];
  const emitted = [];
  const diff = (prev, next) => [...prev].filter((id) => !next.has(id)).map((id) => ({ kind: 'done', convId: id }));
  const d = H.createDelayedDiffer({ delay: 400, diff, emit: (ev) => emitted.push(...ev), schedule: (fn) => { timers.push(fn); return fn; }, cancel: () => {} });
  d.push(new Set(['a', 'b']), new Set(['b'])); // a finishes
  d.push(new Set(['b']), new Set()); // b finishes 100 ms later
  assert.equal(d.pending, 2, 'the second change does not cancel the first');
  timers.forEach((fn) => fn());
  assert.deepEqual(emitted.map((e) => e.convId).sort(), ['a', 'b']);
  assert.match(read('src', 'components', 'inbox', 'AgentHub.jsx'), /differRef\.current\.push\(prev, next\);/);
});

test('8: switching AGENTS.md scope or project keeps the unsaved edit of each file', () => {
  const stash = new Map();
  const g = H.agentsMdKey('global', '/p/a');
  const pa = H.agentsMdKey('project', '/p/a');
  const pb = H.agentsMdKey('project', '/p/b');
  assert.equal(g, 'global');
  assert.notEqual(pa, pb);
  stash.set(g, 'my global edit');
  assert.deepEqual(H.agentsMdDraft(stash, pa, 'disk A'), { text: 'disk A', dirty: false });
  assert.deepEqual(H.agentsMdDraft(stash, g, 'disk global'), { text: 'my global edit', dirty: true }, 'back on Global: the edit is there');
  const src = read('src', 'components', 'settings', 'AgentsMdSection.jsx');
  assert.match(src, /stash\.current\.set\(slot\.current, v\)/);
  assert.match(src, /if \(seqRef\.current\.isCurrent\(req\)\) applyLoaded\(res, targetScope, forCwd\);/);
  assert.match(src, /Discard your unsaved changes and reload AGENTS\.md from disk\?/);
});

test('9: Clear Browser Data clears both cookie jars and says so only when it worked; the dead link setting is gone', async () => {
  const calls = [];
  const ok = await H.clearBuiltInBrowser({ browserClearData: async (p) => { calls.push(p); return { ok: true }; } });
  assert.deepEqual(ok, { ok: true });
  assert.deepEqual(calls, ['persist:autobot', 'persist:autobot-isolated']);
  const bad = await H.clearBuiltInBrowser({ browserClearData: async (p) => (p === 'persist:autobot' ? { ok: true } : { ok: false, error: 'locked' }) });
  assert.deepEqual(bad, { ok: false, error: 'locked' });
  const thrown = await H.clearBuiltInBrowser({ browserClearData: async () => { throw new Error('gone'); } });
  assert.equal(thrown.ok, false);
  assert.equal((await H.clearBuiltInBrowser(null)).ok, false);
  const src = read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx');
  assert.doesNotMatch(src, /SoM markers cleared/);
  assert.doesNotMatch(src, /browserLastClearedAt/);
  assert.doesNotMatch(src, /<option value="external">Open in System Browser<\/option>/, 'no control that nothing reads');
  assert.match(src, /const r = await clearBuiltInBrowser\(window\.autobot\);/);
});

test('10: the downloads folder and model fields are gone (nothing read them; hunt 59 follow-up)', () => {
  const src = read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx');
  assert.doesNotMatch(src, /settings\.browserDownloadsDir/);
  assert.doesNotMatch(src, /settings\.orchestratorModel/);
  assert.doesNotMatch(src, /settings\.executorModel/);
});

test('11: Enter never submits while an input method is composing', () => {
  const files = [
    'src/components/chat/FigmaDialog.jsx', 'src/components/chat/LibraryViews.jsx', 'src/components/customizations/ClaudeMarketplaces.jsx',
    'src/components/customizations/OrcaPlugins.jsx', 'src/components/customizations/DesktopRecorderPanel.jsx', 'src/components/notepads/NotepadsPage.jsx',
    'src/components/projects/NewWorkspacePanel.jsx', 'src/components/projects/ProjectsPage.jsx', 'src/components/settings/ExtendedSettingsPanels.jsx',
    'src/components/settings/EditorBehaviourCard.jsx', 'src/components/palette/JumpPalette.jsx',
  ];
  for (const f of files) {
    const src = read(f);
    assert.match(src, /import \{ isComposingEvent \} from '\.\.\/\.\.\/utils\/imeGuard\.js';/, f);
    for (const line of src.split('\n').filter((l) => /key === 'Enter'/.test(l))) {
      assert.ok(/isComposingEvent\(e\)/.test(line) || /onInput && rows\[sel\]/.test(line), `${f}: ${line.trim().slice(0, 120)}`);
    }
  }
});

test('12: a refused project rename shows its reason in that project\'s settings panel', () => {
  const src = read('src', 'components', 'projects', 'ProjectsPage.jsx');
  assert.match(src, /if \(refused\(r\)\) \{ setSaveError\(r\.error \|\| tr\('Could not rename the project\.'\)\); return; \}/);
  const panel = src.slice(src.indexOf('<div className="prj-settings">'), src.indexOf('prj-settings-foot', src.indexOf('<div className="prj-settings">')));
  assert.match(panel, /\{saveError && <div className="prj-error wide" role="alert"/, 'drawn inside the settings panel');
});

test('13: an issue picked on one tab never enables Create on the pull request tab', () => {
  const base = { busy: false, src: {}, name: '', branch: '', ghReady: true };
  const picks = { issue: '12', pr: '' };
  assert.equal(H.canCreateWorkspace({ ...base, kind: 'issue', picks }), true);
  assert.equal(H.canCreateWorkspace({ ...base, kind: 'pr', picks }), false);
  assert.equal(H.workspacePick(picks, 'pr'), '');
  assert.equal(H.canCreateWorkspace({ ...base, kind: 'pr', picks: { issue: '', pr: '7' }, ghReady: false }), false, 'GitHub CLI still needed');
  assert.equal(H.canCreateWorkspace({ ...base, kind: 'new', name: ' x ', picks }), true);
  assert.match(read('src', 'components', 'projects', 'NewWorkspacePanel.jsx'), /const number = workspacePick\(picks, kind\);/);
});

test('14: text typed in blur-saved settings fields is saved when Settings closes with Escape', () => {
  const effects = [];
  const react = {
    default: { createElement: () => null }, useState: (v) => [v, () => {}],
    useEffect: (fn) => { effects.push(fn); }, useRef: (v) => ({ current: v }), useCallback: (fn) => fn, useMemo: (fn) => fn(), memo: (c) => c,
  };
  const { useUnmountCommit } = load('src/components/settings/EditorBehaviourCard.jsx', { react });
  const ref = useUnmountCommit();
  const saved = [];
  ref.current.commit = () => saved.push('**/*.log');
  ref.current.dirty = true;
  const cleanup = effects[effects.length - 1]();
  cleanup(); // unmount without a blur
  assert.deepEqual(saved, ['**/*.log']);
  const ref2 = useUnmountCommit();
  ref2.current.commit = () => saved.push('again');
  effects[effects.length - 1]()(); // not dirty (blur already saved): nothing more
  assert.deepEqual(saved, ['**/*.log']);
  const card = read('src', 'components', 'settings', 'EditorBehaviourCard.jsx');
  assert.match(card, /const patchEd = \(p\) => setSettings\(\(s\) =>/, 'saves read the newest settings');
  assert.match(read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx'), /window\.autobot\.debugLogSetConfig\(\{ endpointUrl: d\.value \}\)/);
});

test('15: an SSH connect started before Cancel saves no host and moves no step', () => {
  const src = read('src', 'components', 'chat', 'SshHostDialog.jsx');
  const connect = src.slice(src.indexOf('const connect = useCallback'), src.indexOf('useEffect(() => {', src.indexOf('const connect = useCallback')));
  assert.match(connect, /const run = runRef\.current;/);
  assert.match(connect, /r = await api\.envTestSsh\(target\);[^\n]*\n\s*if \(runRef\.current !== run\) return;/);
  assert.match(connect, /envSaveSsh[^\n]*\n\s*if \(runRef\.current !== run\) return;/);
  assert.match(src, /useEffect\(\(\) => \{\s*runRef\.current \+= 1;/, 'every open and close is a new run');
  assert.match(src, /data-testid="ssh-connect-cancel"/, 'Connecting… has a Cancel button');
  assert.doesNotMatch(src, /onClick=\{onClose\}/);
});

test('16: dates, times and numbers follow the UI language, not the system', async () => {
  const intlUrl = pathToFileURL(path.join(R, 'src', 'utils', 'intl.js')).href;
  const auditUrl = pathToFileURL(path.join(R, 'src', 'components', 'security', 'securityAudit.js')).href;
  const live = await import(intlUrl);
  const audit = await import(auditUrl);
  const ts = new Date(2026, 11, 19, 18, 5, 9).getTime();
  live.setAppLocale('en-US');
  assert.match(audit.fmtTime(ts), /PM/);
  live.setAppLocale('de');
  assert.equal(audit.fmtTime(ts), '18:05:09');
  intl.setAppLocale('fr');
  assert.equal(I.fmtDecimal(4.25), '4,3');
  intl.setAppLocale('');
  live.setAppLocale('');
  for (const [f, bad] of [
    ['src/components/customizations/PluginReviews.jsx', /toLocaleDateString|toFixed\(/],
    ['src/components/palette/JumpPalette.jsx', /toLocaleDateString/],
    ['src/components/settings/BugBotRelayCard.jsx', /toLocaleString\(\)/],
    ['src/components/settings/DocsIndexCard.jsx', /toLocaleString\(\)/],
    ['src/components/settings/AgentsMdSection.jsx', /toLocaleString\(\)/],
    ['src/components/settings/AutoPickCard.jsx', /toFixed\(1\) \+ ' s'/],
    ['src/components/chat/LimitWaitBar.jsx', /clockOf/],
  ]) assert.doesNotMatch(read(f), bad, f);
  assert.doesNotMatch(read('src/components/settings/ExtendedSettingsPanels.jsx'), /lastUploadAt\)\.toLocaleString\(\)|totalModels \|\| 0\)\.toLocaleString\(\)/);
});

test('17: counts built at run time go through one translatable template with the right plural', () => {
  intl.setAppLocale('en');
  I.setTranslator(null);
  assert.equal(I.tfCount(1, { one: '{n} earlier message archived by auto-compact', other: '{n} earlier messages archived by auto-compact' }), '1 earlier message archived by auto-compact');
  assert.equal(I.tfCount(1200, { one: '{n} plugin', other: '{n} plugins' }), '1,200 plugins');
  const dict = { '{n} secrets redacted': 'تم حجب {n} أسرار' };
  I.setTranslator((tpl, vars) => String(dict[tpl] || tpl).replace(/\{(\w+)\}/g, (m, k) => (vars && vars[k] != null ? String(vars[k]) : m)));
  assert.equal(I.tfCount(3, { one: '{n} secret redacted', other: '{n} secrets redacted' }), 'تم حجب 3 أسرار');
  assert.equal(I.tr('Could not copy: {error}', { error: 'x' }), 'Could not copy: x', 'no entry: the English template');
  I.setTranslator(null);
  intl.setAppLocale('');
  const { updatesLine } = load('src/components/customizations/marketplaceText.js');
  assert.equal(updatesLine({ ok: true, updates: ['a'] }), ' 1 update ready: a.');
  const seen = [];
  updatesLine({ ok: true, updates: ['a', 'b'] }, { tf: (t) => t, tfCount: (n, forms) => { seen.push(forms.other); return ''; } });
  assert.deepEqual(seen, ['{n} updates ready: {names}.'], 'the panel passes its translator');
  for (const f of ['src/components/chat/ArchivedHistory.jsx', 'src/components/projects/ProjectsPage.jsx', 'src/components/security/SecurityAuditDrawer.jsx', 'src/components/customizations/FeaturedPacks.jsx']) {
    assert.doesNotMatch(read(f), /\$\{[^}]+\} [a-z.]+\$\{[^}]+=== 1 \? '' : 's'\}/, f);
  }
  assert.match(read('src/components/firstrun/FirstRun.jsx'), /tr\('\{step\} of \{total\}'/);
});

test('18: right-to-left: logical margins and arrows that point the reading direction', () => {
  const rtl = { documentElement: { dir: 'rtl' } };
  const ltr = { documentElement: { dir: 'ltr' } };
  assert.equal(H.dirGlyph('next', rtl), '‹');
  assert.equal(H.dirGlyph('next', ltr), '›');
  assert.equal(H.dirGlyph('collapsed', rtl), '◂');
  assert.equal(H.dirGlyph('external', rtl), '↖');
  assert.doesNotMatch(read('src/components/settings/AutoPickCard.jsx'), /marginRight: 'auto'|marginLeft: 8/);
  const ext = read('src/components/settings/ExtendedSettingsPanels.jsx');
  assert.doesNotMatch(ext, /margin: '6px 0 8px 24px'|marginLeft: 24|style=\{\{ marginLeft: 8 \}\}>Pinned model/);
  assert.doesNotMatch(read('src/components/chat/EnvExecRows.jsx'), /aria-hidden="true">›</);
  assert.doesNotMatch(read('src/components/chat/PluginsMenu.jsx'), /plg-chev">›<|plg-ext">↗</);
});

test('19: copy and save report what really happened, and the consent box flips back on a failed save', async () => {
  assert.deepEqual(await H.copyText('x', { writeText: async () => {} }), { ok: true });
  const denied = await H.copyText('x', { writeText: async () => { throw new Error('Document is not focused.'); } });
  assert.equal(denied.ok, false);
  assert.match(denied.error, /not focused/);
  assert.equal((await H.copyText('x', null)).ok, false);
  const before = { autoSend: false };
  assert.deepEqual(H.settleConfig(before, { ok: false, error: 'disk full' }), { config: before, error: 'disk full' });
  assert.deepEqual(H.settleConfig(before, null).config, before);
  assert.deepEqual(H.settleConfig(before, { ok: true, config: { autoSend: true } }), { config: { autoSend: true }, error: '' });
  const ext = read('src/components/settings/ExtendedSettingsPanels.jsx');
  assert.doesNotMatch(ext, /try \{ (await )?navigator\.clipboard\.writeText/);
  assert.match(ext, /if \(savingRef\.current\) return; \/\/ Hunt 59/);
  assert.match(ext, /setNotice\(tr\('Could not save \{name\}: \{error\}'/);
  const rec = read('src/components/customizations/DesktopRecorderPanel.jsx');
  assert.equal((rec.match(/\} catch \(e\) \{/g) || []).length >= 4, true, 'start, save, run and the small calls catch a rejected call');
  assert.doesNotMatch(read('src/components/notepads/NotepadsPage.jsx'), /try \{ navigator\.clipboard\.writeText/);
});

test('20: smaller fixes: webhook rotate confirm, cache chip clock, stale worktree/notepad reads, dev container logs, palette keys', () => {
  assert.equal(H.logIsFor({ folder: '/p/a', text: 'x' }, '/p/a/'), true);
  assert.equal(H.logIsFor({ folder: '/p/b', text: 'x' }, '/p/a'), false, 'project B\'s output stays out of A\'s card');
  assert.equal(H.logIsFor({ folder: '/p/a', text: '' }, '/p/a'), false);
  assert.equal(H.freshNow(1000, 5000), 5000, 'the chip reads the real clock, not the last tick');
  const bug = read('src/components/settings/BugBotRelayCard.jsx');
  assert.match(bug, /onClick=\{\(\) => setConfirmRotate\(true\)\}/);
  assert.match(bug, /setTimeout\(\(\) => setSecret\(''\), 120000\)/);
  assert.match(read('src/components/chat/CacheTimerChip.jsx'), /const now = freshNow\(tick, Date\.now\(\)\);/);
  const wt = read('src/components/chat/WorktreeChip.jsx');
  assert.match(wt, /if \(!listSeq\.current\.isCurrent\(req\)\) return null;/);
  assert.match(wt, /if \(previewSeq\.current\.isCurrent\(req\)\) setPreview\(p\);/);
  const np = read('src/components/notepads/NotepadsPage.jsx');
  assert.match(np, /if \(!openSeq\.current\.isCurrent\(req\)\) return;\s*\n\s*if \(!r \|\| !r\.ok\)/);
  assert.match(np, /if \(latest\.current\.dirty\) \{\s*\n\s*if \(!\(await flush\(\)\)\) return;/);
  assert.match(read('src/components/settings/ExecEnvCards.jsx'), /if \(logIsFor\(d, cwdRef\.current\)\)/);
  const jp = read('src/components/palette/JumpPalette.jsx');
  assert.match(jp, /data-testid="jump-palette"/);
  assert.match(jp, /onClick=\{\(e\) => e\.stopPropagation\(\)\} onKeyDown=\{onKeyDown\}/, 'keys handled on the dialog, not only the input');
});
