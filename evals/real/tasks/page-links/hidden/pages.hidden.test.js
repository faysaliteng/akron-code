const test = require('node:test');
const assert = require('node:assert/strict');
const { createServer } = require('../server.js');

// 25 articles; every third one (3, 6, ... 24) is tagged js: 8 in all.
const articles = Array.from({ length: 25 }, (_, i) => ({ id: i + 1, title: `Post ${i + 1}`, tags: (i + 1) % 3 === 0 ? ['js'] : ['misc'] }));
const many = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, title: `P${i + 1}`, tags: [] }));

let srv, srvMany, base, baseMany;
test.before(async () => {
  srv = createServer(articles);
  srvMany = createServer(many);
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  await new Promise((resolve) => srvMany.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${srv.address().port}`;
  baseMany = `http://127.0.0.1:${srvMany.address().port}`;
});
test.after(async () => {
  srv.closeAllConnections();
  srvMany.closeAllConnections();
  await new Promise((resolve) => srv.close(resolve));
  await new Promise((resolve) => srvMany.close(resolve));
});

// { rel: { path, params } } from a Link header.
function links(header) {
  const out = {};
  for (const part of (header || '').split(',')) {
    const m = /<([^>]+)>\s*;\s*rel="?([a-z]+)"?/.exec(part.trim());
    if (!m) continue;
    const u = new URL(m[1], 'http://x.test');
    out[m[2]] = { path: u.pathname, params: Object.fromEntries(u.searchParams) };
  }
  return out;
}
async function get(path, root = base) {
  const r = await fetch(root + path);
  const text = await r.text();
  return { status: r.status, total: r.headers.get('x-total-count'), links: links(r.headers.get('link')), type: r.headers.get('content-type') || '', body: text ? JSON.parse(text) : null };
}
const ids = (r) => r.body.map((a) => a.id);

test('defaults: first page of 10 with next, first and last', async () => {
  const r = await get('/articles');
  assert.equal(r.status, 200);
  assert.deepEqual(ids(r), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  assert.equal(r.total, '25');
  assert.deepEqual(r.links.next, { path: '/articles', params: { page: '2', per_page: '10' } });
  assert.deepEqual(r.links.first.params, { page: '1', per_page: '10' });
  assert.deepEqual(r.links.last.params, { page: '3', per_page: '10' });
  assert.equal(r.links.prev, undefined);
});
test('middle and last pages', async () => {
  const mid = await get('/articles?page=2&per_page=10');
  assert.deepEqual(ids(mid), [11, 12, 13, 14, 15, 16, 17, 18, 19, 20]);
  assert.equal(mid.links.prev.params.page, '1');
  assert.equal(mid.links.next.params.page, '3');
  const last = await get('/articles?per_page=10&page=3');
  assert.deepEqual(ids(last), [21, 22, 23, 24, 25]);
  assert.equal(last.links.next, undefined);
  assert.equal(last.links.prev.params.page, '2');
  assert.equal(last.links.last.params.page, '3');
});
test('tag filter is applied first and kept in the links', async () => {
  const r = await get('/articles?tag=js&per_page=3&page=2');
  assert.deepEqual(ids(r), [12, 15, 18]);
  assert.equal(r.total, '8');
  assert.deepEqual(r.links.next, { path: '/articles', params: { tag: 'js', page: '3', per_page: '3' } });
  assert.deepEqual(r.links.prev.params, { tag: 'js', page: '1', per_page: '3' });
  assert.deepEqual(r.links.last.params, { tag: 'js', page: '3', per_page: '3' });
});
test('bad page or per_page is a JSON 400', async () => {
  for (const q of ['page=0', 'page=abc', 'per_page=0', 'per_page=-5', 'page=1.5', 'per_page=ten']) {
    const r = await get('/articles?' + q);
    assert.equal(r.status, 400, q);
    assert.match(r.type, /application\/json/);
    assert.equal(typeof r.body.error, 'string');
  }
});
test('per_page above 100 is treated as 100', async () => {
  const r = await get('/articles?per_page=500', baseMany);
  assert.equal(r.body.length, 100);
  assert.equal(r.total, '120');
  assert.deepEqual(r.links.next.params, { page: '2', per_page: '100' });
  assert.deepEqual(r.links.last.params, { page: '2', per_page: '100' });
});
test('past the last page and no matches', async () => {
  const past = await get('/articles?page=9');
  assert.equal(past.status, 200);
  assert.deepEqual(past.body, []);
  assert.equal(past.total, '25');
  assert.equal(past.links.next, undefined);
  assert.equal(past.links.last.params.page, '3');
  const none = await get('/articles?tag=nothing');
  assert.deepEqual(none.body, []);
  assert.equal(none.total, '0');
  assert.equal(none.links.first.params.page, '1');
  assert.equal(none.links.last.params.page, '1');
  assert.equal(none.links.next, undefined);
  assert.equal(none.links.prev, undefined);
});
test('single article route still works', async () => {
  const r = await get('/articles/7');
  assert.equal(r.status, 200);
  assert.equal(r.body.title, 'Post 7');
  assert.equal((await get('/articles/99')).status, 404);
});
