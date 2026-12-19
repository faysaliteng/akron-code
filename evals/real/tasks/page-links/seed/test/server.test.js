const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');

const articles = [
  { id: 1, title: 'Hello', tags: ['news'] },
  { id: 2, title: 'Node streams', tags: ['js', 'node'] },
  { id: 3, title: 'CSS grid', tags: ['css'] },
];

let srv, base;
test.before(async () => {
  srv = createServer(articles);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => new Promise((resolve) => srv.close(resolve)));

test('lists articles', async () => {
  const r = await fetch(base + '/articles');
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).map((a) => a.id), [1, 2, 3]);
});

test('filters by tag', async () => {
  const r = await fetch(base + '/articles?tag=js');
  assert.deepEqual((await r.json()).map((a) => a.id), [2]);
});

test('one article', async () => {
  assert.equal((await fetch(base + '/articles/3')).status, 200);
  assert.equal((await fetch(base + '/articles/9')).status, 404);
});
