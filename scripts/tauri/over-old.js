#!/usr/bin/env node
'use strict';
// The new package over the version that people have today, on a computer that is thrown away afterwards (GitHub's; never on
// a person's own): the published 1.8.70 is fetched, its signed checksum is looked at, it is put in place and never
// started. Then its own updater (test/fixtures/updater-1.8.70) or, on Windows, the new setup does what it would do there.
//   node scripts/tauri/over-old.js <new .zip | -setup.exe | .AppImage> [--old 1.8.70]
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');
const crypto = require('crypto');
const cp = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const { names } = require('./release');
const updater = require('../../test/fixtures/updater-1.8.70/updater.js');
const SITE = 'https://akroncode.dev/releases/download';
const step = (t) => console.log(`-- ${t}`);
const sha256 = async (f) => { const h = crypto.createHash('sha256'); await pipeline(fs.createReadStream(f), h); return h.digest('hex'); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** The published file, checked as the app itself checks an update. */
async function published(version, name, dir) {
  const get = async (n) => { const r = await fetch(`${SITE}/v${version}/${n}`); if (!r.ok) throw new Error(`${n}: HTTP ${r.status}`); return r; };
  const sums = await (await get('SHA256SUMS.txt')).text(); const sig = await (await get('SHA256SUMS.txt.sig')).text();
  assert.ok(updater.verifyReleaseSignature(sums, sig), 'the list of checksums is not signed by the release key');
  const file = path.join(dir, name); await pipeline(Readable.fromWeb((await get(name)).body), fs.createWriteStream(file));
  assert.equal(await sha256(file), updater.parseSha256Sums(sums).get(name), name); return file;
}
/** What the person has: it has to be there afterwards as it was. */
function belongings(dir) {
  const files = { 'Local State': '{"os_crypt":{}}', 'Local Storage/leveldb/CURRENT': 'MANIFEST-000001\n', 'made-up.json': '{"chat":"hello"}' };
  for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, n)), { recursive: true }); fs.writeFileSync(path.join(dir, n), t); }
  return () => { for (const [n, t] of Object.entries(files)) assert.equal(fs.readFileSync(path.join(dir, n), 'utf8'), t, `${n} of the person was changed`); };
}
/** The app that is there now starts, finds its files and page, and ends; with a file too many it would not. */
async function starts(program) { assert.ok(await require('./self-check').check(program, { oneByte: true }), `${program} does not start as it should`); }

async function windows(setup, old, dir) {
  const LOCAL = process.env.LOCALAPPDATA; const at = path.join(LOCAL, 'Programs', 'Akron Code'); const exe = path.join(at, 'Akron Code.exe'); const GUID = 'ae950e71-760e-52d9-af05-13e8d10d8a28';
  const reg = (key, value) => { const r = cp.spawnSync('reg', ['query', key, ...(value === undefined ? [] : value ? ['/v', value] : ['/ve'])], { encoding: 'utf8' }); return r.status === 0 ? r.stdout : ''; };
  const run = (file, args) => { step(`${path.basename(file)} ${args.join(' ')}`); const t = Date.now(); const r = cp.spawnSync(file, args, { stdio: 'inherit', timeout: 600000 }); console.log(`   ended with ${r.status} after ${Math.round((Date.now() - t) / 1000)} s`); if (r.error) throw r.error; assert.equal(r.status, 0); };
  const links = () => [path.join(os.homedir(), 'Desktop'), path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')].map((d) => path.join(d, 'Akron Code.lnk')).filter((f) => fs.existsSync(f));
  const isNew = (text) => {
    for (const f of ['Akron Code.exe', 'akron-node.exe', 'app.seal', 'app/electron/main.js', 'uninstall.exe']) assert.ok(fs.existsSync(path.join(at, f)), `${text}: ${f} is missing in ${at}: ${fs.readdirSync(at).join(', ')}`);
    for (const f of ['resources/app.asar', 'Uninstall Akron Code.exe', 'ffmpeg.dll']) assert.ok(!fs.existsSync(path.join(at, f)), `${text}: ${f} of the old version is still there`);
    assert.equal(reg(`HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\${GUID}`), '', `${text}: the old entry in the list of programs`);
    assert.match(reg('HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\Akron Code'), /DisplayVersion/, `${text}: the new entry in the list of programs`);
    for (const s of ['akron', 'helio']) assert.ok(reg(`HKCU\\Software\\Classes\\${s}\\shell\\open\\command`, '').includes(exe), `${text}: ${s}:// opens the app`);
    assert.ok(!fs.existsSync(path.join(LOCAL, 'Akron Code')), `${text}: no second folder`);
  };
  const kept = belongings(path.join(process.env.APPDATA, 'Akron Code'));
  run(await published(old, names(old)[`win32-${process.arch}`][0], dir), ['/S', '/currentuser']);
  assert.ok(fs.existsSync(path.join(at, 'resources', 'app.asar')), `the old version is not in ${at}`); assert.match(reg(`HKCU\\Software\\${GUID}`), /InstallLocation/); const had = links(); console.log(`   shortcuts: ${had.length}`);
  // The old updater starts the setup without a word, and a person clicks through it. /P clicks by itself and is the same way.
  run(setup, ['/P']); isNew('over the old version'); assert.deepEqual(links(), had, 'the shortcuts are where they were'); kept(); await starts(exe);
  fs.writeFileSync(path.join(at, 'app', 'left-over.js'), 'of an earlier version');
  run(setup, ['/P', '/UPDATE']); isNew('over itself'); assert.ok(!fs.existsSync(path.join(at, 'app', 'left-over.js')), 'a file of an earlier version stays'); assert.deepEqual(links(), had); await starts(exe);
  run(path.join(at, 'uninstall.exe'), ['/S']); for (let i = 0; i < 60 && fs.existsSync(exe); i++) await wait(1000); // it goes on from a copy of itself
  assert.ok(!fs.existsSync(exe), 'uninstalled'); kept();
}

/** The updater's own script, with a stand-in for what would open the app. */
function carryOut(jobs, dir, gone = '999999') {
  const bin = path.join(dir, 'bin'); fs.mkdirSync(bin, { recursive: true }); fs.writeFileSync(path.join(bin, 'open'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(jobs.length, 1); const [cmd, args] = jobs[0]; const r = cp.spawnSync(cmd, args.map((a) => (a === String(process.pid) ? gone : a)), { encoding: 'utf8', timeout: 600000, env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  assert.equal(r.status, 0, r.stderr);
}
/** `spawn` was taken over by the updater when it was loaded, so a fresh one is loaded with ours. */
function withJobs(use) {
  const real = cp.spawn; const jobs = []; const file = require.resolve('../../test/fixtures/updater-1.8.70/updater.js'); delete require.cache[file];
  cp.spawn = (...a) => { jobs.push(a); return { unref() {}, on() { return this; }, once() { return this; } }; };
  try { return use(require(file), jobs); } finally { cp.spawn = real; delete require.cache[file]; }
}

async function mac(zip, old, dir) {
  const apps = path.join(dir, 'Applications'); fs.mkdirSync(apps); const target = path.join(apps, 'Akron Code.app');
  const from = await published(old, names(old)[`darwin-${process.arch}`][0], dir); const box = path.join(dir, 'old'); cp.execFileSync('/usr/bin/ditto', ['-x', '-k', from, box]); fs.renameSync(path.join(box, 'Akron Code.app'), target); fs.rmSync(from);
  assert.ok(fs.existsSync(path.join(target, 'Contents', 'Resources', 'app.asar')));
  const sha = await sha256(zip);
  withJobs((u, jobs) => { const r = u.applyUpdate(zip, { platform: 'darwin', appBundlePath: target, expectSha256: sha, pid: 999999 }); assert.equal(r.strategy, 'mac-zip-swap', r.error); step('the old updater puts the new app in place'); carryOut(jobs, dir); });
  assert.deepEqual(fs.readdirSync(apps), ['Akron Code.app']); assert.ok(!fs.existsSync(path.join(target, 'Contents', 'Resources', 'app.asar'))); assert.ok(!fs.existsSync(path.join(target, 'Contents', 'Frameworks', 'Electron Framework.framework')));
  cp.execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', target], { stdio: 'inherit' });
  await starts(path.join(target, 'Contents', 'MacOS', 'Akron Code'));
}

async function linux(image, old, dir) {
  const at = path.join(dir, 'Apps', 'Akron.AppImage'); fs.mkdirSync(path.dirname(at)); fs.renameSync(await published(old, names(old)[`linux-${process.arch}`][0], dir), at); fs.chmodSync(at, 0o755);
  const sha = await sha256(image);
  await withJobs(async (u) => { const r = u.applyLinuxAppImageSwap(image, at); assert.equal(r.swapped, true, r.error); step('the old updater put the new AppImage under the old name'); });
  assert.equal(await sha256(at), sha); fs.rmSync(`${at}.bak`);
  assert.ok(await require('./self-check').check(at), 'the new AppImage does not start under the old name');
}

async function main(argv) {
  if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('this installs and removes Akron Code: only on a machine of GitHub that is thrown away afterwards');
  const file = path.resolve(argv[0]); const i = argv.indexOf('--old'); const old = i < 0 ? '1.8.70' : argv[i + 1];
  if (`${process.platform}-${process.arch}` === 'darwin-x64') { // the first version for Macs with an Intel chip: nobody has an older one
    const r = await fetch(`${SITE}/v${old}/SHA256SUMS.txt`); assert.ok(r.ok, `the list of ${old}: HTTP ${r.status}`); assert.ok(!updater.parseSha256Sums(await r.text()).has(names(old)['darwin-x64'][0]), `${old} has a file for Intel Macs after all`);
    console.log(`-- ${old} was never there for Intel Macs: nothing to take over`); return;
  }
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'over-old-'));
  await { win32: windows, darwin: mac, linux }[process.platform](file, old, dir);
  console.log(`ok   ${path.basename(file)} over ${old}`);
}

if (require.main === module) main(process.argv.slice(2)).then(() => process.exit(0), (e) => { console.error(`FAIL ${e.stack}`); process.exit(1); });
