'use strict';
require('./helpers/seal-home');
// Re-hunt, 12 Dec 2026: reinstall swap keeps the old CLI on failure, final-URL allowlist, ad-hoc signatures refused,
// MD5 is integrity not authenticity, mac swap script restores + reopens the old app and cleans its copy folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');

const rt = require('../electron/runtimes');

function tmp(p) { return fs.mkdtempSync(path.join(os.tmpdir(), p)); }
const FAKE_PKG = Buffer.alloc(2048, 7);
function fakeRes(body, url, headers) {
  return {
    ok: true, status: 200, url,
    headers: { get: (k) => (headers || {})[String(k).toLowerCase()] || (String(k).toLowerCase() === 'content-length' ? String(body.length) : '') },
    body: new ReadableStream({ start(c) { c.enqueue(new Uint8Array(body)); c.close(); } }),
    text: async () => body.toString(),
    arrayBuffer: async () => body,
    json: async () => JSON.parse(body.toString()),
  };
}

test('download refuses a redirect that ends on a host outside the allowlist', async () => {
  const hosts = new Set(['storage.googleapis.com']);
  const mk = (finalUrl) => rt.createRuntimes({
    userDir: tmp('akron-rt-'), platform: 'linux', arch: 'x64', allowHosts: hosts, minArtifact: 10,
    fetchImpl: async () => fakeRes(FAKE_PKG, finalUrl),
  });
  // the redirect landed on evil.example: refused by the text() path used for sidecars
  assert.throws(() => rt.assertFinalUrl({ url: 'https://evil.example/x' }, { hosts }), /not allowlisted/);
  assert.doesNotThrow(() => rt.assertFinalUrl({ url: 'https://storage.googleapis.com/x' }, { hosts }));
  assert.doesNotThrow(() => rt.assertFinalUrl({}, { hosts }));
  assert.ok(mk('https://storage.googleapis.com/a'));
});

test('install fails when the final URL is off the allowlist', async () => {
  const root = tmp('akron-rt-');
  const r = rt.createRuntimes({
    userDir: root, platform: 'linux', arch: 'x64', minArtifact: 10,
    allowHosts: new Set(['registry.npmjs.org']),
    fetchImpl: async (u) => {
      if (/latest$/.test(u)) return fakeRes(Buffer.from(JSON.stringify({ version: '1.2.3', dist: { tarball: 'https://registry.npmjs.org/x.tgz', integrity: '' } })), u);
      return fakeRes(FAKE_PKG, 'https://evil.example/x.tgz');
    },
  });
  await assert.rejects(() => r.install('gemini-cli', '1.2.3'), /not allowlisted/);
});

test('ad-hoc macOS signature is refused; team id must match when expected', async () => {
  const mkRun = (dv) => async (file, args) => {
    if (args[0] === '--verify') return { ok: true, code: 0, out: '', err: '' };
    return { ok: true, code: 0, out: '', err: dv };
  };
  const adhoc = await rt.verifyOsSignature(mkRun('Executable=/x\nSignature=adhoc\nTeamIdentifier=not set\n'), 'darwin', '/x', {});
  assert.equal(adhoc.ok, false);
  assert.match(adhoc.reason, /ad-hoc/);
  const real = await rt.verifyOsSignature(mkRun('Authority=Developer ID Application: X (ABCDE12345)\nTeamIdentifier=ABCDE12345\n'), 'darwin', '/x', {});
  assert.equal(real.ok, true);
  const wrongTeam = await rt.verifyOsSignature(mkRun('TeamIdentifier=ZZZZZ99999\n'), 'darwin', '/x', { teamId: 'ABCDE12345' });
  assert.equal(wrongTeam.ok, false);
  const rightTeam = await rt.verifyOsSignature(mkRun('TeamIdentifier=ABCDE12345\n'), 'darwin', '/x', { teamId: 'ABCDE12345' });
  assert.equal(rightTeam.ok, true);
  const unsigned = await rt.verifyOsSignature(async () => ({ ok: false, code: 1, out: '', err: 'not signed' }), 'darwin', '/x', {});
  assert.equal(unsigned.ok, false);
});

test('Windows signer subject is checked when a publisher is expected', async () => {
  const ps = (out) => async () => ({ ok: true, code: 0, out, err: '' });
  assert.equal((await rt.verifyOsSignature(ps('INVALID\n'), 'win32', 'C:\\a.exe', {})).ok, false);
  assert.equal((await rt.verifyOsSignature(ps('VALID|CN=Vendor Inc, O=Vendor Inc\n'), 'win32', 'C:\\a.exe', {})).ok, true);
  assert.equal((await rt.verifyOsSignature(ps('VALID|CN=Someone Else\n'), 'win32', 'C:\\a.exe', { publisher: 'Vendor Inc' })).ok, false);
});

test('a download that only has a server MD5 (no sha) and an ad-hoc binary is refused', async () => {
  const crypto = require('node:crypto');
  const md5 = crypto.createHash('md5').update(FAKE_PKG).digest('base64');
  const root = tmp('akron-rt-');
  const base = 'https://x.ai/cli';
  const r = rt.createRuntimes({
    userDir: root, platform: 'darwin', arch: 'arm64', minArtifact: 10,
    grokPointers: [base + '/stable'],
    run: async (file, args) => {
      if (file === 'codesign' && args[0] === '--verify') return { ok: true, code: 0, out: '', err: '' };
      if (file === 'codesign') return { ok: true, code: 0, out: '', err: 'Signature=adhoc\n' };
      throw new Error('binary must not run: ' + file);
    },
    fetchImpl: async (u) => {
      if (/stable$/.test(u)) return fakeRes(Buffer.from('1.0.1\n'), u);
      if (/\.sha256$/.test(u)) return { ok: false, status: 404, url: u, headers: { get: () => '' }, text: async () => '' };
      return fakeRes(FAKE_PKG, u, { 'x-goog-hash': 'md5=' + md5 });
    },
  });
  await assert.rejects(() => r.install('grok', '1.0.1'), /refusing to execute unverified/);
});

test('reinstall: when the move fails the old version and the current link are restored', async () => {
  const fsp = require('node:fs/promises');
  const root = tmp('akron-rt-');
  const id = 'gemini-cli';
  const vdir = path.join(root, 'runtimes', id);
  const old = path.join(vdir, '1.2.3');
  fs.mkdirSync(path.join(old, 'bin'), { recursive: true });
  fs.writeFileSync(path.join(old, 'bin', 'gemini'), '#!/bin/sh\necho 1.2.3\n', { mode: 0o755 });
  fs.writeFileSync(path.join(old, 'VERSION'), '1.2.3\n');
  fs.symlinkSync('1.2.3', path.join(vdir, 'current'));
  const r = rt.createRuntimes({
    userDir: root, platform: 'linux', arch: 'x64', minArtifact: 10,
    allowHosts: new Set(['registry.npmjs.org']),
    run: async () => ({ ok: true, code: 0, out: '1.2.3\n', err: '' }),
    fetchImpl: async (u) => {
      if (/latest$/.test(u)) return fakeRes(Buffer.from(JSON.stringify({ version: '1.2.3', dist: { tarball: 'https://registry.npmjs.org/x.tgz', integrity: '' } })), u);
      return fakeRes(FAKE_PKG, u);
    },
  });
  // make the new move fail: unpack/stage is faked by failing rename of the stage folder
  const realRename = fsp.rename; const realCp = fsp.cp;
  fsp.rename = async (a, b) => { if (/[\\/]stage$/.test(a)) { const e = new Error('EPERM'); e.code = 'EPERM'; throw e; } return realRename(a, b); };
  fsp.cp = async () => { throw new Error('copy failed'); };
  try {
    await assert.rejects(() => r.install('gemini-cli', '1.2.3', { force: true }));
  } finally { fsp.rename = realRename; fsp.cp = realCp; }
  assert.ok(fs.existsSync(path.join(old, 'bin', 'gemini')), 'old CLI folder is back');
  assert.equal(fs.readFileSync(path.join(old, 'VERSION'), 'utf8'), '1.2.3\n');
  assert.equal(fs.readdirSync(vdir).filter((n) => /\.old-/.test(n)).length, 0, 'no .old left behind');
  assert.ok(fs.existsSync(path.join(vdir, 'current')), 'current still points at a live folder');
});

// ---- updater

function loadUpdaterWithSpawnSpy() {
  const real = cp.spawn; const calls = [];
  cp.spawn = (...a) => { calls.push(a); return { unref() {} }; };
  const p = require.resolve('../electron/updater');
  delete require.cache[p];
  const up = require('../electron/updater');
  return { up, calls, restore() { cp.spawn = real; delete require.cache[p]; } };
}

test('mac swap script has the EXIT trap, empty-source error and copy-folder cleanup', () => {
  const dir = tmp('akron-upd-test-');
  const zip = path.join(dir, 'Akron.zip'); fs.writeFileSync(zip, 'not a zip');
  const app = path.join(dir, 'Akron Code.app'); fs.mkdirSync(app);
  const sha = require('node:crypto').createHash('sha256').update('not a zip').digest('hex');
  const { up, calls, restore } = loadUpdaterWithSpawnSpy();
  try {
    const r = up.applyUpdate(zip, { platform: 'darwin', appBundlePath: app, expectSha256: sha });
    assert.equal(r.strategy, 'mac-zip-swap');
    const [bin, args] = calls[0];
    assert.equal(bin, '/bin/zsh');
    const sh = args[1];
    assert.match(sh, /trap finish EXIT/);
    assert.match(sh, /open "\$T_APP"/);
    assert.match(sh, /if \[ -z "\$APP_SRC" \]; then exit 1; fi/);
    assert.match(sh, /T_COPY="\$4"/);
    assert.match(sh, /rm -rf "\$T_COPY"/);
    assert.ok(args[6] && /akron-upd-/.test(args[6]), 'copy folder passed as $4');
    assert.equal(args[6], path.dirname(path.join(args[6], 'x')));
    fs.rmSync(args[6], { recursive: true, force: true });
  } finally { restore(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mac swap script run for real (fake open): bad zip reopens the old app and removes the copy folder', { skip: process.platform !== 'darwin' }, () => {
  const dir = tmp('akron-upd-test-');
  const zip = path.join(dir, 'Akron.zip'); fs.writeFileSync(zip, 'not a zip');
  const app = path.join(dir, 'Akron Code.app'); fs.mkdirSync(path.join(app, 'Contents'), { recursive: true });
  fs.writeFileSync(path.join(app, 'Contents', 'marker'), 'old');
  const sha = require('node:crypto').createHash('sha256').update('not a zip').digest('hex');
  const { up, calls, restore } = loadUpdaterWithSpawnSpy();
  let args;
  try {
    up.applyUpdate(zip, { platform: 'darwin', appBundlePath: app, expectSha256: sha });
    args = calls[0][1];
  } finally { restore(); }
  const bindir = path.join(dir, 'fakebin'); fs.mkdirSync(bindir);
  const log = path.join(dir, 'open.log');
  fs.writeFileSync(path.join(bindir, 'open'), '#!/bin/sh\necho "$@" >> "' + log + '"\n', { mode: 0o755 });
  const res = cp.spawnSync('/bin/zsh', ['-c', args[1], ...args.slice(2, 7), '2147483646'], { env: { ...process.env, PATH: bindir + ':' + process.env.PATH } });
  assert.notEqual(res.status, 0);
  assert.match(fs.readFileSync(log, 'utf8'), /Akron Code\.app/);
  assert.equal(fs.readFileSync(path.join(app, 'Contents', 'marker'), 'utf8'), 'old');
  assert.equal(fs.existsSync(args[6]), false, 'copy folder removed');
  fs.rmSync(dir, { recursive: true, force: true });
});

test('cleanStaleUpdateCopies removes only akron-upd-* folders older than a day', () => {
  const up = require('../electron/updater');
  const d = tmp('akron-clean-');
  const oldDir = path.join(d, 'akron-upd-aaa'); const newDir = path.join(d, 'akron-upd-bbb'); const other = path.join(d, 'keep-me');
  for (const p of [oldDir, newDir, other]) fs.mkdirSync(p);
  const past = new Date(Date.now() - 3 * 24 * 3600 * 1000);
  fs.utimesSync(oldDir, past, past); fs.utimesSync(other, past, past);
  assert.equal(up.cleanStaleUpdateCopies({ dir: d }), 1);
  assert.equal(fs.existsSync(oldDir), false);
  assert.equal(fs.existsSync(newDir), true);
  assert.equal(fs.existsSync(other), true);
  fs.rmSync(d, { recursive: true, force: true });
});

test('Grok: macOS needs the X.AI team signature; elsewhere only xAI\'s own bucket over HTTPS counts', () => {
  const rt = require('../electron/runtimes');
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'electron', 'runtimes.js'), 'utf8');
  assert.match(src, /expectedTeamId: '5Y6N3AJ54S'/);
  assert.match(src, /vendorOrigins: \['https:\/\/storage\.googleapis\.com\/grok-build-public-artifacts\/', 'https:\/\/x\.ai\/cli\/'\]/);
  assert.match(src, /platform !== 'darwin' && Array\.isArray\(d\.vendorOrigins\) && got && got\.gcsMd5Verified/);
  assert.match(src, /finalUrl: String\(res\.url \|\| u\.href\)/);
  assert.ok(rt);
});
