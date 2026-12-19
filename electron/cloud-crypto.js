'use strict';
// Akron Server crypto (roadmap Phase 7). Plain Node crypto, no dependencies, used on both sides:
// the app (seals provider keys to the server, encrypts session-sync events) and the server (opens the
// sealed keys with its own private key, keeps them encrypted at rest, stores only sync ciphertext).
//
//   sealed box   X25519 (ephemeral) + HKDF-SHA256 + AES-256-GCM. Only the holder of the recipient's
//                private key can open it; the AAD binds the box to a purpose ("keys", "sync-key").
//   at rest      AES-256-GCM with a 32-byte key, AAD = the record's purpose and id.
//   fingerprint  SHA-256 of the public key, 16 hex groups of 4: what the server prints at pairing
//                and the app shows before sending anything.
const crypto = require('crypto');

const b64 = (buf) => Buffer.from(buf).toString('base64');
const unb64 = (s) => Buffer.from(String(s || ''), 'base64');

function asPublicKey(b64der) {
  return crypto.createPublicKey({ key: unb64(b64der), format: 'der', type: 'spki' });
}
function asPrivateKey(b64der) {
  return crypto.createPrivateKey({ key: unb64(b64der), format: 'der', type: 'pkcs8' });
}

/** A new X25519 key pair as base64 DER: { publicKey, privateKey }. */
function generateKeyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  return {
    publicKey: b64(publicKey.export({ type: 'spki', format: 'der' })),
    privateKey: b64(privateKey.export({ type: 'pkcs8', format: 'der' })),
  };
}

function publicKeyOf(privB64) {
  return b64(crypto.createPublicKey(asPrivateKey(privB64)).export({ type: 'spki', format: 'der' }));
}

/** Human-checkable fingerprint of a public key: "ab12 cd34 …" (64 hex chars in groups of 4). */
function fingerprint(pubB64) {
  const hex = crypto.createHash('sha256').update(unb64(pubB64)).digest('hex');
  return hex.match(/.{4}/g).join(' ');
}

/** Compare two fingerprints ignoring spaces and case, in constant time. */
function sameFingerprint(a, b) {
  const x = Buffer.from(String(a || '').replace(/\s+/g, '').toLowerCase());
  const y = Buffer.from(String(b || '').replace(/\s+/g, '').toLowerCase());
  return x.length === 64 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

function kdf(shared, epkDer, rcptDer, purpose) {
  return Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.concat([epkDer, rcptDer]), Buffer.from('akron-seal-v1:' + purpose), 32));
}

/** Seal any JSON value to a recipient public key. Returns { v, epk, iv, tag, ct } (all base64). */
function seal(value, recipientPubB64, purpose = 'keys') {
  const rcpt = asPublicKey(recipientPubB64);
  const rcptDer = rcpt.export({ type: 'spki', format: 'der' });
  const e = crypto.generateKeyPairSync('x25519');
  const epkDer = e.publicKey.export({ type: 'spki', format: 'der' });
  const key = kdf(crypto.diffieHellman({ privateKey: e.privateKey, publicKey: rcpt }), epkDer, rcptDer, purpose);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(purpose));
  const ct = Buffer.concat([c.update(Buffer.from(JSON.stringify(value), 'utf8')), c.final()]);
  key.fill(0);
  return { v: 1, epk: b64(epkDer), iv: b64(iv), tag: b64(c.getAuthTag()), ct: b64(ct) };
}

/** Open a sealed box with the recipient's private key. Throws on any tampering or the wrong key. */
function open(box, recipientPrivB64, purpose = 'keys') {
  if (!box || box.v !== 1 || !box.epk || !box.iv || !box.tag || !box.ct) throw new Error('not a sealed box');
  try {
    const priv = asPrivateKey(recipientPrivB64);
    const rcptDer = crypto.createPublicKey(priv).export({ type: 'spki', format: 'der' });
    const epkDer = unb64(box.epk);
    const key = kdf(crypto.diffieHellman({ privateKey: priv, publicKey: asPublicKey(box.epk) }), epkDer, rcptDer, purpose);
    const iv = unb64(box.iv); const tag = unb64(box.tag);
    if (iv.length !== 12 || tag.length !== 16) throw new Error('bad box');
    const d = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    d.setAAD(Buffer.from(purpose));
    d.setAuthTag(tag);
    const pt = Buffer.concat([d.update(unb64(box.ct)), d.final()]);
    key.fill(0);
    return JSON.parse(pt.toString('utf8'));
  } catch (_) {
    throw new Error('the sealed box could not be opened (wrong server key or changed in transit)');
  }
}

/** AES-256-GCM with a 32-byte key; returns "v1.<iv>.<tag>.<ct>" (base64 parts). */
function encryptWith(key, plaintext, aad = '') {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('need a 32-byte key');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  if (aad) c.setAAD(Buffer.from(String(aad)));
  const ct = Buffer.concat([c.update(Buffer.from(String(plaintext), 'utf8')), c.final()]);
  return ['v1', b64(iv), b64(c.getAuthTag()), b64(ct)].join('.');
}

function decryptWith(key, sealed, aad = '') {
  const parts = String(sealed || '').split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('not an encrypted record');
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('need a 32-byte key');
  const iv = unb64(parts[1]);
  const tag = unb64(parts[2]);
  if (iv.length !== 12) throw new Error('bad iv length');
  if (tag.length !== 16) throw new Error('bad tag length'); // a shortened tag would weaken the authentication
  const d = crypto.createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  if (aad) d.setAAD(Buffer.from(String(aad)));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(unb64(parts[3])), d.final()]).toString('utf8');
}

/** An opaque, stable id for a chat inside a sync group: the server never learns the chat id. */
function opaqueId(groupKey, chatId) {
  return crypto.createHmac('sha256', groupKey).update('akron-sync-log:' + String(chatId)).digest('hex').slice(0, 40);
}

function sha256Hex(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }

/** Constant-time compare of two strings (false for empty or different lengths). */
function safeEqual(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length > 0 && x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** Replace every known secret string in a text with [redacted] (logs and task events never carry a key). */
function redact(text, secrets = []) {
  let out = String(text == null ? '' : text);
  for (const s of secrets) {
    const v = String(s || '');
    if (v.length >= 8) out = out.split(v).join('[redacted]');
  }
  return out;
}

module.exports = {
  generateKeyPair,
  publicKeyOf,
  fingerprint,
  sameFingerprint,
  seal,
  open,
  encryptWith,
  decryptWith,
  opaqueId,
  sha256Hex,
  safeEqual,
  redact,
};
