'use strict';

const http = require('http');

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

function sendEmpty(res, status) {
  res.writeHead(status);
  res.end();
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Resolves to { ok: true, value } or { ok: false } when the body is not valid JSON.
async function readJson(req) {
  const raw = await readBody(req);
  try {
    return { ok: true, value: JSON.parse(raw) };
  } catch {
    return { ok: false };
  }
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function isValidTitle(t) {
  return typeof t === 'string' && t.trim() !== '';
}

function createServer() {
  // Map preserves insertion order, so iteration yields creation order.
  const todos = new Map();
  let nextId = 1;

  async function handle(req, res) {
    const path = new URL(req.url, 'http://localhost').pathname;
    const method = req.method;

    if (path === '/todos') {
      if (method === 'GET') {
        return sendJson(res, 200, Array.from(todos.values()));
      }
      if (method === 'POST') {
        const parsed = await readJson(req);
        if (!parsed.ok) return sendJson(res, 400, { error: 'Body must be valid JSON' });
        const body = parsed.value;
        if (!isPlainObject(body) || !isValidTitle(body.title)) {
          return sendJson(res, 400, { error: 'title is required and must be a non-empty string' });
        }
        const todo = { id: nextId++, title: body.title, done: false };
        todos.set(todo.id, todo);
        return sendJson(res, 201, todo);
      }
      return sendJson(res, 404, { error: 'Not found' });
    }

    const match = /^\/todos\/([^/]+)$/.exec(path);
    if (match && (method === 'PATCH' || method === 'DELETE')) {
      const id = /^[1-9]\d*$/.test(match[1]) ? Number(match[1]) : NaN;
      const todo = todos.get(id);
      if (!todo) return sendJson(res, 404, { error: 'Todo not found' });

      if (method === 'DELETE') {
        todos.delete(id);
        return sendEmpty(res, 204);
      }

      const parsed = await readJson(req);
      if (!parsed.ok) return sendJson(res, 400, { error: 'Body must be valid JSON' });
      const body = parsed.value;
      if (!isPlainObject(body)) {
        return sendJson(res, 400, { error: 'Body must be a JSON object' });
      }
      if ('title' in body && !isValidTitle(body.title)) {
        return sendJson(res, 400, { error: 'title must be a non-empty string' });
      }
      if ('done' in body && typeof body.done !== 'boolean') {
        return sendJson(res, 400, { error: 'done must be a boolean' });
      }
      if ('title' in body) todo.title = body.title;
      if ('done' in body) todo.done = body.done;
      return sendJson(res, 200, todo);
    }

    return sendJson(res, 404, { error: 'Not found' });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
      else res.destroy();
    });
  });
}

module.exports = { createServer };
