#!/usr/bin/env node
'use strict';
// Chrome extensions on a running test build, unseen: their window, their background script (which runs in a page that nobody
// sees, docs/RUST-PORT.md) and what the two say to each other. Made-up extensions in the sealed home.
//   node scripts/tauri/extension-proof.js <program> [--show]
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { launch, shown, sleep } = require('./drive');

const NEW = 'abcdefghijklmnopabcdefghijklmnop'; const OLD = 'ponmlkjihgfedcbaponmlkjihgfedcba';
const PAGE = '<!doctype html><title>Made up</title><h1 id="h">page</h1><script src="page.js"></script>';
const files = {
  [NEW]: {
    'manifest.json': JSON.stringify({ manifest_version: 3, name: 'Made up, new', version: '1.0', permissions: ['storage', 'alarms'], background: { service_worker: 'js/worker.js' }, action: { default_popup: 'popup.html' } }),
    'js/worker.js': `importScripts('/js/part.js');
      chrome.runtime.onInstalled.addListener((d) => { chrome.storage.local.set({ installed: d.reason }); });
      chrome.runtime.onMessage.addListener((m, s, answer) => { if (m.ask) { setTimeout(() => answer({ got: m.ask, part: self.part, from: s.id === chrome.runtime.id }), 20); return true; } });
      chrome.runtime.onConnect.addListener((p) => p.onMessage.addListener((m) => p.postMessage(p.name + ' ' + m)));`,
    'js/part.js': "self.part = 'a part';", 'popup.html': PAGE, 'page.js': '',
  },
  [OLD]: {
    'manifest.json': JSON.stringify({ manifest_version: 2, name: 'Made up, old', version: '1.0', permissions: ['storage'], background: { scripts: ['a.js', 'b.js'] }, browser_action: { default_popup: 'popup.html' } }),
    'a.js': 'window.counter = 1;', 'b.js': 'window.counter += 1; window.more = (n) => { window.counter += n; return window.counter; };', 'popup.html': PAGE, 'page.js': '',
  },
};

async function main(bin) {
  let bad = 0; const show = shown();
  const app = await launch({ bin, unseen: !show && process.platform !== 'linux', env: show ? { AKRON_DRIVE_HOLD: '1' } : {}, onLog: process.env.AKRON_LOG ? (t) => process.stderr.write(t) : null });
  const check = async (name, fn) => { const t = Date.now(); try { const note = await fn(); console.log(`ok   ${name} (${Date.now() - t} ms)${note ? ` ${note}` : ''}`); } catch (e) { bad += 1; console.log(`FAIL ${name} (${Date.now() - t} ms) ${String(e.message || e).split('\n').slice(0, 6).join('\n     ')}`); } };
  /** Code in the extension's own page; `where` names its window by a piece of its address. */
  const inside = (where, js) => app.node(`const w = electron.BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().includes(${JSON.stringify(where)})); if (!w) throw new Error('no window ' + ${JSON.stringify(where)} + ': ' + electron.BrowserWindow.getAllWindows().map((x) => x.webContents.getURL()).join(' ')); return w.webContents.executeJavaScript(${JSON.stringify(js)});`);
  const open = async (id) => { const r = await app.page(`window.autobot.extensionOpen({ extensionId: '${id}' })`, { ms: 40000 }); assert.strictEqual(r.ok, true, JSON.stringify(r)); return r; };
  const windows = (id) => app.node(`return electron.BrowserWindow.getAllWindows().map((w) => ({ url: w.webContents.getURL(), shown: w.isVisible() })).filter((w) => w.url.includes('${id}'));`);
  try {
    await app.until("document.querySelector('#root') && document.querySelector('#root').children.length > 0", { ms: 40000 });
    const home = await app.node('return process.env.AUTOBOT_HOME;');
    for (const [id, all] of Object.entries(files)) for (const [n, text] of Object.entries(all)) { const f = path.join(home, 'extensions', id, n); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); }

    await check('an extension\'s window opens, and its background runs in a page nobody sees', async () => {
      const r = await open(NEW); assert.strictEqual(r.native, false); const all = await windows(NEW); assert.strictEqual(all.length, 2, JSON.stringify(all));
      assert.strictEqual(all.find((w) => /_generated_background/.test(w.url)).shown, false); assert.strictEqual(await inside(`${NEW}/popup.html`, "document.querySelector('#h').textContent"), 'page');
    });
    await check('the window asks its service worker and gets its answer, with what importScripts brought', async () => {
      assert.deepStrictEqual(await inside(`${NEW}/popup.html`, "chrome.runtime.sendMessage({ ask: 'x' })"), { got: 'x', part: 'a part', from: true });
    });
    await check('a line between the two is held, both ways', async () => {
      assert.strictEqual(await inside(`${NEW}/popup.html`, "new Promise((r) => { const p = chrome.runtime.connect({ name: 'line' }); p.onMessage.addListener((m) => { p.disconnect(); r(m); }); p.postMessage('one'); })"), 'line one');
    });
    await check('onInstalled is said to the worker, and storage is one for both', async () => {
      let v = null; for (let i = 0; i < 30 && !(v && v.installed); i += 1) { await sleep(100); v = await inside(`${NEW}/popup.html`, "chrome.storage.local.get('installed')"); } assert.deepStrictEqual(v, { installed: 'install' });
    });
    await check('the background goes with the last window', async () => {
      await app.node(`for (const w of electron.BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('${NEW}/popup')) w.destroy(); return true;`);
      let left = []; for (let i = 0; i < 30; i += 1) { await sleep(100); left = await windows(NEW); if (!left.length) break; } assert.deepStrictEqual(left, []);
    });
    await check('a page nobody sees that opens a window does not end the app', async () => {
      const before = (await windows('')).length; await open(NEW);
      await inside(`${NEW}/_generated_background`, "window.open('https://example.invalid/'); window.open('popup.html'); 1"); await sleep(500);
      assert.strictEqual((await windows('')).length, before + 2, 'the window and its background, nothing else');
      await app.node(`for (const w of electron.BrowserWindow.getAllWindows()) if (w.webContents.getURL().includes('${NEW}/popup')) w.destroy(); return true;`);
    });
    await check('getBackgroundPage gives the window of the background itself (manifest 2)', async () => {
      await open(OLD);
      const v = await inside(`${OLD}/popup.html`, "(() => { const b = chrome.extension.getBackgroundPage(); if (!b) return String(b); const n = b.more(3); let s = 0; chrome.runtime.getBackgroundPage && chrome.runtime.getBackgroundPage((x) => { s = x === b; }); return [n, b.counter, b !== window]; })()");
      assert.deepStrictEqual(v, [5, 5, true]); assert.strictEqual(await inside(`${OLD}/_generated_background`, 'window.counter'), 5, 'it is the page itself, not a copy');
    });
  } finally {
    if (!(await app.quit())) { bad += 1; console.log('FAIL it did not quit by itself'); }
    const lines = app.log().split('\n').filter((l) => /\[tauri-bridge\]|panicked|\[page\]/.test(l) && !/not entered/.test(l)); if (lines.length) console.log(`the app said:\n     ${[...new Set(lines)].slice(0, 12).join('\n     ')}`);
  }
  console.log(bad ? `${bad} failed` : 'all well');
  return bad;
}
main(path.resolve(process.argv[2])).then((n) => process.exit(n ? 1 : 0), (e) => { console.error(e); process.exit(1); });
