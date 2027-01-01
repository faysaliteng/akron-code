'use strict';
// A stand-in for akroncode.dev on this computer, for the walks in this folder: the phone page at /remote/ and a relay that
// answers as the real one does (who may open a room, who is turned away, what it says about who is there). It also does what
// a real line does to a phone: drop(), shut(true), and a line that is dead without anybody being told (dead = true).
const fs = require('fs');
const path = require('path');
const http = require('http');
const { WebSocketServer } = require('ws');

const WEB = path.join(__dirname, '..', 'web');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };

async function startRelay({ port = 0 } = {}) {
  const rooms = new Map(); // id -> { auth, host, phones }
  const seen = { frames: 0, open: [], inUrl: false, refused: [], pushes: [] }; // `open`: frames that were not sealed
  const line = { shut: false, dead: false, noPhones: false };
  const site = http.createServer((q, r) => {
    const p = decodeURIComponent(q.url.split(/[?#]/)[0]);
    const f = p === '/remote' || p === '/remote/' ? 'index.html' : p.startsWith('/remote/') ? p.slice(8) : p.startsWith('/assets/') ? p.slice(1) : '';
    const at = f && path.join(WEB, f);
    if (!at || !at.startsWith(WEB + path.sep) || !fs.existsSync(at) || !fs.statSync(at).isFile()) { r.writeHead(404, { 'content-type': 'application/json' }); r.end('{"ok":false,"error":"not_found"}'); return; }
    r.writeHead(200, { 'content-type': TYPES[path.extname(at)] || 'application/octet-stream', 'cache-control': 'no-store' }); r.end(fs.readFileSync(at));
  });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024, handleProtocols: (all) => (all.has('akron-relay.v1') ? 'akron-relay.v1' : false) });
  const tell = (ws, o) => { if (ws && ws.readyState === 1 && !line.dead) ws.send(typeof o === 'string' ? o : JSON.stringify(o)); };
  const presence = (r) => { for (const s of [r.host, ...r.phones]) tell(s, { t: 'peer', host: Boolean(r.host), phones: r.phones.size }); };
  site.on('upgrade', (q, s, head) => {
    s.on('error', () => {});
    const no = (code) => { seen.refused.push(code); s.end(`HTTP/1.1 ${code} No\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
    const u = new URL(q.url, 'http://relay.local'); const id = u.searchParams.get('room') || ''; const role = u.searchParams.get('role');
    const auth = (String(q.headers['sec-websocket-protocol'] || '').split(',').map((x) => x.trim()).find((x) => x.startsWith('auth.')) || '').slice(5) || u.searchParams.get('auth') || '';
    if (u.searchParams.get('auth')) seen.inUrl = true;
    if (line.shut || (line.noPhones && role === 'phone')) { s.destroy(); return undefined; }
    if (u.pathname !== '/v1/relay' || !/^[0-9a-f]{32}$/.test(id) || !/^[0-9a-f]{64}$/.test(auth) || !/^(host|phone)$/.test(role)) return no(400);
    let r = rooms.get(id);
    if (!r) { if (role !== 'host') return no(404); r = { auth, host: null, phones: new Set() }; rooms.set(id, r); } else if (r.auth !== auth) return no(403);
    if (role === 'phone' && r.phones.size >= 5) return no(429);
    wss.handleUpgrade(q, s, head, (ws) => {
      if (role === 'host') { if (r.host) r.host.close(4000, 'replaced'); r.host = ws; } else r.phones.add(ws);
      presence(r); ws.on('error', () => {});
      ws.on('message', (d) => {
        const t = String(d); if (line.dead) return;
        if (t.startsWith('{"t":')) { const m = JSON.parse(t); if (m.t === 'push-register') tell(ws, { t: 'push', ok: false, enabled: false }); if (m.t === 'push') seen.pushes.push(m.kind); return; }
        seen.frames += 1; if (!/^\{"v":1,"iv":"[^"]+","c":"[^"]+"\}$/.test(t)) seen.open.push(t.slice(0, 200));
        if (role === 'host') for (const p of r.phones) tell(p, t); else tell(r.host, t);
      });
      ws.on('close', () => { if (r.host === ws) r.host = null; r.phones.delete(ws); presence(r); });
    });
    return undefined;
  });
  await new Promise((ok, bad) => { site.once('error', bad); site.listen(port, '127.0.0.1', ok); });
  const drop = () => { for (const r of rooms.values()) for (const s of [r.host, ...r.phones]) if (s) s.terminate(); };
  return {
    site: `http://127.0.0.1:${site.address().port}`, port: site.address().port, seen, rooms,
    hosted: () => [...rooms.values()].some((r) => r.host), phones: () => [...rooms.values()].reduce((n, r) => n + r.phones.size, 0),
    drop, shut(on) { line.shut = on; if (on) drop(); }, set dead(on) { line.dead = on; },
    /** The phone loses its network and the computer does not. */
    noPhones(on) { line.noPhones = on; if (on) for (const r of rooms.values()) for (const s of r.phones) s.terminate(); },
    close() { drop(); wss.close(); site.close(); site.closeAllConnections(); },
  };
}
module.exports = { startRelay };
if (require.main === module) startRelay({ port: Number(process.argv[2]) || 0 }).then((r) => console.log(r.site));
