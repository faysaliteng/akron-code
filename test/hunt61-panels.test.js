'use strict';
require('./helpers/seal-home');
// Hunt 61, group "panels": settings, customizations, browser, first run, automations and the IDE.
// Settings that say what they did, stale answers, Windows paths, files the IDE must not damage.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const esbuild = require('esbuild');

const R = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(R, ...p), 'utf8');

// A renderer module's exports in Node: relative imports are stubs unless mapped (as in hunt59-r1).
function load(rel, { map = {}, react = null } = {}) {
  const out = esbuild.transformSync(read(rel), { loader: rel.endsWith('.jsx') ? 'jsx' : 'js', format: 'cjs', target: 'node20', jsx: 'automatic' });
  const mod = { exports: {} };
  const fake = react || {
    default: { createElement: () => null }, useState: (v) => [typeof v === 'function' ? v() : v, () => {}],
    useEffect: () => {}, useRef: (v) => ({ current: v }), useCallback: (fn) => fn, useMemo: (fn) => fn(), memo: (c) => c, createContext: () => ({}),
  };
  const req = (id) => {
    if (map[id]) return map[id];
    if (id === 'react') return fake;
    if (id === 'react/jsx-runtime') return { jsx: (t, p) => ({ t, p }), jsxs: (t, p) => ({ t, p }), Fragment: 'f' };
    if (id.startsWith('.') || /^(monaco|@xterm|markmap|dompurify)/.test(id)) return new Proxy({}, { get: () => () => null });
    return require(id);
  };
  new Function('require', 'module', 'exports', out.code)(req, mod, mod.exports);
  return mod.exports;
}
const surface = load('src/utils/surfaceFinish.js');
const firstRun = load('src/components/firstrun/firstRun.js', { map: { '../../utils/surfaceFinish.js': surface } });
const typography = load('src/typography.js');
const panels = load('src/components/settings/ExtendedSettingsPanels.jsx', { map: { '../../typography.js': typography, '../firstrun/firstRun.js': firstRun, '../../utils/surfaceFinish.js': surface } });
const { DEFAULT_TYPOGRAPHY } = typography;

test('Typography & Fonts moves the studio values that hid it', () => {
  const { linkedAppearance, computeAppearanceVars } = panels;
  const base = { ...DEFAULT_TYPOGRAPHY, uiSize: 14, monoSize: 13 };
  assert.deepEqual(linkedAppearance(base, { ...base, uiSize: 17 }), { chatFontSize: 17 });
  assert.deepEqual(linkedAppearance(base, { ...base, monoSize: 15 }), { codeFontSize: 15 });
  assert.equal(linkedAppearance(base, { ...base, uiPreset: 'custom', uiCustomFont: 'Fira Sans' }).uiFontFamily, 'inter');
  assert.deepEqual(Object.keys(linkedAppearance({ ...base, uiSize: 18 }, { ...DEFAULT_TYPOGRAPHY })).sort(), ['chatFontSize', 'codeFontSize', 'uiFontFamily']);
  assert.ok(!('--sans' in computeAppearanceVars({ uiFontFamily: 'inter' }).style), 'the default family leaves the card in charge');
  assert.ok('--sans' in computeAppearanceVars({ uiFontFamily: 'mono' }).style);
  assert.match(read('src/components/settings/SettingsModalBody.jsx'), /\.\.\.linkedAppearance\(settings\.typography, nextTypo\), typography: nextTypo/);
  assert.match(read('src/components/firstrun/FirstRunSettings.jsx'), /\.\.\.linkedAppearance\(typo, next\), typography: next/, 'a plugin font too');
});

test('a font name keeps its space while it is typed', () => {
  let states = []; let i = 0; const effects = [];
  const react = { default: {}, useState: (v) => { const k = i++; if (!(k in states)) states[k] = v; return [states[k], (n) => { states[k] = typeof n === 'function' ? n(states[k]) : n; }]; }, useEffect: (f) => effects.push(f), useRef: (v) => ({ current: v }), useCallback: (f) => f, useMemo: (f) => f() };
  const { TrimDraftInput } = load('src/components/settings/EditorBehaviourCard.jsx', { react });
  let saved = '';
  const render = () => { i = 0; effects.length = 0; const el = TrimDraftInput({ value: saved, onCommit: (v) => { saved = v; } }); effects.forEach((f) => f()); return el.p; };
  for (const v of ['Fira', 'Fira ', 'Fira C']) render().onChange({ target: { value: v } });
  assert.equal(render().value, 'Fira C');
  assert.equal(saved, 'Fira C');
  render().onChange({ target: { value: 'Fira ' } });
  render();
  assert.equal(render().value, 'Fira ', 'the space is still there after the trimmed text was saved');
  assert.equal(saved, 'Fira');
});

test('saves that were refused say so', () => {
  const body = read('src/components/settings/SettingsModalBody.jsx');
  assert.match(body, /const r = await window\.autobot\.customToolSave\(ctDraft\);\s*\n\s*if \(r && r\.ok === false\) \{ setCtMsg\(/);
  assert.match(body, /oauthProvider: '', transport: '', accessToken: '', oauth: false/, 'connecting Ollama leaves the subscription account');
  const sec = read('src/components/settings/SettingsSections.jsx');
  assert.match(sec, /if \(!res \|\| !res\.ok\) ruleFailed\(res\);/);
  assert.match(read('src/components/settings/HealthResetPanel.jsx'), /if \(!fr \|\| !fr\.ok\) throw new Error/);
  const git = read('src/ide/GitPanel.jsx');
  for (const f of ['ideGitStage', 'ideGitUnstage', 'ideGitDiscard']) assert.match(git, new RegExp(`said\\(await window\\.autobot\\.${f}\\(`));
});

test('automations: signed-in accounts are listed', () => {
  const claude = { id: 'claude', accounts: [{ id: 'a1', hasToken: true }] };
  assert.deepEqual(firstRun.providersFromStatus({ ok: true, status: { providers: [claude] } }), [claude], 'the main process nests the providers in status');
  assert.match(read('src/components/AutomationsView.jsx'), /setOauthProviders\(providersFromStatus\(await window\.autobot\.providerStatus\(\)\)\)/);
});

test('the browser address bar: Windows paths, dev servers and words', async () => {
  const had = global.window;
  global.window = { autobot: { resolveUrl: async (u) => 'main:' + u } };
  try {
    const { normalizeUrl } = load('src/components/browser/BrowserPaneView.jsx');
    const n = (u) => Promise.resolve(normalizeUrl(u, '/w'));
    assert.equal(await n('C:\\site\\index.html'), 'main:C:\\site\\index.html');
    assert.equal(await n('\\\\server\\share\\a.html'), 'main:\\\\server\\share\\a.html');
    assert.equal(await n('/srv/a.html'), 'main:/srv/a.html');
    assert.equal(await n('localhost:3000/x'), 'http://localhost:3000/x');
    const loop = ['127', '0', '0', '1'].join('.');
    assert.equal(await n(loop + ':5173'), `http://${loop}:5173`);
    assert.equal(await n('localhost.example.com'), 'https://localhost.example.com');
    assert.equal(await n('example.com/a'), 'https://example.com/a');
    assert.equal(await n('http://example.com'), 'http://example.com');
    assert.equal(await n('about:blank'), 'about:blank');
    assert.equal(await n('react hooks'), 'https://www.google.com/search?q=react%20hooks');
    assert.equal(await n('weather'), 'https://www.google.com/search?q=weather');
  } finally { global.window = had; }
});

test('an edited workspace output style is written to its own file', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'h61-style-'));
  const { saveOutputStyle, listOutputStyles } = require('../electron/output-styles');
  try {
    assert.ok(saveOutputStyle({ name: 'Foo', directive: 'one', scope: 'workspace' }, cwd).ok);
    const listed = listOutputStyles(cwd);
    const st = (Array.isArray(listed) ? listed : listed.styles).find((x) => x.name === 'Foo');
    assert.equal(st.id, 'project:foo');
    saveOutputStyle({ id: String(st.id).replace(/^project:/, ''), name: 'Foo', directive: 'two', scope: 'workspace' }, cwd);
    const dir = path.join(cwd, '.claude', 'output-styles');
    assert.deepEqual(fs.readdirSync(dir), ['foo.md']);
    assert.match(fs.readFileSync(path.join(dir, 'foo.md'), 'utf8'), /two/);
  } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  assert.match(read('src/components/customizations/CustomizationsHub.jsx'), /id: String\(st\.id\)\.replace\(\/\^project:\/, ''\)/);
});

test('projects: a chat folder inside a project is covered, on Windows too', () => {
  const { coveredBy } = load('src/components/projects/ProjectsPage.jsx');
  const win = [{ path: 'C:\\work\\app' }];
  assert.equal(coveredBy('C:\\work\\app\\src', win), true);
  assert.equal(coveredBy('c:/Work/App', win), true);
  assert.equal(coveredBy('C:\\work\\app2', win), false);
  assert.equal(coveredBy('/w/app/x', [{ path: '/w/app/' }]), true);
  assert.equal(coveredBy('/w/App/x', [{ path: '/w/app' }]), false);
  assert.equal(coveredBy('/anything', [{ path: '/' }]), true);
});

test('the setup opened again does not bring the first setup back', () => {
  const { setupChoices, finishedLook, FIRST_RUN_VERSION, lookSettings } = firstRun;
  const base = { look: 'nord', layout: 'ide', permission: 'ask', notify: { agent: false, errors: true } };
  const picks = { look: 'akron', layout: 'classic', permission: 'bypass', notify: { agent: true } };
  const done = { version: FIRST_RUN_VERSION, step: 2, done: true, choices: picks };
  assert.deepEqual(setupChoices(base, done), base);
  assert.deepEqual(setupChoices(base, { ...done, done: false, skipped: true }), base);
  assert.deepEqual(setupChoices(base, { ...done, done: false }), { ...base, ...picks, notify: { agent: true, errors: true } }, 'an unfinished setup goes on where it was');
  assert.deepEqual(finishedLook('nord', 'nord', done), {}, 'the look was not changed: accent and finish stay');
  assert.deepEqual(finishedLook('akron', 'nord', done), lookSettings('akron'));
  assert.deepEqual(finishedLook('akron', 'akron', null), lookSettings('akron'), 'the first setup writes it');
});

test('Cmd+J works in the Agent view after the IDE was opened once', () => {
  const src = read('src/components/inbox/AgentHub.jsx');
  assert.match(src, /if \(ide && !inHiddenWorkbench\(ide\)\) return;/);
});

// ---- IDE ------------------------------------------------------------------------------------
const pane = load('src/ide/MonacoPane.jsx');

test('IDE: a file with mixed line endings is not edited by opening it', () => {
  const model = (text) => ({ getValue: () => text });
  assert.equal(pane.modelHasText(model('a\r\nb\r\nc\r\n'), 'a\r\nb\nc\r\n'), true);
  assert.equal(pane.modelHasText(model('a\r\nb'), 'a\rb'), true);
  assert.equal(pane.modelHasText(model('a\nb\n'), 'a\r\nb\r\n'), false, 'LF to CRLF in the status bar is a change');
  assert.equal(pane.modelHasText(model('a\nX\n'), 'a\r\nb\n'), false);
  assert.match(read('src/ide/MonacoPane.jsx'), /if \(!modelHasText\(model, activeTab\.content\)\) \{/);
});

test('IDE: a hunk is staged in CRLF files and at the end of a file without a newline', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'h61-hunk-'));
  const git = (args, input) => execFileSync('git', ['-c', 'core.autocrlf=false', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: dir, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const edLines = (t) => t.split(/\r?\n/); // the lines an editor shows
  try {
    git(['init', '-q']);
    // [index text, hunk (as Monaco reports it), new text of the file, expected index]
    const cases = [
      ['a\r\nb\r\nc\r\n', { oS: 2, oC: 1, mS: 2, mC: 1 }, 'a\r\nB\r\nc\r\n'],
      ['a\nb\n', { oS: 2, oC: 1, mS: 2, mC: 1 }, 'a\nB\n'],
      ['a\nb', { oS: 2, oC: 1, mS: 2, mC: 1 }, 'a\nB'],
      ['a\nb', { oS: 1, oC: 1, mS: 1, mC: 1 }, 'A\nb'],
      ['a\nb', { oS: 2, oC: 0, mS: 3, mC: 1 }, 'a\nb\nc'],
      ['a\nb', { oS: 2, oC: 0, mS: 3, mC: 1 }, 'a\nb\n'],
      ['a\nb\n', { oS: 3, oC: 1, mS: 3, mC: 1 }, 'a\nb\nc'],
      ['a\nb\n', { oS: 3, oC: 1, mS: 2, mC: 0 }, 'a\nb'],
      ['a\nb\n', { oS: 0, oC: 0, mS: 1, mC: 1 }, 'z\na\nb\n'],
      ['a\nb\nc\n', { oS: 2, oC: 1, mS: 1, mC: 0 }, 'a\nc\n'],
      ['a\r\nb', { oS: 2, oC: 0, mS: 3, mC: 1 }, 'a\r\nb\r\nc'],
    ];
    cases.forEach(([index, h, want], i) => {
      const name = `f${i}.txt`;
      fs.writeFileSync(path.join(dir, name), index);
      git(['add', name]);
      const o = edLines(index); const m = edLines(want);
      const patch = pane.buildHunkPatch({
        rel: name, indexText: index, oldStart: h.oS, origLines: h.oC ? o.slice(h.oS - 1, h.oS - 1 + h.oC) : [],
        newStart: h.mS, modLines: h.mC ? m.slice(h.mS - 1, h.mS - 1 + h.mC) : [],
        atEnd: h.mC > 0 && h.mS + h.mC - 1 === m.length, modOpenEnd: m[m.length - 1] !== '',
      });
      git(['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn', '-'], patch);
      assert.equal(git(['show', ':' + name]), want, `case ${i}`);
    });
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('IDE: explorer badges in a workspace that is a folder of the repository', () => {
  const { treeStatusMap } = load('src/ide/FileTree.jsx');
  const st = { root: '/r', untracked: [{ relPath: 'web/new.js' }], staged: [], unstaged: [{ relPath: 'web/src/a.js', status: 'M' }, { relPath: 'src/a.js', status: 'D' }] };
  assert.deepEqual([...treeStatusMap('/r/web', st)], [['new.js', 'U'], ['src/a.js', 'M']]);
  assert.equal(treeStatusMap('/r', st).get('web/new.js'), 'U');
  assert.deepEqual([...treeStatusMap('C:\\r\\Web', { ...st, root: 'c:/r', unstaged: [], untracked: [{ relPath: 'Web/n.js' }] })], [['n.js', 'U']]);
  assert.equal(treeStatusMap('/x', null).size, 0);
});

test('IDE: wiring of the editor fixes', () => {
  const wb = read('src/ide/IdeWorkbench.jsx');
  assert.match(wb, /if \(!opts\.silent\) \{ setScmView\(null\); setShowMindMap\(false\); \}/, 'a file opened from the tree is shown');
  assert.match(wb, /if \(opts\.stale && opts\.stale\(\)\) return;/);
  assert.match(wb, /stale: \(\) => cancelled/, 'tabs of the last workspace are not restored into this one');
  assert.match(wb, /is\('save'\) && focusInIde && curTab && !e\.defaultPrevented/, 'save key in the diff, a notebook, the preview');
  assert.match(wb, /<NotebookPane\s*\n\s*key=\{tab\.path\}/, 'a cell result lands in its own notebook');
  assert.match(wb, /if \(from !== undefined && from !== cwd\) return;/);
  const mp = read('src/ide/MonacoPane.jsx');
  assert.match(mp, /\[splitTab\?\.path, diffMode, hasMonacoHost\]/, 'the split comes back after a preview');
  assert.match(mp, /!modelHasText\(mod, activeTab\.content\)\) putText\(mod,/, 'the diff follows the file on disk');
  assert.equal((mp.match(/syncTextRef\.current \?\? modelText\(/g) || []).length, 2, 'a reload from disk is not reported as an edit');
  assert.match(mp, /if \(cur && !modelHasText\(m, cur\.content\) && r\.onChangeTabContent\) r\.onChangeTabContent\(t\.path, modelText\(m\)\);/, 'a rename reaches the other open tabs');
  assert.match(read('src/ide/TerminalPanel.jsx'), /if \(doFitRef\.current\) doFitRef\.current\(\);\s*\n\s*\}, \[typography, terminalPrefs\]\);/);
  assert.match(read('src/ide/scm/MergeEditor.jsx'), /m\.getValue\(0, true\)/);
});

test('IDE: a command time never shows 60 seconds', () => {
  const { formatDuration } = load('src/ide/shellIntegration.js');
  assert.deepEqual([59400, 59700, 119600, 65000, 1200].map(formatDuration), ['59s', '1m', '2m', '1m 5s', '1.2s']);
});
