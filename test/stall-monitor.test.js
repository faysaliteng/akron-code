'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 70 (owner, 2 Dec 22:45: the Windows app freezes about every minute). Measure, do not
// guess: stalls over 200 ms are logged with the IPC channel or timer that was running.
// Temp AUTOBOT_HOME: nothing reaches the real ~/.autobot/logs.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-stall-'));
process.env.AUTOBOT_HOME = path.join(base, 'home');
const sm = require('../electron/stall-monitor');
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const busy = (ms) => { const end = Date.now() + ms; while (Date.now() < end) { /* block the loop */ } };

test('a slow callback is measured and named; a fast one is not', () => {
  const before = sm.summary().length;
  sm._timed('ipc:projects:list', () => busy(130), 100)();
  sm._timed('timer:fast.js:1', () => 1, 100)();
  const s = sm.summary();
  assert.ok(s.some((x) => x.key === 'slow-ipc:projects:list'), JSON.stringify(s));
  assert.ok(!s.some((x) => x.key.includes('fast.js')));
  assert.ok(s.length > before);
});

test('start(): IPC handlers and timers are wrapped; the probe reports a stall with what ran', async () => {
  const ipc = new EventEmitter();
  const handlers = {};
  ipc.handle = (ch, fn) => { handlers[ch] = fn; };
  const origSetInterval = global.setInterval;
  try {
    assert.strictEqual(sm.start({ ipcMain: ipc, intervalMs: 50, thresholdMs: 120, slowMs: 100 }), true);
    assert.strictEqual(sm.start({ ipcMain: ipc }), false, 'starts once');
    ipc.handle('demo:heavy', () => { busy(160); return 1; });
    assert.strictEqual(handlers['demo:heavy'](), 1, 'the handler still returns its value');
    const iv = setInterval(() => busy(150), 30);
    await new Promise((r) => setTimeout(r, 400));
    clearInterval(iv);
    // the window's long tasks arrive over IPC
    ipc.emit('perf:report', {}, { kind: 'longtask', ms: 450, where: 'App.jsx' });
    const keys = sm.summary().map((x) => x.key);
    assert.ok(keys.includes('slow-ipc:demo:heavy'), keys.join(', '));
    assert.ok(keys.some((k) => /^slow-timer:stall-monitor\.test\.js:\d+$/.test(k)), 'the timer is named by where it was set up: ' + keys.join(', '));
    assert.ok(keys.some((k) => k.startsWith('main-stall:')), 'the probe saw the loop stall');
    assert.ok(keys.includes('window-stall:App.jsx'));
    const log = fs.readFileSync(path.join(process.env.AUTOBOT_HOME, 'logs', 'debug.jsonl'), 'utf8');
    assert.match(log, /"category":"perf"/);
  } finally { global.setInterval = origSetInterval; }
});

test('wired: main starts it before the IPC is registered; the window starts before React', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const main = read('electron', 'main.js');
  assert.ok(main.indexOf("require('./stall-monitor').start({ ipcMain })") > 0);
  assert.ok(main.indexOf("require('./stall-monitor').start({ ipcMain })") < main.indexOf('registerFeaturesIpc('), 'before the handlers');
  assert.match(read('electron', 'preload.js'), /perfReport: \(r\) => ipcRenderer\.send\('perf:report', r\)/);
  const entry = read('src', 'main.jsx');
  assert.ok(entry.indexOf('startStallMonitor(') < entry.indexOf("import App from './App.jsx'") || entry.indexOf('startStallMonitor(') < entry.indexOf('createRoot('), 'before React renders');
  const win = read('src', 'utils', 'stallMonitor.js');
  assert.match(win, /obs\.observe\(\{ type: 'longtask', buffered: true \}\)/);
});

test('a slow one-shot timer is named by where it was set up (start-up work)', async () => {
  // start() already ran in the test above and patched setTimeout.
  await new Promise((resolve) => { setTimeout(() => { busy(140); resolve(); }, 0); });
  const keys = sm.summary().map((x) => x.key);
  const line = fs.readFileSync(__filename, 'utf8').split('\n').findIndex((l) => l.includes('busy(140); resolve();')) + 1;
  assert.ok(keys.includes(`slow-timer:stall-monitor.test.js:${line}`), keys.join(', '));
});
