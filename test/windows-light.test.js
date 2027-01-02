'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 70 (owner, 2 Dec 2026, Windows app on a 64 GB Core i9 PC: "empty squares,
// freezing every minute, make the Windows build light"). Platform is faked by
// injected values; temp folders only; nothing reads or writes ~/.autobot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-winlight-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;
const tmp = (name) => { const d = path.join(base, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const rt = require('../electron/runtimes');
const AGENT_IDS = rt.DESCRIPTORS.map((d) => d.id);

// ---------------------------------------------------------------- 1. light build

test('Windows package: only node, git, python and ffmpeg from vendor/runtimes, plus the on-demand list (Mac and Linux too since item 80)', () => {
  const b = JSON.parse(read('package.json')).build;
  assert.ok(!b.extraResources.some((e) => e && e.from === 'vendor/runtimes'), 'not in the shared list (platform lists are added to it, never subtracted)');
  // Each system gets its own computer-use helper (macOS and Linux: a native binary, scripts/build-computer-helper*.sh;
  // Windows: SwoopDive's scripts); apart from it the lists are the same.
  const helperOf = { mac: 'build/computer-helper', win: 'swoopdive/native/computer-helper-win', linux: ['swoopdive/native/computer-helper-linux', 'build/computer-helper-linux'] };
  const helpers = Object.values(helperOf).flat();
  const shared = (list) => list.filter((e) => !(e && helpers.includes(e.from)));
  for (const plat of Object.keys(helperOf)) assert.deepStrictEqual(b[plat].extraResources.filter((e) => e && helpers.includes(e.from)).map((e) => e.from), [].concat(helperOf[plat]), `${plat} packs its own helper and no other`);
  for (const plat of ['mac', 'linux']) {
    assert.deepStrictEqual(shared(b[plat].extraResources), shared(b.win.extraResources), plat + ' is built light like Windows (item 80)');
  }
  const win = b.win.extraResources;
  const rtSet = win.find((e) => e.from === 'vendor/runtimes');
  assert.deepStrictEqual(rtSet, { from: 'vendor/runtimes', to: 'runtimes', filter: ['node/**/*', 'git/**/*', 'python/**/*', 'ffmpeg/**/*'] });
  assert.ok(win.some((e) => e.from === 'build/runtimes-on-demand.json' && e.to === 'runtimes/ON_DEMAND.json'));
  const marker = JSON.parse(read('build', 'runtimes-on-demand.json'));
  for (const id of AGENT_IDS) assert.ok(marker.ids.includes(id), 'on-demand list names ' + id);
});

test('the electron-builder filter really drops the agent CLIs (checked with electron-builder\'s own matcher on a fake vendor folder)', () => {
  const { FileMatcher } = require('app-builder-lib/out/fileMatcher');
  const vendor = tmp('vendor');
  const files = ['node/node.exe', 'git/cmd/git.exe', 'python/python.exe', 'claude-code/bin/claude.exe', 'codex/bin/codex.exe', 'gemini-cli/bundle/gemini.js', 'kimi-code/META.json'];
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(vendor, f)), { recursive: true }); fs.writeFileSync(path.join(vendor, f), 'x'); }
  const rtSet = JSON.parse(read('package.json')).build.win.extraResources.find((e) => e.from === 'vendor/runtimes');
  const m = new FileMatcher(vendor, path.join(base, 'out'), (s) => s, rtSet.filter);
  const keep = m.createFilter();
  const kept = (rel) => keep(path.join(vendor, rel), fs.statSync(path.join(vendor, rel)));
  for (const rel of ['node', 'node/node.exe', 'git/cmd/git.exe', 'python/python.exe']) assert.strictEqual(kept(rel), true, rel);
  for (const rel of ['claude-code', 'claude-code/bin/claude.exe', 'codex/bin/codex.exe', 'gemini-cli/bundle/gemini.js', 'kimi-code/META.json']) assert.strictEqual(kept(rel), false, rel);
});

test('packaging does not download the agent CLIs on any platform (npm predist scripts and both CI files, item 80)', () => {
  const p = JSON.parse(read('package.json'));
  for (const k of ['predist', 'predist:mac', 'predist:win', 'predist:linux']) {
    assert.doesNotMatch(p.scripts[k], /vendor-runtimes/, k);
    assert.match(p.scripts[k], /vendor-node\.js.*vendor-git\.js.*vendor-python\.js/, k);
  }
  // The release runner's copy is not in the public repository (scripts/release/export-public.sh).
  const ciFiles = [['.github', 'workflows', 'build-desktop.yml'], ['.github', 'release-runner', 'build.yml']].filter((p) => fs.existsSync(path.join(ROOT, ...p)));
  for (const ci of ciFiles.map((p) => read(...p))) {
    assert.doesNotMatch(ci, /node scripts\/vendor-runtimes\.js/);
  }
});

function lightBundle(withMarker) {
  const dir = tmp('bundle');
  if (withMarker) fs.writeFileSync(path.join(dir, rt.ON_DEMAND_FILE), read('build', 'runtimes-on-demand.json'));
  return dir;
}

test('a light build installs a missing CLI on first use only, never all of them in the background', async (t) => {
  // No CLI on PATH for this check (this computer's own claude/codex would count as installed).
  const savedPath = process.env.PATH;
  process.env.PATH = tmp('emptypath');
  t.after(() => { process.env.PATH = savedPath; });
  const fetches = [];
  const fetchImpl = async (url) => { fetches.push(String(url)); throw new Error('offline'); };
  const light = rt.createRuntimes({ userDir: tmp('ud'), bundledDir: lightBundle(true), platform: 'win32', arch: 'x64', fetchImpl });
  assert.strictEqual(await light.lightBuild(), true);
  assert.strictEqual(await light.isOnDemand('claude-code'), true);
  const st = await light.status('claude-code');
  assert.strictEqual(st.onDemand, true);
  assert.strictEqual(st.approxMB, 400);
  const res = await light.updateAll();
  assert.deepStrictEqual(res.results, [], 'nothing installed by the background pass');

  // The same machine without the marker (a full build whose CLI went missing) repairs it, as before.
  const full = rt.createRuntimes({ userDir: tmp('ud'), bundledDir: lightBundle(false), platform: 'win32', arch: 'x64', fetchImpl });
  assert.strictEqual(await full.lightBuild(), false);
  assert.strictEqual(await full.isOnDemand('claude-code'), false);
  assert.strictEqual(await full.isOnDemand('cursor-agent'), true, 'Cursor is on demand everywhere');
  const r2 = await full.updateAll();
  assert.ok(r2.results.some((r) => r.id === 'claude-code'), 'a full build still tries to install what is missing (offline here)');
  assert.ok(fetches.length > 0);
});

test('a CLI the user installed on Windows is found (claude.exe, gemini.cmd via PATHEXT); it was reported missing', () => {
  const dir = tmp('path');
  fs.writeFileSync(path.join(dir, 'claude.exe'), 'x');
  fs.writeFileSync(path.join(dir, 'gemini.cmd'), 'x');
  const env = { PATH: dir, PATHEXT: '.COM;.EXE;.BAT;.CMD' };
  assert.strictEqual(rt.which('claude', 'win32', env), path.join(dir, 'claude.exe'));
  assert.strictEqual(rt.which('gemini', 'win32', env), path.join(dir, 'gemini.cmd'));
  assert.strictEqual(rt.which('codex', 'win32', env), '');
});

test('first use: a missing CLI (resolved to its bare name) triggers the install, with its name and size in the notice', () => {
  const cr = require('../electron/cli-runner');
  assert.strictEqual(cr.needsFirstUseInstall({ kind: 'claude', bin: 'claude', source: 'missing' }), true, 'the bin is the bare name, not empty');
  assert.strictEqual(cr.needsFirstUseInstall({ kind: 'claude', bin: '/x/claude', source: 'installed' }), false);
  assert.strictEqual(cr.needsFirstUseInstall({ kind: 'zcode', bin: 'zcode', source: 'missing' }), false, 'not a runtime Akron can install');
  assert.strictEqual(cr.runtimeIdForKind('codex'), 'codex');
  assert.strictEqual(cr.runtimeIdForKind('agy'), 'antigravity-cli');
  assert.strictEqual(cr.runtimeIdForKind('chatgpt'), 'codex');
  assert.strictEqual(cr.firstUseInstallNotice('claude'), 'Installing Claude Code… (from npm, about 400 MB, first use only)');
  const src = read('electron', 'cli-runner.js');
  assert.match(src, /if \(needsFirstUseInstall\(resolved\) && !spawnImpl\)/);
});

test('Settings: rows say "installs on first use" and the Install button shows the size', async () => {
  const m = await esm('src/utils/runtimeRows.js');
  assert.strictEqual(m.runtimeSourceLabel({ source: 'missing', onDemand: true }), 'installs on first use');
  assert.strictEqual(m.runtimeSourceLabel({ source: 'missing' }), 'not found');
  assert.strictEqual(m.runtimeSourceLabel({ source: 'installed' }), 'self-updated');
  assert.strictEqual(m.runtimeActionLabel({ id: 'codex', source: 'missing', approxMB: 670 }, ''), 'Install (about 670 MB)');
  assert.strictEqual(m.runtimeActionLabel({ id: 'codex', source: 'missing', approxMB: 670 }, 'codex'), 'Installing…');
  assert.strictEqual(m.runtimeActionLabel({ id: 'codex', source: 'missing', installFrom: 'npm' }, 'codex'), 'Installing… (from npm)');
  assert.strictEqual(m.runtimeActionLabel({ id: 'codex', source: 'installed', version: '1', latest: '2' }, ''), 'Update');
  assert.match(m.runtimesIntro(true), /not inside the app.*from its vendor \(npm, x\.ai, Google or GitHub\)/);
  assert.match(m.runtimesIntro(false), /ship built-in/);
  const ui = read('src', 'components', 'settings', 'SettingsSections.jsx');
  assert.match(ui, /\{runtimesIntro\(meta\.lightBuild\)\}/);
  assert.match(ui, /\{runtimeActionLabel\(r, busy\)\}/);
  assert.match(read('electron', 'ipc', 'ipc-runtimes.js'), /bundledDir: bundledRuntimeDir\(\), lightBuild \}/);
});

// ------------------------------------------------- 2. no empty squares, PC key names

test('Mac key glyphs read as Ctrl / Alt / Shift / Enter on Windows and Linux, unchanged on a Mac', async () => {
  const { platformKeys, shortcutLabels } = await esm('src/ide/shortcuts.js');
  const cases = [
    ['⇧⌘D', 'Ctrl+Shift+D'], ['⌘⏎ Approve & Execute · Esc Reject', 'Ctrl+Enter Approve & Execute · Esc Reject'],
    ['⌘-click', 'Ctrl-click'], ['⌘⇧Space', 'Ctrl+Shift+Space'], ['⌥⌘S', 'Ctrl+Alt+S'], ['⌃⇧Tab', 'Ctrl+Shift+Tab'],
    ['Expand (⌘↑)', 'Expand (Ctrl+↑)'], ['(⇧Tab)', '(Shift+Tab)'], ['⌘,', 'Ctrl+,'], ['Press `⌘K` now', 'Press `Ctrl+K` now'],
  ];
  for (const [mac, pc] of cases) {
    assert.strictEqual(platformKeys(mac, 'win32'), pc, mac);
    assert.strictEqual(platformKeys(mac, 'linux'), pc, mac + ' (Linux)');
    assert.strictEqual(platformKeys(mac, 'darwin'), mac);
  }
  assert.strictEqual(shortcutLabels('win32').submit, 'Ctrl+Enter');
});

test('no hard-coded Mac-only key label left in the views a Windows user sees', () => {
  const views = [
    ['src', 'components', 'QuestionDock.jsx'], ['src', 'components', 'settings', 'LinkOpenRow.jsx'], ['src', 'utils', 'linkOpen.js'],
    ['src', 'components', 'browser', 'BrowserPaneView.jsx'], ['src', 'components', 'chat', 'InputBarView.jsx'],
    ['src', 'hooks', 'slashCommands.jsx'], ['src', 'components', 'InteractiveTutorialModal.jsx'],
  ];
  for (const v of views) {
    const lines = read(...v).split('\n').filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l));
    const bad = lines.filter((l) => /[⌘⌥⇧⌃]|Cmd\+/.test(l) && !/platformKeys\(|\/\/ .*[⌘⇧]|useState\(.*\/\/|'Cmd\+'/.test(l));
    assert.deepStrictEqual(bad, [], v.join('/'));
  }
  assert.match(read('src', 'components', 'chat', 'WorkspaceViews.jsx'), /<kbd className="sp-add-keys">\{platformKeys\(m\.keys\)\}<\/kbd>/);
  assert.match(read('src', 'App.jsx'), /data-platform=\{isWinHost \? 'win32' : \(isMacHost \? 'darwin' : 'linux'\)\}/);
});

test('every UI font stack ends with the Windows symbol and emoji fonts (✓ ⌘ ⏎ arrows, emoji)', async () => {
  const css = read('src', 'styles', 'app-1-base.css');
  for (const v of ['--sans', '--micro', '--serif', '--mono']) {
    const line = (css.match(new RegExp(`^\\s*${v}: (.+);$`, 'm')) || [])[1] || '';
    assert.match(line, /'Segoe UI Symbol', 'Segoe UI Emoji'.*, (sans-serif|monospace)$/, v);
  }
  const t = await esm('src/typography.js');
  assert.match(t.resolveUiFontStack({ uiPreset: 'inter' }), /'Segoe UI Symbol', 'Segoe UI Emoji', .*sans-serif$/);
  assert.match(t.resolveMonoFontStack({ monoPreset: 'cascadia-code' }), /'Segoe UI Symbol'.*monospace$/);
  assert.match(t.resolveUiFontStack({ uiPreset: 'custom', uiCustomFont: 'Plus Jakarta Sans' }), /^'Plus Jakarta Sans',.*'Segoe UI Emoji'/);
  assert.strictEqual(t.withSymbolFallback("'X', sans-serif"), `'X', ${t.SYMBOL_FALLBACK}, sans-serif`);
  assert.strictEqual(t.withSymbolFallback(t.withSymbolFallback("'X', sans-serif")), `'X', ${t.SYMBOL_FALLBACK}, sans-serif`, 'added once');
});
