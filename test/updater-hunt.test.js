'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt round, 12 Dec 2026: updater write errors hung the download; a failed app copy left no app;
// `akron update --apply` skipped the version checks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const updater = require('../electron/updater');

test('a write error ends the download with an error instead of hanging', async () => {
  const crypto = require('node:crypto');
  const destDir = fs.mkdtempSync(path.join(os.tmpdir(), 'upd-'));
  const name = 'AkronCode-9.9.9-arm64.zip';
  const chunk = new Uint8Array(4 * 1024 * 1024).fill(7);
  const whole = Buffer.concat(Array.from({ length: 6 }, () => Buffer.from(chunk)));
  const sums = `${crypto.createHash('sha256').update(whole).digest('hex')}  ${name}\n`;
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const sig = crypto.sign(null, Buffer.from(sums), privateKey).toString('base64');
  let reads = 0;
  const body = { getReader: () => ({ read: async () => {
    if (reads === 1) { // break the target after the first chunk: the part file becomes unwritable
      for (const f of fs.readdirSync(destDir)) if (f.endsWith('.part')) { try { fs.chmodSync(path.join(destDir, f), 0o400); } catch (_) {} }
    }
    return reads++ < 6 ? { done: false, value: chunk } : { done: true };
  }, cancel: async () => {}, releaseLock() {} }) };
  const resp = (txt) => ({ ok: true, status: 200, text: async () => txt, arrayBuffer: async () => Buffer.from(txt), headers: { get: () => null } });
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.endsWith('.sig')) return resp(sig);
    if (u.endsWith('SHA256SUMS.txt')) return resp(sums);
    return { ok: true, status: 200, body, headers: { get: () => null } };
  };
  // Simulate the stream failing (EACCES/ENOSPC) by making every write error out.
  const realCreate = fs.createWriteStream;
  fs.createWriteStream = (p, o) => {
    const ws = realCreate(p, o);
    const realWrite = ws.write.bind(ws);
    ws.write = (b) => { process.nextTick(() => ws.destroy(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }))); realWrite(b); return false; };
    return ws;
  };
  try {
    const r = await Promise.race([
      updater.downloadAndVerifyUpdate({ asset: { name, downloadUrl: 'https://akroncode.dev/u/' + name, size: whole.length }, sumsUrl: 'https://akroncode.dev/u/SHA256SUMS.txt', destDir, fetchImpl, delta: false, releasePublicKeyPem: publicKey.export({ type: 'spki', format: 'pem' }), idleTimeoutMs: 60000 }),
      new Promise((res) => setTimeout(() => res('HUNG'), 6000)),
    ]);
    assert.notEqual(r, 'HUNG');
    assert.equal(r.ok, false);
    assert.match(r.error, /ENOSPC|save the update/);
  } finally { fs.createWriteStream = realCreate; }
});

test('the macOS swap restores the old app when the copy fails; the CLI passes the version checks', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'updater.js'), 'utf8');
  assert.match(src, /if \[ -d "\$T_APP\.bak" \]; then rm -rf "\$T_APP" \|\| true; mv "\$T_APP\.bak" "\$T_APP"[\s\S]*trap finish EXIT/);
  const cli = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli', 'index.js'), 'utf8');
  assert.match(cli, /currentVersion: pkg\.version, expectVersion: checkRes\.latestVersion/);
  assert.match(cli, /applyUpdate\(dl\.path, \{ expectSha256: dl\.sha256, getRunning: updater\.countRunningWork, force: args\.includes\('--force'\) \}\)/);
});
