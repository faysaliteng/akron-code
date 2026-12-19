'use strict';
// Item 79c/79e/79f: the crypto of Akron's protected packages, per-device key grants, signed package
// manifests and signed device requests. Pure Node (no electron), so it is unit-tested and shared by the
// build script (scripts/light/build-packages.js). The server half lives in website/app/lib/pkgsign.js
// (ESM, deployed on its own); test/pkg-server-interop.test.js checks that both halves agree.
//
// Package file (.akpkg), one per package version, the same bytes for every customer:
//   "AKPK1\n" | u32be headerLength | header JSON | u16be signatureLength | Ed25519 signature | ciphertext
//   header = { v, id, version, kind, platform, arch, alg: 'aes-256-gcm', iv, tag, size, sha256 }
//   The signature covers "akron-pkg-v1\n" + magic + header + sha256(ciphertext), so one changed byte
//   anywhere (header, ciphertext, signature) is refused. The body is AES-256-GCM under a content key that
//   only akroncode.dev can derive (HKDF of the server's master key with id@version).
// Grant: the content key wrapped for one device (X25519 + HKDF + AES-256-GCM), bound to the device id,
//   the account and the package, signed by the package key. Another computer cannot unwrap it: the X25519
//   private key lives only in that device's secret store (Keychain / DPAPI / libsecret).
// Manifest: the list of packages for one device, platform and architecture, signed, short-lived and with
//   a release sequence number so an older manifest cannot be replayed (no rollback).
// Signed tokens are "payload.signature" (base64url), signed over a domain tag + "." + payload, so a grant
// can never pass for a manifest or a licence.

const crypto = require('crypto');

const MAGIC = Buffer.from('AKPK1\n', 'utf8');
const PKG_DOMAIN = 'akron-pkg-v1';
const GRANT_DOMAIN = 'akron-grant-v1';
const MANIFEST_DOMAIN = 'akron-manifest-v1';
const REQ_DOMAIN = 'akron-req-v1';
const MAX_HEADER = 64 * 1024;
const MAX_SKEW_MS = 5 * 60 * 1000;
const ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const VER_RE = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,39}$/;

const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex');
const b64 = (b) => Buffer.from(b).toString('base64');

function asPrivateKey(k) {
  if (k && typeof k === 'object' && k.type === 'private') return k;
  return crypto.createPrivateKey({ key: Buffer.from(String(k || ''), 'base64'), format: 'der', type: 'pkcs8' });
}
function asPublicKey(k) {
  if (k && typeof k === 'object' && k.type === 'public') return k;
  return crypto.createPublicKey({ key: Buffer.from(String(k || ''), 'base64'), format: 'der', type: 'spki' });
}
const pubDer = (k) => asPublicKey(k).export({ type: 'spki', format: 'der' });

/** A fresh Ed25519 or X25519 key pair as base64 DER (spki / pkcs8). Tests and device keys only. */
function generateKeyPair(type = 'ed25519') {
  const kp = crypto.generateKeyPairSync(type);
  return {
    publicKey: kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64'),
    privateKey: kp.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'),
  };
}
/** The public half of a private key (base64 DER). */
function publicKeyOf(privB64) { return crypto.createPublicKey(asPrivateKey(privB64)).export({ type: 'spki', format: 'der' }).toString('base64'); }

function checkMeta(meta) {
  const m = meta || {};
  if (!ID_RE.test(String(m.id || ''))) throw new Error('package: bad id');
  if (!VER_RE.test(String(m.version || ''))) throw new Error('package: bad version');
  return { id: String(m.id), version: String(m.version), kind: String(m.kind || 'core'), platform: String(m.platform || 'any'), arch: String(m.arch || 'any') };
}
const pkgAad = (m) => Buffer.from(`${PKG_DOMAIN}|${m.id}|${m.version}|${m.kind}|${m.platform}|${m.arch}`, 'utf8');

/** The content key of one package version: HKDF-SHA256 of the server's master key. Server and build only. */
function contentKey(master, id, version) {
  const mk = Buffer.isBuffer(master) ? master : Buffer.from(String(master || ''), 'base64');
  if (mk.length < 32) throw new Error('package: master key must be at least 32 bytes');
  return Buffer.from(crypto.hkdfSync('sha256', mk, Buffer.from(PKG_DOMAIN), Buffer.from(`${id}@${version}`), 32));
}

// ---------------------------------------------------------------- signed tokens

function signToken(domain, payload, privKey) {
  const p = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.sign(null, Buffer.from(`${domain}.${p}`), asPrivateKey(privKey)).toString('base64url');
  return `${p}.${sig}`;
}
/** The payload of a token signed by one of `keys` (base64 DER public keys), or null. */
function verifyToken(domain, token, keys) {
  const parts = String(token || '').split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) return null;
  const [p, sig] = parts;
  for (const k of keys || []) {
    if (!k) continue;
    try {
      if (crypto.verify(null, Buffer.from(`${domain}.${p}`), asPublicKey(k), Buffer.from(sig, 'base64url'))) {
        const out = JSON.parse(Buffer.from(p, 'base64url').toString('utf8'));
        return out && typeof out === 'object' && !Array.isArray(out) ? out : null;
      }
    } catch (_) { /* try the next key */ }
  }
  return null;
}

// ---------------------------------------------------------------- package files

/** Encrypts and signs one package. `plain` is the package body (Buffer). Build script only. */
function sealPackage({ plain, meta, contentKey: key, signKey }) {
  const m = checkMeta(meta);
  const body = Buffer.isBuffer(plain) ? plain : Buffer.from(String(plain || ''), 'utf8');
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('package: content key must be 32 bytes');
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(pkgAad(m));
  const ct = Buffer.concat([c.update(body), c.final()]);
  const header = { v: 1, ...m, alg: 'aes-256-gcm', iv: b64(iv), tag: b64(c.getAuthTag()), size: body.length, sha256: sha256(body) };
  const hb = Buffer.from(JSON.stringify(header), 'utf8');
  const sig = crypto.sign(null, signedMessage(hb, ct), asPrivateKey(signKey));
  const hl = Buffer.alloc(4); hl.writeUInt32BE(hb.length, 0);
  const sl = Buffer.alloc(2); sl.writeUInt16BE(sig.length, 0);
  return Buffer.concat([MAGIC, hl, hb, sl, sig, ct]);
}
function signedMessage(hb, ct) {
  return Buffer.concat([Buffer.from(PKG_DOMAIN + '\n'), MAGIC, hb, Buffer.from(sha256(ct), 'hex')]);
}

/** Splits a package file; throws on anything malformed (never reads past the buffer). */
function parsePackage(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < MAGIC.length + 6) throw new Error('package: too short');
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('package: not an Akron package');
  let o = MAGIC.length;
  const hlen = buf.readUInt32BE(o); o += 4;
  if (hlen < 2 || hlen > MAX_HEADER || o + hlen + 2 > buf.length) throw new Error('package: bad header length');
  const hb = buf.subarray(o, o + hlen); o += hlen;
  const slen = buf.readUInt16BE(o); o += 2;
  if (slen !== 64 || o + slen > buf.length) throw new Error('package: bad signature length');
  const sig = buf.subarray(o, o + slen); o += slen;
  const ct = buf.subarray(o);
  let header;
  try { header = JSON.parse(hb.toString('utf8')); } catch (_) { throw new Error('package: bad header'); }
  if (!header || header.v !== 1 || header.alg !== 'aes-256-gcm') throw new Error('package: unsupported format');
  return { header, hb, sig, ct };
}

/** Checks a package's signature against the trusted package keys; returns its header or throws. */
function verifyPackage(buf, keys) {
  const p = parsePackage(buf);
  const msg = signedMessage(p.hb, p.ct);
  const ok = (keys || []).some((k) => { try { return k && crypto.verify(null, msg, asPublicKey(k), p.sig); } catch (_) { return false; } });
  if (!ok) throw new Error('package: signature check failed');
  checkMeta(p.header);
  return p.header;
}

/** Verifies and decrypts a package in memory. Returns { header, plain }; throws when anything is off. */
function openPackage(buf, key, keys) {
  const header = verifyPackage(buf, keys);
  const { ct } = parsePackage(buf);
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('package: no content key');
  let plain;
  try {
    const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(header.iv, 'base64'));
    d.setAAD(pkgAad(checkMeta(header)));
    d.setAuthTag(Buffer.from(header.tag, 'base64'));
    plain = Buffer.concat([d.update(ct), d.final()]);
  } catch (_) { throw new Error('package: decryption failed'); }
  if (plain.length !== header.size || sha256(plain) !== header.sha256) throw new Error('package: content check failed');
  return { header, plain };
}

// ---------------------------------------------------------------- per-device key grants

const grantInfo = ({ did, uid, id, version }) => Buffer.from(`${GRANT_DOMAIN}|${did}|${uid}|${id}@${version}`, 'utf8');

/** Wraps a content key for one device's X25519 public key. Server only. */
function wrapForDevice({ contentKey: key, devicePublicKey, did, uid, id, version }) {
  const dev = asPublicKey(devicePublicKey);
  const e = crypto.generateKeyPairSync('x25519');
  const shared = crypto.diffieHellman({ privateKey: e.privateKey, publicKey: dev });
  const epk = e.publicKey.export({ type: 'spki', format: 'der' });
  const info = grantInfo({ did, uid, id, version });
  const kek = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.concat([epk, pubDer(dev)]), info, 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', kek, iv);
  c.setAAD(info);
  const ct = Buffer.concat([c.update(key), c.final()]);
  return { epk: b64(epk), iv: b64(iv), tag: b64(c.getAuthTag()), ct: b64(ct) };
}

/** Unwraps a content key with this device's X25519 private key. Throws for any other device or a changed grant. */
function unwrapForDevice(wrap, { devicePrivateKey, did, uid, id, version }) {
  try {
    const priv = asPrivateKey(devicePrivateKey);
    const epk = Buffer.from(String(wrap.epk), 'base64');
    const shared = crypto.diffieHellman({ privateKey: priv, publicKey: asPublicKey(epk.toString('base64')) });
    const info = grantInfo({ did, uid, id, version });
    const kek = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.concat([epk, pubDer(crypto.createPublicKey(priv))]), info, 32));
    const d = crypto.createDecipheriv('aes-256-gcm', kek, Buffer.from(String(wrap.iv), 'base64'));
    d.setAAD(info);
    d.setAuthTag(Buffer.from(String(wrap.tag), 'base64'));
    const key = Buffer.concat([d.update(Buffer.from(String(wrap.ct), 'base64')), d.final()]);
    if (key.length !== 32) throw new Error('bad key');
    return key;
  } catch (_) { throw new Error('grant: this computer cannot unlock the package'); }
}

/** Checks a signed grant for this device and package; returns its payload or throws. */
function checkGrant(token, { keys, did, id, version, fileSha256, now = Date.now() }) {
  const g = verifyToken(GRANT_DOMAIN, token, keys);
  if (!g || g.v !== 1) throw new Error('grant: signature check failed');
  if (g.did !== did) throw new Error('grant: issued for another computer');
  // Hunt 58: the package checks were skipped when the caller left a field out, so a grant for one package
  // opened any other. Every field is required now, on both sides.
  if (!id || !version || !fileSha256) throw new Error('grant: the package id, version and file hash are required');
  if (g.id !== id || g.version !== version) throw new Error('grant: issued for another package');
  if (g.fileSha256 !== fileSha256) throw new Error('grant: issued for another package file');
  if (!(Number(g.exp) > now)) throw new Error('grant: expired');
  if (Number(g.iat) > now + 36 * 3600 * 1000) throw new Error('grant: issued in the future');
  return g;
}

// ---------------------------------------------------------------- manifests

/**
 * Checks a signed package manifest for this device (79f). `lastSeq` is the highest sequence this computer
 * has accepted: an older manifest (a replayed or rolled-back release) is refused.
 */
function checkManifest(token, { keys, did, platform, arch, lastSeq = 0, now = Date.now() }) {
  const m = verifyToken(MANIFEST_DOMAIN, token, keys);
  if (!m || m.v !== 1) throw new Error('manifest: signature check failed');
  if (m.did !== did) throw new Error('manifest: issued for another computer');
  if ((platform && m.platform !== platform) || (arch && m.arch !== arch)) throw new Error('manifest: for another platform');
  if (!(Number(m.exp) > now)) throw new Error('manifest: expired');
  // Hunt 58: a missing `seq` (NaN) compared false and slipped past the rollback check.
  if (!Number.isSafeInteger(m.seq) || m.seq < 0) throw new Error('manifest: no valid sequence number');
  if (m.seq < Number(lastSeq || 0)) throw new Error('manifest: older than the one already installed');
  if (!Array.isArray(m.packages)) throw new Error('manifest: no package list');
  const seen = new Set();
  for (const p of m.packages) {
    if (!p || !ID_RE.test(String(p.id || '')) || !VER_RE.test(String(p.version || ''))) throw new Error('manifest: bad package entry');
    if (seen.has(p.id)) throw new Error('manifest: package listed twice');
    seen.add(p.id);
    if (!/^[0-9a-f]{64}$/.test(String(p.sha256 || ''))) throw new Error('manifest: package without a hash');
    if (!(Number(p.size) >= 0)) throw new Error('manifest: package without a size');
  }
  return m;
}

// ---------------------------------------------------------------- signed device requests (79e)

function canonicalRequest({ method, path, ts, nonce, body }) {
  const b = body == null || body === '' ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return Buffer.from(`${REQ_DOMAIN}\n${String(method || 'GET').toUpperCase()}\n${path}\n${ts}\n${nonce}\n${sha256(b)}`, 'utf8');
}
/** The x-akron-device-sig header value for a request: "ts.nonce.signature". */
function signRequest({ method, path, body, privateKey, now = Date.now() }) {
  const ts = String(Math.floor(now));
  const nonce = crypto.randomBytes(12).toString('base64url');
  const sig = crypto.sign(null, canonicalRequest({ method, path, ts, nonce, body }), asPrivateKey(privateKey)).toString('base64url');
  return `${ts}.${nonce}.${sig}`;
}
/** Checks a signed device request; returns { ok, nonce } or { ok: false, reason }. */
function verifyRequest(header, { method, path, body, publicKey, now = Date.now(), maxSkewMs = MAX_SKEW_MS }) {
  const parts = String(header || '').split('.');
  if (parts.length !== 3) return { ok: false, reason: 'unsigned' };
  const [ts, nonce, sig] = parts;
  if (!/^\d{10,16}$/.test(ts) || !/^[A-Za-z0-9_-]{8,40}$/.test(nonce)) return { ok: false, reason: 'malformed' };
  if (Math.abs(Number(ts) - now) > maxSkewMs) return { ok: false, reason: 'clock' };
  try {
    if (!crypto.verify(null, canonicalRequest({ method, path, ts, nonce, body }), asPublicKey(publicKey), Buffer.from(sig, 'base64url'))) return { ok: false, reason: 'bad_signature' };
  } catch (_) { return { ok: false, reason: 'bad_signature' }; }
  return { ok: true, nonce, ts: Number(ts) };
}

module.exports = {
  MAGIC, PKG_DOMAIN, GRANT_DOMAIN, MANIFEST_DOMAIN, REQ_DOMAIN, ID_RE, VER_RE,
  sha256, generateKeyPair, publicKeyOf, contentKey,
  signToken, verifyToken,
  sealPackage, parsePackage, verifyPackage, openPackage,
  wrapForDevice, unwrapForDevice, checkGrant, checkManifest,
  canonicalRequest, signRequest, verifyRequest,
};
