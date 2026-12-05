'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const updater = require('../electron/updater');
const depManager = require('../electron/dep-manager');

async function testDependencyHealth() {
  const st = depManager.getDependenciesStatus();
  assert(st.ok && Array.isArray(st.bundled) && st.bundled.length >= 6);
  const monaco = st.bundled.find((b) => b.id === 'monaco');
  const xterm = st.bundled.find((b) => b.id === 'xterm');
  const rg = st.bundled.find((b) => b.id === 'ripgrep');
  const ssh = st.bundled.find((b) => b.id === 'ssh2');
  assert(monaco && monaco.ok, 'monaco-editor must be resolvable');
  assert(xterm && xterm.ok, 'xterm + search/web-links/serialize addons must be resolvable');
  assert(rg && rg.ok, '@vscode/ripgrep binary must resolve');
  assert(ssh && ssh.ok, 'ssh2 must be resolvable');
  assert(Array.isArray(st.lspServers) && st.lspServers.length >= 3);
  console.log(`✓ 3.1 Built-in deps (${st.healthyCount}/${st.totalBundled} healthy) + LSP probe`);
}

async function testSemverAndAssetSelection() {
  assert.strictEqual(updater.compareSemver('1.1.0', '1.0.0'), 1);
  assert.strictEqual(updater.compareSemver('v1.0.0', '1.0.0'), 0);
  assert.strictEqual(updater.compareSemver('1.0.0', '1.0.1'), -1);

  const assets = [
    { name: 'AkronCode-1.1.0-arm64.dmg', size: 100, browser_download_url: 'https://example/mac.dmg' },
    { name: 'AkronCode-1.1.0-win-setup-x64.exe', size: 120, browser_download_url: 'https://example/win-x64.exe' },
    { name: 'AkronCode-1.1.0-win-setup-arm64.exe', size: 120, browser_download_url: 'https://example/win-arm64.exe' },
    { name: 'AkronCode-1.1.0-win-portable-x64.exe', size: 120, browser_download_url: 'https://example/win-portable.exe' },
    { name: 'SHA256SUMS.txt', size: 20, browser_download_url: 'https://example/SHA256SUMS.txt' },
  ];
  const macPick = updater.selectAssetForPlatform(assets, 'darwin', 'arm64');
  assert.strictEqual(macPick.installer.name, 'AkronCode-1.1.0-arm64.dmg');
  assert.strictEqual(macPick.sumsAsset.name, 'SHA256SUMS.txt');

  const winX64 = updater.selectAssetForPlatform(assets, 'win32', 'x64');
  assert.strictEqual(winX64.installer.name, 'AkronCode-1.1.0-win-setup-x64.exe');

  const winArm = updater.selectAssetForPlatform(assets, 'win32', 'arm64');
  assert.strictEqual(winArm.installer.name, 'AkronCode-1.1.0-win-setup-arm64.exe');
  console.log('✓ 3.2 Semver comparison & platform/arch asset matching');
}

async function testUpdaterDownloadAndChecksumVerification() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-upd-'));
  const goodPayload = Buffer.from('AKRON_MOCK_DMG_BINARY_PAYLOAD_V1.2.0');
  const goodHash = crypto.createHash('sha256').update(goodPayload).digest('hex');
  const badPayload = Buffer.from('TAMPERED_MALICIOUS_PAYLOAD');

  let serveTampered = false;
  let sigMode = 'good'; // 46v: good | missing | wrong-key | sums-changed
  const testKeys = crypto.generateKeyPairSync('ed25519');
  const otherKeys = crypto.generateKeyPairSync('ed25519');
  const sumsText = () => `${goodHash}  AkronCode-1.2.0-arm64.dmg\n`;
  const pub = testKeys.publicKey.export({ type: 'spki', format: 'pem' });
  let baseUrl = '';
  const srv = http.createServer((req, res) => {
    if (req.url === '/release') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        tag_name: 'v1.2.0',
        body: '## Highlights\n- Built-in Inspect Element Mode',
        html_url: 'https://github.com/akronlogic-labs/akron-code/releases/tag/v1.2.0',
        published_at: '2026-11-26T20:00:00Z',
        assets: [
          { name: 'AkronCode-1.2.0-arm64.dmg', size: goodPayload.length, browser_download_url: `${baseUrl}/asset.dmg` },
          { name: 'SHA256SUMS.txt', size: 90, browser_download_url: `${baseUrl}/SHA256SUMS.txt` },
        ],
      }));
      return;
    }
    if (req.url === '/SHA256SUMS.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(sigMode === 'sums-changed' ? `${crypto.createHash('sha256').update(badPayload).digest('hex')}  AkronCode-1.2.0-arm64.dmg\n` : sumsText());
      return;
    }
    if (req.url === '/SHA256SUMS.txt.sig') {
      if (sigMode === 'missing') { res.writeHead(404); res.end(); return; }
      const key = sigMode === 'wrong-key' ? otherKeys.privateKey : testKeys.privateKey;
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end(crypto.sign(null, Buffer.from(sumsText()), key).toString('base64') + '\n');
      return;
    }
    if (req.url === '/asset.dmg') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end(serveTampered ? badPayload : goodPayload);
      return;
    }
    res.writeHead(404);
    res.end();
  });

  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${srv.address().port}`;
  try {
    const chk = await updater.checkForUpdates({
      currentVersion: '1.0.0',
      platform: 'darwin',
      arch: 'arm64',
      feedUrl: `${baseUrl}/release`,
    });
    assert(chk.ok && chk.updateAvailable && chk.latestVersion === '1.2.0');
    assert.strictEqual(chk.asset.name, 'AkronCode-1.2.0-arm64.dmg');

    // 1. Valid checksum passes & writes final verified file
    const dlOk = await updater.downloadAndVerifyUpdate({ allowedOrigins: [baseUrl],
      asset: chk.asset,
      sumsUrl: chk.sumsUrl,
      destDir: tmpDir,
      releasePublicKeyPem: pub,
    });
    assert(dlOk.ok && dlOk.verified && dlOk.signed && dlOk.sha256 === goodHash, dlOk.error);
    assert(fs.existsSync(dlOk.path));

    // 2. Tampered bytes fail closed & remove .part file
    serveTampered = true;
    const dlDirBad = path.join(tmpDir, 'bad');
    const dlBad = await updater.downloadAndVerifyUpdate({ allowedOrigins: [baseUrl],
      asset: chk.asset,
      sumsUrl: chk.sumsUrl,
      destDir: dlDirBad,
      releasePublicKeyPem: pub,
    });
    assert(!dlBad.ok && /SHA-256 verification failed/.test(dlBad.error));
    assert(!fs.existsSync(path.join(dlDirBad, 'AkronCode-1.2.0-arm64.dmg.part')));

    // 3. 46v: a server that serves a tampered build WITH a matching checksum list still fails, because the list is
    //    not signed by the release key; so do a missing signature, a signature by another key, the real key
    //    (embedded) against a test-signed list, and no checksum list at all.
    for (const mode of ['missing', 'wrong-key', 'sums-changed']) {
      sigMode = mode;
      const d = path.join(tmpDir, 'sig-' + mode);
      const r = await updater.downloadAndVerifyUpdate({ allowedOrigins: [baseUrl], asset: chk.asset, sumsUrl: chk.sumsUrl, destDir: d, releasePublicKeyPem: pub });
      assert(!r.ok && r.unsigned && /not signed by Akron Logic/.test(r.error), mode + ': ' + JSON.stringify(r));
      assert(!fs.existsSync(path.join(d, 'AkronCode-1.2.0-arm64.dmg')), mode + ': nothing written');
    }
    sigMode = 'good';
    const realKey = await updater.downloadAndVerifyUpdate({ allowedOrigins: [baseUrl], asset: chk.asset, sumsUrl: chk.sumsUrl, destDir: path.join(tmpDir, 'real') });
    assert(!realKey.ok && realKey.unsigned, 'the embedded release key does not accept a test-signed list');
    const noSums = await updater.downloadAndVerifyUpdate({ allowedOrigins: [baseUrl], asset: chk.asset, sumsUrl: '', destDir: path.join(tmpDir, 'nosums'), releasePublicKeyPem: pub });
    assert(!noSums.ok && /no checksum list/.test(noSums.error));
    // A caller can no longer slip in its own expected hash.
    const injected = await updater.downloadAndVerifyUpdate({ allowedOrigins: [baseUrl], asset: chk.asset, sumsUrl: '', expectedSha256: goodHash, destDir: path.join(tmpDir, 'inj') });
    assert(!injected.ok, 'expectedSha256 from a caller is ignored');
    console.log('✓ 3.3 Auto-updater check + streaming SHA-256 pass & fail-closed tamper guard');
  } finally {
    srv.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

(async () => {
  await testDependencyHealth();
  await testSemverAndAssetSelection();
  await testUpdaterDownloadAndChecksumVerification();
  console.log('UPDATER_AND_DEPS_ALL_PASS');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
