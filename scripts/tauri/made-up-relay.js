'use strict';
// A stand-in for akroncode.dev's relay on this computer, and a phone that talks through it (tour-stops.js, "Phone link"):
// it hands sealed frames from the app to the phones and back and can read none of them.
const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const link = require('../../electron/phone-link'); // deriveRoom, seal, open: how the two sides lock what they say

async function madeUpRelay() {
  // The account server, for somebody without an account: a code can be asked for, none is right, and nothing leaves this computer.
  const SAYS = { '/api/app/auth/start': [200, { ok: true }], '/api/app/auth/link/start': [200, { ok: true, poll_token: 'made-up', url: 'https://example.com/link', user_code: 'SIX-SIX', expires_in: 600, interval: 5 }], '/api/app/auth/link/poll': [200, { ok: false, pending: true }], '/api/app/auth/verify': [400, { ok: false, error: 'invalid_code', message: 'That code is not right.' }], '/api/app/auth/password': [401, { ok: false, error: 'invalid_login', message: 'That password is not right.' }], '/api/crash': [200, { ok: true }] };
  const account = require('./made-up-account').madeUpAccount(() => server.address().port);
  const server = http.createServer((q, r) => { let text = ''; q.on('data', (d) => { text += d; }); q.on('end', () => { const p = q.url.split('?')[0]; const [code, body] = (account.on && account.answer(q, text)) || SAYS[p] || [404, { ok: false, error: 'not_found' }]; r.writeHead(code, { 'content-type': 'application/json' }); r.end(JSON.stringify(body)); }); }); const wss = new WebSocketServer({ noServer: true, handleProtocols: (all) => [...all][0] || false });
  const rooms = new Map(); const seen = { auth: '', inUrl: false }; // the lasting pairing has one, every invitation another
  const count = (r) => { if (r.host) r.host.send(JSON.stringify({ t: 'peer', phones: r.phones.size })); };
  server.on('upgrade', (q, s, head) => {
    const u = new URL(q.url, 'http://127.0.0.1'); const id = u.searchParams.get('room'); if (u.pathname !== '/v1/relay' || !id) { s.destroy(); return; }
    if (!rooms.has(id)) rooms.set(id, { host: null, phones: new Set() }); const r = rooms.get(id);
    wss.handleUpgrade(q, s, head, (ws) => {
      if (u.searchParams.get('role') === 'host') {
        r.host = ws; seen.auth = String(q.headers['sec-websocket-protocol'] || ''); seen.inUrl = seen.inUrl || u.searchParams.has('auth'); count(r);
        ws.on('message', (d) => { for (const p of r.phones) p.send(String(d)); }); ws.on('close', () => { if (r.host === ws) r.host = null; });
      } else { r.phones.add(ws); count(r); ws.on('message', (d) => { if (r.host) r.host.send(String(d)); }); ws.on('close', () => { r.phones.delete(ws); count(r); }); }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const port = server.address().port;
  return {
    site: `http://127.0.0.1:${port}`, seen, account, hosted: () => [...rooms.values()].some((r) => r.host),
    /** A phone that has the pairing: ask(op, more) → the app's answer; `heard` is all it was told. */
    async phone({ roomId, secret }) {
      const room = await link.deriveRoom(secret); const ws = new WebSocket(`ws://127.0.0.1:${port}/v1/relay?room=${roomId}&role=phone`); const heard = []; let chain = Promise.resolve(); let n = 0;
      ws.on('message', (d) => { chain = chain.then(() => link.open(room.key, String(d))).then((m) => { if (m) heard.push(m); }, () => {}); });
      await new Promise((ok, bad) => { ws.on('open', ok); ws.on('error', bad); });
      return {
        heard, close: () => ws.close(),
        async ask(op, more = {}) {
          const id = `p${++n}`; ws.send(await link.seal(room.key, { id, op, ...more }));
          for (const end = Date.now() + 20000; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) { const m = heard.find((x) => x.re === id); if (m) return m; }
          throw new Error(`the phone got no answer to "${op}"`);
        },
      };
    },
    close() { for (const r of rooms.values()) for (const w of [r.host, ...r.phones]) if (w) w.terminate(); wss.close(); server.close(); server.closeAllConnections(); },
  };
}
module.exports = { madeUpRelay };
