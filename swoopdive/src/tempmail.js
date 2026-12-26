'use strict';
/**
 * A temporary email address for opening an account, and the verification code or link a site
 * sends to it. Uses Guerrilla Mail's public JSON API (no key, no account). `wait` polls until a
 * message arrives and pulls out the code and the links it holds.
 */
const fs = require('fs');
const path = require('path');

const BASE = 'https://api.guerrillamail.com/ajax.php';
const SITE = 'guerrillamail.com';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X) SwoopDive';

function decodeEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)));
}

/** HTML mail -> plain text. */
function textOf(html) {
  return decodeEntities(String(html || '')
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li|h\d|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ').replace(/\n\s+/g, '\n').trim();
}

/** Web links in a mail (Guerrilla Mail's own links left out). */
function linksOf(text) {
  const out = [];
  const re = /https?:\/\/[^\s"'<>()]+/gi;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const u = m[0].replace(/[.,;:!?]+$/, '');
    if (!/guerrillamail/i.test(u) && !out.includes(u)) out.push(u);
  }
  return out;
}

/** The verification code in a mail: digits near the word "code", else a 4-8 digit number, else an alphanumeric code. */
function codeOf(text) {
  const t = String(text || '');
  const said = /\b(?:code|pin|otp|passcode)\b(?:\s+is\b\s*:?|\s*[:：]|[ \t]+(?!(?:19|20)\d\d\b))\s*["'“‘(]?((?=[A-Za-z0-9]*\d)[A-Za-z0-9]{4,10})\b(?![- ]?\d)/i.exec(t); if (said) return said[1]; // "your code is K7P2QX"
  const found = [];
  const add = (v) => { const c = String(v || '').replace(/\s+/g, ''); if (c && !found.includes(c)) found.push(c); };
  const context = /(?:verification|verify|confirmation|confirm|activation|activate|security|one[- ]time|login|sign[- ]?in|account|otp|pin|code)[^0-9A-Za-z]{0,18}([A-Za-z0-9]{3,10}(?:[- ][A-Za-z0-9]{3,10})?)/gi;
  let m;
  while ((m = context.exec(t))) add(m[1]);
  const split6 = t.match(/\b\d{3}[ -]\d{3}\b/g) || []; split6.forEach(add);
  const d6 = t.match(/\b\d{6}\b/g) || []; d6.forEach(add);
  const d48 = t.match(/\b\d{4,8}\b/g) || []; d48.forEach(add);
  const alnum = t.match(/\b(?=[A-Za-z0-9]*\d)[A-Za-z0-9]{5,10}\b/g) || []; alnum.forEach(add);
  const rank = (c) => (/^\d{6}$/.test(c) ? 0 : /^(?:19|20)\d\d$/.test(c) ? 3 : /^\d{4,8}$/.test(c) ? 1 : 2);
  found.sort((a, b) => rank(a) - rank(b));
  const ok = found.find((c) => /^\d{4,8}$/.test(c) || (/[A-Za-z]/.test(c) && /\d/.test(c)));
  return ok || null;
}

/**
 * @param {object} o `{ base?, site?, fetchFn?, file?, now?, sleep?, pollMs? }`
 *   `file`: keep the current address there (so later runs can read the inbox again); none by default.
 */
function createTempMail({ base = BASE, site = SITE, fetchFn = null, file = '', now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = 2000 } = {}) {
  const doFetch = fetchFn || ((...a) => fetch(...a));
  let session = null;
  const seen = new Set();
  if (file) { try { const s = JSON.parse(fs.readFileSync(file, 'utf8')); if (s && s.sid && s.address) session = s; } catch (_) {} }
  const persist = () => { if (!file || !session) return; try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(session)); } catch (_) {} };

  async function api(params) {
    const q = new URLSearchParams({ lang: 'en', site, ...params });
    const res = await doFetch(`${base}?${q.toString()}`, { headers: { 'User-Agent': UA } });
    if (!res || !res.ok) throw new Error(`temporary mail: HTTP ${res ? res.status : 'no response'}`);
    const data = await res.json();
    if (data && data.error) throw new Error(`temporary mail: ${data.error}`);
    return data;
  }

  async function create() {
    const r = await api({ f: 'get_email_address' });
    if (!r || !r.email_addr || !r.sid_token) throw new Error('temporary mail: no address was given');
    session = { address: r.email_addr, sid: r.sid_token, at: now() };
    seen.clear(); persist();
    return current();
  }

  async function ensure() {
    if (session && session.sid && session.address) return session;
    await create();
    return session;
  }

  function current() {
    if (!session) return { address: '', provider: 'guerrillamail' };
    return { address: session.address, provider: 'guerrillamail' };
  }

  async function inbox() {
    const s = await ensure();
    const r = await api({ f: 'check_email', seq: 0, sid_token: s.sid });
    const list = Array.isArray(r.list) ? r.list : [];
    return list
      .map((m) => ({ id: String(m.mail_id), from: String(m.mail_from || ''), subject: String(m.mail_subject || ''), excerpt: String(m.mail_excerpt || ''), ts: Number(m.mail_timestamp) || 0 }))
      .filter((m) => !/guerrillamail/i.test(m.from));
  }

  async function read(id) {
    const s = await ensure();
    const r = await api({ f: 'fetch_email', email_id: String(id), sid_token: s.sid });
    const html = String(r.mail_body || r.mail_excerpt || '');
    const text = textOf(html);
    const links = linksOf(decodeEntities(html) + '\n' + text);
    const preferred = links.find((l) => /verify|confirm|activate|validate|token|signup|sign[-_]?up|account|email|auth/i.test(l)) || links[0] || null;
    return { id: String(id), from: String(r.mail_from || ''), subject: String(r.mail_subject || ''), code: codeOf(text), link: preferred, links, text: text.slice(0, 4000) };
  }

  /** Wait up to `timeoutMs` for the next new message; returns its code/link. */
  async function wait({ timeoutMs = 30000, ms = 0, since = 0, signal = null } = {}) {
    const s = await ensure();
    const limit = Math.max(1000, Math.min(120000, Number(timeoutMs || ms) || 30000));
    const t0 = now();
    const minTs = Math.floor((since || s.at) / 1000) - 5;
    for (;;) {
      try {
        const list = await inbox();
        const fresh = list.filter((m) => !seen.has(m.id) && m.ts >= minTs);
        if (fresh.length) {
          const item = fresh[fresh.length - 1];
          const info = await read(item.id); seen.add(item.id);
          return { found: true, address: s.address, ...info };
        }
      } catch (_) { /* keep polling until the time is over */ }
      if ((signal && signal.aborted) || now() - t0 >= limit) return { found: false, timeout: true, address: s.address };
      await sleep(Math.min(pollMs, Math.max(200, limit)));
    }
  }

  return { create, ensure, current, address: () => (session && session.address) || '', inbox, read, wait, get session() { return session; } };
}

module.exports = { createTempMail, codeOf, linksOf, textOf };
