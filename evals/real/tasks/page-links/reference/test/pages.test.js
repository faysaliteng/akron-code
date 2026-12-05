const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server');

const articles = Array.from({ length: 7 }, (_, i) => ({ id: i + 1, title: `A${i + 1}`, tags: i % 2 ? ['js'] : [] }));

let srv, base;
test.before(async () => {
  srv = createServer(articles);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${srv.address().port}`;
});
test.after(() => {
  srv.closeAllConnections();
  return new Promise((resolve) => srv.close(resolve));
});

test('pages, total and links', async () => {
  const r = await fetch(base + '/articles?per_page=3&page=2');
  assert.deepEqual((await r.json()).map((a) => a.id), [4, 5, 6]);
  assert.equal(r.headers.get('x-total-count'), '7');
  const link = r.headers.get('link');
  assert.match(link, /<\/articles\?page=3&per_page=3>; rel="next"/);
  assert.match(link, /<\/articles\?page=1&per_page=3>; rel="prev"/);
  assert.match(link, /<\/articles\?page=3&per_page=3>; rel="last"/);
});

test('tag kept in links', async () => {
  const r = await fetch(base + '/articles?tag=js&per_page=2');
  assert.equal(r.headers.get('x-total-count'), '3');
  assert.match(r.headers.get('link'), /<\/articles\?tag=js&page=2&per_page=2>; rel="next"/);
});

test('bad values', async () => {
  assert.equal((await fetch(base + '/articles?page=0')).status, 400);
  assert.equal((await fetch(base + '/articles?per_page=x')).status, 400);
});
