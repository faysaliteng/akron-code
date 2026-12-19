const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('./server');

let srv, base;
test.before(async () => {
  srv = createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => {
  srv.closeAllConnections();
  return new Promise((resolve) => srv.close(resolve));
});

const post = (body, type = 'application/json') => fetch(base + '/contacts', { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) });

test('create and read back', async () => {
  const r = await post({ name: ' Ann ', email: 'ANN@x.io', tags: ['a', 'a'] });
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { id: 1, name: 'Ann', email: 'ann@x.io', tags: ['a'] });
  assert.equal((await fetch(base + '/contacts/1')).status, 200);
});

test('validation, conflicts and content type', async () => {
  const bad = await post({ name: 'B', email: 'nope' });
  assert.equal(bad.status, 400);
  assert.equal((await bad.json()).field, 'email');
  assert.equal((await post({ name: 'C', email: 'ann@X.io' })).status, 409);
  assert.equal((await post({ name: 'D', email: 'd@x.io' }, 'text/plain')).status, 415);
});

test('405 and 404', async () => {
  const r = await fetch(base + '/contacts', { method: 'PATCH' });
  assert.equal(r.status, 405);
  assert.equal(r.headers.get('allow'), 'GET, POST');
  assert.equal((await fetch(base + '/contacts/x')).status, 404);
});
