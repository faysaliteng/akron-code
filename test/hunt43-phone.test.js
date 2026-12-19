'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const privatePart = require('./helpers/private-part');
// Hunt 43 (Remote Control, desktop side): no frame over the relay's limit ever leaves (big 'open' replies shrink,
// big deltas split); the link backs off after 1009/4008 and resets its delay only after a stable socket; a 4000
// is retried slowly instead of never; the auth goes in the Sec-WebSocket-Protocol header (query only as a fallback
// for an older relay). Nothing here touches the real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { pathToFileURL } = require('node:url');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'h43-phone-'));
const pl = require('../electron/phone-link');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(10); } throw new Error('timed out'); }

// Fake timers: every setTimeout is recorded with its delay and fired by hand.
function fakeTimers() {
  const list = [];
  return {
    list,
    timers: {
      setTimeout: (fn, ms) => { const h = { fn, ms, done: false }; list.push(h); return h; },
      clearTimeout: (h) => { if (h) h.done = true; },
      setInterval: () => ({}), clearInterval: () => {},
    },
    pending: () => list.filter((h) => !h.done),
    fire: (h) => { h.done = true; h.fn(); },
  };
}

function fakeWs() {
  const sockets = [];
  const out = [];
  const factory = (url, protocols) => {
    const h = {};
    const ws = { url, protocols, readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => { if (!String(m).startsWith('{"t"')) out.push(String(m)); }, close() {}, h };
    sockets.push(ws);
    return ws;
  };
  return { sockets, out, factory };
}

const bigText = (n, seed) => (`${seed} ` + 'é✓ word '.repeat(Math.ceil(n / 8))).slice(0, n);

test('fitForPhone: a big open reply keeps the newest messages under the limit and says it was cut', async () => {
  const messages = [];
  for (let i = 0; i < 40; i++) messages.push({ role: i % 2 ? 'assistant' : 'user', text: bigText(6000, `m${i}`), tools: [{ name: 'Bash', arg: 'x'.repeat(120) }] });
  const obj = { re: 'p.1', ok: true, result: { title: 'Huge', running: false, messages } };
  assert.ok(pl.sealedSize(obj) > 256 * 1024, 'the old code would have sent a frame the relay closes the socket for');
  const [fit, ...rest] = pl.fitForPhone(obj);
  assert.equal(rest.length, 0);
  assert.equal(fit.ok, true);
  assert.equal(fit.result.truncated, true);
  assert.ok(fit.result.dropped > 0);
  assert.equal(fit.result.messages.at(-1).text, messages.at(-1).text, 'the newest message is whole');
  assert.equal(fit.result.messages.length + fit.result.dropped, 40);
  const key = (await pl.deriveRoom(pl.newPairing(false).secret)).key;
  const frame = await pl.seal(key, fit);
  assert.ok(frame.length <= pl.PHONE_FRAME_MAX, `sealed ${frame.length}`);
  assert.ok(pl.sealedSize(fit) >= frame.length, 'the estimate is an upper bound');
  // One message alone too long: its text is cut, with a note.
  const one = pl.fitForPhone({ re: 'p.2', ok: true, result: { title: 'x', messages: [{ role: 'assistant', text: '"\\'.repeat(200000) }] } })[0];
  assert.equal(one.ok, true);
  assert.match(one.result.messages[0].text, /too long for the phone/);
  assert.ok(pl.sealedSize(one) <= pl.PHONE_FRAME_MAX);
  // A small reply is untouched.
  const small = { re: 'p.3', ok: true, result: { title: 't', messages: [{ role: 'user', text: 'hi' }] } };
  assert.deepEqual(pl.fitForPhone(small), [small]);
});

test('fitForPhone: a big delta is split into pieces that each fit and join back to the text; others never go oversize', () => {
  const text = '🦊 ' + bigText(400000, 'd') + ' \u0001 end';
  const pieces = pl.fitForPhone({ ev: 'delta', convId: 'c1', text });
  assert.ok(pieces.length > 1);
  assert.equal(pieces.map((p) => p.text).join(''), text);
  for (const p of pieces) { assert.equal(p.convId, 'c1'); assert.ok(pl.sealedSize(p) <= pl.PHONE_FRAME_MAX); }
  const err = pl.fitForPhone({ re: 'x', ok: true, result: { blob: 'z'.repeat(400000) } });
  assert.deepEqual(err, [{ re: 'x', ok: false, error: 'This is too large to send to the phone. Open it on the computer.' }]);
  // Hunt 44: an event that cannot fit goes as a stub (same type and ids, text cut), never oversize and never dropped.
  const stub = pl.fitForPhone({ ev: 'error', convId: 'c', message: 'q'.repeat(400000) });
  assert.equal(stub.length, 1);
  assert.equal(stub[0].ev, 'error'); assert.equal(stub[0].convId, 'c'); assert.equal(stub[0].truncated, true);
  assert.ok(pl.sealedSize(stub[0]) <= pl.PHONE_FRAME_MAX);
  const list = pl.fitForPhone({ re: 'l', ok: true, result: Array.from({ length: 3000 }, (_, i) => ({ id: 'c' + i, title: 't'.repeat(100) })) })[0];
  assert.ok(list.result.length > 100 && list.result.length < 3000 && list.result[0].id === 'c0');
});

test('an oversize open reply through the link leaves as frames under the limit', async () => {
  const w = fakeWs();
  const messages = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: bigText(6000, `m${i}`) }));
  const s = pl.newPairing(false);
  const room = await pl.deriveRoom(s.secret);
  const link = pl.createPhoneLink({ wsFactory: w.factory, requestRenderer: async () => ({ title: 'Huge', messages }) });
  link.start();
  await until(() => w.sockets.length);
  w.sockets[0].h.open();
  w.sockets[0].h.message('{"t":"peer","phones":1}');
  w.sockets[0].h.message(await pl.seal(room.key, { id: 'o1', op: 'open', convId: 'c1' }));
  const reply = await until(async () => (await Promise.all(w.out.map((f) => pl.open(room.key, f)))).find((m) => m && m.re === 'o1'));
  assert.equal(reply.ok, true);
  assert.equal(reply.result.truncated, true);
  for (const f of w.out) assert.ok(f.length <= pl.PHONE_FRAME_MAX);
  link.stop();
});

test('after 1009 or 4008 the link backs off; the delay resets only after the socket stayed up 30 s', async () => {
  const w = fakeWs(); const ft = fakeTimers();
  pl.newPairing(false);
  const link = pl.createPhoneLink({ wsFactory: w.factory, timers: ft.timers });
  link.start();
  const retryDelays = [];
  for (let round = 0; round < 4; round++) {
    await until(() => w.sockets.length === round + 1);
    const sock = w.sockets[round];
    sock.h.open(); // opens, then the relay closes it at once for a too-big frame
    sock.h.close(1009);
    const retry = ft.pending().find((h) => h.ms >= 1000 && h.ms !== 30000);
    retryDelays.push(retry.ms);
    ft.fire(retry);
  }
  assert.ok(retryDelays[0] >= 10000, `no 1-second reconnect after 1009 (got ${retryDelays[0]})`);
  for (let i = 1; i < retryDelays.length; i++) assert.ok(retryDelays[i] > retryDelays[i - 1], `grows: ${retryDelays}`);
  // A socket that stays up 30 s resets the delay; a close after that retries at 1 s again.
  await until(() => w.sockets.length === 5);
  w.sockets[4].h.open();
  const stable = ft.pending().find((h) => h.ms === 30000);
  assert.ok(stable, 'a stability timer runs');
  ft.fire(stable);
  w.sockets[4].h.close(1006);
  assert.equal(ft.pending().find((h) => h.ms !== 30000).ms, 1000);
  // 4008 backs off like 1009.
  ft.fire(ft.pending().find((h) => h.ms === 1000));
  await until(() => w.sockets.length === 6);
  w.sockets[5].h.open(); w.sockets[5].h.close(4008);
  assert.ok(ft.pending().find((h) => h.ms !== 30000).ms >= 10000);
  link.stop();
});

test('4000 (another host took the room) is retried about five minutes later, not never', async () => {
  const w = fakeWs(); const ft = fakeTimers();
  pl.newPairing(false);
  const link = pl.createPhoneLink({ wsFactory: w.factory, timers: ft.timers });
  link.start();
  await until(() => w.sockets.length === 1);
  w.sockets[0].h.open();
  w.sockets[0].h.close(4000);
  assert.match(link.status().error, /replaced/);
  const retry = ft.pending().find((h) => h.ms !== 30000);
  assert.ok(retry, 'a retry is scheduled');
  assert.ok(retry.ms >= 4 * 60 * 1000 && retry.ms <= 6 * 60 * 1000, `about five minutes (${retry.ms})`);
  ft.fire(retry);
  await until(() => w.sockets.length === 2);
  link.stop();
});

test('the auth goes in the Sec-WebSocket-Protocol header, not the URL; an old relay (400) gets the query form', async () => {
  const w = fakeWs(); const ft = fakeTimers();
  const s = pl.newPairing(false);
  const room = await pl.deriveRoom(s.secret);
  const link = pl.createPhoneLink({ wsFactory: w.factory, timers: ft.timers });
  link.start();
  await until(() => w.sockets.length === 1);
  const a = w.sockets[0];
  assert.ok(!a.url.includes('auth='), a.url);
  assert.ok(!a.url.includes(room.auth));
  assert.deepEqual(a.protocols, [pl.RELAY_PROTOCOL, `auth.${room.auth}`]);
  // An older relay answers 400 (no auth in the query): the next try uses the query.
  a.h.error(new Error('Unexpected server response: 400'));
  a.h.close(1006);
  ft.fire(ft.pending().find((h) => h.ms !== 30000));
  await until(() => w.sockets.length === 2);
  assert.ok(w.sockets[1].url.includes(`auth=${room.auth}`));
  // Once that socket ends after being up, the header is tried again (the relay may be updated by then).
  w.sockets[1].h.open(); w.sockets[1].h.close(1006);
  ft.fire(ft.pending().find((h) => h.ms !== 30000));
  await until(() => w.sockets.length === 3);
  assert.ok(!w.sockets[2].url.includes('auth='));
  link.stop();
  assert.equal(pl.relayUrl('https://akroncode.dev', 'ab'.repeat(16), 'cd'.repeat(32)), `wss://akroncode.dev/v1/relay?room=${'ab'.repeat(16)}&role=host&auth=${'cd'.repeat(32)}`, 'callers without { header } keep the old form');
});

test('end to end: the desktop joins the real relay with header auth and an old-style phone (?auth=) reaches it', { skip: privatePart('website/app/relay.js') }, async (t) => {
  const { createRelay } = await import(pathToFileURL(path.join(__dirname, '..', 'website', 'app', 'relay.js')).href);
  const e2e = await import(pathToFileURL(path.join(__dirname, '..', 'mobile', 'web', 'e2e.js')).href);
  const WebSocket = require('ws');
  const server = http.createServer((q, r) => { r.statusCode = 404; r.end(); });
  const relay = createRelay();
  relay.attachTo(server);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { relay.close(); server.close(); });
  const s = pl.newPairing(false);
  const link = pl.createPhoneLink({ siteUrl: `http://127.0.0.1:${server.address().port}`, version: '4.3', requestRenderer: async () => ({}) });
  link.start();
  t.after(() => link.stop());
  await until(() => link.status().connected);
  const room = await e2e.deriveRoom(s.secret);
  const phone = new WebSocket(`ws://127.0.0.1:${server.address().port}/v1/relay?room=${s.roomId}&role=phone&auth=${room.auth}`);
  const inbox = [];
  phone.on('message', async (d) => { const m = await e2e.open(room.key, String(d)); if (m) inbox.push(m); });
  await new Promise((r) => phone.on('open', r));
  t.after(() => phone.close());
  await until(() => link.status().phones === 1);
  phone.send(await e2e.seal(room.key, { id: 'h1', op: 'hello' }));
  const hello = await until(() => inbox.find((m) => m.re === 'h1'));
  assert.equal(hello.result.version, '4.3');
});
