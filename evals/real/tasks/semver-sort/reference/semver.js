'use strict';
// Semantic Versioning 2.0.0: parse, compare and sort.

const NUM = '0|[1-9]\\d*';
const PRE_ID = `(?:${NUM}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const BUILD_ID = '[0-9A-Za-z-]+';
const VERSION = new RegExp(
  `^v?(${NUM})\\.(${NUM})\\.(${NUM})` +
    `(?:-(${PRE_ID}(?:\\.${PRE_ID})*))?` +
    `(?:\\+(${BUILD_ID}(?:\\.${BUILD_ID})*))?$`,
);

function parse(version) {
  const m = typeof version === 'string' ? VERSION.exec(version) : null;
  if (!m) throw new TypeError(`invalid version: ${String(version)}`);
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.').map((id) => (/^\d+$/.test(id) ? Number(id) : id)) : [],
    build: m[5] ? m[5].split('.') : [],
  };
}

const sign = (n) => (n < 0 ? -1 : n > 0 ? 1 : 0);

function compareIds(a, b) {
  const an = typeof a === 'number';
  const bn = typeof b === 'number';
  if (an && bn) return sign(a - b);
  if (an !== bn) return an ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareParsed(x, y) {
  for (const k of ['major', 'minor', 'patch']) {
    if (x[k] !== y[k]) return sign(x[k] - y[k]);
  }
  const p = x.prerelease;
  const q = y.prerelease;
  if (!p.length || !q.length) return p.length === q.length ? 0 : p.length ? -1 : 1;
  for (let i = 0; i < Math.min(p.length, q.length); i++) {
    const c = compareIds(p[i], q[i]);
    if (c) return c;
  }
  return sign(p.length - q.length);
}

function compare(a, b) {
  return compareParsed(parse(a), parse(b));
}

function sort(versions) {
  const parsed = versions.map((v) => ({ v, p: parse(v) }));
  return parsed.sort((a, b) => compareParsed(a.p, b.p)).map((e) => e.v);
}

module.exports = { parse, compare, sort };
