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
const jarCookies = [
  { name: 'a', value: '1', domain: '.a.example.test', path: '/', httpOnly: true },
  { name: 'b', value: '2', domain: 'b.example.test', path: '/', httpOnly: true },
];
const sets = [];
var fakeElectron = { session: { defaultSession: { cookies: {
  get: async () => jarCookies.slice(), set: async (c) => { sets.push(c); }, remove: async (u, n) => { sets.push({ rm: u + n }); },
} } }, BrowserWindow: { getAllWindows: () => [] } };

async function withHost(manifests, fn) {
  const browser = require('../electron/browser');
  const real = { l: browser.listTabs, u: browser.loadURL };
  const loads = [];
  browser.listTabs = () => ({ activeId: 't-a', tabs: [{ id: 't-a', url: 'https://a.example.test/', title: 'A', active: true }, { id: 't-b', url: 'https://b.example.test/', title: 'B' }] });
  browser.loadURL = async (u) => { loads.push(u); };
  const h = require('../electron/extensionhost');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext32-'));
  const ids = [];
  manifests.forEach((m, i) => {
    const id = String.fromCharCode(97 + i).repeat(32);
    ids.push(id);
    const d = path.join(root, 'extensions', id);
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, 'manifest.json'), JSON.stringify({ manifest_version: 3, name: 'P' + i, version: '1.0.0', background: { service_worker: 'sw.js' }, ...m }));
  });
  try {
    const host = h.createExtensionHost({ dataDir: root });
    await fn(host, ids, loads);
  } finally { browser.listTabs = real.l; browser.loadURL = real.u; fs.rmSync(root, { recursive: true, force: true }); }
}

test('cookies are scoped to permitted hosts', async () => {
  await withHost([{ permissions: ['cookies', 'activeTab'], host_permissions: ['https://a.example.test/*', 'https://*.a.example.test/*'] }], async (host, [id]) => {
    const inv = (a, x) => host.invoke(a, x, { extensionId: id });
    const all = await inv('cookies.getAll', [{}]);
    assert.equal(all.ok, true, JSON.stringify(all));
    assert.deepEqual(all.value.map((c) => c.name), ['a']);
    assert.equal((await inv('cookies.get', [{ url: 'https://b.example.test/', name: 'b' }])).ok, false);
    assert.equal((await inv('cookies.set', [{ url: 'https://b.example.test/', name: 'x', value: '1' }])).ok, false);
    assert.equal((await inv('cookies.remove', [{ url: 'https://b.example.test/', name: 'b' }])).ok, false);
    assert.equal((await inv('cookies.remove', [{ url: 'https://a.example.test/', name: 'a' }])).ok, true);
  });
  await withHost([{ permissions: ['cookies', 'activeTab'] }], async (host, [id]) => {
    const r = await host.invoke('cookies.get', [{ url: 'https://a.example.test/', name: 'a' }], { extensionId: id });
    assert.equal(r.ok, false, 'activeTab does not grant cookies');
  });
  await withHost([{ permissions: ['cookies', '<all_urls>'] }], async (host, [id]) => {
    const r = await host.invoke('cookies.getAll', [{}], { extensionId: id });
    assert.equal(r.value.length, 2);
  });
});

test('storage is per extension and onChanged targets the writer', async () => {
  await withHost([{ permissions: ['storage'] }, { permissions: ['storage'] }], async (host, [a, b]) => {
    const ev = [];
    const orig = host.deliverEvent.bind(host);
    host.deliverEvent = (n, args, o) => { ev.push([n, o]); return orig(n, args, o); };
    await host.invoke('storage.local.set', [{ k: 1 }], { extensionId: a });
    assert.deepEqual((await host.invoke('storage.local.get', [null], { extensionId: b })).value, {});
    assert.deepEqual((await host.invoke('storage.local.get', [null], { extensionId: a })).value, { k: 1 });
    assert.equal(ev.find((e) => e[0] === 'storage.onChanged')[1].extensionId, a);
  });
});

test('legacy shared storage migrates to a sole extension', async () => {
  await withHost([{ permissions: ['storage'] }], async (host, [a]) => {
    host.storage = { local: { old: 1 }, sync: {} };
    assert.deepEqual((await host.invoke('storage.local.get', [null], { extensionId: a })).value, { old: 1 });
  });
});

test('tabs.update(props) targets the active tab; tabs ns needs no permission; fields redacted', async () => {
  await withHost([{ permissions: [], host_permissions: ['https://a.example.test/*'] }, { permissions: ['tabs'] }], async (host, [a, b], loads) => {
    const q = await host.invoke('tabs.query', [{}], { extensionId: a });
    assert.equal(q.ok, true, JSON.stringify(q));
    const ta = q.value.find((t) => t.active), tb = q.value.find((t) => !t.active);
    assert.equal(ta.url, 'https://a.example.test/');
    assert.equal('url' in tb, false);
    assert.equal('title' in tb, false);
    const q2 = await host.invoke('tabs.query', [{}], { extensionId: b });
    assert.equal(q2.value.every((t) => t.url), true);
    const u = await host.invoke('tabs.update', [{ url: 'https://a.example.test/x' }], { extensionId: a });
    assert.equal(u.ok, true, JSON.stringify(u));
    assert.deepEqual(loads, ['https://a.example.test/x']);
    assert.equal((await host.invoke('tabs.get', [tb.id], { extensionId: a })).value.url, undefined);
  });
});
