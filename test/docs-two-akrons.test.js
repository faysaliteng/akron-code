'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// @docs with more than one Akron at work: the app, the `akron` command and a server share one index file. Each crawl
// has a ticket of its own and writes only while it holds it, so a source is never fetched twice, never mixed after
// Remove, and Stop works from every window.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const MOD = JSON.stringify(path.join(__dirname, '..', 'electron', 'docs-index.js'));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'akron-docs-two-'));
const until = async (ok, what, ms = 20000) => { const t0 = Date.now(); while (!ok()) { if (Date.now() - t0 > ms) throw new Error('waited in vain: ' + what); await new Promise((r) => setTimeout(r, 10)); } };
const page = (word, k, next) => `<html><head><title>${word} ${k}</title></head><body><h1>${word} ${k}</h1><p>${`${word} number ${k} explains how things work here. `.repeat(4)}</p>${next ? `<a href="p${next}">next</a>` : ''}</body></html>`;

/** A site of `count` pages in a row. `hold(k)` may return a promise: that page waits for it. */
async function site(word, count, hold) {
  const log = [];
  const server = http.createServer(async (req, res) => {
    log.push(req.url);
    if (req.url === '/robots.txt') { res.writeHead(404); return res.end(); }
    const k = Number((/p(\d+)/.exec(req.url) || [0, 0])[1]);
    if (hold) await hold(k);
    res.writeHead(200, { 'content-type': 'text/html' });
    return res.end(page(word, k, k < count - 1 ? k + 1 : 0));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { log, url: `http://127.0.0.1:${server.address().port}/docs/`, close: () => { server.closeAllConnections(); server.close(); } };
}
/** Another Akron: a process of its own with the same data folder. */
function akron(home, code) {
  const c = spawn(process.execPath, ['-e', `const d = require(${MOD}); const say = (...a) => console.log(a.join(' ')); (async () => { ${code} })().catch((e) => say('THREW', e.message)).finally(() => { d.closeDb(); });`],
    { env: { ...process.env, AUTOBOT_HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] });
  c.out = ''; c.stdout.on('data', (b) => { c.out += b; });
  c.done = new Promise((r) => c.on('close', r));
  return c;
}
const sql = (home, run) => { const { openNative } = require('../electron/ide/native-sqlite'); const o = openNative(path.join(home, 'docs-index', 'docs.db')); try { return run(o.db); } finally { o.db.close(); } };
const add = (name, url) => `const r = await d.addSource({ name: '${name}', url: ${JSON.stringify(url)}, wait: true, delayMs: 0 }); const s = d.getSource('${name}'); say('FIRST', r.ok, r.error || '-', s ? s.status : 'gone', s ? s.pages : 0);`;

test('a crawl that another Akron is working on stays its own: not called interrupted, not fetched twice', { timeout: 60000 }, async () => {
  let go; const gate = new Promise((r) => { go = r; });
  const w = await site('alpha', 12, (k) => (k === 6 ? gate : null)); // the seventh page waits until the second Akron is through
  const home = tmp();
  try {
    const c1 = akron(home, add('two', w.url));
    await until(() => w.log.some((u) => /p6/.test(u)), 'the seventh page');
    const c2 = akron(home, `say('SEES', d.getSource('two').status); say('CTX', /resumed in the background/.test(d.contextFor('two', 'alpha').text));
      say('RESUMED', (await d.resumeInterrupted()).resumed.length); say('AGAIN', (await d.reindexSource('two')).error); say('LIST', d.listSources().map((s) => s.status).join());`);
    await c2.done; go(); await c1.done;
    assert.equal(c2.out, 'SEES indexing\nCTX false\nRESUMED 0\nAGAIN Already indexing.\nLIST indexing\n');
    assert.equal(c1.out, 'FIRST true - ready 12\n');
    assert.equal(w.log.length, new Set(w.log).size, 'every page was fetched once');
  } finally { go(); w.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('a crawl that did not write for long (the computer slept) is taken over or goes on, never both', { timeout: 60000 }, async () => {
  let go; const gate = new Promise((r) => { go = r; });
  const w = await site('beta', 8, (k) => (k === 4 ? gate : null));
  const home = tmp();
  try {
    const c1 = akron(home, add('slept', w.url));
    await until(() => w.log.some((u) => /p4/.test(u)), 'the fifth page');
    // As after a sleep of an hour: the list of another window calls it interrupted …
    sql(home, (d) => d.prepare('UPDATE sources SET beat_at = ?').run(Date.now() - 3600 * 1000));
    const c2 = akron(home, "say(d.listSources()[0].status); const t0 = Date.now(); while (d.getSource('slept').status !== 'indexing' && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 50)); say(d.getSource('slept').status);");
    await c2.done; go(); await c1.done;
    assert.equal(c2.out, 'interrupted\nindexing\n', '… and the crawl, still alive, says so');
    assert.equal(c1.out, 'FIRST true - ready 8\n');
    assert.equal(w.log.length, new Set(w.log).size);
  } finally { go(); w.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('a crawl taken over by another Akron ends without a word in the index', { timeout: 60000 }, async () => {
  let go; const gate = new Promise((r) => { go = r; });
  let held = 0;
  const w = await site('gamma', 8, (k) => { if (k !== 4) return null; held += 1; return held === 1 ? gate : null; });
  const home = tmp();
  try {
    const c1 = akron(home, add('over', w.url));
    await until(() => held === 1, 'the fifth page');
    sql(home, (d) => d.prepare("UPDATE sources SET status = 'interrupted', crawler = '999999:gone', beat_at = 1").run()); // what the first one wrote last, seen from a second computer start
    const c2 = akron(home, "const r = await d.resumeInterrupted({ delayMs: 0 }); say(r.resumed.length, r.resumed[0].pages, d.getSource('over').status);");
    await c2.done; go(); await c1.done;
    assert.equal(c2.out, '1 8 ready\n');
    assert.match(c1.out, /^FIRST false Stopped\. ready 8\n$/);
    sql(home, (d) => assert.equal(d.prepare('SELECT COUNT(*) AS n FROM pages').get().n, 8, 'no page twice'));
  } finally { go(); w.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('Stop in one window ends the crawl of another Akron, and an index that was there before is kept', { timeout: 60000 }, async () => {
  let go; let gate = new Promise((r) => { go = r; }); let on = true;
  const w = await site('delta', 9, (k) => (on && k === 3 ? gate : null));
  const home = tmp();
  try {
    const c1 = akron(home, add('stop', w.url));
    await until(() => w.log.some((u) => /p3/.test(u)), 'the fourth page');
    const c2 = akron(home, "d.stopSource('stop'); const t0 = Date.now(); while (d.getSource('stop').status === 'indexing' && Date.now() - t0 < 8000) await new Promise((r) => setTimeout(r, 50)); say(d.getSource('stop').status, d.getSource('stop').pages);");
    await c2.done; await c1.done; // the page in the air is given up: nobody waits for it
    assert.equal(c2.out, 'stopped 3\n');
    assert.equal(c1.out, 'FIRST false Stopped. stopped 3\n');
    // Re-index of a finished index, stopped from outside before its first page: the old index stays.
    go(); on = false;
    const c3 = akron(home, "await d.reindexSource('stop', { wait: true, delayMs: 0 }); say(d.getSource('stop').status, d.getSource('stop').pages);");
    await c3.done; assert.equal(c3.out, 'ready 9\n');
    gate = new Promise((r) => { go = r; });
    const w2 = w.log.length; let first = 0;
    const slow = await site('delta', 9, () => { first += 1; return gate; });
    sql(home, (d) => d.prepare('UPDATE sources SET url = ?, prefix = ?').run(slow.url, slow.url));
    const c4 = akron(home, "const r = await d.reindexSource('stop', { wait: true, delayMs: 0 }); say(r.error, d.getSource('stop').status, d.getSource('stop').pages);");
    await until(() => first === 1, 'the first page');
    const c5 = akron(home, "d.stopSource('stop');");
    await c5.done; await c4.done; go(); slow.close();
    assert.equal(c4.out, 'Stopped. ready 9\n');
    assert.equal(w.log.length, w2);
  } finally { go(); w.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('Remove while another Akron crawls leaves nothing behind, also when the name is used again at once', { timeout: 60000 }, async () => {
  let go; const gate = new Promise((r) => { go = r; });
  const old = await site('oldword', 9, (k) => (k === 3 ? gate : null));
  const fresh = await site('newword', 5);
  const home = tmp();
  try {
    const c1 = akron(home, `const r = await d.addSource({ name: 'same', url: ${JSON.stringify(old.url)}, wait: true, delayMs: 0 }); say(r.ok, r.error);`);
    await until(() => old.log.some((u) => /p3/.test(u)), 'the fourth page');
    const c2 = akron(home, `d.removeSource('same'); say(d.listSources().length); const r = await d.addSource({ name: 'same', url: ${JSON.stringify(fresh.url)}, wait: true, delayMs: 0 }); say(r.ok, r.source.status, r.source.pages);`);
    await until(() => /true|THREW|false/.test(c2.out), 'the new docs');
    go(); await c1.done; await c2.done;
    assert.equal(c2.out, '0\ntrue ready 5\n');
    assert.equal(c1.out, 'false Stopped.\n');
    sql(home, (d) => {
      assert.equal(d.prepare('SELECT COUNT(*) AS n FROM pages').get().n, 5);
      assert.equal(d.prepare("SELECT COUNT(*) AS n FROM chunks WHERE body LIKE '%oldword%'").get().n, 0);
      assert.deepEqual({ ...d.prepare('SELECT status, pages FROM sources').get() }, { status: 'ready', pages: 5 });
    });
  } finally { go(); old.close(); fresh.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('several Akrons that find the same interrupted crawl: one carries on', { timeout: 60000 }, async () => {
  const w = await site('echo', 6);
  const home = tmp();
  try {
    await akron(home, add('many', w.url)).done;
    const all = w.log.length;
    sql(home, (d) => {
      d.exec("DELETE FROM pages WHERE url LIKE '%p4' OR url LIKE '%p5'");
      d.prepare("UPDATE sources SET status = 'interrupted', pages = 4, frontier = ?").run(JSON.stringify({ queue: [w.url + 'p4'] }));
    });
    const at = Date.now() + 1500; // all at the same moment
    const many = [1, 2, 3, 4].map(() => akron(home, `d.listSources(); await new Promise((r) => setTimeout(r, Math.max(0, ${at} - Date.now()))); const r = await d.resumeInterrupted({ delayMs: 30 }); say(r.ok, r.resumed.length);`));
    await Promise.all(many.map((c) => c.done));
    assert.deepEqual(many.map((c) => c.out).sort(), ['true 0\n', 'true 0\n', 'true 0\n', 'true 1\n']);
    assert.deepEqual(w.log.slice(all).sort(), ['/docs/p4', '/docs/p5', '/robots.txt']);
    sql(home, (d) => assert.deepEqual({ ...d.prepare('SELECT status, pages FROM sources').get() }, { status: 'ready', pages: 6 }));
  } finally { w.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('in one Akron: a number from before the last start of the computer is nobody, finished docs are not carried on, a removed name is free at once, a busy index does not block for ever', { timeout: 60000 }, async () => {
  const di = require('../electron/docs-index');
  const before = process.env.AUTOBOT_HOME;
  const home = tmp();
  process.env.AUTOBOT_HOME = home;
  let go; const gate = new Promise((r) => { go = r; }); let on = true;
  const w = await site('foxtrot', 4, (k) => (on && k === 2 ? gate : null));
  try {
    const first = di.addSource({ name: 'one', url: w.url, wait: true, delayMs: 0 });
    await until(() => w.log.some((u) => /p2/.test(u)), 'the third page');
    di.removeSource('one');
    on = false;
    const second = await di.addSource({ name: 'one', url: w.url, wait: true, delayMs: 0 }); // the first one still hangs at its page
    assert.deepEqual([second.ok, second.source.status, second.source.pages], [true, 'ready', 4]);
    go(); assert.equal((await first).error, 'Stopped.');
    assert.equal(di.getSource('one').pages, 4);

    const asked = w.log.length;
    assert.equal((await di.crawlSource('one', { resume: true, delayMs: 0 })).other, true, 'another Akron finished it meanwhile');
    assert.equal(w.log.length, asked);

    // The parent of this test lives, and its number stands in the row, but the row was written before the computer started.
    const boot = Date.now() - os.uptime() * 1000;
    const look = (beat) => { sql(home, (d) => d.prepare("UPDATE sources SET status = 'indexing', crawler = ?, beat_at = ?").run(`${process.ppid}:x`, beat)); return di.listSources()[0].status; };
    assert.equal(look(Date.now()), 'indexing');
    assert.equal(look(boot - 60 * 1000), 'interrupted');
    // Nobody crawls it: Stop is at once.
    sql(home, (d) => d.prepare("UPDATE sources SET status = 'indexing', crawler = '999999:x', beat_at = ?").run(Date.now()));
    di.stopSource('one');
    assert.equal(di.getSource('one').status, 'stopped');

    // Another program holds the file for longer than Akron waits: this crawl fails, the next one runs.
    const { openNative } = require('../electron/ide/native-sqlite');
    const lock = openNative(path.join(home, 'docs-index', 'docs.db')).db;
    lock.exec('BEGIN EXCLUSIVE');
    await assert.rejects(di.reindexSource('one', { wait: true, delayMs: 0 }), /locked|busy/i);
    lock.exec('COMMIT'); lock.close();
    assert.equal((await di.reindexSource('one', { wait: true, delayMs: 0 })).ok, true);
  } finally { go(); di.closeDb(); process.env.AUTOBOT_HOME = before; w.close(); fs.rmSync(home, { recursive: true, force: true }); }
});
