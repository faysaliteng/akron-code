'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part')('scripts/light/build-packages.js'); if (why) { require('node:test').test('light-setup (private part)', { skip: why }, () => {}); return; } } // item 79b: skipped in the public copy
// Item 79c/79d/79e/79f/79g: "Setting up Akron" against a stand-in akroncode.dev (throwaway keys made here):
// signed requests, signed manifest, hash checks, resume, protected core unlocked in memory on this device
// only, a failed package never replaces the installed one, only changed packages download, offline error.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const pc = require('../electron/pkg-crypto');
const core = require('../electron/protected-core');
const { createLightSetup } = require('../electron/light-setup');
const { buildPackages } = require('../scripts/light/build-packages');

const signer = pc.generateKeyPair('ed25519');
const master = crypto.randomBytes(32).toString('base64');
const DID = 'device-light-0001';

function fakeKeys() {
  const k = { x25519: pc.generateKeyPair('x25519'), ed25519: pc.generateKeyPair('ed25519') };
  return {
    k,
    publicKeys: () => ({ x25519: k.x25519.publicKey, ed25519: k.ed25519.publicKey }),
    signedHeaders: ({ method, path: p, body }) => ({ 'x-akron-device-sig': pc.signRequest({ method, path: p, body, privateKey: k.ed25519.privateKey }) }),
    unwrap: (wrap, ctx) => pc.unwrapForDevice(wrap, { ...ctx, devicePrivateKey: k.x25519.privateKey }),
  };
}

/** A stand-in for routes/packages.js: same checks, same formats. */
function fakeServer(pkgDir, { seq = 5 } = {}) {
  const s = { devKeys: null, calls: [], offline: false, corrupt: null, seq, cut: null };
  const index = () => JSON.parse(fs.readFileSync(path.join(pkgDir, 'index.json'), 'utf8'));
  s.fetch = async (url, init = {}) => {
    if (s.offline) throw new TypeError('fetch failed');
    const u = new URL(url);
    const h = init.headers || {};
    s.calls.push(`${init.method || 'GET'} ${u.pathname}`);
    const json = (code, j) => new Response(JSON.stringify(j), { status: code, headers: { 'content-type': 'application/json' } });
    if (u.pathname.startsWith('/files/')) {
      let buf = fs.readFileSync(path.join(pkgDir, path.basename(u.pathname)));
      if (s.corrupt === path.basename(u.pathname)) { buf = Buffer.from(buf); buf[buf.length - 1] ^= 1; }
      const m = /bytes=(\d+)-/.exec(h.range || '');
      if (m) return new Response(buf.subarray(Number(m[1])), { status: 206 });
      if (s.cut === path.basename(u.pathname)) { s.cut = null; return new Response(new ReadableStream({ start(c) { c.enqueue(buf.subarray(0, 100)); c.error(new TypeError('connection reset')); } }), { status: 200 }); }
      return new Response(buf, { status: 200 });
    }
    if (!/^AkronCode\//.test(h['user-agent'] || '')) return json(403, { error: 'app_only' });
    if (!/^Bearer akc_/.test(h.authorization || '')) return json(401, { error: 'invalid_token' });
    const body = init.body ? JSON.parse(init.body) : '';
    if (u.pathname === '/api/app/device-keys') { s.devKeys = body; return json(200, { ok: true }); }
    const v = pc.verifyRequest(h['x-akron-device-sig'], { method: init.method || 'GET', path: u.pathname + u.search, body, publicKey: s.devKeys.ed25519 });
    if (!v.ok) return json(401, { error: 'bad_request_signature' });
    const now = Date.now();
    if (u.pathname === '/api/app/packages/manifest') {
      const ix = index();
      const packages = ix.packages.map((p) => ({ ...p, url: `/files/${p.file}` }));
      return json(200, { manifest: pc.signToken(pc.MANIFEST_DOMAIN, { v: 1, did: DID, uid: 3, channel: 'stable', platform: 'darwin', arch: 'arm64', seq: s.seq, iat: now, exp: now + 900e3, packages }, signer.privateKey) });
    }
    if (u.pathname === '/api/app/packages/grant') {
      const p = index().packages.find((x) => x.id === body.id && x.version === body.version && x.sha256 === body.fileSha256 && x.protected);
      if (!p) return json(404, { error: 'not_found' });
      const wrap = pc.wrapForDevice({ contentKey: pc.contentKey(master, p.id, p.version), devicePublicKey: s.devKeys.x25519, did: DID, uid: 3, id: p.id, version: p.version });
      return json(200, { grant: pc.signToken(pc.GRANT_DOMAIN, { v: 1, did: DID, uid: 3, id: p.id, version: p.version, fileSha256: p.sha256, wrap, iat: now, exp: now + 30 * 864e5 }, signer.privateKey) });
    }
    return json(404, { error: 'not_found' });
  };
  return s;
}

function fixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-light-'));
  const elec = path.join(tmp, 'src-electron');
  fs.mkdirSync(elec);
  fs.writeFileSync(path.join(elec, 'zz-secret-part.js'), "module.exports = { answer: (n) => n * 2 + 1, who: () => require('path').basename(__filename) };");
  const rt = path.join(tmp, 'node-runtime');
  fs.mkdirSync(path.join(rt, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(rt, 'bin', 'node'), '#!/bin/sh\necho v22\n', { mode: 0o755 });
  const out = path.join(tmp, 'srv');
  const build = (version, seq, defaults) => buildPackages({ out, platform: 'darwin', arch: 'arm64', seq, version, signKey: signer.privateKey, masterKey: master, zips: [`node:runtime:${rt}`], coreModules: { package: 'akron-core', modules: ['zz-secret-part'] }, electronDir: elec, defaults });
  const { dir } = build('1.0.0', 5);
  return { tmp, dir, rt, build, root: path.join(tmp, 'packages') };
}

function setupFor(fx, server, keys, extra = {}) {
  return createLightSetup({ root: fx.root, apiBase: () => 'http://akron.test', fetch: server.fetch, getToken: () => 'akc_' + 'x'.repeat(30), deviceId: () => DID, keys, trustedKeys: () => [signer.publicKey], version: '1.7.55', platform: 'darwin', arch: 'arm64', ...extra });
}

test('first launch: everything downloads, is checked, installed, and the core unlocks in memory on this device', async () => {
  core._reset();
  const fx = fixture();
  const server = fakeServer(fx.dir);
  const keys = fakeKeys();
  const events = [];
  const setup = setupFor(fx, server, keys, { onEvent: (e) => events.push(e) });
  const st = await setup.start();
  assert.equal(st.phase, 'done', st.error);
  assert.equal(st.complete, true);
  assert.deepEqual(st.installed.map((p) => p.id).sort(), ['akron-core', 'node']);
  assert.ok(fs.existsSync(path.join(fx.root, 'runtime', 'node', '1.0.0', 'bin', 'node')));
  assert.equal(setup.currentDir('runtime', 'node'), path.join(fx.root, 'runtime', 'node', '1.0.0'));
  assert.ok(events.some((e) => e.type === 'package' && e.pkg.state === 'done'));
  // the protected code is never on disk in the clear
  const coreFile = path.join(fx.root, 'core', 'akron-core', '1.0.0', 'package.akpkg');
  assert.ok(!fs.readFileSync(coreFile).includes(Buffer.from('n * 2 + 1')));
  // unlock and load in memory as electron/zz-secret-part.js
  core.install(['zz-secret-part']);
  const stub = require('../electron/zz-secret-part'); // resolved by the hook: the file does not exist
  assert.throws(() => stub.answer(1), (e) => e.code === 'PROTECTED_CORE_MISSING');
  const r = core.unlockInstalled({ installed: setup.installedCore(), did: DID, unwrap: keys.unwrap, keys: [signer.publicKey] });
  assert.equal(r.ok, true, r.errors.join());
  assert.equal(stub.answer(20), 41, 'a stand-in taken before the unlock forwards to the real code');
  assert.equal(require('../electron/zz-secret-part').who(), 'zz-secret-part.js');
  assert.equal(core.ready(), true);
  // signed requests were used for the manifest and the grant
  assert.ok(server.calls.includes('GET /api/app/packages/manifest'));
  assert.ok(server.calls.includes('POST /api/app/packages/grant'));
  core._reset();
});

test('a stolen package and grant do not unlock on another computer', async () => {
  core._reset();
  const fx = fixture();
  const keys = fakeKeys();
  const setup = setupFor(fx, fakeServer(fx.dir), keys);
  assert.equal((await setup.start()).phase, 'done');
  const thief = fakeKeys();
  const r = core.unlockInstalled({ installed: setup.installedCore(), did: DID, unwrap: thief.unwrap, keys: [signer.publicKey] });
  assert.equal(r.ok, false);
  assert.match(r.errors[0], /cannot unlock/);
  const r2 = core.unlockInstalled({ installed: setup.installedCore(), did: 'other-device-9', unwrap: keys.unwrap, keys: [signer.publicKey] });
  assert.match(r2.errors[0], /another computer/);
  // one changed byte in the installed package: refused
  const f = setup.installedCore()[0].file;
  const b = fs.readFileSync(f); b[b.length - 2] ^= 1; fs.writeFileSync(f, b);
  const r3 = core.unlockInstalled({ installed: setup.installedCore(), did: DID, unwrap: keys.unwrap, keys: [signer.publicKey] });
  assert.equal(r3.ok, false);
  assert.equal(core.ready(), false);
});

test('a download that fails its hash is never used; the installed version stays; retry fixes it', async () => {
  const fx = fixture();
  const server = fakeServer(fx.dir);
  const setup = setupFor(fx, server, fakeKeys());
  assert.equal((await setup.start()).phase, 'done');
  fs.writeFileSync(path.join(fx.rt, 'bin', 'npm'), '#!/bin/sh\n', { mode: 0o755 }); // the runtime changed
  fx.build('1.0.1', 6);
  server.seq = 6;
  server.corrupt = 'node-1.0.1.zip';
  const st = await setup.start();
  assert.equal(st.phase, 'error');
  assert.equal(st.code, 'bad_hash');
  assert.equal(setup.currentDir('runtime', 'node'), path.join(fx.root, 'runtime', 'node', '1.0.0'), 'previous version still in use');
  assert.equal(setup.readState().seq, 5, 'the new manifest is not recorded until everything passed');
  server.corrupt = null;
  server.calls.length = 0;
  const ok = await setup.start();
  assert.equal(ok.phase, 'done', ok.error);
  assert.equal(setup.currentDir('runtime', 'node'), path.join(fx.root, 'runtime', 'node', '1.0.1'));
  // 79f: only changed packages download (the core changed version too, so both); a third run downloads nothing
  server.calls.length = 0;
  assert.equal((await setup.start()).phase, 'done');
  assert.ok(!server.calls.some((c) => c.includes('/files/')), 'nothing downloaded when nothing changed');
});

test('an interrupted download resumes from where it stopped', async () => {
  const fx = fixture();
  const server = fakeServer(fx.dir);
  server.cut = 'node-1.0.0.zip';
  const setup = setupFor(fx, server, fakeKeys());
  const first = await setup.start();
  assert.equal(first.phase, 'error');
  assert.equal(first.code, 'offline');
  assert.ok(fs.existsSync(path.join(fx.root, '.downloads')));
  const second = await setup.start();
  assert.equal(second.phase, 'done', second.error);
});

test('offline: a clear message, nothing installed is touched; a rolled-back manifest is refused', async () => {
  const fx = fixture();
  const server = fakeServer(fx.dir);
  const setup = setupFor(fx, server, fakeKeys());
  server.offline = true;
  const st = await setup.start();
  assert.equal(st.code, 'offline');
  assert.match(st.error, /Can't reach akroncode.dev/);
  server.offline = false;
  assert.equal((await setup.start()).phase, 'done');
  server.seq = 4;
  const old = await setup.start();
  assert.equal(old.phase, 'error');
  assert.match(old.error, /older/);
});

test('signed out: nothing is asked of the server', async () => {
  const fx = fixture();
  const server = fakeServer(fx.dir);
  const setup = setupFor(fx, server, fakeKeys(), { getToken: () => '' });
  const st = await setup.start();
  assert.equal(st.code, 'signed-out');
  assert.equal(server.calls.length, 0);
});

test('default settings: downloaded and checked like the rest, they fill only what the user has not set', async () => {
  const fx = fixture();
  const defaultsFile = path.join(fx.tmp, 'defaults.json');
  fs.writeFileSync(defaultsFile, JSON.stringify({ format: 'akron-defaults-v1', files: {
    'settings.json': { theme: 'emerald-carbon', autoRouting: true, swarm: { maxWorkers: 4, rules: ['review before merge'] } },
    'features.json': { net_managedRouter: true },
    'secrets.json': { nope: 'never written' },
  } }));
  fx.build('1.0.0', 5, defaultsFile);
  // the user already chose a theme and a Swarm size; features.json does not exist yet
  fs.writeFileSync(path.join(fx.tmp, 'settings.json'), JSON.stringify({ theme: 'light', swarm: { maxWorkers: 2 }, provider: { name: 'mine' } }));
  const events = [];
  const server = fakeServer(fx.dir);
  const setup = setupFor(fx, server, fakeKeys(), { onEvent: (e) => events.push(e) });
  const st = await setup.start();
  assert.equal(st.phase, 'done', st.error);
  assert.ok(st.installed.some((p) => p.id === 'akron-defaults' && p.kind === 'defaults'));
  const settings = JSON.parse(fs.readFileSync(path.join(fx.tmp, 'settings.json'), 'utf8'));
  assert.deepEqual(settings, { theme: 'light', swarm: { maxWorkers: 2, rules: ['review before merge'] }, provider: { name: 'mine' }, autoRouting: true });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(fx.tmp, 'features.json'), 'utf8')), { net_managedRouter: true });
  assert.ok(!fs.existsSync(path.join(fx.tmp, 'secrets.json')), 'only the known settings files');
  const ev = events.find((e) => e.type === 'defaults');
  assert.deepEqual(ev.applied.sort(), ['features.json', 'settings.json']);
  // the user changes a setting later; a rerun with nothing new changes nothing
  fs.writeFileSync(path.join(fx.tmp, 'settings.json'), JSON.stringify({ ...settings, autoRouting: false }));
  assert.equal((await setup.start()).phase, 'done');
  assert.equal(JSON.parse(fs.readFileSync(path.join(fx.tmp, 'settings.json'), 'utf8')).autoRouting, false);
});

test('default settings: a changed file fails its hash and is never applied', async () => {
  const fx = fixture();
  const defaultsFile = path.join(fx.tmp, 'defaults.json');
  fs.writeFileSync(defaultsFile, JSON.stringify({ format: 'akron-defaults-v1', files: { 'settings.json': { theme: 'emerald-carbon' } } }));
  fx.build('1.0.0', 5, defaultsFile);
  const server = fakeServer(fx.dir);
  server.corrupt = 'akron-defaults-1.0.0.json';
  const st = await setupFor(fx, server, fakeKeys()).start();
  assert.equal(st.phase, 'error');
  assert.equal(st.code, 'bad_hash');
  assert.ok(!fs.existsSync(path.join(fx.tmp, 'settings.json')), 'nothing applied');
});

test('applyDefaultsPackage: unreadable settings are left alone; only defaults documents are accepted', () => {
  const { applyDefaultsPackage, applyDefaults } = require('../electron/light-defaults');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-defaults-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), '{ not json');
  const r = applyDefaultsPackage(dir, { format: 'akron-defaults-v1', files: { 'settings.json': { a: 1 }, 'orchestrator.json': { b: 2 } } });
  assert.deepEqual(r.applied, ['orchestrator.json']);
  assert.equal(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'), '{ not json');
  assert.throws(() => applyDefaultsPackage(dir, { files: {} }), /not an Akron defaults package/);
  const polluted = applyDefaults({}, JSON.parse('{"__proto__": {"x": 1}, "ok": 1}'));
  assert.equal(({}).x, undefined);
  assert.equal(polluted.ok, 1);
});
