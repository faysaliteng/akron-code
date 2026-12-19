'use strict';
// Item 87 (owner, 4 Dec 10:43: "the remote control qr code changes automatically in 1 min right?
// for security"): the Remote Control QR code and the copied link no longer hold this computer's
// lasting pairing. Each holds a ONE-TIME INVITE: its own relay room and secret, made here.
//
//   QR code   changes every minute (a code scanned just as it changed still works for 15 s)
//   link      the "Copy pairing link" button: one use, 10 minutes
//
// The phone or browser that opens an invite joins the invite's room on the relay and asks
// { op: 'join' }, sealed with the invite's key; this computer answers with the lasting pairing
// (room and secret), sealed the same way, and the invite is used up. The relay only forwards
// sealed frames, as for the lasting room (electron/phone-link.js); it needs no change, since a
// computer may open any room. A photo of an old code, or a second scan, gets nothing.
const crypto = require('crypto');
const { deriveRoom, seal, open, relayUrl, relayProtocols } = require('./phone-link');

const QR_TTL_MS = 60 * 1000;
const LINK_TTL_MS = 10 * 60 * 1000;
const GRACE_MS = 15 * 1000;
const MAX_LINKS = 3;

// The Remote Control kill switch: while it is on, no invite is made and no join is answered.
const killOn = () => { try { return require('./remote-server').isKillSwitchActive(); } catch (_) { return false; } };

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function inviteUrl(site, inv) {
  return `${String(site).replace(/\/+$/, '')}/remote/#i=${inv.id}&k=${inv.secret}`;
}

/**
 * @param {object} o
 * @param {string} o.siteUrl
 * @param {() => ({roomId:string, secret:string, enabled?:boolean}|null)} o.readPairing the lasting pairing
 * @param {(url:string) => any} [o.wsFactory]
 * @param {(info:{kind:string, at:number}) => void} [o.onJoined]
 */
function createInvites({ siteUrl = 'https://akroncode.dev', readPairing, wsFactory = null, onJoined = () => {}, now = () => Date.now(), timers = { setTimeout, clearTimeout } } = {}) {
  const makeWs = wsFactory || ((url, protocols) => new (require('ws'))(url, protocols || [], { perMessageDeflate: false }));
  let qrInv = null; // the code on screen now
  const all = new Set(); // every invite whose room is still open

  function close(inv) {
    if (!inv) return;
    if (inv.timer) { timers.clearTimeout(inv.timer); inv.timer = null; }
    if (inv.ws) { try { inv.ws.close(1000, 'invite done'); } catch (_) {} inv.ws = null; }
    all.delete(inv);
    if (qrInv === inv) qrInv = null;
  }

  function make(kind, ttl) {
    if (killOn()) return null;
    const t = now();
    const inv = { id: crypto.randomBytes(16).toString('hex'), secret: b64url(crypto.randomBytes(32)), kind, createdAt: t, expiresAt: t + ttl, used: false, ws: null, key: null, timer: null };
    all.add(inv);
    // The room closes when the invite runs out (plus the grace for a scan made just in time).
    inv.timer = timers.setTimeout(() => close(inv), ttl + GRACE_MS);
    inv.ready = connect(inv);
    return inv;
  }

  // Hunt 43: the auth goes in the Sec-WebSocket-Protocol header, not the URL; a relay too old for that answers 400 and
  // the room is opened once more with ?auth= (`legacy`).
  async function connect(inv, legacy = false) {
    if (!require('./net-policy').allowed('phoneRelay')) return false; // Network & Privacy switch (the same relay)
    let room;
    try { room = await deriveRoom(inv.secret); } catch (_) { return false; }
    if (!all.has(inv)) return false;
    inv.key = room.key;
    let sock;
    let opened = false;
    try { sock = legacy ? makeWs(relayUrl(siteUrl, inv.id, room.auth)) : makeWs(relayUrl(siteUrl, inv.id, room.auth, { header: true }), relayProtocols(room.auth)); } catch (_) { return false; }
    inv.ws = sock;
    sock.on('open', () => { opened = true; });
    let chain = Promise.resolve();
    sock.on('message', (data) => {
      const text = String(data);
      if (text.startsWith('{"t":"peer"')) return;
      chain = chain.then(() => onFrame(inv, text)).catch(() => {});
    });
    // No reconnect: an invite whose room dropped simply fails, and the next code is a fresh one.
    sock.on('close', () => { if (inv.ws === sock) inv.ws = null; });
    sock.on('error', (e) => {
      if (!legacy && !opened && inv.ws === sock && all.has(inv) && /Unexpected server response: 400\b/.test(String((e && e.message) || ''))) {
        inv.ws = null;
        inv.ready = connect(inv, true);
      }
    });
    return true;
  }

  async function onFrame(inv, text) {
    const msg = await open(inv.key, text);
    if (!msg || msg.op !== 'join' || !msg.id) return;
    const sock = inv.ws;
    const reply = async (o) => { try { if (sock) sock.send(await seal(inv.key, { re: msg.id, ...o })); } catch (_) {} };
    if (killOn()) { close(inv); return reply({ ok: false, error: 'off' }); }
    if (inv.used) return reply({ ok: false, error: 'used' });
    if (now() > inv.expiresAt + GRACE_MS) return reply({ ok: false, error: 'expired' });
    const p = readPairing ? readPairing() : null;
    if (!p || !p.roomId || !p.secret || p.enabled === false) return reply({ ok: false, error: 'off' });
    inv.used = true;
    if (qrInv === inv) qrInv = null; // the screen gets a new code at once
    await reply({ ok: true, result: { r: p.roomId, k: p.secret } });
    try { onJoined({ kind: inv.kind, at: now() }); } catch (_) {}
    // Leave the room a moment later, so the answer is surely on its way.
    if (inv.timer) timers.clearTimeout(inv.timer);
    inv.timer = timers.setTimeout(() => close(inv), 1500);
  }

  /** The QR code's invite: the same one until it runs out or is used, then a new one. */
  function qr() {
    if (killOn()) { closeAll(); return { url: '', expiresAt: 0, ttlMs: 0, off: true }; }
    if (!qrInv || qrInv.used || now() >= qrInv.expiresAt) qrInv = make('qr', QR_TTL_MS);
    return { url: inviteUrl(siteUrl, qrInv), expiresAt: qrInv.expiresAt, ttlMs: QR_TTL_MS };
  }

  /** A fresh one-use link (10 minutes) for "Copy pairing link". */
  function link() {
    if (killOn()) { closeAll(); return { url: '', expiresAt: 0, ttlMs: 0, off: true }; }
    const links = [...all].filter((i) => i.kind === 'link' && !i.used);
    while (links.length >= MAX_LINKS) close(links.shift());
    const inv = make('link', LINK_TTL_MS);
    return { url: inviteUrl(siteUrl, inv), expiresAt: inv.expiresAt, ttlMs: LINK_TTL_MS };
  }

  /** Remote Control went off, or the pairing was reset: every invite is void. */
  function closeAll() { for (const inv of [...all]) close(inv); qrInv = null; }

  function status() { return { open: all.size, qr: qrInv ? { expiresAt: qrInv.expiresAt } : null }; }

  return { qr, link, closeAll, status, _all: all };
}

module.exports = { createInvites, inviteUrl, QR_TTL_MS, LINK_TTL_MS, GRACE_MS };
