'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 18: folders for conversations in Recents (src/components/sidebar/convFolders.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'components', 'sidebar', 'convFolders.js')).href);
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

test('folders are saved, cleaned and listed with the ones conversations name', async () => {
  const f = await load();
  const st = mem();
  f.saveFolders(['  Clients ', 'Clients', '', 'Evals'], st);
  assert.deepEqual(f.loadFolders(st), ['Clients', 'Evals']);
  assert.deepEqual(f.folderList(['Clients'], [{ id: 'a', folder: 'Old work' }, { id: 'b' }, { id: 'c', folder: 'Clients' }]), ['Clients', 'Old work']);
  assert.equal(f.cleanFolderName('x'.repeat(80)).length, 60);
  assert.deepEqual(f.loadFolders({ getItem: () => '{bad json' }), []);
});

test('rename moves every conversation; delete sends them back to their projects', async () => {
  const f = await load();
  const convs = [{ id: 'a', folder: 'Evals' }, { id: 'b', folder: 'Other' }, { id: 'c' }];
  const r = f.renameFolder(['Evals', 'Other'], convs, 'Evals', 'Eval runs');
  assert.deepEqual(r.folders, ['Eval runs', 'Other']);
  assert.deepEqual(r.convs.map((c) => c.folder), ['Eval runs', 'Other', undefined]);
  const d = f.deleteFolder(r.folders, r.convs, 'Eval runs');
  assert.deepEqual(d.folders, ['Other']);
  assert.deepEqual(d.convs.map((c) => c.folder), [undefined, 'Other', undefined]);
  assert.equal(d.convs.length, 3, 'deleting a folder never deletes chats');
});
