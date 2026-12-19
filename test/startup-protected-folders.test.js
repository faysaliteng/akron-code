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

function legacyHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-protected-'));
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
