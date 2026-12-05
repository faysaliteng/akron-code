'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Network & Privacy: every optional connection has a switch, Local-only turns them
// all off, and each switch is enforced where the connection is made.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const np = require('../electron/net-policy');

test('defaults on; a switch turns one off; Local-only turns all optional ones off', () => {
  assert.strictEqual(np.allowed('webSearch', {}), true);
  assert.strictEqual(np.allowed('webSearch', { net_webSearch: false }), false);
  assert.strictEqual(np.allowed('updateCheck', { net_webSearch: false }), true);
  for (const c of np.CONNECTIONS) assert.strictEqual(np.allowed(c.id, { localOnly: true }), false, c.id);
  assert.strictEqual(np.allowed('unknown-thing', { localOnly: true }), true, 'unlisted ids are not blocked by accident');
  const l = np.list({ net_keylessMedia: false });
  assert.strictEqual(l.optional.find((c) => c.id === 'keylessMedia').on, false);
  assert.ok(l.always.some((c) => /telemetry/i.test(c.label)));
});

test('every switch is enforced at the place the connection is made', () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8');
  const sites = {
    updateCheck: ['ipc/ipc-features-2.js', 'main.js'], // ipc-features.js split in two on 2 Dec 2026
    runtimeUpdates: ['ipc/ipc-runtimes.js'],
    modelCatalog: ['main.js', 'ipc/ipc-oauth-models.js'],
    webSearch: ['tools.js'],
    webFetch: ['tools.js'],
    linkPreviews: ['ipc/ipc-windows-extensions.js'],
    keylessMedia: ['media-gen.js'],
    mcpAutoConnect: ['main.js'],
    managedRouter: ['ipc/ipc-features.js', 'ipc/ipc-features-2.js'],
    tinyShare: ['ipc/ipc-features.js'], // Akron Tiny sharing (item 11)
  };
  for (const c of np.CONNECTIONS) {
    assert.ok(sites[c.id], `${c.id} has an enforcement site listed in this test`);
    for (const f of sites[c.id]) assert.match(read(f), new RegExp(`allowed\\('${c.id}'\\)`), `${c.id} enforced in ${f}`);
  }
});

test('the update scheduler skips its check when switched off', async () => {
  const { createUpdateScheduler } = require('../electron/updater');
  let calls = 0;
  const s = createUpdateScheduler({ checkFn: async () => { calls++; return { ok: true }; }, shouldRun: () => false });
  const r = await s.runOnce();
  assert.strictEqual(calls, 0);
  assert.strictEqual(r.skipped, true);
});
