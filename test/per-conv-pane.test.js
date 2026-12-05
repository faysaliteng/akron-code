'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Each conversation is isolated like a session in Claude's app: its own side
// panel and its own browser tabs. On 2 Dec 2026 the owner opened a new chat and
// saw the website another chat had open in the side panel.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

test('browser tabs are saved and restored per conversation', async () => {
  global.localStorage = fakeStorage();
  try {
    const { loadConvTabs, saveConvTabs } = await import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'convBrowserTabs.js')).href);
    saveConvTabs('convA', [{ id: 'tab1', url: 'https://akroncode.dev/', title: 'Akron' }, { id: 'tab2', url: 'https://example.com/', title: 'Ex' }], 'tab2', 1000);
    assert.equal(loadConvTabs('convB'), null, 'a new conversation has no tabs of another');
    const a = loadConvTabs('convA');
    assert.deepEqual(a.tabs.map((t) => t.url), ['https://akroncode.dev/', 'https://example.com/']);
    assert.equal(a.active, 1);
    assert.equal(a.savedAt, 1000);
    saveConvTabs('convA', [{ id: 'tab1', url: 'about:blank' }], 'tab1');
    assert.equal(loadConvTabs('convA'), null, 'nothing worth restoring');
  } finally { delete global.localStorage; }
});

test('the side panel is per conversation; a new one starts with the default', async () => {
  global.localStorage = fakeStorage();
  try {
    const { paneFor } = await import(pathToFileURL(path.join(ROOT, 'src', 'hooks', 'usePerConvPane.js')).href);
    const fallback = { type: 'env', tabs: ['env', 'review'] };
    assert.deepEqual(paneFor(null, fallback), fallback, 'new conversation: Environment, not another chat\'s browser');
    assert.deepEqual(paneFor({ type: 'browser', tabs: ['env', 'review', 'browser'] }, fallback), { type: 'browser', tabs: ['env', 'review', 'browser'] });
    assert.deepEqual(paneFor({ type: null, tabs: ['env'] }, fallback), { type: null, tabs: ['env'] }, 'a closed panel stays closed');
    assert.deepEqual(paneFor({ type: 'files', tabs: ['env'] }, fallback), { type: 'env', tabs: ['env'] }, 'unknown tab falls back');
  } finally { delete global.localStorage; }
});

test('a new chat keeps its draft panel when the first message gives it an id (item 46c hand test)', async () => {
  global.localStorage = fakeStorage();
  try {
    const { paneOnSwitch } = await import(pathToFileURL(path.join(ROOT, 'src', 'hooks', 'usePerConvPane.js')).href);
    const fallback = { type: 'env', tabs: ['env', 'review'] };
    const draft = { type: 'specs', tabs: ['env', 'review', 'specs'] };
    assert.deepEqual(paneOnSwitch(null, null, draft, fallback), { pane: draft, keep: true }, 'Specs stays open after Implement sends the first message');
    assert.equal(paneOnSwitch('', null, draft, fallback).keep, true);
    assert.deepEqual(paneOnSwitch('convA', null, draft, fallback), { pane: fallback, keep: false }, 'another chat\'s panel never carries over');
    assert.deepEqual(paneOnSwitch(null, { type: 'browser', tabs: ['env', 'browser'] }, draft, fallback).pane, { type: 'browser', tabs: ['env', 'browser'] }, 'a chat with a saved panel shows its own');
    assert.equal(paneOnSwitch(Symbol('mount'), null, draft, fallback).keep, false, 'app start restores, never carries');
    assert.deepEqual(paneOnSwitch(null, null, { type: null, tabs: ['env'] }, fallback).pane, { type: null, tabs: ['env'] }, 'a closed draft panel stays closed');
  } finally { delete global.localStorage; }
});

test('the app wires both: panel hook, browser keyed per conversation, links tagged with their conversation', () => {
  const app = read('src', 'App.jsx');
  assert.match(app, /usePerConvPane\(activeId, sessionPane, setSessionPane, openPaneTabs, setOpenPaneTabs\)/);
  assert.match(app, /key=\{activeId \|\| 'no-conv'\} convId=\{activeId \|\| ''\}/);
  assert.match(app, /previewUrl=\{previewUrl && \(!previewUrl\.convId \|\| previewUrl\.convId === activeId\) \? previewUrl : null\}/);
  assert.match(app, /at: Date\.now\(\), convId: activeIdRef\.current \|\| ''/);
  const view = read('src', 'components', 'browser', 'BrowserPaneView.jsx');
  assert.match(view, /useEffect\(\(\) => \{ saveConvTabs\(convId, tabs, activeId\); \}, \[convId, tabs, activeId\]\);/);
  assert.match(read('electron', 'main.js'), /session\.defaultSession\.flushStorageData\(\)/, 'tabs and panels reach disk on quit');
});
