'use strict';
// @docs: an index of third-party documentation sites (Cursor parity, 11 Dec 2026).
//
// The user adds a docs URL (Settings › Memory & Notebooks › Docs, or "+ Add docs" in the @ list).
// Akron crawls the pages under that URL's path, politely:
//   - robots.txt is read first and obeyed (Allow/Disallow, longest match wins, Crawl-delay up to 10 s);
//     a robots.txt that cannot be read because the server fails (5xx, network) means "do not crawl"
//   - one request at a time, at least DEFAULT_DELAY_MS apart; page, size and chunk caps
//   - a page that gets no answer at all (the network is away) is asked for again after growing pauses; then the crawl
//     waits with what it has and is tried again ever more seldom, for about a day
//   - only links that stay under the starting URL's path on the same host are followed; no query strings
//   - the Network & Privacy switch "Docs indexing" (net-policy `docsIndexing`) is checked before the
//     crawl and before every request
// Pages become text chunks split at headings and are stored in one SQLite file under the Akron home
// (docs-index/docs.db): an FTS5 table for BM25 ranking plus the code index's local sparse vectors
// (embedder.embedSparse384) for a second opinion, so search needs no network and no model.
// `@docs:<name>` attaches the best chunks for the message (turn-mentions.js).

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const USER_AGENT = 'AkronCode-DocsIndexer/1.0 (+https://akroncode.dev)';
const ROBOTS_AGENT = 'akroncode-docsindexer';
const DEFAULT_MAX_PAGES = 150;
const HARD_MAX_PAGES = 500;
const MAX_PAGE_BYTES = 2 * 1024 * 1024;
const MAX_SOURCE_BYTES = 30 * 1024 * 1024;
const MAX_CHUNKS = 6000;
const CHUNK_CHARS = 1500;
const DEFAULT_DELAY_MS = 400;
const MAX_CRAWL_DELAY_MS = 10000;
const REQUEST_TIMEOUT_MS = 15000;
const WATCH_MS = 1000; // how often a crawl looks whether it was stopped or removed by another Akron
const BEAT_MS = 20 * 1000; // how often it says that it is alive
const BEAT_OLD_MS = 5 * 60 * 1000;
const BEAT_AHEAD_MS = 60 * 1000; // a beat further in the future than this was written while the clock was wrong
// No answer at all (no network, no such host, a time-out) is not an answer like 404: the page is asked for again.
const PAUSE_MS = 2000; // the pause after the first page without an answer; it doubles with every further one in a row
const NO_ANSWERS = 5; // so many in a row, and the crawl waits for the network: "interrupted", its frontier kept
const RETRY_MS = 60 * 1000; // then this Akron tries again by itself: after a minute, two, four … an hour
const RETRY_STEPS = 60; // the longest wait, in RETRY_MS
const MAX_TRIES = 30; // about a day; a site that is gone is not asked for ever
const PAGE_TRIES = 3; // after so many tries a page without an answer on a site that does answer is skipped
const SKIP_EXT = /\.(png|jpe?g|gif|svg|webp|ico|bmp|pdf|zip|gz|tgz|tar|bz2|7z|dmg|exe|msi|mp4|mp3|wav|webm|mov|woff2?|ttf|otf|eot|css|js|mjs|map|json|xml|rss|atom|wasm)$/i;

const docsDir = () => path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'docs-index');

// ---------- names and URLs ----------

/** A source name as used in `@docs:<name>`: lower case letters, digits, dot, dash, underscore. The end is trimmed
 *  after the cut, so that the name of a name is the same name. */
function slugName(name) {
  return String(name || '').trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+/, '').slice(0, 40).replace(/[-.]+$/, '');
}

/** The start URL, normalised, and the prefix every crawled page must start with. */
function crawlScope(rawUrl) {
  let u;
  try { u = new URL(String(rawUrl || '').trim()); } catch (_) { return null; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
  if (u.username || u.password) return null;
  if (metadataHost(u.hostname)) return null;
  u.hash = '';
  const start = u.toString();
  let p = u.pathname;
  if (!p.endsWith('/')) {
    const last = p.split('/').pop();
    p = /\.[a-z0-9]{1,6}$/i.test(last) ? p.slice(0, p.length - last.length) : p + '/';
  }
  return { start, prefix: u.origin + p, origin: u.origin };
}

// ---------- where requests may go ----------
// Docs on localhost or an intranet are fine (the user typed the address), but never a cloud metadata
// service (instance credentials live there), and a public docs host that later resolves to a private or
// loopback address (DNS rebinding) is refused for the rest of the crawl. Redirects must stay on the
// starting origin (crawlSource), so they cannot reach another host at all.

const normIp = (ip) => String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '').split('%')[0];
const isIpLiteral = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(normIp(h)) || normIp(h).includes(':');

/** Link-local and metadata addresses: 169.254.0.0/16, fe80::/10, AWS fd00:ec2::254, Alibaba 100.100.100.200. */
function metadataIp(raw) {
  const ip = normIp(raw);
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(ip);
  if (mapped) return metadataIp(mapped[1]);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(ip); // the URL parser writes ::ffff:a9fe:a9fe
  if (mappedHex) { const hi = parseInt(mappedHex[1], 16); const lo = parseInt(mappedHex[2], 16); return metadataIp(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`); }
  if (/^169\.254\./.test(ip) || ip === '100.100.100.200') return true;
  if (/^fe[89ab][0-9a-f]:/.test(ip)) return true;
  if (/^fd00:ec2:(0:){0,4}:?254$/.test(ip) || ip === 'fd00:ec2::254') return true;
  return false;
}

function metadataHost(host) {
  const h = normIp(host).replace(/\.$/, '');
  if (!h) return true;
  if (h === 'metadata' || h === 'metadata.google.internal' || h === 'metadata.azure.internal' || h === 'instance-data' || h.startsWith('instance-data.')) return true;
  return isIpLiteral(h) && metadataIp(h);
}

async function defaultLookup(host) {
  return require('dns').promises.lookup(host, { all: true, verbatim: true });
}

/**
 * May a request go to this host now? `state` carries what the first lookup found: { publicStart }.
 * Answers { ok } or { ok: false, error }.
 */
async function checkHost(hostname, state, lookup = defaultLookup) {
  if (metadataHost(hostname)) return { ok: false, error: `${hostname} is a cloud metadata address; docs are never fetched from it.` };
  let addrs;
  if (isIpLiteral(hostname)) addrs = [normIp(hostname)];
  else {
    try { addrs = (await lookup(normIp(hostname))).map((a) => normIp(a && a.address != null ? a.address : a)); } catch (_) { return { ok: false, error: '', unresolved: true }; }
  }
  if (!addrs.length) return { ok: false, error: '', unresolved: true };
  if (addrs.some(metadataIp)) return { ok: false, error: `${hostname} points at a cloud metadata address; docs are never fetched from it.` };
  const { isBlockedIp } = require('./unfurl');
  const anyPrivate = addrs.some((a) => isBlockedIp(a));
  if (state.publicStart == null) state.publicStart = !anyPrivate;
  else if (state.publicStart && anyPrivate) return { ok: false, error: `${hostname} first pointed at a public address and now points at a private one, so the crawl stopped.` };
  return { ok: true };
}

function inScope(url, scope) {
  return url === scope.start || url.startsWith(scope.prefix) || url + '/' === scope.prefix;
}

// ---------- robots.txt ----------

/** The rules of the group that applies to us (our agent name, else `*`): { rules: [{ allow, path }], delayMs }. */
function parseRobots(text, agent = ROBOTS_AGENT) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const i = line.indexOf(':');
    if (i < 0) continue;
    const key = line.slice(0, i).trim().toLowerCase();
    const val = line.slice(i + 1).trim();
    if (key === 'user-agent') {
      if (!cur || !lastWasAgent) { cur = { agents: [], rules: [], delay: null }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === 'disallow') { if (val) cur.rules.push({ allow: false, path: val }); }
    else if (key === 'allow') { if (val) cur.rules.push({ allow: true, path: val }); }
    else if (key === 'crawl-delay') { const n = Number(val); if (Number.isFinite(n) && n >= 0) cur.delay = n; }
  }
  const a = String(agent).toLowerCase();
  const mine = groups.filter((g) => g.agents.some((x) => x !== '*' && a.includes(x)));
  const pick = mine.length ? mine : groups.filter((g) => g.agents.includes('*'));
  const rules = pick.flatMap((g) => g.rules);
  const delays = pick.map((g) => g.delay).filter((d) => d != null);
  return { rules, delayMs: delays.length ? Math.min(MAX_CRAWL_DELAY_MS, Math.max(...delays) * 1000) : 0 };
}

function robotsPatternToRe(p) {
  const anchored = p.endsWith('$');
  const body = (anchored ? p.slice(0, -1) : p).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*');
  return new RegExp('^' + body + (anchored ? '$' : ''));
}

/** May this path (with its query) be fetched? Longest matching rule wins; Allow wins a tie. */
function robotsAllows(robots, pathWithQuery) {
  if (!robots) return true;
  let best = null;
  for (const r of robots.rules || []) {
    if (!robotsPatternToRe(r.path).test(pathWithQuery)) continue;
    if (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow)) best = r;
  }
  return !best || best.allow;
}

// ---------- fetching ----------

const sleep = (ms, signal) => new Promise((resolve) => {
  if (!ms || (signal && signal.aborted)) return resolve();
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); resolve(); }, { once: true });
});

async function readCapped(res, maxBytes) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    const t = await res.text();
    return { text: t.slice(0, maxBytes), cut: t.length > maxBytes };
  }
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  let cut = false;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.length;
    if (n > maxBytes) { cut = true; chunks.push(value.slice(0, value.length - (n - maxBytes))); try { await reader.cancel(); } catch (_) {} break; }
    chunks.push(value);
  }
  return { text: Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8'), cut };
}

/** One GET with a timeout and no automatic redirects (the caller checks each hop against the scope). */
async function fetchOnce(url, { fetchImpl, signal, hostState, lookup }) {
  if (hostState) {
    const h = await checkHost(new URL(url).hostname, hostState, lookup);
    if (!h.ok) { if (h.unresolved) return { status: 0, type: '', text: '' }; const e = new Error(h.error); e.hostRefused = true; throw e; }
  }
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  if (signal) { if (signal.aborted) ctl.abort(); else signal.addEventListener('abort', onAbort, { once: true }); }
  const timer = setTimeout(() => ctl.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetchImpl(url, { redirect: 'manual', signal: ctl.signal, headers: { 'user-agent': USER_AGENT, accept: 'text/html,text/plain,text/markdown;q=0.9,*/*;q=0.1' } });
    const status = res.status;
    const location = res.headers.get('location');
    const type = String(res.headers.get('content-type') || '').toLowerCase();
    if (status >= 300 && status < 400) { try { await res.body?.cancel(); } catch (_) {} return { status, location, type, text: '' }; }
    if (status !== 200) { try { await res.body?.cancel(); } catch (_) {} return { status, type, text: '' }; }
    const { text, cut } = await readCapped(res, MAX_PAGE_BYTES);
    return { status, type, text, cut };
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

// ---------- HTML to chunks ----------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", mdash: '—', ndash: '–', hellip: '…', copy: '©', rarr: '→', larr: '←' };
function decodeEntities(s) {
  return String(s || '').replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k[0] === '#') {
      const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      try { return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : ' '; } catch (_) { return ' '; }
    }
    return ENTITIES[k] != null ? ENTITIES[k] : m;
  });
}

function stripTags(s) { return decodeEntities(String(s || '').replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim(); }

/** Title, text with heading markers ("\n# Heading\n"), and the page's links. */
function htmlToDoc(html, pageUrl) {
  let h = String(html || '');
  const titleM = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(h);
  let title = titleM ? stripTags(titleM[1]) : '';
  const links = [];
  const linkRe = /<a\b[^>]*?\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let lm;
  while ((lm = linkRe.exec(h)) && links.length < 2000) {
    const href = decodeEntities(lm[1] || lm[2] || lm[3] || '');
    try { links.push(new URL(href, pageUrl).toString()); } catch (_) {}
  }
  h = h.replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(script|style|noscript|svg|template|iframe|nav|header|footer|aside|form|button)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const main = /<(main|article)\b[^>]*>([\s\S]*?)<\/\1\s*>/i.exec(h);
  if (main && main[2].length > 200) h = main[2];
  else { const body = /<body\b[^>]*>([\s\S]*?)<\/body\s*>/i.exec(h); if (body) h = body[1]; }
  h = h.replace(/<h([1-4])\b[^>]*>([\s\S]*?)<\/h\1\s*>/gi, (_, lvl, inner) => `\n\n${'#'.repeat(Number(lvl))} ${stripTags(inner)}\n\n`)
    .replace(/<pre\b[^>]*>([\s\S]*?)<\/pre\s*>/gi, (_, inner) => `\n\n${decodeEntities(inner.replace(/<[^>]+>/g, ''))}\n\n`)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<(br|hr)\b[^>]*>/gi, '\n')
    .replace(/<\/(p|div|section|tr|table|ul|ol|dl|dd|dt|blockquote|li)\s*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  const text = decodeEntities(h).replace(/[ \t\f\v]+/g, ' ').replace(/ *\n */g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!title) { const h1 = /^# (.+)$/m.exec(text); if (h1) title = h1[1].trim(); }
  return { title: title.slice(0, 200), text, links };
}

/** Markdown or text page: headings are already "#" lines. */
function textToDoc(text) {
  const t = String(text || '').replace(/\r\n/g, '\n');
  const h1 = /^#\s+(.+)$/m.exec(t);
  return { title: h1 ? h1[1].trim().slice(0, 200) : '', text: t, links: [] };
}

/** Sections split at headings, long ones cut near CHUNK_CHARS at paragraph breaks: [{ heading, body }]. */
function chunkDoc(doc) {
  const out = [];
  const trail = [];
  let buf = [];
  const flush = () => {
    const body = buf.join('\n').trim();
    buf = [];
    if (body.length < 40) return;
    const heading = trail.filter(Boolean).join(' › ').slice(0, 300);
    if (body.length <= CHUNK_CHARS * 1.25) { out.push({ heading, body }); return; }
    let piece = '';
    for (const para of body.split(/\n{2,}/)) {
      if (piece && piece.length + para.length > CHUNK_CHARS) { out.push({ heading, body: piece.trim() }); piece = ''; }
      if (para.length > CHUNK_CHARS * 1.5) {
        for (let i = 0; i < para.length; i += CHUNK_CHARS) out.push({ heading, body: para.slice(i, i + CHUNK_CHARS).trim() });
        continue;
      }
      piece += (piece ? '\n\n' : '') + para;
    }
    if (piece.trim().length >= 40) out.push({ heading, body: piece.trim() });
  };
  for (const line of String(doc.text || '').split('\n')) {
    const m = /^(#{1,4})\s+(.+)$/.exec(line);
    if (m) {
      flush();
      const lvl = m[1].length;
      trail.length = lvl - 1;
      trail[lvl - 1] = m[2].trim();
      continue;
    }
    buf.push(line);
  }
  flush();
  return out;
}

// ---------- storage ----------

let dbInst = null;
let dbFile = '';
function db() {
  const file = path.join(docsDir(), 'docs.db');
  if (dbInst && dbFile === file) return dbInst;
  if (dbInst) { try { dbInst.close(); } catch (_) {} dbInst = null; }
  const { nativeSqlite, openNative } = require('./ide/native-sqlite');
  if (!nativeSqlite()) throw new Error('Docs indexing needs the built-in SQLite of Node 22.13 or later.');
  const d = openNative(file).db;
  d.exec(`
    CREATE TABLE IF NOT EXISTS sources (name TEXT PRIMARY KEY, url TEXT NOT NULL, prefix TEXT NOT NULL, status TEXT, pages INTEGER DEFAULT 0, chunks INTEGER DEFAULT 0, bytes INTEGER DEFAULT 0, skipped INTEGER DEFAULT 0, error TEXT, max_pages INTEGER, created_at INTEGER, indexed_at INTEGER);
    CREATE TABLE IF NOT EXISTS pages (id INTEGER PRIMARY KEY, source TEXT NOT NULL, url TEXT NOT NULL, title TEXT);
    CREATE INDEX IF NOT EXISTS pages_source ON pages(source);
    CREATE VIRTUAL TABLE IF NOT EXISTS chunks USING fts5(source UNINDEXED, url UNINDEXED, title, heading, body, tokenize = 'porter unicode61');
    CREATE TABLE IF NOT EXISTS vecs (id INTEGER PRIMARY KEY, source TEXT NOT NULL, vec BLOB);
    CREATE INDEX IF NOT EXISTS vecs_source ON vecs(source);
  `);
  // frontier: where an unfinished crawl stopped (the pages still to fetch), so it can resume after a quit.
  // crawler: the ticket of the crawl that is at work, "<process>:<random>"; beat_at: when that crawl last said that it
  // is alive; wish: 'stop' when another Akron was asked to stop it.
  const there = new Set(d.prepare('PRAGMA table_info(sources)').all().map((c) => c.name));
  for (const [col, type] of [['frontier', 'TEXT'], ['crawler', 'TEXT'], ['beat_at', 'INTEGER'], ['wish', 'TEXT']]) {
    if (!there.has(col)) try { d.exec(`ALTER TABLE sources ADD COLUMN ${col} ${type}`); } catch (e) { if (!/duplicate column/i.test(String(e && e.message))) throw e; } // another Akron was first
  }
  markInterrupted(d);
  dbInst = d;
  dbFile = file;
  return d;
}

/** Does somebody still crawl this row? Another Akron (the app, the `akron` command, a server) may be at it. */
function beingCrawled(r) {
  const ticket = String(r.crawler || '');
  const pid = Number(ticket.split(':')[0]) || 0;
  if (!pid) return false;
  if (pid === process.pid) return Boolean(running.get(r.name) && running.get(r.name).ticket === ticket);
  const beat = Number(r.beat_at) || 0;
  // A later program can have the same number: it does not write, and nothing that ran before this computer started does.
  // Nor is a beat from the future one: the clock was wrong then, and a crawl that lives corrects its beat in a second.
  if (Date.now() - beat > BEAT_OLD_MS || beat > Date.now() + BEAT_AHEAD_MS || beat < Date.now() - os.uptime() * 1000) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return Boolean(e && e.code === 'EPERM'); }
}
/** A crawl whose Akron has quit is marked interrupted; resumeInterrupted() (shortly after start, and on the next
 *  @docs use) carries on from its saved frontier. One that another Akron is working on is left alone: it was
 *  marked too, and then the same site was fetched twice. */
function markInterrupted(d) {
  for (const r of d.prepare("SELECT name, crawler, beat_at, wish, frontier FROM sources WHERE status IN ('indexing', 'queued')").all()) {
    if (beingCrawled(r)) continue;
    const stop = r.wish === 'stop'; // its Akron quit before it saw the wish
    d.prepare(`UPDATE sources SET status = ?${stop ? ', frontier = NULL, crawler = NULL' : ''}, wish = NULL WHERE name = ? AND crawler IS ? AND beat_at IS ? AND status IN ('indexing', 'queued')`).run(stop ? stoppedAs(r) : 'interrupted', r.name, r.crawler, r.beat_at);
  }
}

/** One change to the index as a whole; `ticket`: only while that crawl still owns the source. False: it does not. */
function inOne(d, name, ticket, change) {
  d.exec('BEGIN IMMEDIATE');
  try {
    const mine = !ticket || Boolean(d.prepare('SELECT 1 FROM sources WHERE name = ? AND crawler = ?').get(name, ticket));
    if (mine) change();
    d.exec('COMMIT');
    return mine;
  } catch (e) { try { d.exec('ROLLBACK'); } catch (_) {} throw e; }
}

function closeDb() { clearTimeout(retryTimer); if (dbInst) { try { dbInst.close(); } catch (_) {} } dbInst = null; dbFile = ''; }

const rowToSource = (r) => r && ({
  name: r.name, url: r.url, prefix: r.prefix, status: r.status || 'ready', pages: Number(r.pages) || 0, chunks: Number(r.chunks) || 0,
  bytes: Number(r.bytes) || 0, skipped: Number(r.skipped) || 0, error: r.error || '', maxPages: Number(r.max_pages) || DEFAULT_MAX_PAGES,
  createdAt: Number(r.created_at) || 0, indexedAt: Number(r.indexed_at) || 0, running: running.has(r.name),
});

function listSources() {
  markInterrupted(db());
  return db().prepare('SELECT * FROM sources ORDER BY name').all().map(rowToSource);
}

/** The name a source is stored under. As given first: older versions stored names that slugName now makes shorter. */
function storedName(d, name) {
  const given = String(name || '');
  return d.prepare('SELECT 1 FROM sources WHERE name = ?').get(given) ? given : slugName(given);
}

function getSource(name) {
  const d = db();
  return rowToSource(d.prepare('SELECT * FROM sources WHERE name = ?').get(storedName(d, name)));
}

function clearSourceRows(d, name) {
  d.prepare('DELETE FROM pages WHERE source = ?').run(name);
  d.prepare('DELETE FROM chunks WHERE source = ?').run(name);
  d.prepare('DELETE FROM vecs WHERE source = ?').run(name);
}

function vecBlob(text) {
  const v = require('./ide/embedder').embedSparse384(text);
  return Buffer.from(new Float32Array(v).buffer);
}
function blobVec(b) {
  if (!b) return null;
  const buf = Buffer.isBuffer(b) ? b : Buffer.from(b);
  return Array.from(new Float32Array(buf.buffer, buf.byteOffset, Math.floor(buf.byteLength / 4)));
}

/** Save one page (`first`: in place of the old index). `andRow(passages)` writes the counts and the frontier in the same
 *  step: a crawl killed between the two had the page, but not its links. Returns the number of passages, or -1 when the
 *  crawl lost the source. */
function storePage(d, name, ticket, url, doc, first, andRow) {
  const pieces = chunkDoc(doc);
  const saved = inOne(d, name, ticket, () => {
    if (first) clearSourceRows(d, name);
    d.prepare('INSERT INTO pages (source, url, title) VALUES (?, ?, ?)').run(name, url, doc.title || '');
    const insChunk = d.prepare('INSERT INTO chunks (source, url, title, heading, body) VALUES (?, ?, ?, ?, ?)');
    const insVec = d.prepare('INSERT INTO vecs (id, source, vec) VALUES (?, ?, ?)');
    for (const c of pieces) {
      const r = insChunk.run(name, url, doc.title || '', c.heading || '', c.body);
      insVec.run(Number(r.lastInsertRowid), name, vecBlob(`${doc.title} ${c.heading} ${c.body}`));
    }
    andRow(pieces.length);
  });
  return saved ? pieces.length : -1;
}

// ---------- crawl ----------

const running = new Map(); // name -> { ticket, ctl } of the crawl in this process

function netAllowed() { return require('./net-policy').allowed('docsIndexing'); }

const MAX_FRONTIER = 3000;

/**
 * The saved frontier of an unfinished crawl, or null: { queue: [url], before, tries, next }.
 * before: there until the crawl has saved its first page, so the index still holds the old pages; the status to go back
 *   to ('ready', 'partial' or ''). null: the pages are this crawl's own (older versions never wrote it).
 * tries, next: the site gave no answer; how often that was so in a row, and when it is asked again.
 */
function readFrontier(text) {
  try {
    const f = JSON.parse(text);
    if (!f || !Array.isArray(f.queue)) return null;
    return { queue: f.queue.filter((u) => typeof u === 'string').slice(0, MAX_FRONTIER), before: typeof f.before === 'string' ? f.before : null, tries: Number(f.tries) || 0, next: Number(f.next) || 0 };
  } catch (_) { return null; }
}
const writeFrontier = (queue, more) => JSON.stringify({ queue: queue.slice(0, MAX_FRONTIER), ...more });
/** What a source is after Stop: what it was, when the old index is still whole, else stopped. */
const stoppedAs = (row) => (readFrontier(row.frontier) || {}).before || 'stopped';
/** Stop for a crawl that waits to be carried on. Without its ticket one that still lives (after a sleep) ends as well. */
function stopWaiting(d, name) {
  const row = d.prepare("SELECT crawler, frontier FROM sources WHERE name = ? AND status = 'interrupted'").get(name);
  if (row) d.prepare("UPDATE sources SET status = ?, frontier = NULL, crawler = NULL, wish = NULL, error = NULL WHERE name = ? AND status = 'interrupted' AND crawler IS ?").run(stoppedAs(row), name, row.crawler);
}

/** The moment a waiting source is asked again. Never further away than the longest wait: the clock may have been wrong. */
const waitFor = (f) => Math.min(RETRY_MS * RETRY_STEPS, Math.max(0, f.next - Date.now()));

let retryTimer = null;
/**
 * While sources wait for their site, this Akron asks again by itself when the next one's time has come. The timer keeps
 * no process alive, and there is none when nothing waits. retryMs: tests pass a short one.
 */
function retryLater({ fetchImpl, lookup, delayMs, pauseMs, retryMs = RETRY_MS } = {}) {
  clearTimeout(retryTimer);
  if (!dbInst) return; // closed meanwhile
  let wait = retryMs;
  try {
    // Also one that another Akron is trying right now: that one may quit before it gets an answer.
    const waiting = dbInst.prepare("SELECT frontier FROM sources WHERE status IN ('interrupted', 'indexing')").all().map((r) => readFrontier(r.frontier)).filter((f) => f && f.tries);
    if (!waiting.length) return;
    wait = Math.max(retryMs, Math.min(...waiting.map(waitFor)));
  } catch (_) { /* the index is busy: looked at again in a minute */ }
  retryTimer = setTimeout(() => { resumeInterrupted({ fetchImpl, lookup, delayMs, pauseMs, retryMs, due: true }).catch(() => {}); }, wait);
  if (retryTimer.unref) retryTimer.unref();
}

const newTicket = () => `${process.pid}:${crypto.randomBytes(8).toString('hex')}`;

/**
 * Crawl one source into the index. Resolves when done (callers that start it from the UI do not wait).
 * opts: fetchImpl (tests pass one; default the global fetch), delayMs (tests 0), maxPages, lookup (DNS, tests),
 * pauseMs and retryMs (tests pass short ones), ticket (the row was added with it: it is this crawl's already),
 * resume (carry on from the saved frontier of an interrupted crawl, keeping the pages already indexed),
 * asked (somebody used the docs: such a try does not count towards MAX_TRIES).
 */
async function crawlSource(name, opts = {}) {
  const d = db();
  const src = getSource(name);
  if (!src) return { ok: false, error: 'No docs source named ' + name };
  const np = require('./net-policy');
  const mineNow = running.get(src.name);
  const row = d.prepare('SELECT name, status, crawler, beat_at, frontier FROM sources WHERE name = ?').get(src.name);
  // A crawl of this process whose ticket is gone (another Akron removed the source) is over; it just has not seen it yet.
  const mineHolds = Boolean(mineNow && mineNow.ticket === row.crawler);
  if (mineNow && !mineHolds) mineNow.ctl.abort();
  const ticket = opts.ticket || newTicket();
  if (row.crawler !== ticket) {
    if (mineHolds ? !mineNow.ctl.signal.aborted : /^(indexing|queued)$/.test(row.status) && beingCrawled(row)) return { ok: false, other: true, error: 'Already indexing.' };
    if (opts.resume && row.status !== 'interrupted') return { ok: false, other: true, error: 'Nothing to carry on.' };
    // The crawl takes the source in one step: of two Akrons that want it at the same moment, one gets it. From here on
    // it writes only while it holds the ticket, so a source that was removed, added again or taken over stays clean.
    const got = d.prepare("UPDATE sources SET status = 'indexing', crawler = ?, beat_at = ?, wish = NULL WHERE name = ? AND status IS ? AND crawler IS ? AND beat_at IS ?").run(ticket, Date.now(), src.name, row.status, row.crawler, row.beat_at);
    if (Number(got.changes) !== 1) return { ok: false, other: true, error: 'Already indexing.' };
  }
  const setStatus = (change) => {
    const patch = { ...change, beat_at: Date.now() };
    const keys = Object.keys(patch);
    d.prepare(`UPDATE sources SET ${keys.map((k) => k + ' = ?').join(', ')} WHERE name = ? AND crawler = ?`).run(...keys.map((k) => patch[k]), src.name, ticket);
  };
  if (!netAllowed()) { setStatus({ status: 'error', error: np.offMessage('docsIndexing') }); return { ok: false, error: np.offMessage('docsIndexing') }; }
  const scope = crawlScope(src.url);
  if (!scope) { setStatus({ status: 'error', error: 'Not an http(s) URL.' }); return { ok: false, error: 'Not an http(s) URL.' }; }
  const ctl = new AbortController();
  const signal = ctl.signal;
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const maxPages = Math.min(HARD_MAX_PAGES, Math.max(1, Number(opts.maxPages || src.maxPages) || DEFAULT_MAX_PAGES));
  const baseDelay = opts.delayMs != null ? Math.max(0, Number(opts.delayMs) || 0) : DEFAULT_DELAY_MS;
  const frontier = opts.resume ? readFrontier(row.frontier) : null;
  let pages = 0; let chunks = 0; let bytes = 0; let skipped = 0;
  let queue = frontier ? frontier.queue : [scope.start];
  let seen = new Set(queue);
  // The pages in the index are of an earlier crawl until the first page of this one is saved; `before` says so in the frontier.
  let needClear = !frontier || frontier.before != null;
  const before = frontier ? frontier.before : (/^(ready|partial)$/.test(src.status) ? src.status : '');
  const restoreOld = (msg) => {
    if (!needClear) return false;
    setStatus({ status: before || (msg ? 'error' : 'stopped'), pages: src.pages, chunks: src.chunks, bytes: src.bytes, skipped: src.skipped, frontier: null, error: msg ? String(msg).slice(0, 400) : null });
    return true;
  };
  /** How far it is, for a crawl that may be cut off here. */
  const sofar = (more) => (needClear ? { frontier: writeFrontier(queue, { before, ...more }) } : { pages, chunks, bytes, skipped, frontier: writeFrontier(queue, more) });
  let tries = frontier ? frontier.tries : 0;
  const pauseMs = opts.pauseMs != null ? Number(opts.pauseMs) || 0 : PAUSE_MS;
  const noAnswer = (msg) => Object.assign(new Error(msg), { noAnswer: true });
  let lastAt = 0;
  const hostState = {};
  const lookup = opts.lookup || defaultLookup;
  const rethrowRefused = (e) => { if (e && e.hostRefused) throw e; return { status: 0, error: e }; };
  // Alive, and is it still wanted? Asked beside the crawl, so that a slow page or a long wait between pages changes nothing.
  let beatAt = Date.now();
  const watch = setInterval(() => {
    try {
      const r = d.prepare('SELECT wish, status FROM sources WHERE name = ? AND crawler = ?').get(src.name, ticket);
      if (!r || r.wish === 'stop') { ctl.abort(); return; }
      // Called interrupted after this computer slept: it goes on here. The clock may also have been set back.
      if (Math.abs(Date.now() - beatAt) >= BEAT_MS || r.status === 'interrupted') { d.prepare("UPDATE sources SET beat_at = ?, status = 'indexing' WHERE name = ? AND crawler = ?").run(Date.now(), src.name, ticket); beatAt = Date.now(); }
    } catch (_) { /* the index is busy or closed for a moment: asked again in a second */ }
  }, WATCH_MS);
  if (watch.unref) watch.unref();
  running.set(src.name, { ticket, ctl });
  try {
    if (frontier) queue = queue.filter((u) => inScope(u, scope) && u.startsWith(scope.origin));
    if (!needClear) {
      // Carry on: the stored pages stay (each was saved in one transaction), the counts come from the tables.
      const done = d.prepare('SELECT url FROM pages WHERE source = ?').all(src.name).map((r) => r.url);
      pages = done.length;
      chunks = Number((d.prepare('SELECT COUNT(*) AS n FROM chunks WHERE source = ?').get(src.name) || {}).n) || 0;
      bytes = src.bytes; skipped = src.skipped;
      seen = new Set([...done, ...frontier.queue]);
      queue = queue.filter((u) => !done.includes(u));
      setStatus({ status: 'indexing', pages, chunks, error: null });
    } else {
      // The old rows (and their counts) stay until robots.txt and a first page have been read, so an offline
      // or refused re-index does not destroy a working index.
      setStatus({ status: 'indexing', error: null, ...(frontier ? {} : sofar()) });
    }
    // robots.txt first.
    let robots = { rules: [], delayMs: 0 };
    let rr = null;
    let robotsUrl = scope.origin + '/robots.txt';
    for (let hop = 0; hop <= 5; hop++) {
      rr = await fetchOnce(robotsUrl, { fetchImpl, signal, hostState, lookup }).catch(rethrowRefused);
      lastAt = Date.now();
      if (!(rr.status >= 300 && rr.status < 400)) break;
      let nu = null;
      try { nu = rr.location ? new URL(rr.location, robotsUrl) : null; } catch (_) { nu = null; }
      if (!nu || nu.origin !== scope.origin) throw new Error(`robots.txt of ${scope.origin} redirects ${nu ? 'to another site' : 'nowhere'}, so the site is not crawled.`);
      if (hop === 5) throw new Error(`robots.txt of ${scope.origin} redirected more than 5 times, so the site is not crawled.`);
      nu.hash = '';
      robotsUrl = nu.toString();
    }
    if (signal.aborted) throw new Error('stopped');
    if (rr.status >= 300 && rr.status < 400) throw new Error(`robots.txt of ${scope.origin} could not be read (HTTP ${rr.status}), so the site is not crawled.`);
    if (rr.status === 200) robots = parseRobots(rr.text);
    else if (rr.status === 0 || rr.status >= 500) {
      const msg = `robots.txt of ${scope.origin} could not be read (${rr.status ? 'HTTP ' + rr.status : 'no answer'}), so the site is not crawled.`;
      throw src.status === 'interrupted' ? noAnswer(msg) : new Error(msg); // a crawl begun just now says so at once
    }
    // 4xx: no robots.txt, everything allowed (RFC 9309).
    const delay = Math.max(baseDelay, robots.delayMs || 0);
    /** One request, politely late (never later than that: the clock may have been set back). */
    const ask = async (u) => {
      const wait = Math.min(delay, delay - (Date.now() - lastAt));
      if (wait > 0) await sleep(wait, signal);
      if (signal.aborted) throw new Error('stopped');
      if (!netAllowed()) throw new Error(np.offMessage('docsIndexing'));
      const r = await fetchOnce(u, { fetchImpl, signal, hostState, lookup }).catch(rethrowRefused);
      lastAt = Date.now();
      if (signal.aborted) throw new Error('stopped'); // a request given up is not a page without an answer
      return r;
    };
    let unanswered = []; // the pages that got no answer, in a row
    while (queue.length && pages < maxPages && chunks < MAX_CHUNKS && bytes < MAX_SOURCE_BYTES) {
      if (signal.aborted) throw new Error('stopped');
      let url = queue.shift();
      const u0 = new URL(url);
      if (!robotsAllows(robots, u0.pathname + u0.search)) { skipped++; continue; }
      let res = null;
      for (let hop = 0; hop < 5; hop++) {
        res = await ask(url);
        if (res.status >= 300 && res.status < 400 && res.location) {
          let next;
          try { next = new URL(res.location, url); next.hash = ''; next = next.toString(); } catch (_) { res = null; break; }
          const nu = new URL(next);
          if (nu.origin !== scope.origin || !inScope(next, scope) || !robotsAllows(robots, nu.pathname + nu.search)) { res = null; break; }
          if (seen.has(next) && next !== url) { res = null; break; }
          seen.add(next);
          url = next;
          continue;
        }
        break;
      }
      const later = res && (res.status === 429 || res.status === 503); // the site says itself: not now
      if (res && (res.status === 0 || later)) {
        // Put back, behind the others: one page that never answers does not keep them waiting.
        queue.push(url);
        unanswered.push(url);
        if (unanswered.length < NO_ANSWERS) { await sleep(pauseMs * 2 ** (unanswered.length - 1), signal); continue; }
        if (tries < PAGE_TRIES || !(await ask(robotsUrl)).status) throw noAnswer(`${scope.origin} ${later ? `asks for a pause (HTTP ${res.status})` : 'gives no answer'}${pages ? '; the pages so far are kept' : ''}.`);
        // It went on like this for several tries, and the site itself does answer: it is these pages, not the network.
        skipped += new Set(unanswered).size;
        queue = queue.filter((u) => !unanswered.includes(u));
        unanswered = [];
        continue;
      }
      unanswered = []; tries = 0;
      if (!res || res.status !== 200) { skipped++; continue; }
      const isHtml = /text\/html|application\/xhtml/.test(res.type);
      const isText = /text\/(plain|markdown|x-markdown)/.test(res.type);
      if (!isHtml && !isText) { skipped++; continue; }
      const doc = isHtml ? htmlToDoc(res.text, url) : textToDoc(res.text);
      bytes += Buffer.byteLength(res.text || '', 'utf8');
      for (const link of doc.links) {
        let l;
        try { const lu = new URL(link); lu.hash = ''; if (lu.search) continue; l = lu.toString(); } catch (_) { continue; }
        if (seen.has(l) || SKIP_EXT.test(new URL(l).pathname) || !l.startsWith(scope.origin) || !inScope(l, scope)) continue;
        seen.add(l);
        if (seen.size > maxPages * 20) break;
        queue.push(l);
      }
      if (doc.text.length >= 40) {
        const n = storePage(d, src.name, ticket, url, doc, needClear, (more) => setStatus({ pages: pages + 1, chunks: chunks + more, bytes, skipped, frontier: writeFrontier(queue) }));
        if (n < 0) throw new Error('stopped'); // removed, or taken over by another Akron
        needClear = false;
        chunks += n;
        pages++;
      } else { skipped++; setStatus(sofar()); }
      if (opts.onProgress) { try { opts.onProgress({ name: src.name, pages, chunks }); } catch (_) {} }
    }
    if (signal.aborted) throw new Error('stopped'); // at the last page known so far: not "ready"
    if (!pages && restoreOld('No pages could be indexed under ' + scope.prefix + '; the earlier index was kept.')) return { ok: false, pages: 0, chunks: 0, skipped, error: 'No pages could be indexed.' };
    const status = pages ? 'ready' : 'error';
    setStatus({ status, pages, chunks, bytes, skipped, indexed_at: Date.now(), frontier: null, error: pages ? null : 'No pages could be indexed under ' + scope.prefix });
    return { ok: pages > 0, pages, chunks, skipped, error: pages ? undefined : 'No pages could be indexed.' };
  } catch (e) {
    let msg = String((e && e.message) || e);
    const stopped = msg === 'stopped';
    if (e && e.noAnswer) {
      tries = Math.max(1, tries + (opts.asked ? 0 : 1));
      if (tries < MAX_TRIES) {
        msg += ' Akron tries again by itself.';
        const next = Date.now() + (opts.retryMs || RETRY_MS) * Math.min(RETRY_STEPS, 2 ** (tries - 1));
        try {
          setStatus({ status: 'interrupted', error: msg, ...sofar({ tries, next }) });
          // Another Akron was asked to stop it in the last second, and the watcher above had no time to see it.
          const r = d.prepare('SELECT wish FROM sources WHERE name = ? AND crawler = ?').get(src.name, ticket);
          if (r && r.wish === 'stop') { stopWaiting(d, src.name); msg = 'Stopped.'; }
        } catch (_) {}
        retryLater(opts);
        return { ok: false, pages, chunks, error: msg };
      }
      msg += ` Akron asked ${tries} times and has given up; re-index these docs when the site is back.`;
    }
    try { if (restoreOld(stopped ? null : msg)) return { ok: false, pages: 0, chunks: 0, error: stopped ? 'Stopped.' : msg }; } catch (_) {}
    try { if (getSource(src.name)) setStatus({ status: stopped ? 'stopped' : (pages ? 'partial' : 'error'), pages, chunks, bytes, skipped, indexed_at: Date.now(), frontier: null, error: stopped ? null : msg.slice(0, 400) }); } catch (_) {}
    return { ok: false, pages, chunks, error: stopped ? 'Stopped.' : msg };
  } finally {
    clearInterval(watch);
    if (running.get(src.name) && running.get(src.name).ticket === ticket) running.delete(src.name);
  }
}

/** Add a source and start indexing it. With `wait` the promise resolves when the crawl ends. */
async function addSource({ name, url, maxPages, wait = false, ...how } = {}) {
  const scope = crawlScope(url);
  if (!scope) return { ok: false, error: 'Enter a full http(s) address, for example https://react.dev/reference/react' };
  const slug = slugName(name) || slugName(new URL(scope.start).hostname.replace(/^www\./, '').split('.')[0]);
  if (!slug) return { ok: false, error: 'Enter a short name for these docs.' };
  if (!netAllowed()) return { ok: false, error: require('./net-policy').offMessage('docsIndexing') };
  const mp = Math.min(HARD_MAX_PAGES, Math.max(1, Number(maxPages) || DEFAULT_MAX_PAGES));
  // The row has its crawl's ticket from the first moment: without one another Akron called it interrupted before the
  // crawl could take it. And of two that add the same name at once, one is told that it exists.
  const ticket = newTicket();
  const put = db().prepare("INSERT INTO sources (name, url, prefix, status, max_pages, created_at, crawler, beat_at) VALUES (?, ?, ?, 'indexing', ?, ?, ?, ?) ON CONFLICT (name) DO NOTHING").run(slug, scope.start, scope.prefix, mp, Date.now(), ticket, Date.now());
  if (Number(put.changes) !== 1) return { ok: false, error: `Docs named "${slug}" already exist. Pick another name or re-index them.` };
  const job = crawlSource(slug, { ...how, ticket });
  if (wait) { const r = await job; return { ...r, ok: r.ok, name: slug, source: getSource(slug) }; }
  job.catch(() => {});
  return { ok: true, name: slug, source: getSource(slug) };
}

async function reindexSource(name, { wait = false, ...how } = {}) {
  const src = getSource(name);
  if (!src) return { ok: false, error: 'No docs source named ' + name };
  const job = crawlSource(src.name, how);
  if (wait) return job;
  // A crawl that cannot start says so at once; one that runs is not waited for.
  const early = await Promise.race([job.catch(() => null), new Promise((r) => { setImmediate(() => r(null)); })]);
  job.catch(() => {});
  return early && early.ok === false && early.pages === undefined ? early : { ok: true, name: src.name };
}

/**
 * Resume every crawl that Akron quit in the middle of or that waits for the network (status "interrupted"), one source
 * at a time. Called shortly after start, when an interrupted source is used with @docs, and by retryLater (`due`: then
 * a source that waits is left alone until its time). A source without a saved frontier (indexed by an older version)
 * is crawled again from its start.
 */
let resuming = null;
function resumeInterrupted(opts = {}) {
  if (resuming) return resuming;
  const p = (async () => {
    const done = [];
    try {
      if (!netAllowed()) return { ok: false, resumed: done, error: require('./net-policy').offMessage('docsIndexing') };
      const d = db();
      markInterrupted(d);
      const only = opts.only ? storedName(d, opts.only) : '';
      for (const { name: n, frontier } of d.prepare("SELECT name, frontier FROM sources WHERE status = 'interrupted' ORDER BY name").all()) {
        if (only && n !== only) continue;
        const f = readFrontier(frontier);
        if (opts.due && f && f.tries && waitFor(f) > 0) continue;
        const r = await crawlSource(n, { ...opts, resume: true });
        if (r.other) continue; // another Akron was quicker, or it is finished
        done.push({ name: n, ok: !!r.ok, pages: r.pages || 0 });
      }
      return { ok: true, resumed: done };
    } catch (e) { return { ok: false, resumed: done, error: String((e && e.message) || e) }; } finally { retryLater(opts); }
  })();
  resuming = p;
  p.finally(() => { if (resuming === p) resuming = null; }).catch(() => {});
  return p;
}

/** Resume shortly after start, only when there is a docs index at all (no database is created for it). */
function scheduleResume(delayMs = 25000) {
  const t = setTimeout(() => {
    try { if (fs.existsSync(path.join(docsDir(), 'docs.db'))) resumeInterrupted().catch(() => {}); } catch (_) {}
  }, delayMs);
  if (t.unref) t.unref();
  return t;
}

/** Stop a crawl, also one that another Akron runs: that one reads the wish within a second and ends as if stopped there. */
function stopSource(name) {
  const d = db();
  const slug = storedName(d, name);
  const mine = running.get(slug);
  if (mine) mine.ctl.abort();
  // Its own crawl is told, unless another Akron has the source by now: then the wish is for that one.
  if (mine && d.prepare('SELECT 1 FROM sources WHERE name = ? AND crawler = ?').get(slug, mine.ticket)) return { ok: true };
  d.prepare("UPDATE sources SET wish = 'stop' WHERE name = ? AND status IN ('indexing', 'queued')").run(slug);
  markInterrupted(d); // nobody crawls it any more: stopped at once
  stopWaiting(d, slug);
  return { ok: true };
}

function removeSource(name) {
  const d = db();
  const slug = storedName(d, name);
  const mine = running.get(slug);
  if (mine) mine.ctl.abort();
  // With the row goes the ticket of a crawl at work, here or in another Akron: it cannot write any more.
  inOne(d, slug, '', () => { clearSourceRows(d, slug); d.prepare('DELETE FROM sources WHERE name = ?').run(slug); });
  return { ok: true };
}

// ---------- search ----------

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'what', 'how', 'why', 'when', 'where', 'which', 'does', 'can', 'are', 'was', 'use', 'using', 'into', 'about', 'please', 'docs', 'explain', 'show', 'tell', 'you', 'your', 'have', 'has', 'not', 'but', 'its', 'then', 'there', 'them', 'they', 'will', 'would', 'should', 'could']);

function queryTerms(q) {
  const out = [];
  for (const t of String(q || '').toLowerCase().match(/[\p{L}\p{M}\p{N}_]{2,}/gu) || []) {
    if (STOP.has(t) || out.includes(t)) continue;
    out.push(t);
    if (out.length >= 16) break;
  }
  return out;
}

/** The best chunks of one source for `query`: { ok, source, hits: [{ url, title, heading, text, score }] }. */
function search(name, query, { k = 6 } = {}) {
  const src = getSource(name);
  if (!src) return { ok: false, error: `No docs named "${slugName(name)}". Add them in Settings › Memory & Notebooks › Docs.` };
  const d = db();
  const terms = queryTerms(query);
  let rows;
  if (terms.length) {
    const match = terms.map((t) => `"${t}"`).join(' OR ');
    rows = d.prepare('SELECT rowid AS id, url, title, heading, body, bm25(chunks, 0, 0, 3.0, 2.0, 1.0) AS rank FROM chunks WHERE chunks MATCH ? AND source = ? ORDER BY rank LIMIT 40').all(match, src.name);
  }
  // Nothing to search for, or a question in another script than the docs: the first pages, not nothing.
  if (!terms.length || (!rows.length && !terms.some((t) => /[a-z0-9]/.test(t)))) {
    rows = d.prepare('SELECT rowid AS id, url, title, heading, body, 0 AS rank FROM chunks WHERE source = ? ORDER BY rowid LIMIT ?').all(src.name, k);
  }
  if (!rows.length) return { ok: true, source: src, hits: [] };
  const emb = require('./ide/embedder');
  const qv = terms.length ? emb.embedSparse384(terms.join(' ')) : null;
  const ranks = rows.map((r) => -Number(r.rank) || 0);
  const maxRank = Math.max(1e-9, ...ranks);
  const getVec = d.prepare('SELECT vec FROM vecs WHERE id = ?');
  const scored = rows.map((r, i) => {
    let cos = 0;
    if (qv) { const v = blobVec((getVec.get(r.id) || {}).vec); if (v) cos = emb.cosineSimilarity(Array.from(qv), v); }
    return { url: r.url, title: r.title, heading: r.heading, text: r.body, score: Number((0.65 * (ranks[i] / maxRank) + 0.35 * cos).toFixed(4)) };
  });
  if (terms.length) scored.sort((a, b) => b.score - a.score);
  return { ok: true, source: src, hits: scored.slice(0, Math.max(1, Math.min(20, k))) };
}

/** The `@docs:<name>` block for a turn, at most `maxChars`. */
function contextFor(name, query, opts = {}) {
  const { maxChars = 6000, k = 6 } = opts;
  let r;
  try { markInterrupted(db()); r = search(name, query, { k }); } catch (e) { return { ok: false, text: String((e && e.message) || e) }; }
  if (!r.ok) return { ok: false, text: r.error };
  const s = r.source;
  let resumedNote = '';
  if (s.status === 'interrupted' && !running.has(s.name) && netAllowed()) {
    resumeInterrupted({ ...(opts.resumeOpts || {}), asked: true }).catch(() => {});
    resumedNote = s.error
      ? ` Indexing is not finished because the site gave no answer; it is tried again in the background (${s.pages} pages so far).`
      : ` Indexing was interrupted when Akron quit and has resumed in the background (${s.pages} pages so far).`;
  }
  if (!r.hits.length) return { ok: true, text: `No passages in the "${s.name}" docs (${s.url}) match this message${s.status !== 'ready' ? ` (index status: ${s.status})` : ''}.${resumedNote}` };
  const room = maxChars - (resumedNote ? resumedNote.length + 1 : 0);
  const per = Math.max(400, Math.floor((room - 200) / r.hits.length));
  const parts = [`Top passages from the "${s.name}" docs (${s.url}, ${s.pages} pages indexed${s.status !== 'ready' ? `, status ${s.status}` : ''}):`];
  let used = parts[0].length;
  for (const h of r.hits) {
    const body = h.text.length > per ? h.text.slice(0, per) + '…' : h.text;
    const piece = `\n--- ${h.title || h.url}${h.heading ? ' › ' + h.heading : ''}\n${h.url}\n${body}`;
    if (used + piece.length > room) break;
    parts.push(piece);
    used += piece.length;
  }
  return { ok: true, text: parts.join('\n') + (resumedNote ? '\n' + resumedNote.trim() : '') };
}

module.exports = {
  slugName, crawlScope, parseRobots, robotsAllows, htmlToDoc, chunkDoc, queryTerms,
  listSources, getSource, addSource, reindexSource, removeSource, stopSource, crawlSource, search, contextFor, closeDb,
  resumeInterrupted, scheduleResume, checkHost, metadataHost,
  DEFAULT_MAX_PAGES, HARD_MAX_PAGES, USER_AGENT, _docsDir: docsDir,
};
