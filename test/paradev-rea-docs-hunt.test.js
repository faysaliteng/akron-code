'use strict';
require('./helpers/seal-home');
// Bug hunt: Paradev status never carries the raw key, REA runCli never rejects on early failures,
// docs-index resume bookkeeping, re-index keeps the old index on failure, robots.txt redirects.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cp = require('child_process');
const { EventEmitter } = require('events');

// Fake spawn must be in place before rea.js is loaded (it destructures spawn at import).
const realSpawn = cp.spawn;
let spawnMode = 'throw';
let spawnCalls = 0;
cp.spawn = function fakeSpawn() {
  spawnCalls++;
  if (spawnMode === 'throw') throw Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' });
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
  child.pid = 0; child.kill = () => {};
  setImmediate(() => child.emit('close', 0));
  return child;
};
const rea = require('../electron/rea');
cp.spawn = realSpawn;
const paradev = require('../electron/paradev-client');
const di = require('../electron/docs-index');

test('paradev getStatus never returns the raw api key', async () => {
  const saved = { a: process.env.PARADEV_API_KEY, b: process.env.SUPERSET_API_KEY };
  process.env.PARADEV_API_KEY = 'sk_test_SECRETSECRET123456';
  try {
    const st = await paradev.getStatus({ probeNetwork: false });
    assert.equal(st.ok, true);
    assert.equal('apiKey' in st, false);
    assert.ok(!JSON.stringify(st).includes('SECRETSECRET123456'));
    assert.equal(typeof st.keyPreview, 'string');
    if (st.configured) assert.ok(st.keyPreview.length > 0);
  } finally {
    if (saved.a === undefined) delete process.env.PARADEV_API_KEY; else process.env.PARADEV_API_KEY = saved.a;
    if (saved.b === undefined) delete process.env.SUPERSET_API_KEY; else process.env.SUPERSET_API_KEY = saved.b;
  }
});

async function withFakeRea(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rea-hunt-'));
  const pkg = path.join(dir, 'rea', 'node_modules', 'rea-agents');
  fs.mkdirSync(path.join(pkg, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ name: 'rea-agents', version: '0.0.0' }));
  fs.writeFileSync(path.join(pkg, 'scripts', 'rea.mjs'), '');
  const orig = cp.spawn;
  try { return await fn({ userDataDir: dir, force: true }); } finally { cp.spawn = orig; fs.rmSync(dir, { recursive: true, force: true }); }
}

test('rea runCli returns {ok:false} when spawn throws synchronously', async () => {
  await withFakeRea(async (o) => {
    // rea.js holds the spawn it saw at load time; patch the module-level one by re-requiring with the fake.
    delete require.cache[require.resolve('../electron/rea')];
    cp.spawn = function () { throw Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' }); };
    const r2 = require('../electron/rea');
    cp.spawn = realSpawn;
    const res = await r2.runCli(['doctor'], o);
    assert.equal(res.ok, false);
    assert.match(res.stderr, /EINVAL|not installed|Node\.js/);
  });
});

test('rea runCli returns {ok:false, exitCode:130} when the signal is already aborted', async () => {
  await withFakeRea(async (o) => {
    delete require.cache[require.resolve('../electron/rea')];
    const killed = [];
    cp.spawn = function () {
      const child = new EventEmitter();
      child.stdout = new EventEmitter(); child.stderr = new EventEmitter();
      child.pid = 999999; child.kill = () => killed.push(1);
      return child;
    };
    const r2 = require('../electron/rea');
    cp.spawn = realSpawn;
    const ctl = new AbortController(); ctl.abort();
    const res = await r2.runCli(['doctor'], { ...o, signal: ctl.signal });
    assert.equal(res.ok, false);
    if (res.exitCode !== 1) assert.equal(res.exitCode, 130); // 1 only if no Node runtime exists on this machine
  });
});

// ---- docs-index ----
const mkRes = (status, body, headers = {}) => ({
  status,
  headers: { get: (k) => headers[String(k).toLowerCase()] ?? null },
  body: { cancel: async () => {} },
  text: async () => body,
  // readCapped may read a stream; give it a web-style reader
  arrayBuffer: async () => Buffer.from(body),
});
const html = (t) => `<!doctype html><html><head><title>${t}</title></head><body><main><h1>${t}</h1><p>${t} documentation text that is long enough to be indexed as a chunk of its own.</p></main></body></html>`;
const lookup = async () => [{ address: '93.184.216.34', family: 4 }];

function fakeFetch(routes, log = []) {
  return async (url) => {
    log.push(url);
    const u = new URL(url);
    const r = routes[u.pathname];
    if (r === 'offline') throw new Error('fetch failed');
    if (!r) return mkRes(404, 'nope', { 'content-type': 'text/html' });
    return r;
  };
}

test('docs resumeInterrupted does not leave a settled promise stuck', async () => {
  // No docs db yet or no interrupted sources: body returns synchronously-fast; the next call must start fresh.
  const a = di.resumeInterrupted({ only: 'nothing-here' });
  await a;
  const b = di.resumeInterrupted({ only: 'nothing-here' });
  assert.notEqual(a, b, 'a finished resume is not returned again');
  await b;
});

test('docs re-index keeps the working index when the site is offline', async (t) => {
  const base = 'https://hunt-offline.example.com';
  const good = fakeFetch({
    '/robots.txt': mkRes(200, 'User-agent: *\nAllow: /', { 'content-type': 'text/plain' }),
    '/docs/': mkRes(200, html('Offline guide'), { 'content-type': 'text/html' }),
  });
  const r1 = await di.addSource({ name: 'huntoff', url: base + '/docs/', wait: true, delayMs: 0, fetchImpl: good, lookup });
  assert.equal(r1.ok, true, r1.error);
  t.after(() => di.removeSource('huntoff'));
  const before = di.getSource('huntoff');
  assert.equal(before.pages, 1);
  const off = fakeFetch({ '/robots.txt': 'offline', '/docs/': 'offline' });
  const r2 = await di.reindexSource('huntoff', { wait: true, delayMs: 0, fetchImpl: off, lookup });
  assert.equal(r2.ok, false);
  const after = di.getSource('huntoff');
  assert.equal(after.pages, 1, 'page count kept');
  assert.equal(after.status, 'ready');
  assert.equal(di.search('huntoff', 'offline guide documentation').ok, true);
  assert.ok(di.search('huntoff', 'offline guide documentation').hits.length >= 1, 'old rows still searchable');
});

test('docs re-index keeps the old index when robots is ok but the first page fails', async (t) => {
  const base = 'https://hunt-firstpage.example.com';
  const good = fakeFetch({
    '/robots.txt': mkRes(404, '', { 'content-type': 'text/plain' }),
    '/docs/': mkRes(200, html('First page guide'), { 'content-type': 'text/html' }),
  });
  assert.equal((await di.addSource({ name: 'huntfirst', url: base + '/docs/', wait: true, delayMs: 0, fetchImpl: good, lookup })).ok, true);
  t.after(() => di.removeSource('huntfirst'));
  const bad = fakeFetch({ '/robots.txt': mkRes(404, '', { 'content-type': 'text/plain' }), '/docs/': mkRes(500, 'x', { 'content-type': 'text/html' }) });
  const r = await di.reindexSource('huntfirst', { wait: true, delayMs: 0, fetchImpl: bad, lookup });
  assert.equal(r.ok, false);
  assert.equal(di.getSource('huntfirst').pages, 1);
  assert.ok(di.search('huntfirst', 'first page guide').hits.length >= 1);
});

test('docs robots.txt redirects are followed, and Disallow from the target applies', async (t) => {
  const base = 'https://hunt-robots.example.com';
  const log = [];
  const f = fakeFetch({
    '/robots.txt': mkRes(301, '', { location: '/real-robots.txt' }),
    '/real-robots.txt': mkRes(200, 'User-agent: *\nDisallow: /docs/private', { 'content-type': 'text/plain' }),
    '/docs/': mkRes(200, html('Robots start') .replace('</main>', '<a href="/docs/private">p</a><a href="/docs/open">o</a></main>'), { 'content-type': 'text/html' }),
    '/docs/open': mkRes(200, html('Open page'), { 'content-type': 'text/html' }),
    '/docs/private': mkRes(200, html('Private page'), { 'content-type': 'text/html' }),
  }, log);
  const r = await di.addSource({ name: 'huntrobots', url: base + '/docs/', wait: true, delayMs: 0, fetchImpl: f, lookup });
  t.after(() => di.removeSource('huntrobots'));
  assert.equal(r.ok, true, r.error);
  assert.ok(log.some((u) => u.endsWith('/real-robots.txt')), 'redirect followed');
  assert.ok(!log.some((u) => u.endsWith('/docs/private')), 'the redirected robots rules are honoured');
  assert.ok(log.some((u) => u.endsWith('/docs/open')));
});

test('docs robots.txt redirect loop refuses the crawl with a clear status', async (t) => {
  const base = 'https://hunt-loop.example.com';
  const log = [];
  const f = fakeFetch({ '/robots.txt': mkRes(302, '', { location: '/robots.txt' }), '/docs/': mkRes(200, html('Never'), { 'content-type': 'text/html' }) }, log);
  const r = await di.addSource({ name: 'huntloop', url: base + '/docs/', wait: true, delayMs: 0, fetchImpl: f, lookup });
  t.after(() => di.removeSource('huntloop'));
  assert.equal(r.ok, false);
  assert.match(r.error, /robots\.txt .*redirected more than 5 times/);
  assert.ok(!log.some((u) => u.endsWith('/docs/')), 'no page fetched');
  assert.equal(di.getSource('huntloop').status, 'error');
});

test('docs robots.txt redirect to another site refuses the crawl', async (t) => {
  const f = fakeFetch({ '/robots.txt': mkRes(302, '', { location: 'https://evil.example.org/robots.txt' }) });
  const r = await di.addSource({ name: 'huntcross', url: 'https://hunt-cross.example.com/docs/', wait: true, delayMs: 0, fetchImpl: f, lookup });
  t.after(() => di.removeSource('huntcross'));
  assert.equal(r.ok, false);
  assert.match(r.error, /another site/);
});
