'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 1.8.3 Team admin round (docs/test-rounds/team-admin-1.8.3.md): an organisation that requires single sign-on answers
// sso_required to a code or password sign-in, and the app had no other way in (the server's browser sign-in,
// /api/app/auth/link/start + /link/poll, was never used by the app). license.startLink / pollLink, the IPC channels and
// the sign-in screen's "Sign in with your browser" now use it.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-link-'));
process.env.AKRON_ACCOUNT_API = 'http://127.0.0.1:9';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const lic = require('../electron/license');

function fakeFetch(script) {
  const calls = [];
  const f = async (url, init) => {
    const p = new URL(url).pathname; const body = init && init.body ? JSON.parse(init.body) : null;
    calls.push({ p, body });
    const [status, j] = script(p, body, calls.length);
    return { ok: status >= 200 && status < 300, status, json: async () => j };
  };
  f.calls = calls;
  return f;
}
const mem = new Map();
const secretstore = { get: (k) => mem.get(k), set: (k, v) => mem.set(k, v), del: (k) => mem.delete(k) };

test('browser sign-in: start, pending, approved → signed in; the poll token never leaves the main process', async () => {
  let approved = false;
  const f = fakeFetch((p, body) => {
    if (p === '/api/app/auth/link/start') return [200, { user_code: 'ABCD-EFGH', poll_token: 'pt-secret', interval: 3, expires_in: 600, verification_url: 'http://127.0.0.1:9/app/link?code=ABCD-EFGH' }];
    if (p === '/api/app/auth/link/poll') {
      assert.strictEqual(body.poll_token, 'pt-secret');
      if (!approved) return [202, { status: 'pending' }];
      return [200, { token: 'akc_device', user: { email: 'sam@acme.test', name: 'Sam' }, license: { active: true, status: 'lifetime', plan: 'org_comp' } }];
    }
    return [404, { error: 'not_found' }];
  });
  lic.configure({ fetch: f, secretstore, isPackaged: false });
  const s = await lic.startLink();
  assert.strictEqual(s.ok, true);
  assert.strictEqual(s.userCode, 'ABCD-EFGH');
  assert.ok(!JSON.stringify(s).includes('pt-secret'), 'poll token not handed to the renderer');
  assert.ok(f.calls[0].body.device_id && f.calls[0].body.device_name);
  assert.deepStrictEqual(await lic.pollLink(), { ok: false, pending: true });
  approved = true;
  const done = await lic.pollLink();
  assert.strictEqual(done.ok, true);
  assert.strictEqual(mem.get('akron:account-token'), 'akc_device');
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(process.env.AUTOBOT_HOME, 'account.json'), 'utf8')).email, 'sam@acme.test');
  assert.strictEqual((await lic.pollLink()).code, 'no_link', 'used once');
});

test('browser sign-in: a verification URL on another origin is refused; denied ends the attempt', async () => {
  lic.configure({ fetch: fakeFetch(() => [200, { user_code: 'ABCD-EFGH', poll_token: 'x', verification_url: 'https://evil.example/app/link' }]), secretstore });
  assert.strictEqual((await lic.startLink()).ok, false);
  let n = 0;
  lic.configure({ fetch: fakeFetch((p) => (p.endsWith('/start') ? [200, { user_code: 'ABCD-EFGH', poll_token: 'y', verification_url: 'http://127.0.0.1:9/app/link?code=ABCD-EFGH' }] : (n++, [403, { error: 'denied' }]))), secretstore });
  assert.strictEqual((await lic.startLink()).ok, true);
  const r = await lic.pollLink();
  assert.strictEqual(r.code, 'denied');
  assert.match(r.message, /denied/);
  assert.strictEqual((await lic.pollLink()).code, 'no_link');
});

test('sign-in screen and preload use the browser sign-in, and switch to it on sso_required', () => {
  const gate = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'LicenseGate.jsx'), 'utf8');
  assert.match(gate, /licenseLinkStart/);
  assert.match(gate, /licenseLinkPoll/);
  assert.match(gate, /sso_required/);
  const preload = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(preload, /licenseLinkStart: \(\) => ipcRenderer\.invoke\('autobot:licenseLinkStart'\)/);
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  assert.match(ipc, /ipcMain\.handle\('autobot:licenseLinkPoll'/);
});
