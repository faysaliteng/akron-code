'use strict';
const http = require('node:http');

const ITEMS = [
  { id: 1, name: 'apple' },
  { id: 2, name: 'pear' },
  { id: 3, name: 'plum' },
];

function sendJson(res, status, data, headers = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

// Returns an http.Server that is not listening yet.
function createServer(options = {}) {
  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && pathname === '/health') return sendJson(res, 200, { ok: true });
    if (req.method === 'GET' && pathname === '/items') return sendJson(res, 200, ITEMS);
    const m = /^\/items\/(\d+)$/.exec(pathname);
    if (req.method === 'GET' && m) {
      const item = ITEMS.find((i) => i.id === Number(m[1]));
      return item ? sendJson(res, 200, item) : sendJson(res, 404, { error: 'not found' });
    }
    return sendJson(res, 404, { error: 'not found' });
  });
}

module.exports = { createServer };
