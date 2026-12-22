'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const ws = require('../electron/tools/web-search');
const oauth = require('../electron/mcpoauth');

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const closeSrv = (srv) => new Promise((r) => { srv.closeAllConnections && srv.closeAllConnections(); srv.close(r); });
const { stripTags, requestWithSafeLookup } = ws._internal;
const FIVE_MB = 5 * 1024 * 1024;

test('stripTags is linear on adversarial 5 MB input', () => {
  const pats = ['<!--', '<a ', '<script>', '<style>', '<', '>', '<>', '&#', '&a', '<a title=">">', '<pre>', '</div  ', '<br', '<!-->'];
  for (const p of pats) {
    const s = p.repeat(Math.ceil(FIVE_MB / p.length));
    const t0 = process.cpuUsage(); // this process's own processor time: a busy machine does not count
    stripTags(s);
    const ms = Math.round(process.cpuUsage(t0).user / 1000);
    assert.ok(ms < 2000, `${JSON.stringify(p)} took ${ms} ms`); // a quadratic scan of 5 MB takes minutes; slow CI machines take ~450 ms
  }
});

test('stripTags keeps its normal output', () => {
  assert.equal(stripTags('<p>One &amp; two</p><!-- c --><script>x<b></script><div>Three</div>a<br>b'), 'One & two\nThree\na\nb');
  assert.equal(stripTags('keep <!-- never closed <p>gone'), 'keep');
  assert.equal(stripTags('a <script>never closed'), 'a');
  assert.equal(stripTags('1 < 2 and 3 > 2'), '1 2'); // same as the old regex: '< ... >' reads as a tag
});

test('stripTags keeps <pre>/<code> indentation and newlines', () => {
  const out = stripTags('<p>Intro</p><pre><code>def f():\n    return 1\n\tx &amp;= &lt;y&gt;</code></pre><p>after   text</p>');
  assert.ok(out.includes('def f():\n    return 1\n\tx &= <y>'), JSON.stringify(out));
  assert.ok(out.includes('after text'));
  assert.equal(stripTags('<pre>    lead</pre>'), '    lead');
  assert.equal(stripTags('<pre>never closed   x'), 'never closed x');
});

test('slow big page: idle timer resets on data, deadline keeps the partial body', async () => {
  const srv = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    if (req.url === '/empty') { res.flushHeaders(); return; }
    res.write('chunk-0 ');
    let i = 1;
    const iv = setInterval(() => res.write(`chunk-${i++} `), 60);
    res.on('close', () => clearInterval(iv));
  });
  const port = await listen(srv);
  try {
    const base = `http://127.0.0.1:${port}`;
    // data every 60 ms never trips a 200 ms idle timer; the deadline ends it with the partial body
    const r = await requestWithSafeLookup(new URL(base + '/'), true, undefined, undefined, { hopTimeoutMs: 200, deadlineAt: Date.now() + 700, totalMs: 700 });
    assert.equal(r.truncated, true);
    assert.match(r.raw, /^chunk-0 chunk-1 /);
    assert.ok(r.raw.length > 40);
    assert.equal(r.note, '(stopped after 700 ms; partial page)');
    // no bytes at all: still an error
    await assert.rejects(requestWithSafeLookup(new URL(base + '/empty'), true, undefined, undefined, { hopTimeoutMs: 5000, deadlineAt: Date.now() + 300 }), /deadline/);
    await assert.rejects(requestWithSafeLookup(new URL(base + '/empty'), true, undefined, undefined, { hopTimeoutMs: 200 }), /timed out/);
    // user Stop still rejects, even with bytes received
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 250);
    await assert.rejects(requestWithSafeLookup(new URL(base + '/'), true, undefined, undefined, { signal: ac.signal }), /aborted/);
  } finally { await closeSrv(srv); }
});

test('idle timer after some bytes returns the partial body', async () => {
  const srv = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.write('some bytes'); });
  const port = await listen(srv);
  try {
    const r = await requestWithSafeLookup(new URL(`http://127.0.0.1:${port}/`), true, undefined, undefined, { hopTimeoutMs: 250 });
    assert.equal(r.raw, 'some bytes');
    assert.equal(r.truncated, true);
    assert.match(r.note, /without data; partial page/);
  } finally { await closeSrv(srv); }
});

test('OAuth loopback: an error without the state is refused (hunt 53); a code without state is still refused', async () => {
  const t0 = Date.now();
  const l1 = await oauth.startLoopback({ timeoutMs: 20000, state: 'good' });
  assert.equal((await fetch(l1.redirectUri + '?code=zzz')).status, 400);
  assert.equal((await fetch(l1.redirectUri + '?code=zzz&error=x')).status, 400);
  assert.equal((await fetch(l1.redirectUri + '?error=access_denied&state=evil')).status, 400);
  // Hunt 53: a bare error used to settle the sign-in as failed, so any local process that found the port
  // could cancel it. It is refused now and the flow stays open.
  const r = await fetch(l1.redirectUri + '?error=access_denied&error_description=nope');
  assert.equal(r.status, 400);
  // error with the matching state settles, with the description
  const good = await fetch(l1.redirectUri + '?error=access_denied&error_description=nope&state=good');
  assert.equal(good.status, 200);
  const got = await l1.wait();
  assert.equal(got.error, 'access_denied');
  assert.equal(got.errorDescription, 'nope');
  assert.equal(got.code, null);
  assert.ok(Date.now() - t0 < 5000);
});
