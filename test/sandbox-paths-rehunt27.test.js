require('./helpers/seal-home');
require('./helpers/private-home');
// re-hunt 27: Win32 path aliases, NFD vs NFC on macOS, symlinked AUTOBOT_HOME in the folder-trust check.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sandbox = require('../electron/sandbox');

function asPlatform(plat, fn) {
  const d = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: plat, configurable: true });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', d); }
}
const n = sandbox.normalizeWinPath;

test('normalizeWinPath strips trailing dots/spaces, \\\\?\\ prefixes and :streams', () => {
  assert.strictEqual(n('C:\\Users\\me\\.ssh\\id_rsa.'), 'C:\\Users\\me\\.ssh\\id_rsa');
  assert.strictEqual(n('C:\\Users\\me\\.ssh.\\id_rsa'), 'C:\\Users\\me\\.ssh\\id_rsa');
  assert.strictEqual(n('C:\\Users\\me\\.ssh \\id_rsa . '), 'C:\\Users\\me\\.ssh\\id_rsa');
  assert.strictEqual(n('\\\\?\\C:\\Users\\me\\.ssh\\id_rsa'), 'C:\\Users\\me\\.ssh\\id_rsa');
  assert.strictEqual(n('\\\\?\\UNC\\srv\\share\\x.'), '\\\\srv\\share\\x');
  assert.strictEqual(n('C:\\Users\\me\\.autobot\\secrets.json::$DATA'), 'C:\\Users\\me\\.autobot\\secrets.json');
  assert.strictEqual(n('C:\\Users\\me\\.autobot\\secrets.json:s'), 'C:\\Users\\me\\.autobot\\secrets.json');
  assert.strictEqual(n('C:/Users/me/.ssh./id_rsa'), 'C:\\Users\\me\\.ssh\\id_rsa');
  assert.strictEqual(n('C:\\a\\..\\b\\.\\c'), 'C:\\a\\..\\b\\.\\c');
});

test('normal win32 project paths are unchanged', () => {
  assert.strictEqual(n('C:\\Users\\me\\proj\\src\\app.js'), 'C:\\Users\\me\\proj\\src\\app.js');
});

test('linux: no normalisation, paths with dots stay distinct', () => {
  asPlatform('linux', () => {
    const p = path.join(os.homedir(), 'proj.', 'a.txt');
    assert.strictEqual(sandbox.isProtectedCredentialPath(p), false);
    assert.strictEqual(sandbox.isWriteAllowed(p), true);
  });
});

test('darwin: NFD form of a protected path under a non-ASCII home is refused', () => {
  const realHome = os.homedir;
  const nfcHome = path.join(os.tmpdir(), 'h\u00e9llo-r27-' + process.pid);
  const nfdHome = nfcHome.normalize('NFD');
  const prevAb = process.env.AUTOBOT_HOME;
  os.homedir = () => nfcHome;
  delete process.env.AUTOBOT_HOME;
  try {
    asPlatform('darwin', () => {
      const secret = path.join(nfdHome, '.autobot', 'secrets.json');
      assert.strictEqual(sandbox.isProtectedCredentialPath(secret), true);
      assert.strictEqual(sandbox.isProtectedCredentialPath(path.join(nfdHome, '.ssh', 'id_rsa')), true);
      assert.strictEqual(sandbox.isProtectedCredentialPath(path.join(nfcHome, '.ssh', 'id_rsa')), true);
      assert.strictEqual(sandbox.isReadAllowed(secret).allowed, false);
      assert.strictEqual(sandbox.isWriteAllowed(path.join(nfdHome, '.autobot', 'project-trust.json')).allowed, false);
      assert.strictEqual(sandbox.isProtectedCredentialPath(path.join(nfdHome, 'proj', 'a.js')), false);
      assert.strictEqual(sandbox.isWriteAllowed(path.join(nfdHome, 'proj', 'a.js')), true);
    });
  } finally {
    os.homedir = realHome;
    if (prevAb === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevAb;
  }
});

test('fold: NFC + lower on darwin/win32, exact on linux', () => {
  asPlatform('darwin', () => assert.strictEqual(sandbox.fold('E\u0301X'), '\u00e9x'));
  asPlatform('linux', () => assert.strictEqual(sandbox.fold('E\u0301X'), 'E\u0301X'));
});

test('project-trust record is protected through a symlinked AUTOBOT_HOME', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r27-'));
  const real = path.join(root, 'real'); fs.mkdirSync(real);
  const link = path.join(root, 'link'); fs.symlinkSync(real, link);
  const prev = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = link;
  try {
    // written through the real folder while AUTOBOT_HOME points at the link
    const r = sandbox.isWriteAllowed(path.join(real, 'project-trust.json'));
    assert.strictEqual(r.allowed, false);
    assert.strictEqual(sandbox.isWriteAllowed(path.join(link, 'project-trust.json')).allowed, false);
    assert.strictEqual(sandbox.isWriteAllowed(path.join(root, 'proj', 'x.txt')), true);
  } finally {
    if (prev === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
