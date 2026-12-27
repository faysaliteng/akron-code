'use strict';
// A stand-in for akroncode.dev's relay on this computer, and a phone that talks through it (tour-stops.js, "Phone link"):
// it hands sealed frames from the app to the phones and back and can read none of them.
const http = require('http');
const { WebSocketServer, WebSocket } = require('ws');
const link = require('../../electron/phone-link'); // deriveRoom, seal, open: how the two sides lock what they say

async function madeUpRelay() {
  const server = http.createServer((q, r) => { r.statusCode = 404; r.end(); }); const wss = new WebSocketServer({ noServer: true, handleProtocols: (all) => [...all][0] || false });
  let host = null; const phones = new Set(); const seen = { auth: '', inUrl: false };
  const count = () => { if (host) host.send(JSON.stringify({ t: 'peer', phones: phones.size })); };
  server.on('upgrade', (q, s, head) => {
    const u = new URL(q.url, 'http://127.0.0.1'); if (u.pathname !== '/v1/relay') { s.destroy(); return; }
    wss.handleUpgrade(q, s, head, (ws) => {
      if (u.searchParams.get('role') === 'host') {
        host = ws; seen.auth = String(q.headers['sec-websocket-protocol'] || ''); seen.inUrl = u.searchParams.has('auth'); count();
        ws.on('message', (d) => { for (const p of phones) p.send(String(d)); }); ws.on('close', () => { if (host === ws) host = null; });
      } else { phones.add(ws); count(); ws.on('message', (d) => { if (host) host.send(String(d)); }); ws.on('close', () => { phones.delete(ws); count(); }); }
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); const port = server.address().port;
  return {
    site: `http://127.0.0.1:${port}`, seen, hosted: () => Boolean(host),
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
    close() { for (const p of phones) p.terminate(); if (host) host.terminate(); wss.close(); server.close(); server.closeAllConnections(); },
  };
}
module.exports = { madeUpRelay };
