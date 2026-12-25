'use strict';
require('./helpers/seal-home');
// Hunt 57: i18n and renderer fixes. Keyed strings for every language (1), names never translated (2),
// logical CSS for right-to-left (3), IME-safe Enter handlers (4), the token-budget scan debounced and
// sequenced (5), the specs poll keeping a draft (6), placeholder templates through tf() (7), Markdown
// rendered once per text (8), locale-aware formatting (9) and plurals / relative time (10), the quick-open
// selection kept in view (11), flowId ownership (12), the dictionary loading before App mounts (13),
// and the small fixes of item 14.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const esbuild = require('esbuild');
const postcss = require('postcss');

const R = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(R, ...p), 'utf8');
const LANGS = ['ar', 'bn', 'de', 'es', 'fr', 'hi', 'zh-CN'];
const json = (f) => JSON.parse(read('src', 'locales', f));

// Loads a renderer module's exports in Node: JSX through esbuild, relative imports stubbed unless mapped.
function load(rel, { map = {}, pre = (s) => s } = {}) {
  const loader = rel.endsWith('.jsx') ? 'jsx' : 'js';
  const out = esbuild.transformSync(pre(read(rel)), { loader, format: 'cjs', target: 'node20', jsx: 'automatic' });
  const mod = { exports: {} };
  const react = {
    default: { createElement: () => null }, useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v }), useCallback: (fn) => fn, useMemo: (fn) => fn(), memo: (c) => c,
  };
  const req = (id) => {
    if (id === 'react') return react;
    if (id === 'react/jsx-runtime') return { jsx: () => null, jsxs: () => null, Fragment: 'f' };
    if (map[id]) return map[id];
    if (id.startsWith('.')) return new Proxy({}, { get: () => () => null });
    return require(id);
  };
  new Function('require', 'module', 'exports', out.code)(req, mod, mod.exports);
  return mod.exports;
}
const intl = load('src/utils/intl.js');
const i18nDom = load('src/i18n-dom.js', { map: { './utils/intl.js': intl }, pre: (s) => s.replace("import.meta.glob('./locales/*.json')", '{}') });

// ---- 1. keyed strings
test('1: every T() key used in src/ and every English key exists in all 8 keyed tables', () => {
  const { STRINGS, LOCALES } = load('src/i18n.js');
  const codes = LOCALES.map((l) => l.code);
  assert.deepEqual(codes.sort(), ['en', ...LANGS].sort());
  const used = new Set();
  const walk = (dir) => { for (const d of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, d.name); if (d.isDirectory()) { if (d.name !== 'locales') walk(p); } else if (/\.(jsx?|mjs)$/.test(d.name)) { for (const m of fs.readFileSync(p, 'utf8').matchAll(/\bT\('([^']+)'\)/g)) used.add(m[1]); } } };
  walk(path.join(R, 'src'));
  assert.ok(used.size > 50, `found ${used.size} T() keys`);
  const en = Object.keys(STRINGS.en);
  for (const code of codes) {
    const tbl = STRINGS[code];
    assert.ok(tbl, code);
    const missingUsed = [...used].filter((k) => typeof tbl[k] !== 'string' || !tbl[k]);
    assert.deepEqual(missingUsed, [], `${code}: T() keys with no string`);
    const missingEn = en.filter((k) => typeof tbl[k] !== 'string' || !tbl[k]);
    assert.deepEqual(missingEn, [], `${code}: English keys with no translation`);
  }
  // The ones that showed English before (account.*, code.*, perm.*, ctx.*) are now in the language itself.
  for (const code of ['es', 'fr', 'de', 'hi', 'zh-CN', 'ar']) {
    for (const k of ['perm.manualDesc', 'code.permissions', 'account.signIn', 'ctx.dismiss']) assert.notEqual(STRINGS[code][k], STRINGS.en[k], `${code} ${k}`);
  }
});

// ---- 2. names are not UI text
test('2: file, tab, git row, branch, remote, worktree and project names are skipped by the DOM translator', () => {
  const skip = i18nDom._test.SKIP.split(',');
  for (const sel of ['.ide-tree-name', '.ide-tab-name', '.ide-git-file', '.ide-git-select', '.ide-git-remote', '.wt-branch', '.wt-folder', '.conv-ws-leaf', '[data-no-i18n]']) assert.ok(skip.includes(sel), sel);
  // The editor: its code and the names in its path are left alone, its toolbar, welcome card and buttons are translated (25 Dec).
  assert.ok(!skip.includes('.ide-editor-root')); for (const sel of ['.ide-monaco-stage > :not(.ide-editor-welcome):not(.ide-next-edit-pill)', '.ide-crumb', '.ide-crumb-sym', '.monaco-editor', '.notebook-editor']) assert.ok(skip.includes(sel), sel);
  for (const cls of ['ide-monaco-stage', 'ide-editor-welcome', 'ide-next-edit-pill', 'ide-crumb', 'ide-crumb-sym']) assert.match(read('src', 'ide', 'MonacoPane.jsx'), new RegExp(`className="${cls}"`), cls);
  assert.match(read('src', 'ide', 'FileTree.jsx'), /className="ide-tree-name">\{node\.name\}/);
  assert.match(read('src', 'ide', 'MonacoPane.jsx'), /className="ide-tab-name">\{t\.name\}/);
  assert.match(read('src', 'ide', 'GitPanel.jsx'), /className="ide-git-file" title=\{f\.relPath\}>\{f\.relPath\}/);
  assert.match(read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx'), /<span data-no-i18n style=\{\{ overflow: 'hidden'[^}]*\}\}>\{grp\.label\}<\/span>/, 'the project / section label carries data-no-i18n');
  assert.match(read('src', 'ide', 'QuickOpenModal.jsx'), /data-no-i18n=\{effectiveMode === 'files' \|\| effectiveMode === 'symbols' \? '' : undefined\}/);
});

// ---- 3. logical CSS
const CSS_FILES = () => [...fs.readdirSync(path.join(R, 'src', 'styles')).filter((f) => f.endsWith('.css')).map((f) => path.join('src', 'styles', f)), path.join('src', 'ide', 'ide.css'), path.join('src', 'styles.css')];
// Rules that stay physical on purpose: code / terminals are LTR (rtl-code-ltr.css), centred toasts use left: 50%
// with translateX(-50%), and the Windows window controls sit on the physical right.
const PHYSICAL_ALLOW = [
  ['src/styles/rtl-code-ltr.css', /text-align: left/],
  ['src/styles/app-1-base.css', /\[data-platform="win32"\] \.titlebar \{ padding-left: 14px; padding-right: 144px; \}/],
  ['src/ide/ide.css', /^\s*right: 0; left: auto !important;\s*$/], // xterm pins style.right on this badge itself
  [/left: 50%;.*translateX\(-50%\)/], // centred toasts and the terminal Cmd-K: a logical inset would un-centre them
];
test('3: no physical left/right margin, padding, border, inset or text-align rules remain outside the allowlist', () => {
  const physical = /(^|[\s;{])((margin|padding)-(left|right)|border-(left|right)(-(width|color|style))?|border-(top|bottom)-(left|right)-radius|left|right)\s*:|text-align\s*:\s*(left|right)\b/g;
  const offenders = [];
  for (const rel of CSS_FILES()) {
    const css = read(rel).replace(/\/\*[\s\S]*?\*\//g, '');
    const lines = css.split('\n');
    lines.forEach((line, i) => {
      if (!physical.test(line)) { physical.lastIndex = 0; return; }
      physical.lastIndex = 0;
      const allowed = PHYSICAL_ALLOW.some(([f, re]) => (re ? (rel.replace(/\\/g, '/') === f && re.test(line)) : f.test(line)));
      if (!allowed) offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 100)}`);
    });
  }
  assert.deepEqual(offenders, [], `${offenders.length} physical rule(s) left: convert to margin-inline-*, padding-inline-*, border-inline-*, inset-inline-* or text-align start/end`);
  const all = CSS_FILES().map((f) => read(f)).join('\n');
  assert.ok((all.match(/margin-inline-start/g) || []).length > 80, 'the logical properties are in use');
});
test('3: every stylesheet still parses and has balanced braces', () => {
  for (const rel of CSS_FILES()) {
    const css = read(rel);
    assert.doesNotThrow(() => postcss.parse(css, { from: rel }), rel);
    assert.equal((css.match(/\{/g) || []).length, (css.match(/\}/g) || []).length, `${rel}: braces`);
  }
});

// ---- 4. IME
test('4: isComposingEvent and the nine Enter handlers that ignored composition', () => {
  const { isComposingEvent } = load('src/utils/imeGuard.js');
  assert.equal(isComposingEvent({ key: 'Enter' }), false);
  assert.equal(isComposingEvent({ key: 'Enter', isComposing: true }), true);
  assert.equal(isComposingEvent({ key: 'Enter', nativeEvent: { isComposing: true } }), true);
  assert.equal(isComposingEvent({ key: 'Enter', keyCode: 229 }), true);
  assert.equal(isComposingEvent(null), false);
  const sites = [
    ['src/ide/QuickOpenModal.jsx', /if \(isComposingEvent\(e\)\) return;[\s\S]{0,500}if \(e\.key === 'Enter' && items\[sel\]\)/],
    ['src/ide/FileTree.jsx', /if \(isComposingEvent\(e\)\) return;\n\s*if \(e\.key === 'Enter'\) submitPrompt\(\);/],
    ['src/components/sidebar/ProjectsSidebar.jsx', /if \(isComposingEvent\(e\)\) return;\n\s*if \(e\.key === 'Enter'\) \{ e\.preventDefault\(\); commitRename\(c\.id\); \}/],
    ['src/components/chat/WorkspaceViews.jsx', /if \(isComposingEvent\(e\)\) return;\n\s*if \(e\.key === 'Enter'\) \{ if \(onRenameConv/],
    ['src/ide/GitPanel.jsx', /if \(isComposingEvent\(e\)\) return;\n\s*if \(e\.key === 'Enter' && newBranch\.trim\(\)\)/],
    ['src/components/chat/AddDocsDialog.jsx', /const onKey = \(e\) => \{ if \(isComposingEvent\(e\)\) return; if \(e\.key === 'Enter'\)/],
    ['src/ide/CloneDialog.jsx', /onKeyDown=\{\(e\) => \{ if \(isComposingEvent\(e\)\) return; if \(e\.key === 'Enter'\) clone\(\);/],
    ['src/components/chat/ModelPickerPopover.jsx', /const onSearchKeyDown = \(e\) => \{\n\s*if \(isComposingEvent\(e\)\) return;/],
    ['src/components/swarm/TeamRoutingBoard.jsx', /onKeyDown=\{\(e\) => \{ if \(isComposingEvent\(e\)\) return; if \(e\.key === 'Enter'\) onSet\(task\.key/],
  ];
  for (const [f, re] of sites) {
    const src = read(f);
    assert.match(src, /import \{ isComposingEvent \} from '[./]+\/utils\/imeGuard\.js';/, f + ' imports the guard');
    assert.match(src, re, f);
  }
});

// ---- 5. token-budget scan
test('5: ProjectSettingsPanel debounces the scan, keeps stable defaults and ignores out-of-order results', () => {
  const src = read('src', 'components', 'settings', 'ProjectSettingsPanel.jsx');
  assert.match(src, /const NONE = \[\];/);
  assert.match(src, /projects = NONE, [^)]*skills = NONE, mcpServers = NONE/);
  assert.match(src, /const SCAN_DEBOUNCE_MS = 400;/);
  assert.match(src, /const seq = \+\+seqRef\.current;[\s\S]*?const res = await window\.autobot\.tokenBudget\([\s\S]*?if \(current\(\)\) setBudget\(res\);/);
  assert.match(src, /const t = setTimeout\(loadBudget, wait\);\n\s*return \(\) => clearTimeout\(t\);/);
  assert.doesNotMatch(src, /useEffect\(\(\) => \{ loadBudget\(\); \}, \[loadBudget\]\);/);
  assert.doesNotMatch(src, /\.toLocaleString\(\)/);
});

// ---- 6. specs poll
test('6: the specs poll re-checks the draft after the read and a failed poll keeps the spec open', () => {
  const src = read('src', 'components', 'chat', 'SpecsPane.jsx');
  assert.match(src, /const loadSpec = useCallback\(async \(s, keepDraft, \{ poll = false \} = \{\}\) => \{/);
  assert.match(src, /if \(!r \|\| !r\.ok\) \{ if \(poll\) return; setSpec\(null\); setSlug\(''\); return; \}/);
  assert.match(src, /if \(!keepDraft && !\(poll && dirtyRef\.current\)\) \{ setDraft\(r\.files\[step\] \|\| ''\); setDirty\(false\); \}/);
  assert.match(src, /catch \(_\) \{ if \(!poll\) setSpec\(null\); \}/);
  assert.match(src, /if \(!dirtyRef\.current\) loadSpec\(slug, false, \{ poll: true \}\);/);
});

// ---- 7. templates
test('7: tf() translates a template with placeholders as one string and fills the slots', () => {
  const { _test, fillTemplate } = i18nDom;
  assert.equal(fillTemplate('{name} is read-only. Save anyway?', { name: 'a.txt' }), 'a.txt is read-only. Save anyway?');
  assert.equal(fillTemplate('{n} of {m}', { n: 1 }), '1 of {m}', 'an unknown slot stays visible');
  const dict = { '{name} is read-only. Save anyway?': '{name} ist schreibgeschützt. Trotzdem speichern?' };
  assert.equal(_test.tf(dict, '{name} is read-only. Save anyway?', { name: 'a.txt' }), 'a.txt ist schreibgeschützt. Trotzdem speichern?');
  assert.equal(_test.tf(null, '{name} is read-only. Save anyway?', { name: 'a.txt' }), 'a.txt is read-only. Save anyway?', 'English: the template itself');
  assert.equal(_test.tf({}, 'Not saved, read-only: {path}', { path: 'x/y' }), 'Not saved, read-only: x/y', 'no entry: English');
});
test('7: the IdeWorkbench, RecentlyDeleted and Continue-in-chat sentences go through tf() and are in every catalog', () => {
  const ide = read('src', 'ide', 'IdeWorkbench.jsx');
  const templates = [
    '{name} is in an encoding Akron cannot write back safely, so it is read-only.',
    'Too large to reload, now read-only: {path}',
    '{name} grew too large to edit here, so it was not saved over.',
    '{name} is read-only (its encoding cannot be written back safely), so it was not saved.',
    '{name} is read-only. Save anyway?',
    'Not saved, read-only: {path}',
  ];
  for (const t of templates) assert.ok(ide.includes(`tf('${t}'`), t);
  assert.doesNotMatch(ide, /`\$\{tab\.name\} is read-only/);
  const rd = read('src', 'components', 'sidebar', 'RecentlyDeleted.jsx');
  assert.match(rd, /t\('deleted for good in \{n\} days', \{ n \}\)/);
  assert.match(rd, /pluralPick\(list\.length, \{ one: '\{n\} chat · kept 30 days, then deleted for good', other: '\{n\} chats · kept 30 days, then deleted for good' \}\)/);
  const cont = read('src', 'hooks', 'useContinueInChat.js');
  assert.match(cont, /tf\(pluralPick\(n, \{\n\s*one: 'Added \{n\} message from the \{label\} terminal/);
  const all = [...templates, 'deleted for good within a day', 'deleted for good in {n} days', '{n} chat · kept 30 days, then deleted for good', '{n} chats · kept 30 days, then deleted for good',
    'Added {n} message from the {label} terminal to the chat. Its next reply continues that session.', 'Added {n} messages from the {label} terminal to the chat. Its next reply continues that session.'];
  const en = new Set(json('en.json'));
  for (const t of all) assert.ok(en.has(t), 'en.json has ' + t);
  for (const code of LANGS) {
    const cat = json(code + '.json');
    for (const t of all) {
      const tr = cat[t];
      assert.ok(typeof tr === 'string' && tr.trim(), `${code}: ${t}`);
      const slots = (t.match(/\{\w+\}/g) || []).sort();
      assert.deepEqual((tr.match(/\{\w+\}/g) || []).sort(), slots, `${code}: placeholders of ${t}`);
    }
  }
});
test('7: no catalog key differs from its trimmed form (the six dead fragments with a leading space are gone)', () => {
  const en = json('en.json');
  assert.deepEqual(en.filter((k) => k !== k.trim()), []);
  for (const code of LANGS) assert.deepEqual(Object.keys(json(code + '.json')).filter((k) => k !== k.trim()), [], code);
  assert.ok(!en.includes(' is read-only. Save anyway?'));
});

// ---- 8. markdown once per text
test('8: renderMarkdown is no longer called inline in JSX at the six sites', () => {
  for (const f of ['src/ide/MonacoPane.jsx', 'src/components/chat/DocPreviewPane.jsx', 'src/components/chat/WorkspaceViews.jsx', 'src/components/QuestionDock.jsx']) {
    assert.doesNotMatch(read(f), /__html: renderMarkdown\(/, f);
  }
  assert.match(read('src', 'ide', 'MonacoPane.jsx'), /const mdPreviewHtml = useMemo\(\(\) => \(showMdPreview \? renderMarkdown\(mdPreviewText\) : ''\), \[showMdPreview, mdPreviewText\]\);/);
  assert.match(read('src', 'components', 'chat', 'DocPreviewPane.jsx'), /const mdHtml = useMemo\(\(\) => \(isMd && mode === 'rendered' \? renderMarkdown\(content\) : ''\), \[isMd, mode, content\]\);/);
  const qd = read('src', 'components', 'QuestionDock.jsx');
  assert.match(qd, /const planHtml = useMemo\(\(\) => \(isPlan \? renderMarkdown\(item\.text \|\| ''\) : ''\), \[isPlan, item && item\.text\]\);\n\n\s*if \(!item\) return null;/, 'the memo sits before the early return');
  const wv = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(wv, /<MarkdownBlock className="tool-result is-report md" text=\{clipText\(out, 6000\)\} \/>/);
  assert.match(wv, /<MarkdownBlock className="artifact-md md" text=\{code\} \/>/);
  assert.match(wv, /<MarkdownBlock className="md" text=\{askResult\.answer \|\| ''\} \/>/);
});

// ---- 9. locale-aware formatting
test('9: intl.js formats numbers, dates, times and relative times in the UI language', () => {
  const { setAppLocale, appLocale, fmtNumber, fmtDate, fmtTime, fmtDateTime, fmtRelative } = intl;
  setAppLocale('de');
  assert.equal(appLocale(), 'de');
  assert.equal(fmtNumber(12345), '12.345');
  const d = new Date(2026, 11, 3, 18, 5);
  assert.equal(fmtDate(d, { weekday: 'short' }), 'Do');
  assert.equal(fmtTime(d), '18:05');
  assert.match(fmtDateTime(d), /2026/);
  const now = Date.UTC(2026, 11, 19, 12);
  assert.equal(fmtRelative(now - 5 * 60000, now, { numeric: 'always' }), 'vor 5 Minuten');
  assert.equal(fmtRelative(now - 86400000, now), 'gestern');
  setAppLocale('fr');
  assert.match(fmtNumber(12345), /^12[\s\u202f\u00a0]345$/);
  setAppLocale('en');
  assert.equal(fmtRelative(now - 3 * 3600000, now, { numeric: 'always' }), '3 hours ago');
  assert.equal(fmtRelative(now, now), 'now');
  assert.equal(fmtNumber(1234567), '1,234,567');
  assert.equal(fmtDate(d, { weekday: 'short' }), 'Thu');
});
test('9: the renderer formatters use intl.js instead of bare toLocale* / en-GB', () => {
  const card = read('src', 'components', 'chat', 'PlanUsageCard.jsx');
  assert.match(card, /import \{ fmtDate, fmtTime \} from '\.\.\/\.\.\/utils\/intl\.js';/);
  assert.match(card, /typeof fmtDate === 'function' \? fmtDate\(d, \{ weekday: 'short' \}\)/);
  for (const f of ['src/components/chat/TokenUsageChip.jsx', 'src/components/settings/UsageHistorySection.jsx', 'src/components/settings/HealthResetPanel.jsx', 'src/components/settings/SettingsSyncCard.jsx', 'src/components/settings/ProjectSettingsPanel.jsx', 'src/components/chat/WorkspaceViews.jsx']) {
    const src = read(f);
    assert.match(src, /from '(\.\.\/)+utils\/intl\.js';/, f + ' imports intl');
    assert.doesNotMatch(src, /\.toLocale(String|TimeString|DateString)\(\)/, f + ' has no bare toLocale*()');
  }
  assert.match(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /fmtTime\(t\.startedAt\)[\s\S]*fmtDateTime\(cp\.at\)/);
  // setUiLocale hands the language to the formatters and to <html lang>, which the import-free helpers read.
  assert.match(read('src', 'i18n-dom.js'), /setAppLocale\(next\);\n\s*try \{ if \(typeof document !== 'undefined' && document\.documentElement\) document\.documentElement\.lang = next; \}/);
});

// ---- 10. plurals and relative time
test('10: countOf, the @ list dates and agoText follow the UI language', async () => {
  const plural = load('src/utils/plural.js');
  assert.equal(plural.countOf(1, 'line'), '1 line');
  assert.equal(plural.countOf(0, 'file'), '0 files');
  assert.equal(plural.countOf(1, 'match', 'matches'), '1 match');
  global.document = { documentElement: { lang: 'ar-EG' } };
  try {
    const ar = plural.countOf(2, 'line');
    assert.notEqual(ar, '2 line', 'Arabic: two is not "one"');
    assert.match(ar, /lines$/);
    assert.equal(plural.countOf(1, 'line'), '١ line');
    const ml = await import(pathToFileURL(path.join(R, 'src', 'components', 'chat', 'mentionList.mjs')).href);
    const rows = ml.buildMentionItems('chat:', { chats: [{ convId: 'c1', title: 'T', updatedAt: Date.now() - 86400000, snippet: '' }] });
    assert.equal(rows[0].sub, 'أمس', 'yesterday in Arabic');
  } finally { delete global.document; }
  const { fmtRelative, pluralPick } = intl;
  intl.setAppLocale('fr');
  assert.equal(pluralPick(1, { one: 'un', other: 'plusieurs' }), 'un');
  assert.equal(pluralPick(2, { one: 'un', other: 'plusieurs' }), 'plusieurs');
  intl.setAppLocale('en');
  const rd = read('src', 'components', 'sidebar', 'RecentlyDeleted.jsx');
  assert.match(rd, /if \(typeof fmtRelative === 'function'\) return d < 60000 \? fmtRelative\(now, now\) : fmtRelative\(now - d, now, \{ numeric: 'always' \}\);/);
  assert.equal(typeof fmtRelative, 'function');
});

// ---- 11. quick open
test('11: the selected quick-open row is scrolled into view', () => {
  const src = read('src', 'ide', 'QuickOpenModal.jsx');
  assert.match(src, /const selRef = useRef\(null\);/);
  assert.match(src, /el\.scrollIntoView\(\{ block: 'nearest' \}\);\n\s*\}, \[sel\]\);/);
  assert.match(src, /ref=\{idx === sel \? selRef : undefined\}/);
});

// ---- 12. flowId ownership
test('12: a manual sign-in result is handled only by the component that started that flow', () => {
  const ib = read('src', 'components', 'chat', 'InputBarView.jsx');
  assert.match(ib, /onProviderManualResult\(async \(flowId, result\) => \{\n\s*const mine = provManualRef\.current;\n\s*if \(!mine \|\| mine\.flowId !== flowId\) return;/);
  assert.match(ib, /const provManualRef = useRef\(null\);[^\n]*\n\s*provManualRef\.current = provManual;/);
  const ss = read('src', 'components', 'settings', 'SettingsSections.jsx');
  assert.match(ss, /onProviderManualResult\(async \(flowId, result\) => \{\n\s*const mine = manualRef\.current;\n\s*if \(!mine \|\| mine\.flowId !== flowId\) return;/);
  assert.match(ss, /const manualRef = useRef\(null\);[^\n]*\n\s*manualRef\.current = manual;/);
});

// ---- 13. dictionary before mount
test('13: main.jsx starts the saved language\'s dictionary load before React mounts, and App joins that load', () => {
  const main = read('src', 'main.jsx');
  const at = main.indexOf("JSON.parse(localStorage.getItem('autobot:settings')");
  assert.ok(at > 0);
  assert.match(main, /if \(code && code !== 'en'\) setUiLocale\(code\);/);
  assert.ok(at < main.indexOf('createRoot(document.getElementById'), 'before the root renders');
  const dom = read('src', 'i18n-dom.js');
  assert.match(dom, /if \(next === locale && pending\) return pending;/);
  assert.match(dom, /pending = \(async \(\) => \{[\s\S]*?\}\)\(\);\n\s*try \{ await pending; \} finally \{ if \(locale === next\) pending = null; \}/);
});

// ---- 14. small fixes
test('14: restore errors are shown, the add-docs row cannot collide with a doc named "add", single-letter shortcuts skip fields, no stale catalog keys', async () => {
  assert.match(read('src', 'components', 'sidebar', 'RecentlyDeleted.jsx'), /try \{ await onRestore\(ids\); \} catch \(e\) \{ setError\(String\(\(e && e\.message\) \|\| e\)\); \} finally \{ setBusy\(false\); \}/);
  const ml = await import(pathToFileURL(path.join(R, 'src', 'components', 'chat', 'mentionList.mjs')).href);
  const rows = ml.buildMentionItems('docs:', { docs: [{ name: 'add', url: 'https://example.test/add', status: 'ready', pages: 3 }] });
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length, 'ids are unique');
  assert.ok(rows.some((r) => r.action === 'addDocs' && r.id === 'action:addDocs'));
  const wv = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(wv, /if \(wbHiddenRef\.current\) return;[^\n]*\n\s*if \(e\.metaKey \|\| e\.ctrlKey \|\| e\.altKey\) return;\n[\s\S]{0,200}if \(isComposingEvent\(e\)\) return;\n\s*const tg = e\.target;\n\s*if \(tg && tg\.nodeType === 1 && \(tg\.isContentEditable \|\| \/\^\(INPUT\|TEXTAREA\|SELECT\)\$\/\.test\(tg\.tagName\)\)\) return;/);
  const en = new Set(json('en.json'));
  for (const code of LANGS) {
    const stale = Object.keys(json(code + '.json')).filter((k) => !en.has(k));
    assert.deepEqual(stale, [], `${code}.json keys that are not in en.json`);
  }
});
