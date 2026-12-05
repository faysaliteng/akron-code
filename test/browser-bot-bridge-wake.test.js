'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 F14 (5 Dec 2026): after the test copy of Akron restarted, the Browser Bot stayed unlinked until a
// Brave tab woke its service worker: the link retried with setTimeout, and the browser suspends an idle
// worker after 30 s, timer and all. A request for the Browser Bot in that window falls back to Akron's own
// browser (what the owner saw). An alarm (which wakes a suspended worker) now looks again every 30 s.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const BOT = path.join(__dirname, '..', 'resources', 'akron-browser-bot');

test('F14: poke() tries again at once after a failed look, and does nothing while linked', async () => {
  const { createBridgeLink } = await import(pathToFileURL(path.join(BOT, 'shared', 'bridge.js')).href);
  let up = false; let probes = 0; let sockets = 0; const timers = [];
  const link = createBridgeLink({
    probeReachable: async () => { probes++; return up; },
    createSocket: () => { sockets++; return { readyState: 1, close() {}, send() {} }; },
    onMessage: () => {},
    setTimer: (fn) => { timers.push(fn); return timers.length; },
    clearTimer: () => {},
  });
  link.setEnabled(true);
  await new Promise((r) => setImmediate(r));
  assert.equal(probes, 1); assert.equal(sockets, 0); assert.equal(link.isOpen(), false);
  up = true; // Akron is back; the retry timer died with the worker
  link.poke();
  await new Promise((r) => setImmediate(r));
  assert.equal(sockets, 1, 'linked on the poke');
  assert.equal(link.isOpen(), true);
  link.poke();
  await new Promise((r) => setImmediate(r));
  assert.equal(probes, 2, 'no new look while linked');
  link.setEnabled(false);
  link.poke();
  await new Promise((r) => setImmediate(r));
  assert.equal(probes, 2, 'and none while switched off');
});

test('F14 (source): the worker keeps a 30 s alarm while the bridge is on, and the alarm pokes the link', () => {
  const sw = fs.readFileSync(path.join(BOT, 'background', 'service-worker.js'), 'utf8');
  assert.ok(sw.includes('const BRIDGE_ALARM = "autobot_bridge_link";'));
  assert.ok(sw.includes('if (on) chrome.alarms.create(BRIDGE_ALARM, { periodInMinutes: 0.5 });'));
  assert.ok(sw.includes('else chrome.alarms.clear(BRIDGE_ALARM).catch(() => {});'));
  assert.match(sw, /if \(alarm\.name === BRIDGE_ALARM\) \{\n\s*if \(!bridgeLink\.isOpen\(\)\) bridgeLink\.poke\(\);/);
  const man = JSON.parse(fs.readFileSync(path.join(BOT, 'manifest.json'), 'utf8'));
  assert.ok(man.permissions.includes('alarms'));
  const [a, b, c] = man.version.split('.').map(Number);
  assert.ok(a > 1 || b > 6 || c >= 16, 'a new version, so installed copies hot-reload (extbridge compares versions)');
});
