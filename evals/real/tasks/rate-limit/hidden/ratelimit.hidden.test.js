const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server.js');

async function withServer(options, fn) {
  const srv = createServer(options);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = async (path, key) => {
    const r = await fetch(base + path, { headers: key ? { 'x-api-key': key } : {} });
    const text = await r.text();
    return { status: r.status, headers: r.headers, body: text ? JSON.parse(text) : null };
  };
  try {
    await fn(get);
  } finally {
    srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
  }
}
const clock = (start = 0) => { const c = { t: start, now: () => c.t }; return c; };

test('counts down X-RateLimit-Remaining, then 429 with Retry-After', async () => {
  const c = clock(0);
  await withServer({ limit: 3, windowMs: 10000, now: c.now }, async (get) => {
    for (const left of ['2', '1', '0']) {
      const r = await get('/items', 'k1');
      assert.equal(r.status, 200);
      assert.equal(r.headers.get('x-ratelimit-limit'), '3');
      assert.equal(r.headers.get('x-ratelimit-remaining'), left);
    }
    c.t = 1500;
    const r = await get('/items', 'k1');
    assert.equal(r.status, 429);
    assert.match(r.headers.get('content-type') || '', /application\/json/);
    assert.equal(typeof r.body.error, 'string');
    assert.equal(r.headers.get('retry-after'), '9');
    assert.equal(r.headers.get('x-ratelimit-remaining'), '0');
  });
});
test('clients with different keys are counted apart', async () => {
  const c = clock(0);
  await withServer({ limit: 2, windowMs: 10000, now: c.now }, async (get) => {
    await get('/items', 'a');
    await get('/items', 'a');
    assert.equal((await get('/items', 'a')).status, 429);
    const b = await get('/items', 'b');
    assert.equal(b.status, 200);
    assert.equal(b.headers.get('x-ratelimit-remaining'), '1');
    assert.equal((await get('/items')).status, 200);
    assert.equal((await get('/items')).status, 200);
    assert.equal((await get('/items')).status, 429);
  });
});
test('a new window starts once windowMs has passed', async () => {
  const c = clock(0);
  await withServer({ limit: 2, windowMs: 10000, now: c.now }, async (get) => {
    await get('/items', 'k');
    await get('/items', 'k');
    c.t = 9999;
    const late = await get('/items', 'k');
    assert.equal(late.status, 429);
    assert.equal(late.headers.get('retry-after'), '1');
    c.t = 10000;
    const fresh = await get('/items', 'k');
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.get('x-ratelimit-remaining'), '1');
  });
});
test('the window starts at the first request, not on a clock boundary', async () => {
  const c = clock(9000);
  await withServer({ limit: 1, windowMs: 10000, now: c.now }, async (get) => {
    assert.equal((await get('/items', 'k')).status, 200);
    c.t = 12000;
    const r = await get('/items', 'k');
    assert.equal(r.status, 429);
    assert.equal(r.headers.get('retry-after'), '7');
    c.t = 19000;
    assert.equal((await get('/items', 'k')).status, 200);
  });
});
test('/health is never limited and does not count', async () => {
  const c = clock(0);
  await withServer({ limit: 1, windowMs: 10000, now: c.now }, async (get) => {
    for (let i = 0; i < 5; i++) assert.equal((await get('/health', 'k')).status, 200);
    const first = await get('/items', 'k');
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('x-ratelimit-remaining'), '0');
    assert.equal((await get('/items', 'k')).status, 429);
    assert.equal((await get('/health', 'k')).status, 200);
  });
});
test('404 answers count and carry the headers', async () => {
  const c = clock(0);
  await withServer({ limit: 2, windowMs: 10000, now: c.now }, async (get) => {
    const miss = await get('/nope', 'k');
    assert.equal(miss.status, 404);
    assert.equal(miss.headers.get('x-ratelimit-remaining'), '1');
    assert.equal((await get('/items/9', 'k')).status, 404);
    assert.equal((await get('/items/1', 'k')).status, 429);
  });
});
test('defaults and existing routes', async () => {
  await withServer(undefined, async (get) => {
    const r = await get('/items/2');
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { id: 2, name: 'pear' });
    assert.equal(r.headers.get('x-ratelimit-limit'), '60');
    assert.equal(r.headers.get('x-ratelimit-remaining'), '59');
  });
});
