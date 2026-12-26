'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 2 Dec 21:54: "the left sidebar is fixed, so the conversation name is not fully
// visible… make the left sidebar flexible so I can move it right". Drag the edge (or use the
// arrow keys), double-click for the default; the width is saved as settings.sidebarWidth.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('the width is kept between 200 and 560 px; junk falls back to 256', async () => {
  const { clampSidebar, SIDEBAR_MIN, SIDEBAR_MAX } = await import(path.join(__dirname, '..', 'src', 'utils', 'sidebarWidth.js'));
  assert.deepStrictEqual([SIDEBAR_MIN, SIDEBAR_MAX], [240, 560]);
  assert.strictEqual(clampSidebar(420.4), 420);
  assert.strictEqual(clampSidebar(90), 240);
  assert.strictEqual(clampSidebar(9000), 560);
  assert.strictEqual(clampSidebar('x'), 256);
  assert.strictEqual(clampSidebar(undefined), 256);
});

test('a drag handle on the sidebar edge, keyboard and double-click; saved once on release', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /className="sidebar-resizer"\n\s+role="separator"/);
  assert.match(app, /onDoubleClick=\{\(\) => setSettings\(\(st\) => \(\{ \.\.\.st, sidebarWidth: SIDEBAR_DEFAULT \}\)\)\}/);
  assert.match(app, /const next = sidebarWidthForKey\(settings\.sidebarWidth, e\.key, e\.shiftKey, localeDir\(settings\.locale\)\);\n\s+if \(next == null\) return;/);
  assert.match(app, /appEl\.style\.setProperty\('--sidebar-w', `\$\{w\}px`\)/, 'smooth while dragging');
  assert.match(app, /const up = \(ev\) => \{[\s\S]*setSettings\(\(st\) => \(\{ \.\.\.st, sidebarWidth: Math\.round\(w\) \}\)\);/, 'saved on release');
  assert.match(app, /\{!sidebarCollapsed && \(\n\s+<div\n\s+className="sidebar-resizer"/, 'no handle on the folded rail');
  assert.match(read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx'), /const sidebarW = clampSidebar\(settings\.sidebarWidth\);/);
  const css = read('src', 'styles', 'app-1-base.css');
  assert.match(css, /\.sidebar-resizer \{ position: absolute; top: 0; inset-inline-end: -3px; width: 7px; height: 100%; cursor: col-resize;/);
  assert.match(css, /body\.sidebar-resizing \.sidebar \{ transition: none; \}/);
});

test('hand test 22:24: rows wrap their buttons under the text when the page is narrow', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'workspace-tree.css'), 'utf8');
  assert.match(css, /\.prj-main \{ flex-wrap: wrap; \}\n\.prj-text \{ flex: 1 1 220px; \}\n\.prj-actions \{ margin-inline-start: auto; \}/);
});

test('owner 22:27: a long account address stays inside the account menu', () => {
  const menu = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'sidebar', 'AccountMenu.jsx'), 'utf8');
  assert.match(menu, /\{ icon: 'User', label: acct\.email, title: acct\.email \+ \(planLabel \? ' · ' \+ planLabel : ''\), badge: planLabel \|\| ''/);
  assert.match(menu, /<span className="account-menu-label">\{it\.label\}<\/span>/);
  const css = fs.readFileSync(path.join(__dirname, '..', 'src', 'styles', 'app-4-team-ide.css'), 'utf8');
  assert.match(css, /\.account-menu-label \{ flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;/);
});

test('item 67: keys on the focused edge: arrows 16 px, Shift 40 px, Home narrowest, End widest; other keys do nothing', async () => {
  const { sidebarWidthForKey, SIDEBAR_MIN, SIDEBAR_MAX } = await import(path.join(__dirname, '..', 'src', 'utils', 'sidebarWidth.js'));
  assert.strictEqual(sidebarWidthForKey(256, 'ArrowRight'), 272);
  assert.strictEqual(sidebarWidthForKey(256, 'ArrowLeft'), 240);
  assert.strictEqual(sidebarWidthForKey(300, 'ArrowRight', true), 340);
  assert.strictEqual(sidebarWidthForKey(300, 'ArrowLeft', true), 260);
  assert.strictEqual(sidebarWidthForKey(250, 'ArrowLeft', true), SIDEBAR_MIN, 'never narrower than the minimum');
  assert.strictEqual(sidebarWidthForKey(550, 'ArrowRight'), SIDEBAR_MAX, 'never wider than the maximum');
  assert.strictEqual(sidebarWidthForKey(400, 'Home'), SIDEBAR_MIN);
  assert.strictEqual(sidebarWidthForKey(400, 'End'), SIDEBAR_MAX);
  assert.strictEqual(sidebarWidthForKey(undefined, 'ArrowRight'), 272, 'an unsaved width starts from the default');
  assert.strictEqual(sidebarWidthForKey(9000, 'ArrowLeft'), 544, 'a stored width out of range is brought back first');
  assert.strictEqual(sidebarWidthForKey(300, 'Enter'), null);
  assert.strictEqual(sidebarWidthForKey(300, 'a'), null);
});

test('item 67: dragging follows the mouse inside the limits', async () => {
  const { sidebarWidthForDrag } = await import(path.join(__dirname, '..', 'src', 'utils', 'sidebarWidth.js'));
  assert.strictEqual(sidebarWidthForDrag(256, 100, 264), 420);
  assert.strictEqual(sidebarWidthForDrag(256, 100, 0), 240);
  assert.strictEqual(sidebarWidthForDrag(256, 100, 2000), 560);
  assert.strictEqual(sidebarWidthForDrag(300.6, 10, 10), 301);
});

test('item 67 scripted round 5 Dec: a drag past the left edge stops at the narrowest width, never the default', async () => {
  const { sidebarWidthForDrag, SIDEBAR_MIN } = await import(path.join(__dirname, '..', 'src', 'utils', 'sidebarWidth.js'));
  assert.strictEqual(sidebarWidthForDrag(256, 256, 0), SIDEBAR_MIN, 'width 0: narrowest, not 256');
  assert.strictEqual(sidebarWidthForDrag(300, 300, -40), SIDEBAR_MIN, 'released outside the window on the left');
  assert.strictEqual(sidebarWidthForDrag(400, 400, NaN), 400, 'no mouse position: the width it had');
});

test('item 67: a drag released outside the window still ends and saves; Esc puts the old width back', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /window\.addEventListener\('blur', up\);/, 'a release outside the window (blur) ends the drag');
  assert.match(app, /const esc = \(ev\) => \{ if \(ev\.key === 'Escape'\)/);
  assert.match(app, /if \(ev && ev\.type === 'keydown'\) \{ if \(appEl\) appEl\.style\.setProperty\('--sidebar-w', `\$\{startW\}px`\); return; \}/, 'Esc: nothing saved, the start width shown again');
  assert.match(app, /document\.removeEventListener\('keydown', esc, true\);/, 'the Esc listener is removed with the others');
  assert.match(read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx'), /Sidebar Width \(\{clampSidebar\(settings\.sidebarWidth\)\}px\)/, 'Settings shows the width really used');
});
