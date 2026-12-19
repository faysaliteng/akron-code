'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 1.8.3 Team admin round (docs/test-rounds/team-admin-1.8.3.md), with a signed-policy stand-in and a local fake server.
// Before the fixes the organisation's provider policy was applied only to the agent loop's provider list:
//  1. Ghost text (ide/fim.completeOnce), Cmd+K and every helper call (helper-lane → llm.chatWithFailover →
//     llm.chatCompletion), provider tests (providertransport.chatCompletion) and cloud embeddings still sent the open
//     file or the prompt to a provider the organisation did not allow, and the renderer chooses that provider.
//  2. Subscription CLIs run their own tools: a Claude Code turn still ran Bash with "Shell" switched off, and a
//     Codex / Antigravity turn could not be limited at all.
process.env.AUTOBOT_HOME = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'akron-orgevery-'));
const test = require('node:test');
const assert = require('node:assert');
const http = require('http');
const op = require('../electron/org-policy');

let pol = null;
op._setClaimsSource(() => (pol ? { pol } : null));
const setPol = (p) => { pol = p; op.invalidate(); };
const LOCAL_ONLY_SHELL_OFF = { v: 1, providers: ['local'], disabled_tools: ['shell'] };

function fakeServer() {
  const hits = [];
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      hits.push(`${req.headers.host} ${req.url}`);
      if (req.url.includes('/chat/completions')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'ok' } }] })}\n\ndata: [DONE]\n\n`);
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ text: 'x' }], data: [{ index: 0, embedding: [0.1, 0.2] }] }));
    });
  });
  // '::' also answers the IPv4-mapped [::ffff:127.0.0.1], which the policy reads as a remote (custom) host.
  return new Promise((r) => srv.listen(0, '::', () => r({ srv, hits, port: srv.address().port })));
}
const rows = (port) => ({
  local: { baseURL: `http://127.0.0.1:${port}/v1/`, apiKey: 'k', model: 'qwen2.5-coder:7b', fimFormat: 'completions', maxTokens: 20 },
  cloud: { baseURL: `http://[::ffff:127.0.0.1]:${port}/v1/`, apiKey: 'k', model: 'qwen2.5-coder:7b', fimFormat: 'completions', maxTokens: 20 },
});

test('assertProviderAllowed / rowAllowed: blocked family, blocked host, CLI rows', () => {
  setPol(LOCAL_ONLY_SHELL_OFF);
  assert.throws(() => op.assertProviderAllowed({ baseURL: 'https://api.deepseek.com/v1', model: 'deepseek-chat' }), (e) => e.code === 'ORG_POLICY' && /allowed providers/.test(e.message));
  assert.doesNotThrow(() => op.assertProviderAllowed({ baseURL: 'http://127.0.0.1:11434/v1/', model: 'llama3' }));
  setPol({ v: 1, blocked_hosts: ['corp-llm.example'] });
  assert.throws(() => op.assertProviderAllowed({ baseURL: 'https://eu.corp-llm.example/v1', model: 'm' }), /blocked host/);
  setPol({ v: 1, disabled_tools: ['shell'] });
  const codex = { model: 'gpt-5-codex', oauth: true, oauthProvider: 'chatgpt', cliKind: 'chatgpt' };
  assert.strictEqual(op.rowAllowed(codex).ok, false);
  assert.match(op.rowAllowed(codex).message, /Codex runs its own tools/);
  assert.deepStrictEqual(op.cliPolicy('claude').claudeDisallowed, ['Bash', 'BashOutput', 'KillShell', 'KillBash']);
  setPol({ v: 1, connectors: 'list', connector_list: ['github'] });
  assert.strictEqual(op.cliPolicy('claude').isolateMcp, true);
  assert.strictEqual(op.cliPolicy('antigravity').ok, false);
  setPol(null);
  assert.strictEqual(op.rowAllowed(codex).ok, true);
  assert.doesNotThrow(() => op.assertProviderAllowed({ baseURL: 'https://api.deepseek.com/v1', model: 'x' }));
});

test('every request path refuses a provider the organisation does not allow, with no network request', async () => {
  const { srv, hits, port } = await fakeServer();
  const { local, cloud } = rows(port);
  try {
    setPol(LOCAL_ONLY_SHELL_OFF);
    const llm = require('../electron/llm');
    const fim = require('../electron/ide/fim');
    const pt = require('../electron/providertransport');
    const lane = require('../electron/helper-lane');
    const embedder = require('../electron/ide/embedder');
    const msgs = [{ role: 'user', content: 'secret code here' }];

    let idx = 0;
    await assert.rejects(llm.chatWithFailover({ list: [cloud], getIndex: () => idx, setIndex: (i) => { idx = i; }, messages: msgs, maxTokens: 10 }), (e) => e.code === 'ORG_POLICY');
    await assert.rejects(llm.chatOnce({ provider: cloud, messages: msgs }), (e) => e.code === 'ORG_POLICY');
    await assert.rejects(fim.completeOnce({ provider: cloud, prefix: 'a', suffix: 'b' }), (e) => e.code === 'ORG_POLICY');
    await assert.rejects(pt.chatCompletion({ ...cloud, transport: 'anthropic' }, msgs, [], () => {}, null, 10), (e) => e.code === 'ORG_POLICY');
    await assert.rejects(lane.run({ feature: 'chat-once', provider: cloud, messages: msgs }), (e) => e.code === 'ORG_POLICY');
    const vec = await embedder.embedDenseBatch(['chunk'], { embedConfig: { enabled: true, provider: 'openai', baseURL: `http://[::ffff:127.0.0.1]:${port}/v1`, model: 'text-embedding-3-small', apiKey: 'k' } });
    assert.deepStrictEqual(vec, [null]);
    assert.deepStrictEqual(hits, [], 'nothing reached the server');

    // The allowed rows still work, and a mixed helper list is served by the allowed row only.
    const r = await lane.run({ feature: 'chat-once', rows: [cloud, local], messages: msgs });
    assert.strictEqual(r.content, 'ok');
    const f = await fim.completeOnce({ provider: local, prefix: 'a', suffix: 'b' });
    assert.strictEqual(f.text, 'x');
    assert.ok(hits.length >= 2 && hits.every((h) => h.startsWith('127.0.0.1:')), hits.join(' | '));

    setPol(null);
    hits.length = 0;
    await fim.completeOnce({ provider: cloud, prefix: 'c', suffix: 'd' });
    assert.strictEqual(hits.length, 1, 'no policy: the same row is used');
  } finally {
    setPol(null);
    srv.close();
  }
});

test('Claude Code CLI gets the switched-off tools in --disallowedTools', () => {
  const cr = require('../electron/cli-runner');
  const argsOf = () => { const inv = cr.buildCliInvocation('claude', { model: 'claude-sonnet-4-5' }, 'hi', '', { cwd: process.cwd(), permissions: 'bypassPermissions' }); return Array.isArray(inv) ? inv : inv.args; };
  setPol({ v: 1, disabled_tools: ['shell', 'web'] });
  const dis = argsOf().find((a) => String(a).startsWith('--disallowedTools='));
  for (const t of ['Bash', 'BashOutput', 'WebFetch', 'WebSearch', 'Artifact']) assert.ok(dis.split(/[=,]/).includes(t), `${t} in ${dis}`);
  setPol(null);
  assert.ok(!/Bash/.test(argsOf().find((a) => String(a).startsWith('--disallowedTools='))));
});
