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

// Fixed window per client: the window opens with the client's first request
// and lasts windowMs. Returns the headers to send and whether to refuse.
function createLimiter({ limit, windowMs, now }) {
  const windows = new Map();
  return function hit(client) {
    const t = now();
    let w = windows.get(client);
    if (!w || t >= w.start + windowMs) {
      w = { start: t, count: 0 };
      windows.set(client, w);
    }
    w.count++;
    const headers = { 'X-RateLimit-Limit': String(limit), 'X-RateLimit-Remaining': String(Math.max(0, limit - w.count)) };
    if (w.count <= limit) return { limited: false, headers };
    headers['Retry-After'] = String(Math.ceil((w.start + windowMs - t) / 1000));
    return { limited: true, headers };
  };
}

// Returns an http.Server that is not listening yet.
function createServer(options = {}) {
  const { limit = 60, windowMs = 60000, now = Date.now } = options || {};
  const hit = createLimiter({ limit, windowMs, now });

  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');
    if (req.method === 'GET' && pathname === '/health') return sendJson(res, 200, { ok: true });

    const key = req.headers['x-api-key'];
    const client = key ? `key:${key}` : `addr:${req.socket.remoteAddress}`;
    const { limited, headers } = hit(client);
    if (limited) return sendJson(res, 429, { error: 'rate limit exceeded' }, headers);

    if (req.method === 'GET' && pathname === '/items') return sendJson(res, 200, ITEMS, headers);
    const m = /^\/items\/(\d+)$/.exec(pathname);
    if (req.method === 'GET' && m) {
      const item = ITEMS.find((i) => i.id === Number(m[1]));
      return item ? sendJson(res, 200, item, headers) : sendJson(res, 404, { error: 'not found' }, headers);
    }
    return sendJson(res, 404, { error: 'not found' }, headers);
  });
}

module.exports = { createServer };
