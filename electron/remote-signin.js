'use strict';
// Remote control by signing in (plan item 82), the computer's half. The browser half is
// mobile/web/signin.js and the server's part is website/app/lib/remote-signin.js.
//
// While the phone link is on and Akron is signed in, this asks akroncode.dev every few seconds
// whether a browser signed in to the same account wants to connect. Each request first carries only a
// commitment (SHA-256 of the browser's key). This makes a fresh P-256 key pair and sends the public half;
// the browser then reveals its key, which must match the commitment, so nobody in between can try keys
// until the codes match (re-hunt, 12 Dec 2026). Then it asks the owner on this computer, showing the
// 6-digit code both screens show (taken from both public keys, so a swapped key shows another
// code). On Allow it seals the phone link's pairing (room id and secret) with the shared key:
// akroncode.dev passes keys and the sealed answer along and never sees the pairing.
const crypto = require('node:crypto');

const INFO = 'akron-remote-signin-v1';
const PUB_RE = /^[A-Za-z0-9_-]{86,88}$/;
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const COMMIT_RE = /^[A-Za-z0-9_-]{43}$/;
const commitOf = (pub) => crypto.createHash('sha256').update(Buffer.from(String(pub), 'base64url')).digest('base64url');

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
function createRemoteSignin({ call, readPairing, ask, intervalMs = 5000, maxBackoffMs = 60000, timers = { setTimeout, clearTimeout }, now = () => Date.now(), log = () => {},
  // Settings › Network & Privacy: "Remote sign-in requests" can be switched off (or Local-only).
  netAllowed = () => require('./net-policy').allowed('remoteSignin') } = {}) {
  let on = false;
  let timer = null;
  let busy = false;
  let wait = intervalMs;
  let lastError = '';
  let lastOk = 0;
  const handled = new Map(); // request id -> when it was taken up
  const open = new Map(); // request id -> AbortController of the owner's open question
  const waiting = new Map(); // request id -> { k, commit } after our key went out, until the browser reveals its key

  function schedule() {
    if (!on) return;
    if (timer) timers.clearTimeout(timer);
    timer = timers.setTimeout(tick, wait);
  }

  async function answer(id, body) {
    try { await call('POST', `/api/app/remote/requests/${id}/answer`, body); } catch (e) { log(`remote sign-in: answer failed (${e.status || e.message})`); }
  }

  // Step 1: answer the browser's commitment with our key; the question waits for the browser's key.
  async function sendKey(r) {
    const k = newKey();
    try { await call('POST', `/api/app/remote/requests/${r.id}/key`, { pub: k.pub }); } catch (e) {
      log(`remote sign-in: key not taken (${e.status || e.message})`);
      // A network error, 5xx or 429 may pass: let the next tick try again. A 4xx (already keyed, gone) is final.
      if (!(e.status >= 400 && e.status < 500 && e.status !== 429)) handled.delete(r.id);
      return;
    }
    waiting.set(r.id, { k, commit: String(r.commit), at: now() });
  }

  // Step 2: the browser revealed its key; it must be the one it committed to before it saw ours.
  async function handle(r, w) {
    const k = w.k;
    if (commitOf(r.pub) !== w.commit) {
      log('remote sign-in: the browser key does not match its commitment; refused');
      await answer(r.id, { allow: false });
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
    if (!netAllowed()) { lastError = 'turned off in Network & Privacy'; wait = maxBackoffMs; schedule(); return; }
    busy = true;
    try {
      const j = await call('GET', '/api/app/remote/requests');
      lastError = ''; lastOk = now(); wait = intervalMs;
      for (const [id, at] of handled) if (now() - at > 10 * 60 * 1000) handled.delete(id);
      for (const [id, w] of waiting) if (now() - w.at > 10 * 60 * 1000) waiting.delete(id);
      const listed = new Set((j && Array.isArray(j.requests) ? j.requests : []).map((r) => r && r.id));
      // A question whose request is no longer waiting closes by itself (hand test of item 82, 4 Dec:
      // after Cancel in the browser the computer still asked).
      for (const [id, ac] of open) if (!listed.has(id)) ac.abort();
      for (const r of (j && Array.isArray(j.requests) ? j.requests : [])) {
        if (!r || !ID_RE.test(String(r.id || ''))) continue;
        const w = waiting.get(r.id);
        if (w) {
          if (r.status === 'revealed' && PUB_RE.test(String(r.pub || ''))) {
            waiting.delete(r.id);
            handle(r, w).catch((e) => log(`remote sign-in: ${e.message}`));
          }
          continue;
        }
        if (handled.has(r.id) || !COMMIT_RE.test(String(r.commit || ''))) continue;
        handled.set(r.id, now());
        if (r.status && r.status !== 'pending') {
          // Keyed or revealed by an earlier run of Akron (restart, or Remote Control off and on): its key is
          // gone, so say no now and the browser fails fast instead of waiting for a prompt that never comes.
          if (r.status === 'keyed' || r.status === 'revealed') answer(r.id, { allow: false });
          continue;
        }
        sendKey(r).catch((e) => log(`remote sign-in: ${e.message}`));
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
      waiting.clear();
      handled.clear(); // a request of the earlier run must be answered again after a quick off and on
      // Telling the site is a request too: none while Network & Privacy has it off (or Local-only). Found in
      // the 1.8.0 test round: turning Remote Control off still sent POST /api/app/remote/off with the switch off.
      if (netAllowed()) call('POST', '/api/app/remote/off').catch(() => {});
    },
    // Check now instead of after the wait (a fresh sign-in; the wait grows to a minute while signed out).
    poke() { if (!on) return; wait = intervalMs; if (!busy) tick(); },
    status() { return { on, signedIn: lastError !== 'signed-out', listening: on && Boolean(lastOk) && !lastError, error: lastError === 'signed-out' ? '' : lastError, asking: open.size }; },
    _tick: tick,
  };
}

module.exports = { createRemoteSignin, sasCode, seal, newKey, commitOf };
