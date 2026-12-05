'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F9 (5 Dec 2026, retaking the Browser Bot clip): asked to use the Akron Browser Bot, the agent's
// open_tab failed with "No current window" and it fell back to Akron's built-in browser. Driven from Akron,
// Brave is not the app in front, and a tab created without a window goes to the "current window", which then
// does not exist. open_tab now opens in the last focused normal window, else any normal window, else a new one.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const TOOLS = pathToFileURL(path.join(__dirname, '..', 'resources', 'akron-browser-bot', 'background', 'tools.js')).href;

function fakeChrome({ lastFocused, all }) {
  const made = { tabs: [], windows: [] };
  let next = 500;
  globalThis.chrome = {
    tabs: {
      // like Chrome from a service worker with no focused window
      create: async (o) => {
        if (!Number.isInteger(o.windowId)) throw new Error('No current window');
        const tab = { id: next++, url: o.url, windowId: o.windowId, active: !!o.active, status: 'complete' };
        made.tabs.push(o); return tab;
      },
      get: async (id) => ({ id, url: 'https://news.ycombinator.com/', status: 'complete', windowId: 7, active: false }),
      query: async () => [],
    },
    windows: {
      getLastFocused: async () => { if (!lastFocused) throw new Error('No last-focused window'); return lastFocused; },
      getAll: async () => all,
      get: async (id) => ({ id, focused: false }),
      create: async (o) => { made.windows.push(o); return { id: 9, tabs: [{ id: next++, url: o.url, status: 'complete' }] }; },
    },
    runtime: { lastError: null },
  };
  return made;
}

const ctx = { fromBridge: true, settings: { permissionMode: 'allow_all' }, addToGroup: async () => null, emit: () => {}, confirm: async () => ({ approved: true }) };

test('F9: with the browser in the background, open_tab uses a normal window instead of failing', async () => {
  const made = fakeChrome({ lastFocused: null, all: [{ id: 3, incognito: true }, { id: 7, incognito: false }] });
  try {
    const { executeTool } = await import(TOOLS);
    const r = await executeTool('open_tab', { url: 'https://news.ycombinator.com/' }, ctx);
    assert.match(r.text, /^Opened tab \d+: https:\/\/news\.ycombinator\.com\//);
    assert.deepEqual(made.tabs, [{ url: 'https://news.ycombinator.com/', active: false, windowId: 7 }], 'the first normal, non-private window, in the background');
    assert.equal(made.windows.length, 0);
  } finally { delete globalThis.chrome; }
});

test('F9: the last focused normal window comes first, and with no window at all a new one opens', async () => {
  let made = fakeChrome({ lastFocused: { id: 4, incognito: false }, all: [{ id: 7 }] });
  try {
    const { executeTool } = await import(TOOLS);
    await executeTool('open_tab', { url: 'https://example.com/' }, ctx);
    assert.equal(made.tabs[0].windowId, 4);
    made = fakeChrome({ lastFocused: null, all: [] });
    const r = await executeTool('open_tab', { url: 'https://example.com/' }, ctx);
    assert.match(r.text, /^Opened tab \d+: https:\/\/example\.com\//);
    assert.deepEqual(made.windows, [{ url: 'https://example.com/', focused: false, type: 'normal' }]);
  } finally { delete globalThis.chrome; }
});

test('F9: a bridge list_tabs with none of its tabs open says how to go on', async () => {
  fakeChrome({ lastFocused: null, all: [] });
  try {
    const { executeTool } = await import(TOOLS);
    const r = await executeTool('list_tabs', {}, { ...ctx, taskTabIds: [] });
    assert.equal(r.text, '(none of your tabs is open; open the site with open_tab)');
  } finally { delete globalThis.chrome; }
});
