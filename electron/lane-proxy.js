'use strict';
// One local reverse proxy for all lanes: http://lane-<n>.lane.localhost:<port>
// reaches lane n's dev server (its own port), WebSockets included, so a browser
// check of a worker's work never lands on another worker's server. Browsers send
// any *.localhost name to this computer; only those names are served.
const http = require('http');
const net = require('net');

const PORTS = [4090, 4091, 4092, 4093, 4094];
const routes = new Map(); // "lane-3" -> 41234
let server = null;
let port = 0;
let starting = null;

const laneOf = (host) => { const m = /^(lane-\d+)\.lane\.localhost(?::\d+)?$/i.exec(String(host || '')); return m ? m[1].toLowerCase() : null; };

function handler(req, res) {
  const target = routes.get(laneOf(req.headers.host));
  if (!target) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('No lane with that name is running.'); }
  const up = http.request({ host: '127.0.0.1', port: target, method: req.method, path: req.url, headers: { ...req.headers, host: `127.0.0.1:${target}` } }, (r) => {
    res.writeHead(r.statusCode || 502, r.headers);
    r.pipe(res);
  });
  up.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain' }); res.end('The lane\'s server is not answering yet.'); });
  req.pipe(up);
}

function upgrade(req, socket, head) {
  const target = routes.get(laneOf(req.headers.host));
  if (!target) return socket.destroy();
  const up = net.connect(target, '127.0.0.1', () => {
    const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
    for (let i = 0; i < req.rawHeaders.length; i += 2) lines.push(`${req.rawHeaders[i]}: ${/^host$/i.test(req.rawHeaders[i]) ? `127.0.0.1:${target}` : req.rawHeaders[i + 1]}`);
    up.write(lines.join('\r\n') + '\r\n\r\n');
    if (head && head.length) up.write(head);
    up.pipe(socket); socket.pipe(up);
  });
  up.on('error', () => socket.destroy());
  socket.on('error', () => up.destroy());
}

async function ensure(ports = PORTS) {
  if (server) return port;
  if (starting) return starting;
  starting = (async () => {
    for (const p of ports) {
      const s = http.createServer(handler);
      s.on('upgrade', upgrade);
      // eslint-disable-next-line no-await-in-loop
      const ok = await new Promise((resolve) => { s.once('error', () => resolve(false)); s.listen(p, '127.0.0.1', () => resolve(true)); });
      if (ok) { server = s; port = s.address().port; if (s.unref) s.unref(); return port; }
    }
    return 0;
  })();
  try { return await starting; } finally { starting = null; }
}

/** Route lane n to a local port; returns its address, or '' when no proxy port was free. */
async function register(index, lanePort, opts = {}) {
  if (!lanePort) return '';
  const p = await ensure(opts.ports);
  if (!p) return '';
  routes.set(`lane-${index}`, lanePort);
  return `http://lane-${index}.lane.localhost:${p}`;
}
function unregister(index) { routes.delete(`lane-${index}`); }
function close() { routes.clear(); if (server) { try { server.close(); } catch (_) {} } server = null; port = 0; }

module.exports = { register, unregister, close, laneOf, _routes: routes };
