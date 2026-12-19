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

function withHost(fn) {
  const h = require('../electron/extensionhost');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ext35-'));
  const realST = global.setTimeout, realCT = global.clearTimeout, realNow = Date.now;
  let now = 1e12; const timers = []; let nid = 0;
  global.setTimeout = (cb, ms) => { const t = { id: ++nid, cb, ms, at: now + ms, unref() {} }; timers.push(t); return t; };
  global.clearTimeout = (t) => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); };
  Date.now = () => now;
  try { fn(h.createExtensionHost({ dataDir: root }), timers, (ms) => { now += ms; }); }
  finally { global.setTimeout = realST; global.clearTimeout = realCT; Date.now = realNow; fs.rmSync(root, { recursive: true, force: true }); }
}

test('tiny delay/period are floored to 0.5 minutes, including re-arm', () => {
  withHost((host, timers, adv) => {
    const frames = []; host.deliverEvent = (n) => frames.push(n);
    host.armAlarm('a'.repeat(32), 'p', { delayInMinutes: 0.0001, periodInMinutes: 0.0001 });
    assert.equal(timers[0].ms, 30000);
    adv(30000); const t = timers.shift(); t.cb();
    assert.equal(frames.length, 1);
    assert.equal(timers[0].ms, 30000);
  });
});

test('huge delay is clamped and re-armed for the remainder', () => {
  withHost((host, timers, adv) => {
    const frames = []; host.deliverEvent = (n) => frames.push(n);
    const id = 'a'.repeat(32);
    host.armAlarm(id, 'h', { delayInMinutes: 60 * 24 * 60 });
    assert.equal(timers[0].ms, 2147483647);
    adv(2147483647); timers.shift().cb();
    assert.equal(frames.length, 0);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].ms, 2147483647); adv(2147483647); timers.shift().cb();
    assert.ok(timers[0].ms > 0 && timers[0].ms < 2147483647); assert.equal(frames.length, 0);
    host.armAlarm(id, 'inf', { delayInMinutes: Infinity });
    assert.equal(timers[timers.length - 1].ms, 60000);
  });
});

test('info.when sets the first delay and scheduledTime; past when fires now', () => {
  withHost((host, timers) => {
    const id = 'a'.repeat(32);
    host.armAlarm(id, 'w', { when: Date.now() + 5000 });
    assert.equal(timers[0].ms, 5000);
    assert.equal(host.alarms.get(`${id}:w`).scheduledTime, Date.now() + 5000);
    host.armAlarm(id, 'past', { when: Date.now() - 9999 });
    assert.equal(timers[timers.length - 1].ms, 0);
    host.armAlarm(id, 'nan', { when: NaN });
    assert.equal(timers[timers.length - 1].ms, 60000);
  });
});
