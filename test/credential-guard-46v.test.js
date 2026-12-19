require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 46v, 4 Dec: the in-app preview showed a key through a symlink, because sandbox.js never exported its full check and
// the preview guard fell back to a name test. These tests build a throwaway home folder; nothing real is read.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sandbox = require('../electron/sandbox');
const winSec = require('../electron/window-security');

function withHome(fn) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cred-')));
  const saved = { HOME: process.env.HOME, AUTOBOT_HOME: process.env.AUTOBOT_HOME };
  process.env.HOME = root;
  process.env.AUTOBOT_HOME = path.join(root, '.autobot');
  const mk = (rel, body = 'x') => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
  const done = () => {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(root, { recursive: true, force: true });
  };
  let out;
  try { out = fn({ root, mk }); } catch (e) { done(); throw e; }
  if (out && typeof out.then === 'function') return out.finally(done);
  done(); return out;
}

test('the sandbox exports its full credential check, and the preview guard uses it', () => {
  assert.strictEqual(typeof sandbox.isProtectedCredentialPath, 'function');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'window-security.js'), 'utf8');
  assert.match(src, /sb\.isProtectedCredentialPath\(String\(targetPath\)\)/);
});

test('secrets are refused by path, through a symlink and through ..', () => {
  withHome(({ root, mk }) => {
    const key = mk('.autobot/master.key', 'k');
    const phone = mk('.autobot/phone-link.json', '{}');
    const settings = mk('.autobot/settings.json', '{}');
    const sshKey = mk('.ssh/my_server', 'PRIVATE');
    const sshPub = mk('.ssh/my_server.pub', 'ssh-ed25519 AAAA');
    const known = mk('.ssh/known_hosts', '');
    const release = mk('.config/akron-release/release-signing-ed25519.pem', 'PRIVATE');
    const backup = mk('.config/akron-backup/backup-key.pem', 'PRIVATE');
    const update = mk('.autobot/updates/AkronCode-9.9.9-arm64.zip', 'zip');
    const work = path.join(root, 'work'); fs.mkdirSync(work);
    const link = path.join(work, 'innocent.txt'); fs.symlinkSync(key, link);
    const sshLink = path.join(work, 'notes.md'); fs.symlinkSync(sshKey, sshLink);
    const project = mk('work/package.json', '{}');
    const dotdot = path.join(root, 'work', '..', '.autobot', 'sessions', '..', 'master.key');

    for (const p of [key, phone, sshKey, release, backup, update, link, sshLink, dotdot]) {
      assert.strictEqual(sandbox.isProtectedCredentialPath(p), true, `should be protected: ${p}`);
      assert.strictEqual(winSec.isBlockedCredentialTarget(p), true, `preview should refuse: ${p}`);
      assert.notStrictEqual(sandbox.isReadAllowed(p), true, `agent read should be refused: ${p}`);
      assert.notStrictEqual(sandbox.isWriteAllowed(p), true, `agent write should be refused: ${p}`);
    }
    for (const p of [settings, sshPub, known, project]) {
      assert.strictEqual(sandbox.isProtectedCredentialPath(p), false, `should stay open: ${p}`);
      assert.strictEqual(winSec.isBlockedCredentialTarget(p), false, `preview should allow: ${p}`);
    }
  });
});

test('an AUTOBOT_HOME set after load is still protected', () => {
  withHome(({ root, mk }) => {
    process.env.AUTOBOT_HOME = path.join(root, 'elsewhere');
    const key = mk('elsewhere/secrets.json', '{}');
    assert.strictEqual(sandbox.isProtectedCredentialPath(key), true);
  });
});

test('the in-app browser and preview sessions refuse key-store files on every file: load', async () => {
  await withHome(async ({ root, mk }) => {
    const key = mk('.autobot/phone-link.json', '{"secret":"s"}');
    const page = mk('work/index.html', '<h1>hi</h1>');
    const link = path.join(root, 'work', 'notes.json'); fs.symlinkSync(key, link);
    let handler = null; const fetched = [];
    const ses = { protocol: { handle: (scheme, fn) => { assert.strictEqual(scheme, 'file'); handler = fn; } } };
    const net = { fetch: async (url, opts) => { fetched.push([url, opts]); return new Response('ok'); } };
    assert.strictEqual(winSec.guardSessionFileLoads(ses, net), true);
    assert.strictEqual(winSec.guardSessionFileLoads(ses, net), false, 'a session is guarded once');
    const { pathToFileURL } = require('node:url');
    for (const p of [key, link]) {
      const r = await handler({ url: pathToFileURL(p).href });
      assert.strictEqual(r.status, 403, p);
      assert.match(await r.text(), /keeps this file private/);
    }
    const bad = await handler({ url: 'file://evil.example/share/x' });
    assert.strictEqual(bad.status, 400);
    const ok = await handler({ url: pathToFileURL(page).href });
    assert.strictEqual(ok.status, 200);
    assert.deepStrictEqual(fetched, [[pathToFileURL(page).href, { bypassCustomProtocolHandlers: true }]]);
  });
});

test('main installs the file guard for web views, and never on the app\'s own session', () => {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.match(main, /winSec\.installWebviewFileGuard\(app, \{ session, net: require\('electron'\)\.net \}\)/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'window-security.js'), 'utf8');
  assert.match(src, /wc\.session === session\.defaultSession\) return/);
  for (const part of ['persist:autobot', 'persist:autobot-isolated', 'persist:akron-live-preview']) assert.ok(winSec.WEBVIEW_PARTITIONS.includes(part));
  const pane = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'browser', 'BrowserPaneView.jsx'), 'utf8');
  assert.match(pane, /'persist:autobot' : 'persist:autobot-isolated'/);
  const prev = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'preview', 'previewHelpers.js'), 'utf8');
  assert.match(prev, /PREVIEW_PARTITION = 'persist:akron-live-preview'/);
});
