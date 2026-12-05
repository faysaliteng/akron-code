'use strict';
const { stringify } = require('./qs');

// buildUrl('https://shop.test/search', { q: 'shoes' }) -> 'https://shop.test/search?q=shoes'
function buildUrl(base, params) {
  const query = stringify(params);
  if (!query) return base;
  const hashAt = base.indexOf('#');
  const path = hashAt === -1 ? base : base.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : base.slice(hashAt);
  const sep = !path.includes('?') ? '?' : /[?&]$/.test(path) ? '' : '&';
  return path + sep + query + hash;
}

module.exports = { buildUrl };
