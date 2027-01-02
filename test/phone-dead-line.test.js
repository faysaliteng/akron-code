'use strict';
require('./helpers/seal-home');
// A line can die without a word: the computer slept, changed its network, or something on the way forgot it. The relay drops such a
// computer within a minute and the phone reads "Your computer is offline", while the computer went on believing it was connected.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { WebSocketServer } = require('ws');
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-line-')); process.env.USERPROFILE = process.env.HOME; process.env.AKRON_HOME = path.join(process.env.HOME, '.akron');
const { createPhoneLink } = require('../electron/phone-link');

const FAST = 100; // the link's own times, a hundred times as fast
const timers = { setTimeout: (f, ms) => setTimeout(f, ms / FAST), clearTimeout, setInterval: (f, ms) => setInterval(f, ms / FAST), clearInterval };
const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });
const until = async (fn, what, ms = 4000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(10)) if (fn()) return; throw new Error(`not in ${ms} ms: ${what}`); };
const link = (port) => createPhoneLink({ siteUrl: `http://127.0.0.1:${port}`, version: '1', timers, requestRenderer: async () => ({ ok: true }) });
/** A relay of this computer: `dead` = the lines stay open and nobody reads them any more. */
async function relay() {
  const lines = []; const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (all) => [...all][0] }); await new Promise((r) => { wss.once('listening', r); });
  wss.on('connection', (ws) => { lines.push(ws); ws.on('error', () => {}); });
  return { lines, port: wss.address().port, dead() { for (const w of lines) w._socket.pause(); }, close() { for (const w of wss.clients) w.terminate(); wss.close(); } };
}

test('a line that died without a word is noticed, and the computer connects again by itself', async () => {
  const r = await relay(); const l = link(r.port); l.start();
  try { await until(() => l.status().connected, 'connected'); r.dead(); await until(() => r.lines.length === 2, 'a second line'); await until(() => l.status().connected, 'connected again'); } finally { l.stop(); r.close(); }
});

test('a quiet line that lives is left alone', async () => {
  const r = await relay(); const l = link(r.port); l.start();
  try { await until(() => l.status().connected, 'connected'); await wait(2500); assert.equal(r.lines.length, 1, 'the same line after four of its minutes'); assert.equal(l.status().connected, true); } finally { l.stop(); r.close(); }
});

test('an attempt that nobody answers is given up and made again', async () => {
  let calls = 0; const open = new Set(); const mute = net.createServer((s) => { calls += 1; open.add(s); s.on('error', () => {}); }); await new Promise((r) => { mute.listen(0, '127.0.0.1', r); });
  const l = link(mute.address().port); l.start();
  try { await until(() => calls >= 2, 'a second attempt'); } finally { l.stop(); for (const s of open) s.destroy(); mute.close(); }
});

test('switched off: no attempt and no line comes back', async () => {
  const r = await relay(); const l = link(r.port); l.start();
  try { await until(() => l.status().connected, 'connected'); l.stop(); await wait(1200); assert.equal(r.lines.length, 1); assert.equal(l.status().connected, false); } finally { l.stop(); r.close(); }
});

test('the line for reviews of pull requests is asked as well', async () => {
  process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-line-bot-'));
  const r = await relay(); let hook = null;
  const api = async (method, p, body) => { if (method === 'POST') { hook = body; return { id: 'a'.repeat(32), url: 'https://akroncode.dev/api/hooks/github/a', secret: 's' }; } return { hook: hook ? { id: 'a'.repeat(32), pending: 0 } : null }; };
  const l = require('../electron/bugbot-relay').createBugbotRelay({ siteUrl: `http://127.0.0.1:${r.port}`, api, review: async () => ({ ok: true }), timers });
  await l.setup(); l.setEnabled(true);
  try { await until(() => l.status().connected, 'connected'); r.dead(); await until(() => r.lines.length >= 2, 'a second line'); await until(() => l.status().connected, 'connected again'); } finally { l.stop(); r.close(); }
});
