'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');

const origLoad0 = Module._load;
Module._load = function (req, ...r) { return req === 'electron' ? fakeElectron : origLoad0.call(this, req, ...r); };
var fakeElectron = { session: { defaultSession: { cookies: { get: async () => [] } } }, BrowserWindow: { getAllWindows: () => [] } };

async function withHost(n, fn) {
  const browser = require('../electron/browser');
  const real = { l: browser.listTabs, s: browser.sendTabCommand };
  browser.listTabs = () => ({ activeId: 7, tabs: [{ id: 7, url: 'https://a.example.test/', title: 'A', active: true }] });
  browser.sendTabCommand = () => {};
  const h = require('../electron/extensionhost');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext34-'));
  const ids = [];
  for (let i = 0; i < n; i++) {
    const id = String.fromCharCode(97 + i).repeat(32);
    ids.push(id);
    const d = path.join(root, 'extensions', id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'P' + i, version: '1.0.0', background: { service_worker: 'sw.js' }, permissions: ['alarms', 'tabs'] }));
  }
  try { await fn(h.createExtensionHost({ dataDir: root }), ids); }
  finally { browser.listTabs = real.l; browser.sendTabCommand = real.s; fs.rmSync(root, { recursive: true, force: true }); }
}

test('alarms are isolated per extension', async () => {
  await withHost(2, async (host, [a, b]) => {
    const inv = (id, api, args) => host.invoke(api, args, { extensionId: id });
    await inv(a, 'alarms.create', ['refresh', { delayInMinutes: 5 }]);
    await inv(b, 'alarms.create', ['refresh', { delayInMinutes: 9 }]);
    assert.equal((await inv(a, 'alarms.getAll', [])).value.length, 1);
    assert.equal((await inv(a, 'alarms.get', ['refresh'])).value.name, 'refresh');
    await inv(b, 'alarms.clearAll', []);
    assert.equal((await inv(a, 'alarms.getAll', [])).value.length, 1);
    assert.equal((await inv(b, 'alarms.getAll', [])).value.length, 0);
    host.scan();
    host.clearAlarmsFor(a);
    assert.equal(host.alarms.size, 0);
  });
});

test('onAlarm is delivered only to the owner and periodic re-arms for it', async () => {
  await withHost(2, async (host, [a]) => {
    const frames = [];
    host.deliverEvent = (name, args, opts) => frames.push({ name, id: opts && opts.extensionId });
    // `when: now` fires at once (no floor for when); the 0.5-minute period floor then re-arms it for the owner.
    host.armAlarm(a, 'p', { when: Date.now(), periodInMinutes: 0.5 });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(frames.length >= 1 && frames.every((f) => f.name === 'alarms.onAlarm' && f.id === a));
    assert.ok(host.alarms.has(`${a}:p`));
    host.clearAlarmsFor(a);
  });
});

test('tabs.onRemoved is delivered per receiver with removeInfo', async () => {
  await withHost(2, async (host, [a, b]) => {
    const frames = [];
    host.deliverEvent = (name, args, opts) => frames.push({ name, args, id: opts && opts.extensionId });
    await host.invoke('tabs.remove', [7], { extensionId: a });
    const r = frames.filter((f) => f.name === 'tabs.onRemoved');
    assert.deepEqual(r.map((f) => f.id).sort(), [a, b].sort());
    assert.equal(r[0].args.tabId, 7);
    assert.equal(r[0].args.removeInfo.isWindowClosing, false);
  });
});
