'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 117 (owner, 7 Dec 2026, Windows): "the akron app looks heavy and when i switch between
// ide/agent, the screen freezes for 1-2 sec". Each switch unmounted one workbench and mounted the
// other from nothing. Now both stay mounted once opened; the hidden one is frozen (no re-render),
// its global shortcuts stay quiet, and inputRef / bottomRef follow the view on screen.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function loadKeepAlive() {
  const esbuild = require('esbuild');
  const code = esbuild.transformSync(read('src', 'components', 'KeepAlive.jsx'), { loader: 'jsx', format: 'cjs', jsx: 'transform' }).code;
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', code)(require, mod, mod.exports);
  return mod.exports;
}

test('App: both workbenches sit in KeepAlive; no conditional mount on the mode', () => {
  const app = read('src', 'App.jsx');
  assert.ok(!/workbenchMode === 'ide' \? \(/.test(app), 'the old remount on every switch is gone');
  assert.match(app, /<KeepAlive name="ide" active=\{workbenchMode === 'ide'\}>/);
  assert.match(app, /<KeepAlive name="agent" active=\{workbenchMode !== 'ide'\}>/);
  assert.match(app, /bottomRef=\{ideBottomRef\}/);
  assert.match(app, /inputRef=\{ideInputRef\}/);
  assert.match(app, /bottomRef=\{agentBottomRef\}/);
  assert.match(app, /inputRef=\{agentInputRef\}/);
  assert.match(app, /const viewKey = `\$\{activeId\}\|\$\{panel\}\|\$\{chatSurface\}\|\$\{workbenchMode\}`;/, 'a switch scrolls the shown chat to its end (hand test 07:20)');
  assert.ok(app.indexOf('const workbenchModeRef = useRef(workbenchMode);') < app.indexOf('const inputRef = useMemo('), 'mode ref declared first');
});

test('every global shortcut in the two views is quiet while its view is hidden', () => {
  for (const f of [
    ['src', 'components', 'PermissionDock.jsx'], ['src', 'components', 'QuestionDock.jsx'],
    ['src', 'components', 'browser', 'BrowserPaneView.jsx'], ['src', 'components', 'chat', 'WorkspaceViews.jsx'],
    ['src', 'components', 'chat', 'PaneControls.jsx'], ['src', 'ide', 'IdeWorkbench.jsx'], ['src', 'components', 'chat', 'InputBarView.jsx'],
  ]) {
    const src = read(...f);
    assert.match(src, /const wbHiddenRef = useWorkbenchHiddenRef\(\);/, f.join('/'));
    assert.match(src, /const onKey(Down)? = \(e\) => \{\n\s*if \(wbHiddenRef\.current\) return;/, f.join('/'));
  }
});

test('KeepAlive: nothing before first use; hidden keeps the old element and says hidden', () => {
  const React = require('react');
  const { renderToStaticMarkup } = require('react-dom/server');
  const { KeepAlive, useWorkbenchHiddenRef } = loadKeepAlive();
  assert.equal(renderToStaticMarkup(React.createElement(KeepAlive, { active: false, name: 'ide' }, 'IDE')), '');
  const Probe = () => { const r = useWorkbenchHiddenRef(); return React.createElement('i', null, r.current ? 'hidden' : 'shown'); };
  const html = renderToStaticMarkup(React.createElement(KeepAlive, { active: true, name: 'agent' }, React.createElement(Probe)));
  assert.match(html, /display:contents/);
  assert.match(html, /shown/);
  assert.ok(!/data-workbench-hidden/.test(html));
});

test('KeepAlive freezes the hidden view: React skips it on later renders', async (t) => {
  const React = require('react');
  const { KeepAlive, useWorkbenchHiddenRef } = loadKeepAlive();
  let renders = 0;
  let hiddenSeen = null;
  const View = ({ n }) => { renders += 1; const h = useWorkbenchHiddenRef(); hiddenSeen = h.current; return React.createElement('b', null, String(n)); };
  const TestRenderer = (() => { try { return require('react-test-renderer'); } catch (_) { return null; } })();
  if (!TestRenderer) {
    // Without react-test-renderer the source contract is checked and the render proof is skipped.
    const src = read('src', 'components', 'KeepAlive.jsx');
    assert.match(src, /if \(active\) \{ last\.current = children;/);
    assert.match(src, /<WorkbenchHiddenContext\.Provider value=\{!active\}>\{last\.current\}/);
    t.skip('react-test-renderer is not installed; the freeze is checked by hand in the app');
    return;
  }
  const { act } = TestRenderer;
  let r;
  await act(async () => { r = TestRenderer.create(React.createElement(KeepAlive, { active: true, name: 'agent' }, React.createElement(View, { n: 1 }))); });
  assert.equal(renders, 1);
  await act(async () => { r.update(React.createElement(KeepAlive, { active: false, name: 'agent' }, React.createElement(View, { n: 2 }))); });
  const afterHide = renders;
  assert.equal(hiddenSeen, true, 'the view learns it is hidden');
  await act(async () => { r.update(React.createElement(KeepAlive, { active: false, name: 'agent' }, React.createElement(View, { n: 3 }))); });
  await act(async () => { r.update(React.createElement(KeepAlive, { active: false, name: 'agent' }, React.createElement(View, { n: 4 }))); });
  assert.equal(renders, afterHide, 'no re-render while hidden');
  await act(async () => { r.update(React.createElement(KeepAlive, { active: true, name: 'agent' }, React.createElement(View, { n: 5 }))); });
  assert.equal(hiddenSeen, false);
  assert.match(JSON.stringify(r.toJSON()), /"5"/, 'shown again with the newest props');
});
