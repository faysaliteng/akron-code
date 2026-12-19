'use strict';

const enc = (v) => encodeURIComponent(String(v));

// { q: 'red shoes', tag: ['a', 'b'] } -> 'q=red%20shoes&tag=a&tag=b'
function stringify(params) {
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) continue;
    for (const v of Array.isArray(value) ? value : [value]) {
      if (v === null || v === undefined) continue;
      parts.push(`${enc(key)}=${enc(v)}`);
    }
  }
  return parts.join('&');
}

// '?q=red%20shoes&tag=a&tag=b' -> { q: 'red shoes', tag: ['a', 'b'] }
function parse(query) {
  const out = {};
  const text = query.startsWith('?') ? query.slice(1) : query;
  for (const pair of text.split('&')) {
    if (!pair) continue;
    const eq = pair.indexOf('=');
    const key = decodeURIComponent(eq === -1 ? pair : pair.slice(0, eq));
    const value = eq === -1 ? '' : decodeURIComponent(pair.slice(eq + 1));
    if (!Object.prototype.hasOwnProperty.call(out, key)) out[key] = value;
    else if (Array.isArray(out[key])) out[key].push(value);
    else out[key] = [out[key], value];
  }
  return out;
}

module.exports = { stringify, parse };
