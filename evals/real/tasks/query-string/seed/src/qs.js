'use strict';

function encode(value) {
  return encodeURIComponent(String(value));
}

// { q: 'red shoes', tag: ['a', 'b'] } -> 'q=red%20shoes&tag=a&tag=b'
function stringify(params) {
  const parts = [];
  for (const key of Object.keys(params)) {
    const value = params[key];
    parts.push(encode(key) + '=' + encode(Array.isArray(value) ? value.join(',') : encode(value)));
  }
  return parts.join('&');
}

// '?q=red%20shoes&tag=a&tag=b' -> { q: 'red shoes', tag: ['a', 'b'] }
function parse(query) {
  const out = {};
  for (const pair of query.replace(/^\?/, '').split('&')) {
    const [key, value] = pair.split('=');
    out[decodeURIComponent(key)] = decodeURIComponent(value);
  }
  return out;
}

module.exports = { stringify, parse };
