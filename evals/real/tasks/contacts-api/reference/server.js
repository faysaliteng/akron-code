'use strict';
const http = require('node:http');

// One @, no spaces, text before it, and a dot with text on both sides after it.
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function send(res, status, data, headers = {}) {
  if (data === undefined) {
    res.writeHead(status, headers);
    return res.end();
  }
  const body = JSON.stringify(data);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), ...headers });
  res.end(body);
}

const fail = (status, error, field) => ({ status, body: field ? { error, field } : { error } });

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Returns { value } with the parsed object, or { error: { status, body } }.
async function readJsonObject(req) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return { error: fail(415, 'Content-Type must be application/json') };
  let value;
  try {
    value = JSON.parse(await readBody(req));
  } catch {
    return { error: fail(400, 'body must be valid JSON') };
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { error: fail(400, 'body must be a JSON object') };
  return { value };
}

// Checks name, email, tags in that order; returns { contact } or { error }.
function validate(body) {
  const name = typeof body.name === 'string' ? body.name.trim() : null;
  if (!name || name.length > 100) return { error: fail(400, 'name must be 1 to 100 characters', 'name') };
  const email = typeof body.email === 'string' ? body.email.trim() : null;
  if (!email || !EMAIL.test(email)) return { error: fail(400, 'email is not valid', 'email') };
  let tags = [];
  if (body.tags !== undefined) {
    const ok = Array.isArray(body.tags) && body.tags.length <= 5 && body.tags.every((t) => typeof t === 'string' && t.trim().length >= 1 && t.trim().length <= 20);
    if (!ok) return { error: fail(400, 'tags must be at most 5 strings of 1 to 20 characters', 'tags') };
    tags = [...new Set(body.tags.map((t) => t.trim()))];
  }
  return { contact: { name, email: email.toLowerCase(), tags } };
}

function createServer() {
  const contacts = new Map();
  let nextId = 1;
  const emailTaken = (email, exceptId) => [...contacts.values()].some((c) => c.email === email && c.id !== exceptId);

  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    const method = req.method;

    if (url.pathname === '/contacts') {
      if (method === 'GET') {
        const tag = url.searchParams.get('tag');
        const list = [...contacts.values()].filter((c) => tag === null || c.tags.includes(tag));
        return send(res, 200, list);
      }
      if (method === 'POST') {
        const body = await readJsonObject(req);
        if (body.error) return send(res, body.error.status, body.error.body);
        const v = validate(body.value);
        if (v.error) return send(res, v.error.status, v.error.body);
        if (emailTaken(v.contact.email)) return send(res, 409, { error: 'email already in use' });
        const contact = { id: nextId++, ...v.contact };
        contacts.set(contact.id, contact);
        return send(res, 201, contact, { Location: `/contacts/${contact.id}` });
      }
      return send(res, 405, { error: 'method not allowed' }, { Allow: 'GET, POST' });
    }

    const m = /^\/contacts\/([^/]+)$/.exec(url.pathname);
    if (m) {
      if (!['GET', 'PUT', 'DELETE'].includes(method)) return send(res, 405, { error: 'method not allowed' }, { Allow: 'GET, PUT, DELETE' });
      const id = /^[1-9]\d*$/.test(m[1]) ? Number(m[1]) : NaN;
      const existing = contacts.get(id);
      if (!existing) return send(res, 404, { error: 'contact not found' });
      if (method === 'GET') return send(res, 200, existing);
      if (method === 'DELETE') {
        contacts.delete(id);
        return send(res, 204);
      }
      const body = await readJsonObject(req);
      if (body.error) return send(res, body.error.status, body.error.body);
      const v = validate(body.value);
      if (v.error) return send(res, v.error.status, v.error.body);
      if (emailTaken(v.contact.email, id)) return send(res, 409, { error: 'email already in use' });
      Object.assign(existing, v.contact);
      return send(res, 200, existing);
    }

    return send(res, 404, { error: 'not found' });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, { error: 'internal error' });
      else res.destroy();
    });
  });
}

module.exports = { createServer };
