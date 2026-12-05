'use strict';
const http = require('node:http');

const MAX_PER_PAGE = 100;

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

// A query value that must be a whole number >= 1; missing means `fallback`.
function positiveInt(params, name, fallback) {
  if (!params.has(name)) return fallback;
  const raw = params.get(name);
  return /^\d+$/.test(raw) && Number(raw) >= 1 ? Number(raw) : null;
}

function linkHeader(params, page, perPage, lastPage) {
  const href = (p) => {
    const q = new URLSearchParams(params);
    q.delete('page');
    q.delete('per_page');
    q.append('page', String(p));
    q.append('per_page', String(perPage));
    return `</articles?${q}>`;
  };
  const parts = [];
  if (page < lastPage) parts.push(`${href(page + 1)}; rel="next"`);
  if (page > 1) parts.push(`${href(page - 1)}; rel="prev"`);
  parts.push(`${href(1)}; rel="first"`);
  parts.push(`${href(lastPage)}; rel="last"`);
  return parts.join(', ');
}

// articles: [{ id, title, tags: [...] }], listed in the order given.
// Returns an http.Server that is not listening yet.
function createServer(articles = []) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/articles') {
      const params = url.searchParams;
      const page = positiveInt(params, 'page', 1);
      const asked = positiveInt(params, 'per_page', 10);
      if (page === null) return sendJson(res, 400, { error: 'page must be a whole number of at least 1' });
      if (asked === null) return sendJson(res, 400, { error: 'per_page must be a whole number of at least 1' });
      const perPage = Math.min(asked, MAX_PER_PAGE);

      const tag = params.get('tag');
      const list = tag ? articles.filter((a) => a.tags.includes(tag)) : articles;
      const lastPage = Math.max(1, Math.ceil(list.length / perPage));
      const start = (page - 1) * perPage;
      return sendJson(res, 200, list.slice(start, start + perPage), {
        'X-Total-Count': String(list.length),
        Link: linkHeader(params, page, perPage, lastPage),
      });
    }

    const m = /^\/articles\/(\d+)$/.exec(url.pathname);
    if (req.method === 'GET' && m) {
      const article = articles.find((a) => a.id === Number(m[1]));
      return article ? sendJson(res, 200, article) : sendJson(res, 404, { error: 'not found' });
    }

    return sendJson(res, 404, { error: 'not found' });
  });
}

module.exports = { createServer };
