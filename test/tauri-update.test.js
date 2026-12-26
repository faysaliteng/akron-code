'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// How a person gets from the Electron version to the Rust version, and from one Rust version to the next: with the updater
// that is already on the computer. test/fixtures/updater-1.8.70 is electron/updater.js as 1.8.70 has it (1.8.62 has the
// same); it is called here on made-up folders, and no version of the app is started. The release it finds is made by
// scripts/tauri/release.js, out of small made-up files. What runs on Windows itself is tried in release.yml.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const release = require('../scripts/tauri/release');

const ROOT = path.join(__dirname, '..');
const OLD = path.join(__dirname, 'fixtures', 'updater-1.8.70', 'updater.js');
const NOW = path.join(ROOT, 'electron', 'updater.js');
const NEXT = '9.8.7'; const SITE = 'https://akroncode.dev';
const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-way-')));
test.after(() => fs.rmSync(root, { recursive: true, force: true }));
const folder = (n) => fs.mkdtempSync(path.join(root, `${n}-`));
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const all = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => { const f = path.join(e.parentPath, e.name); return `${path.relative(dir, f)} ${sha256(f).slice(0, 12)} ${(fs.statSync(f).mode & 0o111) !== 0}`; }).sort();

// ---- a release as it is published: made by release.js, signed as the owner's Mac does it, with a throwaway key ----
const keys = crypto.generateKeyPairSync('ed25519'); const KEY = keys.publicKey.export({ type: 'spki', format: 'pem' });
function publish({ files = {}, version = NEXT } = {}) {
  const dir = folder('release');
  for (const n of Object.values(release.names(version)).flat()) fs.writeFileSync(path.join(dir, n), files[n] || `made-up ${n}`);
  fs.writeFileSync(path.join(dir, 'AkronBrowserBot-1.6.22.crx'), 'crx'); fs.writeFileSync(path.join(dir, 'AkronBrowserBot-1.6.22.zip'), 'zip');
  release.finish(dir, { version, changelog: `# Changelog\n\n## [${version}] - 2027-01-01\n\nThe Rust version.\n\n## [1.8.70]\n\nold\n` });
  const list = path.join(dir, 'SHA256SUMS.txt');
  // the publish script of the website adds these lines, then signs the list
  for (const n of fs.readdirSync(dir).filter((f) => /^latest.*\.yml$|^release\.json$/.test(f)).sort()) fs.appendFileSync(list, `${sha256(path.join(dir, n))}  ${n}\n`);
  fs.writeFileSync(`${list}.sig`, crypto.sign(null, fs.readFileSync(list), keys.privateKey).toString('base64'));
  return dir;
}

/** What akroncode.dev answers. `api: false`: its list cannot be read, and the updater goes by latest*.yml. */
function site(dir, { api = true, version = NEXT } = {}) {
  const asked = [];
  const file = (n) => (fs.existsSync(path.join(dir, n)) ? new Response(fs.readFileSync(path.join(dir, n)), { status: 200 }) : new Response('', { status: 404 }));
  const to = (l) => new Response(null, { status: 302, headers: { location: l } });
  const fetchImpl = async (url) => {
    const p = decodeURIComponent(String(url).replace(SITE, '').replace(/\?.*$/, '')); asked.push(p);
    if (p === '/api/releases/latest') {
      if (!api) return new Response('busy', { status: 503 });
      return Response.json({ tag_name: `v${version}`, prerelease: false, body: JSON.parse(fs.readFileSync(path.join(dir, 'release.json'))).notes, assets: fs.readdirSync(dir).sort().map((name) => ({ name, size: fs.statSync(path.join(dir, name)).size, browser_download_url: `${SITE}/releases/download/v${version}/${name}` })) });
    }
    if (p === '/releases/latest') return to(`${SITE}/releases/tag/v${version}`);
    if (p.startsWith('/releases/tag/')) return to(`${SITE}/changelog#v${version}`);
    if (p.startsWith('/releases/latest/download/')) return to(`${SITE}/releases/download/v${version}/${path.basename(p)}`);
    if (p.startsWith(`/releases/download/v${version}/`)) return file(path.basename(p));
    return new Response('page', { status: 200 });
  };
  return { fetchImpl, asked };
}

/** An updater with its `spawn` replaced: `jobs` is what it would have started. `rust`: it runs inside the released Rust version. */
function updater(file, { rust = false, store = false } = {}, use) {
  const jobs = []; const real = cp.spawn; const before = [process.akronTauri, process.akronRelease, process.windowsStore]; const image = process.env.APPIMAGE;
  process.env.APPIMAGE = path.join(root, 'no-such-folder', 'Akron.AppImage'); // on Linux it runs as the AppImage; GitHub's Node lies in /opt, which it would take for a package
  cp.spawn = (cmd, args, o) => { jobs.push([cmd, args, o]); return { unref() {}, on() { return this; }, once() { return this; } }; };
  if (rust) { process.akronTauri = true; process.akronRelease = true; } if (store) process.windowsStore = true;
  delete require.cache[require.resolve(file)];
  const back = () => { cp.spawn = real; if (image === undefined) delete process.env.APPIMAGE; else process.env.APPIMAGE = image; for (const [i, k] of ['akronTauri', 'akronRelease', 'windowsStore'].entries()) if (before[i] === undefined) delete process[k]; else process[k] = before[i]; delete require.cache[require.resolve(file)]; };
  return (async () => { try { return await use(require(file), jobs); } finally { back(); } })();
}
const FROM = [['1.8.70', OLD, {}], ['the Rust version', NOW, { rust: true }]];

for (const [from, file, kind] of FROM) {
  test(`${from} finds its file in the release on every computer, over the list of the website and without it, and takes it only as it was signed`, () => updater(file, kind, async (u) => {
    const dir = publish(); const n = release.names(NEXT);
    const want = { 'darwin-arm64': n['darwin-arm64'], 'darwin-x64': n['darwin-x64'], 'win32-x64': n['win32-x64'], 'win32-arm64': n['win32-arm64'], 'linux-x64': n['linux-x64'], 'linux-arm64': n['linux-arm64'] };
    for (const api of [true, false]) {
      for (const [on, [first, second]] of Object.entries(want)) {
        const [platform, arch] = on.split('-'); const s = site(dir, { api });
        for (const [name, preferZip] of platform === 'darwin' ? [[first, true], [second, false]] : [[first, undefined]]) {
          const r = await u.checkForUpdates({ currentVersion: '1.8.70', platform, arch, preferZip, fetchImpl: s.fetchImpl });
          assert.deepEqual([r.ok, r.updateAvailable, r.latestVersion, r.asset && r.asset.name], [true, true, NEXT, name], `${on}, ${api ? 'list' : 'yml'}`);
          const got = await u.downloadAndVerifyUpdate({ asset: r.asset, sumsUrl: r.sumsUrl, currentVersion: '1.8.70', expectVersion: NEXT, releasePublicKeyPem: KEY, fetchImpl: s.fetchImpl, destDir: folder('got') });
          assert.equal(got.ok, true, got.error); assert.equal(sha256(got.path), sha256(path.join(dir, name)));
        }
        if (!api) assert.ok(s.asked.includes(`/releases/latest/download/${u.ymlFilenameForPlatform ? u.ymlFilenameForPlatform(platform) : ''}`) || s.asked.some((p) => /\/latest.*\.yml$/.test(p)));
      }
    }
    // Unpacked by hand on Linux: the next one is again a .tar.gz. (Where a package manager put it is known on Linux only.)
    const assets = fs.readdirSync(dir).map((name) => ({ name })); delete process.env.APPIMAGE;
    for (const arch of ['x64', 'arm64']) assert.equal(u.selectAssetForPlatform(assets, 'linux', arch, { linuxPackage: 'other' }).installer.name, n[`linux-${arch}`][1]);
    // A portable copy is offered the portable file: the setup would put a second copy beside it.
    assert.equal(u.selectAssetForPlatform(assets, 'win32', 'x64', { winPortable: true }).installer.name, n['win32-x64'][1]);
    assert.equal((await u.checkForUpdates({ currentVersion: NEXT, platform: 'win32', arch: 'x64', fetchImpl: site(dir).fetchImpl })).updateAvailable, false);

    const name = n['win32-x64'][0]; const get = (key = KEY) => u.downloadAndVerifyUpdate({ asset: { name, downloadUrl: `${SITE}/releases/download/v${NEXT}/${name}` }, sumsUrl: `${SITE}/releases/download/v${NEXT}/SHA256SUMS.txt`, currentVersion: '1.8.70', expectVersion: NEXT, releasePublicKeyPem: key, fetchImpl: site(dir).fetchImpl, destDir: folder('no') });
    assert.equal((await get(crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }))).unsigned, true, 'signed with another key');
    fs.appendFileSync(path.join(dir, name), '!'); assert.match((await get()).error, /SHA-256/, 'changed after it was signed');
  }));
}

// ---- Mac ----
const mac = { skip: process.platform !== 'darwin' && 'ditto and zsh of a Mac' };
const put = (dir, files) => { for (const [rel, [text, mode]] of Object.entries(files)) { const f = path.join(dir, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode }); } return dir; };
const electronApp = (dir) => put(path.join(dir, 'Akron Code.app'), { 'Contents/MacOS/Akron Code': ['old program', 0o755], 'Contents/Info.plist': ['com.akronbot.app 1.8.70'], 'Contents/Resources/app.asar': ['old'], 'Contents/Frameworks/Electron Framework.framework/Electron Framework': ['old', 0o755] });
const rustApp = (dir, v) => put(path.join(dir, 'Akron Code.app'), { 'Contents/MacOS/Akron Code': [`shell ${v}`, 0o755], 'Contents/MacOS/akron-node': ['node', 0o755], 'Contents/Info.plist': [`com.akronbot.app ${v}`], 'Contents/Resources/app.seal': [`seal ${v}`], 'Contents/Resources/app/electron/main.js': [`main ${v}`] });
/** The script the updater would have started, now, with a stand-in for `open`. */
function carryOut([cmd, args], dir) {
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin, { recursive: true }); const opened = path.join(dir, 'opened');
  for (const [n, body] of [['open', `echo "$*" >> '${opened}'`], ['security', 'echo "     0 identities found"']]) fs.writeFileSync(path.join(bin, n), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  const r = cp.spawnSync(cmd, args, { encoding: 'utf8', timeout: 60000, env: { ...process.env, PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin` } });
  return { r, opened: fs.existsSync(opened) ? fs.readFileSync(opened, 'utf8').trim().split('\n') : [] };
}
const GONE = 999999; // no process has this number

for (const [from, file, kind] of FROM) {
  test(`Mac: ${from} puts the new version in its own place, whole, and opens it; the person's data are not touched`, mac, () => updater(file, kind, async (u, jobs) => {
    const dir = folder('mac'); const apps = path.join(dir, 'Applications'); const target = kind.rust ? rustApp(apps, '1.9.0') : electronApp(apps);
    const data = put(path.join(dir, 'Library', 'Application Support', 'Akron Code'), { 'Local State': ['key'], 'Local Storage/leveldb/CURRENT': ['x'] }); const kept = all(data);
    const box = path.join(dir, 'box'); const fresh = rustApp(box, NEXT); put(path.join(box, 'Akron Browser Bot'), { 'manifest.json': ['{}'] });
    const zip = path.join(dir, release.names(NEXT)['darwin-arm64'][0]); cp.execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', box, zip]);
    const r = u.applyUpdate(zip, { platform: 'darwin', appBundlePath: target, expectSha256: sha256(zip), pid: GONE });
    assert.equal(r.strategy, 'mac-zip-swap', r.error); assert.equal(jobs.length, 1);
    const done = carryOut(jobs[0], dir); assert.equal(done.r.status, 0, done.r.stderr);
    assert.deepEqual(all(target), all(fresh), 'no file of the old one, and every file of the new one'); assert.deepEqual(fs.readdirSync(apps), ['Akron Code.app']);
    assert.deepEqual(done.opened, [target]); assert.deepEqual(all(data), kept);
  }));
}

test('Mac: the Rust version is replaced only when its shell is gone too', mac, () => updater(NOW, { rust: true }, async (u, jobs) => {
  const dir = folder('two'); const target = rustApp(path.join(dir, 'Applications'), '1.9.0'); const box = path.join(dir, 'box'); rustApp(box, NEXT);
  const zip = path.join(dir, release.names(NEXT)['darwin-arm64'][0]); cp.execFileSync('/usr/bin/ditto', ['-c', '-k', '--sequesterRsrc', box, zip]);
  assert.equal(u.applyUpdate(zip, { platform: 'darwin', appBundlePath: target, expectSha256: sha256(zip) }).strategy, 'mac-zip-swap');
  const [cmd, args, o] = jobs[0]; assert.deepEqual(args.slice(-2), [String(process.pid), String(process.ppid)]); assert.equal(o.detached, true);
  const shell = cp.spawnSync('/bin/sh', ['-c', 'sleep 1.5 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout.trim(); // stands for the shell that ends a moment later
  const began = Date.now(); const done = carryOut([cmd, [...args.slice(0, -2), String(GONE), shell]], dir);
  assert.equal(done.r.status, 0, done.r.stderr); assert.ok(Date.now() - began > 1000, 'it has waited'); assert.deepEqual(all(target), all(path.join(box, 'Akron Code.app')));
}));

// ---- Linux ----
for (const [from, file, kind] of FROM) {
  test(`Linux: ${from} puts the new AppImage under the old name and starts it once it has ended itself`, { skip: process.platform === 'win32' && 'needs /bin/sh' }, () => updater(file, kind, async (u, jobs) => {
    const dir = folder('linux'); const told = path.join(dir, 'told'); const image = path.join(dir, 'Apps', 'Akron.AppImage'); put(path.dirname(image), { 'Akron.AppImage': ['old', 0o755] });
    const next = path.join(dir, release.names(NEXT)['linux-x64'][0]); fs.writeFileSync(next, `#!/bin/sh\necho "new version, started as $0" > '${told}'\n`); let quit = 0;
    const r = await u.applyUpdate(next, { platform: 'linux', appImagePath: image, expectSha256: sha256(next), quitApp: () => { quit++; } });
    assert.equal(r.swapped, true, r.error); assert.equal(quit, 1); assert.equal(sha256(image), sha256(next)); assert.equal(fs.readFileSync(`${image}.bak`, 'utf8'), 'old');
    const [cmd, args] = jobs[0]; const mine = [String(process.pid), String(process.ppid)]; assert.deepEqual(args.filter((a) => mine.includes(a)), kind.rust ? mine : mine.slice(0, 1));
    const shell = cp.spawnSync('/bin/sh', ['-c', 'sleep 1 >/dev/null 2>&1 & echo $!'], { encoding: 'utf8' }).stdout.trim(); const began = Date.now();
    const done = cp.spawnSync(cmd, args.map((a) => ({ [mine[0]]: String(GONE), [mine[1]]: shell }[a] || a)), { encoding: 'utf8', timeout: 30000 }); assert.equal(done.status, 0, done.stderr);
    assert.equal(fs.readFileSync(told, 'utf8').trim(), `new version, started as ${image}`); if (kind.rust) assert.ok(Date.now() - began > 700, 'it has waited for the shell');
  }));
}

// ---- Windows ----
test('Windows: 1.8.70 starts the setup as it always did, the Rust version one that asks nothing, and a copy from the Store neither', async () => {
  const setup = path.join(folder('win'), release.names(NEXT)['win32-x64'][0]); fs.writeFileSync(setup, 'setup');
  const start = (file, kind) => updater(file, kind, async (u) => { const jobs = []; let quit = 0; const spawn = (...a) => { jobs.push(a); return { unref() {}, once() { return this; }, on() { return this; } }; }; const r = await u.applyUpdate(setup, { platform: 'win32', expectSha256: sha256(setup), spawn, startCheckMs: 5, quitApp: () => { quit++; } }); return { r, jobs, quit }; });
  const old = await start(OLD, {}); assert.deepEqual([old.r.strategy, old.jobs[0][1], old.quit], ['win-nsis', [], 1]);
  const rust = await start(NOW, { rust: true }); assert.deepEqual([rust.r.strategy, rust.jobs[0][1], rust.quit], ['win-nsis', ['/P', '/R', '/UPDATE'], 1]); // a bar, then the app again, the shortcuts as they are
  for (const [file, kind] of [[OLD, { store: true }], [NOW, { rust: true, store: true }]]) { const s = await start(file, kind); assert.deepEqual([s.r.storeManaged, s.jobs.length, s.quit], [true, 0, 0]); }
});

test('the released app has the name, the identifier, the links and so the place of the version before it', () => {
  const { build } = require('../package.json'); const { read, program } = require('../scripts/tauri/conf');
  for (const platform of ['darwin', 'win32', 'linux']) {
    const c = read(release.configs(platform), { cwd: ROOT }); assert.deepEqual([c.productName, c.identifier], [build.productName, build.appId]);
    assert.deepEqual(c.plugins['deep-link'].desktop.schemes, build.protocols.flatMap((p) => p.schemes)); assert.equal(program(c), platform === 'linux' ? 'akron-code' : build.productName);
    assert.ok(c.bundle.resources && c.bundle.externalBin.length, 'the overlay takes nothing away');
  }
  const App = require('../src-tauri/sidecar/electron-shim/app').App; const before = process.env.AKRON_USER_DATA_DIR; delete process.env.AKRON_USER_DATA_DIR;
  try { assert.equal(path.basename(new App().getPath('userData')), build.productName, 'the folder of its settings'); } finally { if (before !== undefined) process.env.AKRON_USER_DATA_DIR = before; }
  // electron-builder's installer keeps its place under a UUID that it makes of the identifier; src-tauri/release.nsh looks there.
  const space = Buffer.from('50e065bc313411e69bab38c9862bdaf3', 'hex'); const h = crypto.createHash('sha1').update(space).update(build.appId).digest().subarray(0, 16); h[6] = (h[6] & 0x0f) | 0x50; h[8] = (h[8] & 0x3f) | 0x80;
  const guid = h.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-');
  assert.ok(fs.readFileSync(path.join(ROOT, 'src-tauri', 'release.nsh'), 'utf8').includes(`!define AKRON_OLD "${guid}"`), guid);
});

test('a release is made whole or not at all, and the signed Mac files take the place of the others in every list', async () => {
  const dir = publish(); const list = () => Object.fromEntries(fs.readFileSync(path.join(dir, 'SHA256SUMS.txt'), 'utf8').trim().split('\n').map((l) => l.split('  ').reverse()));
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'release.json'))).notes, 'The Rust version.');
  assert.match(fs.readFileSync(path.join(dir, 'latest.yml'), 'utf8'), new RegExp(`^version: ${NEXT}\nfiles:\n  - url: AkronCode-${NEXT}-win-setup-x64\\.exe\n    sha512: \\S+\n    size: \\d+\n  - url: AkronCode-${NEXT}-win-setup-arm64\\.exe\n[\\s\\S]*\npath: AkronCode-${NEXT}-win-setup-x64\\.exe\nsha512: \\S+\nreleaseDate: '\\S+Z'\n$`));
  const apple = folder('apple'); const macs = Object.entries(release.names(NEXT)).filter(([k]) => k.startsWith('darwin')).flatMap(([, v]) => v);
  assert.throws(() => release.signed(dir, apple, { version: NEXT }), /Not signed yet/);
  for (const n of macs) fs.writeFileSync(path.join(apple, n), `signed ${n}`);
  const win = `AkronCode-${NEXT}-win-setup-x64.exe`; const was = list(); release.signed(dir, apple, { version: NEXT }); const is = list();
  for (const n of macs) { assert.equal(fs.readFileSync(path.join(dir, n), 'utf8'), `signed ${n}`); assert.equal(is[n], sha256(path.join(apple, n))); assert.ok(fs.readFileSync(path.join(dir, 'latest-mac.yml'), 'utf8').includes(crypto.createHash('sha512').update(`signed ${n}`).digest('base64'))); }
  assert.equal(is[win], was[win]); assert.ok(!Object.keys(is).some((n) => /\.(yml|deb|json)$/.test(n)), 'the publish script adds these lines itself');
  // The maps for small updates: one for every file an update takes, new ones for the signed files, and none for the portable copy.
  const made = (await release.maps(dir)).sort(); const all = Object.values(release.names(NEXT)).flat(); assert.deepEqual(made, all.filter((n) => !n.includes('-portable-')).map((n) => `${n}.blockmap`).sort()); assert.ok(made.every((n) => list()[n] === sha256(path.join(dir, n))));
  const map = `${macs[0]}.blockmap`; const old = list()[map]; for (const n of macs) fs.writeFileSync(path.join(apple, n), `signed again ${n}`.repeat(9)); release.signed(dir, apple, { version: NEXT }); assert.ok(!fs.existsSync(path.join(dir, map)), 'a map of other bytes is worse than none'); await release.maps(dir); assert.notEqual(list()[map], old);
  release.finish(dir, { version: NEXT, changelog: '' });
  fs.writeFileSync(path.join(dir, 'AkronCode-9.8.6-arm64.zip'), 'x'); assert.throws(() => release.finish(dir, { version: NEXT, changelog: '' }), /do not belong/);
  fs.rmSync(path.join(dir, 'AkronCode-9.8.6-arm64.zip')); fs.rmSync(path.join(dir, win)); assert.throws(() => release.finish(dir, { version: NEXT, changelog: '' }), /missing/);
});
