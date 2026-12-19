'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 79g: package signing and encryption, per-device key wrapping, manifests, signed requests, and tamper
// detection (one changed byte anywhere is refused). Throwaway keys only, made here.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const pc = require('../electron/pkg-crypto');

const sign = pc.generateKeyPair('ed25519');
const other = pc.generateKeyPair('ed25519');
const master = crypto.randomBytes(32);
const meta = { id: 'akron-core', version: '1.7.55', kind: 'core', platform: 'any', arch: 'any' };
const plain = Buffer.from(JSON.stringify({ format: 'akron-core-bundle-v1', files: { 'x.js': 'module.exports = { f: () => 42 };' } }));
const key = pc.contentKey(master, meta.id, meta.version);
const sealed = () => pc.sealPackage({ plain, meta, contentKey: key, signKey: sign.privateKey });

test('a sealed package opens with the right key and the trusted signing key', () => {
  const buf = sealed();
  assert.ok(!buf.includes(Buffer.from('module.exports')), 'the code is not readable in the file');
  const { header, plain: out } = pc.openPackage(buf, key, [sign.publicKey]);
  assert.equal(header.id, 'akron-core');
  assert.deepEqual(out, plain);
});

test('content keys differ per package and version, and need a real master key', () => {
  assert.notDeepEqual(pc.contentKey(master, 'a', '1'), pc.contentKey(master, 'a', '2'));
  assert.notDeepEqual(pc.contentKey(master, 'a', '1'), pc.contentKey(master, 'b', '1'));
  assert.throws(() => pc.contentKey(Buffer.alloc(8), 'a', '1'), /32 bytes/);
});

test('tamper: one changed byte in the header, signature or body is refused', () => {
  const buf = sealed();
  const hlen = buf.readUInt32BE(6);
  const spots = { header: 10 + 5, signature: 10 + hlen + 2 + 3, body: buf.length - 1 };
  for (const [where, i] of Object.entries(spots)) {
    const bad = Buffer.from(buf);
    bad[i] ^= 0x01;
    assert.throws(() => pc.openPackage(bad, key, [sign.publicKey]), /package:/, where);
  }
  assert.throws(() => pc.openPackage(buf.subarray(0, buf.length - 10), key, [sign.publicKey]), /package:/, 'truncated');
});

test('a package signed by another key, or opened with the wrong content key, is refused', () => {
  const forged = pc.sealPackage({ plain, meta, contentKey: key, signKey: other.privateKey });
  assert.throws(() => pc.verifyPackage(forged, [sign.publicKey]), /signature/);
  assert.throws(() => pc.openPackage(sealed(), pc.contentKey(master, 'akron-core', '0.0.1'), [sign.publicKey]), /decryption/);
  assert.throws(() => pc.parsePackage(Buffer.from('not a package at all')), /not an Akron package/);
});

test('a grant unwraps only on the device it was made for', () => {
  const dev = pc.generateKeyPair('x25519');
  const thief = pc.generateKeyPair('x25519');
  const ctx = { did: 'device-a-123', uid: 7, id: meta.id, version: meta.version };
  const wrap = pc.wrapForDevice({ contentKey: key, devicePublicKey: dev.publicKey, ...ctx });
  assert.deepEqual(pc.unwrapForDevice(wrap, { devicePrivateKey: dev.privateKey, ...ctx }), key);
  assert.throws(() => pc.unwrapForDevice(wrap, { devicePrivateKey: thief.privateKey, ...ctx }), /cannot unlock/);
  assert.throws(() => pc.unwrapForDevice(wrap, { devicePrivateKey: dev.privateKey, ...ctx, did: 'device-b-456' }), /cannot unlock/, 'bound to the device id');
  assert.throws(() => pc.unwrapForDevice(wrap, { devicePrivateKey: dev.privateKey, ...ctx, version: '9.9.9' }), /cannot unlock/, 'bound to the package');
  const bad = { ...wrap, ct: Buffer.from(Buffer.from(wrap.ct, 'base64').map((b, i) => (i === 0 ? b ^ 1 : b))).toString('base64') };
  assert.throws(() => pc.unwrapForDevice(bad, { devicePrivateKey: dev.privateKey, ...ctx }), /cannot unlock/, 'changed grant');
});

test('signed grants: device, package, file, expiry and domain are checked', () => {
  const buf = sealed();
  const now = Date.now();
  const g = (o = {}) => pc.signToken(pc.GRANT_DOMAIN, { v: 1, did: 'd1-abcdef', uid: 1, id: meta.id, version: meta.version, fileSha256: pc.sha256(buf), wrap: {}, iat: now, exp: now + 1000, ...o }, sign.privateKey);
  const ctx = { keys: [sign.publicKey], did: 'd1-abcdef', id: meta.id, version: meta.version, fileSha256: pc.sha256(buf), now };
  assert.equal(pc.checkGrant(g(), ctx).uid, 1);
  assert.throws(() => pc.checkGrant(g({ did: 'other-dev' }), ctx), /another computer/);
  assert.throws(() => pc.checkGrant(g({ id: 'other' }), ctx), /another package/);
  assert.throws(() => pc.checkGrant(g({ fileSha256: '0'.repeat(64) }), ctx), /package file/);
  assert.throws(() => pc.checkGrant(g({ exp: now - 1 }), ctx), /expired/);
  const asManifest = pc.signToken(pc.MANIFEST_DOMAIN, { v: 1, did: 'd1-abcdef', id: meta.id, version: meta.version, exp: now + 1000, iat: now }, sign.privateKey);
  assert.throws(() => pc.checkGrant(asManifest, ctx), /signature/, 'a manifest cannot pass as a grant');
  const t = g().split('.');
  assert.throws(() => pc.checkGrant(`${t[0]}x.${t[1]}`, ctx), /signature/);
});

test('manifests: signature, device, platform, expiry and no rollback', () => {
  const now = Date.now();
  const pkg = { id: 'node', kind: 'runtime', version: '22.1.0', size: 3, sha256: 'a'.repeat(64) };
  const m = (o = {}) => pc.signToken(pc.MANIFEST_DOMAIN, { v: 1, did: 'dev-1-xyz', uid: 1, platform: 'darwin', arch: 'arm64', seq: 10, iat: now, exp: now + 1000, packages: [pkg], ...o }, sign.privateKey);
  const ctx = { keys: [sign.publicKey], did: 'dev-1-xyz', platform: 'darwin', arch: 'arm64', lastSeq: 10, now };
  assert.equal(pc.checkManifest(m(), ctx).seq, 10);
  assert.throws(() => pc.checkManifest(m({ seq: 9 }), ctx), /older/);
  assert.throws(() => pc.checkManifest(m({ did: 'x' }), ctx), /another computer/);
  assert.throws(() => pc.checkManifest(m({ arch: 'x64' }), ctx), /platform/);
  assert.throws(() => pc.checkManifest(m({ exp: now - 1 }), ctx), /expired/);
  assert.throws(() => pc.checkManifest(m({ packages: [pkg, pkg] }), ctx), /twice/);
  assert.throws(() => pc.checkManifest(m({ packages: [{ ...pkg, sha256: '' }] }), ctx), /hash/);
  assert.throws(() => pc.checkManifest(m(), { ...ctx, keys: [other.publicKey] }), /signature/);
});

test('signed device requests: body, path, clock and key are checked', () => {
  const dev = pc.generateKeyPair('ed25519');
  const now = Date.now();
  const h = pc.signRequest({ method: 'POST', path: '/api/app/packages/grant', body: { id: 'a' }, privateKey: dev.privateKey, now });
  const v = (o = {}) => pc.verifyRequest(h, { method: 'POST', path: '/api/app/packages/grant', body: { id: 'a' }, publicKey: dev.publicKey, now, ...o });
  assert.equal(v().ok, true);
  assert.equal(v({ body: { id: 'b' } }).ok, false);
  assert.equal(v({ path: '/api/app/packages/manifest' }).ok, false);
  assert.equal(v({ now: now + 10 * 60 * 1000 }).reason, 'clock');
  assert.equal(v({ publicKey: other.publicKey }).ok, false);
  assert.equal(pc.verifyRequest('', { method: 'GET', path: '/', publicKey: dev.publicKey }).reason, 'unsigned');
});
