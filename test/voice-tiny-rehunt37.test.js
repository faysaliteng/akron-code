require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const tiny = require('../electron/akron-tiny');

test('voice.js: start guarded against double start and late stream', () => {
  const s = fs.readFileSync(path.join(__dirname, '../src/voice.js'), 'utf8');
  assert.match(s, /startingRef/);
  assert.match(s, /state !== 'idle' \|\| startingRef\.current/);
  assert.match(s, /token !== tokenRef\.current/);
  assert.match(s, /getTracks\(\)\.forEach\(\(t\) => t\.stop\(\)\)[\s\S]{0,40}return;\s*\}\s*cleanupAudio\(\);\s*streamRef\.current = stream/);
  assert.match(s, /finally \{\s*startingRef\.current = false/);
  assert.match(s, /tokenRef\.current\+\+; cleanupAudio\(\)/);
  require('esbuild').transformSync(s, { loader: 'jsx' });
});

test('tiny: two consecutive timeouts back off 60 s, success resets, signal aborted', async () => {
  // tiny.complete's timeout timer is .unref()'d (akron-tiny.js) so a hung request never keeps the
  // app alive. The `hang` call never settles, so that unref'd timer is the only pending work; a
  // ref'd keep-alive stops node exiting before it fires and cancelling the test under the suite.
  const keepAlive = setInterval(() => {}, 1000);
  try {
  tiny._resetBackoff();
  let sig;
  const hang = (m, p, b, o) => { sig = o && o.signal; return new Promise(() => {}); };
  await assert.rejects(tiny.complete({ call: hang, timeoutMs: 20 }), { timeout: true });
  assert.ok(sig && sig.aborted, 'request aborted on timeout');
  assert.strictEqual(tiny.status().pausedUntil, 0, 'one timeout: no pause');
  await assert.rejects(tiny.complete({ call: hang, timeoutMs: 20 }), { timeout: true });
  const p = tiny.status().pausedUntil;
  assert.ok(p > Date.now() && p - Date.now() <= 60000, 'short backoff');
  tiny._resetBackoff();
  await assert.rejects(tiny.complete({ call: hang, timeoutMs: 20 }));
  await tiny.complete({ call: async () => ({ ok: true, text: 'x' }) });
  await assert.rejects(tiny.complete({ call: hang, timeoutMs: 20 }));
  assert.strictEqual(tiny.status().pausedUntil, 0, 'success reset the count');
  tiny._resetBackoff();
  } finally { clearInterval(keepAlive); }
});
