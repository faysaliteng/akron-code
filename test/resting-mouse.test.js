'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// "/diff" and Enter ran "/review" on Windows (31 Dec 2026): the list of commands had opened under the resting mouse, and
// the row under it took the choice. A list or a question that comes up under the mouse keeps its own first choice; the
// mouse chooses when it moves. And a command that is typed whole is the first one, whatever else is described with it.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const load = (f) => import(pathToFileURL(path.join(ROOT, f)).href);

test('a mouse that rests does not choose, one that moves does', async () => {
  const { createPointerMoved } = await load('src/hooks/usePointerMoved.js');
  const moved = createPointerMoved();
  const at = (x, y) => moved({ clientX: x, clientY: y });
  assert.deepStrictEqual([at(40, 60), at(40, 60), at(40, 60)], [false, false, false], 'the list opened and shifted under it');
  assert.deepStrictEqual([at(41, 60), at(41, 60), at(41, 72)], [true, false, true]);
  moved.forget();
  assert.deepStrictEqual([at(300, 10), at(301, 10)], [false, true], 'the next list: where the mouse was before does not count');
});

test('no list and no question is chosen from by a mouse that only happens to lie there', () => {
  const files = ['src/components/chat/InputBarView.jsx', 'src/components/PermissionDock.jsx', 'src/components/palette/JumpPalette.jsx', 'src/features/AppModals.jsx', 'src/ide/QuickOpenModal.jsx'];
  for (const f of files) {
    const t = read(f);
    assert.doesNotMatch(t, /onMouse(?:Enter|Over)=\{\(\) => set(?:Sel|Selected|SlashIdx|MentionIdx)\(/, f);
    assert.match(t, /onMouseMove=\{\(e\) => pointerMoved\(e\) && set(?:Sel|Selected|SlashIdx|MentionIdx)\(/, f);
    assert.match(t, /const pointerMoved = usePointerMoved\(/, f);
  }
  assert.match(read('src/components/PermissionDock.jsx'), /usePointerMoved\(req \? req\.id : ''\)/, 'each question anew');
});

test('a command that is typed whole is the first one', async () => {
  const { filterSlash } = await load('src/components/chat/slashList.js');
  const { listSlashActions } = require('../electron/commands');
  const rea = ['investigate_feature', 'compare_application_versions'].map((name) => ({ serverId: 'rea', name, description: 'a workflow' }));
  const list = listSlashActions({ cwd: '', mcpPrompts: rea });
  for (const item of list) assert.strictEqual(filterSlash(list, item.name)[0].name, item.name, `/${item.name}`);
  assert.strictEqual(filterSlash(list, 'DIFF')[0].name, 'diff');
  assert.strictEqual(filterSlash(list, 'mcp')[0].name, 'mcp', 'not the first workflow of a server');
  assert.ok(filterSlash(list, 'upgrade')[0].name === 'update', 'a second name counts, too');
  assert.ok(filterSlash(list, '').length > 5 && filterSlash(list, '').length <= 60);
  assert.deepStrictEqual([filterSlash(list, 'no-such-thing-here'), filterSlash(null, 'a')], [[], []]);
});
