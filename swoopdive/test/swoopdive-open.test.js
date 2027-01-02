'use strict';
require('./helpers/seal');
/** The app that was named is the one that is worked in: it is waited for while it starts, and nothing is done in another one instead. */
const { test } = require('node:test');
const assert = require('node:assert');
const { computer, button } = require('./helpers/computer');

const SAFARI = { name: 'Safari', bundleId: 'com.apple.Safari', pid: 3, file: 'Safari' };
const CHAT = { name: '\u200eChatter', bundleId: 'com.chat', pid: 9, file: 'Chatter' };
const rows = (n) => Array.from({ length: n }, (_, i) => button(`Chat ${i}`, 100, 40 + i * 30));

/** `comes`: how long after it was asked for the app is in front; `fills`: when its window shows something. */
const start = ({ comes, fills = comes, as = CHAT, asks = 0 }) => {
  let at = 0; let asked = 0; const pc = computer({ controls: rows(1), front: SAFARI, deps: { openApp: async () => { at = pc.now(); return null; } },
    native: { platform: 'darwin', front: async () => pc.front, activate: async (n) => { asked++; if (asks && asked >= asks) pc.front = as; if (pc.front !== as) throw Object.assign(new Error('not running'), { code: 'not_running' }); return { ok: true, front: as }; } },
    onSleep: (p, t) => { if (!at) return; if (!asks && t - at >= comes) p.front = as; if (t - at >= fills) p.controls = rows(8); } });
  return { pc, asked: () => asked };
};

test('open: a sign nobody sees in the name of an app does not make it another one', async () => {
  const { pc } = start({ comes: 60 }); await pc.begin('Write to Tom'); const t0 = pc.now(); const r = await pc.do('open', { app: 'Chatter' });
  assert.ok(r.ok, r.reason); assert.ok(pc.now() - t0 < 1500, `no needless waiting: ${pc.now() - t0} ms`); await pc.end();
});

test('open: an app that takes six seconds to start is waited for, until its window is filled', async () => {
  const { pc } = start({ comes: 6000, fills: 8000 }); await pc.begin('Write to Tom'); const t0 = pc.now(); const r = await pc.do('open', { app: 'Chatter' });
  assert.ok(r.ok, r.reason); assert.strictEqual(pc.front, CHAT); assert.ok(pc.now() - t0 >= 8000 && pc.now() - t0 < 12000, `${pc.now() - t0} ms`); await pc.end();
});

test('open: an app that started behind the one in front is called to the front', async () => {
  const { pc, asked } = start({ comes: 1e9, fills: 500, asks: 3 }); await pc.begin('Write to Tom'); const r = await pc.do('open', { app: 'Chatter' });
  assert.ok(r.ok, r.reason); assert.strictEqual(pc.front, CHAT); assert.ok(asked() >= 3); await pc.end();
});

test('open: an app known by another name counts too, by its number', async () => {
  const code = { name: 'Code', bundleId: 'com.code', pid: 12, file: 'Code' }; const { pc } = start({ comes: 1e9, fills: 100, asks: 1, as: code }); await pc.begin('Write a program'); const r = await pc.do('open', { app: 'Visual Studio Code' });
  assert.ok(r.ok, r.reason); assert.strictEqual(pc.front, code); await pc.end();
});

test('open: an app that never comes is said to be missing, and the one in front is not used instead', async () => {
  const { pc } = start({ comes: 1e9, asks: 1e9 }); await pc.begin('Call Tom in Chatter'); const r = await pc.do('open', { app: 'Chatter' });
  assert.ok(!r.ok); assert.match(String(r.reason), /Chatter did not come to the front, Safari is there/); assert.strictEqual(pc.clicks(), 0); await pc.end();
});
