'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { getEventListeners } = require('events');
const { MCPClient } = require('../electron/mcp');
const { phoneReviewComplete, phoneMayAllow } = require('../electron/phone-link');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('http MCP: 20 calls on one run signal leave no abort listeners and no stale cancels', async () => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (d) => { b += d; });
    req.on('end', () => {
      const m = JSON.parse(b);
      seen.push(m);
      const send = (result) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result })); };
      if (m.method === 'initialize') return send({ protocolVersion: '2025-03-26' });
      if (m.method === 'tools/list') return send({ tools: [{ name: 'fast' }] });
      if (m.method === 'tools/call') return send({ content: [{ type: 'text', text: 'ok' }] });
      res.statusCode = 202; res.end();
    });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const mcp = new MCPClient();
  try {
    const { serverId } = await mcp.connect({ name: 'h', transport: 'http', url: `http://127.0.0.1:${srv.address().port}/mcp` });
    const ac = new AbortController();
    const base = getEventListeners(ac.signal, 'abort').length;
    for (let i = 0; i < 20; i++) await mcp.callTool(serverId, 'fast', {}, { signal: ac.signal });
    assert.equal(getEventListeners(ac.signal, 'abort').length, base);
    ac.abort();
    await sleep(200);
    assert.equal(seen.filter((m) => m.method === 'notifications/cancelled').length, 0);
  } finally { mcp.disconnectAll && mcp.disconnectAll(); srv.close(); }
});

test('compaction merges by message id and skips when a summarized message is gone', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  const i = src.indexOf('const compactConversation = useCallback');
  const body = src.slice(i, i + 4000);
  assert.match(body, /const mkey = \(m\) => \(m && m\.id != null/);
  assert.match(body, /conv\.messages\.every\(\(m\) => have\.has\(mkey\(m\)\)\)/);
  assert.match(body, /if \(!nowConv \|\| !intact\(nowConv\)\) return null;/);
  assert.match(body, /c\.id === targetConvId && intact\(c\)/);
  assert.match(body, /\.filter\(\(m\) => !snap\.has\(mkey\(m\)\)\)/);
  assert.doesNotMatch(body, /\.slice\(conv\.messages\.length\)/);
  assert.match(body, /sendingLocksRef\.current\.add\(targetConvId\)[\s\S]*setQueueWakeTick/);
});

test('phone: allow needs the whole request on the card, deny always works', () => {
  const longCmd = 'echo ' + 'x'.repeat(400);
  const cut = longCmd.slice(0, 200) + `… (+${longCmd.length - 200} more characters)`;
  assert.equal(phoneReviewComplete('ls -la'), true);
  assert.equal(phoneReviewComplete(cut), false);
  assert.equal(phoneReviewComplete('y'.repeat(501)), false);
  assert.equal(phoneMayAllow(true, phoneReviewComplete('ls -la')), true);
  assert.equal(phoneMayAllow(true, phoneReviewComplete(cut)), false);
  assert.equal(phoneMayAllow(true, undefined), false);
  assert.equal(phoneMayAllow(false, false), true);
});

test('summarizeTool marks a cut and the phone handler refuses allow on it', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /more characters\)`/);
  assert.match(main, /return clipSummary\(String\(args\.command/);
  const pl = fs.readFileSync(path.join(__dirname, '..', 'electron', 'phone-link.js'), 'utf8');
  assert.match(pl, /too long to review on the phone/);
});
