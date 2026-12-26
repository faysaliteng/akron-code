require('./helpers/seal-home');
// 6 Dec 01:01: 1.7.60 showed no window after an update until "Akron Code.app would like to access
// files in your Documents folder" was answered. A sample of the main thread showed a synchronous
// folder read waiting on macOS's privacy check: the Browser Bot sync looked at the old
// ~/Documents/AkronBrowserBot at every start, and an ad-hoc signed new build is asked again. On macOS
// nothing on the startup path touches ~/Documents or ~/Downloads any more.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const installer = require('../electron/browser-ext-installer');
const localRt = require('../electron/local-runtime');

const homes = [];
test.after(() => { for (const h of homes) fs.rmSync(h, { recursive: true, force: true }); }); // 50 MB each: the sync copies the whole extension
function legacyHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-protected-'));
  homes.push(home);
  const legacy = path.join(home, 'Documents', 'AkronBrowserBot');
  fs.mkdirSync(legacy, { recursive: true });
  const manifest = JSON.stringify({ manifest_version: 3, name: '__MSG_appName__', version: '1.0.0', default_locale: 'en', background: { service_worker: 'background/service-worker.js', type: 'module' } });
  fs.writeFileSync(path.join(legacy, 'manifest.json'), manifest);
  return { home, legacy, manifest };
}

test('macOS: the extension sync leaves ~/Documents alone on the calling thread', () => {
  const { home, legacy, manifest } = legacyHome();
  const touched = [];
  const spy = new Proxy(fs, { get(t, k) { const v = t[k]; return typeof v === 'function' ? (...a) => { if (typeof a[0] === 'string' && a[0].startsWith(path.join(home, 'Documents'))) touched.push(`${String(k)} ${a[0]}`); return v.apply(t, a); } : v; } });
  const res = installer.syncStandaloneExtension({ homeDir: home, platform: 'darwin', fsMod: spy, keyPath: path.join(home, 'k.pem') });
  assert.equal(res.ok, true);
  assert.deepStrictEqual(touched, [], 'no stat, read or write under ~/Documents');
  assert.strictEqual(fs.readFileSync(path.join(legacy, 'manifest.json'), 'utf8'), manifest);
});

test('the background pass (allowProtected) still brings the old Documents folder up to date', () => {
  const { home, legacy } = legacyHome();
  const res = installer.syncStandaloneExtension({ homeDir: home, platform: 'darwin', allowProtected: true, keyPath: path.join(home, 'k.pem') });
  assert.ok(res.syncedExtraDirs.includes(legacy));
  assert.notStrictEqual(JSON.parse(fs.readFileSync(path.join(legacy, 'manifest.json'), 'utf8')).version, '1.0.0');
});

// 23 Dec, installed 1.8.52: the background pass asked with access(), which macOS answers without its question, and
// then read the folder on the main thread: the app hung until "access files in your Documents folder" was answered.
// A named pipe blocks whoever opens it, exactly like that question.
const { spawn, execFileSync } = require('child_process');
function runLater(home, keep) {
  const code = `const i = require(${JSON.stringify(path.join(__dirname, '..', 'electron', 'browser-ext-installer'))});
    i.syncProtectedLegacyLater({ homeDir: ${JSON.stringify(home)}, platform: 'darwin', keyPath: ${JSON.stringify(path.join(home, 'k.pem'))} }, 1);
    let n = 0; setInterval(() => { n += 1; if (n === 5) console.log('alive'); }, ${keep});`;
  return spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'inherit'] });
}

test('macOS: while the question about Documents is open, the app keeps running', { skip: process.platform === 'win32' }, async () => {
  const { home, legacy } = legacyHome();
  fs.rmSync(path.join(legacy, 'manifest.json'));
  execFileSync('mkfifo', [path.join(legacy, 'manifest.json')]);
  const child = runLater(home, 100);
  const alive = await new Promise((resolve) => {
    const t = setTimeout(() => resolve(false), 15000);
    child.stdout.on('data', () => { clearTimeout(t); resolve(true); });
  });
  child.kill('SIGKILL');
  try { fs.closeSync(fs.openSync(path.join(legacy, 'manifest.json'), fs.constants.O_WRONLY | fs.constants.O_NONBLOCK)); } catch (_) {} // lets the helper end
  assert.equal(alive, true, 'the main thread was held by the open');
});

// 23 Dec, installed 1.8.53: with the question still open, Quit closed the window and the process stayed for good, because
// it waits for its file threads; an update could not be installed either.
test('macOS: while the question about Documents is open, the app can still quit', { skip: process.platform === 'win32' }, async () => {
  const { home, legacy } = legacyHome();
  fs.rmSync(path.join(legacy, 'manifest.json'));
  execFileSync('mkfifo', [path.join(legacy, 'manifest.json')]);
  const code = `const i = require(${JSON.stringify(path.join(__dirname, '..', 'electron', 'browser-ext-installer'))});
    i.syncProtectedLegacyLater({ homeDir: ${JSON.stringify(home)}, platform: 'darwin', keyPath: ${JSON.stringify(path.join(home, 'k.pem'))} }, 1);
    setTimeout(() => process.exit(0), 800);`;
  const child = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
  const left = await new Promise((resolve) => { const t = setTimeout(() => resolve(false), 12000); child.on('exit', () => { clearTimeout(t); resolve(true); }); });
  if (!left) child.kill('SIGKILL');
  assert.equal(left, true, 'the process never ended');
  const still = execFileSync('ps', ['-axo', 'command'], { encoding: 'utf8' }).split('\n').filter((l) => l.includes(home));
  assert.deepStrictEqual(still, [], 'the helper process stayed behind');
});

test('macOS: once Documents may be read, the old folder is brought up to date in the background', async () => {
  const { home, legacy } = legacyHome();
  const child = runLater(home, 1000);
  const version = () => { try { return JSON.parse(fs.readFileSync(path.join(legacy, 'manifest.json'), 'utf8')).version; } catch (_) { return '1.0.0'; } };
  for (let i = 0; i < 200 && version() === '1.0.0'; i += 1) await new Promise((r) => setTimeout(r, 100));
  child.kill('SIGKILL');
  assert.notStrictEqual(version(), '1.0.0');
});

test('macOS: the FreeLLMAPI check does not look in ~/Downloads', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-dl-'));
  fs.mkdirSync(path.join(home, 'Downloads'));
  fs.writeFileSync(path.join(home, 'Downloads', 'FreeLLMAPI.dmg'), 'x');
  const info = localRt.detectFreeLLMAPIRuntime({ platform: 'darwin', homedir: home, env: {} });
  assert.strictEqual(info.installerAvailable, false);
});

test('the startup workspace repair never looks at a chat folder outside the projects root', () => {
  const ws = require('../electron/workspace');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ws-'));
  const root = path.join(tmp, 'projects'); fs.mkdirSync(root);
  const outside = path.join(tmp, 'Documents', 'Default Project', 'autobot');
  const file = path.join(tmp, 'workspaces.json');
  fs.writeFileSync(file, JSON.stringify({ a: { dir: outside, title: 'x' } }));
  const seen = [];
  const origExists = fs.existsSync, origReaddir = fs.readdirSync;
  fs.existsSync = (p) => { if (String(p).startsWith(path.join(tmp, 'Documents'))) seen.push(p); return origExists(p); };
  fs.readdirSync = (p, ...r) => { if (String(p).startsWith(path.join(tmp, 'Documents'))) seen.push(p); return origReaddir(p, ...r); };
  try { ws.reconcile({ root, file }); } finally { fs.existsSync = origExists; fs.readdirSync = origReaddir; }
  assert.deepStrictEqual(seen, []);
});
