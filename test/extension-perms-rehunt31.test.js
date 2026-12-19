'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

async function withHost(manifestExtra, fn) {
  const browser = require('../electron/browser');
  const real = { l: browser.listTabs, s: browser.sendTabCommand, j: browser.executeJS, c: browser.screenshot, u: browser.loadURL };
  const calls = { js: [], cmds: [], shots: 0, loads: [] };
  browser.listTabs = () => ({ activeId: 't-a', tabs: [{ id: 't-a', url: 'https://a.example.test/', active: true }, { id: 't-b', url: 'https://b.example.test/' }] });
  browser.sendTabCommand = (c) => { calls.cmds.push(c); return { ok: true }; };
  browser.executeJS = async (code) => { calls.js.push(code); return { ok: true, result: 1 }; };
  browser.screenshot = async () => { calls.shots++; return { ok: true, dataUrl: 'data:image/png;base64,AA' }; };
  browser.loadURL = async (u) => { calls.loads.push(u); };
  const h = require('../electron/extensionhost');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext31-'));
  const extId = 'abcdefghijklmnopabcdefghijklmnop';
  const extDir = path.join(root, 'extensions', extId);
  fs.mkdirSync(extDir, { recursive: true });
  fs.writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'P', version: '1.0.0', background: { service_worker: 'sw.js' }, ...manifestExtra }));
  try {
    const host = h.createExtensionHost({ dataDir: root });
    const inv = (api, args) => host.invoke(api, args, { extensionId: extId });
    const q = await inv('tabs.query', [{}]);
    const ids = q.value.map((t) => t.id);
    await fn(inv, calls, ids);
  } finally { browser.listTabs = real.l; browser.sendTabCommand = real.s; browser.executeJS = real.j; browser.screenshot = real.c; browser.loadURL = real.u; fs.rmSync(root, { recursive: true, force: true }); }
}

test('executeScript / capture refuse without host permission', async () => {
  await withHost({ permissions: ['tabs', 'scripting'] }, async (inv, calls, ids) => {
    const r = await inv('scripting.executeScript', [{ target: { tabId: ids[0] }, func: '() => 1' }]);
    assert.equal(r.ok, false);
    const r2 = await inv('tabs.executeScript', [ids[0], { code: '1' }]);
    assert.equal(r2.ok, false);
    assert.equal((await inv('tabs.captureVisibleTab', [])).ok, false);
    assert.equal(calls.js.length, 0);
    assert.equal(calls.shots, 0);
  });
});

test('executeScript honours target tab, func+args, host match; refuses inactive tab', async () => {
  await withHost({ permissions: ['tabs','scripting'], host_permissions: ['https://*.example.test/*'] }, async (inv, calls, ids) => {
    const ok = await inv('scripting.executeScript', [{ target: { tabId: ids[0] }, func: '(a) => a + 1', args: [2] }]);
    assert.equal(ok.ok, true, JSON.stringify(ok));
    assert.equal(calls.js[0], '((a) => a + 1)(...[2])');
    assert.equal((await inv('scripting.executeScript', [{ target: { tabId: ids[1] }, func: '() => 1' }])).ok, false, 'inactive tab refused');
    assert.equal((await inv('scripting.executeScript', [{ target: { tabId: 999 }, func: '() => 1' }])).ok, false);
    assert.equal((await inv('scripting.executeScript', [{ target: { tabId: ids[0] }, func: 5 }])).ok, false, 'non-string func refused');
    assert.equal((await inv('tabs.captureVisibleTab', [])).ok, true);
    assert.equal(calls.js.length, 1);
  });
});

test('activeTab grants only the active tab; <all_urls> grants all', async () => {
  await withHost({ permissions: ['tabs','activeTab'] }, async (inv, calls, ids) => {
    assert.equal((await inv('tabs.executeScript', [ids[0], { code: '1' }])).ok, true);
    assert.equal((await inv('tabs.executeScript', [ids[1], { code: '1' }])).ok, false);
  });
  await withHost({ permissions: ['tabs'], host_permissions: ['<all_urls>'] }, async (inv) => {
    assert.equal((await inv('tabs.captureVisibleTab', [])).ok, true);
  });
});

test('tabs.update resolves id; unknown throws; inactive navigation refused; active switches', async () => {
  await withHost({ permissions: ['tabs'] }, async (inv, calls, ids) => {
    assert.equal((await inv('tabs.update', [999, { url: 'https://x.test/' }])).ok, false);
    assert.equal((await inv('tabs.update', [ids[1], { url: 'https://x.test/' }])).ok, false);
    assert.equal(calls.loads.length, 0);
    assert.equal((await inv('tabs.update', [ids[1], { active: true }])).ok, true);
    assert.deepEqual(calls.cmds.pop(), { type: 'switch', tabId: 't-b' });
    assert.equal((await inv('tabs.update', [ids[0], { url: 'https://x.test/' }])).ok, true);
    assert.deepEqual(calls.loads, ['https://x.test/']);
  });
});

test('tabs.sendMessage validates tab id', async () => {
  await withHost({ permissions: ['tabs'] }, async (inv, calls, ids) => {
    assert.equal((await inv('tabs.sendMessage', [999, { a: 1 }])).ok, false);
    assert.equal((await inv('tabs.sendMessage', [ids[0], { a: 1 }])).ok, true);
  });
});
