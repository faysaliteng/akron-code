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
    updateCheck: ['ipc/ipc-features-2.js'], // ipc-features.js split in two on 2 Dec 2026; hunt 45: main.js's second scheduler removed
    runtimeUpdates: ['ipc/ipc-runtimes.js'],
    parts: ['parts.js'], // Git, Python, Node.js, language servers and video tools, when something needs them
    modelCatalog: ['main.js', 'ipc/ipc-oauth-models.js'],
    webSearch: ['tools.js'],
    webFetch: ['tools.js'],
    linkPreviews: ['ipc/ipc-windows-extensions.js'],
    keylessMedia: ['media-gen.js'],
    connectorIcons: ['mcpregistry.js'], // the icons themselves are loaded by the window: test/connector-icons-switch.test.js
    mcpAutoConnect: ['mcp-autoconnect.js'], // moved out of main.js on 11 Dec (first chat no longer waits on start-up)
    managedRouter: ['ipc/ipc-features.js', 'ipc/ipc-features-2.js'],
    tinyShare: ['ipc/ipc-features.js'], // Akron Tiny sharing (item 11)
    tinyServer: ['akron-tiny.js', 'ipc/ipc-features.js'], // Akron Tiny on the server (9 Dec 2026)
    // Roadmap Phase 9 (11 Dec 2026): the connections that were not listed before
    lightPackages: ['light-setup.js'],
    phoneRelay: ['phone-link.js', 'phone-invite.js'],
    remoteSignin: ['remote-signin.js'],
    pushChannels: ['push-channels.js'],
    crashReports: ['debug-logger.js', 'crash-report.js'],
    pluginReviews: ['plugin-reviews.js'], // marketplace ratings and reviews (roadmap Phase 11)
    tempMail: ['ipc/ipc-swoopdive.js'], // SwoopDive's temporary address for a sign-up
    docsIndexing: ['docs-index.js'], // @docs crawler (Cursor parity, 11 Dec 2026)
    settingsSync: ['settings-sync.js'], // settings sync between machines (Cursor parity)
    slackReplies: ['slack-reply.js'], // Slack thread replies for webhook automations
    linearAgent: ['linear-agent.js'], // Linear "assign to Akron": polling and issue comments
    bugbotRelay: ['bugbot-relay.js'], // BugBot through akroncode.dev (no open port)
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

test('every Akron-made connection is listed: relay, remote sign-in, push, light installer, crash collector, Report a Problem', () => {
  const ids = np.CONNECTIONS.map((c) => c.id);
  for (const id of ['phoneRelay', 'remoteSignin', 'pushChannels', 'lightPackages', 'crashReports']) assert.ok(ids.includes(id), id);
  const relay = np.CONNECTIONS.find((c) => c.id === 'phoneRelay');
  assert.match(relay.hosts.join(' '), /wss:\/\/akroncode\.dev\/v1\/relay/);
  assert.match(relay.sends, /end-to-end encrypted/);
  const crash = np.CONNECTIONS.find((c) => c.id === 'crashReports');
  assert.match(crash.hosts.join(' '), /akroncode\.dev \(\/api\/crash\)/);
  assert.match(crash.when, /off by default/);
  assert.match(crash.sends, /Never prompts, code, file contents/);
  assert.ok(np.ALWAYS.some((c) => /Report a Problem/.test(c.label) && /akroncode\.dev\/contact/.test(c.hosts.join(' '))));
  // The old wording said Akron has no telemetry at all; crash reports are opt-in, and it says so.
  const tele = np.ALWAYS.find((c) => /telemetry/i.test(c.label));
  assert.doesNotMatch(tele.when, /has no telemetry/);
  assert.match(tele.when, /opt-in crash reports/);
  assert.ok(!np.ALWAYS.some((c) => /Debug log upload/.test(c.label)), 'the collector row is a switch now');
  const card = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'NetworkPrivacyCard.jsx'), 'utf8');
  assert.doesNotMatch(card, /Akron has no telemetry/);
  assert.match(card, /crash reports are sent only if you turn them on/);
});

test('switched off, each new connection stays quiet', async () => {
  np._setFeaturesSource(() => ({ net_phoneRelay: false, net_remoteSignin: false, net_pushChannels: false, net_lightPackages: false, net_crashReports: false }));
  try {
    // phone relay: no socket is opened
    let opened = 0;
    const link = require('../electron/phone-link').createPhoneLink({ wsFactory: () => { opened++; return { on() {}, close() {} }; } });
    link.start();
    await new Promise((r) => setTimeout(r, 30));
    assert.strictEqual(opened, 0);
    assert.match(link.status().error, /"Remote Control phone relay" switch is off/);
    link.stop();
    // remote sign-in: no call to akroncode.dev
    const calls = [];
    const timers = { setTimeout: () => 0, clearTimeout: () => {} };
    const rs = require('../electron/remote-signin').createRemoteSignin({ call: async (m, p) => { calls.push(p); return { requests: [] }; }, readPairing: () => null, ask: async () => false, timers });
    rs.start();
    await new Promise((r) => setTimeout(r, 10));
    assert.deepStrictEqual(calls, []);
    assert.match(rs.status().error, /turned off|switch is off/);
    // push alerts: nothing sent, even a test send
    const sent = [];
    const os = require('os');
    const storePath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'np-push-')), 'push.json');
    const push = require('../electron/push-channels');
    push.saveConfig({ enabled: true, webhook: { enabled: true, url: 'https://example.invalid/hook' } }, storePath);
    const r = await push.sendPushAlert({ storePath, force: true, transportFn: async (...a) => { sent.push(a); return { ok: true }; } });
    assert.strictEqual(r.skipped, 'net_off');
    assert.strictEqual(sent.length, 0);
    // light installer: blocked before any request
    let fetched = 0;
    const setup = require('../electron/light-setup').createLightSetup({ root: fs.mkdtempSync(path.join(os.tmpdir(), 'np-light-')), fetch: async () => { fetched++; throw new Error('no'); }, keys: { ensure: () => ({}) } });
    const st = await setup.start();
    assert.strictEqual(fetched, 0);
    assert.strictEqual(st.code, 'blocked');
    assert.match(st.error, /"Light installer package downloads" switch is off/);
    // crash collector: refused before any request
    const dl = require('../electron/debug-logger');
    const res = await dl.postToCollector({ kind: 'crash' });
    assert.strictEqual(res.ok, false);
    assert.strictEqual(res.blocked, true);
  } finally { np._setFeaturesSource(null); }
});
