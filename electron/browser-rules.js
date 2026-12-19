'use strict';
/**
 * Browser URL Actuation Rules (Allow / Deny list matcher).
 * Deny rules strictly override Allow rules.
 */

function normalizeList(list) {
  if (Array.isArray(list)) return list.map((s) => String(s || '').trim()).filter(Boolean);
  if (typeof list === 'string') return list.split(/[\n,;]+/).map((s) => s.trim()).filter(Boolean);
  return [];
}

function matchPattern(urlStr, pattern) {
  const pat = String(pattern || '').trim().toLowerCase();
  if (!pat) return false;
  let u;
  try {
    u = new URL(String(urlStr || '').trim());
  } catch (_) {
    return String(urlStr || '').toLowerCase().includes(pat);
  }
  // `example.com.` (the fully qualified form) is the same site as `example.com`: a deny rule must still hold.
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  const hostPort = u.port ? `${host}:${u.port}` : host;
  // A pattern host with a port (`localhost:3000`) is compared with host:port, one without with the host alone.
  const hostMatches = (pHostRaw, subdomains) => {
    const pHost = String(pHostRaw || '').replace(/\.+(?=:\d+$)|\.+$/, '');
    if (!pHost) return false;
    const withPort = /:\d+$/.test(pHost) && !/\]$/.test(pHost);
    const t = withPort ? hostPort : host;
    return t === pHost || (subdomains && t.endsWith('.' + pHost));
  };

  if (pat === '*') return true;
  if (pat.startsWith('http://') || pat.startsWith('https://')) {
    // Compare scheme and host EXACTLY (so https://example.com never admits https://example.com.evil.net/),
    // then prefix-match the path. `*.` in front of the host (https://*.example.com) allows the apex and subdomains.
    const m = /^(https?:)\/\/([^/?#]*)([^?#]*)/.exec(pat.replace(/\*+$/, ''));
    if (!m) return false;
    let pHost = m[2];
    const pPath = m[3];
    const wild = pHost.startsWith('*.');
    if (wild) pHost = pHost.slice(2);
    if (!pHost) return false;
    if (u.protocol !== m[1]) return false;
    if (!hostMatches(pHost, wild)) return false;
    return u.pathname.toLowerCase().startsWith(pPath || '');
  }
  if (pat.startsWith('*.')) return hostMatches(pat.slice(2), true);
  const slashIdx = pat.indexOf('/');
  if (slashIdx > 0) {
    const pHost = pat.slice(0, slashIdx);
    const pPath = pat.slice(slashIdx);
    return hostMatches(pHost, true) && u.pathname.toLowerCase().startsWith(pPath);
  }
  return hostMatches(pat, true);
}

function evaluateBrowserUrlRule(url, rules = {}) {
  const allowList = normalizeList(rules.allowList);
  const denyList = normalizeList(rules.denyList);
  const target = String(url || '').trim();
  if (!target) return { allowed: false, matchedBy: 'empty', rule: '' };

  for (const rule of denyList) {
    if (matchPattern(target, rule)) {
      return { allowed: false, matchedBy: 'deny', rule, reason: `Blocked by deny rule "${rule}"` };
    }
  }
  if (allowList.length > 0) {
    for (const rule of allowList) {
      if (matchPattern(target, rule)) {
        return { allowed: true, matchedBy: 'allow', rule, reason: `Allowed by rule "${rule}"` };
      }
    }
    return { allowed: false, matchedBy: 'default-deny', rule: '', reason: 'URL does not match any rule in Allow List' };
  }
  return { allowed: true, matchedBy: 'default-allow', rule: '', reason: 'Allowed' };
}

module.exports = {
  normalizeList,
  matchPattern,
  evaluateBrowserUrlRule,
};
