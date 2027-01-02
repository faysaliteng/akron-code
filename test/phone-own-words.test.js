'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Akron Remote, 1 Jan 2027 (first walk of the phone against the Rust version): after every answer that had used a tool, the
// next message stood on the phone twice, the second time with the note Akron puts in front of it for the AI ("[Tool actions
// taken in your previous turn …]"); and a command the person had said No to read "Bash failed".
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const pl = require('../electron/phone-link');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t0 = Date.now(); while (Date.now() - t0 < ms) { const v = await fn(); if (v) return v; await wait(10); } throw new Error('timed out'); }
async function told(events, n) {
  const s = pl.newPairing(false); const room = await pl.deriveRoom(s.secret); const sockets = []; const out = [];
  const link = pl.createPhoneLink({ wsFactory: () => { const h = {}; const ws = { readyState: 1, on: (e, fn) => { h[e] = fn; }, send: (m) => { if (!String(m).startsWith('{"t"')) out.push(m); }, close() {}, h }; sockets.push(ws); return ws; }, requestRenderer: async () => ({ ok: true }) });
  link.start(); await until(() => sockets.length); sockets[0].h.open(); sockets[0].h.message('{"t":"peer","phones":1}');
  for (const e of events) link.forward('c1', e);
  await until(() => out.length >= n); const got = await Promise.all(out.map((f) => pl.open(room.key, f))); link.stop(); return got;
}
const NOTE = '[Tool actions taken in your previous turn — this already happened, do not redo it]\n- Bash(ls) → a.txt\n\n---\n\n';

test('the phone shows the person\'s words, not the note for the AI in front of them, however the message is built', async () => {
  for (const messages of [
    [{ role: 'user', content: 'One' }, { role: 'assistant', content: 'ok' }, { role: 'user', content: `${NOTE}Water the garden` }],
    [{ role: 'user', content: [{ type: 'text', text: `${NOTE}Water the garden` }, { type: 'image_url', image_url: { url: 'x' } }] }],
  ]) assert.equal((await told([{ type: 'turnStart', messages }], 1))[0].text, 'Water the garden');
  assert.equal((await told([{ type: 'turnStart', text: `${NOTE}Water the garden` }], 1))[0].text, 'Water the garden');
  const swarm = '[Swarm tasks from your previous turn — done]\n- a\n\n---\n\nWater the garden';
  assert.equal((await told([{ type: 'turnStart', messages: [{ role: 'user', content: swarm }] }], 1))[0].text, 'Water the garden');
});

test('what the person wrote stays whole, also with a line of dashes or square brackets in it, and a long note does not push it out', async () => {
  for (const text of ['One\n\n---\n\nTwo', '[a] b\n\n---\n\nc', 'Explain "[Tool actions taken in your previous turn]"']) assert.equal((await told([{ type: 'turnStart', messages: [{ role: 'user', content: text }] }], 1))[0].text, text);
  const long = NOTE.replace('a.txt', 'x'.repeat(6000)); assert.equal((await told([{ type: 'turnStart', messages: [{ role: 'user', content: `${long}Water the garden` }] }], 1))[0].text, 'Water the garden');
});

test('a command that was not allowed is "declined" on the phone and on the computer; one that ran and failed is not', async () => {
  const { declinedResult } = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'agentTerminals.js')).href);
  const no = 'Blocked: permission not granted for Bash (denied or disallowed in the current permission mode).'; // electron/tools.js
  for (const [result, declined] of [[no, true], ['User declined this tool call (Bash) with guidance: not now', true], ['cat: a.txt: Permission denied', false], ['EACCES: permission denied, open', false], ['exit code 1', false]]) {
    assert.equal(declinedResult(result), declined, result);
    const [e] = await told([{ type: 'toolResult', id: 't1', name: 'Bash', isError: true, result }], 1); assert.equal(e.ev, 'toolFailed'); assert.equal(Boolean(e.declined), declined, result);
  }
});
