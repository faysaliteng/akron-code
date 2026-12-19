// Item 87: one-time Remote Control invites, the page's side (the computer's side is
// electron/phone-invite.js). The QR code on the computer changes every minute and holds an invite
// (#i = its relay room, k = its secret), never the computer's lasting pairing. This page joins the
// invite's room, asks { op: 'join' } sealed with the invite's key, and the computer answers with the
// pairing, sealed the same way. The invite works once. Kept apart from remote.js (which needs a
// page) so it can be tested in Node against the real relay.
import { deriveRoom, seal, open } from './e2e.js?v=e8845c5241';

/** { roomId, secret } of a one-time invite (item 87: #i = invite room, k = its secret), or null. */
export function inviteFromLink(link) {
  const at = String(link || '').indexOf('#');
  if (at < 0) return null;
  const h = new URLSearchParams(String(link).slice(at + 1));
  if (h.has('r')) return null; // hunt 46: a link with both a lasting pairing (#r=) and an invite is neither
  if (/^[0-9a-f]{32}$/.test(h.get('i') || '') && (h.get('k') || '').length >= 40) return { roomId: h.get('i'), secret: h.get('k') };
  return null;
}
export const INVITE_ERRORS = {
  used: 'That code was already used. Scan the new code on your computer.',
  expired: 'That code has run out (each one lasts a minute). Scan the new code on your computer.',
  off: 'Remote Control is off on that computer. Turn it on there and scan the new code.',
  gone: 'That code has run out or was already used. Scan the new code on your computer.',
};
/**
 * Item 87: a one-time invite is swapped for the computer's pairing. The page joins the invite's
 * room on the relay, asks { op: 'join' } sealed with the invite's key, and the computer answers
 * with the pairing (room and secret), sealed the same way. The invite works once.
 */
// Hunt 46: the relay auth goes in the Sec-WebSocket-Protocol header (as in remote.js), never in a URL a proxy or the
// CDN may log. Only the app falls back to ?auth= (its page can be newer than the relay); a browser never does.
const RELAY_PROTOCOL = 'akron-relay.v1';
const isNative = () => typeof window !== 'undefined' && Boolean(window.AkronNative);
export function redeemInvite(inv, { WS = typeof WebSocket !== 'undefined' ? WebSocket : null, base = '', timeoutMs = 15000, goneMs = 3000, native = isNative(), legacy = false } = {}) {
  return new Promise((resolve, reject) => {
    let done = false; let opened = false; let asked = false; let ws = null; let t = null; let gone = null;
    const finish = (err, val) => {
      if (done) return; done = true; clearTimeout(t); clearTimeout(gone);
      if (ws) { try { ws.onclose = null; ws.close(); } catch (_) {} }
      if (err) reject(err); else resolve(val);
    };
    deriveRoom(inv.secret).then((r) => {
      t = setTimeout(() => finish(new Error('Your computer did not answer. Is Akron open there with Remote Control on? Scan the new code.')), timeoutMs);
      ws = legacy
        ? new WS(`${base}/v1/relay?room=${inv.roomId}&role=phone&auth=${r.auth}`)
        : new WS(`${base}/v1/relay?room=${inv.roomId}&role=phone`, [RELAY_PROTOCOL, `auth.${r.auth}`]);
      const ask = async () => { if (asked) return; asked = true; try { ws.send(await seal(r.key, { id: 'join1', op: 'join' })); } catch (_) {} };
      ws.onopen = () => { opened = true; };
      let chain = Promise.resolve();
      ws.onmessage = (e) => {
        const text = String(e.data);
        // F2: the relay keeps a room for a while after the computer leaves it, so a used or
        // run-out code still connects; the computer is simply not there. Say so after a moment
        // (the computer joins its code's room as the code appears, long before anyone scans it).
        if (text.startsWith('{"t":"peer"')) {
          let host = false;
          try { host = Boolean(JSON.parse(text).host); } catch (_) { return; }
          if (host) { clearTimeout(gone); gone = null; ask(); } else if (!gone) gone = setTimeout(() => finish(new Error(INVITE_ERRORS.gone)), goneMs);
          return;
        }
        chain = chain.then(() => open(r.key, text)).then((msg) => {
          if (!msg || msg.re !== 'join1') return;
          if (!msg.ok) { finish(new Error(INVITE_ERRORS[msg.error] || 'Your computer refused that code. Scan the new one.')); return; }
          const res = msg.result || {};
          if (!/^[0-9a-f]{32}$/.test(res.r || '') || String(res.k || '').length < 40) { finish(new Error('Your computer sent a damaged pairing. Scan the code again.')); return; }
          finish(null, { roomId: res.r, secret: res.k, at: Date.now() });
        }).catch(() => {});
      };
      // The relay refuses a room the computer has closed (the code ran out or was used).
      ws.onclose = () => {
        if (!opened && !legacy && native && !done) { // the app may talk to an older relay that reads ?auth= only: one more try
          done = true; clearTimeout(t); clearTimeout(gone);
          redeemInvite(inv, { WS, base, timeoutMs, goneMs, native, legacy: true }).then(resolve, reject);
          return;
        }
        finish(new Error(opened ? 'The connection dropped. Scan the new code on your computer.' : INVITE_ERRORS.expired));
      };
      ws.onerror = () => {};
    }, () => finish(new Error('That code is damaged. Scan it again.')));
  });
}
