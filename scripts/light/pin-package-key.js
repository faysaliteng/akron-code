#!/usr/bin/env node
'use strict';
// Item 79c: writes the package-signing PUBLIC key into the light app at dist time. Reads
// AKRON_PACKAGE_SIGNING_PUBKEY (base64 DER SPKI of an Ed25519 public key), checks it really is an Ed25519
// public key (a private key, or anything else, is refused), and writes build/light/protected/electron/
// protected-core.js: electron/protected-core.js with the placeholder replaced. The light electron-builder
// config maps that file over the plain one. Nothing is committed (build/light/protected/ is ignored by git) and
// no key is printed. Without the variable the light build stops: an app that trusts no package key could never
// unlock its core.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..', '..');
const PLACEHOLDER = "'__AKRON_PACKAGE_PUBLIC_KEY__'";
const OUT_DIR = path.join(ROOT, 'build', 'light', 'protected', 'electron');

/** Throws unless `b64` is an Ed25519 public key in base64 DER SPKI; returns it normalised. */
function checkPublicKey(b64) {
  const s = String(b64 || '').trim();
  if (!s) throw new Error('pin-package-key: AKRON_PACKAGE_SIGNING_PUBKEY is not set');
  if (/PRIVATE/i.test(s)) throw new Error('pin-package-key: that is a private key; give the public key only');
  if (!/^[A-Za-z0-9+/=]+$/.test(s)) throw new Error('pin-package-key: the key must be base64 (DER SPKI)');
  let key;
  try { key = crypto.createPublicKey({ key: Buffer.from(s, 'base64'), format: 'der', type: 'spki' }); } catch (_) {
    // A PKCS#8 private key also parses as base64 DER: say so plainly.
    try { crypto.createPrivateKey({ key: Buffer.from(s, 'base64'), format: 'der', type: 'pkcs8' }); } catch (__) { throw new Error('pin-package-key: not a public key'); }
    throw new Error('pin-package-key: that is a private key; give the public key only');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('pin-package-key: the package key must be Ed25519');
  return key.export({ type: 'spki', format: 'der' }).toString('base64');
}

/** Writes the pinned copy; returns its path. `src` and `outDir` are overridable for tests. */
function pin(pub, { src = path.join(ROOT, 'electron', 'protected-core.js'), outDir = OUT_DIR } = {}) {
  const key = checkPublicKey(pub);
  const code = fs.readFileSync(src, 'utf8');
  if (!code.includes(PLACEHOLDER)) throw new Error('pin-package-key: placeholder missing in protected-core.js');
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, 'protected-core.js');
  fs.writeFileSync(out, code.replace(PLACEHOLDER, `'${key}'`));
  return out;
}

if (require.main === module) {
  try {
    const out = pin(process.env.AKRON_PACKAGE_SIGNING_PUBKEY);
    console.log(`[pin-package-key] package public key pinned → ${path.relative(ROOT, out)}`);
  } catch (e) { console.error(String(e.message || e)); process.exit(1); }
}

module.exports = { checkPublicKey, pin, PLACEHOLDER, OUT_DIR };
