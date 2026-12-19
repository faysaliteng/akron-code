'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Audit 4 Dec (Antigravity), finding 4: scripts/release/publish-from-runner.sh runs on the Mac that holds the
// release signing key and the server login, and unpacks a zip made by CI. It must refuse links and odd names in
// the zip, unpack into a fresh folder, refuse an installer CI did not list, add the update metadata to the list,
// sign the list, and send only plain files. Run with stub gh/curl/ssh, nothing leaves this computer.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SCRIPT = path.join(ROOT, 'scripts', 'release', 'publish-from-runner.sh');
const darwin = process.platform === 'darwin';

function sandbox(files, { link = false } = {}) {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pub-'));
  const src = path.join(t, 'src'); fs.mkdirSync(src);
  const lines = [];
  for (const [n, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(src, n), body);
    if (/\.(dmg|zip|exe)$/.test(n)) lines.push(`${crypto.createHash('sha256').update(body).digest('hex')}  ${n}`);
  }
  fs.writeFileSync(path.join(src, 'SHA256SUMS.txt'), lines.join('\n') + '\n');
  if (link) fs.symlinkSync('/etc/hosts', path.join(src, 'hosts.yml'));
  const zip = path.join(t, 'bundle.zip');
  spawnSync('zip', ['-qry', zip, '.'], { cwd: src });
  const bin = path.join(t, 'bin'); fs.mkdirSync(bin);
  const size = fs.statSync(zip).size;
  const w = (n, body) => { fs.writeFileSync(path.join(bin, n), '#!/bin/bash\n' + body); fs.chmodSync(path.join(bin, n), 0o755); };
  w('gh', `case "$*" in *"/zip"*) ;; *artifacts/42*) echo ${size} ;; *artifacts*) echo 42 ;; *"auth token"*) echo tok ;; esac\n`);
  w('curl', `for a; do [ "$a" = "%{redirect_url}" ] && { echo https://stub/zip; exit 0; }; done
case "$*" in *api/releases/latest*) echo '{"tag_name":"'"$STUB_TAG"'"}'; exit 0 ;; esac
out=""; prev=""; for a; do [ "$prev" = "-o" ] && out="$a"; prev="$a"; done; cp "${zip}" "$out"\n`);
  w('ssh', `cat > "${t}/sent.tar"; echo "$@" > "${t}/ssh-args"\n`);
  w('sleep', 'exit 0\n');
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const key = path.join(t, 'sign.pem'); fs.writeFileSync(key, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  return { t, bin, key, pub: crypto.createPublicKey(privateKey) };
}
function run(sb, tag = 'v9.9.9') {
  return spawnSync('bash', [SCRIPT, tag, '123'], {
    encoding: 'utf8',
    env: { ...process.env, PATH: `${sb.bin}:${process.env.PATH}`, AKRON_RUNNER_BASE: path.join(sb.t, 'runner'), AKRON_RELEASE_SIGNING_KEY: sb.key, STUB_TAG: tag,
      // 46o: the server login comes from website/deploy/.deploy.env; a stub here, and no real file is read.
      AKRONCODE_DEPLOY_ENV: path.join(sb.t, 'no.deploy.env'), AKRONCODE_HOST: 'root@203.0.113.10', AKRONCODE_KEY: path.join(sb.t, 'k') },
  });
}

test('publish: a good bundle is unpacked fresh, its list covers every file and is signed', { skip: !darwin || privatePart('scripts/release/publish-from-runner.sh') }, () => {
  const sb = sandbox({ 'AkronCode-9.9.9-arm64.dmg': 'dmg', 'AkronCode-9.9.9-arm64.zip': 'zip', 'latest-mac.yml': 'version: 9.9.9\n', 'release.json': '{}' });
  try {
    const r = run(sb);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    const x = path.join(sb.t, 'runner', 'v9.9.9', 'x');
    const sums = fs.readFileSync(path.join(x, 'SHA256SUMS.txt'), 'utf8');
    for (const n of ['AkronCode-9.9.9-arm64.dmg', 'AkronCode-9.9.9-arm64.zip', 'latest-mac.yml', 'release.json']) assert.match(sums, new RegExp(`  ${n.replace(/\./g, '\\.')}\\n`), n);
    const sig = Buffer.from(fs.readFileSync(path.join(x, 'SHA256SUMS.txt.sig'), 'utf8').trim(), 'base64');
    assert.equal(crypto.verify(null, Buffer.from(sums), sb.pub, sig), true);
    const sent = spawnSync('tar', ['-tf', path.join(sb.t, 'sent.tar')], { encoding: 'utf8' }).stdout.split('\n').filter(Boolean).sort();
    assert.deepEqual(sent, ['AkronCode-9.9.9-arm64.dmg', 'AkronCode-9.9.9-arm64.zip', 'SHA256SUMS.txt', 'SHA256SUMS.txt.sig', 'latest-mac.yml', 'release.json']);
    assert.match(fs.readFileSync(path.join(sb.t, 'ssh-args'), 'utf8'), /akron-release-receive 'publish v9\.9\.9'/);
  } finally { fs.rmSync(sb.t, { recursive: true, force: true }); }
});

test('publish: links, unlisted installers and odd tags are refused before anything is signed or sent', { skip: !darwin || privatePart('scripts/release/publish-from-runner.sh') }, () => {
  let sb = sandbox({ 'AkronCode-9.9.9-arm64.dmg': 'dmg', 'latest-mac.yml': 'v', 'release.json': '{}' }, { link: true });
  try {
    const r = run(sb);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /holds links/);
    assert.equal(fs.existsSync(path.join(sb.t, 'sent.tar')), false);
  } finally { fs.rmSync(sb.t, { recursive: true, force: true }); }
  sb = sandbox({ 'AkronCode-9.9.9-arm64.dmg': 'dmg', 'latest-mac.yml': 'v', 'release.json': '{}' });
  try {
    fs.writeFileSync(path.join(sb.t, 'src', 'Extra-1.0.exe'), 'not in the list');
    fs.rmSync(path.join(sb.t, 'bundle.zip'));
    spawnSync('zip', ['-qry', path.join(sb.t, 'bundle.zip'), '.'], { cwd: path.join(sb.t, 'src') });
    // the stub serves the zip it was made with, so rebuild the size it reports
    const size = fs.statSync(path.join(sb.t, 'bundle.zip')).size;
    fs.writeFileSync(path.join(sb.bin, 'gh'), `#!/bin/bash\ncase "$*" in *"/zip"*) ;; *artifacts/42*) echo ${size} ;; *artifacts*) echo 42 ;; *"auth token"*) echo tok ;; esac\n`);
    const r = run(sb);
    assert.notEqual(r.status, 0); assert.match(r.stderr, /Extra-1\.0\.exe is not in CI's checksum list/);
    assert.equal(fs.existsSync(path.join(sb.t, 'sent.tar')), false);
    const bad = run(sb, "v1.0.0'; touch /tmp/x; '");
    assert.equal(bad.status, 2); assert.match(bad.stderr, /bad version/);
  } finally { fs.rmSync(sb.t, { recursive: true, force: true }); }
});

test('receiver: signature, plain files and the signed list are required (source checks; run on Linux)', { skip: privatePart('website/deploy/akron-release-receive') }, () => {
  const src = fs.readFileSync(path.join(ROOT, 'website', 'deploy', 'akron-release-receive'), 'utf8');
  const pem = require('../electron/release-key').RELEASE_PUBLIC_KEY_PEM.trim();
  assert.ok(src.includes(`RELEASE_PUBLIC_KEY_PEM='${pem}'`), 'the pinned key matches electron/release-key.js');
  assert.match(src, /openssl pkeyutl -verify -pubin -inkey "\$vt\/pub\.pem" -rawin -in "\$stage\/SHA256SUMS\.txt" -sigfile/);
  assert.match(src, /! -type f -o -links \+1/);
  assert.match(src, /^cd \/ /m, 'starts in / (runuser leaves it in root\'s home, which find cannot read)');
  assert.match(src, /is not in the signed checksum list/);
  assert.match(src, /\(dmg\|zip\|exe\|AppImage\|deb\|rpm\|tar\\\.gz\|crx\|yml\|blockmap\)\$/, 'item 80: update blockmaps are release files too');
  assert.match(src, /the test release \$tag is older than the live release/);
  const caddy = fs.readFileSync(path.join(ROOT, 'website', 'deploy', 'Caddyfile'), 'utf8');
  const start = caddy.indexOf('handle /releases/download/*');
  assert.ok(start > 0, 'downloads are proxied to the app (round 27: drafts and release.json stay private)');
  const rel = caddy.slice(start, caddy.indexOf('reverse_proxy', start));
  assert.match(rel, /respond @release_hidden 404/);
  assert.match(rel, /Content-Security-Policy "default-src 'none'; sandbox"/);
  assert.match(rel, /Content-Disposition attachment/);
});
