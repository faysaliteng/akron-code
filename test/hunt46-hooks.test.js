'use strict';
require('./helpers/seal-home');
// Hunt 46: hook runtime. A hook that backgrounds a process finishes when its shell exits; hooks get a scrubbed
// env; SessionStart / UserPromptSubmit / Stop run only for the user's top-level turn; a PreToolUse "ask" with no
// approver is a deny.
process.env.AUTOBOT_DISABLE_USER_HOOKS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const hooks = require('../electron/hooks');

const mkProj = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h46-hooks-')));
const writeHooks = (proj, h) => { fs.mkdirSync(path.join(proj, '.claude'), { recursive: true }); fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: h })); require('../electron/project-trust').approve(proj); };
const cfgFor = (event, command, extra = {}) => ({ [event]: [{ matcher: '', hooks: [{ type: 'command', command, timeout: 20, ...extra }] }] });
const posix = process.platform !== 'win32';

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

test('#5 a hook that backgrounds a process finishes when its shell exits, not at the timeout', { skip: !posix }, async () => {
  const proj = mkProj();
  const started = Date.now();
  const v = await hooks.runEvent('Notification', {}, { cwd: proj, config: cfgFor('Notification', 'sleep 6 & echo \'{"systemMessage":"bg-started"}\'') });
  const took = Date.now() - started;
  assert.ok(took < 4000, `finished in ${took} ms`);
  assert.deepEqual(v.systemMessages, ['bg-started']);
  assert.equal(v.results[0].exitCode, 0);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('#5 a normal hook still returns all of its output and its exit code', async () => {
  const proj = mkProj();
  const script = path.join(proj, 'big.js');
  fs.writeFileSync(script, "process.stdout.write(JSON.stringify({systemMessage:'x'.repeat(30000)})); process.exitCode = 0;");
  const v = await hooks.runEvent('Notification', {}, { cwd: proj, config: cfgFor('Notification', `node ${JSON.stringify(script)}`) });
  assert.equal(v.systemMessages[0].length, 30000);
  const v2 = await hooks.runEvent('PreToolUse', { tool_name: 'Bash' }, { cwd: proj, config: cfgFor('PreToolUse', 'echo nope >&2; exit 2') });
  assert.equal(v2.blocked, true);
  assert.match(v2.reason, /nope/);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('#8 a hook does not see the app API keys, but gets PATH, HOME and CLAUDE_PROJECT_DIR', async () => {
  const proj = mkProj();
  const keep = { OPENAI_API_KEY: process.env.OPENAI_API_KEY, ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY, AKRON_SECRET_TOKEN: process.env.AKRON_SECRET_TOKEN };
  process.env.OPENAI_API_KEY = 'sk-h46-openai-secret';
  process.env.ANTHROPIC_API_KEY = 'sk-ant-h46-secret';
  process.env.AKRON_SECRET_TOKEN = 'tok-h46-secret';
  try {
    const script = path.join(proj, 'env.js');
    fs.writeFileSync(script, 'process.stdout.write(JSON.stringify({systemMessage: JSON.stringify(process.env)}));');
    const v = await hooks.runEvent('Notification', {}, { cwd: proj, config: cfgFor('Notification', `node ${JSON.stringify(script)}`) });
    const env = JSON.parse(v.systemMessages[0]);
    assert.equal(env.OPENAI_API_KEY, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.AKRON_SECRET_TOKEN, undefined);
    assert.doesNotMatch(v.systemMessages[0], /h46-(openai-)?secret/);
    assert.equal(env.CLAUDE_PROJECT_DIR, proj);
    assert.ok(env.PATH || env.Path, 'PATH kept');
    assert.ok(env.HOME || env.USERPROFILE, 'HOME kept');
    const direct = hooks.hookEnv(proj, { PATH: '/bin', HOME: '/h', LANG: 'C', TMPDIR: '/t', SHELL: '/bin/zsh', USER: 'u', GITHUB_TOKEN: 'x', AWS_SECRET_ACCESS_KEY: 'y' });
    assert.deepEqual(Object.keys(direct).sort(), ['AKRON_PROJECT_DIR', 'CLAUDE_PROJECT_DIR', 'HOME', 'LANG', 'PATH', 'SHELL', 'TMPDIR', 'USER']);
  } finally {
    for (const [k, val] of Object.entries(keep)) { if (val == null) delete process.env[k]; else process.env[k] = val; }
    fs.rmSync(proj, { recursive: true, force: true });
  }
});

function logHooks(proj, log) {
  const cmd = (ev) => `node -e ${JSON.stringify(`require('fs').appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(ev)} + '\\n')`)}`;
  const h = {};
  for (const ev of ['SessionStart', 'UserPromptSubmit', 'Stop', 'SubagentStop']) h[ev] = [{ matcher: '', hooks: [{ type: 'command', command: cmd(ev), timeout: 20 }] }];
  writeHooks(proj, h);
}
const count = (log, ev) => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter((l) => l === ev).length : 0);

test('#3 e2e: SessionStart, UserPromptSubmit and Stop fire once for the user turn, not again for its sub-agent', async () => {
  const llm = require('../electron/llm');
  const proj = mkProj();
  const log = path.join(proj, 'hooks.log');
  logHooks(proj, log);
  let step = 0;
  await withModel((body) => {
    if (/^CHILD-/.test(firstUser(body))) return { text: 'child done' };
    step++;
    if (step === 1) return { tools: [{ name: 'Task', args: { description: 'a', subagent_type: 'general-purpose', prompt: 'CHILD-x' } }] };
    return { text: 'parent done' };
  }, async (provider) => {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'start' }], cwd: proj, emit: () => {}, permissionMode: 'auto' });
  });
  assert.equal(count(log, 'SessionStart'), 1, fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : 'no log');
  assert.equal(count(log, 'UserPromptSubmit'), 1);
  assert.equal(count(log, 'Stop'), 1);
  assert.equal(count(log, 'SubagentStop'), 1, 'SubagentStop still fires for the sub-agent');
  fs.rmSync(proj, { recursive: true, force: true });
});

test('#3 e2e: a team worker turn fires none of SessionStart, UserPromptSubmit, Stop', async () => {
  const llm = require('../electron/llm');
  const proj = mkProj();
  const log = path.join(proj, 'hooks.log');
  logHooks(proj, log);
  await withModel(() => ({ text: 'worker done' }), async (provider) => {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'do the slice' }], cwd: proj, emit: () => {}, permissionMode: 'auto', workerTurn: true });
  });
  assert.equal(count(log, 'SessionStart'), 0);
  assert.equal(count(log, 'UserPromptSubmit'), 0);
  assert.equal(count(log, 'Stop'), 0);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('#6 e2e: a PreToolUse "ask" with no approver denies the call', async () => {
  const llm = require('../electron/llm');
  const proj = mkProj();
  const marker = path.join(proj, 'ran.txt');
  const script = path.join(proj, 'ask.js');
  fs.writeFileSync(script, "process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'ask'}}));");
  writeHooks(proj, { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: `node ${JSON.stringify(script)}`, timeout: 20 }] }] });
  let step = 0; let toolResult = '';
  await withModel((body) => {
    step++;
    if (step === 1) return { tools: [{ name: 'Bash', args: { command: `echo hi > ${JSON.stringify(marker)}` } }] };
    const t = body.messages.filter((m) => m.role === 'tool').pop();
    toolResult = t ? String(t.content) : '';
    return { text: 'done' };
  }, async (provider) => {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'run it' }], cwd: proj, emit: () => {}, permissionMode: 'auto' });
  });
  assert.equal(fs.existsSync(marker), false, 'the asked-for call must not run');
  assert.match(toolResult, /no one can approve/);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('#8b only project hooks are scrubbed; the user\'s own hooks (user-level settings) keep their environment', () => {
  const proj = mkProj();
  try {
    assert.equal(hooks.isProjectHookSource(path.join(proj, '.claude', 'settings.json'), proj), true);
    assert.equal(hooks.isProjectHookSource(path.join(os.homedir(), '.claude', 'settings.json'), proj), false);
    assert.equal(hooks.isProjectHookSource('', proj), true, 'unknown source counts as project');
    const user = hooks.hookEnv(proj, { PATH: '/bin', GITHUB_TOKEN: 'x' }, { project: false });
    assert.equal(user.GITHUB_TOKEN, 'x');
    assert.equal(user.CLAUDE_PROJECT_DIR, proj);
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});
