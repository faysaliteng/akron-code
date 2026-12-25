'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Sub-chats: nested under the parent, same folder, parent summary attached,
// never deleted with the parent.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

test('a sub-chat keeps the parent\'s folder and starts with its summary', async () => {
  const m = await import('../src/utils/subchats.js');
  const parent = { id: 'p1', title: 'Build the site', cwd: '/x/site', messages: [{ role: 'user', content: 'make a landing page' }, { role: 'assistant', content: 'Done: index.html with a hero.' }] };
  const { conv, attachment } = m.makeSubchat(parent, 'c1', 5);
  assert.deepStrictEqual(conv, { id: 'c1', title: '↳ Build the site', ts: 5, messages: [], parentId: 'p1', cwd: '/x/site' });
  assert.match(attachment.content, /sub-chat of it/);
  assert.match(attachment.content, /User: make a landing page\nAkron: Done: index\.html/);
});

test('children are grouped by parent, newest first; orphans and archived are left out', async () => {
  const m = await import('../src/utils/subchats.js');
  const convs = [{ id: 'p' }, { id: 'a', parentId: 'p', ts: 1 }, { id: 'b', parentId: 'p', ts: 2 }, { id: 'z', parentId: 'gone' }, { id: 'r', parentId: 'p', archived: true }];
  assert.deepStrictEqual(m.childrenByParent(convs).get('p').map((c) => c.id), ['b', 'a']);
  assert.strictEqual(m.childrenByParent(convs).has('gone'), false);
  assert.deepStrictEqual(m.orphanChildren(convs, 'p').filter((c) => c.parentId === 'p'), []);
});

test('sidebar nests sub-chats with a fold toggle and offers New sub-chat; App wires it', () => {
  const side = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'sidebar', 'ProjectsSidebar.jsx'), 'utf8');
  assert.match(side, /New sub-chat/);
  assert.match(side, /conv-sub-toggle/);
  assert.match(side, /nestedRows\(list, foldedKids\)\.map\(\(row\) => renderConv\(row, grp\)\)/); // 1.8.65: nested per drawn list (test/fix65-parts-chat.test.js)
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /onNewSubchat=\{newSubchat\}/);
  assert.match(app, /orphanChildren\(cs\.filter/);
});
