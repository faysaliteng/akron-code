'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 111 F6 (5 Dec 2026): while the suite ran, ~/Applications/Akron Browser Bot and
// ~/Documents/AkronBrowserBot (the folder the user's Brave loads the Browser Bot from) were rewritten
// with a throwaway key: extbridge.start() syncs the extension into the real home, and tests start the
// bridge with AUTOBOT_HOME in a temp folder, so each run stamped its own key there; a second Akron copy
// (a demo or recording profile) did the same with its key. The key sets the extension's ID, so the
// user's Browser Bot kept changing ID. A copy with its own data folder now keeps its extension there.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const installer = require('../electron/browser-ext-installer');
const realHome = os.userInfo().homedir;

test('only a copy with its own data folder, in the real home, gets a folder of its own', () => {
  const own = path.join(os.tmpdir(), 'akron-own-profile', '.autobot');
  assert.strictEqual(installer.profileExtensionDir({ env: { AUTOBOT_HOME: own }, homeDir: realHome }), path.join(own, 'browser-bot-extension'));
  assert.strictEqual(installer.profileExtensionDir({ env: { AUTOBOT_HOME: path.join(realHome, '.autobot') }, homeDir: realHome }), '', 'the main profile keeps the shared folders');
  assert.strictEqual(installer.profileExtensionDir({ env: {}, homeDir: realHome }), '');
  assert.strictEqual(installer.profileExtensionDir({ env: { AUTOBOT_HOME: own }, homeDir: '/tmp/akron-fake-home' }), '', 'a stand-in home is a simulation');
});

test('a copy with its own AUTOBOT_HOME syncs into it and writes nothing else (no shared or legacy folder)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ext-own-'));
  const own = path.join(tmp, '.autobot');
  const writes = [];
  const guard = (fn) => (p, ...rest) => {
    const abs = path.resolve(String(p));
    writes.push(abs);
    if (!abs.startsWith(path.resolve(tmp) + path.sep) && abs !== path.resolve(tmp)) throw new Error('write outside the temp folder: ' + abs);
    return fn(p, ...rest);
  };
  const fsMod = {
    ...fs,
    writeFileSync: guard(fs.writeFileSync),
    mkdirSync: guard(fs.mkdirSync),
    copyFileSync: (src, dst, ...rest) => guard((d, ...r) => fs.copyFileSync(src, d, ...r))(dst, ...rest),
  };
  try {
    const res = installer.syncStandaloneExtension({
      env: { AUTOBOT_HOME: own },
      homeDir: realHome,
      platform: 'darwin',
      keyPath: path.join(tmp, 'key.pem'),
      fsMod,
    });
    assert.strictEqual(res.ok, true, JSON.stringify(res));
    assert.strictEqual(res.extensionDir, path.join(own, 'browser-bot-extension'));
    assert.deepStrictEqual(res.syncedExtraDirs, []);
    assert.ok(fs.existsSync(path.join(res.extensionDir, 'manifest.json')));
    assert.ok(writes.length > 0 && writes.every((w) => w.startsWith(path.resolve(tmp))), 'every write stayed in the temp folder');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('the bridge syncs with the defaults, so a test run (AUTOBOT_HOME in temp) never reaches the real folders', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'extbridge.js'), 'utf8');
  assert.match(src, /installer\.syncStandaloneExtension\(\);/);
  // The sealed environment itself is built in test/helpers/sealed-env.js (shared with a test file run alone).
  const runner = fs.readFileSync(path.join(__dirname, 'helpers', 'sealed-env.js'), 'utf8');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'scripts', 'run-tests.js'), 'utf8'), /sealedEnv\(process\.env, \{ root, realHome, keepHome \}\)/);
  // Item 46t: the runner seals the whole home too, so even the shared folders a main-profile sync
  // writes (~/Applications, ~/Documents) land in the temp home.
  assert.match(runner, /HOME: home,/);
  assert.match(runner, /AUTOBOT_HOME: sub\('\.autobot'\)/);
});
