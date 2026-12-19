require('./helpers/seal-home');
require('./helpers/private-home');
// re-hunt 26: credential and policy path checks ignore case on macOS/Windows (case-insensitive file systems).
const test = require('node:test');
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const sandbox = require('../electron/sandbox');

function asPlatform(plat, fn) {
  const d = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: plat, configurable: true });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', d); }
}
const home = () => os.homedir();
const blocked = (r) => r && r.allowed === false;

for (const plat of ['darwin', 'win32']) {
  test(`${plat}: case variants of credential paths are refused`, () => asPlatform(plat, () => {
    const cases = [
      path.join(home(), '.autobot', 'SECRETS.JSON'),
      path.join(home(), '.AUTOBOT', 'oauth.json'),
      path.join(home(), '.SSH', 'id_rsa'),
      path.join(home(), '.Aws', 'credentials'),
      path.join(home(), '.autobot', 'UPDATES', 'x.zip'),
    ];
    for (const c of cases) {
      assert.ok(blocked(sandbox.isWriteAllowed(c)), 'write ' + c);
      assert.ok(blocked(sandbox.isReadAllowed(c)), 'read ' + c);
    }
  }));
  test(`${plat}: public ssh files and normal paths stay allowed`, () => asPlatform(plat, () => {
    assert.strictEqual(sandbox.isReadAllowed(path.join(home(), '.SSH', 'id_rsa.PUB')), true);
    assert.strictEqual(sandbox.isReadAllowed(path.join(home(), '.ssh', 'known_hosts')), true);
    assert.strictEqual(sandbox.isWriteAllowed(path.join(home(), 'proj', 'src', 'a.js')), true);
  }));
}

test('linux stays case-sensitive for credentials', () => asPlatform('linux', () => {
  assert.strictEqual(sandbox.isWriteAllowed(path.join(home(), '.autobot', 'SECRETS.JSON')), true);
  assert.ok(blocked(sandbox.isWriteAllowed(path.join(home(), '.autobot', 'secrets.json'))));
}));

test('darwin: denyWrite glob and allowWrite match case-insensitively', () => asPlatform('darwin', () => {
  const store = require('../electron/store');
  const root = path.join(home(), 'proj');
  const orig = store.getSettings;
  store.getSettings = () => ({ sandbox: { enabled: true, filesystem: { denyWrite: ['**/.git/hooks/**'], allowWrite: [root] } } });
  try {
    assert.ok(blocked(sandbox.isWriteAllowed(path.join(root, '.GIT', 'Hooks', 'x'))));
    assert.ok(blocked(sandbox.isWriteAllowed(path.join(root, '.git', 'hooks', 'x'))));
    assert.strictEqual(sandbox.isWriteAllowed(path.join(root, 'SRC', 'a.js')), true);
    assert.strictEqual(sandbox.isWriteAllowed(path.join(root.toUpperCase(), 'a.js')), true);
    assert.ok(blocked(sandbox.isWriteAllowed(path.join(home(), 'other', 'a.js'))));
  } finally { store.getSettings = orig; }
}));
