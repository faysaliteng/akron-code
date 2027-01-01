'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 1.8.65, window side (chat): tags in answers, the two mounted workbenches, the message queue, the "/" list,
// sub-chats in the sidebar, the find bar, the command palette, the model picker and the light theme.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const load = (...p) => import(pathToFileURL(path.join(ROOT, ...p)).href);

/** A .jsx module as CommonJS, with the given stand-ins for what it imports. */
function loadJsx(rel, stubs) {
  const { code } = esbuild.transformSync(read(...rel.split('/')), { loader: 'jsx', format: 'cjs', jsx: 'transform' });
  const mod = { exports: {} };
  const req = (name) => { if (name in stubs) return stubs[name]; throw new Error('not stubbed: ' + name); };
  // eslint-disable-next-line no-new-func
  new Function('module', 'exports', 'require', code)(mod, mod.exports, req);
  return mod.exports;
}

/** Just enough React to run one component's hooks without a page. */
function miniReact() {
  let cells = []; let at = 0; let pending = [];
  const React = {
    createElement: (type, props, ...children) => ({ type, props: { ...(props || {}), children } }),
    Fragment: 'fragment',
    useState(init) {
      const i = at++;
      if (!(i in cells)) cells[i] = { v: typeof init === 'function' ? init() : init };
      return [cells[i].v, (n) => { cells[i].v = typeof n === 'function' ? n(cells[i].v) : n; }];
    },
    useRef(v) { const i = at++; if (!(i in cells)) cells[i] = { current: v }; return cells[i]; },
    useEffect(fn, deps) {
      const i = at++; const old = cells[i];
      if (old && deps && old.deps.every((d, k) => Object.is(d, deps[k]))) return;
      pending.push(() => { if (old && old.off) old.off(); cells[i] = { deps, off: fn() }; });
    },
  };
  React.useMemo = (fn) => { at++; return fn(); };
  React.useCallback = (fn) => { at++; return fn; };
  return {
    React: { ...React, default: React, __esModule: true },
    render(Comp, props) { at = 0; const out = Comp(props); const run = pending; pending = []; run.forEach((f) => f()); return out; },
    unmount() { for (const c of cells) if (c && c.off) c.off(); cells = []; },
  };
}
const walk = (node, hit) => {
  if (Array.isArray(node)) { for (const n of node) { const r = walk(n, hit); if (r) return r; } return null; }
  if (!node || typeof node !== 'object') return null;
  if (hit(node)) return node;
  return walk(node.props && node.props.children, hit);
};

test('chat 0: tags that belong to no document are shown as text; README tags and drawings stay', async () => {
  const { Marked } = await import('marked');
  const { setRawHtml, escapeRawTags, mdHtmlTokenizer } = await load('src', 'utils', 'rawHtml.js');
  const m = new Marked({ gfm: true, breaks: true });
  m.use({ renderer: { html: escapeRawTags }, tokenizer: mdHtmlTokenizer });
  const md = (text, plain) => { setRawHtml(text, plain); try { return m.parse(text); } finally { setRawHtml(null); } };
  assert.match(md('Use Array<string> and Map<K, V> here'), /Array&lt;string&gt; and Map&lt;K, V&gt; here/);
  assert.match(md('<user>hello</user>'), /&lt;user&gt;hello&lt;\/user&gt;/);
  assert.match(md('Write <Button onClick={x}>Go</Button>'), /&lt;Button onClick=\{x\}&gt;Go&lt;\/Button&gt;/);
  assert.match(md('put a <div> around it'), /put a &lt;div&gt; around it/);
  assert.match(md('cp <source> <dest>'), /cp &lt;source&gt; &lt;dest&gt;/);
  assert.match(md('<task>\n**now**\n</task>'), /<strong>now<\/strong>/, 'Markdown inside an unknown tag is still drawn');
  assert.match(md('<input type="text"> x'), /&lt;input type=(?:"|&quot;)text(?:"|&quot;)&gt;/, 'no live form control');
  assert.match(md('<p align="center"><img src="a.png" alt="x"></p>'), /<p align="center"><img src="a\.png" alt="x"><\/p>/);
  assert.match(md('<details><summary>More</summary>\n\ntext\n\n</details>'), /<details><summary>More<\/summary>/);
  assert.match(md('a<br>b and H<sub>2</sub>O'), /a<br>b and H<sub>2<\/sub>O/);
  assert.match(md('<svg viewBox="0 0 1 1"><path d="M0 0"/></svg>'), /<svg viewBox="0 0 1 1"><path d="M0 0"\/><\/svg>/);
  assert.match(md('see <b>this</b>', true), /see &lt;b&gt;this&lt;\/b&gt;/, 'typed by the user: all of it is text');
  assert.match(md('a <script>x</script> **b**'), /<strong>b<\/strong>/, 'the rest of the line is still Markdown');
});

test('chat 6: lookups by selector skip the hidden workbench, and its composer leaves the clipboard alone', async () => {
  const box = (hidden, name) => ({ name, closest: (s) => (s === '[data-workbench-hidden="true"]' && hidden ? {} : null) });
  const { visibleMatch } = await load('src', 'utils', 'visibleMatch.js');
  const root = { querySelectorAll: () => [box(true, 'ide'), box(false, 'agent')] };
  assert.strictEqual(visibleMatch('.composer', root).name, 'agent');
  assert.strictEqual(visibleMatch('.composer', { querySelectorAll: () => [box(true, 'ide')] }), null);
  assert.match(read('src', 'components', 'chat', 'InputBarView.jsx'), /const onClipImage = \(ev\) => \{\n\s*if \(wbHiddenRef\.current\) return;/);
  const views = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.doesNotMatch(views, /document\.querySelector\('\.composer'\)/);
  assert.match(views, /const el = shownMessage\(id\);/);
});

test('chat 10: a queued message waits while it is being edited, and goes on when the field closes', () => {
  const mini = miniReact();
  const tray = loadJsx('src/components/MessageQueueTray.jsx', { react: mini.React });
  const items = [{ id: 'q1', convId: 'c1', text: 'old' }, { id: 'q2', convId: 'c1', text: 'later' }];
  const other = { id: 'q3', convId: 'c2', text: 'other chat' };
  let queue = [...items, other];
  const woken = [];
  const update = (id, text) => { woken.push([id, text]); queue = queue.map((x) => (x.id === id ? { ...x, text } : x)); };
  const props = (more) => ({ items: queue.filter((x) => x.convId === 'c1'), onUpdateItemText: update, ...more });
  const draw = (more) => mini.render(tray.default, props(more));
  const next = () => { const { next: n } = tray.pickNextRunnableQueued(queue, {}, new Set()); return n && n.id; };
  assert.strictEqual(next(), 'q1');
  const editor = (tree) => walk(tree, (n) => (n.type === 'input' || n.type === 'textarea') && 'value' in n.props);
  let tree = draw();
  const open = () => {
    // The message's functions stand in its menu (25 Dec 2026): "…", then Edit.
    const more = walk(tree, (n) => n.props && n.props['aria-label'] === 'More for this message' && n.props.onClick);
    assert.ok(more, 'the message has a menu');
    more.props.onClick({ stopPropagation() {}, preventDefault() {}, currentTarget: null });
    draw(); tree = draw();
    const el = walk(tree, (n) => n.props && n.props.title === 'Edit queued message' && n.props.onClick);
    assert.ok(el, 'a control that opens the edit field');
    el.props.onClick({ stopPropagation() {}, preventDefault() {} });
    draw(); tree = draw();
    assert.ok(editor(tree), 'the edit field is open');
  };
  open();
  assert.strictEqual(next(), 'q3', 'neither the edited message nor the later one of its chat is sent');
  // Saved: the new text stands, and the queue is looked at again with it.
  editor(tree).props.onChange({ target: { value: 'new' } });
  tree = draw();
  editor(tree).props.onKeyDown({ key: 'Enter', preventDefault() {}, stopPropagation() {}, nativeEvent: {} });
  draw(); tree = draw();
  assert.strictEqual(queue[0].text, 'new');
  assert.deepStrictEqual(woken.at(-1), ['q1', 'new'], 'the wake-up does not bring the old text back');
  assert.strictEqual(next(), 'q1');
  // The other workbench is shown, or the tray goes away: nothing is held.
  open();
  assert.strictEqual(next(), 'q3');
  draw({ hidden: true });
  assert.strictEqual(next(), 'q1');
  tree = draw();
  assert.strictEqual(next(), 'q3');
  mini.unmount();
  assert.strictEqual(next(), 'q1');
});

test('freeze 7: the "/" list is asked for once for both composers, and again after a failure or a while', async () => {
  const { loadSlashActions, slashNames, SLASH_TTL_MS } = await load('src', 'components', 'chat', 'slashList.js');
  let calls = 0;
  const api = { listSlashActions: async () => { calls++; return [{ name: 'dev', aliases: ['home'] }]; } };
  const [a, b] = await Promise.all([loadSlashActions('C:\\p', { api, now: 0 }), loadSlashActions('C:\\p', { api, now: 5 })]);
  assert.strictEqual(calls, 1);
  assert.strictEqual(a, b);
  assert.deepStrictEqual(slashNames(a), ['dev', 'home']);
  await loadSlashActions('C:\\p', { api, now: SLASH_TTL_MS + 1 });
  assert.strictEqual(calls, 2);
  let bad = 0;
  const failing = { listSlashActions: async () => { bad++; throw new Error('x'); } };
  assert.deepStrictEqual(await loadSlashActions('/q', { api: failing, now: 0 }), []);
  assert.deepStrictEqual(await loadSlashActions('/q', { api: failing, now: 1 }), []);
  assert.strictEqual(bad, 2);
  const bar = read('src', 'components', 'chat', 'InputBarView.jsx');
  assert.match(bar, /useEffect\(\(\) => \{ if \(beginsWithSlash\) refreshSlashActions\(\); \}, \[beginsWithSlash, refreshSlashActions\]\);/);
  assert.match(bar, /onFocus=\{\(\) => \{ if \(beginsWithSlash\) refreshSlashActions\(\); \}\}/);
  assert.strictEqual((bar.match(/if \(waitForSlashList\(text, /g) || []).length, 2, 'Enter and the Send button both wait for the list');
});

test('freeze 11: the agent files are read when the "@" list opens, not again with every letter', () => {
  const bar = read('src', 'components', 'chat', 'InputBarView.jsx');
  const at = bar.indexOf('window.autobot.listAgentDefs(cwd)');
  assert.strictEqual((bar.match(/listAgentDefs\(/g) || []).length, 1);
  assert.match(bar.slice(at), /^[^\n]*\n\s*return \(\) => \{ cancelled = true; \};\n\s*\}, \[mentionActive, mentionModeKey, cwd\]\);/);
});

test('chat 12 and the folder pickers: the "/" menu scrolls along; a folder goes to the composer\'s own chat', () => {
  const bar = read('src', 'components', 'chat', 'InputBarView.jsx');
  assert.match(bar, /ref=\{idx === slashIdx \? \(el\) => \{ if \(el && el\.scrollIntoView\) el\.scrollIntoView\(\{ block: 'nearest' \}\); \} : undefined\}/);
  assert.doesNotMatch(bar, /autobot:activeId/);
  assert.doesNotMatch(read('src', 'components', 'chat', 'EnvPanelView.jsx'), /autobot:activeId/);
  assert.strictEqual((bar.match(/applyWorkspaceResult\(r, \(dir\) => setCwd\(dir, id\)\)/g) || []).length, 3, 'a refusal is undone in the same chat');
});

test('shell 2: every chat of a list has exactly one row, whatever happened to its parent', async () => {
  const { nestedRows } = await load('src', 'utils', 'subchats.js');
  const ids = (list, folded) => nestedRows(list, folded).map((r) => (r.sub ? '-' : '') + r.c.id + (r.subCount ? ':' + r.subCount : ''));
  const p = { id: 'p' }; const k = { id: 'k', parentId: 'p' }; const g = { id: 'g', parentId: 'k' }; const x = { id: 'x' };
  assert.deepStrictEqual(ids([x, p, k, g]), ['x', 'p:1', '-k:1', '-g']);
  assert.deepStrictEqual(ids([x, k, g]), ['x', 'k:1', '-g'], 'the parent is archived, filtered out or in another section');
  assert.deepStrictEqual(ids([p, g]), ['p', 'g']);
  assert.deepStrictEqual(ids([p, k, g], { p: true }), ['p:1'], 'folded: nothing below it');
  assert.deepStrictEqual(ids([p, { ...k, archived: true }]), ['p:1', '-k'], 'archived chats are shown');
  assert.deepStrictEqual(ids([{ id: 'a', parentId: 'b' }, { id: 'b', parentId: 'a' }]).length, 2);
  assert.deepStrictEqual(ids([{ id: 's', parentId: 's' }]).length, 1);
});

test('shell 8, 9, 12: the cookie switch is kept, translated names are found, the find bar goes to the message', () => {
  const b = read('src', 'components', 'browser', 'BrowserPaneView.jsx');
  assert.match(b, /localStorage\.getItem\('autobot:browserCookies'\) !== 'isolated'/);
  assert.match(b, /localStorage\.setItem\('autobot:browserCookies', shared \? 'shared' : 'isolated'\)/);
  const modals = read('src', 'features', 'AppModals.jsx');
  assert.match(modals, /tf\(c\.label\)\.toLowerCase\(\)\.includes\(query\)/);
  assert.match(read('src', 'components', 'settings', 'SettingsModalBody.jsx'), /\$\{tf\(s\.label\)\}.*\$\{tf\(s\.sub\)\}/);

  const mini = miniReact();
  const seen = [];
  const el = (id) => ({ scrollIntoView: () => seen.push(id), classList: { add() {}, remove() {} } });
  const { FindBar } = loadJsx('src/features/AppModals.jsx', {
    react: mini.React, '../components/Icon.jsx': {}, '../utils/imeGuard.js': { isComposingEvent: () => false },
    '../hooks/useJumpToMessage.js': { shownMessage: el }, '../i18n-dom.js': { tf: (s) => s }, '../hooks/usePointerMoved.js': { usePointerMoved: () => () => false },
  });
  const messages = [{ id: 'm1', role: 'user', content: 'fox' }, { id: 'm2', role: 'assistant', content: 'a fox' }];
  const draw = (q, list = messages) => mini.render(FindBar, { query: q, setQuery() {}, messages: list, onClose() {} });
  let tree = draw('');
  tree = draw('fox');
  assert.deepStrictEqual(seen, ['m1']);
  walk(tree, (n) => n.props && n.props.title === 'Next match').props.onClick();
  tree = draw('fox'); tree = draw('fox');
  assert.deepStrictEqual(seen, ['m1', 'm2']);
  draw('fox', [...messages, { id: 'm3', role: 'assistant', content: 'fox fox' }]);
  assert.deepStrictEqual(seen, ['m1', 'm2'], 'an answer being written does not move the chat');
  walk(tree, (n) => n.props && n.props.title === 'Previous match').props.onClick();
  draw('fox');
  assert.deepStrictEqual(seen, ['m1', 'm2', 'm1']);
  mini.unmount();
});

test('shell 13: the arrow keys walk through the models that are drawn, and the list follows', () => {
  const src = read('src', 'components', 'chat', 'ModelPickerPopover.jsx');
  const a = src.indexOf('  const isGroupCollapsed ='); const b = src.indexOf('  // Flat list for keyboard arrow navigation');
  assert.ok(a > 0 && b > a);
  // eslint-disable-next-line no-new-func
  const make = (layout, { query = '', collapsed = {}, expanded = {} } = {}) => new Function('collapsedProviders', 'expandedCards', 'query', 'prefs', 'visibleConfigured', `${src.slice(a, b)}\nreturn { shownModels, shownConfigured };`)(collapsed, expanded, query, { layout }, Array(100).fill(0));
  const sg = { id: 'claude', models: Array.from({ length: 40 }, (_, i) => i) };
  assert.strictEqual(make('compact', { collapsed: { claude: true } }).shownModels(sg).length, 40);
  assert.strictEqual(make('grid').shownModels(sg).length, 6);
  assert.strictEqual(make('grid', { query: 'x' }).shownModels(sg).length, 24);
  assert.strictEqual(make('cards').shownModels(sg).length, 14);
  assert.strictEqual(make('cards').shownModels({ ...sg, id: 'antigravity' }).length, 28);
  assert.strictEqual(make('cards', { expanded: { claude: true } }).shownModels(sg).length, 40);
  assert.strictEqual(make('cards', { collapsed: { claude: true } }).shownModels(sg).length, 0);
  assert.strictEqual(make('cards', { collapsed: { claude: true }, query: 'x' }).shownModels(sg).length, 40);
  assert.strictEqual(make('cards').shownConfigured.length, 24);
  assert.match(src, /for \(const sg of visibleSubscriptions\) flat\.push\(\.\.\.shownModels\(sg\)\);\n\s*for \(const c of shownConfigured\) flat\.push\(c\);/);
  assert.strictEqual((src.match(/\{?shownModels\(sg\)\.map\(/g) || []).length, 3, 'all three layouts draw the same list');
  assert.match(src, /querySelector\('\.kb-focus'\);\n\s*if \(el && el\.scrollIntoView\) el\.scrollIntoView\(\{ block: 'nearest' \}\);/);
});

test('chat 7, 13: dock menus are not cut off; small texts are readable in the light theme', () => {
  const ide = read('src', 'ide', 'ide.css');
  assert.doesNotMatch(ide, /\.ide-dock-body \.cwdbar \{[^}]*overflow/);
  assert.match(ide, /\.ide-dock-body \.cwdbar \.env-picker-wrap \{ position: static; \}/);
  const lum = (hex) => { const [r, g, b] = hex.match(/\w\w/g).map((h) => parseInt(h, 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
  const contrast = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((p, q) => q - p); return (hi + 0.05) / (lo + 0.05); };
  const chat = read('src', 'styles', 'app-2-chat.css');
  const amber = /\[data-theme="light"\] \.queue-paused-pill, \[data-theme="light"\] \.queue-bar-title, \[data-theme="light"\] \.model-name\.rescued \{ color: #(\w{6}); \}/.exec(chat);
  assert.ok(amber);
  assert.ok(contrast(amber[1], 'fdefd8') > 4.5, 'on the pill\'s amber tint');
  assert.match(chat, /\.cwd-pick:hover \{[^}]*color: var\(--text-000\)/);
  assert.match(chat, /\[data-theme="light"\] \.add-context-badge\.ok \{ color: var\(--accent-text\); \}/);
  assert.match(read('src', 'styles', 'app-4-team-ide.css'), /\[data-theme="light"\] \.fcb-cp-badge \{ color: var\(--accent-text\); \}/);
});
