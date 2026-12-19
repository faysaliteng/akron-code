'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 9 Dec 2026: "akron tiny will be always on server and the local app will be lighter".
// The app no longer downloads, installs or runs a model: no 1.56 GB file, no node-llama-cpp,
// no helper process, no idle clock (this replaces the item 46r resource-diet tests). The router
// it uses can come from the Tiny server, trained on every user's shared examples.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-tiny-server-test-'));
test.after(() => fs.rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }));
const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('the app has no local model: nothing downloads, installs or starts one', () => {
  const src = read('electron', 'akron-tiny.js');
  assert.doesNotMatch(src, /require\('node:child_process'\)|import\('node-llama-cpp'\)|https:\/\/huggingface\.co|\bspawn\(/);
  assert.match(src, /'\/api\/app\/tiny\/complete'/);
  const ipc = read('electron', 'ipc', 'ipc-features.js');
  assert.doesNotMatch(ipc, /akronTiny\.(install|start|setIdleMinutes|configure)\(/);
  assert.match(ipc, /akronTiny\.cleanupLocalModel\(\)/);
  const card = read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx');
  assert.doesNotMatch(card, /akron-tiny-install|akron-tiny-idle|Download Akron Tiny/);
  assert.match(card, /On · Akron&apos;s server|On · Akron's server/);
  const pkg = JSON.parse(read('package.json'));
  assert.ok(!JSON.stringify(pkg.dependencies || {}).includes('node-llama-cpp'), 'not shipped with the app either');
});

test('Network & Privacy lists the Tiny server and can turn it off', () => {
  const np = require('../electron/net-policy');
  assert.equal(np.allowed('tinyServer', {}), true);
  assert.equal(np.allowed('tinyServer', { net_tinyServer: false }), false);
  assert.equal(np.allowed('tinyServer', { localOnly: true }), false);
});

test('the shared router: saved and loaded as JSON, used before the one trained here', async () => {
  const router = require('../electron/tiny-router');
  router._resetServerRouter();
  const model = router.train([{ text: 'hello there', plan: 'chat' }, { text: 'refactor the payment module and add tests across services', plan: 'team' }], { epochs: 20 });
  const json = router.serialize(model, { version: 'v-test-1', trainedAt: '2026-12-09T00:00:00Z' });
  let asked = 0;
  const call = async (m, p) => { asked += 1; assert.equal(m, 'GET'); assert.equal(p, '/api/app/tiny/router'); return JSON.parse(JSON.stringify(json)); };
  const r = await router.syncFromServer({ call });
  assert.deepEqual([r.ok, r.updated, r.version], [true, true, 'v-test-1']);
  assert.ok(fs.existsSync(path.join(process.env.AUTOBOT_HOME, 'akron-tiny', 'router.json')));
  assert.equal((await router.syncFromServer({ call })).updated, false, 'same version: nothing rewritten');
  assert.equal(asked, 2);
  assert.equal(router.current().version, 'v-test-1');
  assert.equal(router.predictNow('hello there').plan, 'chat');
  // A restart reads the saved file.
  router._resetServerRouter();
  assert.equal(router.current().version, 'v-test-1');
  // Refused shapes are ignored.
  assert.equal(router.deserialize({ format: 'other' }), null);
  assert.equal(router.deserialize({ ...json, plans: ['a', 'b'] }), null);
  assert.equal((await router.syncFromServer({ call, allowed: () => false })).error, 'network off');
});
