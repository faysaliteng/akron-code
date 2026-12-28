'use strict';
require('./helpers/seal-home');
// The background script of a Chrome extension where the web view loads no extensions itself (the Rust version): it runs
// in a page of its own, and the extension's window speaks with it. Here with the real host and the real page script.
const { test } = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { EventEmitter } = require('events');
const X = require('../electron/extensionhost');

const ID = 'abcdefghijklmnopabcdefghijklmnop';
const SCRIPT = fs.readFileSync(path.join(__dirname, '..', 'electron', 'extension-preload.js'), 'utf8');

function setup(manifest = {}, files = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ext-bg-')); const dir = path.join(dataDir, 'extensions', ID); fs.mkdirSync(dir, { recursive: true });
  const all = { manifest_version: 3, name: 'Made up', version: '1.0', permissions: ['storage'], ...manifest };
  for (const [n, body] of Object.entries({ 'manifest.json': JSON.stringify(all), ...files })) { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), body); }
  const host = X.createExtensionHost({ dataDir }); host.scan();
  const handlers = new Map(); const ons = new Map();
  X.registerIpc({ handle: (c, f) => handlers.set(c, f), on: (c, f) => ons.set(c, f) }, host);
  let last = 0;
  /** A page of the extension: the page script in a world of its own, joined to the host as a window is. */
  const page = (more = []) => {
    const wc = Object.assign(new EventEmitter(), { id: (last += 1), gone: false, isDestroyed: () => wc.gone, getURL: () => `helio-extension://${ID}/x.html` });
    const heard = new Map(); wc.send = (c, m) => { const v = structuredClone(m); setImmediate(() => { for (const f of heard.get(c) || []) f({}, v); }); };
    host.bindSender(wc, ID); host.attachSink(wc);
    const ipcRenderer = { invoke: async (c, ...a) => handlers.get(c)({ sender: wc }, ...structuredClone(a)), send: (c, ...a) => { ons.get(c)({ sender: wc }, ...structuredClone(a)); }, on: (c, f) => { heard.set(c, [...(heard.get(c) || []), f]); } };
    const info = host.installed(ID); const along = Buffer.from(JSON.stringify({ namespaces: info.namespaces, manifest: info.manifest, messages: host.messagesOf(ID, info.manifest) })).toString('base64');
    const window = new EventEmitter(); window.addEventListener = window.on;
    const g = vm.createContext({ console, setTimeout, clearTimeout, atob, TextDecoder, Uint8Array, URL, navigator: { language: 'de' }, location: new URL(`helio-extension://${ID}/x.html`), window });
    const contextBridge = { exposeInMainWorld: (k, v) => { g[k] = v; } };
    vm.runInContext(`(function(require,process){${SCRIPT}\n})`, g)((n) => { assert.strictEqual(n, 'electron'); return { ipcRenderer, contextBridge, webFrame: {} }; }, { argv: [`--helio-extension-id=${ID}`, `--helio-descriptor=${along}`, ...more] });
    return { chrome: g.chrome, g, wc, close: () => { wc.gone = true; wc.emit('destroyed'); } };
  };
  return { host, page, end: () => fs.rmSync(dataDir, { recursive: true, force: true }) };
}
const soon = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test('the page for the background has its scripts in order, and only that', () => {
  const { host, end } = setup({ background: { service_worker: 'js/worker.js', type: 'module' } });
  try {
    const m = host.installed(ID).manifest; assert.strictEqual(X.backgroundPath(m), '_generated_background_page.html');
    const r = host.servePage(`helio-extension://${ID}/${X.backgroundPath(m)}`); assert.strictEqual(r.ok, true, r.error);
    assert.match(r.body, /<script src="\/js\/worker\.js" type="module"><\/script><\/body>/); assert.match(r.mime, /html/);
    assert.deepStrictEqual([X.backgroundPath({ background: { page: 'bg.html' } }), X.backgroundPath({ background: { scripts: ['a.js', 'b.js'] } }), X.backgroundPath({}), X.backgroundPath({ background: { scripts: ['../../x.js'] } })], ['bg.html', '_generated_background_page.html', '', '']);
  } finally { end(); }
});

test('chrome is there before the first script runs, with storage areas and words that answer at once', async () => {
  const { page, end } = setup({ default_locale: 'de' }, { '_locales/de/messages.json': JSON.stringify({ hi: { message: 'Hallo $WHO$', placeholders: { who: { content: '$1' } } } }) });
  try {
    const a = page(); const { chrome } = a;
    assert.strictEqual(chrome.runtime.id, ID); assert.strictEqual(chrome.i18n.getMessage('hi', 'Welt'), 'Hallo Welt'); assert.strictEqual(chrome.i18n.getMessage('no'), '');
    const seen = []; chrome.storage.onChanged.addListener((c, area) => seen.push([area, c.k.newValue])); chrome.storage.local.onChanged.addListener((c) => seen.push(['own', c.k.newValue])); chrome.storage.sync.onChanged.addListener(() => seen.push(['wrong']));
    await chrome.storage.local.set({ k: 5 }); assert.strictEqual((await chrome.storage.local.get('k')).k, 5);
    assert.strictEqual(await new Promise((r) => { chrome.storage.local.get(['k'], (v) => r(v.k)); }), 5); await soon();
    assert.deepStrictEqual(seen, [['local', 5], ['own', 5]]);
  } finally { end(); }
});

test('a message goes to the other page and its answer comes back; without a listener it ends with nothing', async () => {
  const { page, end } = setup();
  try {
    const front = page(); const lone = await front.chrome.runtime.sendMessage({ n: 0 }).then(() => 'answered', (e) => e.message); assert.match(lone, /Receiving end does not exist/);
    assert.match(await new Promise((r) => { front.chrome.runtime.sendMessage({}, () => r(front.chrome.runtime.lastError.message)); }), /Receiving end/); assert.strictEqual(front.chrome.runtime.lastError, undefined);
    const back = page(['--helio-background=1']); assert.strictEqual(typeof back.g.importScripts, 'function');
    assert.strictEqual(await front.chrome.runtime.sendMessage({ n: 1 }), null);
    let own = 0; front.chrome.runtime.onMessage.addListener(() => { own += 1; });
    back.chrome.runtime.onMessage.addListener((m, sender, answer) => { if (m.n === 2) { setTimeout(() => answer({ got: m.n, from: sender.id }), 10); return true; } if (m.n === 3) return Promise.resolve('three'); return undefined; });
    assert.deepStrictEqual(structuredClone(await front.chrome.runtime.sendMessage({ n: 2 })), { got: 2, from: ID });
    assert.strictEqual(await front.chrome.runtime.sendMessage(ID, { n: 3 }), 'three'); assert.strictEqual(own, 0, 'nobody hears himself');
    back.chrome.runtime.onMessage.addListener(() => true); const open = front.chrome.runtime.sendMessage({ n: 4 }); await soon(); back.close(); assert.strictEqual(await open, null, 'the page that promised an answer is gone');
  } finally { end(); }
});

test('a port has two ends, and closing one ends the other', async () => {
  const { page, host, end } = setup();
  try {
    const front = page(); const back = page(); const third = page(); const log = [];
    back.chrome.runtime.onConnect.addListener((p) => { log.push(p.name); p.onMessage.addListener((m) => { log.push(m); p.postMessage(`${m}!`); }); p.onDisconnect.addListener(() => log.push('over')); });
    const port = front.chrome.runtime.connect({ name: 'line' }); port.onMessage.addListener((m) => log.push(`front ${m}`)); port.postMessage('a'); await soon(60);
    assert.deepStrictEqual(log, ['line', 'a', 'front a!']);
    assert.strictEqual(host.portToContext([...host.ports.keys()][0], 'x', { senderId: third.wc.id }).ok, false, 'a third page cannot write into it');
    port.disconnect(); await soon(); assert.deepStrictEqual(log.slice(3), ['over']); assert.strictEqual(host.ports.size, 0);
    let gone = 0; const again = front.chrome.runtime.connect({ name: 'two' }); again.onDisconnect.addListener(() => { gone += 1; }); again.postMessage('b'); await soon(60); back.close(); await soon(); assert.strictEqual(gone, 1);
  } finally { end(); }
});
