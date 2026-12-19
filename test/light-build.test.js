'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part')('build/light/electron-builder.light.cjs', 'website/app/lib/pkgsign.js'); if (why) { require('node:test').test('light-build (private part)', { skip: why }, () => {}); return; } } // item 79b: skipped in the public copy
// Item 79c/79d/79g: the light build stays behind its flag (the full build and current releases are unchanged),
// its electron-builder config leaves out the heavy parts and the protected core, the core modules can be served
// by late-binding stand-ins, and the server's half of the package crypto agrees with the app's.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const pc = require('../electron/pkg-crypto');

const ROOT = path.join(__dirname, '..');
const pkg = require('../package.json');
const core = require('../electron/core-modules.json');

test('the full build is unchanged: no light flag, same scripts, runtimes still bundled', () => {
  assert.notEqual(pkg.akronLightBuild, true);
  assert.equal(pkg.build.extraMetadata, undefined);
  assert.ok(pkg.build.mac.extraResources.some((r) => r.from === 'vendor/runtimes'));
  assert.match(pkg.scripts['dist:mac'], /electron-builder --mac dir/);
  assert.doesNotMatch(pkg.scripts['dist:mac'], /light/);
  const { isLightBuild } = require('../electron/light-build');
  assert.equal(isLightBuild({}, false), false);
  assert.equal(isLightBuild({ AKRON_LIGHT_BUILD: '1' }, false), true);
  assert.equal(isLightBuild({}, true), true);
});

test('the light config drops runtimes, language servers, skills and the protected modules, and marks the build', () => {
  const cfg = require('../build/light/electron-builder.light.cjs');
  assert.deepEqual(cfg.extraMetadata, { akronLightBuild: true });
  for (const os of ['mac', 'win', 'linux']) {
    assert.ok(!cfg[os].extraResources.some((r) => r.from === 'vendor/runtimes'), os);
    assert.match(cfg[os].artifactName, /-light/);
  }
  assert.ok(!cfg.extraResources.some((r) => /lsp-servers|skills|ide-extensions/.test(r.from)));
  for (const m of core.modules) assert.ok(cfg.files.includes(`!electron/${m}.js`), m);
  assert.equal(cfg.directories.output, 'release-light');
  for (const s of ['dist:light:mac', 'dist:light:win', 'dist:light:linux']) assert.match(pkg.scripts[s], /electron-builder.light.cjs/, s);
  assert.equal(pkg.scripts['predist:light:mac'], undefined, 'the light build does not vendor runtimes');
});

test('every protected core module exports only functions (late-binding stand-ins need it)', () => {
  for (const m of core.modules) {
    const x = require(`../electron/${m}`);
    const bad = Object.keys(x).filter((k) => typeof x[k] !== 'function');
    assert.deepEqual(bad, [], `${m} exports non-functions`);
  }
});

test('with the hook on and no core, the modules that need the core still load (the shell starts)', () => {
  const dependents = ['agent-loop', 'swarm', 'extbridge', 'best-of-n', 'daemon'];
  const code = `
    const core = require('./electron/protected-core');
    core.install(${JSON.stringify(core.modules)});
    for (const n of ${JSON.stringify(core.modules)}) { const s = require('./electron/' + n); if (!s || typeof s !== 'object') throw new Error('no stand-in for ' + n); }
    const failed = [];
    for (const d of ${JSON.stringify(dependents)}) { try { require('./electron/' + d); } catch (e) { if (e.code === 'PROTECTED_CORE_MISSING') failed.push(d + ': ' + e.message); } }
    if (failed.length) { console.error(failed.join('\\n')); process.exit(3); }
    if (core.ready()) process.exit(4);
  `;
  const r = spawnSync(process.execPath, ['-e', code], { cwd: ROOT, env: process.env, encoding: 'utf8', timeout: 60000 });
  assert.equal(r.status, 0, r.stderr);
});

test('the license guard needs the core only in the light build', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'license-guard.js'), 'utf8');
  assert.match(src, /akronLightBuild === true/);
  assert.match(src, /if \(!coreOk\(\)\) return false;/);
  const guard = require('../electron/license-guard');
  for (const c of ['autobot:lightSetupStatus', 'autobot:lightSetupStart', 'autobot:lightSetupPause']) assert.ok(guard.OPEN.has(c), c);
  const gate = require('../electron/light-gate');
  assert.equal(gate.coreOk(), false, 'no core unlocked: the light gate stays shut');
});

test('main.js stays under 1600 lines and boots the light build through its own modules', () => {
  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert.ok(main.split('\n').length < 1600);
  assert.match(main, /require\('\.\/light-boot'\)\.boot\(\)/);
  assert.match(main, /require\('\.\/ipc\/ipc-light-setup'\)/);
  assert.equal(require('../electron/light-boot').boot({}).light, false, 'full build: boot does nothing');
});

test("the server's package crypto (website/app/lib/pkgsign.js) agrees with the app's", async () => {
  const srv = await import(path.join(ROOT, 'website', 'app', 'lib', 'pkgsign.js'));
  const sign = pc.generateKeyPair('ed25519');
  const master = require('crypto').randomBytes(32);
  assert.deepEqual(Buffer.from(srv.contentKey(master, 'akron-core', '1.0.0')), pc.contentKey(master, 'akron-core', '1.0.0'));
  const tok = srv.signToken(pc.MANIFEST_DOMAIN, { v: 1, x: 1 }, sign.privateKey);
  assert.equal(pc.verifyToken(pc.MANIFEST_DOMAIN, tok, [sign.publicKey]).x, 1);
  const dev = pc.generateKeyPair('x25519');
  const key = pc.contentKey(master, 'a', '1');
  const ctx = { did: 'dev-123456', uid: 9, id: 'a', version: '1' };
  const wrap = srv.wrapForDevice({ contentKey: key, devicePublicKey: dev.publicKey, ...ctx });
  assert.deepEqual(pc.unwrapForDevice(wrap, { devicePrivateKey: dev.privateKey, ...ctx }), key);
  const ed = pc.generateKeyPair('ed25519');
  const h = pc.signRequest({ method: 'POST', path: '/api/app/packages/grant', body: { id: 'a' }, privateKey: ed.privateKey });
  assert.equal(srv.verifyRequest(h, { method: 'POST', path: '/api/app/packages/grant', body: { id: 'a' }, publicKey: ed.publicKey }).ok, true);
});
