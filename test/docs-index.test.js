'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// @docs (Cursor parity, 11 Dec 2026): the docs crawler is polite (robots.txt, one request at a time,
// a delay, page caps, same-prefix links only), honours the Network & Privacy switch, and its index
// returns the right passages. Every request goes to a local fake server.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const path = require('path');
const di = require('../electron/docs-index');
const np = require('../electron/net-policy');

const page = (title, body, links = []) => `<!doctype html><html><head><title>${title}</title><script>var x = "<h1>no</h1>";</script></head><body><nav><a href="/elsewhere/">Other</a>NAVTEXT</nav><main><h1>${title}</h1>${body}${links.map((l) => `<a href="${l}">${l}</a>`).join(' ')}</main><footer>FOOTERTEXT</footer></body></html>`;

function site(routes, { robots = 'User-agent: *\nDisallow: /docs/private/\n' } = {}) {
  const hits = [];
  let inFlight = 0; let maxInFlight = 0;
  const server = http.createServer((req, res) => {
    inFlight++; maxInFlight = Math.max(maxInFlight, inFlight);
    hits.push({ url: req.url, ua: req.headers['user-agent'], at: Date.now() });
    const done = (status, type, body, headers = {}) => setTimeout(() => { inFlight--; res.writeHead(status, { 'content-type': type, ...headers }); res.end(body); }, 2);
    if (req.url === '/robots.txt') return typeof robots === 'number' ? done(robots, 'text/plain', 'err') : done(200, 'text/plain', robots);
    const r = routes[req.url];
    if (!r) return done(404, 'text/html', 'nope');
    if (r.redirect) return done(302, 'text/html', '', { location: r.redirect });
    return done(200, r.type || 'text/html; charset=utf-8', r.body);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, hits, base: `http://127.0.0.1:${server.address().port}`, maxInFlight: () => maxInFlight })));
}

const ROUTES = {
  '/docs/': { body: page('Docs home', '<p>Welcome to the Widget library documentation. Start with installing it.</p>', ['/docs/hooks', '/docs/install.html', '/docs/private/secret', '/blog/post', '/docs/hooks#anchor', '/docs/logo.png', '/docs/search?q=x', '/docs/moved']) },
  '/docs/hooks': { body: page('Hooks', '<h2>useWidget</h2><p>useWidget returns the current widget state and a setter. Call useWidget at the top level of a component.</p><h2>useGadget</h2><p>useGadget subscribes to gadget events and unsubscribes on unmount.</p><pre>const [w, setW] = useWidget(0);</pre>', ['/docs/']) },
  '/docs/install.html': { body: page('Install', '<p>Install the package with npm install widget-lib and import it in your entry file.</p>') },
  '/docs/private/secret': { body: page('Secret', '<p>PRIVATE_PAGE_TEXT should never be fetched.</p>') },
  '/blog/post': { body: page('Blog', '<p>BLOG_TEXT is outside the docs prefix.</p>') },
  '/docs/moved': { redirect: '/blog/post' },
};

test('names, scope, robots.txt rules and HTML to chunks', () => {
  assert.equal(di.slugName(' React Docs! '), 'react-docs');
  assert.deepEqual(di.crawlScope('https://react.dev/reference/react'), { start: 'https://react.dev/reference/react', prefix: 'https://react.dev/reference/react/', origin: 'https://react.dev' });
  assert.equal(di.crawlScope('https://x.dev/guide/intro.html').prefix, 'https://x.dev/guide/');
  assert.equal(di.crawlScope('ftp://x.dev/'), null);
  assert.equal(di.crawlScope('https://user:pw' + '@x.test/'), null, 'no credentials in a docs URL');
  const rb = di.parseRobots('User-agent: googlebot\nDisallow: /\n\nUser-agent: *\nDisallow: /private/\nAllow: /private/ok\nCrawl-delay: 2\n');
  assert.equal(rb.delayMs, 2000);
  assert.ok(di.robotsAllows(rb, '/docs/a'));
  assert.ok(!di.robotsAllows(rb, '/private/x'));
  assert.ok(di.robotsAllows(rb, '/private/ok/y'), 'the longer Allow wins');
  assert.ok(!di.robotsAllows(di.parseRobots('User-agent: akroncode-docsindexer\nDisallow: /\nUser-agent: *\nAllow: /'), '/a'), 'a group for our agent beats *');
  assert.equal(di.parseRobots('User-agent: *\nCrawl-delay: 999').delayMs, 10000, 'crawl delay is capped');
  const doc = di.htmlToDoc(page('T', '<h2>Part A</h2><p>alpha text that is long enough to keep as a chunk of its own here.</p><h2>Part B</h2><p>beta text that is long enough to keep as a chunk of its own here.</p>'), 'http://h/docs/');
  assert.doesNotMatch(doc.text, /NAVTEXT|FOOTERTEXT|no<\/h1>/);
  const chunks = di.chunkDoc(doc);
  assert.deepEqual(chunks.map((c) => c.heading), ['T › Part A', 'T › Part B']);
  const long = di.chunkDoc({ text: '# H\n\n' + Array.from({ length: 40 }, (_, i) => `Paragraph ${i} ` + 'word '.repeat(30)).join('\n\n') });
  assert.ok(long.length > 3 && long.every((c) => c.body.length <= 2300));
});

test('crawl: robots.txt obeyed, same prefix only, one request at a time with a delay, then search finds the passage', async () => {
  const s = await site(ROUTES);
  try {
    const r = await di.addSource({ name: 'widget', url: s.base + '/docs/', wait: true, delayMs: 30 });
    assert.equal(r.ok, true, r.error);
    assert.equal(r.name, 'widget');
    const urls = s.hits.map((h) => h.url);
    assert.equal(urls[0], '/robots.txt', 'robots.txt is read first');
    assert.ok(urls.includes('/docs/hooks') && urls.includes('/docs/install.html'));
    for (const bad of ['/docs/private/secret', '/blog/post', '/docs/logo.png', '/docs/search?q=x']) assert.ok(!urls.includes(bad), bad + ' must not be fetched');
    assert.equal(s.maxInFlight(), 1, 'one request at a time');
    assert.ok(s.hits.every((h) => /AkronCode-DocsIndexer/.test(h.ua)));
    const gaps = s.hits.slice(1).map((h, i) => h.at - s.hits[i].at);
    assert.ok(gaps.every((g) => g >= 25), `requests are spaced: ${gaps.join(',')}`);
    const src = di.getSource('widget');
    assert.equal(src.status, 'ready');
    assert.equal(src.pages, 3);
    assert.ok(src.skipped >= 1, 'the redirect out of the prefix is skipped');

    const hit = di.search('widget', 'how do I unsubscribe from gadget events', { k: 3 });
    assert.equal(hit.ok, true);
    assert.match(hit.hits[0].text, /useGadget subscribes/);
    assert.equal(hit.hits[0].heading, 'Hooks › useGadget');
    const ctx = di.contextFor('widget', 'install with npm', { maxChars: 1500 });
    assert.match(ctx.text, /Top passages from the "widget" docs[\s\S]*npm install widget-lib/);
    assert.ok(ctx.text.length <= 1500);
    assert.equal(di.contextFor('nope', 'x').ok, false);
    assert.match(fs.readdirSync(di._docsDir()).join(','), /docs\.db/, 'the index lives under the Akron home');
    assert.ok(di._docsDir().startsWith(process.env.AUTOBOT_HOME));

    const again = await di.addSource({ name: 'widget', url: s.base + '/docs/' });
    assert.equal(again.ok, false, 'a name is used once');
    const rx = await di.reindexSource('widget', { wait: true, delayMs: 0 });
    assert.equal(rx.ok, true);
    assert.equal(di.getSource('widget').pages, 3, 're-index replaces, never doubles');
    di.removeSource('widget');
    assert.equal(di.getSource('widget'), undefined);
    assert.equal(di.search('widget', 'x').ok, false);
  } finally { s.server.close(); }
});

test('page cap, and a robots.txt the server fails on means no crawl', async () => {
  const many = {};
  for (let i = 0; i < 30; i++) many[`/d/p${i}`] = { body: page('P' + i, `<p>Page ${i} has enough words to be indexed as its own passage here.</p>`, [`/d/p${i + 1}`]) };
  many['/d/'] = { body: page('Start', '<p>The start page has enough words to be indexed as its own passage.</p>', ['/d/p0']) };
  const s = await site(many);
  try {
    const r = await di.addSource({ name: 'capped', url: s.base + '/d/', maxPages: 5, wait: true, delayMs: 0 });
    assert.equal(r.ok, true);
    assert.equal(di.getSource('capped').pages, 5);
    di.removeSource('capped');
  } finally { s.server.close(); }
  const bad = await site(ROUTES, { robots: 503 });
  try {
    const r = await di.addSource({ name: 'down', url: bad.base + '/docs/', wait: true, delayMs: 0 });
    assert.equal(r.ok, false);
    assert.match(r.error, /robots\.txt .* could not be read/);
    assert.deepEqual(bad.hits.map((h) => h.url), ['/robots.txt']);
    assert.equal(di.getSource('down').status, 'error');
    di.removeSource('down');
  } finally { bad.server.close(); }
  const none = await site(ROUTES, { robots: 404 });
  try {
    const r = await di.addSource({ name: 'norobots', url: none.base + '/docs/', wait: true, delayMs: 0 });
    assert.equal(r.ok, true, 'no robots.txt (404) allows the crawl');
    di.removeSource('norobots');
  } finally { none.server.close(); }
});

test('Network & Privacy: with Docs indexing off nothing is requested', async () => {
  const s = await site(ROUTES);
  np._setFeaturesSource(() => ({ net_docsIndexing: false }));
  try {
    const r = await di.addSource({ name: 'blocked', url: s.base + '/docs/', wait: true, delayMs: 0 });
    assert.equal(r.ok, false);
    assert.match(r.error, /"Docs indexing \(@docs\)" switch is off/);
    assert.equal(s.hits.length, 0);
    assert.equal(di.getSource('blocked'), undefined);
  } finally { np._setFeaturesSource(null); s.server.close(); }
  np._setFeaturesSource(() => ({ localOnly: true }));
  try { assert.equal(np.allowed('docsIndexing'), false, 'Local-only turns it off too'); } finally { np._setFeaturesSource(null); }
});

test('the Settings card and the docs dialog are wired', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  assert.match(read('src/components/settings/SettingsModalBody.jsx'), /<DocsIndexCard Icon=\{Icon\} setNotice=\{setNotice\} \/>/);
  assert.match(read('src/components/settings/DocsIndexCard.jsx'), /api\.docsList\(\)/);
  assert.match(read('src/components/chat/AddDocsDialog.jsx'), /window\.autobot\.docsAdd\(\{ name: name\.trim\(\), url: u \}\)/);
});

test.after(() => di.closeDb());
