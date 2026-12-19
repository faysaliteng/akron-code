'use strict';
require('./helpers/seal-home');
// Browser bug hunt: URL rule host matching, guest registration, signing key handling, PDF window, native extension cache.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { matchPattern, evaluateBrowserUrlRule } = require('../electron/browser-rules');
const installer = require('../electron/browser-ext-installer');

const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

test('rules: https://example.com does not admit look-alike hosts', () => {
  assert.equal(matchPattern('https://example.com/a', 'https://example.com'), true);
  assert.equal(matchPattern('https://example.com.evil.net/', 'https://example.com'), false);
  assert.equal(matchPattern('https://example.comevil.net/', 'https://example.com'), false);
  assert.equal(matchPattern('https://sub.example.com/', 'https://example.com'), false);
  assert.equal(matchPattern('http://example.com/', 'https://example.com'), false);
  assert.equal(matchPattern('https://evil.net/https://example.com', 'https://example.com'), false);
});

test('rules: *. host form allows apex and subdomains only', () => {
  assert.equal(matchPattern('https://a.example.com/x', 'https://*.example.com'), true);
  assert.equal(matchPattern('https://example.com/x', 'https://*.example.com'), true);
  assert.equal(matchPattern('https://notexample.com/x', 'https://*.example.com'), false);
  assert.equal(matchPattern('https://example.com.evil.net/', 'https://*.example.com'), false);
});

test('rules: path prefix, trailing star, port', () => {
  assert.equal(matchPattern('https://example.com/docs/a', 'https://example.com/docs'), true);
  assert.equal(matchPattern('https://example.com/other', 'https://example.com/docs'), false);
  assert.equal(matchPattern('https://example.com/docs/a', 'https://example.com/docs/*'), true);
  assert.equal(matchPattern('http://localhost:3000/x', 'http://localhost:3000'), true);
  assert.equal(matchPattern('http://localhost:4000/x', 'http://localhost:3000'), false);
});

test('rules: deny and allow evaluation with a look-alike', () => {
  assert.equal(evaluateBrowserUrlRule('https://example.com.evil.net/', { allowList: ['https://example.com'] }).allowed, false);
  assert.equal(evaluateBrowserUrlRule('https://example.com/', { allowList: ['https://example.com'] }).allowed, true);
  assert.equal(evaluateBrowserUrlRule('https://bad.com/', { denyList: ['https://bad.com'] }).allowed, false);
  assert.equal(evaluateBrowserUrlRule('https://bad.com.ok.net/', { denyList: ['https://bad.com'] }).allowed, true);
});

test('browser.js: register needs a webview guest hosted by the sender; navigation is guarded', () => {
  const src = read('electron/browser.js');
  assert.match(src, /getType\(\) !== 'webview'/);
  assert.match(src, /wc\.hostWebContents !== sender/);
  assert.match(src, /wc\.on\('will-navigate', check\)/);
  assert.match(src, /wc\.on\('will-redirect', check\)/);
  assert.match(src, /const verdict = ruleVerdict\(u\)/);
  assert.match(read('electron/ipc/ipc-features-2.js'), /browser\.register\(webContentsId, e\.sender\)/);
  // Without Electron, register refuses everything.
  assert.equal(require('../electron/browser').register(1, {}), false);
});

function tmp() { return fs.mkdtempSync(path.join(os.tmpdir(), 'akron-bh-')); }

test('signing key: a corrupt key file is an error, not silently replaced', () => {
  const d = tmp();
  const kp = path.join(d, 'k.pem');
  fs.writeFileSync(kp, 'not a key');
  assert.throws(() => installer.loadOrCreateSigningKey(kp), /corrupt|unreadable/);
  assert.equal(fs.readFileSync(kp, 'utf8'), 'not a key');
  fs.rmSync(d, { recursive: true, force: true });
});

test('signing key: created once with wx, then reused; a failed save throws', () => {
  const d = tmp();
  const kp = path.join(d, 'sub', 'k.pem');
  const a = installer.loadOrCreateSigningKey(kp);
  const b = installer.loadOrCreateSigningKey(kp);
  assert.equal(a.privateKeyPem, b.privateKeyPem);
  const ro = {
    ...fs,
    existsSync: () => false,
    mkdirSync: () => {},
    writeFileSync: () => { throw Object.assign(new Error('EROFS'), { code: 'EROFS' }); },
  };
  assert.throws(() => installer.loadOrCreateSigningKey(path.join(d, 'x.pem'), ro), /Could not save/);
  assert.match(read('electron/browser-ext-installer.js'), /flag: 'wx'/);
  fs.rmSync(d, { recursive: true, force: true });
});

test('sync: a key change rebuilds the .crx, not just the manifest', () => {
  const d = tmp();
  const src = path.join(d, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'manifest.json'), JSON.stringify({ name: 'Akron Test', version: '1.0.0', manifest_version: 3 }));
  fs.writeFileSync(path.join(src, 'a.js'), '1');
  const target = path.join(d, 'out');
  const k1 = path.join(d, 'k1.pem');
  const k2 = path.join(d, 'k2.pem');
  const env = { AUTOBOT_HOME: d };
  const r1 = installer.syncStandaloneExtension({ sourceDir: src, targetDir: target, keyPath: k1, env, homeDir: d });
  assert.equal(r1.ok, true);
  const crx1 = fs.readFileSync(path.join(target, 'akron-browser-bot.crx'));
  const r2 = installer.syncStandaloneExtension({ sourceDir: src, targetDir: target, keyPath: k2, env, homeDir: d });
  assert.notEqual(r1.extensionId, r2.extensionId);
  const crx2 = fs.readFileSync(path.join(target, 'akron-browser-bot.crx'));
  assert.notDeepEqual(crx1, crx2);
  const m = JSON.parse(fs.readFileSync(path.join(target, 'manifest.json'), 'utf8'));
  assert.equal(installer.computeExtensionIdFromPublicKeyDer(Buffer.from(m.key, 'base64')), r2.extensionId);
  fs.rmSync(d, { recursive: true, force: true });
});

test('printToPdf: sandboxed, no JS, navigation locked, destroyed in finally', () => {
  const src = read('electron/ipc/ipc-windows-extensions.js');
  const i = src.indexOf('async function printToPdf');
  const body = src.slice(i, i + 2200);
  assert.match(body, /javascript: false, sandbox: true, webSecurity: true, contextIsolation: true, nodeIntegration: false/);
  assert.match(body, /lockContentWindow\(pw/);
  assert.match(body, /finally \{\s*try \{ pw\.destroy\(\)/);
});

test('native extension load: caches the promise and reuses a loaded extension by path', () => {
  const src = read('electron/ipc/ipc-windows-extensions.js');
  assert.match(src, /nativeExtensionLoads\.set\(extensionId, p\)/);
  assert.match(src, /getAllExtensions/);
  assert.match(src, /nativeExtensionLoads\.clear\(\)/);
});
