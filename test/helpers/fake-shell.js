'use strict';
// A fake Rust shell for tests of the back end's side (docs/RUST-PORT.md): the real protocol on 127.0.0.1, no window.
const net = require('node:net');

/**
 * Answers every request as the shell does; `got` has them all, `send` is a message from the shell.
 * `answers`: what an area says to an operation, `{ 'system.start': (args) => value }`; a throw is a refusal.
 */
function fakeShell({ answers = {} } = {}) {
  const token = 'ab'.repeat(32);
  const got = [];
  const waiters = [];
  let sock = null; let stateNo = 0;
  const server = net.createServer((s) => {
    let buf = ''; let authed = false;
    s.setEncoding('utf8');
    s.on('error', () => {}); // Windows cuts the connection when the back end is ended; the end of the back end is seen elsewhere
    s.on('data', (d) => {
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
        if (!authed) { authed = line === token; if (authed) { sock = s; s.write(JSON.stringify({ t: 'hello', displays: [], theme: 'dark' }) + '\n'); } else s.destroy(); continue; }
        const m = JSON.parse(line);
        if (m.t === 'host' && answers[m.op]) {
          let r; try { r = { ok: true, v: answers[m.op](m.a) }; } catch (e) { r = { ok: false, e: e.message }; }
          s.write(JSON.stringify({ t: 'hostResult', id: m.id, ...r }) + '\n');
        } else if (m.t === 'host') {
          // Answer like the shell: window ops return a state snapshot.
          const v = m.op.startsWith('window.') ? { no: ++stateNo, x: 10, y: 20, width: 900, height: 700, visible: true, focused: false, maximized: false, minimized: false, fullscreen: false } : (m.op === 'dialog.open' ? { canceled: false, filePaths: ['/tmp/x'] } : null);
          s.write(JSON.stringify({ t: 'hostResult', id: m.id, ok: true, v }) + '\n');
        }
        got.push(m);
        for (const w of waiters.splice(0)) w();
      }
    });
  });
  const send = (m) => { if (m.s) m.s = { no: ++stateNo, ...m.s }; sock.write(JSON.stringify(m) + '\n'); }; // every state has a number, as in host.rs
  const until = async (pred, ms = 3000) => {
    const end = Date.now() + ms;
    for (;;) {
      const hit = got.find(pred);
      if (hit) return hit;
      if (Date.now() > end) throw new Error('timed out waiting for a message from the sidecar');
      await new Promise((r) => { waiters.push(r); setTimeout(r, 50); });
    }
  };
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r({ port: server.address().port, token, got, send, until, close: () => { try { sock && sock.destroy(); } catch (_) {} server.close(); } })));
}

module.exports = { fakeShell };
