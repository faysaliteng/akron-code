'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Item 46v: signed releases. The updater trusts only a checksum list signed with the release key, the main
// process owns the update (the renderer cannot choose the file, its hash, the folder or what gets applied), and
// the publish script signs every release before upload.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const updater = require('../electron/updater');
const { RELEASE_PUBLIC_KEY_PEM } = require('../electron/release-key');

const ROOT = path.join(__dirname, '..');

test('the embedded release key is a valid Ed25519 public key', () => {
  const k = crypto.createPublicKey(RELEASE_PUBLIC_KEY_PEM);
  assert.equal(k.asymmetricKeyType, 'ed25519');
});

test('verifyReleaseSignature accepts only the matching key and exact text', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const text = 'abc  AkronCode-1.7.45-arm64.dmg\n';
  const sig = crypto.sign(null, Buffer.from(text), privateKey).toString('base64');
  assert.equal(updater.verifyReleaseSignature(text, sig, pem), true);
  assert.equal(updater.verifyReleaseSignature(text + ' ', sig, pem), false);
  assert.equal(updater.verifyReleaseSignature(text, sig), false, 'the real release key rejects a test signature');
  assert.equal(updater.verifyReleaseSignature(text, 'not-base64!!', pem), false);
  assert.equal(updater.verifyReleaseSignature(text, '', pem), false);
});

test('the main process owns check, download and apply', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  const dl = src.slice(src.indexOf("ipcMain.handle('autobot:updateDownload'"), src.indexOf("ipcMain.handle('autobot:updateApply'"));
  assert.doesNotMatch(dl, /\.\.\.\(opts/, 'renderer options are not spread into the download');
  assert.match(dl, /asset: chk\.asset,\s*sumsUrl: chk\.sumsUrl,/);
  assert.match(src, /stagedPath !== lastVerifiedUpdatePath/);
  const chk = src.slice(src.indexOf("ipcMain.handle('autobot:updateCheck'"), src.indexOf("ipcMain.handle('autobot:updateDownload'"));
  assert.doesNotMatch(chk, /\.\.\.\(opts/, 'the renderer cannot point the check at another feed');
});

test('the publish script signs the checksum list and uploads the signature', { skip: privatePart('scripts/release/publish-from-runner.sh') }, () => {
  const sh = fs.readFileSync(path.join(ROOT, 'scripts', 'release', 'publish-from-runner.sh'), 'utf8');
  assert.match(sh, /release-signing-ed25519\.pem/);
  assert.match(sh, /c\.sign\(null, sums, key\)/);
  assert.match(sh, /SHA256SUMS\.txt\.sig release\.json \)/);
  assert.ok(sh.indexOf('checksum list signed') < sh.indexOf(' -cf - "${files[@]}"'), 'signed before the upload');
  assert.match(sh, /COPYFILE_DISABLE=1 tar .*--no-mac-metadata --no-xattrs|tarflags=\(--no-mac-metadata --no-xattrs\)/, 'no macOS ._ metadata in the release tar');
});

test('the local signing key (when present on this Mac) matches the embedded public key', (t) => {
  const pubFile = path.join(require('os').homedir(), '.config', 'akron-release', 'release-signing-ed25519.pub.pem');
  if (!fs.existsSync(pubFile)) return t.skip('no release key on this machine (CI)');
  const a = crypto.createPublicKey(fs.readFileSync(pubFile)).export({ type: 'spki', format: 'der' });
  const b = crypto.createPublicKey(RELEASE_PUBLIC_KEY_PEM).export({ type: 'spki', format: 'der' });
  assert.ok(a.equals(b));
});

test('the updates panel names akroncode.dev and signed versions, and shows notes only for an update', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const root = path.join(__dirname, '..');
  const sec = fs.readFileSync(path.join(root, 'src', 'components', 'settings', 'SettingsSections.jsx'), 'utf8');
  assert.match(sec, /<h3>App Updates<\/h3>/);
  assert.match(sec, /Checks akroncode\.dev and installs only versions signed by Akron Logic/);
  assert.match(sec, /\{upd && upd\.updateAvailable && upd\.releaseNotes && \(/);
  const ext = fs.readFileSync(path.join(root, 'src', 'components', 'settings', 'ExtendedSettingsPanels.jsx'), 'utf8');
  assert.match(ext, /Automatically check for updates every 4 hours/);
  for (const f of ['SettingsSections.jsx', 'ExtendedSettingsPanels.jsx']) {
    assert.doesNotMatch(fs.readFileSync(path.join(root, 'src', 'components', 'settings', f), 'utf8'), /GitHub Releases/, f);
  }
  for (const lang of ['ar', 'bn', 'de', 'es', 'fr', 'hi', 'zh-CN']) {
    const cat = JSON.parse(fs.readFileSync(path.join(root, 'src', 'locales', lang + '.json'), 'utf8'));
    for (const k of ['App Updates', 'Automatically check for updates every 4 hours', 'What’s new']) assert.ok(cat[k], `${lang}: ${k}`);
  }
});

test('the release receiver drops macOS ._ files and refuses names that start with a dot', { skip: privatePart('website/deploy/akron-release-receive') }, () => {
  const fs = require('node:fs'); const path = require('node:path');
  const rx = fs.readFileSync(path.join(__dirname, '..', 'website', 'deploy', 'akron-release-receive'), 'utf8');
  assert.match(rx, /rm -f "\$stage"\/\._\*/);
  // a name starts with a letter or digit and ends in a release file type (no dot files, no .html or .svg)
  assert.match(rx, /\^\[A-Za-z0-9\]\[A-Za-z0-9\._\+-\]\*\\\.\(dmg\|zip\|exe\|AppImage/);
  assert.ok(rx.indexOf('rm -f "$stage"/._*') < rx.indexOf('rejected entry'), 'metadata removed before the name check');
});

test('a validly signed but older (or different) build is refused before any download', async () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const body = Buffer.from('old build bytes');
  const sha = crypto.createHash('sha256').update(body).digest('hex');
  const sums = `${sha}  AkronCode-1.7.30-arm64.zip\n`;
  const sig = crypto.sign(null, Buffer.from(sums), privateKey).toString('base64');
  let downloads = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith('.sig')) return new Response(sig);
    if (url.endsWith('SHA256SUMS.txt')) return new Response(sums);
    downloads += 1; return new Response(body);
  };
  const destDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-downgrade-'));
  const asset = { name: 'AkronCode-1.7.30-arm64.zip', downloadUrl: 'https://akroncode.dev/releases/download/v9.9.9/AkronCode-1.7.30-arm64.zip' };
  try {
    // served as "v9.9.9": the signed file says 1.7.30, older than the running 1.7.44
    let r = await updater.downloadAndVerifyUpdate({ asset, sumsUrl: 'https://akroncode.dev/releases/download/v9.9.9/SHA256SUMS.txt', fetchImpl, releasePublicKeyPem: pem, destDir, currentVersion: '1.7.44', expectVersion: '9.9.9' });
    assert.equal(r.ok, false); assert.equal(r.downgrade, true); assert.match(r.error, /not the 9\.9\.9 that was offered/);
    r = await updater.downloadAndVerifyUpdate({ asset, sumsUrl: 'https://akroncode.dev/releases/download/v9.9.9/SHA256SUMS.txt', fetchImpl, releasePublicKeyPem: pem, destDir, currentVersion: '1.7.44', expectVersion: '1.7.30' });
    assert.equal(r.ok, false); assert.match(r.error, /not newer than this app/);
    r = await updater.downloadAndVerifyUpdate({ asset: { ...asset, name: 'update.zip' }, sumsUrl: 'https://akroncode.dev/releases/download/v9.9.9/SHA256SUMS.txt', fetchImpl, releasePublicKeyPem: pem, destDir, currentVersion: '1.7.44' });
    assert.equal(r.ok, false); assert.match(r.error, /does not say which version/);
    assert.equal(downloads, 0, 'nothing was downloaded');
    // the same signed build is fine for an app that is older than it
    r = await updater.downloadAndVerifyUpdate({ asset, sumsUrl: 'https://akroncode.dev/releases/download/v9.9.9/SHA256SUMS.txt', fetchImpl, releasePublicKeyPem: pem, destDir, currentVersion: '1.7.20', expectVersion: '1.7.30' });
    assert.equal(r.ok, true, r.error); assert.equal(r.signed, true);
  } finally { fs.rmSync(destDir, { recursive: true, force: true }); }
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  assert.match(src, /currentVersion: app\.getVersion\(\),\s*expectVersion: chk\.latestVersion,/);
});

test('version order for updates (pre-releases included)', () => {
  for (const [a, b, w] of [['1.7.45', '1.7.44', true], ['1.7.44', '1.7.44', false], ['1.7.43', '1.7.44', false], ['1.8.0', '1.8.0-beta.3', true], ['1.8.0-beta.3', '1.8.0-beta.2', true], ['1.8.0-beta.10', '1.8.0-beta.9', true], ['1.8.0-beta.1', '1.8.0', false], ['1.8.0-rc.1', '1.8.0-beta.9', true]]) {
    assert.equal(updater.isNewerVersion(a, b), w, `${a} > ${b}`);
  }
  assert.equal(updater.versionFromAssetName('AkronCode-1.7.44-win-setup-x64.exe'), '1.7.44');
  assert.equal(updater.versionFromAssetName('AkronCode-1.8.0-beta.3-arm64.dmg'), '1.8.0-beta.3');
  assert.equal(updater.versionFromAssetName('AkronCode-1.7.44-linux-x86_64.AppImage'), '1.7.44');
});

// Audit 4 Dec (Antigravity): pre-release tags, stable channel, update hosts, and the file changing before Install.
test('pre-release tags are read whole, and the stable channel never takes one', async () => {
  assert.equal(updater.versionFromAssetName('AkronCode-1.7.45-dev.1-arm64.zip'), '1.7.45-dev.1');
  assert.equal(updater.versionFromAssetName('AkronCode-1.7.45-1-arm64.zip'), '1.7.45-1');
  assert.equal(updater.versionFromAssetName('AkronCode-1.8.0-rc.2-linux-arm64.tar.gz'), '1.8.0-rc.2');
  assert.equal(updater.versionFromAssetName('AkronCode-1.7.43-win-portable-x64.exe'), '1.7.43');
  assert.equal(updater.versionFromAssetName('AkronCode-1.7.45.dmg'), '1.7.45');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pem = publicKey.export({ type: 'spki', format: 'pem' });
  const body = Buffer.from('test build');
  const name = 'AkronCode-1.7.45-dev.1-arm64.zip';
  const sums = `${crypto.createHash('sha256').update(body).digest('hex')}  ${name}\n`;
  const sig = crypto.sign(null, Buffer.from(sums), privateKey).toString('base64');
  let downloads = 0;
  const fetchImpl = async (url) => (url.endsWith('.sig') ? new Response(sig) : url.endsWith('SHA256SUMS.txt') ? new Response(sums) : (downloads += 1, new Response(body)));
  const destDir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-pre-'));
  const base = 'https://akroncode.dev/releases/download/v1.7.45';
  const asset = { name, downloadUrl: `${base}/${name}` };
  try {
    // passed off as the final 1.7.45: the name says 1.7.45-dev.1
    let r = await updater.downloadAndVerifyUpdate({ asset, sumsUrl: `${base}/SHA256SUMS.txt`, fetchImpl, releasePublicKeyPem: pem, destDir, currentVersion: '1.7.45-rc.1', expectVersion: '1.7.45' });
    assert.equal(r.ok, false); assert.match(r.error, /not the 1\.7\.45 that was offered/);
    // offered as itself to a stable app
    r = await updater.downloadAndVerifyUpdate({ asset, sumsUrl: `${base}/SHA256SUMS.txt`, fetchImpl, releasePublicKeyPem: pem, destDir, currentVersion: '1.7.44', expectVersion: '1.7.45-dev.1' });
    assert.equal(r.ok, false); assert.match(r.error, /test release/);
    // from another host, or plain http
    r = await updater.downloadAndVerifyUpdate({ asset: { ...asset, downloadUrl: `https://evil.example/${name}` }, sumsUrl: `${base}/SHA256SUMS.txt`, fetchImpl, releasePublicKeyPem: pem, destDir, currentVersion: '1.7.44', expectVersion: '1.7.45-dev.1', channel: 'prerelease' });
    assert.match(r.error, /akroncode\.dev over HTTPS/);
    r = await updater.downloadAndVerifyUpdate({ asset, sumsUrl: 'http://akroncode.dev/x/SHA256SUMS.txt', fetchImpl, releasePublicKeyPem: pem, destDir, currentVersion: '1.7.44', expectVersion: '1.7.45-dev.1', channel: 'prerelease' });
    assert.match(r.error, /akroncode\.dev over HTTPS/);
    assert.equal(downloads, 0);
    // the pre-release channel may take it
    r = await updater.downloadAndVerifyUpdate({ asset, sumsUrl: `${base}/SHA256SUMS.txt`, fetchImpl, releasePublicKeyPem: pem, destDir, currentVersion: '1.7.44', expectVersion: '1.7.45-dev.1', channel: 'prerelease' });
    assert.equal(r.ok, true, r.error);
  } finally { fs.rmSync(destDir, { recursive: true, force: true }); }
  // the check itself: stable ignores a pre-release, and an rc moves on to its final release
  const feed = (tag, prerelease = false) => async () => new Response(JSON.stringify({ tag_name: tag, prerelease, assets: [] }));
  assert.equal((await updater.checkForUpdates({ currentVersion: '1.7.44', fetchImpl: feed('v1.7.45-dev.1') })).updateAvailable, false);
  assert.equal((await updater.checkForUpdates({ currentVersion: '1.7.44', fetchImpl: feed('v1.7.45', true) })).updateAvailable, false);
  assert.equal((await updater.checkForUpdates({ currentVersion: '1.7.45-rc.1', fetchImpl: feed('v1.7.45') })).updateAvailable, true);
});

test('Install re-checks the file on a private copy and opens only that copy', () => {
  const dir = fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-apply-'));
  try {
    const f = path.join(dir, 'AkronCode-1.7.45-arm64.dmg');
    fs.writeFileSync(f, 'verified bytes');
    const sha = crypto.createHash('sha256').update('verified bytes').digest('hex');
    const ok = updater.stageVerifiedCopy(f, sha);
    assert.equal(ok.ok, true); assert.notEqual(ok.path, f); assert.equal(fs.readFileSync(ok.path, 'utf8'), 'verified bytes');
    assert.equal(fs.statSync(ok.dir).mode & 0o777, 0o700);
    fs.rmSync(ok.dir, { recursive: true, force: true });
    fs.writeFileSync(f, 'swapped after the download');
    const bad = updater.applyUpdate(f, { expectSha256: sha, platform: 'linux' });
    assert.equal(bad.ok, false); assert.match(bad.error, /changed after it was verified/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'updater.js'), 'utf8');
  assert.match(src, /spawn\('\/bin\/zsh', \['-c', sh, 'akron-update', tmpExtract, stagedPath, targetApp, copyDir, \.\.\.\(opts\.pid \? \[String\(opts\.pid\)\] : ownPids\(\)\)\]/);
  assert.doesNotMatch(src, /ditto -x -k "\$\{stagedPath\}"/, 'no path is pasted into the shell text');
  const ipc = fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-features-2.js'), 'utf8');
  assert.match(ipc, /expectSha256: sha,/);
  assert.match(ipc, /lastVerifiedUpdatePath = ''; lastVerifiedUpdateSha = ''; lastVerifiedUpdateVersion = '';\s*return updater\.applyUpdate/);
  // agent tools cannot write into the folder where downloads wait
  const sandbox = require('../electron/sandbox');
  const home = process.env.AUTOBOT_HOME || path.join(require('os').homedir(), '.autobot');
  const w = sandbox.isWriteAllowed(path.join(home, 'updates', 'AkronCode-9.9.9-arm64.zip'));
  assert.equal(w && w.allowed, false);
});
