'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 24 Dec 2026: "i want natural output in acron code like you .. not like steps. i do not like steps showing in
// akron code". The agent may keep a to-do list for itself; no part of the chat draws it (the reply, the live line, the
// bar above the composer, the phone page). /todos still prints it when the user asks.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
// The editor (Monaco), its workers and the terminal are not part of a reply: empty stand-ins.
const noEditor = { name: 'no-editor', setup(b) {
  b.onResolve({ filter: /^monaco-editor|^mermaid$|^@xterm|\?worker|\?url|\.css$/ }, (a) => ({ path: a.path, namespace: 'none' }));
  b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({ contents: 'module.exports = {};', loader: 'js' }));
  // DOMPurify needs a page; what it lets through has its own tests.
  b.onResolve({ filter: /^dompurify$/ }, (a) => ({ path: a.path, namespace: 'purify' }));
  b.onLoad({ filter: /.*/, namespace: 'purify' }, () => ({ contents: 'module.exports = { sanitize: (s) => s, addHook() {} };', loader: 'js' }));
} };
const load = async (rel) => {
  const out = await esbuild.build({ entryPoints: [path.join(ROOT, rel)], bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform', external: ['react', 'react-dom'], loader: { '.js': 'jsx' }, define: { 'import.meta.env': '{}' }, plugins: [noEditor], logLevel: 'silent' });
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
};
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const h = React.createElement;
const Icon = () => null;

const LISTS = ['TodoWrite', 'todo_write', 'TodoRead', 'update_plan', 'updatePlan', 'task_boundary', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet', 'mcp__akron__TodoWrite'];
const WORK = ['Read', 'Bash', 'Task', 'TaskOutput', 'TaskStop', 'exitPlanMode', 'mcp__other__todo_write', 'plan'];
const STEPS = { todos: [{ content: 'Check folder state', status: 'completed' }, { content: 'Write the store', status: 'in_progress', activeForm: 'Writing the store' }, { content: 'Run tests', status: 'pending' }] };
const list = (status = 'done', id = 'l1') => ({ id, name: 'TodoWrite', status, args: STEPS, startedAt: Date.now() });

test('one rule for the agent\'s own list, the same on the computer and on the phone page', async () => {
  const { isListCall } = await load('src/utils/toolResultText.js');
  const src = /const OWN_LIST = \/(.+)\/i;/.exec(read('mobile', 'web', 'remote.js'));
  assert.ok(src, 'the phone page has its rule');
  const phone = new RegExp(src[1], 'i');
  for (const n of LISTS) { assert.ok(isListCall(n), n); assert.ok(phone.test(n), 'phone: ' + n); }
  for (const n of [...WORK, '', undefined]) { assert.ok(!isListCall(n), String(n)); assert.ok(!phone.test(n || ''), 'phone: ' + n); }
  const names = /const LIST_CALLS = new Set\(\[([^\]]+)\]/.exec(read('src', 'utils', 'toolResultText.js'))[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  const alternatives = /\(\?:([a-z_|]+)\)\$$/.exec(src[1])[1].split('|');
  assert.deepStrictEqual([...alternatives].sort(), [...names].sort(), 'a name added to one is added to the other');
});

test('the reply: a list call has no row and is not counted, a turn of nothing else draws nothing', async () => {
  const { SegmentView, ToolGroup } = await load('src/components/chat/WorkspaceViews.jsx');
  const bash = { id: 'b1', name: 'Bash', status: 'done', args: { command: 'npm test' }, result: 'ok' };
  const html = renderToStaticMarkup(h('div', null, h(SegmentView, { segments: [{ type: 'text', text: 'I am starting with the store.' }, { type: 'tools', ids: ['l1', 'b1'] }], tools: [list(), bash] })));
  assert.match(html, /starting with the store/);
  assert.match(html, /npm test/);
  assert.ok(!/Check folder state|Write the store|plan|todolist/i.test(html), html);
  assert.ok(!html.includes('toolgroup-head'), 'one command is one row, not a group of two');
  assert.strictEqual(renderToStaticMarkup(h(ToolGroup, { rows: [list()] })), '');
  assert.strictEqual(renderToStaticMarkup(h(SegmentView, { segments: [{ type: 'tools', ids: ['l1'] }], tools: [list()] })), '');
});

test('a running command is on one line: its row comes when it has ended', async () => {
  const { SegmentView } = await load('src/components/chat/WorkspaceViews.jsx');
  const run = (id, command, status = 'running') => ({ id, name: 'Bash', status, args: { command } });
  const draw = (tools, live = true) => renderToStaticMarkup(h('div', null, h(SegmentView, { segments: [{ type: 'tools', ids: tools.map((t) => t.id) }], tools, streaming: true, liveLine: live })));
  assert.strictEqual(draw([run('a', 'npm test')]), '<div></div>', 'the live line under the reply shows it');
  assert.match(draw([run('a', 'npm test', 'done')]), /npm test/);
  assert.match(draw([run('a', 'npm run lint'), run('b', 'npm test')]), /npm run lint/, 'an older one that still runs keeps its row');
  assert.match(draw([run('a', 'npm test')], false), /npm test/, 'where there is no live line the row stays');
});

test('an opened edit shows the lines that changed, as many as its "+2 −1" says', async () => {
  const { DiffBlock } = await load('src/components/chat/WorkspaceViews.jsx');
  const html = renderToStaticMarkup(h(DiffBlock, { file: 'src/store.js', oldText: 'one\ntwo\nthree\nfour\nfive\nold', newText: 'one\ntwo\nthree\nfour\nfive\nnew\nmore' }));
  assert.strictEqual((html.match(/td-line del/g) || []).length, 1);
  assert.strictEqual((html.match(/td-line add/g) || []).length, 2);
  assert.strictEqual((html.match(/td-line ctx/g) || []).length, 2, 'two unchanged lines beside the change');
  assert.ok(!html.includes('>one<'));
});

test('the live lines: writing the list is no work to show, a real call is', async () => {
  const { LiveToolActivityCard, StickyLiveToolBar } = await load('src/components/LiveProgress.jsx');
  const card = (props) => renderToStaticMarkup(h(LiveToolActivityCard, { Icon, ...props }));
  assert.strictEqual(card({ tools: [list('running')] }), '');
  assert.strictEqual(card({ tools: [], streamingTool: { name: 'update_plan', bytes: 900 } }), '');
  const cmd = 'node scripts/very-long-command-name.js --with=many --flags=that --go=on --and=on --and=on';
  const both = card({ tools: [{ id: 'b1', name: 'Bash', status: 'running', args: { command: cmd }, livePreview: 'line 41 of the log', startedAt: Date.now() }, list('running')] });
  assert.match(both, /data-tool-name="Bash"/);
  assert.match(both, /aria-expanded="false"/);
  assert.ok(!both.includes('line 41 of the log') && !both.includes('live-tool-command'), 'folded: one quiet line until it is opened');
  const bar = renderToStaticMarkup(h(StickyLiveToolBar, { live: { tools: [list('running')], streamingTool: { name: 'TodoWrite' } }, startedAt: Date.now(), Icon }));
  assert.match(bar, /Working…/);
  assert.ok(!/TodoWrite/.test(bar));
});

test('no step card is left in the chat; /todos still answers', () => {
  for (const f of [['src', 'App.jsx'], ['src', 'components', 'LiveProgress.jsx'], ['src', 'components', 'chat', 'WorkspaceViews.jsx']]) {
    assert.ok(!/LiveChecklistCard|liveMilestones|live-plan-|todolist/.test(read(...f)), f.join('/'));
  }
  const styles = fs.readdirSync(path.join(ROOT, 'src', 'styles')).map((f) => read('src', 'styles', f)).join('\n') + read('src', 'ide', 'ide.css');
  assert.ok(!/\.live-plan-|\.todolist/.test(styles));
  assert.match(read('src', 'hooks', 'slashCommands.jsx'), /case 'todos': \{/);
});

test('a fault in one message, one settings page, the side pane or the IDE stays there: the window and its running turn go on', () => {
  const views = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(views, /messages\.map\(\(m, i\) => \(i < from \? null : <ErrorBoundary key=\{m\.id\} scope="message"><MessageComponent m=\{m\}/);
  assert.match(views, /<div className="session-pane-body"><ErrorBoundary key=\{activeType \|\| title\}>\{children\}<\/ErrorBoundary><\/div>/);
  assert.match(read('src', 'components', 'settings', 'SettingsModalBody.jsx'), /<div className="settings-body-inner">\s*<ErrorBoundary key=\{section\}>/);
  assert.match(read('src', 'ide', 'lazyViews.jsx'), /<ErrorBoundary><Suspense fallback=\{<Loading \/>\}><IdeWorkbenchImpl/);
});

test('the boxed look is saved with the other settings, and a reset of Appearance takes it back', async () => {
  const { extractPersistedSettings } = await import('../src/utils/settingsPersistence.js');
  assert.deepEqual(extractPersistedSettings({ boxedOutput: true }), { boxedOutput: true });
  const { SECTION_RESET_MAP } = await import('../src/utils/settingsReset.js');
  assert.ok(SECTION_RESET_MAP.appearance.settings.includes('boxedOutput'));
});

test('a running command is named once, its own length is no output, and /dev/null is no download', () => {
  const views = read('src', 'components', 'chat', 'WorkspaceViews.jsx'); const branch = views.slice(views.indexOf('} else if (liveCardVisible) {'), views.indexOf("} else if (lastSeg && lastSeg.type === 'text'"));
  assert.match(branch, /label = 'Working…';/); assert.ok(!/describeTool|target =/.test(branch), 'the line below names it');
  assert.match(read('src', 'components', 'LiveProgress.jsx'), /rawArgsContent && !isShell \? String\(rawArgsContent\)\.length/);
  const { pathsInCommand } = require('../electron/quiet-watch'); assert.deepStrictEqual(pathsInCommand('find / -name x 2>/dev/null > /dev/null', '/tmp'), []);
});

test('the newest Claude models can be chosen, and Auto has no maker\'s icon', () => {
  const ids = read('electron', 'provider-oauth.js'); for (const m of ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2']) assert.ok(ids.includes(`id: '${m}'`), m);
  assert.match(read('src', 'components', 'ModelLogo.jsx'), /\^\\s\*auto\\s\*\$\/i\.test\(String\(model \|\| ''\)\)\) return 'auto'/);
});
