const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server.js');

let srv, base;
test.before(async () => { srv = createServer(); await new Promise((r) => srv.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${srv.address().port}`; });
test.after(() => new Promise((r) => srv.close(r)));
const req = async (method, path, body, raw) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, body: raw !== undefined ? raw : (body === undefined ? undefined : JSON.stringify(body)) });
  const text = await r.text();
  return { status: r.status, type: r.headers.get('content-type') || '', json: text ? JSON.parse(text) : null };
};

test('create, list, ids from 1', async () => {
  const a = await req('POST', '/todos', { title: 'milk' });
  assert.equal(a.status, 201); assert.match(a.type, /application\/json/);
  assert.deepEqual(a.json, { id: 1, title: 'milk', done: false });
  await req('POST', '/todos', { title: 'bread' });
  const l = await req('GET', '/todos');
  assert.equal(l.status, 200); assert.deepEqual(l.json.map((t) => t.title), ['milk', 'bread']);
});
test('validation', async () => {
  for (const body of [{}, { title: '' }, { title: 5 }]) assert.equal((await req('POST', '/todos', body)).status, 400);
  const bad = await req('POST', '/todos', undefined, '{nope');
  assert.equal(bad.status, 400); assert.ok(bad.json && bad.json.error);
});
test('patch and delete', async () => {
  const p = await req('PATCH', '/todos/1', { done: true });
  assert.equal(p.status, 200); assert.equal(p.json.done, true); assert.equal(p.json.title, 'milk');
  assert.equal((await req('PATCH', '/todos/1', { done: 'yes' })).status, 400);
  assert.equal((await req('DELETE', '/todos/2')).status, 204);
  assert.equal((await req('DELETE', '/todos/2')).status, 404);
  assert.equal((await req('PATCH', '/todos/999', { done: true })).status, 404);
});
test('unknown route is a JSON 404', async () => {
  const r = await req('GET', '/nope');
  assert.equal(r.status, 404); assert.match(r.type, /application\/json/);
});
