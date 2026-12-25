'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Re-hunt 41 (18 Dec 2026): regression checks for bugs found in this hunt.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('round 40 leftover: the provider base URL and model fields save on blur, not per keystroke', () => {
  const src = read('src/components/settings/SettingsModalBody.jsx');
  assert.ok(!/<input value=\{provider\.baseURL\} onChange=\{set\('baseURL'\)\}/.test(src), 'base URL no longer saved per keystroke');
  assert.match(src, /Base URL<DraftField value=\{provider\.baseURL\}/);
  assert.match(src, /Model<DraftField value=\{provider\.model\}/);
  const body = src.slice(src.indexOf('export function DraftField'), src.indexOf('export function SettingsModalBody'));
  assert.match(body, /onBlur=/);
  assert.match(body, /e\.key === 'Enter'/);
  assert.match(body, /useEffect\(\(\) => \(\) =>/, 'a field still focused when Settings closes is saved');
});

test('round 40 leftover: settings saves send only changed keys and adopt other windows\' saves', () => {
  const src = read('src/hooks/usePerConvSessionState.js');
  assert.ok(!/uiSettings: persisted \}/.test(src), 'no whole-object uiSettings send');
  assert.match(src, /changedKeysSince\(lastSentUiRef\.current, full\)/);
  assert.match(src, /changedKeysSince\(lastSentStateRef\.current, full\)/);
  assert.match(src, /addEventListener\('storage', onStorage\)/);
});

test('re-hunt 41: PowerShell, Monitor and the scheduling tools ask first and obey Bash deny rules', async () => {
  const tools = require('../electron/tools');
  for (const n of ['PowerShell', 'Monitor', 'CronCreate', 'CronDelete', 'RemoteTrigger']) assert.equal(tools.isMutatingTool(n), true, n);
  const asked = [];
  const r = await tools.gateToolCall('PowerShell', { command: 'rm -rf ~/proj' }, { approveTool: async (n) => { asked.push(n); return false; } });
  assert.equal(r.ok, false);
  assert.deepEqual(asked, ['PowerShell'], 'the user is asked');
  const perms = require('../electron/permissions');
  const checkDeny = async (name, args) => perms.denyMatch({ deny: ['Bash(rm:*)'] }, name, args);
  const d = await tools.gateToolCall('Monitor', { command: 'rm -rf build' }, { checkDeny, approveTool: async () => true });
  assert.equal(d.ok, false);
  assert.match(d.reason, /Denied by rule Bash\(rm:\*\)/);
  const bridge = require('../electron/tool-bridge');
  assert.equal(bridge.needsApproval('PowerShell', { command: 'ls' }), true);
});

test('re-hunt 41: PowerShell and Monitor refuse to read the credential store, like Bash', async () => {
  const parity = require('../electron/parity');
  for (const n of ['PowerShell', 'Monitor']) {
    const out = await parity.HANDLERS[n]({ command: 'cat ~/.autobot/secrets.json' }, { cwd: process.cwd(), emit: () => {} });
    assert.match(String(out.content || out), /Sandbox blocked/, n);
  }
});

test('re-hunt 41: saving a custom provider with a new base URL and no new key drops the stored key', () => {
  const src = read('electron/ipc/ipc-features-2.js');
  const h = src.slice(src.indexOf("handle('autobot:orchPaidProviderSave'"), src.indexOf("handle('autobot:orchPaidProviderSave'") + 9000);
  assert.match(h, /orchRouter\.normBase\(existing\.baseURL\) !== nb && !typedKey && !payload\.clearKey/);
  assert.match(h, /secretstore\.del\('autobot\.orch_api_key\.' \+ id\)/);
  assert.match(h, /keyDropped: true/);
  // The drop happens before the record (with the new base) is saved.
  assert.ok(h.indexOf('keyDropped = true') < h.indexOf('store.setSettings({ orchPaidProviders'));
});

test('re-hunt 41: cutting tool output never splits an emoji in half', () => {
  const tools = require('../electron/tools');
  assert.equal(tools.wholeChars('\uDE00abc\uD83D'), 'abc');
  const b = tools.boundedOutput(10);
  b.push('😀'.repeat(20));
  const out = b.text();
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(out), 'no lone surrogate');
  assert.doesNotThrow(() => encodeURIComponent(out));
});

test('re-hunt 41: a Monitor stream with no newlines does not grow its line buffer without end', { skip: process.platform === 'win32' }, async () => {
  const bg = require('../electron/bg');
  const lines = [];
  const job = bg.startMonitor({ command: "head -c 200000 /dev/zero | tr '\\0' 'x'", description: 't', timeoutMs: 20000, cwd: process.cwd(), onLine: (l) => lines.push(l.length) });
  for (let i = 0; i < 150 && (bg.getJob(job.id) || {}).status === 'running'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(lines.length >= 3, `long newline-free output is reported in pieces (${lines.length})`);
  assert.ok(lines.reduce((a, n) => a + n, 0) >= 3 * 65536 - 1, 'nothing dropped between pieces');
  assert.ok(lines.every((n) => n <= 65536));
});

test('re-hunt 42: a CLI call is approved by the chat that started it, never by a looser newer chat', async () => {
  const tb = require('../electron/tool-bridge');
  const calls = [];
  const mk = (who) => async () => { calls.push(who); return who === 'B-bypass'; };
  const ua = tb.bindApprover('runA', mk('A-ask'), '/proj/a', { convId: 'convA', permissionMode: 'default' });
  const ub = tb.bindApprover('runB', mk('B-bypass'), '/proj/b', { convId: 'convB', permissionMode: 'bypass' });
  try {
    assert.equal(tb.bindingFor({ conv: 'convA' }).cwd, '/proj/a', 'a named chat gets its own binding');
    assert.equal(tb.bindingFor({ conv: 'convB' }).cwd, '/proj/b');
    assert.equal(tb.bindingFor({}).cwd, '/proj/a', 'an unnamed caller gets the strictest mode, not the newest');
    assert.equal(tb.bindingFor({ conv: 'nope' }), null, 'a chat that has ended never falls back to another chat');
  } finally { ua(); ub(); }
  assert.equal(tb.bindingFor({}), null);
  // Hunt 44: the id travels base64url-encoded (conv64=), so ids with ':' / '.' / spaces are carried too.
  assert.equal(tb.withConv('http://127.0.0.1:1/mcp?groups=approve', 'convA'), 'http://127.0.0.1:1/mcp?groups=approve&conv64=' + Buffer.from('convA').toString('base64url'));
  assert.equal(tb.withConv('http://127.0.0.1:1/mcp', 'bad/id'), 'http://127.0.0.1:1/mcp', 'ids that are not chat ids are never put in the URL');
  const one = tb.bindApprover('solo', mk('solo'), '/p', { permissionMode: 'bypass' });
  try { assert.equal(tb.bindingFor({}).cwd, '/p', 'one bound chat is unambiguous'); } finally { one(); }
});

test('re-hunt 42: Codex app-server is stopped with its whole process tree', () => {
  const src = read('electron/codex-app-server.js');
  assert.ok(!/child\.kill\('SIGTERM'\); \} catch \(_\) \{\} \/\/ never leave/.test(src));
  assert.match(src, /function stopChild\(child\)[\s\S]{0,300}killTree\(child/);
  assert.match(src, /codexMcpArgs\(undefined, undefined, \['plan'\], convId\)/);
  assert.match(read('electron/main.js'), /bindApprover\(runId,[\s\S]{0,1200}runCwd, \{ convId, shell: shells/);
});

test('re-hunt 42: CLI child env drops Claude session markers, stray Gemini keys on a signed-in turn, and the bridge token outside Codex', () => {
  const cr = require('../electron/cli-runner');
  const saved = { ...process.env };
  try {
    process.env.CLAUDECODE = '1'; process.env.CLAUDE_CODE_ENTRYPOINT = 'cli'; process.env.GEMINI_API_KEY = 'shell-key'; process.env.GOOGLE_API_KEY = 'shell-key2'; process.env.AKRON_BRIDGE_TOKEN = 'leak';
    const c = cr.buildCliRuntimeEnv('claude', 'claude', {});
    assert.equal(c.CLAUDECODE, undefined); assert.equal(c.CLAUDE_CODE_ENTRYPOINT, undefined); assert.equal(c.AKRON_BRIDGE_TOKEN, undefined);
    const g = cr.buildCliRuntimeEnv('gemini', 'gemini', {});
    assert.equal(g.GEMINI_API_KEY, undefined, 'a signed-in Gemini turn does not use a shell key');
    assert.equal(g.GOOGLE_API_KEY, undefined);
    const gk = cr.buildCliRuntimeEnv('gemini', 'gemini', { apiKey: 'row-key' });
    assert.equal(gk.GEMINI_API_KEY, 'row-key', 'an API-key row still passes its own key');
  } finally { for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]; Object.assign(process.env, saved); }
});

test('re-hunt 42: a stream that drops mid-reply is transient on every provider reader', async () => {
  const { sseEvents } = require('../electron/providertransport');
  let n = 0;
  const body = new ReadableStream({ pull(c) { if (n++ === 0) c.enqueue(new TextEncoder().encode('data: {"a":1}\n\n')); else c.error(Object.assign(new TypeError('terminated'), { cause: { code: 'UND_ERR_SOCKET' } })); } });
  const got = [];
  await assert.rejects((async () => { for await (const ev of sseEvents(body)) got.push(ev); })(), (e) => e.transient === true);
  assert.deepEqual(got, [{ a: 1 }]);
  const llm = require('../electron/llm');
  assert.equal(llm.isRateLimitError({ message: 'LLM 400: bad request req_8a429f' }), false, 'a 429 inside an id is not a rate limit');
  assert.equal(llm.isRateLimitError({ message: 'LLM 400: maximum context length exceeded' }), false);
  assert.equal(llm.isRateLimitError({ message: 'LLM 429: Too Many Requests' }), true);
  assert.equal(llm.isCreditExhausted({ message: 'LLM 429: Quota exceeded for quota metric generate_content requests per minute' }), false, 'a per-minute quota is not an empty account');
  assert.equal(llm.isCreditExhausted({ message: 'LLM 429: You exceeded your current quota, please check your plan and billing details (insufficient_quota)' }), true);
});

test('re-hunt 42: compacting a second time keeps the first compaction\'s summary', () => {
  const { sanitizeHistory } = require('../electron/llm-helpers');
  const big = (n) => 'x'.repeat(n);
  const turns = (k) => { const a = []; for (let j = 0; j < k; j++) { a.push({ role: 'user', content: `ask ${j} ` + big(400) }); a.push({ role: 'assistant', content: `did ${j} ` + big(400) }); } return a; };
  const first = sanitizeHistory([{ role: 'system', content: 'sys' }, { role: 'user', content: 'build the app' }, ...turns(12)], { maxChars: 4000 });
  const note1 = first.find((m) => m.role === 'user' && /^\[Compacted/.test(String(m.content)));
  assert.ok(note1, 'first compaction leaves a note');
  const second = sanitizeHistory([...first, ...turns(12)], { maxChars: 6000 });
  // Re-hunt 43: the first note is folded into the new one (one note, in order), its text kept inside.
  const notes2 = second.filter((m) => m.role === 'user' && /^\[Compacted/.test(String(m.content)));
  assert.equal(notes2.length, 1, 'exactly one compaction note');
  // (At this tiny budget the trim step may cut the middle of the single note; its start is always kept.)
  assert.ok(notes2[0].content.includes('Earlier summary (turns compacted before these):\n' + note1.content.split('\n')[0]), 'the first note is folded in');
  const firstAsk = /"(ask \d+ x{20})/.exec(note1.content)[1];
  assert.ok(notes2[0].content.includes(firstAsk), 'the first note\'s summary text survives inside it');
});

test('re-hunt 42: revoking a folder stops the MCP servers it started, not shared ones', async () => {
  const ac = require('../electron/mcp-autoconnect');
  const stopped = [];
  const mcp = { servers: new Map(), connect: async (cfg) => { const id = 'sid-' + cfg.name; mcp.servers.set(id, { name: cfg.name, url: cfg.url, transport: 'http' }); return { serverId: id, tools: [] }; }, disconnect: (id) => { stopped.push(id); mcp.servers.delete(id); } };
  const a = ac.createAutoConnect({ mcp, rea: null, store: { getFeatures: () => ({}) }, netPolicy: { allowed: () => true }, claudeconfig: { loadMcpServers: () => ({ servers: { mine: { type: 'http', url: 'http://127.0.0.1:9/mcp' } } }) }, paradevClient: {}, connectorRuntime: {} });
  await a.autoConnectMcp('/p', { wantRea: false, budgetMs: 500 });
  await new Promise((r) => setTimeout(r, 50));
  a._state.autoMcp.set('/p::shared', 'sid-shared'); // reused, not started here
  assert.deepEqual(a.disconnectProject('/p'), stopped);
  assert.ok(!stopped.includes('sid-shared'), 'a server this folder only reused keeps running');
  assert.equal([...a._state.autoMcp.keys()].filter((k) => k.startsWith('/p::')).length, 0);
  assert.match(read('electron/project-trust-ipc.js'), /disconnectProject\(dir\)/);
});

test('re-hunt 42: Codex and OpenCode still get the bridge token (their configs read it from the env)', () => {
  const cr = require('../electron/cli-runner');
  const tb = require('../electron/tool-bridge');
  const src = read('electron/cli-runner.js');
  assert.match(src, /kind === 'codex' \|\| kind === 'chatgpt' \|\| kind === 'opencode'\) \{ try \{ Object\.assign\(env, require\('\.\/tool-bridge'\)\.bridgeEnv\(\)\)/);
  assert.match(read('electron/tool-bridge.js'), /Bearer \{env:AKRON_BRIDGE_TOKEN\}/);
  assert.equal(typeof cr.buildCliRuntimeEnv, 'function'); assert.equal(typeof tb.bridgeEnv, 'function');
});

test('re-hunt 43: with two chats running, a CLI that names no chat gets no approval card in either', async () => {
  const tb = require('../electron/tool-bridge');
  const asked = [];
  const ua = tb.bindApprover('rA', async () => { asked.push('A'); return true; }, '/a', { convId: 'cA', permissionMode: 'bypass' });
  const ub = tb.bindApprover('rB', async () => { asked.push('B'); return true; }, '/b', { convId: 'cB', permissionMode: 'default' });
  try {
    const out = await tb.handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tb.APPROVE_TOOL, arguments: { tool_name: 'Bash', input: { command: 'rm -rf x' } } } }, { runTool: async () => 'ran' });
    const text = JSON.stringify(out);
    assert.match(text, /more than one Akron chat/);
    assert.deepEqual(asked, []);
    const named = await tb.handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: tb.APPROVE_TOOL, arguments: { tool_name: 'Bash', input: { command: 'ls' } } } }, { runTool: async () => 'ran', conv: 'cB' });
    assert.deepEqual(asked, ['B'], 'a CLI that names its chat asks that chat');
    assert.match(JSON.stringify(named), /allow/);
  } finally { ua(); ub(); }
});

test('re-hunt 43: Codex exec and OpenCode carry the chat id; Codex app-server has a default limit; no rerun after tools', () => {
  const src = read('electron/cli-runner.js');
  assert.match(src, /codexMcpArgs\(undefined, undefined, \[\.\.\.tb\.optInGroupsFor\(prompt\), .*\['plan'\]\)\], opts\.convId\)/);
  assert.match(src, /opencodeBridgeEnv\(bridgePrompt, env, undefined, conversationId\)/);
  assert.match(src, /\(sess\.reused \|\| sess\.resumed\) && nothingRan\(\)/);
  assert.match(src, /const nothingRan = \(\) => [^\n]*toolCount === 0 && editedFiles\.size === 0/);
  assert.match(read('electron/codex-app-server.js'), /if \(!timeoutMs\) \{ try \{ timeoutMs = require\('\.\/cli-watchdog'\)\.limitsFor/);
  const tb = require('../electron/tool-bridge');
  const env = tb.opencodeBridgeEnv('open the browser and take a screenshot', {}, { url: 'http://127.0.0.1:5/mcp', token: 't' }, 'c9');
  if (env.OPENCODE_CONFIG_CONTENT) assert.match(JSON.parse(env.OPENCODE_CONFIG_CONTENT).mcp.servers.akron.url, new RegExp('conv64=' + Buffer.from('c9').toString('base64url') + '$'));
});

test('re-hunt 43: a stream that closes with nothing is a transient 502; non-streamed calls get ids', async () => {
  const http = require('http');
  const { chatCompletion } = require('../electron/llm');
  let mode = 'empty';
  const server = http.createServer((req, res) => {
    let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
      if (mode === 'empty') { res.writeHead(200, { 'content-type': 'text/event-stream' }); return res.end('data: [DONE]\n\n'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'm', choices: [{ finish_reason: 'tool_calls', message: { role: 'assistant', content: '', tool_calls: [{ type: 'function', function: { name: 'Read', arguments: '{}' } }] } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const provider = { baseURL: `http://127.0.0.1:${server.address().port}/v1`, model: 'm', apiKey: 'k' };
  try {
    await assert.rejects(chatCompletion(provider, [{ role: 'user', content: 'hi' }], [], () => {}, null), (e) => e.status === 502 && e.transient === true);
    mode = 'json';
    const out = await chatCompletion(provider, [{ role: 'user', content: 'hi' }], [], () => {}, null);
    assert.ok(out.tool_calls[0].id, 'the call has an id');
  } finally { server.closeAllConnections(); server.close(); }
});

test('re-hunt 43: TPM shaving is per call; cut tool calls are stored with {} arguments', () => {
  assert.match(read('electron/llm.js'), /if \(!tpmLike\) shaveCaps\.set\(key, nextCap\)/);
  assert.match(read('electron/agent-loop.js'), /hit\.function = \{ \.\.\.hit\.function, arguments: '\{\}' \}/);
});
