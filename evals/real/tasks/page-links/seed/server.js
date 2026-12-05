'use strict';
const http = require('node:http');

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

// articles: [{ id, title, tags: [...] }], listed in the order given.
// Returns an http.Server that is not listening yet.
function createServer(articles = []) {
  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');

    if (req.method === 'GET' && url.pathname === '/articles') {
      const tag = url.searchParams.get('tag');
      const list = tag ? articles.filter((a) => a.tags.includes(tag)) : articles;
      return sendJson(res, 200, list);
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
