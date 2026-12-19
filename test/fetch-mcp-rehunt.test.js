'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const mcp = require('../electron/mcp');
const ws = require('../electron/tools/web-search');
const oauth = require('../electron/mcpoauth');

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const closeSrv = (srv) => new Promise((r) => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(r); });
const sandbox = {
  isHostAllowed: () => true,
  load: () => ({ network: { allowedDomains: ['127.0.0.1'] }, sandbox: { network: { allowedDomains: [] } } }),
};

async function sseResponse(handler, targetId, max) {
  const srv = http.createServer(handler);
  const port = await listen(srv);
  try {
    const res = await fetch(`http://127.0.0.1:${port}/`);
    return await mcp._parseSSE(res, targetId, max);
  } finally { await closeSrv(srv); }
}

test('SSE: matching frame resolves while the stream stays open', async () => {
  const t0 = Date.now();
  const msg = await sseResponse((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: ' + JSON.stringify({ jsonrpc: '2.0', id: 7, result: { ok: 1 } }) + '\n\n');
    // never ends
  }, 7);
  assert.deepEqual(msg.result, { ok: 1 });
  assert.ok(Date.now() - t0 < 3000);
});

test('SSE: mismatched id is not accepted', async () => {
  await assert.rejects(sseResponse((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ jsonrpc: '2.0', id: 99, result: { wrong: 1 } }) + '\n\n');
  }, 7), /without a response/);
  // unaddressed read still accepts a frame
  const m = await sseResponse((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ jsonrpc: '2.0', id: 5, result: { a: 1 } }) + '\n\n');
  }, null);
  assert.equal(m.id, 5);
});

test('SSE: byte cap errors clearly', async () => {
  await assert.rejects(sseResponse((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.write('data: {"x":"' + 'a'.repeat(5000) + '\n');
    res.end('a'.repeat(5000));
  }, 1, 4096), /too large/);
});

test('MCP JSON bodies are capped', async () => {
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ big: 'x'.repeat(5000) })); });
  const port = await listen(srv);
  try {
    await assert.rejects(mcp._readJsonCapped(await fetch(`http://127.0.0.1:${port}/`), 1000), /too large/);
    assert.equal((await mcp._readJsonCapped(await fetch(`http://127.0.0.1:${port}/`))).big.length, 5000);
  } finally { await closeSrv(srv); }
});

async function fetchBody(buf, ct) {
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': ct }); res.end(buf); });
  const port = await listen(srv);
  try {
    const { requestWithSafeLookup } = ws._internal;
    return await requestWithSafeLookup(new URL(`http://127.0.0.1:${port}/`), true);
  } finally { await closeSrv(srv); }
}

test('charset from header (latin-1) and meta (Shift_JIS)', async () => {
  const r1 = await fetchBody(Buffer.from('caf\xe9', 'latin1'), 'text/html; charset=iso-8859-1');
  assert.equal(r1.raw, 'café');
  const sjis = Buffer.from('82a082a2', 'hex'); // あい
  const r2 = await fetchBody(Buffer.concat([Buffer.from('<html><head><meta charset="Shift_JIS"></head><body>'), sjis]), 'text/html');
  assert.ok(r2.raw.endsWith('あい'), r2.raw);
  const r3 = await fetchBody(Buffer.concat([Buffer.from('<meta http-equiv="Content-Type" content="text/html; charset=shift_jis">'), sjis]), 'text/html');
  assert.ok(r3.raw.endsWith('あい'));
  assert.equal(ws._internal.decodeBody(Buffer.from('ok'), 'text/plain; charset=bogus-xx'), 'ok');
});

test('cut at the byte cap does not leave a broken character', () => {
  const full = Buffer.from('aé');
  assert.equal(ws._internal.decodeBody(full.subarray(0, 2), 'text/plain', true), 'a');
});

test('stripTags keeps lines, decodes entities, drops noscript/template', () => {
  const out = ws._internal.stripTags('<p>One &amp; two&#33; &#x41; &mdash; &hellip;</p><div>Three</div><noscript>no</noscript><template>t</template><br>Four&nbsp;x');
  assert.equal(out, 'One & two! A — …\nThree\n\nFour x');
});

test('WebFetch relevance filter does not duplicate the page', async () => {
  const filler = Array.from({ length: 400 }, (_, i) => `<p>filler line ${i} lorem ipsum dolor</p>`).join('');
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(filler + '<p>The Zebra section</p>'); });
  const port = await listen(srv);
  try {
    const out = await ws.webFetch({ url: `http://127.0.0.1:${port}/`, prompt: 'zebra', sandbox });
    assert.equal(out.split('filler line 0 ').length - 1, 0);
    assert.match(out, /Zebra section/);
  } finally { await closeSrv(srv); }
});

test('silent server hits the idle timer; deadline keeps the partial page; abort signal stops the fetch', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    if (req.url === '/silent') { res.flushHeaders(); return; }
    res.write('start');
    const iv = setInterval(() => res.write('x'), 50);
    res.on('close', () => clearInterval(iv));
  });
  const port = await listen(srv);
  try {
    const { requestWithSafeLookup } = ws._internal;
    const t0 = Date.now();
    await assert.rejects(requestWithSafeLookup(new URL(`http://127.0.0.1:${port}/silent`), true, undefined, undefined, { hopTimeoutMs: 400 }), /timed out/);
    assert.ok(Date.now() - t0 < 3000);
    // (was: a slow drip must reject at the hop timer; now the bytes that arrived are kept)
    const part = await requestWithSafeLookup(new URL(`http://127.0.0.1:${port}/`), true, undefined, undefined, { deadlineAt: Date.now() + 300, totalMs: 300 });
    assert.equal(part.truncated, true);
    assert.ok(part.raw.startsWith('start'));
    assert.match(part.note, /stopped after .*partial page/);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    const t1 = Date.now();
    const out = await ws.webFetch({ url: `http://127.0.0.1:${port}/`, prompt: 'x', sandbox, signal: ac.signal });
    assert.match(out, /aborted/);
    assert.ok(Date.now() - t1 < 3000);
    assert.match(await ws.webFetch({ url: `http://127.0.0.1:${port}/`, sandbox, signal: AbortSignal.abort() }), /aborted/);
  } finally { await closeSrv(srv); }
});

test('OAuth loopback: wrong or missing state gets 400 and the right one settles', async () => {
  const loop = await oauth.startLoopback({ timeoutMs: 5000, state: 'good' });
  const bad = await fetch(loop.redirectUri + '?error=access_denied&state=evil');
  assert.equal(bad.status, 400);
  assert.equal((await fetch(loop.redirectUri + '?code=zzz')).status, 400);
  const ok = await fetch(loop.redirectUri + '?code=abc&state=good');
  assert.equal(ok.status, 200);
  const got = await loop.wait();
  assert.equal(got.code, 'abc');
  assert.equal(got.state, 'good');
  // setState after creation
  const l2 = await oauth.startLoopback({ timeoutMs: 5000 });
  l2.setState('s2');
  assert.equal((await fetch(l2.redirectUri + '?code=1&state=nope')).status, 400);
  assert.equal((await fetch(l2.redirectUri + '?code=1&state=s2')).status, 200);
  assert.equal((await l2.wait()).code, '1');
});
