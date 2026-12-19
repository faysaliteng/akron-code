'use strict';
require('./helpers/seal-home');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const osSandbox = require('../electron/os-sandbox');
const sandbox = require('../electron/sandbox');
const store = require('../electron/store');

const home = os.homedir();
const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt-ws-'));
fs.mkdirSync(path.join(ws, '.git', 'hooks'), { recursive: true });
fs.writeFileSync(path.join(ws, '.git', 'config'), '');
process.on('exit', () => { try { fs.rmSync(ws, { recursive: true, force: true }); } catch (_) {} });
const autobot = path.resolve(process.env.AUTOBOT_HOME || path.join(home, '.autobot'));

test('Seatbelt: every profile denies reads of Akron secrets, default keeps ~/.ssh readable', () => {
  for (const profile of ['workspace-write', 'read-only', 'strict-isolated']) {
    const sb = osSandbox.buildSeatbeltProfile({ cwd: ws, profile });
    for (const f of ['secrets.json', 'master.key', 'oauth.json', 'provider-oauth.json', 'account.json', 'phone-link.json', 'freellm.json', 'environments.json']) {
      assert.ok(sb.includes(`(deny file-read* (subpath "${path.join(autobot, f)}"))`), `${profile} ${f}`);
    }
    assert.ok(sb.includes(`(deny file-read* (subpath "${path.join(autobot, 'updates')}"))`));
  }
  const def = osSandbox.buildSeatbeltProfile({ cwd: ws, profile: 'workspace-write' });
  assert.ok(!def.includes(`(deny file-read* (subpath "${path.join(home, '.ssh')}"))`));
  assert.ok(!def.includes(`(deny file-read* (subpath "${path.join(home, '.aws')}"))`));
});

test('Seatbelt: strict-isolated also denies third-party credential and browser reads', () => {
  const sb = osSandbox.buildSeatbeltProfile({ cwd: ws, profile: 'strict-isolated' });
  for (const p of ['.ssh', '.aws', '.gnupg', '.config/gcloud', '.kube', '.docker/config.json', '.netrc', '.npmrc', '.pypirc',
    'Library/Application Support/Google/Chrome', 'Library/Application Support/BraveSoftware', 'Library/Application Support/Firefox',
    'Library/Application Support/Microsoft Edge', 'Library/Keychains', '.mozilla', '.config/google-chrome', '.config/chromium', '.config/BraveSoftware']) {
    assert.ok(sb.includes(`(deny file-read* (subpath "${path.join(home, p)}"))`), p);
  }
  assert.ok(sb.includes('(deny network*)'));
});

test('Seatbelt: write denies for secrets, ~/.ssh, autostart and shell rc files come after the allows; .git entry denied', () => {
  const sb = osSandbox.buildSeatbeltProfile({ cwd: ws, profile: 'workspace-write' });
  const allowIdx = sb.indexOf(`(allow file-write* (subpath "${path.resolve(ws)}"))`);
  assert.ok(allowIdx >= 0);
  const targets = [path.join(home, '.ssh'), path.join(home, 'Library', 'LaunchAgents'), path.join(home, '.config', 'autostart'),
    ...['.zshrc', '.bashrc', '.bash_profile', '.profile', '.zprofile'].map((f) => path.join(home, f)),
    path.join(autobot, 'provider-oauth.json'), path.join(autobot, 'updates')];
  for (const t of targets) {
    const i = sb.indexOf(`(deny file-write* (subpath "${t}"))`);
    assert.ok(i > allowIdx, t);
  }
  const gitIdx = sb.indexOf(`(deny file-write* (literal "${path.join(path.resolve(ws), '.git')}"))`);
  assert.ok(gitIdx > allowIdx, '.git entry itself');
});

test('home folder, its parents and roots are refused as the write root', () => {
  for (const bad of [home, path.dirname(home), '/']) {
    assert.throws(() => osSandbox.buildSeatbeltProfile({ cwd: bad, profile: 'workspace-write' }), (e) => e.code === 'SANDBOX_CWD_TOO_BROAD' && /home folder/.test(e.message));
    assert.throws(() => osSandbox.buildBwrapArgs('echo', { cwd: bad, profile: 'strict-isolated' }), { code: 'SANDBOX_CWD_TOO_BROAD' });
    assert.throws(() => osSandbox.wrapWithProfile('echo', { cwd: bad, profile: 'workspace-write', platform: 'linux' }), { code: 'SANDBOX_CWD_TOO_BROAD' });
  }
  assert.throws(() => osSandbox.assertCwdWritable('C:\\', 'win32'), { code: 'SANDBOX_CWD_TOO_BROAD' });
  assert.doesNotThrow(() => osSandbox.buildSeatbeltProfile({ cwd: ws, profile: 'workspace-write' }));
  // read-only grants no write root, so a home cwd is fine there
  assert.doesNotThrow(() => osSandbox.buildSeatbeltProfile({ cwd: home, profile: 'read-only' }));
});

test('bwrap args: tmpfs over denied dirs, /dev/null over denied files, ro-bind for write denies, only when they exist', () => {
  const autoDir = path.join(autobot, 'updates');
  fs.mkdirSync(autoDir, { recursive: true });
  fs.writeFileSync(path.join(autobot, 'secrets.json'), '{}');
  fs.mkdirSync(path.join(home, '.ssh'), { recursive: true });
  const has = (args, ...seq) => args.some((_, i) => seq.every((v, j) => args[i + j] === v));

  const strict = osSandbox.buildBwrapArgs('echo hi', { cwd: ws, profile: 'strict-isolated', netAllowed: false });
  assert.ok(has(strict, '--tmpfs', autoDir));
  assert.ok(has(strict, '--ro-bind', '/dev/null', path.join(autobot, 'secrets.json')));
  assert.ok(has(strict, '--tmpfs', path.join(home, '.ssh')));
  assert.ok(!strict.includes(path.join(home, '.kube')), 'nonexistent path not mounted');
  assert.ok(has(strict, '--ro-bind', path.join(ws, '.git'), path.join(ws, '.git')));
  assert.ok(has(strict, '--ro-bind', path.join(ws, '.git', 'config'), path.join(ws, '.git', 'config')));
  assert.ok(strict.includes('--unshare-net'));

  // default profile keeps ~/.ssh readable but denies Akron secrets
  const def = osSandbox.buildBwrapArgs('echo hi', { cwd: ws, profile: 'workspace-write' });
  assert.ok(!has(def, '--tmpfs', path.join(home, '.ssh')));
  assert.ok(has(def, '--ro-bind', '/dev/null', path.join(autobot, 'secrets.json')));
  assert.ok(!def.includes('--unshare-net'));

  // user denyRead / denyWrite
  const dr = path.join(ws, 'priv'); fs.mkdirSync(dr, { recursive: true });
  const dw = path.join(ws, 'keep.txt'); fs.writeFileSync(dw, 'x');
  const u = osSandbox.buildBwrapArgs('x', { cwd: ws, profile: 'workspace-write', denyRead: [dr], denyWrite: [dw] });
  assert.ok(has(u, '--tmpfs', dr));
  assert.ok(has(u, '--ro-bind', dw, dw));
});

test('strict-isolated fails closed without an OS sandbox; other profiles carry a note', () => {
  assert.throws(() => osSandbox.wrapWithProfile('echo', { cwd: ws, profile: 'strict-isolated', platform: 'freebsd' }), (e) => e.code === 'SANDBOX_UNAVAILABLE' && /not run/.test(e.message));
  const w = osSandbox.wrapWithProfile('echo', { cwd: ws, profile: 'workspace-write', platform: 'freebsd' });
  assert.equal(w.sandboxed, false);
  assert.equal(w.note, 'OS sandbox unavailable — ran unsandboxed');
  if (!osSandbox.detectCapabilities('linux').available) {
    const l = osSandbox.wrapWithProfile('echo', { cwd: ws, profile: 'workspace-write', platform: 'linux' });
    assert.equal(l.note, 'OS sandbox unavailable — ran unsandboxed');
    assert.throws(() => osSandbox.wrapWithProfile('echo', { cwd: ws, profile: 'strict-isolated', platform: 'linux' }), { code: 'SANDBOX_UNAVAILABLE' });
  }
});

test('wrapShell uses the OS wrap whenever a profile is saved (no osEnforce), and refuses a home cwd', () => {
  const real = store.getSettings;
  store.getSettings = () => ({ sandbox: { enabled: true, profile: 'workspace-write' } });
  try {
    const w = sandbox.wrapShell('echo hi', { cwd: ws });
    assert.ok(w.backend, 'went through wrapWithProfile, not the legacy profile');
    if (process.platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) {
      assert.equal(w.backend, 'seatbelt');
      assert.match(w.seatbeltProfile, /\(deny file-write\*\)/);
    } else if (!w.sandboxed) {
      assert.ok(w.note);
    }
    assert.throws(() => sandbox.wrapShell('echo hi', { cwd: home }), { code: 'SANDBOX_CWD_TOO_BROAD' });
  } finally { store.getSettings = real; }
});
