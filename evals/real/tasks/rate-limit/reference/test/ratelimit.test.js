const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');

test('limits per key with a fake clock', async () => {
  let t = 0;
  const srv = createServer({ limit: 2, windowMs: 5000, now: () => t });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const get = (path, key = 'k') => fetch(base + path, { headers: { 'x-api-key': key } });
  try {
    assert.equal((await get('/items')).headers.get('x-ratelimit-remaining'), '1');
    assert.equal((await get('/items')).status, 200);
    t = 1200;
    const limited = await get('/items');
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '4');
    assert.equal((await get('/health')).status, 200);
    assert.equal((await get('/items', 'other')).status, 200);
    t = 5000;
    assert.equal((await get('/items')).status, 200);
  } finally {
    srv.closeAllConnections();
    await new Promise((resolve) => srv.close(resolve));
  }
});
