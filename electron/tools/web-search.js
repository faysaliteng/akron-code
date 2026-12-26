'use strict';
/**
 * Reliable multi-source WebSearch + DNS-rebinding-hardened WebFetch.
 * Zero external deps — uses native Node fetch / http(s) + URL/net IP checks.
 */

const dns = require('dns');
const dnsPromises = dns.promises;
const http = require('http');
const https = require('https');
const net = require('net');
const untrusted = require('../untrusted');

function isPrivateIpAddress(ip) {
  const s = String(ip || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!s) return true;
  if (s === '::1' || s === '::' || /^fe[89ab]/.test(s) || /^fe[c-f]/.test(s) || s.startsWith('fc') || s.startsWith('fd') || s.startsWith('ff')) return true;
  // NAT64 (64:ff9b::a.b.c.d) and the old IPv4-compatible form (::a.b.c.d / ::7f00:1) carry an IPv4 address.
  for (const pre of ['64:ff9b::', '::']) {
    if (s.startsWith(pre) && s !== '::1' && !s.startsWith('::ffff:')) {
      const tail = s.slice(pre.length);
      if (net.isIPv4(tail)) return isPrivateIpAddress(tail);
      const hp = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
      if (hp) { const hi = parseInt(hp[1], 16); const lo = parseInt(hp[2], 16); return isPrivateIpAddress(`${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`); }
    }
  }
  if (s.startsWith('::ffff:')) {
    const tail = s.slice(7);
    const hexPair = /^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(tail);
    if (hexPair) {
      const hi = parseInt(hexPair[1], 16);
      const lo = parseInt(hexPair[2], 16);
      const dotted = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateIpAddress(dotted);
    }
    return isPrivateIpAddress(tail);
  }
  if (!net.isIPv4(s)) return net.isIPv6(s) ? false : true;
  const parts = s.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127 || a >= 224) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && parts[2] === 0) return true;
  if (a === 198 && (b === 18 || b === 19)) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isExplicitlyAllowedLocal(host, sandbox) {
  const pol = sandbox && typeof sandbox.load === 'function' ? sandbox.load() : null;
  const allowList = [
    ...((pol && pol.network && pol.network.allowedDomains) || []),
    ...((pol && pol.sandbox && pol.sandbox.network && pol.sandbox.network.allowedDomains) || []),
  ];
  // Only a local name or a literal private IP the user listed is allowed-local. An allow-listed public name
  // keeps every SSRF check (DNS rebinding to 169.254.169.254 or 10.x must still be refused).
  const h = String(host || '').toLowerCase().replace(/^\[|\]$/g, '');
  const isLocalName = h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local');
  const isPrivateLiteral = net.isIP(h) && isPrivateIpAddress(h);
  if (!isLocalName && !isPrivateLiteral) return false;
  return allowList.some((d) => String(d || '').toLowerCase().replace(/^\[|\]$/g, '') === h);
}

async function assertPublicFetchTarget(urlStr, sandbox) {
  let u;
  try {
    u = new URL(urlStr);
  } catch (_) {
    throw new Error('absolute http(s) URL required');
  }
  if (!/^https?:$/i.test(u.protocol)) throw new Error(`unsupported URL protocol: ${u.protocol}`);

  const hostOk = sandbox && typeof sandbox.isHostAllowed === 'function' ? sandbox.isHostAllowed(urlStr) : true;
  if (hostOk !== true) throw new Error(hostOk.reason || `domain denied: ${u.hostname}`);

  // An IPv6 literal keeps its brackets in URL.hostname ("[::1]"): strip them, or net.isIP() says "not an IP",
  // the DNS lookup of "[::1]" fails quietly, and the loopback address was fetched (round 26).
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  const allowedLocal = isExplicitlyAllowedLocal(host, sandbox);

  if (!allowedLocal) {
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '0.0.0.0') {
      throw new Error(`SSRF blocked local hostname: ${host}`);
    }
    if (net.isIP(host)) {
      if (isPrivateIpAddress(host)) throw new Error(`SSRF blocked private/loopback IP: ${host}`);
    } else {
      try {
        const addrs = await dnsPromises.lookup(host, { all: true });
        for (const a of addrs || []) {
          if (a && a.address && isPrivateIpAddress(a.address)) {
            throw new Error(`SSRF blocked hostname "${host}" resolving to private IP ${a.address}`);
          }
        }
      } catch (e) {
        if (e && /SSRF blocked/.test(e.message)) throw e;
      }
    }
  }
  return u;
}

// Socket-level lookup prevents DNS rebinding between assertPublicFetchTarget() and connect().
// Decode a fetched body: charset from Content-Type, else <meta charset> / http-equiv in the first 4 KB,
// else UTF-8. Unknown labels fall back to UTF-8. When the body was cut at the byte cap, a trailing
// U+FFFD (a character split by the cut) is dropped.
function sniffCharset(buf, contentType) {
  const h = /charset\s*=\s*["']?([\w.:-]+)/i.exec(String(contentType || ''));
  if (h) return h[1];
  const head = Buffer.from(buf.subarray(0, 4096)).toString('latin1');
  let m = /<meta[^>]+charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(head);
  if (m) return m[1];
  m = /<meta[^>]+http-equiv\s*=\s*["']?content-type["']?[^>]*content\s*=\s*["'][^"']*charset\s*=\s*([\w.:-]+)/i.exec(head);
  return m ? m[1] : 'utf-8';
}

function decodeBody(buf, contentType, truncated = false) {
  let text;
  try { text = new TextDecoder(sniffCharset(buf, contentType), { fatal: false }).decode(buf); }
  catch (_) { text = new TextDecoder('utf-8', { fatal: false }).decode(buf); }
  if (truncated && text.endsWith('�')) text = text.slice(0, -1);
  return text;
}

const FETCH_HOP_TIMEOUT_MS = 20000;
const FETCH_TOTAL_TIMEOUT_MS = 45000;

function requestWithSafeLookup(urlObj, allowLocal, maxBytes = 5 * 1024 * 1024, timeoutMs = 15000, opts = {}) {
  const { signal = null, hopTimeoutMs = FETCH_HOP_TIMEOUT_MS } = opts || {};
  const totalMs = (opts && opts.totalMs) || FETCH_TOTAL_TIMEOUT_MS;
  // Always bounded: a server that keeps sending slowly never trips the idle timer, so the overall deadline ends it.
  const deadlineAt = (opts && opts.deadlineAt) || (Date.now() + totalMs);
  const fmtMs = (ms) => (ms < 1000 ? `${ms} ms` : `${Math.round(ms / 1000)} s`);
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) return reject(new Error('aborted'));
    const mod = urlObj.protocol === 'https:' ? https : http;
    let settled = false;
    let idleTimer = null;
    let deadlineTimer = null;
    let lastActivity = Date.now();
    let req = null;
    let onAbort = null;
    let partial = null; // set once a body is streaming: returns true when it settled with what arrived
    const cleanup = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (deadlineTimer) clearTimeout(deadlineTimer);
      if (signal && onAbort) { try { signal.removeEventListener('abort', onAbort); } catch (_) {} }
    };
    const succeed = (v) => { if (settled) return; settled = true; cleanup(); resolve(v); };
    const fail = (err) => {
      if (settled) return;
      settled = true; cleanup();
      try { req && req.destroy(); } catch (_) {}
      reject(err);
    };
    // A timer fired: keep what already arrived (partial page), otherwise error.
    const stop = (reason) => {
      if (settled) return;
      if (partial && partial(reason)) return;
      fail(new Error(reason === 'deadline' ? 'fetch deadline exceeded' : 'request timed out'));
    };
    const safeLookup = (hostname, lopts, cb) => {
      const options = typeof lopts === 'function' ? {} : (lopts || {});
      const done = typeof lopts === 'function' ? lopts : cb;
      dns.lookup(hostname, options, (err, address, family) => {
        if (err) return done(err);
        if (!allowLocal) {
          if (Array.isArray(address)) {
            const bad = address.find((a) => a && isPrivateIpAddress(a.address));
            if (bad) return done(new Error(`SSRF blocked resolved private IP ${bad.address}`));
          } else if (isPrivateIpAddress(address)) {
            return done(new Error(`SSRF blocked resolved private IP ${address}`));
          }
        }
        return done(null, address, family);
      });
    };
    // Idle timer: restarts whenever bytes arrive, so a big page on a slow link keeps going.
    const armIdle = () => {
      const left = hopTimeoutMs - (Date.now() - lastActivity);
      idleTimer = setTimeout(() => {
        if (Date.now() - lastActivity >= hopTimeoutMs) stop('idle'); else armIdle();
      }, Math.max(1, left));
      if (typeof idleTimer.unref === 'function') idleTimer.unref();
    };
    armIdle();
    // Hard overall deadline.
    deadlineTimer = setTimeout(() => stop('deadline'), Math.max(1, deadlineAt - Date.now()));
    if (typeof deadlineTimer.unref === 'function') deadlineTimer.unref();
    if (signal) {
      onAbort = () => fail(new Error('aborted'));
      signal.addEventListener('abort', onAbort, { once: true });
    }
    req = mod.request(urlObj, {
      method: 'GET',
      lookup: safeLookup,
      timeout: timeoutMs,
      headers: {
        'user-agent': 'AkronCode/1.6 (+https://akronlogic.com)',
        accept: 'text/html,application/json,text/plain,*/*',
      },
    }, (res) => {
      lastActivity = Date.now();
      if (res.statusCode >= 300 && res.statusCode < 400) {
        res.resume();
        return succeed({ status: res.statusCode, headers: res.headers, raw: '' });
      }
      const chunks = [];
      let total = 0;
      let truncatedBody = false;
      let note = '';
      const finish = () => {
        const buf = Buffer.concat(chunks);
        const out = { status: res.statusCode || 200, headers: res.headers, raw: decodeBody(buf, res.headers && res.headers['content-type'], truncatedBody), bytes: buf.length, truncated: truncatedBody };
        if (note) out.note = note;
        succeed(out);
      };
      partial = (reason) => {
        if (!chunks.length) return false;
        truncatedBody = true;
        note = reason === 'deadline'
          ? `(stopped after ${fmtMs(totalMs)}; partial page)`
          : `(stopped after ${fmtMs(hopTimeoutMs)} without data; partial page)`;
        try { res.destroy(); } catch (_) {}
        try { req && req.destroy(); } catch (_) {}
        finish();
        return true;
      };
      res.on('data', (chunk) => {
        lastActivity = Date.now();
        if (truncatedBody) return;
        total += chunk.length;
        if (total > maxBytes) {
          const keep = maxBytes - (total - chunk.length);
          if (keep > 0) chunks.push(chunk.subarray(0, keep));
          truncatedBody = true;
          try { res.destroy(); } catch (_) {}
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', finish);
      res.on('close', finish);
      res.on('error', fail);
    });
    req.on('timeout', () => stop('idle'));
    req.on('error', fail);
    req.end();
  });
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', copy: '©', reg: '®', mdash: '—', ndash: '–', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', trade: '™' };

function decodeEntities(s) {
  return String(s).replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z]+));/g, (m, dec, hex, name) => {
    if (name) return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, name) ? NAMED_ENTITIES[name] : m;
    const cp = dec != null ? parseInt(dec, 10) : parseInt(hex, 16);
    if (!(cp > 0 && cp <= 0x10ffff) || (cp >= 0xd800 && cp <= 0xdfff)) return m;
    return cp === 0xa0 ? ' ' : String.fromCodePoint(cp);
  });
}

// Linear HTML-to-text scanner (no backtracking regexes, so hostile 5 MB pages cannot stall the main
// process). Comments, script/style/noscript/template are dropped; an opener with no closer drops the
// rest of the page once. <br> and block closers become newlines, other tags a space.
const RAW_CLOSERS = {
  script: /<\/script\s*>/gi,
  style: /<\/style\s*>/gi,
  noscript: /<\/noscript\s*>/gi,
  template: /<\/template\s*>/gi,
};
const PRE_CLOSER = /<\/pre\s*>/gi;
const BLOCK_CLOSE_RE = /^\/(?:p|div|li|ul|ol|tr|table|section|article|header|footer|nav|aside|main|blockquote|pre|h[1-6]|dt|dd|dl|form|figure|figcaption|details|summary)\s*$/i;
// Private-use stand-ins that carry <pre> whitespace and '&' through the collapsing passes.
const PRE_SENTINELS = { ' ': '', '\t': '', '\n': '', '&': '' };
const PRE_RESTORE = { '': ' ', '': '\t', '': '\n', '': '&' };

function openerAt(s, i, name) {
  const n = name.length;
  if (s.substr(i + 1, n).toLowerCase() !== name) return false;
  const c = s.charCodeAt(i + 1 + n); // NaN at the end of the string
  return !((c >= 48 && c <= 57) || (c >= 65 && c <= 90) || c === 95 || (c >= 97 && c <= 122));
}

function encodePre(innerHtml) {
  let t = decodeEntities(scanHtml(innerHtml, true)).replace(/\r\n?/g, '\n').replace(/^\n/, '').replace(/\n$/, '');
  return t.replace(/[ \t\n&\f\v]/g, (c) => PRE_SENTINELS[c] || PRE_SENTINELS[' ']);
}

function scanHtml(s, pre) {
  const out = [];
  const n = s.length;
  let i = 0;
  let noPre = false;
  const gap = pre ? '' : ' ';
  while (i < n) {
    const lt = s.indexOf('<', i);
    if (lt === -1) { out.push(i === 0 ? s : s.slice(i)); break; }
    if (lt > i) out.push(s.slice(i, lt));
    i = lt;
    if (s.startsWith('<!--', i)) {
      const e = s.indexOf('-->', i + 4);
      out.push(gap);
      if (e === -1) break; // unterminated comment: drop the rest
      i = e + 3;
      continue;
    }
    const c1 = s.charCodeAt(i + 1) | 32; // lower-cased first letter of the tag name
    if (c1 === 115 || c1 === 110 || c1 === 116) { // s(cript|tyle) n(oscript) t(emplate)
      let hit = null;
      for (const name of ['script', 'style', 'noscript', 'template']) {
        if (openerAt(s, i, name)) { hit = name; break; }
      }
      if (hit) {
        const re = RAW_CLOSERS[hit];
        re.lastIndex = i + 1 + hit.length;
        const m = re.exec(s);
        out.push(gap);
        if (!m) break; // no closer: drop the rest
        i = m.index + m[0].length;
        continue;
      }
    }
    if (c1 === 112 && !pre && !noPre && openerAt(s, i, 'pre')) { // <pre>
      const gt0 = s.indexOf('>', i + 1);
      if (gt0 !== -1) {
        PRE_CLOSER.lastIndex = gt0 + 1;
        const m = PRE_CLOSER.exec(s);
        if (m) {
          out.push('\n', encodePre(s.slice(gt0 + 1, m.index)), '\n');
          i = m.index + m[0].length;
          continue;
        }
      }
      noPre = true; // unclosed: treat as an ordinary tag, and do not search again
    }
    const gt = s.indexOf('>', i + 1);
    if (gt === -1) { out.push(s.slice(i)); break; } // no '>' left: nothing more can be a tag
    if (gt === i + 1) { out.push('<'); i++; continue; }
    const body = s.slice(i + 1, gt);
    out.push((/^br\b/i.test(body) || BLOCK_CLOSE_RE.test(body)) ? '\n' : gap);
    i = gt + 1;
  }
  return out.join('');
}

function stripTags(s) {
  const t = scanHtml(String(s || '').replace(/[-]/g, ''), false);
  return decodeEntities(t)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .replace(/[-]/g, (c) => PRE_RESTORE[c]);
}

function hostMatchesFilter(urlStr, allowedDomains = [], blockedDomains = []) {
  let host = '';
  try { host = new URL(urlStr).hostname.toLowerCase(); } catch (_) { return false; }
  const match = (pat) => {
    const p = String(pat || '').toLowerCase().trim().replace(/^\*\.?/, '');
    return p && (host === p || host.endsWith('.' + p));
  };
  if (Array.isArray(blockedDomains) && blockedDomains.length && blockedDomains.some(match)) return false;
  if (Array.isArray(allowedDomains) && allowedDomains.length && !allowedDomains.some(match)) return false;
  return true;
}

const SEARCH_STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'into', 'about', 'what',
  'when', 'where', 'which', 'how', 'why', 'who', 'are', 'was', 'were', 'has', 'have',
  'had', 'not', 'but', 'can', 'will', 'use', 'using', 'used', 'all', 'any', 'is', 'of', 'in', 'to', 'on', 'a', 'an',
]);

function extractCoreSearchQuery(query) {
  let q = String(query || '').trim().replace(/[?!.]+$/g, '');
  q = q.replace(/^(?:what\s+is(?:\s+the)?|who\s+is|where\s+is|how\s+(?:do\s+i|to)|explain|tell\s+me\s+about|define|find)\s+/i, '').trim();
  return q || String(query || '').trim();
}

function queryKeywords(query) {
  return String(query || '')
    .toLowerCase()
    .split(/[^a-z0-9._-]+/i)
    .map((t) => t.replace(/^[^a-z0-9]+|[^a-z0-9]+$/g, ''))
    .filter((t) => t.length >= 2 && !SEARCH_STOP_WORDS.has(t));
}

function scoreHit(hit, keywords) {
  if (!keywords.length) return 1;
  const hay = `${hit.title || ''} ${hit.url || ''} ${hit.snippet || ''}`.toLowerCase();
  let matched = 0;
  for (const kw of keywords) {
    if (hay.includes(kw)) matched++;
  }
  return matched / keywords.length;
}

async function searchBingRss(query, timeoutMs = 3000) {
  const hits = [];
  const res = await fetch('https://www.bing.com/search?format=rss&setlang=en-US&mkt=en-US&q=' + encodeURIComponent(query), {
    headers: {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      accept: 'application/rss+xml, application/xml, text/xml;q=0.9',
      'accept-language': 'en-US,en;q=0.9',
    },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return hits;
  const xml = await res.text();
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let m;
  while ((m = itemRe.exec(xml)) && hits.length < 10) {
    const block = m[1];
    const titleM = /<title>([\s\S]*?)<\/title>/i.exec(block);
    const linkM = /<link>([\s\S]*?)<\/link>/i.exec(block);
    const descM = /<description>([\s\S]*?)<\/description>/i.exec(block);
    const url = stripTags((linkM && linkM[1]) || '').trim();
    const title = stripTags((titleM && titleM[1]) || '').trim();
    const snippet = stripTags((descM && descM[1]) || '').slice(0, 260);
    if (url && /^https?:\/\//i.test(url)) {
      hits.push({ title: title || url, url, snippet, source: 'bing-rss' });
    }
  }
  return hits;
}

function unwrapDdgUrl(rawUrl) {
  let url = String(rawUrl || '').trim();
  const ud = /[?&]uddg=([^&]+)/.exec(url);
  if (ud) {
    try { url = decodeURIComponent(ud[1]); } catch (_) {}
  }
  if (url.startsWith('//')) url = 'https:' + url;
  return url;
}

async function searchDuckDuckGoHtml(query, timeoutMs = 2500) {
  const hits = [];
  const res = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      accept: 'text/html,application/xhtml+xml',
      'accept-language': 'en-US,en;q=0.9',
    },
    body: new URLSearchParams({ q: query, kl: 'us-en' }).toString(),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok || res.status === 202) return hits;
  const html = await res.text();
  if (/anomaly-modal|challenge-form|bot detection/i.test(html)) return hits;
  return parseDdgHtml(html);
}

// Hunt 58 (d5): the old single regex ended in a lazy `[\s\S]{0,1200}?` followed by an OPTIONAL snippet group, so it
// always matched zero characters there and the snippet was never captured. Hits carried only a title, and the
// keyword ranking (rankAndFilterHits) dropped most of them. Now each result link's own stretch of the page (up to
// the next result link) is searched for its snippet.
function parseDdgHtml(html) {
  const hits = [];
  const s = String(html || '');
  const linkRe = /<a[^>]*class=["'][^"']*result__a[^"']*["'][^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;
  const links = [];
  let m;
  while ((m = linkRe.exec(s))) links.push({ href: m[1], titleHtml: m[2], start: m.index, end: linkRe.lastIndex });
  for (let i = 0; i < links.length && hits.length < 10; i++) {
    const l = links[i];
    const url = unwrapDdgUrl(l.href);
    if (!url || !/^https?:\/\//i.test(url) || /duckduckgo\.com\/y\.js/i.test(url)) continue;
    const title = stripTags(l.titleHtml);
    const stop = i + 1 < links.length ? links[i + 1].start : s.length;
    const seg = s.slice(l.end, Math.min(stop, l.end + 4000));
    const sm = /class=["'][^"']*result__snippet[^"']*["'][^>]*>([\s\S]*?)<\/(?:a|div|td|span)>/i.exec(seg);
    const snippet = stripTags(sm ? sm[1] : '').slice(0, 260);
    if (title) hits.push({ title, url, snippet, source: 'ddg-html' });
  }
  return hits;
}

async function searchDuckDuckGoInstant(query, timeoutMs = 4500) {
  const hits = [];
  const res = await fetch('https://api.duckduckgo.com/?q=' + encodeURIComponent(query) + '&format=json&no_html=1&skip_disambig=1', {
    headers: { 'user-agent': 'AkronCode/1.6 (+https://akronlogic.com)', accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return hits;
  const j = await res.json().catch(() => null);
  if (!j) return hits;
  if (j.AbstractURL && /^https?:\/\//i.test(j.AbstractURL)) {
    hits.push({
      title: j.Heading || j.AbstractSource || j.AbstractURL,
      url: j.AbstractURL,
      snippet: String(j.AbstractText || '').slice(0, 260),
      source: 'ddg-instant',
    });
  }
  for (const r of (Array.isArray(j.Results) ? j.Results : [])) {
    if (r && r.FirstURL && /^https?:\/\//i.test(r.FirstURL)) {
      hits.push({ title: stripTags(r.Text || r.FirstURL).slice(0, 120), url: r.FirstURL, snippet: stripTags(r.Text || ''), source: 'ddg-instant' });
    }
  }
  const collectTopics = (arr) => {
    for (const t of (Array.isArray(arr) ? arr : [])) {
      if (t && Array.isArray(t.Topics)) collectTopics(t.Topics);
      else if (t && t.FirstURL && /^https?:\/\//i.test(t.FirstURL) && hits.length < 8) {
        hits.push({ title: stripTags(t.Text || t.FirstURL).slice(0, 120), url: t.FirstURL, snippet: stripTags(t.Text || '').slice(0, 220), source: 'ddg-instant' });
      }
    }
  };
  collectTopics(j.RelatedTopics);
  return hits;
}

async function searchBraveOrTavily(query, timeoutMs = 8000) {
  const tavily = process.env.TAVILY_API_KEY;
  if (tavily) {
    const r = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ api_key: tavily, query, max_results: 8, include_answer: false }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.ok) {
      const j = await r.json();
      return (j.results || []).map((x) => ({ title: x.title || x.url, url: x.url, snippet: x.content || '', source: 'tavily' }));
    }
  }
  const brave = process.env.BRAVE_SEARCH_API_KEY;
  if (brave) {
    const r = await fetch('https://api.search.brave.com/res/v1/web/search?count=8&q=' + encodeURIComponent(query), {
      headers: { 'X-Subscription-Token': brave, accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.ok) {
      const j = await r.json();
      return ((j.web && j.web.results) || []).map((x) => ({ title: x.title || x.url, url: x.url, snippet: x.description || '', source: 'brave' }));
    }
  }
  const searx = process.env.SEARXNG_URL;
  if (searx) {
    const r = await fetch(searx.replace(/\/$/, '') + '/search?format=json&q=' + encodeURIComponent(query), {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (r.ok) {
      const j = await r.json();
      return (j.results || []).slice(0, 8).map((x) => ({ title: x.title || x.url, url: x.url, snippet: x.content || '', source: 'searxng' }));
    }
  }
  return null;
}

async function searchStructuredPublicApis(query, coreQuery, timeoutMs = 6000) {
  const hits = [];
  const q = coreQuery || query;
  const tasks = [
    searchDuckDuckGoInstant(q, timeoutMs).then((list) => hits.push(...list)).catch(() => {}),
    fetch('https://en.wikipedia.org/w/api.php?action=opensearch&limit=5&format=json&search=' + encodeURIComponent(q), {
      headers: { 'user-agent': 'AkronCode/1.6 (+https://akronlogic.com)' },
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((arr) => {
        const titles = Array.isArray(arr && arr[1]) ? arr[1] : [];
        const descs = Array.isArray(arr && arr[2]) ? arr[2] : [];
        const urls = Array.isArray(arr && arr[3]) ? arr[3] : [];
        titles.forEach((t, i) => {
          if (urls[i]) hits.push({ title: t, url: urls[i], snippet: String(descs[i] || '').slice(0, 220), source: 'wikipedia-open' });
        });
      }).catch(() => {}),
    fetch('https://en.wikipedia.org/w/api.php?action=query&list=search&utf8=1&format=json&srlimit=4&srsearch=' + encodeURIComponent(q), {
      headers: { 'user-agent': 'AkronCode/1.6 (+https://akronlogic.com)' },
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        for (const item of ((j && j.query && j.query.search) || [])) {
          if (item && item.title) {
            const url = 'https://en.wikipedia.org/wiki/' + encodeURIComponent(String(item.title).replace(/\s+/g, '_'));
            hits.push({ title: item.title, url, snippet: stripTags(item.snippet || '').slice(0, 220), source: 'wikipedia' });
          }
        }
      }).catch(() => {}),
    fetch('https://developer.mozilla.org/api/v1/search?q=' + encodeURIComponent(q) + '&locale=en-US', {
      headers: { 'user-agent': 'AkronCode/1.6 (+https://akronlogic.com)', accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        for (const doc of ((j && j.documents) || []).slice(0, 4)) {
          if (doc && doc.mdn_url && doc.title) {
            hits.push({
              title: `${doc.title} — MDN`,
              url: 'https://developer.mozilla.org' + doc.mdn_url,
              snippet: stripTags(doc.summary || '').slice(0, 240),
              source: 'mdn',
            });
          }
        }
      }).catch(() => {}),
    fetch('https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=relevance&site=stackoverflow&pagesize=4&q=' + encodeURIComponent(q), {
      headers: { 'user-agent': 'AkronCode/1.6' },
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        for (const item of (j && j.items) || []) {
          if (item && item.link && item.title) {
            hits.push({ title: stripTags(item.title), url: item.link, snippet: `StackOverflow (score ${item.score || 0}, answers ${item.answer_count || 0})`, source: 'stackoverflow' });
          }
        }
      }).catch(() => {}),
    fetch('https://hn.algolia.com/api/v1/search?hitsPerPage=4&query=' + encodeURIComponent(q), { signal: AbortSignal.timeout(timeoutMs) })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        for (const h of (j && j.hits) || []) {
          const url = h.url || (h.objectID ? `https://news.ycombinator.com/item?id=${h.objectID}` : '');
          if (url && h.title) hits.push({ title: h.title, url, snippet: stripTags(h.story_text || h.comment_text || `HN (${h.points || 0} pts)`).slice(0, 220), source: 'hn' });
        }
      }).catch(() => {}),
    fetch('https://api.github.com/search/repositories?per_page=4&q=' + encodeURIComponent(q), {
      headers: { 'user-agent': 'AkronCode/1.6', accept: 'application/vnd.github+json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        for (const repo of (j && j.items) || []) {
          if (repo.html_url) hits.push({ title: repo.full_name, url: repo.html_url, snippet: repo.description || `${repo.stargazers_count || 0} stars`, source: 'github' });
        }
      }).catch(() => {}),
    fetch('https://registry.npmjs.org/-/v1/search?size=4&text=' + encodeURIComponent(q), {
      headers: { 'user-agent': 'AkronCode/1.6', accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        for (const obj of (j && j.objects) || []) {
          const pkg = obj && obj.package;
          if (pkg && pkg.name) {
            hits.push({
              title: `npm: ${pkg.name}`,
              url: (pkg.links && (pkg.links.npm || pkg.links.homepage || pkg.links.repository)) || ('https://www.npmjs.com/package/' + encodeURIComponent(pkg.name)),
              snippet: stripTags(pkg.description || '').slice(0, 220),
              source: 'npm',
            });
          }
        }
      }).catch(() => {}),
  ];
  await Promise.all(tasks);
  return hits;
}

function rankAndFilterHits(hits, query, { minScore = 0.25 } = {}) {
  const kws = queryKeywords(query);
  // The keywords are Latin letters and digits only: a Russian or Japanese question with one of them in it ("… 2026")
  // lost every result that did not repeat the year (hunt 61). Such a query is ranked, not filtered.
  const otherScript = /[^\P{L}\p{Script=Latin}]/u.test(String(query || ''));
  const seen = new Set();
  const scored = [];
  for (const h of hits || []) {
    if (!h || !h.url || seen.has(h.url)) continue;
    seen.add(h.url);
    const s = scoreHit(h, kws);
    if (kws.length > 0 && !otherScript && s < minScore && h.source !== 'tavily' && h.source !== 'brave' && h.source !== 'searxng') {
      continue;
    }
    scored.push({ ...h, _score: s });
  }
  scored.sort((a, b) => b._score - a._score);
  return scored;
}

async function webSearch({ query, allowed_domains, blocked_domains } = {}) {
  const q = String(query || '').trim();
  if (!q) return 'Error: query required';
  const coreQ = extractCoreSearchQuery(q);
  try {
    const applyDomain = (arr) => (arr || []).filter((h) => h && h.url && hostMatchesFilter(h.url, allowed_domains, blocked_domains));
    let filtered = applyDomain((await searchBraveOrTavily(q)) || []);
    if (!filtered.length) {
      const [ddgH, bing, pubHits] = await Promise.all([
        searchDuckDuckGoHtml(q).catch(() => []),
        searchBingRss(q).catch(() => []),
        searchStructuredPublicApis(q, coreQ).catch(() => []),
      ]);
      // Fix N18: apply domain filters BEFORE ranking/truncating so allowed_domains never gets starved.
      const domainSafe = applyDomain([...ddgH, ...bing, ...pubHits]);
      const kws = queryKeywords(coreQ);
      const minScore = kws.length >= 2 ? 0.34 : 0.25;
      filtered = rankAndFilterHits(domainSafe, coreQ, { minScore });
    }
    filtered = filtered.slice(0, 8);
    if (!filtered.length) return '(no results)';
    const text = filtered
      .map((h, i) => `${i + 1}. ${h.title}\n   URL: ${h.url}${h.snippet ? `\n   ${h.snippet}` : ''}`)
      .join('\n\n');
    return untrusted.wrapUntrusted(text, { source: 'WebSearch', url: q });
  } catch (e) {
    return 'Error searching: ' + (e && e.message ? e.message : String(e));
  }
}

async function webFetch({ url, prompt, sandbox, truncate = (s) => s, signal = null } = {}) {
  if (!url) return 'Error: absolute http(s) URL required';
  try {
    let currentUrl = String(url).trim();
    let res = null;
    const deadlineAt = Date.now() + FETCH_TOTAL_TIMEOUT_MS;
    for (let hop = 0; hop < 6; hop++) {
      if (signal && signal.aborted) throw new Error('aborted');
      if (Date.now() >= deadlineAt) throw new Error('fetch deadline exceeded');
      const uObj = await assertPublicFetchTarget(currentUrl, sandbox);
      const allowLocal = isExplicitlyAllowedLocal(uObj.hostname.toLowerCase().replace(/^\[|\]$/g, ''), sandbox);
      res = await requestWithSafeLookup(uObj, allowLocal, undefined, undefined, { signal, deadlineAt });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers && (res.headers.location || res.headers.Location);
        if (!loc) break;
        currentUrl = new URL(Array.isArray(loc) ? loc[0] : loc, currentUrl).toString();
        continue;
      }
      break;
    }
    if (!res) return 'Error fetching URL: empty response';
    if (res.status >= 300 && res.status < 400) return 'Error fetching URL: too many redirects';

    const ct = String((res.headers && (res.headers['content-type'] || res.headers['Content-Type'])) || '');
    const raw = res.raw || '';
    let text = ct.includes('text/html') ? stripTags(raw) : raw;
    if (prompt && text.length > 4000) {
      const words = String(prompt).toLowerCase().split(/\W+/).filter((w) => w.length >= 3).slice(0, 8);
      if (words.length) {
        const idx = text.split(/\n+/).filter((l) => words.some((w) => l.toLowerCase().includes(w))).join('\n');
        if (idx) text = idx;
      }
    }
    const noteLine = res.note ? `\n${res.note}` : '';
    return untrusted.wrapUntrusted(truncate(`URL: ${currentUrl} (HTTP ${res.status})${noteLine}\n\n${text}`), { source: 'WebFetch', url: currentUrl });
  } catch (e) {
    return 'Error fetching URL: ' + (e && e.message ? e.message : String(e));
  }
}

module.exports = {
  isPrivateIpAddress,
  assertPublicFetchTarget,
  extractCoreSearchQuery,
  rankAndFilterHits,
  webSearch,
  webFetch,
  _internal: {
    isExplicitlyAllowedLocal,
    isPrivateIpAddress,
    assertPublicFetchTarget,
    hostMatchesFilter,
    queryKeywords,
    scoreHit,
    rankAndFilterHits,
    stripTags,
    parseDdgHtml,
    decodeBody,
    decodeEntities,
    requestWithSafeLookup,
  },
};
