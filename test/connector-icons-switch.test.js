'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// "Connector icons and directory" in Network & Privacy: with the switch off, or Local-only on, the lists of connectors
// and plugins ask nobody for an icon, and the directory of connectors is not fetched.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const np = require('../electron/net-policy');

const load = (n) => import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'connectorIcons.js')).href + `?${n}`);
const policy = (f) => ({ netPolicyList: async () => np.list(f) });

test('icons are loaded only when the policy has said yes', async () => {
  assert.equal(await (await load('a')).ask(policy({})), true);
  assert.equal(await (await load('b')).ask(policy({ net_connectorIcons: false })), false);
  assert.equal(await (await load('c')).ask(policy({ localOnly: true })), false);
  assert.equal(await (await load('d')).ask({}), true, 'a back end without the list');
  const e = await load('e');
  assert.equal(await e.ask({ netPolicyList: async () => { throw new Error('gone'); } }), null, 'no answer is no yes');
  assert.equal(await e.ask(policy({ localOnly: true })), false, 'and it is asked again');
});

test('a change in the settings counts at once, one made elsewhere the next time a list opens', async () => {
  const m = await load('f');
  let asked = 0; let f = {};
  const api = { netPolicyList: async () => { asked++; return np.list(f); } };
  assert.equal(await m.ask(api, 1000), true);
  assert.equal(await m.ask(api, 2000), true);
  assert.equal(asked, 1, 'forty cards ask once');
  m.policyChanged(np.list({ localOnly: true }));
  assert.equal(await m.ask(api, 3000), false);
  m.policyChanged(np.list({}));
  f = { net_connectorIcons: false };
  assert.equal(await m.ask(api, 9000), false);
});

test('the picture of a connector goes through the switch', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'ConnectorLogo.jsx'), 'utf8');
  assert.match(src, /fromWeb \? logoSources\(domain\) : \[\]/);
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.jsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
  const users = walk(path.join(__dirname, '..', 'src')).filter((p) => /logoSources\(/.test(fs.readFileSync(p, 'utf8'))).map((p) => path.basename(p)).sort();
  assert.deepEqual(users, ['ConnectorLogo.jsx', 'logos.js'], 'nobody else loads them');
});

test('the directory of connectors is not fetched with the switch off', async (t) => {
  const real = global.fetch; let asked = 0;
  global.fetch = async () => { asked++; return { ok: true, json: async () => ({ servers: [], metadata: {} }) }; };
  t.after(() => { global.fetch = real; np._setFeaturesSource(null); });
  const reg = require('../electron/mcpregistry');
  np._setFeaturesSource(() => ({ localOnly: true }));
  const r = await reg.refresh();
  assert.equal(r.ok, false); assert.match(r.error, /Connector icons and directory/); assert.equal(asked, 0);
  np._setFeaturesSource(() => ({}));
  assert.equal((await reg.refresh()).ok, true); assert.equal(asked, 1);
});
