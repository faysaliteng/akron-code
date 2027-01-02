'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Akron Remote, 1 Jan 2027: a turn that failed never ended on the phone ("Akron is working…" and Stop stayed for good), one that
// failed before it started (signed out, no model chosen) was not told to the phone at all, a long answer was cut at 6000
// characters and a chat at 40 messages without a word, and attached pictures were left out without a word.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const pl = require('../electron/phone-link');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 3000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(10); } throw new Error('timed out'); }
async function rig() {
  const s = pl.newPairing(false); const room = await pl.deriveRoom(s.secret); const sockets = []; const out = []; const control = [];
  const link = pl.createPhoneLink({
    wsFactory: () => { const h = {}; const ws = { readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => { (String(m).startsWith('{"t"') ? control : out).push(m); }, close() {}, h }; sockets.push(ws); return ws; },
    requestRenderer: async () => ({ ok: true }),
  });
  link.start(); await until(() => sockets.length); sockets[0].h.open(); sockets[0].h.message('{"t":"peer","phones":1}');
  const events = async () => (await Promise.all(out.map((f) => pl.open(room.key, f)))).map((m) => [m.ev, m.convId, m.message || m.failed || '']);
  return { link, events, control };
}

test('a failed turn: the reason, then the end, in this order and once', async () => {
  const r = await rig();
  r.link.forward('c1', { type: 'turnStart', messages: [{ role: 'user', content: 'Go' }] });
  r.link.forward('c1', { type: 'delta', text: 'Let me' });
  r.link.forward('c1', { type: 'error', message: 'the key is not right' });
  await until(async () => (await r.events()).some((e) => e[0] === 'done')); await wait(300);
  assert.deepEqual(await r.events(), [['user', 'c1', ''], ['delta', 'c1', ''], ['error', 'c1', 'the key is not right'], ['done', 'c1', true]]);
  r.link.forward('c1', { type: 'cancelled' }); await wait(50);
  assert.equal((await r.events()).filter((e) => e[0] === 'done').length, 1, 'a turn ends once');
  assert.equal(r.control.filter((m) => m.includes('"finished"')).length, 0, 'no push says "Akron finished" about a failure');
  r.link.stop();
});

test('a turn that fails before it starts ends too, also in a chat whose last turn went well', async () => {
  const r = await rig();
  r.link.forward('c1', { type: 'turnStart', messages: [{ role: 'user', content: 'One' }] }); r.link.forward('c1', { type: 'complete' });
  r.link.forward('c1', { type: 'error', message: 'Sign in again' });
  await until(async () => (await r.events()).filter((e) => e[0] === 'done').length === 2);
  assert.deepEqual((await r.events()).slice(-2), [['error', 'c1', 'Sign in again'], ['done', 'c1', true]]);
  r.link.stop();
});

test('a helper that fails does not end the turn of the chat', async () => {
  const r = await rig();
  r.link.forward('c1', { type: 'turnStart', messages: [{ role: 'user', content: 'Go' }] }); r.link.forward('c1', { type: 'error', message: 'x', subagent: 'a1' }); await wait(80);
  assert.deepEqual((await r.events()).map((e) => e[0]), ['user']);
  r.link.stop();
});

test('main.js: each error that is told to the window alone, before the turn starts, goes to the phone too', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  const run = src.slice(src.indexOf("require('./run-mode-gate').applyToRun"), src.indexOf("stage('pool-hydrated')"));
  const told = run.match(/type: 'error'/g) || []; const phone = run.match(/phoneLink\.forward\(convId, \{ type: 'error', message: [^}]+\}\)/g) || [];
  assert.ok(told.length >= 2); assert.equal(phone.length, 2, 'no model chosen, and no sign-in');
});

test('what a phone gets of a message: 20000 characters, a mark when it was cut, the names of its files', async () => {
  const { phoneMsg, olderThan } = await import('../src/utils/phoneChat.js');
  assert.deepEqual(phoneMsg({}, 'Hello'), { text: 'Hello' });
  const long = phoneMsg({}, 'a'.repeat(30000)); assert.equal(long.text.length, 20000); assert.equal(long.cut, true);
  assert.equal(phoneMsg({}, 'b'.repeat(20000)).cut, undefined);
  assert.ok(!/[\uD800-\uDBFF]$/.test(phoneMsg({}, `${'a'.repeat(19999)}😀`).text), 'no half sign at the cut');
  assert.deepEqual(phoneMsg({ attachments: [{ name: 'garden.png', isImage: true, dataUrl: 'data:x' }, { name: 'b.pdf' }, {}, null] }, '').files, ['garden.png', 'b.pdf', 'file']);
  assert.equal(phoneMsg({ attachments: Array.from({ length: 12 }, (_, i) => ({ name: `${i}.png` })) }, '').files.length, 9, 'eight, and how many more');
  assert.equal(phoneMsg({ attachments: [{ name: 'x'.repeat(500) }] }, '').files[0].length, 120);
  assert.equal(olderThan(52, 40), 12); assert.equal(olderThan(40, 40), 0); assert.equal(olderThan(3, 40), 0);
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8'); const h = app.slice(app.indexOf("if (req.op === 'open') {"), app.indexOf('const PHONE_PERMS'));
  assert.match(h, /\.\.\.phoneMsg\(m, msgText\(m\)\)/); assert.match(h, /older: olderThan\(/); assert.doesNotMatch(h, /slice\(0, 6000\)/);
});
