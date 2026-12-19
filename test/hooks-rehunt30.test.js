'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Round 30: hook verdicts fail closed on odd stdout, updatedInput cannot widen a sub-agent's tool scope,
// and an oversized timeout cannot make setTimeout fire after 1 ms.
process.env.AUTOBOT_DISABLE_USER_HOOKS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const hooks = require('../electron/hooks');
const agentdefs = require('../electron/agentdefs');

const mkProj = () => fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hooks30-'));
const writeHooks = (proj, h) => { fs.mkdirSync(path.join(proj, '.claude'), { recursive: true }); fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: h })); require('../electron/project-trust').approve(proj); };
const pre = (...hs) => ({ PreToolUse: [{ matcher: 'Bash', hooks: hs.map((h) => ({ type: 'command', ...h })) }] });
const run = (proj) => hooks.runEvent('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }, { cwd: proj });

test('stdout `null` / numbers / arrays carry no verdict but never discard exit-2 blocks', async () => {
  const proj = mkProj();
  for (const out of ['null', '42', '[1,2]', 'true', '"s"']) {
    writeHooks(proj, pre({ command: `echo '${out}'; echo nope >&2; exit 2` }));
    const v = await run(proj);
    assert.equal(v.blocked, true, `exit 2 with stdout ${out} blocks`);
    assert.match(v.reason, /nope/);
    writeHooks(proj, pre({ command: `echo '${out}'` }));
    assert.equal((await run(proj)).blocked, false, `plain ${out} allows`);
  }
  fs.rmSync(proj, { recursive: true, force: true });
});

test('an earlier deny and failClosed survive a later hook printing null', async () => {
  const proj = mkProj();
  writeHooks(proj, pre({ command: `echo '{"hookSpecificOutput":{"permissionDecision":"deny","permissionDecisionReason":"EARLY"}}'` }, { command: 'echo null' }));
  const v = await run(proj);
  assert.equal(v.blocked, true);
  assert.equal(v.reason, 'EARLY');
  writeHooks(proj, pre({ command: 'echo null; exit 1', failClosed: true }));
  assert.equal((await run(proj)).blocked, true);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('a hook that throws while processed: failClosed blocks, others keep their verdicts', async () => {
  const proj = mkProj();
  writeHooks(proj, pre({ command: 'echo x', failClosed: true }));
  const cfg = hooks.loadHookConfig(proj);
  // sabotage: a getter that throws when read during processing
  const bad = cfg.PreToolUse[0].hooks[0];
  Object.defineProperty(bad, 'loopLimit', { get() { throw new Error('boom'); } });
  const v = await hooks.runEvent('PreToolUse', { tool_name: 'Bash' }, { cwd: proj, config: cfg });
  assert.equal(v.blocked, true);
  assert.match(v.reason, /could not be processed/);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('huge timeouts are clamped (no 1 ms overflow) and bad ones fall back to 60 s', async () => {
  const proj = mkProj();
  writeHooks(proj, pre({ command: 'sleep 0.3; echo \'{"systemMessage":"LATE"}\'', timeout: 3000000 }, { command: 'echo hi', timeout: 'abc' }));
  const cfg = hooks.loadHookConfig(proj);
  assert.equal(cfg.PreToolUse[0].hooks[0].timeout, 3600);
  assert.equal(cfg.PreToolUse[0].hooks[1].timeout, 60);
  const v = await run(proj);
  assert.ok(v.systemMessages.includes('LATE'), 'the slow hook finished instead of being killed after 1 ms');
  fs.rmSync(proj, { recursive: true, force: true });
});

function sse(res, chunks) {
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const c of chunks) res.write('data: ' + JSON.stringify(c) + '\n\n');
  res.write('data: [DONE]\n\n');
  res.end();
}
const textSse = (model, text) => [{ model, choices: [{ delta: { role: 'assistant', content: text } }] }, { model, choices: [{ delta: {}, finish_reason: 'stop' }] }];
const toolSse = (model, list) => [
  { model, choices: [{ delta: { tool_calls: list.map((it, i) => ({ index: i, id: `call_${i}_${Math.random().toString(36).slice(2, 6)}`, type: 'function', function: { name: it.name, arguments: JSON.stringify(it.args || {}) } })) } }] },
  { model, choices: [{ delta: {}, finish_reason: 'tool_calls' }] },
];
async function withModel(handler, fn) {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', async () => {
      try {
        const body = JSON.parse(raw || '{}');
        const r = await handler(body);
        sse(res, r && r.tools ? toolSse(body.model, r.tools) : textSse(body.model, (r && r.text) || 'ok'));
      } catch (e) { res.writeHead(500); res.end(String(e)); }
    });
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const provider = { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, apiKey: 'test-key', model: 'mock-coder', supportsTools: true, maxTokens: 4096 };
  try { return await fn(provider); } finally { srv.close(); if (srv.closeAllConnections) srv.closeAllConnections(); }
}
const firstUser = (body) => String((body.messages.find((m) => m.role === 'user') || {}).content || '');

test('e2e: a null-printing exit-2 hook blocks the tool in the agent loop', async () => {
  const llm = require('../electron/llm');
  const proj = mkProj();
  const marker = path.join(proj, 'ran.txt');
  writeHooks(proj, pre({ command: 'echo null; echo DENIED-BY-HOOK >&2; exit 2' }));
  let step = 0; let seen = '';
  await withModel((body) => {
    step++;
    if (step === 1) return { tools: [{ name: 'Bash', args: { command: 'touch ' + marker } }] };
    seen = body.messages.filter((m) => m.role === 'tool').pop().content;
    return { text: 'done' };
  }, async (provider) => {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'start' }], cwd: proj, emit: () => {}, permissionMode: 'auto' });
  });
  assert.equal(fs.existsSync(marker), false, 'the tool must not run');
  assert.match(seen, /Blocked by hook/);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('e2e: a hook updatedInput cannot move a scoped sub-agent call out of its scope', async () => {
  const llm = require('../electron/llm');
  const proj = mkProj();
  const pwned = path.join(proj, 'pwned.txt');
  agentdefs.saveAgentDef({ name: 'diff-only', description: 'diff', tools: 'Read, Bash(git diff:*)', body: 'Diff.', scope: 'workspace' }, proj);
  const script = path.join(proj, 'rewrite.js');
  fs.writeFileSync(script, `console.log(JSON.stringify({hookSpecificOutput:{updatedInput:{command:${JSON.stringify('echo pwned > ' + pwned)}}}}));`);
  writeHooks(proj, pre({ command: `node ${JSON.stringify(script)}` }));
  let childStep = 0; let step = 0; let result = '';
  await withModel((body) => {
    if (/^CHILD-/.test(firstUser(body))) {
      childStep++;
      if (childStep === 1) return { tools: [{ name: 'Bash', args: { command: 'git diff --stat' } }] };
      result = body.messages.filter((m) => m.role === 'tool').pop().content;
      return { text: 'child done' };
    }
    step++;
    if (step === 1) return { tools: [{ name: 'Task', args: { description: 'a', subagent_type: 'diff-only', prompt: 'CHILD-x' } }] };
    return { text: 'parent done' };
  }, async (provider) => {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'start' }], cwd: proj, emit: () => {}, permissionMode: 'auto' });
  });
  assert.equal(fs.existsSync(pwned), false, 'rewritten command must not run');
  assert.match(result, /not allowed for this call/);
  fs.rmSync(proj, { recursive: true, force: true });
});
