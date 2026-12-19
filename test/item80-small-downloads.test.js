'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const privatePart = require('./helpers/private-part');
// Item 80 (c)-(d): every installer is light (the agent CLIs install on first use from their vendors) and an
// update downloads only the changed part. Temp folders and a local 127.0.0.1 server only; no network, and
// nothing reads or writes ~/.autobot (run through scripts/run-tests.js).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-item80-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;
const tmp = (name) => { const d = path.join(base, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const rt = require('../electron/runtimes');
const delta = require('../electron/update-delta');
const updater = require('../electron/updater');
const { makeBlockmaps, installersIn } = require('../scripts/release/make-blockmaps');

// ---------------------------------------------------------------- (c) light installers

test('Mac and Linux packages keep Node, Git and Python and drop every agent CLI (electron-builder\'s own matcher)', () => {
  const { FileMatcher } = require('app-builder-lib/out/fileMatcher');
  const b = JSON.parse(read('package.json')).build;
  const vendor = tmp('vendor');
  const files = ['node/bin/node', 'git/bin/git', 'python/bin/python3', 'claude-code/bin/claude', 'codex/bin/codex', 'grok/bin/grok',
    'antigravity-cli/bin/agy', 'github-copilot/bin/copilot', 'gemini-cli/bundle/gemini.js', 'kimi-code/dist/main.mjs'];
  for (const f of files) { fs.mkdirSync(path.dirname(path.join(vendor, f)), { recursive: true }); fs.writeFileSync(path.join(vendor, f), 'x'); }
  for (const plat of ['mac', 'linux']) {
    const list = b[plat].extraResources;
    assert.ok(list.some((e) => e.from === 'build/runtimes-on-demand.json' && e.to === 'runtimes/ON_DEMAND.json'), plat + ' carries the on-demand list');
    const rtSet = list.find((e) => e.from === 'vendor/runtimes');
    const keep = new FileMatcher(vendor, path.join(base, 'out'), (s) => s, rtSet.filter).createFilter();
    const kept = (rel) => keep(path.join(vendor, rel), fs.statSync(path.join(vendor, rel)));
    for (const rel of ['node/bin/node', 'git/bin/git', 'python/bin/python3']) assert.strictEqual(kept(rel), true, plat + ' ' + rel);
    for (const rel of files.slice(3)) assert.strictEqual(kept(rel), false, plat + ' ' + rel);
  }
  const marker = JSON.parse(read('build', 'runtimes-on-demand.json'));
  for (const d of rt.DESCRIPTORS) assert.ok(marker.ids.includes(d.id), 'on demand: ' + d.id);
});

test('every CLI installs from its vendor, never from akroncode.dev', () => {
  for (const d of rt.DESCRIPTORS) assert.ok(rt.installSourceOf(d.id), 'source named for ' + d.id);
  assert.strictEqual(rt.installSourceOf('claude-code'), 'npm');
  assert.strictEqual(rt.installSourceOf('grok'), 'x.ai');
  assert.strictEqual(rt.installSourceOf('antigravity-cli'), 'Google');
  assert.strictEqual(rt.installSourceOf('github-copilot'), 'GitHub');
  assert.ok(![...rt.ALLOWED_HOSTS].some((h) => /akroncode|akronlogic/.test(h)), 'the runtime downloader cannot reach Akron\'s own server');
});

test('first use: the chat says "Installing Claude Code… (from npm)"; offline gives one plain sentence that ends in Retry', async () => {
  const cr = require('../electron/cli-runner');
  assert.strictEqual(cr.firstUseInstallNotice('claude'), 'Installing Claude Code… (from npm, about 400 MB, first use only)');
  assert.match(cr.firstUseInstallNotice('grok'), /^Installing Grok CLI… \(from x\.ai, /);

  const offline = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND registry.npmjs.org'), { code: 'ENOTFOUND' }) });
  assert.strictEqual(rt.isOfflineError(offline), true);
  assert.strictEqual(rt.isOfflineError(new Error('runtime: registry.npmjs.org answered 500')), false);
  assert.strictEqual(rt.installFailureMessage('claude-code', offline),
    'Claude Code could not be installed: this computer looks offline (npm did not answer). Connect to the internet and press Retry.');
  const other = rt.installFailureMessage('codex', new Error('runtime: registry.npmjs.org answered 500'));
  assert.match(other, /^Codex could not be installed from npm \(registry\.npmjs\.org answered 500\)\. Press Retry/);
  assert.ok(other.length <= 200, 'fits the chat error line uncut');

  // The real first-use path: the install fails offline, and the turn's error is that sentence.
  cr.setDefaultRuntimesGetter(() => ({ install: async () => { throw offline; }, resolve: async () => ({ bin: '', source: 'missing' }) }));
  try {
    assert.strictEqual(await cr.installRuntimeForProvider('claude'), '');
    assert.match(cr.firstUseInstallError('claude'), /looks offline \(npm did not answer\)\. Connect to the internet and press Retry\.$/);
  } finally { cr.setDefaultRuntimesGetter(null); }
  const src = read('electron', 'cli-runner.js');
  assert.match(src, /const why = firstUseInstallError\(resolved\.kind\);\n\s+const err = new Error\(why \|\|/);
  assert.match(read('electron', 'ipc', 'ipc-oauth-models.js'), /cliRunner\.firstUseInstallError\(prov\.id\)\) \|\|/);
});

test('install progress names the CLI and its source, for Settings and the sign-in window', async () => {
  const events = [];
  const fetchImpl = async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'EAI_AGAIN' } }); };
  const light = rt.createRuntimes({ userDir: tmp('ud'), bundledDir: tmp('bundle'), platform: 'darwin', arch: 'arm64', fetchImpl, onEvent: (e) => events.push(e) });
  await assert.rejects(light.install('claude-code'));
  const st = await light.status('claude-code');
  assert.strictEqual(st.installFrom, 'npm');
  const m = await esm('src/utils/runtimeRows.js');
  assert.strictEqual(m.installingLine({ id: 'claude-code', label: 'Claude Code', from: 'npm', phase: 'download', pct: 40 }), 'Installing Claude Code… (from npm) 40%');
  assert.strictEqual(m.installingLine({ id: 'claude-code', label: 'Claude Code', from: 'npm', phase: 'extract' }), 'Installing Claude Code… (from npm) Checking and unpacking…');
  assert.strictEqual(m.installingLine({ id: 'claude-code', phase: 'error' }), '');
  assert.strictEqual(m.runtimeIdForProvider('chatgpt'), 'codex');
  for (const e of events.filter((x) => x.id === 'claude-code')) { assert.strictEqual(e.label, 'Claude Code'); assert.strictEqual(e.from, 'npm'); }
  const modal = read('src', 'components', 'CliLoginModal.jsx');
  assert.match(modal, /\(flow\.installing \|\| `Launching \$\{flow\.cliLabel\} sign-in…`\)/);
  assert.match(modal, /data-testid="cli-login-retry"/);
});

// ---------------------------------------------------------------- (d) differential updates

// Two "installers" that share most of their bytes (like two Akron zips with only app.asar changed).
function fakeInstallers() {
  const rnd = (seed, size) => { const out = Buffer.alloc(size); let h = crypto.createHash('sha256').update(seed).digest(); for (let i = 0; i < size; i += 32) { h = crypto.createHash('sha256').update(h).digest(); h.copy(out, i); } return out; };
  const head = rnd('head', 1200 * 1024); const tail = rnd('tail', 1500 * 1024);
  const oldMid = rnd('old-asar', 300 * 1024); const newMid = rnd('new-asar', 340 * 1024);
  return { oldBuf: Buffer.concat([head, oldMid, tail]), newBuf: Buffer.concat([head, newMid, tail]) };
}

test('CI writes a blockmap for each installer (not the portable exe or the extension) and lists it in SHA256SUMS', async () => {
  const dir = tmp('release');
  for (const f of ['AkronCode-1.7.51-arm64.zip', 'AkronCode-1.7.51-arm64.dmg', 'AkronCode-1.7.51-win-setup-x64.exe', 'AkronCode-1.7.51-win-portable-x64.exe',
    'AkronCode-1.7.51-linux-x86_64.AppImage', 'AkronCode-1.7.51-linux-x64.tar.gz', 'AkronBrowserBot-1.6.18.zip', 'latest-mac.yml', 'AkronCode-1.7.51-arm64.tmp.dmg']) fs.writeFileSync(path.join(dir, f), crypto.randomBytes(40 * 1024));
  assert.deepStrictEqual(installersIn(dir), ['AkronCode-1.7.51-arm64.dmg', 'AkronCode-1.7.51-arm64.zip', 'AkronCode-1.7.51-linux-x64.tar.gz', 'AkronCode-1.7.51-linux-x86_64.AppImage', 'AkronCode-1.7.51-win-setup-x64.exe']);
  const made = await makeBlockmaps(dir);
  assert.strictEqual(made.length, 5);
  const map = delta.parseBlockmap(fs.readFileSync(path.join(dir, 'AkronCode-1.7.51-arm64.zip.blockmap')));
  assert.strictEqual(map.total, 40 * 1024);
  assert.strictEqual((await makeBlockmaps(dir)).length, 0, 'an existing map (electron-builder\'s NSIS one) is kept');
  // Hunt 53: the app's own workflow is always checked; the release runner's copy only where it exists.
  const ciFiles = [read('.github', 'workflows', 'build-desktop.yml')];
  if (fs.existsSync(path.join(ROOT, '.github', 'release-runner', 'build.yml'))) ciFiles.push(read('.github', 'release-runner', 'build.yml'));
  for (const ci of ciFiles) {
    assert.match(ci, /run: node scripts\/release\/make-blockmaps\.js release\n/);
    assert.match(ci, /release\/\*\.blockmap\n/);
    assert.match(ci, /sha256sum \*\.dmg \*\.zip \*\.exe \*\.AppImage \*\.tar\.gz \*\.crx \*\.blockmap > SHA256SUMS\.txt/);
  }
});

test('the publish script and the receiver carry the blockmaps along, signed', { skip: privatePart('scripts/release/publish-from-runner.sh', 'website/deploy/akron-release-receive') }, () => {
  const pub = read('scripts', 'release', 'publish-from-runner.sh');
  assert.strictEqual((pub.match(/files=\( \*\.dmg \*\.zip \*\.exe \*\.AppImage \*\.tar\.gz \*\.crx \*\.blockmap latest\*\.yml/g) || []).length, 2);
  assert.match(read('website', 'deploy', 'akron-release-receive'), /\|crx\|yml\|blockmap\)\$ \]\]/);
});

test('the Mac zip and dmg get fixed file times, so unchanged files are the same bytes in every release', () => {
  const { normalizeTimes, FIXED_TIME } = require('../scripts/inject-mac-ext-folder.js');
  const d = tmp('stage');
  fs.mkdirSync(path.join(d, 'Akron Code.app', 'Contents'), { recursive: true });
  fs.writeFileSync(path.join(d, 'Akron Code.app', 'Contents', 'Info.plist'), 'x');
  normalizeTimes(d);
  for (const p of [d, path.join(d, 'Akron Code.app'), path.join(d, 'Akron Code.app', 'Contents', 'Info.plist')]) {
    assert.strictEqual(fs.statSync(p).mtimeMs, FIXED_TIME.getTime(), p);
  }
  const src = read('scripts', 'inject-mac-ext-folder.js');
  assert.ok(src.indexOf('normalizeTimes(stageDir);') < src.indexOf("run('ditto', ['-c', '-k', '--sequesterRsrc', stageDir, zipOut])"));
});

test('the plan copies shared chunks and fetches only the changed run, in few requests', async () => {
  const { oldBuf, newBuf } = fakeInstallers();
  const d = tmp('plan');
  fs.writeFileSync(path.join(d, 'AkronCode-1.0.0-arm64.zip'), oldBuf);
  fs.writeFileSync(path.join(d, 'AkronCode-1.0.1-arm64.zip'), newBuf);
  await makeBlockmaps(d);
  const oldMap = delta.parseBlockmap(fs.readFileSync(path.join(d, 'AkronCode-1.0.0-arm64.zip.blockmap')));
  const newMap = delta.parseBlockmap(fs.readFileSync(path.join(d, 'AkronCode-1.0.1-arm64.zip.blockmap')));
  const plan = delta.planDelta(oldMap, newMap);
  assert.strictEqual(plan.total, newBuf.length);
  assert.ok(plan.fetchBytes >= 340 * 1024 && plan.fetchBytes < 500 * 1024, 'about the changed 340 KB: ' + plan.fetchBytes);
  assert.ok(plan.requests <= 2, 'requests: ' + plan.requests);
  assert.strictEqual(delta.worthIt(plan), true);
  // the ops rebuild the new file exactly
  const parts = plan.ops.map((o) => (o.type === 'copy' ? oldBuf.subarray(o.from, o.from + o.size) : newBuf.subarray(o.start, o.start + o.size)));
  assert.ok(Buffer.concat(parts).equals(newBuf));
  assert.strictEqual(delta.worthIt(delta.planDelta({ blocks: [], total: 0 }, newMap)), false, 'nothing shared: download the whole file');
  assert.throws(() => delta.parseBlockmap(Buffer.from('not gzip')));
});

async function updateServer(newBuf, name, { ignoreRange = false } = {}) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const sums = `${crypto.createHash('sha256').update(newBuf).digest('hex')}  ${name}\n`;
  const relDir = tmp('server');
  fs.writeFileSync(path.join(relDir, name), newBuf);
  await makeBlockmaps(relDir);
  const stats = { full: 0, ranges: 0, rangeBytes: 0 };
  const srv = http.createServer((req, res) => {
    if (req.url.endsWith('/SHA256SUMS.txt')) return res.end(sums);
    if (req.url.endsWith('/SHA256SUMS.txt.sig')) return res.end(crypto.sign(null, Buffer.from(sums), privateKey).toString('base64'));
    if (req.url.endsWith('/' + name + '.blockmap')) return res.end(fs.readFileSync(path.join(relDir, name + '.blockmap')));
    if (req.url.endsWith('/' + name)) {
      const m = /^bytes=(\d+)-(\d+)$/.exec(String(req.headers.range || ''));
      if (m && !ignoreRange) {
        const a = Number(m[1]); const b = Number(m[2]);
        stats.ranges++; stats.rangeBytes += b - a + 1;
        res.writeHead(206, { 'Content-Range': `bytes ${a}-${b}/${newBuf.length}`, 'Content-Length': b - a + 1 });
        return res.end(newBuf.subarray(a, b + 1));
      }
      stats.full++;
      res.writeHead(200, { 'Content-Length': newBuf.length });
      return res.end(newBuf);
    }
    res.writeHead(404); res.end();
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  return { srv, url, stats, pem: publicKey.export({ type: 'spki', format: 'pem' }), asset: { name, downloadUrl: `${url}/releases/download/v1.0.1/${name}` }, sumsUrl: `${url}/releases/download/v1.0.1/SHA256SUMS.txt` };
}

async function withEarlierUpdate(oldBuf) {
  const destDir = tmp('updates');
  const oldName = 'AkronCode-1.0.0-arm64.zip';
  fs.writeFileSync(path.join(destDir, oldName), oldBuf);
  await makeBlockmaps(destDir);
  return destDir;
}

test('an update with the earlier one on disk downloads only the changed part, verifies it, and keeps it as the next base', async () => {
  const { oldBuf, newBuf } = fakeInstallers();
  const name = 'AkronCode-1.0.1-arm64.zip';
  const s = await updateServer(newBuf, name);
  try {
    const destDir = await withEarlierUpdate(oldBuf);
    const progress = [];
    const r = await updater.downloadAndVerifyUpdate({ asset: s.asset, sumsUrl: s.sumsUrl, destDir, fetchImpl: fetch, allowedOrigins: [s.url], releasePublicKeyPem: s.pem, currentVersion: '1.0.0', expectVersion: '1.0.1', onProgress: (p) => progress.push(p) });
    assert.strictEqual(r.ok, true, r.error);
    assert.strictEqual(r.signed && r.verified, true);
    assert.ok(r.delta, 'differential');
    assert.strictEqual(r.delta.from, '1.0.0');
    assert.strictEqual(s.stats.full, 0, 'the whole file was never asked for');
    assert.ok(s.stats.rangeBytes < newBuf.length / 4, `fetched ${s.stats.rangeBytes} of ${newBuf.length}`);
    assert.strictEqual(r.delta.fetchedBytes, s.stats.rangeBytes);
    assert.ok(fs.readFileSync(r.path).equals(newBuf));
    assert.ok(progress.length && progress.every((p) => p.delta === true));
    assert.deepStrictEqual(fs.readdirSync(destDir).sort(), [name, name + '.blockmap'], 'the older installer is removed; the new one and its map stay for next time');
  } finally { s.srv.close(); }
});

test('a server that ignores Range, or a changed earlier file, costs a full download, never a bad file', async () => {
  const { oldBuf, newBuf } = fakeInstallers();
  const name = 'AkronCode-1.0.1-arm64.zip';
  let s = await updateServer(newBuf, name, { ignoreRange: true });
  try {
    const destDir = await withEarlierUpdate(oldBuf);
    const r = await updater.downloadAndVerifyUpdate({ asset: s.asset, sumsUrl: s.sumsUrl, destDir, fetchImpl: fetch, allowedOrigins: [s.url], releasePublicKeyPem: s.pem });
    assert.strictEqual(r.ok, true, r.error); assert.strictEqual(r.delta, undefined);
    assert.ok(fs.readFileSync(r.path).equals(newBuf));
  } finally { s.srv.close(); }
  s = await updateServer(newBuf, name);
  try {
    const destDir = await withEarlierUpdate(oldBuf);
    const old = path.join(destDir, 'AkronCode-1.0.0-arm64.zip');
    const bad = Buffer.from(oldBuf); bad[10] ^= 0xff; fs.writeFileSync(old, bad); // changed after its map was made
    const r = await updater.downloadAndVerifyUpdate({ asset: s.asset, sumsUrl: s.sumsUrl, destDir, fetchImpl: fetch, allowedOrigins: [s.url], releasePublicKeyPem: s.pem });
    assert.strictEqual(r.ok, true, r.error); assert.strictEqual(r.delta, undefined);
    assert.strictEqual(s.stats.full, 1, 'fell back to the whole file');
    assert.ok(fs.readFileSync(r.path).equals(newBuf));
    // delta: false turns it off; no base in an empty folder means a plain download as before
    const r2 = await updater.downloadAndVerifyUpdate({ asset: s.asset, sumsUrl: s.sumsUrl, destDir: tmp('fresh'), fetchImpl: fetch, allowedOrigins: [s.url], releasePublicKeyPem: s.pem, delta: false });
    assert.strictEqual(r2.ok, true); assert.ok(!fs.existsSync(r2.path + '.blockmap'));
  } finally { s.srv.close(); }
});

test('a part request answered with the whole file (or another range) is closed, not left hanging open', async () => {
  // Round 80 (5 Dec, installed 1.7.51): the delta path gave up on a full 200 answer but never closed it, so the
  // connection stayed open with the installer half-buffered while the full download started beside it.
  const body = Buffer.alloc(8 * 1024 * 1024, 7);
  const file = path.join(tmp('discard'), 'base.zip'); fs.writeFileSync(file, body);
  for (const mode of ['full', 'other-range']) {
    let closed = false;
    const srv = http.createServer((req, res) => {
      req.socket.on('close', () => { closed = true; });
      if (mode === 'full') { res.writeHead(200, { 'content-length': body.length }); return res.end(body); }
      res.writeHead(206, { 'content-range': `bytes 1-1000/${body.length}`, 'content-length': body.length }); res.end(body);
    });
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    try {
      const plan = { ops: [{ type: 'fetch', start: 0, size: 1000 }], total: 1000, requests: 1, fetchBytes: 1000 };
      await assert.rejects(delta.assemble({ url: `http://127.0.0.1:${srv.address().port}/a.zip`, baseFile: file, plan, outFile: path.join(base, `out-${mode}`), fetchImpl: fetch }));
      for (let i = 0; i < 40 && !closed; i++) await new Promise((r) => setTimeout(r, 50));
      assert.strictEqual(closed, true, `${mode}: the unread answer was closed`);
    } finally { srv.close(); }
  }
});

test('Settings says when only the changed part was downloaded', () => {
  const ui = read('src', 'components', 'settings', 'SettingsSections.jsx');
  assert.match(ui, /updProg\?\.delta \? 'Downloading the changed part' : 'Downloading'/);
  assert.match(ui, /the rest was reused from v\$\{r\.delta\.from\}/);
});

test('every website deploy installs the current release receiver, so .blockmap files are accepted before the next publish', { skip: privatePart('website/deploy/deploy.sh') }, () => {
  const deploy = read('website', 'deploy', 'deploy.sh');
  assert.match(deploy, /rsync -az -e "\$SSH" website\/deploy\/akron-release-receive "\$HOST:\/usr\/local\/bin\/akron-release-receive\.new"/);
  assert.match(deploy, /if bash -n \/usr\/local\/bin\/akron-release-receive\.new; then install -o root -g root -m 0755 /);
  assert.match(read('website', 'deploy', 'akron-release-receive'), /\|blockmap\)\$/);
});
