'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Own data folder: this file writes account.json, which parallel test files must not see.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-cyberhunt-'));
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const lic = require('../electron/license');
const cyber = require('../electron/cyberhunt');

const kp = crypto.generateKeyPairSync('ed25519');
const PUB = kp.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
function sign(payload, key = kp.privateKey) {
  const p = Buffer.from(JSON.stringify({ v: 1, uid: 1, em: 'mem@acme.test', did: 'dev-1', act: true, st: 'lifetime', pl: 'org_comp', end: 0, iat: Date.now(), ...payload })).toString('base64url');
  return p + '.' + crypto.sign(null, Buffer.from(p), key).toString('base64url');
}
function writeAccount(signed, extra = {}) {
  fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });
  fs.writeFileSync(path.join(process.env.AUTOBOT_HOME, 'account.json'), JSON.stringify({ email: 'mem@acme.test', deviceId: 'dev-1', license: { signed, active: true }, ...extra }));
}
lic.configure({ testKey: PUB, isPackaged: false });

test('licence: CyberHunt claim and region base come only from the signed payload', () => {
  writeAccount(sign({}));
  assert.strictEqual(lic.status().cyber, false);
  assert.strictEqual(lic.status().orgRegion, '');
  writeAccount(sign({ cy: true, rb: 'https://eu.akron.test' }));
  assert.strictEqual(lic.status().cyber, true);
  assert.strictEqual(lic.status().orgRegion, 'https://eu.akron.test');
  assert.strictEqual(lic.signedClaims().cy, true);
  // A forged or edited licence never turns CyberHunt on.
  writeAccount(sign({ cy: true }, crypto.generateKeyPairSync('ed25519').privateKey));
  assert.strictEqual(lic.status().cyber, false);
  writeAccount(sign({}), { license: { signed: sign({}), active: true, org: { cyber: true } } });
  assert.strictEqual(lic.status().cyber, false, 'the unsigned cache says cyber; the signature does not');
  // Region base must be https (or loopback for development).
  assert.strictEqual(lic.regionBase({ rb: 'http://evil.test' }), '');
  assert.strictEqual(lic.regionBase({ rb: 'https://eu.akron.test/' }), 'https://eu.akron.test');
  assert.strictEqual(lic.regionBase({ rb: 'http://127.0.0.1:8787' }), 'http://127.0.0.1:8787');
  assert.strictEqual(lic.regionBase({ rb: 'https://eu.akron.test/path?x' }), '');
});

test('cyberhunt: the model option shows only when verified', () => {
  writeAccount(sign({}));
  assert.strictEqual(cyber.available(), false);
  assert.strictEqual(cyber.providerRow(), null);
  assert.deepStrictEqual(cyber.status(), { available: false, provider: null, message: cyber.NOT_VERIFIED });
  writeAccount(sign({ cy: true }));
  const row = cyber.providerRow();
  assert.strictEqual(row.transport, 'cyberhunt');
  assert.strictEqual(row.model, 'akron-cyberhunt');
  assert.strictEqual(row.supportsTools, true);
  assert.strictEqual(row.maxTools, cyber.MAX_TOOLS);
  assert.strictEqual(cyber.status().available, true);
});

test('cyberhunt: messages are flattened to what the proxy accepts', () => {
  const out = cyber.toProxyMessages([
    { role: 'system', content: 'sys' },
    { role: 'user', content: [{ type: 'text', text: 'look at this' }] },
    { role: 'assistant', content: '', tool_calls: [{ id: 'x' }] },
    { role: 'tool', content: 'file contents' },
    { role: 'user', content: 'and now?' },
    { role: 'assistant', content: 'trailing' },
  ]);
  assert.deepStrictEqual(out, [{ role: 'system', content: 'sys' }, { role: 'user', content: 'look at this\n\nTool result: file contents\n\nand now?' }]);
  assert.deepStrictEqual(cyber.toProxyMessages([{ role: 'assistant', content: 'x' }]), []);
});

test('cyberhunt: replies go through the org server (region base) with this device; refused when not verified', async () => {
  const seen = [];
  const store = new Map([['akron:account-token', 'akc_devicetoken_abcdefghijklmnopqrstuvwxyz']]);
  lic.configure({
    secretstore: { get: (k) => store.get(k), set: (k, v) => store.set(k, v), del: (k) => store.delete(k) },
    version: '1.7.85',
    fetch: async (url, opts) => {
      seen.push({ url, opts });
      return new Response(JSON.stringify({ content: 'Check the deserialiser.', model: 'akron-cyberhunt', usage: { prompt_tokens: 10, completion_tokens: 5 } }), { status: 200 });
    },
  });
  writeAccount(sign({}));
  await assert.rejects(cyber.chat([{ role: 'user', content: 'hi' }]), (e) => e.code === 'cyber_not_verified');
  assert.strictEqual(seen.length, 0, 'no request when not verified');
  writeAccount(sign({ cy: true, rb: 'https://eu.akron.test' }));
  const deltas = [];
  const r = await cyber.chatAdapter({ maxTokens: 500 }, [{ role: 'user', content: 'Review this parser.' }], [], (t) => deltas.push(t));
  assert.strictEqual(r.content, 'Check the deserialiser.');
  assert.deepStrictEqual(r.tool_calls, []);
  assert.deepStrictEqual(deltas, ['Check the deserialiser.']);
  assert.strictEqual(seen[0].url, 'https://eu.akron.test/api/app/cyberhunt/chat');
  assert.match(seen[0].opts.headers['user-agent'], /^AkronCode\/1\.7\.85/);
  assert.match(seen[0].opts.headers.authorization, /^Bearer akc_/);
  assert.deepStrictEqual(JSON.parse(seen[0].opts.body), { messages: [{ role: 'user', content: 'Review this parser.' }], max_tokens: 500 });
  // The server's refusal (verification revoked since the licence was issued) reaches the user.
  lic.configure({ fetch: async () => new Response(JSON.stringify({ error: 'cyber_not_verified', message: 'CyberHunt is available only to verified cybersecurity companies.' }), { status: 403 }) });
  await assert.rejects(cyber.chat([{ role: 'user', content: 'hi' }]), /verified cybersecurity companies/);
  // The transport is registered.
  const pt = require('../electron/providertransport');
  assert.ok(pt.needsTransport({ transport: 'cyberhunt' }));
  lic.configure({ secretstore: null, fetch: globalThis.fetch });
});

// ── CyberHunt with tools (1.8): the normal tool loop, permission prompts unchanged ──
const CALL = { id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":"a.txt"}' } };

test('cyberhunt tools: tool calls and results keep their shape for the proxy; odd history is made safe', () => {
  const sys = { role: 'system', content: 'agent instructions' };
  const out = cyber.toProxyMessages([
    sys,
    { role: 'user', content: [{ type: 'text', text: 'audit a.txt' }, { type: 'image_url', image_url: { url: 'data:x' } }] },
    { role: 'assistant', content: null, tool_calls: [CALL] },
    { role: 'tool', tool_call_id: 'call_1', content: 'file text' },
  ], { tools: true });
  assert.deepStrictEqual(out, [sys, { role: 'user', content: 'audit a.txt\n[image]' }, { role: 'assistant', content: '', tool_calls: [CALL] }, { role: 'tool', tool_call_id: 'call_1', content: 'file text' }]);
  // Without tools, the old text form.
  assert.deepStrictEqual(cyber.toProxyMessages(out), [sys, { role: 'user', content: 'audit a.txt\n[image]\n\nTool result: file text' }]);
  // Ids the proxy cannot take are renamed on both sides; a call left without a result gets an empty one;
  // a result without its call and a call with a name the proxy cannot take become text.
  const odd = cyber.toProxyMessages([
    { role: 'user', content: 'go' },
    { role: 'assistant', content: 'two calls', tool_calls: [{ id: 'bad id!', function: { name: 'Read', arguments: { path: 'b' } } }, { id: 'c2', function: { name: 'Grep', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'bad id!', content: 'B' },
    { role: 'tool', tool_call_id: 'nobody', content: 'stray' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c3', function: { name: 'mcp.weird name', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'c3', content: 'W' },
  ], { tools: true });
  assert.deepStrictEqual(odd, [
    { role: 'user', content: 'go' },
    { role: 'assistant', content: 'two calls', tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'Read', arguments: '{"path":"b"}' } }, { id: 'c2', type: 'function', function: { name: 'Grep', arguments: '{}' } }] },
    { role: 'tool', tool_call_id: 'call_1', content: 'B' },
    { role: 'tool', tool_call_id: 'c2', content: '(no result)' },
    { role: 'user', content: 'Tool result: stray' },
    { role: 'assistant', content: 'Called mcp.weird name {}' },
    { role: 'user', content: 'Tool result: W' },
  ]);
  // A long turn is trimmed to the proxy's limits from a user message, keeping the system message.
  const long = [sys];
  for (let i = 0; i < 150; i++) long.push({ role: 'user', content: 'q' + i }, { role: 'assistant', content: null, tool_calls: [{ ...CALL, id: 'k' + i }] }, { role: 'tool', tool_call_id: 'k' + i, content: 'r'.repeat(1000) });
  const fitted = cyber.toProxyMessages(long, { tools: true });
  assert.ok(fitted.length <= cyber.LIMITS.messages);
  assert.deepStrictEqual(fitted[0], sys);
  assert.strictEqual(fitted[1].role, 'user');
  assert.strictEqual(fitted[fitted.length - 1].tool_call_id, 'k149');
  // One huge tool step alone: its results are shortened instead of the turn being refused.
  const huge = cyber.toProxyMessages([{ role: 'user', content: 'x' }, { role: 'assistant', content: '', tool_calls: Array.from({ length: 20 }, (_, i) => ({ ...CALL, id: 'h' + i })) },
    ...Array.from({ length: 20 }, (_, i) => ({ role: 'tool', tool_call_id: 'h' + i, content: 'z'.repeat(32000) }))], { tools: true });
  assert.strictEqual(huge.length, 22);
  assert.ok(huge.reduce((n, m) => n + (m.content || '').length, 0) <= cyber.LIMITS.totalChars);
  assert.match(huge[2].content, /shortened for CyberHunt/);
});

test('cyberhunt tools: definitions are capped in count and size; the agent loop treats CyberHunt as tool-capable', () => {
  const many = Array.from({ length: 140 }, (_, i) => ({ type: 'function', function: { name: 't' + i, description: 'd', parameters: { type: 'object', properties: {} } } }));
  assert.strictEqual(cyber.toProxyTools(many).length, cyber.MAX_TOOLS);
  const defs = cyber.toProxyTools([
    { name: 'Read', description: 'x'.repeat(9000), input_schema: { type: 'object', properties: { path: { type: 'string' } } } },
    { type: 'function', function: { name: 'Read', parameters: {} } }, // duplicate
    { type: 'function', function: { name: 'bad name', parameters: {} } },
    { type: 'function', function: { name: 'Huge', parameters: { type: 'object', description: 'y'.repeat(cyber.LIMITS.toolChars) } } },
  ]);
  assert.deepStrictEqual(defs.map((d) => d.function.name), ['Read']);
  assert.strictEqual(defs[0].function.description.length, 4000);
  assert.deepStrictEqual(defs[0].function.parameters.properties, { path: { type: 'string' } });
  const llm = require('../electron/llm');
  // A row saved while CyberHunt was text-only still gets tools, capped at the proxy's limit.
  const p = llm.normalizeProvider({ transport: 'cyberhunt', model: 'akron-cyberhunt', supportsTools: false });
  assert.strictEqual(p.supportsTools, true);
  assert.strictEqual(llm.toolCapFor(p), cyber.MAX_TOOLS);
});

// The agent turn end to end: a fake org server on 127.0.0.1 stands in for akroncode.dev (no real upstream).
function fakeOrgServer(script) {
  const http = require('http');
  const bodies = [];
  let verified = true;
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      bodies.push({ body, ua: req.headers['user-agent'], auth: req.headers.authorization });
      if (!verified) { res.writeHead(403, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: 'cyber_not_verified', message: 'CyberHunt is available only to verified cybersecurity companies.' })); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'akron-cyberhunt', usage: { prompt_tokens: 10, completion_tokens: 5 }, ...script(body, bodies.length) }));
    });
  });
  return new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve({
    url: `http://127.0.0.1:${srv.address().port}`, bodies, set verified(v) { verified = v; },
    close: () => new Promise((r) => srv.close(r)),
  })));
}

test('cyberhunt tools: an agent turn calls a tool through the usual permission prompt and the result goes back', { skip: require('./helpers/private-part').core('agent-loop') || false }, async () => {
  const llm = require('../electron/llm');
  const work = fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-cyber-work-'));
  const target = path.join(work, 'finding.txt');
  const srv = await fakeOrgServer((body) => {
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') return { content: 'Wrote the finding.', finish_reason: 'stop' };
    return { content: '', tool_calls: [{ id: 'call_w1', type: 'function', function: { name: 'Write', arguments: JSON.stringify({ file_path: target, path: target, content: 'CVE-NOTE' }) } }], finish_reason: 'tool_calls' };
  });
  const store = new Map([['akron:account-token', 'akc_devicetoken_abcdefghijklmnopqrstuvwxyz']]);
  lic.configure({ secretstore: { get: (k) => store.get(k), set: (k, v) => store.set(k, v), del: (k) => store.delete(k) }, version: '1.8.0', fetch: globalThis.fetch });
  writeAccount(sign({ cy: true, rb: srv.url }));
  const asked = [];
  try {
    const events = [];
    const out = await llm.runAgent({
      provider: { transport: 'cyberhunt', model: 'akron-cyberhunt', supportsTools: false, contextWindow: 128000, routingMode: 'direct' },
      messages: [{ role: 'user', content: 'Write the finding to finding.txt.' }],
      cwd: work,
      emit: (e) => events.push(e),
      approveTool: async (name, args) => { asked.push(name); return true; },
      turnStart: false,
    });
    assert.ok(srv.bodies.length >= 2, `two proxy calls (the tool step is its own call), got ${srv.bodies.length}`);
    const first = srv.bodies[0].body;
    assert.ok(Array.isArray(first.tools) && first.tools.some((t) => t.function.name === 'Write'), 'the normal tool definitions go to the proxy');
    assert.ok(first.tools.length <= cyber.MAX_TOOLS);
    assert.match(srv.bodies[0].ua, /^AkronCode\//);
    const step = srv.bodies[1].body.messages;
    const callMsg = step.find((m) => m.role === 'assistant' && m.tool_calls);
    assert.strictEqual(callMsg.tool_calls[0].function.name, 'Write');
    const result = step.find((m) => m.role === 'tool');
    assert.strictEqual(result.tool_call_id, callMsg.tool_calls[0].id, 'the result answers the call');
    assert.ok(asked.includes('Write'), `the usual permission prompt was asked: ${JSON.stringify(asked)}`);
    assert.strictEqual(fs.readFileSync(target, 'utf8'), 'CVE-NOTE', 'the tool ran on this computer');
    const last = [...out].reverse().find((m) => m.role === 'assistant');
    assert.match(String(last.content), /Wrote the finding/);
  } finally { await srv.close(); lic.configure({ secretstore: null, fetch: globalThis.fetch }); }
});

test('cyberhunt tools: a declined permission prompt stops the tool; a revocation mid-turn stops the next step', { skip: require('./helpers/private-part').core('agent-loop') || false }, async () => {
  const llm = require('../electron/llm');
  const work = fs.mkdtempSync(path.join(require('os').tmpdir(), 'akron-cyber-work-'));
  const target = path.join(work, 'denied.txt');
  let srvRef = null;
  const srv = await fakeOrgServer((body) => {
    const last = body.messages[body.messages.length - 1];
    if (last.role === 'tool') return { content: `Seen: ${last.content.slice(0, 80)}`, finish_reason: 'stop' };
    return { content: '', tool_calls: [{ id: 'call_d1', type: 'function', function: { name: 'Write', arguments: JSON.stringify({ file_path: target, path: target, content: 'NO' }) } }], finish_reason: 'tool_calls' };
  });
  srvRef = srv;
  const store = new Map([['akron:account-token', 'akc_devicetoken_abcdefghijklmnopqrstuvwxyz']]);
  lic.configure({ secretstore: { get: (k) => store.get(k), set: (k, v) => store.set(k, v), del: (k) => store.delete(k) }, version: '1.8.0', fetch: globalThis.fetch });
  writeAccount(sign({ cy: true, rb: srv.url }));
  try {
    await llm.runAgent({
      provider: { transport: 'cyberhunt', model: 'akron-cyberhunt', contextWindow: 128000, routingMode: 'direct' },
      messages: [{ role: 'user', content: 'Write denied.txt.' }],
      cwd: work, emit: () => {}, approveTool: async () => false, turnStart: false,
    });
    assert.strictEqual(fs.existsSync(target), false, 'declined: nothing written');
    const result = srv.bodies[1].body.messages.find((m) => m.role === 'tool');
    assert.match(result.content, /Denied|declined|denied/);
    // Revoked between the tool call and the next step: the step is refused and the turn ends with the reason.
    srv.bodies.length = 0;
    const events = [];
    let approvals = 0;
    await llm.runAgent({
      provider: { transport: 'cyberhunt', model: 'akron-cyberhunt', contextWindow: 128000, routingMode: 'direct' },
      messages: [{ role: 'user', content: 'Write denied.txt.' }],
      cwd: work, emit: (e) => events.push(e), turnStart: false,
      approveTool: async () => { approvals += 1; srvRef.verified = false; return false; },
    }).catch((e) => events.push({ type: 'error', text: String(e && e.message) }));
    assert.strictEqual(approvals, 1);
    assert.ok(srv.bodies.length >= 2, 'the next step was sent and refused');
    const said = JSON.stringify(events);
    assert.match(said, /verified cybersecurity companies/, 'the refusal reaches the user');
    assert.ok(srv.bodies[1].body.messages.some((m) => m.role === 'tool'), 'the refused call was the tool step');
  } finally { await srv.close(); lic.configure({ secretstore: null, fetch: globalThis.fetch }); }
});
