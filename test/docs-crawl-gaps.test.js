'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// @docs: what can come between a crawl and its end. The network goes away, Akron is killed, the clock is set back, another
// Akron lists or removes the same docs in that very moment. None of it may lose pages, call half an index ready, or
// leave docs that nobody crawls and nobody can remove. Every moment is made here on purpose (a request that is counted,
// a statement that is waited for), none is a matter of how fast the machine is.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const di = require('../electron/docs-index');
const { openNative } = require('../electron/ide/native-sqlite');

const MOD = JSON.stringify(path.join(__dirname, '..', 'electron', 'docs-index.js'));
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (ok, what, ms = 20000) => { const t0 = Date.now(); while (!ok()) { if (Date.now() - t0 > ms) throw new Error('waited in vain: ' + what); await nap(5); } };
const html = (word, k, links) => `<html><head><title>${word} ${k}</title></head><body><h1>${word} ${k}</h1><p>${`${word} number ${k} explains how things work here. `.repeat(3)}</p>${links.map((l) => `<a href="${l}">on</a>`).join('')}</body></html>`;
const pageNo = (url) => Number((/p(\d+)$/.exec(url) || [0, 0])[1]);

/** A data folder of its own for this process and the ones it starts. */
async function inHome(run) {
  const before = process.env.AUTOBOT_HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-docs-gap-'));
  process.env.AUTOBOT_HOME = home;
  try { await run(home); } finally { di.closeDb(); process.env.AUTOBOT_HOME = before; fs.rmSync(home, { recursive: true, force: true }); }
}
const sql = (home, run) => { const o = openNative(path.join(home, 'docs-index', 'docs.db')); try { return run(o.db); } finally { o.db.close(); } };
const row = (home) => ({ ...sql(home, (d) => d.prepare('SELECT * FROM sources').get()) });
const urls = (home) => sql(home, (d) => d.prepare('SELECT url FROM pages ORDER BY id').all().map((r) => r.url));

/** A real site on this computer: `count` pages in a row, each with a link to the next. `w.answer(k, res)` may take over. */
async function site(word, count) {
  const w = { log: [], word, answer: null };
  const server = http.createServer(async (req, res) => {
    w.log.push(req.url);
    if (req.url === '/robots.txt') { res.writeHead(404); return res.end(); }
    const k = pageNo(req.url);
    if (w.answer && await w.answer(k, res)) return undefined;
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(html(w.word, k, k < count - 1 ? [`p${k + 1}`] : []));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  w.url = `http://127.0.0.1:${server.address().port}/docs/`;
  w.close = () => { server.closeAllConnections(); server.close(); };
  return w;
}
/** Another Akron: a process of its own with the same data folder. `first` runs before docs-index is loaded. */
function akron(code, first = '') {
  const c = spawn(process.execPath, ['-e', `${first}\nconst d = require(${MOD}); const say = (...a) => console.log(a.join(' ')); (async () => { ${code} })().catch((e) => say('THREW', e.message)).finally(() => d.closeDb());`], { env: { ...process.env }, stdio: ['ignore', 'pipe', 'inherit'] });
  c.out = ''; c.stdout.on('data', (b) => { c.out += b; });
  c.done = new Promise((r) => c.on('close', r));
  return c;
}
/** The same, but this process stands still until it has ended. */
const akronNow = (code) => execFileSync(process.execPath, ['-e', `const d = require(${MOD}); ${code}; d.closeDb();`], { env: { ...process.env }, encoding: 'utf8' });

const BASE = 'https://docs.example.com/d/';
/** A made-up network: the start page links to all others (or `row`: each page to the next). `net.down` takes it away. */
function network(count, { inRow = false, robots = () => new Response('', { status: 404 }) } = {}) {
  const net = { down: false, log: [], got: [], robots, dead: () => false };
  const links = (k) => (inRow ? (k < count - 1 ? [`p${k + 1}`] : []) : (k === 0 ? Array.from({ length: count - 1 }, (_, i) => `p${i + 1}`) : []));
  net.fetchImpl = async (url) => {
    net.log.push(url);
    if (net.onAsk) net.onAsk(url);
    if (net.down || net.dead(url)) throw new TypeError('fetch failed');
    net.got.push(url);
    if (url.endsWith('/robots.txt')) return net.robots();
    return new Response(html('word', pageNo(url), links(pageNo(url))), { status: 200, headers: { 'content-type': 'text/html' } });
  };
  net.how = { fetchImpl: net.fetchImpl, lookup: async () => [{ address: '93.184.216.34', family: 4 }], delayMs: 0, pauseMs: 1, retryMs: 600000 };
  net.asked = () => net.log.filter((u) => !u.endsWith('/robots.txt'));
  net.twice = () => net.got.filter((u, i) => !u.endsWith('/robots.txt') && net.got.indexOf(u) !== i);
  return net;
}
const all = (count) => [BASE, ...Array.from({ length: count - 1 }, (_, i) => `${BASE}p${i + 1}`)].sort();

// ---------- the name ----------

test('name: a long name with a separator at its 40th character can be crawled, used, stopped and removed', { timeout: 60000 }, () => inHome(async () => {
  const long = 'The complete reference manual of Python 3 library';
  for (const n of [long, `${'a'.repeat(39)} b`, `${'a'.repeat(38)}-.b`, `--${'a'.repeat(50)}`, ' React Docs! ', '...', 'x'.repeat(90)]) {
    assert.equal(di.slugName(di.slugName(n)), di.slugName(n), 'the name of a name is the same name: ' + n);
    assert.ok(di.slugName(n).length <= 40);
  }
  const net = network(3);
  const r = await di.addSource({ name: long, url: BASE, wait: true, ...net.how });
  assert.deepEqual([r.ok, r.source && r.source.status, r.source && r.source.pages], [true, 'ready', 3], r.error);
  const { name } = di.listSources()[0];
  assert.equal((await di.reindexSource(name, { wait: true, ...net.how })).ok, true);
  assert.match(di.contextFor(name, 'word number').text, /Top passages/);
  di.removeSource(name);
  assert.deepEqual(di.listSources(), []);
}));

test('name: docs stored by an older version under a name that ends in a dash are not stuck', { timeout: 60000 }, () => inHome(async (home) => {
  const old = 'the-complete-reference-manual-of-python-';
  const store = (status) => sql(home, (d) => d.prepare('INSERT INTO sources (name, url, prefix, status, max_pages, created_at) VALUES (?, ?, ?, ?, 150, 1)').run(old, BASE, BASE, status));
  const net = network(3);
  di.listSources();
  store('interrupted');
  assert.deepEqual((await di.resumeInterrupted({ only: old, ...net.how })).resumed, [{ name: old, ok: true, pages: 3 }]);
  assert.equal((await di.reindexSource(old, { wait: true, ...net.how })).ok, true);
  assert.match(di.contextFor(old, 'word number').text, /Top passages/);
  sql(home, (d) => d.prepare("UPDATE sources SET status = 'indexing', crawler = '999999:x', beat_at = ?").run(Date.now()));
  di.stopSource(old);
  assert.equal(di.getSource(old).status, 'stopped');
  di.removeSource(old);
  assert.deepEqual(di.listSources(), []);
}));

// ---------- killed ----------

test('killed before the first page of a re-index: the next Akron crawls again, and until then the old index is the old one', { timeout: 60000 }, () => inHome(async (home) => {
  const w = await site('oldword', 5);
  const resume = "const r = await d.resumeInterrupted({ delayMs: 0 }); const s = d.getSource('x'); say(r.resumed.length, s.status, s.pages);";
  const killAtFirstPage = async () => {
    const from = w.log.length;
    w.answer = () => new Promise(() => {}); // the start page is never answered
    const c = akron("await d.reindexSource('x', { wait: true, delayMs: 0 });");
    await until(() => w.log.length >= from + 2, 'robots.txt and the start page');
    c.kill('SIGKILL'); await c.done;
    w.answer = null; w.log.length = 0; w.word = 'newword';
  };
  const words = () => sql(home, (d) => ['oldword', 'newword'].map((x) => d.prepare('SELECT COUNT(*) AS n FROM chunks WHERE body LIKE ?').get(`%${x}%`).n > 0));
  try {
    const c1 = akron(`await d.addSource({ name: 'x', url: '${w.url}', wait: true, delayMs: 0 }); say(d.getSource('x').status, d.getSource('x').pages);`);
    await c1.done; assert.equal(c1.out, 'ready 5\n');

    await killAtFirstPage();
    w.answer = (k, res) => { res.writeHead(500); res.end(); return true; }; // and now the site has a fault
    const c2 = akron(resume); await c2.done;
    assert.equal(c2.out, '1 ready 5\n', 'what it was before the re-index');
    assert.deepEqual(words(), [true, false]);

    await killAtFirstPage();
    const c3 = akron(resume); await c3.done;
    assert.equal(c3.out, '1 ready 5\n');
    assert.deepEqual(w.log, ['/robots.txt', '/docs/', '/docs/p1', '/docs/p2', '/docs/p3', '/docs/p4'], 'every page was asked for again');
    assert.deepEqual(words(), [false, true]);
  } finally { w.close(); }
}));

test('killed right after a page was saved: the rest of the site is still found', { timeout: 60000 }, () => inHome(async (home) => {
  const w = await site('alpha', 8);
  try {
    for (const nth of [1, 4]) {
      w.log.length = 0;
      const c1 = akron(`await d.addSource({ name: 'x', url: '${w.url}', wait: true, delayMs: 0 });`, `
        const { DatabaseSync } = require('node:sqlite'); const exec = DatabaseSync.prototype.exec; let n = 0;
        DatabaseSync.prototype.exec = function (q) { const r = exec.call(this, q); if (q === 'COMMIT' && ++n === ${nth}) process.kill(process.pid, 'SIGKILL'); return r; };`);
      await c1.done;
      assert.equal(urls(home).length, nth, 'so many pages were saved');
      const c2 = akron("await d.resumeInterrupted({ delayMs: 0 }); const s = d.getSource('x'); say(s.status, s.pages); d.removeSource('x');");
      await c2.done;
      assert.equal(c2.out, 'ready 8\n');
      const asked = w.log.filter((u) => u !== '/robots.txt');
      assert.equal(asked.length, new Set(asked).size, 'no page was fetched twice');
    }
  } finally { w.close(); }
}));

// ---------- the network goes away ----------

test('no answer for a moment in the middle of a crawl (the laptop wakes up): no page is lost', { timeout: 60000 }, () => inHome(async (home) => {
  for (const inRow of [false, true]) {
    const net = network(20, { inRow });
    net.onAsk = () => { net.down = net.log.length >= 8 && net.log.length < 11; }; // three requests in a row
    const r = await di.addSource({ name: 'gap', url: BASE, wait: true, ...net.how });
    assert.deepEqual([r.ok, r.source.status, r.source.pages, r.source.skipped, r.source.error], [true, 'ready', 20, 0, '']);
    assert.deepEqual(urls(home).sort(), all(20));
    assert.deepEqual(net.twice(), []);
    di.removeSource('gap');
  }
}));

test('no answer for longer: the crawl waits with its frontier and goes on by itself when the network is back', { timeout: 60000 }, () => inHome(async (home) => {
  const net = network(20);
  net.onAsk = () => { if (net.log.length === 8) net.down = true; };
  const r = await di.addSource({ name: 'gap', url: BASE, wait: true, ...net.how, retryMs: 20 });
  // robots.txt and six pages were answered, then five in a row were not.
  assert.deepEqual([r.ok, r.source.status, r.source.pages, r.source.skipped, net.log.length], [false, 'interrupted', 6, 0, 12]);
  assert.match(r.source.error, /gives no answer.*tries again by itself/);
  assert.deepEqual([...urls(home), ...JSON.parse(row(home).frontier).queue].sort(), all(20), 'what is not saved is still to be fetched');
  assert.match(di.contextFor('gap', 'word number', { resumeOpts: { ...net.how, retryMs: 20 } }).text, /the site gave no answer; it is tried again in the background/);
  await di.resumeInterrupted({ only: 'gap', ...net.how, retryMs: 20 });
  assert.equal(di.getSource('gap').status, 'interrupted');
  net.onAsk = null; net.down = false;
  await until(() => di.getSource('gap').status === 'ready', 'the crawl to go on by itself'); // nobody calls anything here
  assert.deepEqual(urls(home).sort(), all(20));
  assert.deepEqual(net.twice(), []);
  assert.equal(di.getSource('gap').error, '');
}));

test('another Akron tries the docs that wait, and quits: this one still goes on by itself', { timeout: 60000 }, () => inHome(async (home) => {
  const net = network(8);
  net.onAsk = () => { if (net.log.length === 5) net.down = true; };
  await di.addSource({ name: 'x', url: BASE, wait: true, ...net.how, retryMs: 20 });
  sql(home, (d) => d.prepare("UPDATE sources SET status = 'indexing', crawler = ?, beat_at = ?").run(`${process.ppid}:other`, Date.now()));
  net.onAsk = null; net.down = false;
  const asked = net.log.length;
  await nap(200); // the time for a try has come and gone
  assert.equal(net.log.length, asked, 'the other one is at it');
  sql(home, (d) => d.prepare("UPDATE sources SET crawler = '999999:gone'").run());
  await until(() => di.getSource('x').status === 'ready', 'the crawl to go on by itself');
  assert.deepEqual(urls(home).sort(), all(8));
}));

test('a site that is gone is not asked for ever: ever more seldom, then the crawl ends with the pages it has', { timeout: 60000 }, () => inHome(async () => {
  const net = network(20);
  net.onAsk = () => { if (net.log.length === 8) net.down = true; };
  await di.addSource({ name: 'gone', url: BASE, wait: true, ...net.how, retryMs: 1 });
  await until(() => di.getSource('gone').status !== 'interrupted' && di.getSource('gone').status !== 'indexing', 'the end');
  assert.deepEqual([di.getSource('gone').status, di.getSource('gone').pages], ['partial', 6]);
  assert.match(di.getSource('gone').error, /has given up; re-index/);
  assert.ok(net.log.length <= 12 + 30, 'one request for each further try: ' + net.log.length);
  const asked = net.log.length;
  await di.resumeInterrupted({ ...net.how }); await nap(50);
  assert.equal(net.log.length, asked, 'and then none');

  // Somebody who uses these docs without a network for a whole day does not use up the tries.
  net.down = false; net.onAsk = null;
  assert.equal((await di.reindexSource('gone', { wait: true, ...net.how })).ok, true);
  net.dead = (u) => !u.endsWith('robots.txt');
  await di.reindexSource('gone', { wait: true, ...net.how });
  net.down = true;
  for (let i = 0; i < 40; i++) { di.contextFor('gone', 'word', { resumeOpts: net.how }); await di.resumeInterrupted(net.how); }
  assert.equal(di.getSource('gone').status, 'interrupted');
  assert.equal(di.search('gone', 'word number').hits.length > 0, true, 'the old index is there all the time');
}));

test('a page that never answers, on a site that does, keeps nobody waiting and is skipped in the end', { timeout: 60000 }, () => inHome(async (home) => {
  const net = network(20);
  net.dead = (u) => u.endsWith('/p3');
  await di.addSource({ name: 'one', url: BASE, wait: true, ...net.how, retryMs: 1 });
  assert.deepEqual(urls(home).sort(), all(20).filter((u) => !u.endsWith('/p3')), 'the others are there after the first crawl');
  await until(() => di.getSource('one').status === 'ready', 'the end');
  assert.deepEqual([di.getSource('one').pages, di.getSource('one').skipped], [19, 1]);
  assert.ok(net.asked().filter((u) => u.endsWith('/p3')).length > 5, 'it was asked for more than once');
  assert.deepEqual(net.twice(), []);
}));

test('a site that says "not now" (HTTP 429, 503) in the middle of a crawl is asked again: no page is lost', { timeout: 60000 }, () => inHome(async (home) => {
  for (const status of [429, 503]) {
    // Three times in a row; then for longer than the crawl waits.
    for (const times of [3, 8]) {
      const net = network(20);
      let no = 0;
      const plain = net.how.fetchImpl;
      const fetchImpl = async (u, o) => (/p[3-9]$/.test(u) && no < times ? (no++, new Response('later', { status })) : plain(u, o));
      const r = await di.addSource({ name: 'busy', url: BASE, wait: true, ...net.how, fetchImpl, retryMs: 300 });
      if (times === 8) assert.match(r.source.error, new RegExp(`asks for a pause \\(HTTP ${status}\\); the pages so far are kept\\. Akron tries again by itself\\.`));
      await until(() => di.getSource('busy').status === 'ready', 'the end');
      assert.deepEqual([di.getSource('busy').pages, di.getSource('busy').skipped], [20, 0]);
      assert.deepEqual(urls(home).sort(), all(20));
      di.removeSource('busy');
    }
  }
}));

test('Settings: docs that wait for their site can be stopped there, and the list says when they are done', () => {
  const card = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'DocsIndexCard.jsx'), 'utf8');
  assert.match(card, /s\.running \|\| s\.status === 'indexing' \|\| s\.status === 'interrupted'\s+\? <button[^\n]+docsStop/);
  assert.match(card, /setInterval\(load, busy \? 1500 : 15000\)/);
  const row = require('../electron/net-policy').CONNECTIONS.find((c) => c.id === 'docsIndexing');
  assert.match(row.when, /got no answer from the site, carries on/);
});

test('Stop works at once while a crawl waits for the network, from here and from another Akron, and it is not tried again', { timeout: 60000 }, () => inHome(async (home) => {
  const TEN_MINUTES = 600000;
  const net = network(20);
  net.onAsk = () => { if (net.log.length === 5) net.down = true; };
  // In the pause between two requests.
  const job = di.addSource({ name: 'x', url: BASE, wait: true, ...net.how, pauseMs: TEN_MINUTES });
  await until(() => net.down, 'the network to go'); await nap(20);
  di.stopSource('x');
  const r = await job;
  assert.deepEqual([r.ok, r.error, r.source.status, r.source.pages], [false, 'Stopped.', 'stopped', 3]);

  // The same, and another Akron is asked.
  const c = akron(`
    let n = 0; const fetchImpl = async (u) => { if (u.endsWith('robots.txt')) return new Response('', { status: 404 }); if (++n > 2) { say('AWAY'); throw new TypeError('fetch failed'); }
      return new Response(${JSON.stringify(html('word', 1, ['p1', 'p2', 'p3', 'p4']))}, { status: 200, headers: { 'content-type': 'text/html' } }); };
    const r = await d.addSource({ name: 'y', url: '${BASE}', wait: true, fetchImpl, lookup: async () => [{ address: '93.184.216.34', family: 4 }], delayMs: 0, pauseMs: ${TEN_MINUTES} });
    say(r.error, r.source.status, r.source.pages);`);
  await until(() => /AWAY/.test(c.out), 'the other network to go');
  di.stopSource('y'); await c.done;
  assert.equal(c.out, 'AWAY\nStopped. stopped 2\n');
  di.removeSource('y');

  // Between two tries nobody crawls: Stop ends the waiting. A re-index that had not begun leaves the docs as they were.
  net.down = false; net.onAsk = null;
  await di.reindexSource('x', { wait: true, ...net.how });
  net.dead = (u) => !u.endsWith('robots.txt');
  await di.reindexSource('x', { wait: true, ...net.how, retryMs: 1000 });
  assert.equal(di.getSource('x').status, 'interrupted');
  const asked = net.log.length;
  akronNow("d.stopSource('x')");
  assert.deepEqual([di.getSource('x').status, di.getSource('x').pages, di.getSource('x').error, row(home).frontier], ['ready', 20, '', null]);
  await nap(1200);
  assert.equal(net.log.length, asked, 'no further try');

  // Another Akron's Stop comes with the very last request before the crawl gives up.
  net.dead = () => false; const from = net.log.length;
  net.onAsk = () => { const n = net.log.length - from; if (n > 4) net.down = true; if (n === 9) sql(home, (d) => d.prepare("UPDATE sources SET wish = 'stop'").run()); };
  await di.reindexSource('x', { wait: true, ...net.how });
  assert.equal(net.log.length - from, 9);
  assert.deepEqual([di.getSource('x').status, di.getSource('x').pages, row(home).frontier], ['stopped', 3, null]);
}));

test('docs that wait for the network do not keep a command from ending', { timeout: 60000 }, () => inHome(async (home) => {
  const c = spawn(process.execPath, ['-e', `const d = require(${MOD}); let n = 0;
    const fetchImpl = async (u) => { if (++n > 2) throw new TypeError('fetch failed'); return u.endsWith('robots.txt') ? new Response('', { status: 404 }) : new Response(${JSON.stringify(html('word', 0, ['p1']))}, { status: 200, headers: { 'content-type': 'text/html' } }); };
    d.addSource({ name: 'x', url: '${BASE}', wait: true, fetchImpl, lookup: async () => [{ address: '93.184.216.34', family: 4 }], delayMs: 0, pauseMs: 1 });`], { env: { ...process.env }, stdio: ['ignore', 'ignore', 'inherit'] });
  let over = false; c.on('close', () => { over = true; });
  try { await until(() => over, 'the end of the command'); } finally { c.kill('SIGKILL'); }
  assert.equal(row(home).status, 'interrupted');
}));

// ---------- robots.txt without an answer ----------

test('an interrupted crawl that is resumed without a network, or while robots.txt fails, keeps what is still to do', { timeout: 60000 }, () => inHome(async (home) => {
  const net = network(20);
  const half = (queue = all(20).slice(-10)) => {
    sql(home, (d) => {
      for (const u of queue) for (const q of ['vecs WHERE id IN (SELECT rowid FROM chunks WHERE url = ?)', 'chunks WHERE url = ?', 'pages WHERE url = ?']) d.prepare('DELETE FROM ' + q).run(u);
      d.prepare("UPDATE sources SET status = 'interrupted', pages = 10, frontier = ?, error = NULL").run(JSON.stringify({ queue }));
    });
    return queue;
  };
  await di.addSource({ name: 'x', url: BASE, wait: true, ...net.how });
  for (const away of [() => { net.down = true; }, () => { net.robots = () => new Response('', { status: 503 }); }]) {
    const queue = half(); net.got.length = 0; net.log.length = 0;
    away();
    const r = await di.resumeInterrupted({ ...net.how, retryMs: 20 });
    assert.deepEqual(r.resumed, [{ name: 'x', ok: false, pages: 10 }]);
    assert.deepEqual([di.getSource('x').status, di.getSource('x').pages, JSON.parse(row(home).frontier).queue], ['interrupted', 10, queue]);
    assert.match(di.getSource('x').error, /robots\.txt .* could not be read .*tries again by itself/);
    assert.deepEqual(net.asked(), [], 'no page without its robots.txt');
    net.down = false; net.robots = () => new Response('', { status: 404 });
    await until(() => di.getSource('x').status === 'ready', 'the crawl to go on by itself');
    assert.deepEqual(urls(home).sort(), all(20));
    assert.deepEqual(net.asked().sort(), [...queue].sort(), 'only what was missing');
  }

  // What robots.txt forbids by then is not fetched.
  half(); net.log.length = 0;
  net.robots = () => new Response('User-agent: *\nDisallow: /d/p9', { status: 200 });
  await di.resumeInterrupted(net.how);
  assert.deepEqual([di.getSource('x').status, di.getSource('x').pages], ['ready', 19]);
  assert.ok(!net.asked().some((u) => u.endsWith('/p9')));

  // The person presses Re-index on the docs that wait, still without a network: they go on waiting, the pages stay.
  half(); net.down = true;
  await di.reindexSource('x', { wait: true, ...net.how, retryMs: 20 });
  assert.deepEqual([di.getSource('x').status, di.getSource('x').pages, urls(home).length], ['interrupted', 10, 10]);
  net.robots = () => new Response('', { status: 404 }); net.down = false;
  await until(() => di.getSource('x').status === 'ready', 'the re-index to begin by itself');
  assert.deepEqual(urls(home).sort(), all(20));
}));

// ---------- another Akron in the same moment ----------

/** For the process that adds docs: another Akron runs `at.insert` right before its row is written, `at.inserted` right
 *  after, `at.take` right before its crawl takes a row that is there already. */
const between = (at) => `
  const { DatabaseSync } = require('node:sqlite'); const prepare = DatabaseSync.prototype.prepare;
  const other = (code) => { if (code) require('node:child_process').execFileSync(process.execPath, ['-e', 'const d = require(' + ${JSON.stringify(MOD)} + '); ' + code + '; d.closeDb();'], { env: process.env }); };
  const at = ${JSON.stringify(at)};
  DatabaseSync.prototype.prepare = function (q) {
    const st = prepare.call(this, q); const run = st.run;
    if (/^INSERT INTO sources/.test(q)) st.run = (...a) => { other(at.insert); const r = run.apply(st, a); other(at.inserted); return r; };
    if (/^UPDATE sources SET status = 'indexing', crawler/.test(q)) st.run = (...a) => { other(at.take); return run.apply(st, a); };
    return st;
  };`;

test('docs that are added while another Akron lists them are crawled', { timeout: 60000 }, () => inHome(async () => {
  const w = await site('alpha', 4);
  try {
    di.listSources();
    for (const at of [{ inserted: 'd.listSources()' }, { take: 'd.listSources()' }]) {
      const c = akron(`const r = await d.addSource({ name: 'x', url: '${w.url}', delayMs: 0 }); const t0 = Date.now();
        while (d.getSource('x').status === 'indexing' && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 10)); say(r.ok, d.getSource('x').status, d.getSource('x').pages); d.removeSource('x');`, between(at));
      await c.done;
      assert.equal(c.out, 'true ready 4\n', Object.keys(at)[0]);
    }
  } finally { w.close(); }
}));

test('two Akrons add the same name at once: one is told that it exists', { timeout: 60000 }, () => inHome(async () => {
  const w = await site('alpha', 2);
  try {
    di.listSources();
    const c = akron(`const r = await d.addSource({ name: 'x', url: '${w.url}', wait: true, delayMs: 0 }); say(r.ok, r.error);`, between({ insert: `d.addSource({ name: 'x', url: '${w.url}' }); d.stopSource('x')` }));
    await c.done;
    assert.match(c.out, /^false Docs named "x" already exist\./);
  } finally { w.close(); }
}));

test('a name that another Akron removed is crawled when it is added again here at once; Stop reaches the crawl that has it now', { timeout: 60000 }, () => inHome(async (home) => {
  let go; const gate = new Promise((r) => { go = r; });
  const old = await site('oldword', 6); const fresh = await site('newword', 3);
  old.answer = (k) => (k === 3 ? gate : null);
  try {
    const first = di.addSource({ name: 'x', url: old.url, wait: true, delayMs: 0 });
    await until(() => old.log.includes('/docs/p3'), 'the fourth page');
    akronNow("d.removeSource('x')"); // this process stood still: its own crawl cannot have noticed
    const r = await di.addSource({ name: 'x', url: fresh.url, wait: true, delayMs: 0 });
    assert.deepEqual([r.ok, r.source.status, r.source.pages], [true, 'ready', 3], r.error);
    assert.equal((await first).error, 'Stopped.');
    assert.equal(sql(home, (d) => d.prepare("SELECT COUNT(*) AS n FROM chunks WHERE body LIKE '%oldword%'").get().n), 0);

    old.log.length = 0;
    sql(home, (d) => d.prepare('UPDATE sources SET url = ?, prefix = ?').run(old.url, old.url));
    const again = di.reindexSource('x', { wait: true, delayMs: 0 });
    await until(() => old.log.includes('/docs/p3'), 'the fourth page again');
    sql(home, (d) => d.prepare("UPDATE sources SET status = 'indexing', crawler = ?, beat_at = ?").run(`${process.ppid}:other`, Date.now())); // removed and added by another Akron
    di.stopSource('x');
    assert.equal(row(home).wish, 'stop', 'that one reads the wish');
    await again;
  } finally { go(); old.close(); fresh.close(); }
}));

// ---------- the clock ----------

test('a beat from the future (the clock was wrong) with the number of another program is nobody', { timeout: 60000 }, () => inHome(async (home) => {
  const net = network(3);
  await di.addSource({ name: 'x', url: BASE, wait: true, ...net.how });
  const crawledBy = (ahead) => sql(home, (d) => d.prepare("UPDATE sources SET status = 'indexing', crawler = ?, beat_at = ?, frontier = ?").run(`${process.ppid}:x`, Date.now() + ahead, JSON.stringify({ queue: [] })));
  crawledBy(5000);
  assert.equal(di.listSources()[0].status, 'indexing', 'a few seconds are nothing');
  const YEAR = 365 * 24 * 3600 * 1000;
  crawledBy(YEAR);
  assert.equal(di.listSources()[0].status, 'interrupted');
  assert.equal((await di.resumeInterrupted(net.how)).resumed.length, 1);
  crawledBy(YEAR);
  assert.equal((await di.reindexSource('x', { wait: true, ...net.how })).ok, true);
  crawledBy(YEAR);
  di.stopSource('x');
  assert.equal(di.getSource('x').status, 'stopped');
}));

test('the clock is set back while a crawl runs: it says at once that it lives, and does not wait for the old time', { timeout: 60000 }, () => inHome(async (home) => {
  let go; const gate = new Promise((r) => { go = r; });
  const w = await site('alpha', 6);
  w.answer = (k) => (k === 3 ? gate : null);
  const flag = path.join(home, 'clock-is-right');
  try {
    const c = akron(`const r = await d.addSource({ name: 'x', url: '${w.url}', wait: true, delayMs: 20 }); say(r.source.status, r.source.pages);`, `
      const real = Date.now; let off = 3600 * 1000; Date.now = () => real() + off;
      const t = setInterval(() => { if (require('fs').existsSync(${JSON.stringify(flag)})) { off = 0; clearInterval(t); } }, 5);`);
    await until(() => w.log.includes('/docs/p3'), 'the fourth page');
    assert.ok(row(home).beat_at > Date.now() + 1800 * 1000);
    fs.writeFileSync(flag, '');
    try { await until(() => row(home).beat_at < Date.now() + 1000, 'a beat with the right time'); } finally { go(); await c.done; }
    assert.equal(c.out, 'ready 6\n');
  } finally { go(); w.close(); }

  // In the pause after a page without an answer: the next request is not an hour away.
  const real = Date.now; let off = 3600 * 1000;
  const net = network(4);
  net.onAsk = () => { net.down = net.log.length === 3; if (net.down) setTimeout(() => { off = 0; }, 0); };
  Date.now = () => real() + off;
  try {
    const r = await di.addSource({ name: 'y', url: BASE, wait: true, ...net.how, delayMs: 5, pauseMs: 60 });
    assert.deepEqual([r.source.status, r.source.pages], ['ready', 4]);
  } finally { Date.now = real; }
}));

// ---------- files of older versions ----------

test('index files of older versions (no ticket, no frontier, a frontier without marks) open and are carried on', { timeout: 60000 }, () => inHome(async (home) => {
  const net = network(6, { inRow: true });
  for (const frontier of [undefined, null, JSON.stringify({ queue: [`${BASE}p3`] })]) {
    fs.mkdirSync(path.join(home, 'docs-index'), { recursive: true });
    sql(home, (d) => {
      d.exec(`CREATE TABLE sources (name TEXT PRIMARY KEY, url TEXT NOT NULL, prefix TEXT NOT NULL, status TEXT, pages INTEGER DEFAULT 0, chunks INTEGER DEFAULT 0, bytes INTEGER DEFAULT 0, skipped INTEGER DEFAULT 0, error TEXT, max_pages INTEGER, created_at INTEGER, indexed_at INTEGER);
        CREATE TABLE pages (id INTEGER PRIMARY KEY, source TEXT NOT NULL, url TEXT NOT NULL, title TEXT);`);
      if (frontier !== undefined) d.exec('ALTER TABLE sources ADD COLUMN frontier TEXT');
      d.prepare("INSERT INTO sources (name, url, prefix, status, pages, max_pages, created_at) VALUES ('x', ?, ?, 'indexing', 3, 150, 1)").run(BASE, BASE);
      for (const u of [BASE, `${BASE}p1`, `${BASE}p2`]) d.prepare("INSERT INTO pages (source, url, title) VALUES ('x', ?, '')").run(u);
      if (frontier) d.prepare('UPDATE sources SET frontier = ?').run(frontier);
    });
    net.log.length = 0;
    assert.equal(di.listSources()[0].status, 'interrupted');
    assert.deepEqual((await di.resumeInterrupted(net.how)).resumed, [{ name: 'x', ok: true, pages: 6 }]);
    assert.deepEqual(urls(home).sort(), all(6));
    assert.equal(net.asked().length, frontier ? 3 : 6);
    di.closeDb();
    fs.rmSync(path.join(home, 'docs-index'), { recursive: true });
  }
}));
