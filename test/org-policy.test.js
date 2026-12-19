'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Own data folder: this file writes account.json, which parallel test files must not see.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-orgpolicy-'));
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const lic = require('../electron/license');
const op = require('../electron/org-policy');

const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const evil = crypto.generateKeyPairSync('ed25519');
function sign(payload, key = kp.privateKey) {
  const p = Buffer.from(JSON.stringify({ v: 1, uid: 1, em: 'mem@acme.test', did: 'dev-1', act: true, st: 'lifetime', pl: 'org_comp', end: 0, iat: Date.now(), ...payload })).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), key).toString('base64url');
}
const accountFile = () => path.join(process.env.AUTOBOT_HOME, 'account.json');
function writeAccount(signed, extra = {}) {
  fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });
  fs.writeFileSync(accountFile(), JSON.stringify({ email: 'mem@acme.test', deviceId: 'dev-1', license: { signed, active: true }, ...extra }));
  op.invalidate();
}
lic.configure({ testKey: PUB, isPackaged: false });

const POL = { v: 1, providers: ['anthropic', 'local'], local_only: false, blocked_hosts: ['api.bad.test'], disabled_tools: ['computer_use', 'shell'], connectors: 'list', connector_list: ['github', 'docker-mcp-toolkit'] };

test('org policy: read only from the signed licence for this device and account', () => {
  writeAccount(sign({ pol: POL }));
  assert.ok(op.active(), 'signed policy is active');
  assert.deepStrictEqual(op.current().disabled_tools, ['computer_use', 'shell']);
  // Forged signature, another device, another account, or a hand-edited cache: no policy, and no way to loosen one.
  writeAccount(sign({ pol: POL }, evil.privateKey));
  assert.strictEqual(op.current(), null);
  writeAccount(sign({ pol: POL, did: 'other' }));
  assert.strictEqual(op.current(), null);
  writeAccount(sign({ pol: POL }), { email: 'x@y.z' });
  assert.strictEqual(op.current(), null);
  const good = sign({ pol: POL });
  const [p, s] = good.split('.');
  const loosened = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, 'base64url')), pol: { providers: [] } })).toString('base64url') + '.' + s;
  writeAccount(loosened);
  assert.strictEqual(op.current(), null, 'an edited policy breaks the signature: the licence is refused, not loosened');
  assert.strictEqual(lic.decide(JSON.parse(fs.readFileSync(accountFile(), 'utf8')), Date.now(), [PUB]).reason, 'signed-out');
  writeAccount(sign({}));
  assert.strictEqual(op.current(), null, 'no pol claim = no policy');
  writeAccount(sign({ pol: { v: 1, providers: [], disabled_tools: [], connectors: 'any' } }));
  assert.strictEqual(op.current(), null, 'an empty policy is no policy');
});

test('org policy: tools — switched-off groups refused with the policy message', () => {
  const pol = op.normalize(POL);
  for (const name of ['Bash', 'PowerShell', 'mcp__workspace__bash', 'mcp__terminal__run_in_terminal', 'mcp__computer__click', 'mcp__computer__screenshot', 'computer_replay_desktop_skill']) {
    assert.match(op.blockedTool(name, {}, pol), /^Blocked by your organisation's policy/, name);
  }
  for (const name of ['Read', 'Write', 'Edit', 'Grep', 'WebFetch', 'ext_browser', 'Cd']) assert.strictEqual(op.blockedTool(name, {}, pol), '', name);
  const all = op.normalize({ disabled_tools: ['file_write', 'web', 'browser'] });
  assert.ok(op.blockedTool('Write', {}, all) && op.blockedTool('ApplyPatch', {}, all) && op.blockedTool('WebSearch', {}, all) && op.blockedTool('browser_click', {}, all) && op.blockedTool('ext_browser', {}, all));
  assert.strictEqual(op.blockedTool('Bash', {}, null), '', 'no policy = nothing blocked');
});

test('org policy: the tool runner refuses blocked tools (main process, not the renderer)', async () => {
  writeAccount(sign({ pol: POL }));
  const tools = require('../electron/tools');
  const r = await tools.runTool('Bash', { command: 'echo should-not-run' }, { cwd: process.env.AUTOBOT_HOME });
  const text = typeof r === 'string' ? r : r.content;
  assert.match(text, /^Blocked by your organisation's policy/);
  assert.ok(r.isError && r.policy);
  writeAccount(sign({}));
});

test('org policy: model providers — families, local-only, blocked hosts, filtering a turn', () => {
  const pol = op.normalize(POL);
  assert.strictEqual(op.familyOf({ oauthProvider: 'claude:me@x', model: 'claude-opus' }), 'anthropic');
  assert.strictEqual(op.familyOf({ oauthProvider: 'chatgpt:me', model: 'gpt-5' }), 'openai');
  assert.strictEqual(op.familyOf({ oauthProvider: 'antigravity:me' }), 'google');
  assert.strictEqual(op.familyOf({ baseURL: 'https://api.deepseek.com/v1' }), 'deepseek');
  assert.strictEqual(op.familyOf({ baseURL: 'http://127.0.0.1:11434/v1', model: 'llama' }), 'local');
  assert.strictEqual(op.familyOf({ baseURL: 'https://llm.corp.example/v1' }), 'custom');
  assert.strictEqual(op.familyOf({ transport: 'cyberhunt' }), 'akron');
  assert.ok(op.providerAllowed({ oauthProvider: 'claude:me', model: 'claude' }, pol).ok);
  const no = op.providerAllowed({ baseURL: 'https://api.openai.com/v1', model: 'gpt-5' }, pol);
  assert.strictEqual(no.ok, false);
  assert.match(no.message, /^Blocked by your organisation's policy.*allowed providers/);
  assert.strictEqual(op.providerAllowed({ baseURL: 'https://api.bad.test/v1', model: 'x' }, op.normalize({ blocked_hosts: ['bad.test'] })).ok, false, 'subdomain of a blocked host');
  const local = op.normalize({ local_only: true, providers: ['anthropic'] });
  assert.strictEqual(op.providerAllowed({ oauthProvider: 'claude:me' }, local).ok, false, 'local-only overrides the list');
  assert.ok(op.providerAllowed({ baseURL: 'http://localhost:1234/v1' }, local).ok);
  const rows = [{ model: 'gpt', baseURL: 'https://api.openai.com/v1' }, { model: 'claude', oauthProvider: 'claude:me' }, { model: 'qwen', baseURL: 'http://127.0.0.1:11434/v1' }];
  const f = op.filterProviders(rows, 0, pol);
  assert.deepStrictEqual(f.list.map((r) => r.model), ['claude', 'qwen']);
  assert.strictEqual(f.removed, 1);
  assert.match(f.message, /gpt/);
  assert.strictEqual(op.filterProviders(rows, 1, pol).activeIndex, 0, 'the chosen model keeps its place');
  assert.strictEqual(op.filterProviders([rows[0]], 0, pol).list.length, 0, 'nothing allowed: the turn is refused');
  assert.strictEqual(op.filterProviders(rows, 0, null).list.length, 3);
});

test('org policy: the agent refuses a turn on a blocked provider before calling it', async () => {
  writeAccount(sign({ pol: { ...POL, providers: ['local'] } }));
  const prev = process.env.AKRON_LICENSE;
  process.env.AKRON_LICENSE = 'off';
  let called = false;
  const origFetch = globalThis.fetch;
  globalThis.fetch = async () => { called = true; throw new Error('network must not be used'); };
  try {
    const { runAgent } = require('../electron/llm');
    await assert.rejects(
      runAgent({ provider: { baseURL: 'https://api.openai.com/v1', apiKey: 'sk-test', model: 'gpt-5', routingMode: 'direct' }, messages: [{ role: 'user', content: 'hello there, please write a function' }], emit: () => {}, cwd: process.env.AUTOBOT_HOME }),
      /Blocked by your organisation's policy/,
    );
    assert.strictEqual(called, false, 'no request reached the blocked provider');
  } finally {
    globalThis.fetch = origFetch;
    if (prev === undefined) delete process.env.AKRON_LICENSE; else process.env.AKRON_LICENSE = prev;
    writeAccount(sign({}));
  }
});

test('org policy: connectors — none / list / blocked host / MCP group; external MCP tool calls', () => {
  const pol = op.normalize(POL);
  assert.ok(op.connectorAllowed({ id: 'github', name: 'GitHub' }, pol).ok);
  assert.ok(op.connectorAllowed({ id: 'docker-mcp-toolkit', name: 'Docker' }, pol).ok);
  const no = op.connectorAllowed({ id: 'notion', name: 'Notion' }, pol);
  assert.strictEqual(no.ok, false);
  assert.match(no.message, /^Blocked by your organisation's policy: Notion isn't on/);
  assert.strictEqual(op.connectorAllowed({ id: 'github', name: 'GitHub', endpoint: { url: 'https://mcp.api.bad.test/x' } }, pol).ok, false);
  assert.strictEqual(op.connectorAllowed({ id: 'github' }, op.normalize({ connectors: 'none' })).ok, false);
  assert.strictEqual(op.connectorAllowed({ id: 'github' }, op.normalize({ disabled_tools: ['mcp'] })).ok, false);
  assert.strictEqual(op.blockedMcpTool('mcp__github__create_issue', pol), '');
  assert.strictEqual(op.blockedMcpTool('mcp__docker_mcp_toolkit__ps', pol), '');
  assert.match(op.blockedMcpTool('mcp__notion__search', pol), /^Blocked by your organisation's policy/);
  assert.match(op.blockedMcpTool('mcp__github__x', op.normalize({ disabled_tools: ['mcp'] })), /switched off/);
  // connector-runtime refuses to build the launch config.
  writeAccount(sign({ pol: POL }));
  const cr = require('../electron/connector-runtime');
  const built = cr.buildConnectConfig({ id: 'notion', name: 'Notion', endpoint: { url: 'https://mcp.notion.com/mcp' } });
  assert.strictEqual(built.ok, false);
  assert.ok(built.policy);
  assert.match(built.reason, /^Blocked by your organisation's policy/);
  assert.ok(cr.buildConnectConfig({ id: 'github', name: 'GitHub', endpoint: { url: 'https://api.githubcopilot.com/mcp' } }).ok);
  writeAccount(sign({}));
});

test('org policy: local-only turns Akron’s optional connections off', () => {
  const np = require('../electron/net-policy');
  np._setFeaturesSource(() => ({}));
  writeAccount(sign({}));
  assert.strictEqual(np.allowed('managedRouter'), true);
  writeAccount(sign({ pol: { local_only: true } }));
  assert.strictEqual(np.allowed('managedRouter'), false);
  assert.strictEqual(np.list().orgLocalOnly, true);
  assert.match(np.offMessage('webSearch'), /organisation/);
  writeAccount(sign({}));
  np._setFeaturesSource(null);
});
