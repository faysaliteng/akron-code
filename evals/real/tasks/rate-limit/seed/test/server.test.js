const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');

let srv, base;
test.before(async () => {
  srv = createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => new Promise((resolve) => srv.close(resolve)));

test('health', async () => {
  const r = await fetch(base + '/health');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { ok: true });
});

test('items', async () => {
  const r = await fetch(base + '/items/2');
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { id: 2, name: 'pear' });
  assert.equal((await fetch(base + '/items/9')).status, 404);
});
