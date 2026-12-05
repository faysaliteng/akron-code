'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('./server');

async function withServer(fn) {
  const server = createServer();
  assert.equal(server.listening, false);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const req = async (method, path, body) => {
    const opts = { method, headers: {} };
    if (body !== undefined) {
      opts.body = typeof body === 'string' ? body : JSON.stringify(body);
      opts.headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(base + path, opts);
    const text = await res.text();
    return {
      status: res.status,
      type: res.headers.get('content-type'),
      text,
      json: text ? JSON.parse(text) : undefined,
    };
  };
  try {
    await fn(req);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

function assertJsonError(r, status) {
  assert.equal(r.status, status);
  assert.equal(r.type, 'application/json');
  assert.equal(typeof r.json.error, 'string');
}

test('full CRUD flow', () =>
  withServer(async (req) => {
    let r = await req('GET', '/todos');
    assert.equal(r.status, 200);
    assert.equal(r.type, 'application/json');
    assert.deepEqual(r.json, []);

    r = await req('POST', '/todos', { title: 'a' });
    assert.equal(r.status, 201);
    assert.equal(r.type, 'application/json');
    assert.deepEqual(r.json, { id: 1, title: 'a', done: false });

    r = await req('POST', '/todos', { title: 'b' });
    assert.deepEqual(r.json, { id: 2, title: 'b', done: false });
    r = await req('POST', '/todos', { title: 'c' });
    assert.equal(r.json.id, 3);

    r = await req('GET', '/todos');
    assert.deepEqual(r.json.map((t) => t.title), ['a', 'b', 'c']);

    r = await req('PATCH', '/todos/2', { done: true });
    assert.equal(r.status, 200);
    assert.equal(r.type, 'application/json');
    assert.deepEqual(r.json, { id: 2, title: 'b', done: true });

    r = await req('PATCH', '/todos/2', { title: 'B' });
    assert.deepEqual(r.json, { id: 2, title: 'B', done: true });

    r = await req('PATCH', '/todos/1', { title: 'A', done: true });
    assert.deepEqual(r.json, { id: 1, title: 'A', done: true });

    r = await req('DELETE', '/todos/1');
    assert.equal(r.status, 204);
    assert.equal(r.text, '');

    r = await req('GET', '/todos');
    assert.deepEqual(r.json.map((t) => t.id), [2, 3]);

    // ids keep increasing after delete
    r = await req('POST', '/todos', { title: 'd' });
    assert.equal(r.json.id, 4);
    r = await req('GET', '/todos');
    assert.deepEqual(r.json.map((t) => t.id), [2, 3, 4]);
  }));

test('POST validation', () =>
  withServer(async (req) => {
    assertJsonError(await req('POST', '/todos', {}), 400);
    assertJsonError(await req('POST', '/todos', { title: '' }), 400);
    assertJsonError(await req('POST', '/todos', { title: '   ' }), 400);
    assertJsonError(await req('POST', '/todos', { title: 5 }), 400);
    assertJsonError(await req('POST', '/todos', { title: null }), 400);
    assertJsonError(await req('POST', '/todos', '{bad json'), 400);
    assertJsonError(await req('POST', '/todos', ''), 400);
    assertJsonError(await req('POST', '/todos', 'null'), 400);
    assertJsonError(await req('POST', '/todos', '[]'), 400);
    // nothing was created
    const r = await req('GET', '/todos');
    assert.deepEqual(r.json, []);
    const c = await req('POST', '/todos', { title: 'ok' });
    assert.equal(c.json.id, 1);
  }));

test('PATCH validation and 404s', () =>
  withServer(async (req) => {
    await req('POST', '/todos', { title: 'x' });
    assertJsonError(await req('PATCH', '/todos/1', { done: 'yes' }), 400);
    assertJsonError(await req('PATCH', '/todos/1', { done: 1 }), 400);
    assertJsonError(await req('PATCH', '/todos/1', { done: null }), 400);
    assertJsonError(await req('PATCH', '/todos/1', { title: '' }), 400);
    assertJsonError(await req('PATCH', '/todos/1', { title: 7 }), 400);
    assertJsonError(await req('PATCH', '/todos/1', 'not json'), 400);
    // failed patch with a valid title + invalid done must not partially apply
    assertJsonError(await req('PATCH', '/todos/1', { title: 'new', done: 'no' }), 400);
    let r = await req('GET', '/todos');
    assert.deepEqual(r.json, [{ id: 1, title: 'x', done: false }]);

    assertJsonError(await req('PATCH', '/todos/99', { done: true }), 404);
    assertJsonError(await req('DELETE', '/todos/99'), 404);
    assertJsonError(await req('PATCH', '/todos/abc', { done: true }), 404);
    assertJsonError(await req('DELETE', '/todos/0'), 404);
    await req('DELETE', '/todos/1');
    assertJsonError(await req('DELETE', '/todos/1'), 404);
  }));

test('unknown routes return JSON 404', () =>
  withServer(async (req) => {
    assertJsonError(await req('GET', '/'), 404);
    assertJsonError(await req('GET', '/nope'), 404);
    assertJsonError(await req('PUT', '/todos'), 404);
    assertJsonError(await req('DELETE', '/todos'), 404);
    assertJsonError(await req('GET', '/todos/1/extra'), 404);
    // query string does not break routing
    const r = await req('GET', '/todos?x=1');
    assert.equal(r.status, 200);
  }));

test('each createServer has its own store', async () => {
  await withServer(async (req) => { await req('POST', '/todos', { title: 'a' }); });
  await withServer(async (req) => {
    const r = await req('POST', '/todos', { title: 'b' });
    assert.equal(r.json.id, 1);
  });
});
