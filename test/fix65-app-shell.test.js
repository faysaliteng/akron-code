'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Faults fixed in 1.8.65 in the shell part of App.jsx (tabs, IDE and Agent view, Settings, sidebar) and its hooks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8').replace(/\r\n/g, '\n');
const app = read('src/App.jsx');
const { miniReact, loadWith } = require('./helpers/fix65-mini-react');
const part = (from, to) => { const i = app.indexOf(from); assert.ok(i > 0, from); return app.slice(i, app.indexOf(to, i)); };

test('shell 0: a chat deleted elsewhere does not stay open here', () => {
  const react = miniReact();
  const { useActiveChatRemoved, activeAfterRemoval, lastOpenTab } = loadWith(react, 'src/hooks/useCrossWindowConvSync.js');
  const convs = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  let active = 'b';
  const setActiveId = (fn) => { active = fn(active); };
  const h = react.renderHook(useActiveChatRemoved, { convs, activeId: 'b', setActiveId, openTabIds: ['a', 'b'] });
  h.rerender({ convs: convs.filter((c) => c.id !== 'b'), activeId: 'b', setActiveId, openTabIds: ['a', 'b'] });
  assert.equal(active, 'a');
  assert.equal(lastOpenTab(['a', 'gone'], convs), 'a', 'a tab of a deleted chat is never opened');
  assert.equal(lastOpenTab(['gone'], convs), null);
  const had = new Set(['a']);
  assert.equal(activeAfterRemoval(null, [], 'a', []), undefined, 'at start nothing is known yet');
  assert.equal(activeAfterRemoval(had, [{ id: 'a' }], 'new', []), undefined, 'a chat that was never listed is left alone');
  assert.equal(activeAfterRemoval(had, [{ id: 'a' }], 'a', []), undefined);
  assert.equal(activeAfterRemoval(had, [], 'a', ['a']), null);
});

test('shell 0: deleting several chats closes the open one also when it is not the first', () => {
  for (const seg of [part('const deleteConv = async', 'const onGoalTurnEnd'), part('const closeWorkspaceTab', 'const splitConv')]) {
    assert.match(seg, /setActiveId\(\(cur\) => \(cur === id \? lastOpenTab\(next, convsRef\.current\) : cur\)\)/);
    assert.doesNotMatch(seg, /if \(activeId === id\)/);
  }
});

test('shell 1: one folder-trust question for both views', () => {
  const react = miniReact();
  let send = null; let listeners = 0;
  const window = { autobot: { onEvent: (fn) => { send = fn; listeners += 1; return () => { listeners -= 1; }; } } };
  const { useProjectTrust } = loadWith(react, 'src/hooks/useProjectTrust.js', { window });
  const h = react.renderHook(useProjectTrust, undefined);
  send({ type: 'project-trust-needed', cwd: '/w', convId: 'a', items: [] });
  h.rerender();
  assert.equal(h.result.req, null, 'nothing to allow, nothing asked');
  const items = [{ kind: 'mcp', name: 'x', summary: 'node x.js', hash: '1' }];
  h.result.setError('old');
  send({ type: 'project-trust-needed', cwd: '/w', convId: 'a', items });
  h.rerender();
  assert.deepEqual(h.result.req, { cwd: '/w', convId: 'a', items });
  assert.equal(h.result.error, '');
  assert.equal(listeners, 1);
  assert.equal(app.split('<ProjectTrustCard activeId={activeId} trust={projectTrust} />').length - 1, 2, 'the Agent view and the IDE');
  assert.equal(app.split('useProjectTrust()').length - 1, 1);
});

test('shell 3: the summary of a new sub-chat goes to the sub-chat, not to the chat that was open', () => {
  const react = miniReact();
  const { useChatAttachments } = loadWith(react, 'src/utils/imageAttach.js');
  const h = react.renderHook(useChatAttachments, 'parent');
  h.result[1]([{ name: 'draft.png' }]);
  h.result[2]('child')([{ name: 'summary.md' }]); // the active chat is still the parent here
  h.rerender('parent');
  assert.deepEqual(h.result[0], [{ name: 'draft.png' }], 'the files waiting in the parent stay');
  h.rerender('child');
  assert.deepEqual(h.result[0], [{ name: 'summary.md' }]);
  assert.match(part('const newSubchat', '\n'), /if \(attachment\) bindChatAttachments\(conv\.id\)\(\[attachment\]\)/);
});

test('shell 4: the editor, the mind map and About get the theme on screen, not the word "auto"', () => {
  assert.match(part('<IdeWorkbench', 'typography='), /theme=\{appAppearance\.theme\}/);
  assert.match(app, /<MindMapView cwd=\{activeCwd\} theme=\{appAppearance\.theme\}/);
  assert.match(app, /<SettingsModal shownTheme=\{appAppearance\.theme\}/);
  assert.match(app, /<AboutSection theme=\{props\.shownTheme \|\| 'dark'\}/);
  assert.doesNotMatch(app, /AboutSectionComponent=/, 'the settings body drew About with the raw setting when it got the component');
});

test('shell 5: the gear of a project opens its settings and leaves the folder of the open chat alone', () => {
  const gear = part('onOpenProjectSettings=', '\n');
  assert.doesNotMatch(gear, /setCwd/);
  assert.match(gear, /openSettingsAt\('project', \{ project: /);
  assert.match(app, /projectCwd=\{\(settingsProject && settingsProject\.cwd\) \|\| ''\} projectId=/);
  assert.match(app, /if \(!showSettings\) setSettingsProject\(null\)/, 'the next time Settings shows the open chat\'s project again');
});

function front(mode, last = 'env') {
  const react = miniReact();
  const { useFrontView } = loadWith(react, 'src/hooks/useFrontView.js');
  const calls = [];
  const log = (name) => (...a) => { calls.push([name, ...a]); };
  const ref = { current: mode };
  const h = react.renderHook(useFrontView, {
    workbenchModeRef: ref, setWorkbenchMode: log('mode'), showSessionPane: log('show'), toggleSessionPane: log('toggle'), setPanel: log('panel'), lastPaneRef: { current: last },
  });
  return { f: h.result, calls };
}

test('shell 6: from the IDE a pane or page is brought to the front; in the Agent view nothing changes', () => {
  const ide = front('ide', 'files');
  ide.f.togglePaneInFront('browser');
  ide.f.togglePaneInFront();
  ide.f.showPage('search');
  ide.f.showPage('chats');
  ide.f.showPage((p) => (p === 'memory' ? 'chats' : 'memory'));
  assert.deepEqual(ide.calls, [
    ['mode', 'agent'], ['show', 'browser'], ['mode', 'agent'], ['show', 'files'],
    ['mode', 'agent'], ['panel', 'search'], ['panel', 'chats'], ['mode', 'agent'], ['panel', 'memory'],
  ]);
  const agent = front('agent');
  const next = (p) => p;
  agent.f.togglePaneInFront('browser');
  agent.f.inFront((a, b) => agent.calls.push(['ran', a, b]))('u', { newTab: true });
  agent.f.showPage(next);
  assert.deepEqual(agent.calls, [['toggle', 'browser'], ['ran', 'u', { newTab: true }], ['panel', next]]);
});

test('shell 6: links, ports, the palette, the shortcuts and the commands use it; what an agent opens does not', () => {
  assert.match(app, /openPreview: inFront\(openPreview\),/);
  assert.match(app, /onOpenUrl=\{inFront\(openPreview\)\}/);
  assert.match(app, /onOpenUrl=\{\(url\) => \{ inFront\(showSessionPane\)\('browser'\);/);
  assert.match(app, /e\.preventDefault\(\); togglePaneInFront\(pane\);/);
  for (const one of ["showPage('search')", "togglePaneInFront('browser')", "showPage('code')", 'setPanel: showPage', 'openReview: inFront(openReview)', 'showSessionPane: inFront(showSessionPane)']) assert.ok(app.includes(one), one);
  assert.match(app, /onTogglePane=\{\(tp\) => \(tp \? inFront\(showSessionPane\)\(tp\) : togglePaneInFront\(\)\)\}/);
  assert.doesNotMatch(read('src/hooks/useAutobotEventStream.js'), /inFront|InFront/);
});

test('shell 10: a copy of a chat is a normal chat: not archived, without the goal, no teammate or worker', async () => {
  const { freshCopyFields } = await import('../src/utils/subchats.js');
  const src = { id: 'x', title: 'T', archived: true, pinned: true, goal: { text: 'g', active: true }, teammateId: 't1', workerOf: 'p1', cwd: '/w' };
  const saved = JSON.parse(JSON.stringify({ ...src, ...freshCopyFields(), id: 'y' }));
  assert.deepEqual(saved, { id: 'y', title: 'T', archived: false, pinned: false, cwd: '/w' });
  assert.match(part('const splitConv', 'const copyMessage'), /\{ \.\.\.src, \.\.\.freshCopyFields\(\), id: copyId/);
  assert.match(part('const forkFromMessage', 'const retryMessage'), /\.\.\.src, \.\.\.freshCopyFields\(\),\n\s+id: forkId/);
  assert.match(read('src/hooks/slashCommands.jsx'), /\{ \.\.\.conv, \.\.\.freshCopyFields\(\), id: uid\(\)/);
});

test('shell 11: in a right-to-left language the sidebar follows the mouse and the arrow keys', async () => {
  const { sidebarWidthForDrag, sidebarWidthForKey } = await import('../src/utils/sidebarWidth.js');
  assert.ok(sidebarWidthForDrag(300, 1000, 950, 'rtl') > 300 && sidebarWidthForDrag(300, 100, 150, 'ltr') > 300);
  assert.ok(sidebarWidthForKey(300, 'ArrowLeft', false, 'rtl') > 300 && sidebarWidthForKey(300, 'ArrowRight', false, 'ltr') > 300);
  assert.match(app, /sidebarWidthForDrag\(startW, startX, ev\.clientX, appEl \? getComputedStyle\(appEl\)\.direction : 'ltr'\)/);
  assert.match(app, /sidebarWidthForKey\(settings\.sidebarWidth, e\.key, e\.shiftKey, localeDir\(settings\.locale\)\)/);
});
