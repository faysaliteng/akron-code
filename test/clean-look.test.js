'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The clean look: a flat default finish, and a chat column that reads like a
// conversation. The team's cards live in the right panel, not in the chat.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

// Owner, 4 Dec 18:18: "give back carbonfiber texure black and green design". Emerald Carbon is the default
// again; Clean (the default from 1.7.13 to 1.7.45) is still there for anyone who picks it.
test('Emerald Carbon is the default finish again; Clean stays for whoever picks it', () => {
  const src = read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx');
  assert.match(src, /surfaceFinish: 'emerald-carbon',\n  keepEmerald: false,\n  keepClean: false,/);
  assert.match(src, /bgPattern: 'carbon-weave',/);
  assert.match(src, /const surface = surfaceFinishOf\(settings\);/);
  assert.match(src, /const bgPattern = bgPatternOf\(settings\);/);
  // Choosing Clean by hand is remembered.
  assert.match(src, /keepClean: e\.target\.value === 'clean'/);
  assert.match(src, /<option value="emerald-carbon">Glossy Emerald Carbon \(Default\)<\/option>/);
  assert.match(src, /<option value="clean">Clean \(Flat\)<\/option>/);
  assert.match(read('src', 'utils', 'settingsPersistence.js'), /'keepClean',/);
});

test('which installs get carbon back', async () => {
  const esbuild = require('esbuild');
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src', 'components', 'settings', 'ExtendedSettingsPanels.jsx')], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform', external: ['react', 'react-dom'], loader: { '.js': 'jsx', '.css': 'empty', '.svg': 'empty', '.png': 'empty', '.mp3': 'empty', '.wav': 'empty' }, logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const { surfaceFinishOf, computeAppearanceVars } = mod.exports;
  assert.equal(surfaceFinishOf({}), 'emerald-carbon', 'a new install');
  assert.equal(surfaceFinishOf({ surfaceFinish: 'clean' }), 'emerald-carbon', 'Clean from the 1.7.13 default');
  assert.equal(surfaceFinishOf({ surfaceFinish: 'clean', look: 'akron', keepEmerald: false }), 'emerald-carbon', 'Clean from the first run\'s Akron look');
  assert.equal(surfaceFinishOf({ surfaceFinish: 'clean', keepClean: true }), 'clean', 'Clean picked by hand stays');
  assert.equal(surfaceFinishOf({ surfaceFinish: 'clean', look: 'nord' }), 'clean', 'another look stays flat');
  assert.equal(surfaceFinishOf({ surfaceFinish: 'emerald-carbon', keepEmerald: false }), 'emerald-carbon', 'the old default no longer moves to Clean');
  assert.equal(surfaceFinishOf({ surfaceFinish: 'midnight-glass' }), 'midnight-glass');
  const v = computeAppearanceVars({ surfaceFinish: 'clean', bgPattern: 'solid' }, false);
  assert.equal(v.surface, 'emerald-carbon');
  assert.equal(v.bgPattern, 'carbon-weave');
  assert.equal(computeAppearanceVars({ surfaceFinish: 'clean', keepClean: true }, false).bgPattern, 'solid');
});

// 91 F1 (hand test 4 Dec 18:45): after picking Clean, Settings showed "Diagonal Carbon Stripe Pattern" over a
// flat page, and "Off (Pure Solid Background)" could not be picked (a stored 'solid' moved back to the weave).
test('91 F1: the background pattern shows what is drawn, and Off can be picked', async () => {
  const esbuild = require('esbuild');
  const out = esbuild.buildSync({ entryPoints: [path.join(ROOT, 'src', 'utils', 'surfaceFinish.js')], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', logLevel: 'silent' });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  const { bgPatternOf } = mod.exports;
  assert.equal(bgPatternOf({}), 'carbon-weave', 'a new install');
  assert.equal(bgPatternOf({ surfaceFinish: 'clean', keepClean: true, bgPattern: 'carbon-weave' }), 'solid', 'Clean has no pattern, whatever was stored');
  assert.equal(bgPatternOf({ surfaceFinish: 'clean', bgPattern: 'solid' }), 'carbon-weave', 'the 1.7.13 default moves back to carbon');
  assert.equal(bgPatternOf({ surfaceFinish: 'emerald-carbon', bgPattern: 'solid' }), 'carbon-weave', 'a solid left by the old default');
  assert.equal(bgPatternOf({ surfaceFinish: 'emerald-carbon', bgPattern: 'solid', keepSolid: true }), 'solid', 'Off picked by hand stays');
  assert.equal(bgPatternOf({ surfaceFinish: 'emerald-carbon', bgPattern: 'ambient-glow' }), 'ambient-glow');
  const src = read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx');
  assert.match(src, /<select value=\{bgPatternOf\(settings\)\} disabled=\{surfaceFinishOf\(settings\) === 'clean'\} onChange=\{\(e\) => patch\(\{ bgPattern: e\.target\.value, keepSolid: e\.target\.value === 'solid' \}\)\}>/);
  assert.match(src, /'Background Pattern \(none with Clean\)'/);
  assert.match(read('src', 'utils', 'settingsPersistence.js'), /'keepSolid',/);
});

test('the Akron look is carbon; the other looks are flat in their own colours', () => {
  const fr = read('src', 'components', 'firstrun', 'firstRun.js');
  assert.match(fr, /const carbon = look\.id === 'akron';/);
  assert.match(fr, /surfaceFinish: carbon \? 'emerald-carbon' : 'clean', keepEmerald: carbon, keepClean: false, keepSolid: false, bgPattern: carbon \? 'carbon-weave' : 'solid'/);
  for (const f of [['src', 'components', 'firstrun', 'FirstRun.jsx'], ['src', 'components', 'settings', 'LookLayoutCard.jsx'], ['src', 'utils', 'phoneSettingsCatalog.js']]) {
    const s = read(...f);
    assert.match(s, /lookSettings\(/, f.join('/'));
    assert.doesNotMatch(s, /surfaceFinish: 'clean'/, f.join('/') + ' no longer forces Clean');
  }
});

test('the clean finish has no weave, glow or shimmer', () => {
  const css = read('src', 'styles', 'emerald-carbon.css');
  const clean = css.slice(css.indexOf('Clean (the default 1.7.13'));
  assert.ok(clean.length > 500);
  assert.match(clean, /\.app\[data-surface="clean"\] \{[^}]*background-image: none;/);
  assert.match(clean, /\.app\[data-surface="clean"\]\[data-theme="light"\] \{/);
  assert.doesNotMatch(clean, /repeating-linear-gradient|radial-gradient|drop-shadow|box-shadow:\s*0 0 \d+px/);
  assert.match(clean, /\.app\[data-surface="clean"\] \.activity-text,[\s\S]*animation: none;/);
  // The team cards keep their own look (the owner wants them as they were).
  assert.doesNotMatch(clean, /\.app\[data-surface="clean"\] \.mc-card/);
  // The older finishes are still there for anyone who picks them.
  assert.ok(css.includes('[data-surface="emerald-carbon"]') && css.includes('minimal-slate'));
});

test('the chat shows plain team notes; the cards are in the Team tab of the right panel', () => {
  const views = require('./helpers/split-src').readSplit('src/components/chat/WorkspaceViews.jsx');
  assert.doesNotMatch(views, /<MissionControl [^>]*\binline\b/, 'no team cards in the chat column');
  assert.match(views, /<TeamNotes swarmInfo=\{swarmInfo\} subAgents=\{subAgents\} onOpen=\{\(\) => onTogglePane && onTogglePane\('env'\)\} \/>/);
  // The Environment tab has a Team section (who, model, what now, tokens) and a way to the full board.
  const env = read('src', 'components', 'chat', 'EnvPanelView.jsx');
  assert.match(env, /data-testid="env-team"/);
  // The full live card board (MissionControl) renders there, not a summary list.
  assert.match(read('src', 'App.jsx'), /teamBoard=\{\(effectiveSubAgents\.length \|\| effectiveSwarmInfo\) \? <MissionControl subAgents=\{effectiveSubAgents\} swarmInfo=\{effectiveSwarmInfo\} swarmBoard=\{effectiveSwarmBoard\}/);
  assert.match(env, /\{teamBoard && \(/);
  assert.match(views, /\{ id: 'subagents', label: 'Team', icon: 'GitBranch'/);
  // The right panel still renders the full board.
  assert.match(views, /export function SubagentsPane/);
  assert.match(views, /<MissionControl subAgents=\{subAgents\} swarmInfo=\{swarmInfo\} swarmBoard=\{swarmBoard\}/);
  // A team run opens that tab once.
  assert.match(views, /teamOpenedFor\.current = runStartedAt;\s*if \(!teamPaneShouldOpen\(sessionPaneType\)\) return;\s*onTogglePane\('env'\);/); // only when the side pane is closed (item 81 F5)
});

test('the IDE and panels follow the folder a run really works in', () => {
  const hook = read('src', 'hooks', 'useAutobotEventStream.js');
  assert.match(hook, /case 'cwd':[\s\S]{0,700}if \(targetConv\) setCwd\(evt\.dir, targetConv\);/);
  // The event hook is handed the per-conversation setter, not the global one.
  assert.match(read('src', 'App.jsx'), /openPreview, setCwd: setSessionCwd, setGoal/);
  assert.match(read('electron', 'main.js'), /send\(\{ type: 'cwd', dir: runCwd \}\);/);
});

test('a page of an app with its own server is previewed at the server, never as a bare file', async () => {
  const os = require('node:os');
  const dev = require('../electron/devserver');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-preview-'));
  try {
    // A plain static page: open the file.
    const plain = path.join(tmp, 'plain', 'index.html');
    fs.mkdirSync(path.dirname(plain), { recursive: true });
    fs.writeFileSync(plain, '<h1>hi</h1>');
    assert.deepEqual(await dev.previewTarget(plain), { url: plain, kind: 'file' });

    // A page inside an app with a start script whose server is not running: nothing to open yet.
    const app = path.join(tmp, 'app');
    fs.mkdirSync(path.join(app, 'public'), { recursive: true });
    fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'x', scripts: { start: 'node server.js' } }));
    const page = path.join(app, 'public', 'index.html');
    fs.writeFileSync(page, '<div id="app">Loading…</div>');
    const t = await dev.previewTarget(page);
    assert.equal(t.kind, 'needs-server');
    assert.equal(t.url, null);
    assert.equal(fs.realpathSync(t.root), fs.realpathSync(app));

    // A package.json without a script to run is still a static project.
    const lib = path.join(tmp, 'lib');
    fs.mkdirSync(lib, { recursive: true });
    fs.writeFileSync(path.join(lib, 'package.json'), JSON.stringify({ name: 'y' }));
    fs.writeFileSync(path.join(lib, 'demo.html'), '<p>demo</p>');
    assert.equal((await dev.previewTarget(path.join(lib, 'demo.html'))).kind, 'file');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  for (const f of ['llm.js', 'cli-runner.js']) assert.match(require('./helpers/split-src').readSplit('electron/' + f), /require\('\.\/devserver'\)\.previewTarget\(abs\)/, f);
});

test('a conversation whose files are in another folder is put right from the files it wrote', async () => {
  const os = require('node:os');
  const ws = require('../electron/workspace');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-root-')));
  try {
    const proj = path.join(tmp, 'clinic');
    fs.mkdirSync(path.join(proj, 'public', 'js'), { recursive: true });
    fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
    fs.writeFileSync(path.join(proj, 'package.json'), '{}');
    // Files all under public/js: the project root is still the folder with package.json.
    assert.equal(ws.projectRootOf([path.join(proj, 'public', 'js', 'app.js'), path.join(proj, 'public', 'js', 'login.js')], { home: tmp }), proj);
    assert.equal(ws.projectRootOf([path.join(proj, 'src', 'server.js'), path.join(proj, 'public', 'index.html')], { home: tmp }), proj);
    // No project marker: no guess. (A guess once moved a conversation to the folder holding all projects.)
    const loose = path.join(tmp, 'notes', 'a');
    fs.mkdirSync(loose, { recursive: true });
    assert.equal(ws.projectRootOf([path.join(loose, 'x.md'), path.join(loose, 'y.md')], { home: tmp }), '');
    // Files in two sibling projects: their shared parent is the shelf, never an answer, even with a marker in it.
    const shelf = path.join(tmp, 'shelf');
    fs.mkdirSync(path.join(shelf, 'one'), { recursive: true });
    fs.mkdirSync(path.join(shelf, 'two'), { recursive: true });
    fs.writeFileSync(path.join(shelf, 'package.json'), '{}');
    assert.equal(ws.projectRootOf([path.join(shelf, 'one', 'a.py'), path.join(shelf, 'two', 'b.py')], { home: tmp, roots: [shelf] }), '');
    // Files inside one folder of the shelf: that folder is the project, marker or not.
    fs.mkdirSync(path.join(shelf, 'one', 'src'), { recursive: true });
    assert.equal(ws.projectRootOf([path.join(shelf, 'one', 'a.py'), path.join(shelf, 'one', 'src', 'b.py')], { home: tmp, roots: [shelf] }), path.join(shelf, 'one'));
    // The shelf itself is never a conversation's folder.
    assert.equal(ws.isShelf(ws.ROOT), true);
    assert.equal(ws.isShelf(path.join(ws.ROOT, 'my-site')), false);
    assert.match(read('electron', 'workspace.js'), /fs\.existsSync\(e\.dir\) && !isShelf\(e\.dir\)\) return e;/);
    // Never the home folder or the drive root.
    assert.equal(ws.projectRootOf([path.join(tmp, 'one.txt'), path.join(proj, 'src', 'server.js')], { home: tmp }), '');
    assert.equal(ws.projectRootOf([], { home: tmp }), '');
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }

  const hook = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'workFolder.js')).href);
  const src = read('src', 'hooks', 'usePerConvSessionState.js');
  assert.match(src, /export function useWorkFolderGuard\(convId, messages, cwd, setSessionCwd, busy\)/);
  assert.match(src, /if \(prev && \(cwd !== prev\.from \|\| prev\.n >= 5\)\) return undefined;/, 'only the same wrong folder coming back is undone; the user\'s own choice is kept');
  {
    assert.deepEqual(hook.writtenPaths([{ tools: [{ name: 'Write', args: { file_path: '/p/a.js' } }, { name: 'Bash', args: { command: 'ls' } }, { name: 'Edit', args: { file_path: 'rel/b.js' } }, { name: 'Edit', args: { path: '~/p/c.js' } }] }]), ['/p/a.js', '~/p/c.js']);
  }
  const app = read('src', 'App.jsx');
  assert.match(app, /useWorkFolderGuard\(activeId, messages, activeCwd, setSessionCwd, streaming\);/);
  // The saved folder can arrive a moment after the correction; it must not undo it.
  assert.match(app, /setSessionCwd\(pinnedFolder\(targetId\) \|\| d, targetId\);/);
  assert.match(src, /pinnedFolders\[convId\] = dir;\s*setSessionCwd\(dir, convId\);/);
  assert.match(src, /pinnedFolders\[cid\] !== dir\) delete pinnedFolders\[cid\];/, 'the user picking a folder clears the pin');
  assert.match(read('electron', 'preload.js'), /inferWorkspace: \(paths\) => ipcRenderer\.invoke\('autobot:inferWorkspace', paths\)/);
});

test('a turn that starts a new project in a subfolder moves the IDE into it', async () => {
  const hook = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'workFolder.js')).href);
  assert.match(read('src', 'hooks', 'usePerConvSessionState.js'), /import \{ writtenPaths, newProjectFolder \} from '\.\.\/utils\/workFolder\.js';/);
  const W = (p) => ({ name: 'Write', args: { file_path: p } });
  const base = '/u/Akron Bot/conv-1';
  const msgs = [
    { role: 'user', content: 'hello.py' },
    { role: 'assistant', tools: [W(base + '/hello.py')] },
    { role: 'user', content: 'a small website make' },
    { role: 'assistant', tools: [W(base + '/small-website/index.html')] },
  ];
  assert.deepEqual(hook.newProjectFolder(msgs, base), { dir: base + '/small-website', turn: 3 });
  // A file written directly in the folder: no move.
  assert.equal(hook.newProjectFolder([...msgs, { role: 'assistant', tools: [W(base + '/notes.md')] }], base), '');
  // Files in two different subfolders: no move.
  assert.equal(hook.newProjectFolder([{ role: 'assistant', tools: [W(base + '/a/x.js'), W(base + '/b/y.js')] }], base), '');
  // Editing inside src/ of the same project is not a new project.
  assert.equal(hook.newProjectFolder([{ role: 'assistant', tools: [W(base + '/src/x.js')] }], base), '');
  // A subfolder an earlier turn already wrote into is not new.
  assert.equal(hook.newProjectFolder([{ role: 'assistant', tools: [W(base + '/site/a.html')] }, { role: 'assistant', tools: [W(base + '/site/b.html')] }], base), '');
});

test('a missing language server Akron can install is installed on first use, not reported as an error', () => {
  const lsp = read('src', 'ide', 'lspClient.js');
  assert.match(lsp, /if \(res\.missing\.installable && res\.missing\.serverId && a\.ideLspInstall\) \{/);
  // Round 21 r3: the notice is a translatable tf() template now.
  assert.match(lsp, /tf\('Setting up \{name\} for \{lang\} files…', \{ name: res\.missing\.name, lang: res\.langId \}\)/);
});

test('switching conversations never shows the previous conversation\'s summary', () => {
  const src = read('src', 'components', 'chat', 'PromptSuggestions.jsx');
  assert.match(src, /if \(cache\.has\(ck\)\) \{ setData\(cache\.get\(ck\)\); return undefined; \}\s*\/\/[^\n]*\n[^\n]*\n\s*setData\(\{ summary: '', items: \[\] \}\);/);
});

test('the account menu keeps its width when the sidebar is collapsed', () => {
  const css = require('./helpers/app-css').readAppCss();
  assert.match(css, /\.sidebar\.collapsed \.account-menu-pop \{ inset-inline-end: auto; width: 300px; \}/);
  assert.match(css, /\.account-menu-pop \{ min-width: 240px; \}/);
});

test('links open where the user chose; ⌘-click opens them the other way; asked once', async () => {
  const lo = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'linkOpen.js')).href);
  assert.equal(lo.linkTarget('app', {}), 'app');
  assert.equal(lo.linkTarget('app', { metaKey: true }), 'browser');
  assert.equal(lo.linkTarget('browser', {}), 'browser');
  assert.equal(lo.linkTarget('browser', { ctrlKey: true }), 'app');
  assert.equal(lo.linkTarget('', {}), 'app', 'no choice yet behaves like Akron');
  const router = read('src', 'utils', 'linkAndFileHelpers.js');
  assert.match(router, /if \(pref\) go\(pref\);\s*else askLinkPreference\(\)\.then\(go\);/);
  assert.match(router, /linkTarget\(pref, e\) === 'browser' && openExternal\) openExternal\(href\)/);
  const src = read('src', 'utils', 'linkOpen.js');
  assert.match(src, /Where should links open\?/);
  assert.match(read('src', 'components', 'settings', 'SettingsModalBody.jsx'), /<LinkOpenRow \/>/);
});

test('the live status line and team notes never wrap onto several lines', () => {
  const css = read('src', 'styles', 'emerald-carbon.css');
  assert.match(css, /\.activity-text \{ white-space: nowrap; flex-shrink: 0; \}/);
  assert.match(css, /\.team-note \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis; \}/);
  assert.match(require('./helpers/split-src').readSplit('src/components/chat/WorkspaceViews.jsx'), /swarmInfo\.feed\.slice\(-3\)/);
});

test('the live checklist never floats over the reply text', () => {
  assert.match(read('src', 'styles', 'emerald-carbon.css'), /\.msg\.assistant \.body > \.live-plan-card\.is-live \{ position: static; box-shadow: none; \}/);
});
