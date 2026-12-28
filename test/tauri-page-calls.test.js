'use strict';
require('./helpers/seal-home');
// Every call of the page gets its own answer, however many wait at once (src-tauri/bridge/renderer-electron.js).
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');

const FILE = path.join(__dirname, '..', 'src-tauri', 'bridge', 'renderer-electron.js');
const codec = require('../src-tauri/bridge/codec');

/** The page's side of Tauri (tauri 2.13.1, scripts/core.js), with random numbers that are always the same. */
function page(t, { counted = true } = {}) {
  const callbacks = new Map(); const asked = [];
  const register = (fn) => { callbacks.set(7, fn); return 7; };
  const internals = {
    ipc: (m) => asked.push(m),
    invoke: (cmd, payload) => new Promise((resolve, reject) => internals.ipc({ cmd, payload, callback: register(resolve), error: register(reject) })),
    ...(counted ? { callbacks } : {}),
  };
  const was = global.window; global.window = { __TAURI_INTERNALS__: internals };
  delete require.cache[require.resolve(FILE)];
  t.after(() => { global.window = was; delete require.cache[require.resolve(FILE)]; });
  return { asked, callbacks, ipc: require(FILE).ipcRenderer };
}

test('answers that come back in any order reach the caller that asked', async (t) => {
  const p = page(t); const all = [];
  for (let i = 0; i < 500; i += 1) all.push(p.ipc.invoke('a', i));
  assert.strictEqual(new Set(p.asked.flatMap((m) => [m.callback, m.error])).size, 1000, 'every number once');
  assert.deepStrictEqual(p.asked.map((m) => m.payload.n), Array.from({ length: 500 }, (_, i) => i + 1), 'in order');
  for (const m of [...p.asked].reverse()) p.callbacks.get(m.callback)(codec.encode(codec.decode(m.payload.args)[0]));
  assert.deepStrictEqual(await Promise.all(all), Array.from({ length: 500 }, (_, i) => i));
  assert.strictEqual(p.callbacks.size, 0, 'nothing is left behind');
});

test('an error is told, a number that Tauri has taken is left alone', async (t) => {
  const p = page(t); const theirs = () => {}; for (const n of [1, 2, 4]) p.callbacks.set(n, theirs);
  const one = p.ipc.invoke('b'); const m = p.asked[0];
  assert.deepStrictEqual([m.callback, m.error], [3, 5]);
  p.callbacks.get(m.error)('not today');
  await assert.rejects(one, /remote method 'b': Error: not today/);
  assert.deepStrictEqual([...p.callbacks.values()], [theirs, theirs, theirs]);
});

test('without the list of waiting calls Tauri does it itself', async (t) => {
  const p = page(t, { counted: false }); p.ipc.invoke('c').catch(() => {});
  assert.deepStrictEqual([p.asked.length, p.asked[0].callback], [1, 7]);
});
