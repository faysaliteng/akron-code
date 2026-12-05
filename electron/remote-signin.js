'use strict';
// Remote control by signing in (plan item 82), the computer's half. The browser half is
// website/public/remote/signin.js and the server's part is website/app/lib/remote-signin.js.
//
// While the phone link is on and Akron is signed in, this asks akroncode.dev every few seconds
// whether a browser signed in to the same account wants to connect. For each request it makes a
// fresh P-256 key pair, sends the public half, and asks the owner on this computer, showing the
// 6-digit code both screens show (taken from both public keys, so a swapped key shows another
// code). On Allow it seals the phone link's pairing (room id and secret) with the shared key:
// akroncode.dev passes keys and the sealed answer along and never sees the pairing.
const crypto = require('node:crypto');

const INFO = 'akron-remote-signin-v1';
const PUB_RE = /^[A-Za-z0-9_-]{86,88}$/;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (text) => Buffer.from(String(text), 'base64url');

function newKey() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { ecdh, pub: b64u(ecdh.getPublicKey()) };
}

/** The code both screens show: the first 4 bytes of SHA-256(browser key ‖ computer key), mod 10⁶. */
function sasCode(webPub, desktopPub) {
  const h = crypto.createHash('sha256').update(Buffer.concat([fromB64u(webPub), fromB64u(desktopPub)])).digest();
  return String(h.readUInt32BE(0) % 1000000).padStart(6, '0');
}

/** Seals the payload for the browser: AES-256-GCM under HKDF(ECDH), bound to both keys. */
function seal({ ecdh, webPub, desktopPub, requestId, payload }) {
  const shared = ecdh.computeSecret(fromB64u(webPub));
  const key = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from(String(requestId)), Buffer.from(INFO), 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(`${webPub}.${desktopPub}`));
  const ct = Buffer.concat([c.update(JSON.stringify(payload)), c.final(), c.getAuthTag()]);
  return b64u(Buffer.concat([iv, ct]));
}

/**
 * call(method, path, body) → parsed JSON, or throws an Error with .status (electron/license.js authedCall).
 * readPairing() → { roomId, secret } of the phone link.
 * ask({ id, label, code, signal }) → Promise<boolean>: the owner's answer on this computer; `signal`
 *   aborts when the question no longer matters (cancelled in the browser, ran out, or Remote Control off).
 */
function createRemoteSignin({ call, readPairing, ask, intervalMs = 5000, maxBackoffMs = 60000, timers = { setTimeout, clearTimeout }, now = () => Date.now(), log = () => {} } = {}) {
  let on = false;
  let timer = null;
  let busy = false;
  let wait = intervalMs;
  let lastError = '';
  let lastOk = 0;
  const handled = new Map(); // request id -> when it was taken up
  const open = new Map(); // request id -> AbortController of the owner's open question

  function schedule() {
    if (!on) return;
    if (timer) timers.clearTimeout(timer);
    timer = timers.setTimeout(tick, wait);
  }

  async function answer(id, body) {
    try { await call('POST', `/api/app/remote/requests/${id}/answer`, body); } catch (e) { log(`remote sign-in: answer failed (${e.status || e.message})`); }
  }

  async function handle(r) {
    const k = newKey();
    try { await call('POST', `/api/app/remote/requests/${r.id}/key`, { pub: k.pub }); } catch (e) {
      log(`remote sign-in: key not taken (${e.status || e.message})`);
      return;
    }
    let allow = false;
    const ac = new AbortController();
    open.set(r.id, ac);
    try { allow = Boolean(await ask({ id: r.id, label: String(r.label || 'A browser').slice(0, 80), code: sasCode(r.pub, k.pub), signal: ac.signal })); } catch (_) { allow = false; } finally { open.delete(r.id); }
    if (ac.signal.aborted) return; // the browser cancelled, the request ran out, or Remote Control went off
    if (!on) allow = false; // Remote Control was turned off while the question was open
    if (!allow) { await answer(r.id, { allow: false }); return; }
    const p = readPairing();
    if (!p || !/^[0-9a-f]{32}$/.test(String(p.roomId || '')) || !p.secret) { await answer(r.id, { allow: false }); return; }
    const sealed = seal({ ecdh: k.ecdh, webPub: r.pub, desktopPub: k.pub, requestId: r.id, payload: { r: p.roomId, k: p.secret } });
    await answer(r.id, { allow: true, sealed });
  }

  async function tick() {
    if (timer) { timers.clearTimeout(timer); timer = null; }
    if (!on || busy) return;
    busy = true;
    try {
      const j = await call('GET', '/api/app/remote/requests');
      lastError = ''; lastOk = now(); wait = intervalMs;
      for (const [id, at] of handled) if (now() - at > 10 * 60 * 1000) handled.delete(id);
      const listed = new Set((j && Array.isArray(j.requests) ? j.requests : []).map((r) => r && r.id));
      // A question whose request is no longer waiting closes by itself (hand test of item 82, 4 Dec:
      // after Cancel in the browser the computer still asked).
      for (const [id, ac] of open) if (!listed.has(id)) ac.abort();
      for (const r of (j && Array.isArray(j.requests) ? j.requests : [])) {
        if (!r || !ID_RE.test(String(r.id || '')) || !PUB_RE.test(String(r.pub || '')) || handled.has(r.id)) continue;
        if (r.status && r.status !== 'pending') { handled.set(r.id, now()); continue; } // keyed by an earlier run of Akron: its key is gone
        handled.set(r.id, now());
        handle(r).catch((e) => log(`remote sign-in: ${e.message}`));
      }
    } catch (e) {
      // Signed out, offline or the site is busy: ask less often until it answers again.
      lastError = e.status === 401 ? 'signed-out' : (e.message || 'error');
      wait = Math.min(maxBackoffMs, Math.max(intervalMs, wait * 2));
    } finally {
      busy = false;
      schedule();
    }
  }

  return {
    start() { if (on) return; on = true; wait = intervalMs; tick(); },
    stop() {
      if (!on) return;
      on = false;
      if (timer) { timers.clearTimeout(timer); timer = null; }
      for (const ac of open.values()) ac.abort();
      call('POST', '/api/app/remote/off').catch(() => {});
    },
    // Check now instead of after the wait (a fresh sign-in; the wait grows to a minute while signed out).
    poke() { if (!on) return; wait = intervalMs; if (!busy) tick(); },
    status() { return { on, signedIn: lastError !== 'signed-out', listening: on && Boolean(lastOk) && !lastError, error: lastError === 'signed-out' ? '' : lastError, asking: open.size }; },
    _tick: tick,
  };
}

module.exports = { createRemoteSignin, sasCode, seal, newKey };
