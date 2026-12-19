const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server.js');

let srv, base;
test.before(async () => {
  srv = createServer();
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(async () => {
  srv.closeAllConnections();
  await new Promise((resolve) => srv.close(resolve));
});

async function call(method, path, body, { type = 'application/json', raw } = {}) {
  const init = { method, headers: {} };
  if (body !== undefined || raw !== undefined) {
    init.headers['content-type'] = type;
    init.body = raw !== undefined ? raw : JSON.stringify(body);
  }
  const r = await fetch(base + path, init);
  const text = await r.text();
  return { status: r.status, headers: r.headers, type: r.headers.get('content-type') || '', json: text ? JSON.parse(text) : null };
}

test('create trims, lower-cases, de-duplicates tags and sets Location', async () => {
  const r = await call('POST', '/contacts', { name: '  Ann Lee ', email: ' Ann@Example.COM ', tags: [' work', 'vip', 'work'] });
  assert.equal(r.status, 201);
  assert.match(r.type, /application\/json/);
  assert.deepEqual(r.json, { id: 1, name: 'Ann Lee', email: 'ann@example.com', tags: ['work', 'vip'] });
  assert.equal(r.headers.get('location'), '/contacts/1');
  const b = await call('POST', '/contacts', { name: 'Bob', email: 'bob@mail.example.org' });
  assert.equal(b.status, 201);
  assert.deepEqual(b.json, { id: 2, name: 'Bob', email: 'bob@mail.example.org', tags: [] });
});
test('field validation names the first bad field', async () => {
  const cases = [
    [{ email: 'x@y.zz' }, 'name'],
    [{ name: '   ', email: 'x@y.zz' }, 'name'],
    [{ name: 'a'.repeat(101), email: 'x@y.zz' }, 'name'],
    [{ name: 42, email: 'nope' }, 'name'],
    [{ name: 'Ok', email: 'a@b' }, 'email'],
    [{ name: 'Ok', email: 'a b@c.de' }, 'email'],
    [{ name: 'Ok', email: 'no-at.example.com' }, 'email'],
    [{ name: 'Ok', email: 'a@@b.cd' }, 'email'],
    [{ name: 'Ok', email: '@b.cd' }, 'email'],
    [{ name: 'Ok', email: 'a@b.' }, 'email'],
    [{ name: 'Ok', email: 'a@x.yz', tags: 'work' }, 'tags'],
    [{ name: 'Ok', email: 'a@x.yz', tags: ['1', '2', '3', '4', '5', '6'] }, 'tags'],
    [{ name: 'Ok', email: 'a@x.yz', tags: ['ok', ' '] }, 'tags'],
    [{ name: 'Ok', email: 'a@x.yz', tags: ['x'.repeat(21)] }, 'tags'],
    [{ name: 'Ok', email: 'a@x.yz', tags: [7] }, 'tags'],
  ];
  for (const [body, field] of cases) {
    const r = await call('POST', '/contacts', body);
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(r.json.field, field, JSON.stringify(body));
    assert.equal(typeof r.json.error, 'string');
  }
  const ok = await call('POST', '/contacts', { name: 'b'.repeat(100), email: 'edge@x.yz', tags: ['1', '2', '3', '4', 'y'.repeat(20)] });
  assert.equal(ok.status, 201);
  assert.equal((await call('DELETE', `/contacts/${ok.json.id}`)).status, 204);
});
test('bad JSON, non-object bodies and wrong content type', async () => {
  for (const raw of ['{nope', '[1,2]', '"text"', 'null', '']) {
    const r = await call('POST', '/contacts', undefined, { raw });
    assert.equal(r.status, 400, JSON.stringify(raw));
    assert.equal(typeof r.json.error, 'string');
  }
  const t = await call('POST', '/contacts', undefined, { type: 'text/plain', raw: JSON.stringify({ name: 'X', email: 'x@y.zz' }) });
  assert.equal(t.status, 415);
  const cs = await call('POST', '/contacts', { name: 'Cy', email: 'cy@x.yz' }, { type: 'application/json; charset=utf-8' });
  assert.equal(cs.status, 201);
  assert.equal((await call('DELETE', `/contacts/${cs.json.id}`)).status, 204);
});
test('duplicate emails are a 409, without case', async () => {
  assert.equal((await call('POST', '/contacts', { name: 'Ann Two', email: 'ANN@example.com' })).status, 409);
  const put = await call('PUT', '/contacts/2', { name: 'Bob', email: 'Ann@example.com' });
  assert.equal(put.status, 409);
  const keep = await call('PUT', '/contacts/2', { name: 'Bobby', email: 'BOB@mail.example.org', tags: ['friend'] });
  assert.equal(keep.status, 200);
  assert.deepEqual(keep.json, { id: 2, name: 'Bobby', email: 'bob@mail.example.org', tags: ['friend'] });
  const bad = await call('PUT', '/contacts/2', { name: '', email: 'bob@mail.example.org' });
  assert.equal(bad.status, 400);
  assert.equal(bad.json.field, 'name');
  assert.equal((await call('PUT', '/contacts/999', { name: 'Z', email: 'z@z.zz' })).status, 404);
});
test('list, filter by tag and get one', async () => {
  const all = await call('GET', '/contacts');
  assert.equal(all.status, 200);
  assert.deepEqual(all.json.map((c) => c.id), [1, 2]);
  assert.deepEqual((await call('GET', '/contacts?tag=vip')).json.map((c) => c.id), [1]);
  assert.deepEqual((await call('GET', '/contacts?tag=friend')).json.map((c) => c.id), [2]);
  assert.deepEqual((await call('GET', '/contacts?tag=none')).json, []);
  const one = await call('GET', '/contacts/1');
  assert.equal(one.status, 200);
  assert.equal(one.json.email, 'ann@example.com');
  for (const p of ['/contacts/999', '/contacts/abc', '/contacts/0', '/contacts/1.5']) {
    const r = await call('GET', p);
    assert.equal(r.status, 404, p);
    assert.equal(typeof r.json.error, 'string');
  }
});
test('delete answers 204, then 404', async () => {
  const c = await call('POST', '/contacts', { name: 'Temp', email: 'temp@x.yz' });
  assert.equal((await call('DELETE', `/contacts/${c.json.id}`)).status, 204);
  assert.equal((await call('GET', `/contacts/${c.json.id}`)).status, 404);
  assert.equal((await call('DELETE', `/contacts/${c.json.id}`)).status, 404);
  const again = await call('POST', '/contacts', { name: 'Temp again', email: 'TEMP@x.yz' });
  assert.equal(again.status, 201);
  assert.ok(again.json.id > c.json.id);
});
test('405 with Allow, and other paths are JSON 404s', async () => {
  const a = await call('DELETE', '/contacts');
  assert.equal(a.status, 405);
  assert.equal(a.headers.get('allow'), 'GET, POST');
  assert.equal(typeof a.json.error, 'string');
  const b = await call('POST', '/contacts/1', { name: 'X', email: 'x@y.zz' });
  assert.equal(b.status, 405);
  assert.equal(b.headers.get('allow'), 'GET, PUT, DELETE');
  const n = await call('GET', '/people');
  assert.equal(n.status, 404);
  assert.match(n.type, /application\/json/);
});
