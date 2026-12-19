'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 79c/79d/79g: the light build's tools: the package public key pinned at dist time (a private key is
// refused), the 250 MB installer limit, and the default-settings exporter that strips personal values.
// Throwaway keys and made-up settings only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const privatePart = require('./helpers/private-part');

const skip = privatePart('scripts/light/pin-package-key.js', 'build/light/electron-builder.light.cjs');
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'akron-light-tools-'));

test('pin: an Ed25519 public key is written into a copy of protected-core.js, which then trusts it', { skip }, () => {
  const { pin, checkPublicKey } = require('../scripts/light/pin-package-key');
  const pc = require('../electron/pkg-crypto');
  const kp = pc.generateKeyPair('ed25519');
  const dir = tmp();
  const out = pin(kp.publicKey, { outDir: dir });
  const code = fs.readFileSync(out, 'utf8');
  assert.ok(code.includes(`'${kp.publicKey}'`));
  assert.ok(!code.includes('__AKRON_PACKAGE_PUBLIC_KEY__'));
  assert.ok(!code.includes(kp.privateKey));
  // the pinned copy, loaded as a packaged app, trusts exactly that key
  const pinned = path.join(path.dirname(require.resolve('../electron/protected-core')), '.pinned-test-core.js');
  fs.copyFileSync(out, pinned);
  try {
    const m = require(pinned);
    m.configure({ isPackaged: true, testKeys: ['ignored-when-packaged'] });
    assert.deepEqual(m.trustedKeys(), [kp.publicKey]);
  } finally { fs.rmSync(pinned, { force: true }); }
  // the source file is untouched
  assert.match(fs.readFileSync(require.resolve('../electron/protected-core'), 'utf8'), /'__AKRON_PACKAGE_PUBLIC_KEY__'/);
  // refused: missing, a private key, a non-Ed25519 key, garbage
  assert.throws(() => checkPublicKey(''), /not set/);
  assert.throws(() => checkPublicKey(kp.privateKey), /private key/);
  assert.throws(() => checkPublicKey('-----BEGIN PRIVATE KEY-----'), /private key/);
  assert.throws(() => checkPublicKey(pc.generateKeyPair('x25519').publicKey), /Ed25519/);
  assert.throws(() => checkPublicKey('bm90IGEga2V5'), /not a public key/);
});

test('pin: the light config maps the pinned file over the plain one; git ignores it; dist:light runs pin and size check', { skip }, () => {
  const cfg = require('../build/light/electron-builder.light.cjs');
  assert.ok(cfg.files.includes('!electron/protected-core.js'));
  assert.ok(cfg.files.some((f) => f && f.from === 'build/light/protected/electron' && f.filter.includes('protected-core.js')));
  assert.match(fs.readFileSync(path.join(__dirname, '..', '.gitignore'), 'utf8'), /^build\/light\/protected\/$/m);
  const pkg = require('../package.json');
  for (const s of ['dist:light:mac', 'dist:light:win', 'dist:light:linux']) {
    assert.match(pkg.scripts[s], /pin-package-key\.js && electron-builder .* && node scripts\/light\/size-check\.js$/, s);
  }
});

test('size check: fails above 250 MB, passes below, fails when there is no installer', { skip }, () => {
  const { checkSizes, MAX_MB } = require('../scripts/light/size-check');
  assert.equal(MAX_MB, 250);
  const dir = tmp();
  assert.equal(checkSizes(dir, { version: '9.9.9' }).ok, false, 'nothing built');
  const mk = (name, mb) => { const fd = fs.openSync(path.join(dir, name), 'w'); fs.ftruncateSync(fd, Math.round(mb * 1024 * 1024)); fs.closeSync(fd); };
  mk('AkronCode-9.9.9-light-arm64.dmg', 180);
  mk('AkronCode-9.9.9-arm64.dmg', 900); // the full installer is not this check's business
  mk('AkronCode-9.9.8-light-arm64.dmg', 400); // an older version left in the folder
  assert.equal(checkSizes(dir, { version: '9.9.9' }).ok, true);
  mk('AkronCode-9.9.9-light-win-setup-x64.exe', 251);
  const r = checkSizes(dir, { version: '9.9.9' });
  assert.equal(r.ok, false);
  assert.deepEqual(r.tooBig.map((f) => f.name), ['AkronCode-9.9.9-light-win-setup-x64.exe']);
  assert.match(r.message, /over 250 MB/);
});

test('defaults: choices are kept; accounts, e-mails, tokens, home paths and names are removed', { skip }, () => {
  const { exportDefaults, scrub, applyDefaults } = require('../scripts/light/export-defaults');
  const at = '@';
  const token = crypto.randomBytes(30).toString('base64url');
  const dir = tmp();
  const settings = {
    theme: 'emerald-carbon', autoRouting: true, routingSource: 'server', permissionMode: 'ask', fontSize: 14,
    model: 'claude-opus-4-1-20250805',
    swarm: { rules: ['review before merge'], maxWorkers: 4, supervisor: 'claude-opus-5-5' },
    email: `someone${at}company.test`, userName: 'Someone Person', name: 'Someone', apiKey: 'sk-ant-' + token,
    accounts: [{ provider: 'claude', label: 'work' }], githubToken: 'ghp_' + token, deviceId: crypto.randomUUID(),
    lastWorkspace: '/Users/someone/code/app', recentProjects: ['/home/someone/x'], defaultCwd: 'C:\\Users\\someone\\code',
    notes: { greeting: 'hello', signedAs: `owner ${at} mail: someone${at}company.test`, where: '~/Desktop/plans', proxy: 'https://user:pw' + at + 'proxy.test/' },
    mcp: { servers: [{ id: 'files', url: 'http://localhost:3000', env: { TOKEN: token } }] },
    looks: { density: 'compact', hash: crypto.randomBytes(24).toString('hex') },
  };
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(settings));
  fs.writeFileSync(path.join(dir, 'features.json'), JSON.stringify({ reaDisabled: false, net_managedRouter: true, sshHost: 'build.example.test' }));
  const { defaults, removed } = exportDefaults(dir);
  const s = defaults.files['settings.json'];
  // kept
  assert.equal(s.theme, 'emerald-carbon');
  assert.equal(s.autoRouting, true);
  assert.equal(s.routingSource, 'server');
  assert.equal(s.model, 'claude-opus-4-1-20250805', 'model ids are choices, not secrets');
  assert.deepEqual(s.swarm, { rules: ['review before merge'], maxWorkers: 4, supervisor: 'claude-opus-5-5' });
  assert.equal(s.notes.greeting, 'hello');
  assert.equal(s.looks.density, 'compact');
  assert.equal(defaults.files['features.json'].net_managedRouter, true);
  // removed
  const text = JSON.stringify(defaults);
  for (const bad of [`someone${at}company.test`, 'Someone', token, '/Users/someone', '/home/someone', 'C:\\\\Users', '~/Desktop', 'user:pw', settings.deviceId, settings.looks.hash, 'build.example.test']) {
    assert.ok(!text.includes(bad), `still in the defaults: ${bad.slice(0, 12)}…`);
  }
  for (const k of ['email', 'userName', 'name', 'apiKey', 'accounts', 'githubToken', 'deviceId', 'lastWorkspace', 'recentProjects', 'defaultCwd']) assert.ok(!(k in s), k);
  assert.ok(removed >= 15);
  assert.deepEqual(scrub({ a: [`x${at}y.test`, 'ok'] }), { a: ['ok'] });
  // applying fills only what the user has not set
  assert.deepEqual(applyDefaults({ theme: 'light', swarm: { maxWorkers: 2 } }, { theme: 'dark', autoRouting: true, swarm: { maxWorkers: 4, rules: ['r'] } }),
    { theme: 'light', autoRouting: true, swarm: { maxWorkers: 2, rules: ['r'] } });
});
