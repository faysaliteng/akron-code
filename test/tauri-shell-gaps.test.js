'use strict';
require('./helpers/seal-home');
// Small things that WebKit and WebView2 do not give by themselves: requestIdleCallback.
const { test } = require('node:test');
const assert = require('assert');
const { install } = require('../src-tauri/bridge/idle.js');

const world = () => ({ setTimeout, clearTimeout, performance });
test('requestIdleCallback comes with time left, and a busy page puts it off until the timeout', async () => {
  const w = world(); install(w);
  const d = await new Promise((r) => { w.requestIdleCallback(r); }); assert.strictEqual(d.didTimeout, false); assert.ok(d.timeRemaining() > 20 && d.timeRemaining() <= 50);
  const t0 = Date.now(); const late = new Promise((r) => { w.requestIdleCallback(r, { timeout: 40 }); }); while (Date.now() - t0 < 60); const b = await late; assert.strictEqual(b.didTimeout, true); assert.strictEqual(b.timeRemaining(), 0);
  let ran = false; w.cancelIdleCallback(w.requestIdleCallback(() => { ran = true; })); await new Promise((r) => setTimeout(r, 20)); assert.strictEqual(ran, false);
  const own = () => 7; const has = { requestIdleCallback: own }; install(has); assert.strictEqual(has.requestIdleCallback, own, 'a browser that has one keeps it');
});
