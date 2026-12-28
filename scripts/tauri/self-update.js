#!/usr/bin/env node
'use strict';
// The running app starts itself anew, and then puts a newer copy of itself in its own place, the way "Install and restart"
// does it (electron/updater.js applyUpdate, with the app's own quit). Nothing here helps it: whether it comes back is the proof.
//   node scripts/tauri/self-update.js <program of a test build> [--setup <setup.exe of a test build>]
// macOS and Windows: only on GitHub's machines (it installs, and hands the test's connection on through the system).
// Linux, and as a try on any computer with --as-linux: the AppImage is a small script that starts the program.
const assert = require('assert/strict');
const cp = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { launch, shown, sleep } = require('./drive');

const GITHUB = process.env.GITHUB_ACTIONS === 'true';
const sha256 = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const there = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
const PAGE = "document.querySelector('#root') && document.querySelector('#root').children.length > 0";
/** What the app does with a download it has checked. */
const apply = (file, more = '') => `const path = require('path'); const u = require('app/electron/updater');
  return Promise.resolve(u.applyUpdate(${JSON.stringify(file)}, { expectSha256: ${JSON.stringify(sha256(file))}, storeInstall: false, quitApp: () => setTimeout(() => electron.app.quit(), 450)${more} }));`;

/** An "AppImage": the name stays, what is in it changes. */
function linux(bin, dir) {
  const image = (name, which, more = '') => { const f = path.join(dir, name); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `#!/bin/sh\nexport APPIMAGE='${path.join(dir, 'Apps', 'Akron.AppImage')}' AKRON_WHICH=${which}${more}\nexec '${bin}' "$@"\n`, { mode: 0o755 }); return f; };
  return { program: image('Apps/Akron.AppImage', 'old'), update: image('Akron-new.AppImage', 'new'), more: process.platform === 'linux' ? '' : ", platform: 'linux'", which: 'return process.env.AKRON_WHICH;',
    hand(env) { image('Akron-new.AppImage', 'new', ` AKRON_DRIVE='${env.AKRON_DRIVE}'`); } }; // the app keeps the test's connection from everything it starts (sidecar/boot.js)
}

function mac(bin, dir) {
  const from = path.resolve(bin, '..', '..', '..'); assert.ok(from.endsWith('.app'), `${from} is no bundle`); const run = (...a) => cp.execFileSync(a[0], a.slice(1), { stdio: 'inherit' });
  const fresh = path.join(dir, 'new', 'Akron Code.app'); const target = path.join(dir, 'Applications', 'Akron Code.app'); const update = path.join(dir, 'AkronCode-new.zip');
  for (const t of [fresh, target]) { fs.mkdirSync(path.dirname(t)); run('/bin/cp', '-Rc', from, t); }
  run('/usr/bin/ditto', '-c', '-k', '--zlibCompressionLevel', '1', '--keepParent', fresh, update); const mark = path.join(target, 'Contents', 'of-the-old-version'); fs.writeFileSync(mark, 'old');
  return { program: path.join(target, 'Contents', 'MacOS', path.basename(bin)), update, more: ", appBundlePath: path.resolve(process.execPath, '..', '..', '..')", which: `return require('fs').existsSync(${JSON.stringify(mark)}) ? 'old' : 'new';`,
    // Programs opened by the system get what launchd knows, not what the app that asked for it had.
    hand(env) { for (const [k, v] of Object.entries(env)) if (/^(AKRON_|CFFIXED)/.test(k)) run('/bin/launchctl', 'setenv', k, String(v)); },
    after() { assert.deepEqual(fs.readdirSync(path.dirname(target)), ['Akron Code.app'], 'nothing is left beside it'); run('/usr/bin/codesign', '--verify', target); } };
}

function windows(setup) {
  const run = (args) => { const r = cp.spawnSync(setup, args, { stdio: 'inherit', timeout: 600000 }); assert.equal(r.status, 0, `${path.basename(setup)} ${args.join(' ')}`); };
  const homes = [path.join(process.env.LOCALAPPDATA, 'Akron Code'), path.join(process.env.LOCALAPPDATA, 'Programs', 'Akron Code')]; for (const h of homes) assert.ok(!fs.existsSync(path.join(h, 'app')), `${h} is there already`);
  run(['/P']); const reg = String(cp.spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall', '/s', '/v', 'InstallLocation'], { encoding: 'utf8' }).stdout || '');
  const told = [...reg.matchAll(/InstallLocation\s+REG_SZ\s+"?([^"\r\n]*akron[^"\r\n]*)/gi)].map((m) => m[1].trim()); // where Windows itself says that it is
  const at = [...told, ...homes].find((h) => fs.existsSync(path.join(h, 'app'))); assert.ok(at, `installed: ${told.join(', ') || 'Windows knows of none'}; ${[process.env.LOCALAPPDATA, path.join(process.env.LOCALAPPDATA, 'Programs'), ...told].map((d) => { try { return `${d}: ${fs.readdirSync(d).slice(0, 30).join(' ')}`; } catch (_) { return `${d}: not there`; } }).join(' | ')}`); const exe = fs.readdirSync(at).find((f) => /^akron.code\.exe$/i.test(f)); assert.ok(exe, fs.readdirSync(at).join(', '));
  const shell = path.join(at, exe); fs.utimesSync(shell, 1e9, 1e9); // the old version is known by its date, of 2001: a file more in it, and the app would not start (its seal)
  return { program: path.join(at, exe), update: setup, more: '', which: `return require('fs').statSync(${JSON.stringify(shell)}).mtime.getUTCFullYear() < 2010 ? 'old' : 'new';`,
    hand(env) { // what the desktop gives to programs it opens
      const ps = Object.entries(env).filter(([k]) => /^AKRON_/.test(k)).map(([k, v]) => `[Environment]::SetEnvironmentVariable('${k}', '${String(v).replace(/'/g, "''")}', 'User')`).join('\n'); cp.execFileSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'inherit' }); },
    after() { const r = cp.spawnSync(path.join(at, 'uninstall.exe'), ['/S']); assert.equal(r.status, 0); } };
}

async function main(argv) {
  const bin = path.resolve(argv[0]); const show = shown(argv); const s = argv.indexOf('--setup'); const as = argv.includes('--as-linux') || process.platform === 'linux';
  if (!as && !GITHUB) throw new Error("this installs Akron Code and opens it: only on GitHub's machines (or --as-linux)");
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(process.env.RUNNER_TEMP || os.tmpdir(), 'self-update-')));
  const it = as ? linux(bin, dir) : process.platform === 'darwin' ? mac(bin, dir) : windows(path.resolve(argv[s + 1]));
  let failed = 0; const step = async (name, f) => { const t = Date.now(); try { const say = await f(); console.log(`ok   ${name} (${Date.now() - t} ms) ${say || ''}`); } catch (e) { failed += 1; console.log(`FAIL ${name} (${Date.now() - t} ms) ${String(e.stack).split('\n').slice(0, 30).join(' | ')}`); throw e; } };
  const app = await launch({ bin: it.program, unseen: !show });
  try {
    await app.until(PAGE, { ms: 30000 }); await app.page("localStorage.setItem('kept', 'six'); true"); fs.writeFileSync(path.join(app.home, 'mine.txt'), 'six'); let pids = await app.node('return [process.pid, process.ppid];');
    const again = async (how) => {
      const was = pids; const t = Date.now(); const back = app.back(as ? 60000 : 240000); back.catch(() => {}); await how(); pids = await back; const ms = Date.now() - t;
      assert.ok(pids.every((p) => !was.includes(p)), 'other processes'); for (let i = 0; i < 100 && was.some(there); i += 1) await sleep(100); assert.ok(!was.some(there), 'the first copy has ended');
      await app.until(PAGE, { ms: 30000 }); assert.equal(await app.page("localStorage.getItem('kept')"), 'six', 'what the page kept'); assert.ok((await app.windows()).length >= 1); return ms;
    };
    await step('the app starts itself anew, once, with what it kept', async () => { const ms = await again(() => app.page('window.autobot.relaunchApp()')); assert.equal(await app.node(it.which), 'old'); return `back after ${ms} ms`; });
    await step('the running app puts a new version in its own place and is there again', async () => {
      it.hand(app.env); const ms = await again(async () => { const r = await app.node(apply(it.update, it.more), { ms: 60000 }); assert.ok(r && r.ok, JSON.stringify(r)); console.log(`     ${JSON.stringify(r).replaceAll(dir, '…')}`); });
      assert.equal(await app.node(it.which), 'new'); return `back after ${ms} ms`;
    });
    await step('the new version quits when told, and leaves nothing behind', async () => { assert.equal(await app.quit({ keep: true }), true, 'ended by itself'); if (it.after) it.after(); });
  } finally { await app.quit().catch(() => {}); try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} }
  return failed;
}

if (require.main === module) main(process.argv.slice(2)).then((n) => process.exit(n ? 1 : 0), (e) => { console.error(String(e.stack).slice(0, 6000)); process.exit(1); });
