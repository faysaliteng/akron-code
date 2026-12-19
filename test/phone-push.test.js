'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Roadmap Phase 8: the computer asks the relay for a phone push when a run finishes or Akron needs an
// answer. A real relay (website/app/relay.js) with a fake push service: nothing reaches FCM or APNs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');
const WebSocket = require('ws');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'phone-push-'));
const pl = require('../electron/phone-link');
const relayUrl = pathToFileURL(path.join(__dirname, '..', 'website', 'app', 'relay.js')).href;
const pushUrl = pathToFileURL(path.join(__dirname, '..', 'website', 'app', 'lib', 'push.js')).href;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(20); } throw new Error('timed out'); }

test('a run\'s end and each question ask for one push, also with no phone connected; workers and stops do not', { skip: privatePart('website/app/relay.js') }, async (t) => {
  const { createRelay } = await import(relayUrl);
  const { pushRoomKey } = await import(pushUrl);
  const calls = [];
  const push = {
    register: async () => ({ ok: true, enabled: true, hash: 'phone-hash' }),
    unregister: async () => ({ ok: true }),
    notify: async (key, kind, { skip }) => { calls.push({ key, kind, skip: [...skip] }); return { sent: 1 }; },
  };
  const server = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const relay = createRelay({ push });
  relay.attachTo(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const site = `http://127.0.0.1:${server.address().port}`;
  const s = pl.newPairing(false);
  const link = pl.createPhoneLink({ siteUrl: site, version: '9.9.9' });
  t.after(() => { link.stop(); relay.close(); server.close(); });
  link.start();
  await until(() => link.status().connected);
  const room = await pl.deriveRoom(s.secret);
  const key = pushRoomKey(s.roomId, room.auth);

  link.forward('c1', { type: 'turnStart', text: 'fix it' });
  link.forward('c1', { type: 'done', subagent: 'api', agentId: 'w1' }); // a Swarm worker finishing is not the run's end
  link.forward('c1', { type: 'done' });
  link.forward('c1', { type: 'complete' }); // the same end, said twice by main.js
  link.forward('c1', { type: 'permission', id: 'p1', tool: 'Bash', summary: 'rm -rf build' });
  link.forward('c1', { type: 'permission', id: 'p1', tool: 'Bash', summary: 'rm -rf build' });
  link.forward('c1', { type: 'question', id: 'q1', questions: [{ question: 'Which file?' }], subagent: 'api' }); // a worker's question still matters
  await until(() => calls.length === 3);
  await wait(100);
  assert.deepEqual(calls.map((c) => c.kind), ['finished', 'question', 'question']);
  assert.ok(calls.every((c) => c.key === key), 'the relay pushes for this pairing\'s room');
  link.forward('c1', { type: 'turnStart', text: 'again' });
  link.forward('c1', { type: 'cancelled' }); // stopped by the user: no push
  link.forward('c1', { type: 'turnStart', text: 'third' });
  link.forward('c1', { type: 'complete' });
  await until(() => calls.length === 4);
  assert.equal(calls[3].kind, 'finished');

  // A phone with the app open on screen is skipped; once it leaves the screen it is not.
  const phone = new WebSocket(`${site.replace('http', 'ws')}/v1/relay?room=${s.roomId}&role=phone&auth=${room.auth}`);
  const got = [];
  phone.on('message', (d) => got.push(String(d)));
  await new Promise((r) => phone.on('open', r));
  t.after(() => phone.terminate());
  phone.send(JSON.stringify({ t: 'push-register', platform: 'fcm', token: 'x'.repeat(40) }));
  await until(() => got.includes('{"t":"push","ok":true,"enabled":true}'));
  link.forward('c1', { type: 'question', id: 'q2', questions: [] });
  await until(() => calls.length === 5);
  assert.deepEqual(calls[4].skip, ['phone-hash']);
  phone.send('{"t":"bg"}');
  await wait(50);
  link.forward('c1', { type: 'permission', id: 'p9', tool: 'Write' });
  await until(() => calls.length === 6);
  assert.deepEqual(calls[5].skip, []);
  assert.ok(!got.some((m) => m.includes('"kind"')), 'the push request is not forwarded to phones');
});

test('without a relay connection nothing is sent and nothing throws', () => {
  pl.newPairing(false);
  const link = pl.createPhoneLink({ siteUrl: 'http://127.0.0.1:9' });
  assert.doesNotThrow(() => { link.forward('c1', { type: 'done' }); link.forward('c1', { type: 'permission', id: 'p1' }); });
});
