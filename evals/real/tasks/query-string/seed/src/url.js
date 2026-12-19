'use strict';
const { stringify } = require('./qs');

// buildUrl('https://shop.test/search', { q: 'shoes' }) -> 'https://shop.test/search?q=shoes'
function buildUrl(base, params) {
  const query = stringify(params);
  return query ? `${base}?${query}` : base;
}

module.exports = { buildUrl };
