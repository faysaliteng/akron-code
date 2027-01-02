'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 11: sharing Akron Tiny's examples with akroncode.dev (electron/tiny-share.js).
// A temporary AUTOBOT_HOME: the real ~/.autobot/tiny-dataset is never read or written.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'tiny-share-'));
process.env.AKRON_TINY_DATA = 'on';
const ds = require('../electron/tiny-dataset');
const share = require('../electron/tiny-share');
assert.ok(ds.dir().startsWith(process.env.AUTOBOT_HOME), 'test home only');

const fakeServer = () => {
  const calls = [];
  let stored = 0;
  const call = async (method, p, body) => {
    calls.push({ method, path: p, n: body && body.samples ? body.samples.length : 0, body });
    if (method === 'DELETE') { const d = stored; stored = 0; return { deleted: d }; }
    stored += body.samples.length;
    return { accepted: body.samples.length, rejected: 0, stored, full: false };
  };
  return { calls, call };
};

test('nothing is sent while sharing is off, or without an account', async () => {
  for (let i = 0; i < 3; i += 1) ds.add({ kind: 'turn', own: true, prompt: 'write tests ' + i }, { now: Date.UTC(2026, 11, 2, 9, i) });
  const srv = fakeServer();
  assert.equal(share.status().share, false);
  const r = await share.uploadNow({ call: srv.call });
  assert.equal(r.skipped, 'sharing is off');
  share.setSharing(true);
  const r2 = await share.uploadNow({ call: srv.call, signedIn: () => false });
  assert.equal(r2.ok, false);
  assert.equal(srv.calls.length, 0);
  assert.match(share.status().lastError, /Sign in/);
});

test('pending records go out in batches, once each; new ones follow later', async () => {
  for (let i = 3; i < 450; i += 1) ds.add({ kind: 'turn', own: true, prompt: 'refactor module ' + i }, { now: Date.UTC(2026, 11, 2, 10, 0, i) });
  share.setSharing(true);
  assert.equal(share.status().pending, 450);
  const srv = fakeServer();
  const r = await share.uploadNow({ call: srv.call, signedIn: () => true });
  assert.equal(r.ok, true);
  assert.equal(r.sent, 450);
  assert.deepEqual(srv.calls.map((c) => c.n), [share.BATCH, share.BATCH, 50], 'batches of at most 200');
  assert.ok(srv.calls.every((c) => c.path === '/api/app/tiny/samples' && c.method === 'POST'));
  assert.equal(srv.calls[0].body.samples[0].prompt, 'write tests 0', 'oldest first, the recorded record as is');
  assert.equal(share.status().pending, 0);
  assert.equal(share.status().sharedTotal, 450);
  const again = await share.uploadNow({ call: srv.call, signedIn: () => true });
  assert.equal(again.sent, 0, 'nothing sent twice');
  ds.add({ kind: 'recap', recent: 'a', summary: 'b' }, { now: Date.UTC(2026, 11, 2, 11) });
  const more = await share.uploadNow({ call: srv.call, signedIn: () => true });
  assert.equal(more.sent, 0, 'a recap holds the reply too: it stays on this computer');
  assert.equal(share.status().pending, 0);
  ds.add({ kind: 'turn', own: true, prompt: 'and one more request' }, { now: Date.UTC(2026, 11, 2, 11, 1) });
  assert.equal((await share.uploadNow({ call: srv.call, signedIn: () => true })).sent, 1);
});

test('a failed upload keeps the records for the next try; delete removes the shared ones and stops sharing', async () => {
  ds.add({ kind: 'turn', own: true, prompt: 'one more' }, { now: Date.UTC(2026, 11, 2, 12) });
  const down = async () => { const e = new Error('HTTP 503'); e.status = 503; throw e; };
  const r = await share.uploadNow({ call: down, signedIn: () => true });
  assert.equal(r.ok, false);
  assert.equal(share.status().pending, 1);
  assert.match(share.status().lastError, /tries again later/);
  const out = async () => { const e = new Error('invalid_token'); e.status = 401; throw e; };
  await share.uploadNow({ call: out, signedIn: () => true });
  assert.match(share.status().lastError, /Signed out/);
  const srv = fakeServer();
  await share.uploadNow({ call: srv.call, signedIn: () => true });
  assert.equal(share.status().pending, 0);
  const d = await share.deleteShared({ call: srv.call });
  assert.equal(d.deleted, 1);
  assert.equal(share.status().share, false);
  assert.equal(share.status().sharedTotal, 0, 'the panel no longer says anything is shared');
  assert.equal(srv.calls.at(-1).method, 'DELETE');
  share.setSharing(true);
  assert.equal(share.status().pending, 0, 'deleted examples are not sent again');
  share.setSharing(false);
});

test('the local recorder switch is not touched by sharing', () => {
  const before = fs.readFileSync(path.join(ds.dir(), 'share.json'), 'utf8');
  ds.setCollecting(false);
  assert.equal(fs.readFileSync(path.join(ds.dir(), 'share.json'), 'utf8'), before, 'own state file');
  ds.setCollecting(true);
});

test('account calls send JSON headers only with a body (an empty JSON DELETE is refused by the server)', async () => {
  const lic = require('../electron/license');
  const seen = [];
  lic.configure({
    secretstore: { get: () => 'akc_test_token_for_headers_only', set: () => {}, del: () => {} },
    version: '9.9.9',
    fetch: async (url, opts) => { seen.push({ url, opts }); return { ok: true, status: 200, json: async () => ({ deleted: 0 }) }; },
  });
  await lic.authedCall('DELETE', '/api/app/tiny/samples');
  await lic.authedCall('POST', '/api/app/tiny/samples', { samples: [{ kind: 'turn' }] });
  assert.equal(seen[0].opts.method, 'DELETE');
  assert.equal(seen[0].opts.headers['content-type'], undefined);
  assert.equal(seen[0].opts.body, undefined);
  assert.equal(seen[0].opts.headers.authorization, 'Bearer akc_test_token_for_headers_only');
  assert.equal(seen[0].opts.headers['x-akron-app-version'], '9.9.9');
  assert.equal(seen[1].opts.headers['content-type'], 'application/json');
});

test('Network & Privacy lists the connection, and Local-only or its switch stops it', async () => {
  const np = require('../electron/net-policy');
  const row = np.CONNECTIONS.find((c) => c.id === 'tinyShare');
  assert.ok(row && row.hosts.includes('akroncode.dev'));
  assert.equal(np.allowed('tinyShare', { localOnly: true }), false);
  assert.equal(np.allowed('tinyShare', { net_tinyShare: false }), false);
  ds.add({ kind: 'turn', own: true, prompt: 'blocked by policy' }, { now: Date.UTC(2026, 11, 2, 13) });
  share.setSharing(true);
  let called = false;
  const r = await share.uploadNow({ call: async () => { called = true; return {}; }, signedIn: () => true, allowed: () => false });
  assert.equal(r.skipped, 'network off');
  assert.equal(called, false);
  share.setSharing(false);
});
