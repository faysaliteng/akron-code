'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

test('chrome.tabs.remove(id) closes that tab, never the active one; an unknown id closes nothing', async () => {
  const browser = require('../electron/browser');
  const realList = browser.listTabs, realSend = browser.sendTabCommand;
  const sent = [];
  browser.listTabs = () => ({ activeId: 't-a', tabs: [{ id: 't-a', url: 'https://a.example.test/', active: true }, { id: 't-b', url: 'https://b.example.test/' }] });
  browser.sendTabCommand = (c) => { sent.push(c); return { ok: true }; };
  const h = require('../electron/extensionhost');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext30-'));
  const extId = 'abcdefghijklmnopabcdefghijklmnop';
  const extDir = path.join(root, 'extensions', extId);
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'Tabs Probe', version: '1.0.0', permissions: ['tabs'], background: { service_worker: 'sw.js' } }));
  try {
    const host = h.createExtensionHost({ dataDir: root });
    const q = await host.invoke('tabs.query', [{}], { extensionId: extId });
    assert.equal(q.ok, true, JSON.stringify(q));
    const tabs = q.value;
    const second = tabs.find((t) => t.url.startsWith('https://b.'));
    assert.ok(second, JSON.stringify(tabs));
    assert.equal((await host.invoke('tabs.remove', [second.id], { extensionId: extId })).ok, true);
    assert.deepEqual(sent.pop(), { type: 'close', tabId: 't-b' });
    const bad = await host.invoke('tabs.remove', [999], { extensionId: extId });
    assert.equal(bad.ok, false);
    assert.match(bad.message, /No tab/);
    assert.equal(sent.length, 0, 'nothing closed for an unknown id');
  } finally { browser.listTabs = realList; browser.sendTabCommand = realSend; fs.rmSync(root, { recursive: true, force: true }); }
});
