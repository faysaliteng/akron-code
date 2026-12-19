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

async function withHost(manifests, fn, pre) {
  const browser = require('../electron/browser');
  const real = { l: browser.listTabs, u: browser.loadURL };
  browser.listTabs = () => ({ activeId: 't-a', tabs: [{ id: 't-a', url: 'https://a.example.test/', title: 'A', active: true }] });
  browser.loadURL = async () => {};
  const h = require('../electron/extensionhost');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext33-'));
  const ids = [];
  manifests.forEach((m, i) => {
    const id = String.fromCharCode(97 + i).repeat(32);
    ids.push(id);
    const d = path.join(root, 'extensions', id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'P' + i, version: '1.0.0', background: { service_worker: 'sw.js' }, ...m }));
  });
  if (pre) pre(root);
  try { await fn(h.createExtensionHost({ dataDir: root }), ids, root); }
  finally { browser.listTabs = real.l; browser.loadURL = real.u; fs.rmSync(root, { recursive: true, force: true }); }
}

test('tab events are redacted per receiving extension', async () => {
  await withHost([{ permissions: [] }, { permissions: ['tabs'] }], async (host, [a, b]) => {
    const frames = [];
    host.deliverEvent = (name, args, opts) => frames.push({ name, args: [].concat(args), id: opts && opts.extensionId });
    const u = await host.invoke('tabs.update', [{ url: 'https://a.example.test/x' }], { extensionId: b });
    assert.equal(u.ok, true, JSON.stringify(u));
    await host.invoke('tabs.create', [{ url: 'https://a.example.test/' }], { extensionId: b });
    assert.ok(frames.length, 'frames ' + [...host.extensions.keys()]);
    const upd = (id) => frames.find((f) => f.name === 'tabs.onUpdated' && f.id === id);
    const cre = (id) => frames.find((f) => f.name === 'tabs.onCreated' && f.id === id);
    assert.equal(upd(a).args[0].tab.url, undefined);
    assert.equal(upd(a).args[0].changeInfo.url, undefined);
    assert.equal(cre(a).args[0].tab.title, undefined);
    assert.ok(upd(b).args[0].changeInfo.url);
    assert.ok(cre(b).args[0].tab.url);
  });
});

test('storage.session is memory-only and managed is read-only', async () => {
  await withHost([{ permissions: ['storage'] }], async (host, [id], root) => {
    const inv = (a, x) => host.invoke(a, x, { extensionId: id });
    assert.equal((await inv('storage.session.set', [{ k: 1 }])).ok, true);
    assert.equal((await inv('storage.local.set', [{ l: 2 }])).ok, true);
    assert.deepEqual((await inv('storage.session.get', [null])).value, { k: 1 });
    const disk = JSON.parse(fs.readFileSync(path.join(root, 'extension-storage.json'), 'utf8'));
    assert.equal(JSON.stringify(disk).includes('"k"'), false);
    assert.equal(disk[id].local.l, 2);
    for (const op of ['set', 'remove', 'clear']) {
      const r = await inv('storage.managed.' + op, [{ x: 1 }]);
      assert.equal(r.ok, false);
      assert.match(JSON.stringify(r), /read-only/);
    }
  });
});

test('legacy bag migrates even after an empty bag was created', async () => {
  await withHost([{ permissions: ['storage'] }], async (host, [id], root) => {
    const inv = (a, x) => host.invoke(a, x, { extensionId: id });
    assert.deepEqual((await inv('storage.local.get', [null])).value, { old: 1 });
    assert.equal(host.storage.local, undefined);
    const disk = JSON.parse(fs.readFileSync(path.join(root, 'extension-storage.json'), 'utf8'));
    assert.equal(disk.local, undefined);
  }, (root) => fs.writeFileSync(path.join(root, 'extension-storage.json'), JSON.stringify({ local: { old: 1 }, ['a'.repeat(32)]: { local: {}, sync: {}, session: {}, managed: {} } })));
});
