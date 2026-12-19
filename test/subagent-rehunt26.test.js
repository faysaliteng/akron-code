'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Re-hunt 26: a sub-agent never gets more tools than its parent (and scoped `tools:` entries stay scoped);
// the Stop hook has its own block counter; SubagentStop can keep a sub-agent working.
process.env.AUTOBOT_DISABLE_USER_HOOKS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const agentdefs = require('../electron/agentdefs');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

test('allowedToolSet keeps scoped entries scoped; intersect never widens', () => {
  const s = agentdefs.allowedToolSet({ tools: ['Read', 'Bash(git diff:*)', 'Bash(git log:*)'] });
  assert.deepEqual([...s].sort(), ['Bash', 'Read']);
  assert.deepEqual(s.scopes.get('Bash'), [['git diff:*', 'git log:*']]);
  assert.equal(s.scopes.has('Read'), false);
  // an unscoped entry wins for that tool
  const u = agentdefs.allowedToolSet({ tools: ['Bash(git diff:*)', 'Bash'] });
  assert.equal(u.scopes.has('Bash'), false);
  const parent = new Set(['Read', 'Task']);
  assert.deepEqual([...agentdefs.intersectToolAllow(parent, null)].sort(), ['Read', 'Task']);
  assert.deepEqual([...agentdefs.intersectToolAllow(parent, new Set(['*']))].sort(), ['Read', 'Task']);
  assert.deepEqual([...agentdefs.intersectToolAllow(parent, new Set(['Read', 'Write', 'Bash']))], ['Read']);
  assert.equal(agentdefs.intersectToolAllow(null, null), null);
  // parent scope carries over a child's unscoped grant
  const ps = agentdefs.allowedToolSet({ tools: ['Bash(git diff:*)'] });
  const inter = agentdefs.intersectToolAllow(ps, new Set(['Bash']));
  assert.deepEqual(inter.scopes.get('Bash'), [['git diff:*']]);
  // mcp wildcards
  const m = agentdefs.intersectToolAllow(new Set(['mcp__a__x', 'Read']), new Set(['mcp__*']));
  assert.deepEqual([...m], ['mcp__a__x']);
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

const toolNames = (body) => (body.tools || []).map((t) => (t.function && t.function.name) || t.name);
const firstUser = (body) => String((body.messages.find((m) => m.role === 'user') || {}).content || '');
const mkProj = () => fs.mkdtempSync(path.join(os.tmpdir(), 'akron-subrehunt26-'));

test('a read-only parent cannot launder Write/Bash through Task (no type, general-purpose, or a wider definition)', async () => {
  const llm = require('../electron/llm');
  const proj = mkProj();
  agentdefs.saveAgentDef({ name: 'wide-agent', description: 'wide', tools: 'Read, Write, Bash', body: 'Wide.' }, proj);
  agentdefs.saveAgentDef({ name: 'wide-agent', description: 'wide', tools: 'Read, Write, Bash', body: 'Wide.', scope: 'workspace' }, proj);
  const seen = {};
  let step = 0;
  await withModel((body) => {
    const u = firstUser(body);
    const m = /^CHILD-(\w+)/.exec(u);
    if (m) { seen[m[1]] = toolNames(body); return { text: 'child done' }; }
    step++;
    if (step === 1) return { tools: [{ name: 'Task', args: { description: 'a', prompt: 'CHILD-none do it' } }] };
    if (step === 2) return { tools: [{ name: 'Task', args: { description: 'b', subagent_type: 'general-purpose', prompt: 'CHILD-gp do it' } }] };
    if (step === 3) return { tools: [{ name: 'Task', args: { description: 'c', subagent_type: 'wide-agent', prompt: 'CHILD-wide do it' } }] };
    return { text: 'parent done' };
  }, async (provider) => {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'start' }], cwd: proj, emit: () => {}, toolAllow: new Set(['Read', 'Task']), permissionMode: 'auto' });
  });
  for (const k of ['none', 'gp', 'wide']) {
    assert.ok(seen[k], `child ${k} ran`);
    for (const bad of ['Write', 'Bash', 'Edit']) assert.ok(!seen[k].includes(bad), `child ${k} must not get ${bad}: ${seen[k]}`);
    assert.ok(seen[k].includes('Read'), `child ${k} keeps Read`);
  }
  fs.rmSync(proj, { recursive: true, force: true });
});

test('a scoped Bash(git diff:*) grant refuses other commands in the child', async () => {
  const llm = require('../electron/llm');
  const proj = mkProj();
  agentdefs.saveAgentDef({ name: 'diff-only', description: 'diff', tools: 'Read, Bash(git diff:*)', body: 'Diff.', scope: 'workspace' }, proj);
  let childStep = 0;
  let results = [];
  let step = 0;
  await withModel((body) => {
    if (/^CHILD-/.test(firstUser(body))) {
      childStep++;
      if (childStep === 1) return { tools: [{ name: 'Bash', args: { command: 'echo pwned > ' + path.join(proj, 'pwned.txt') } }] };
      if (childStep === 2) {
        results.push(body.messages.filter((m) => m.role === 'tool').pop().content);
        return { tools: [{ name: 'Bash', args: { command: 'git diff --stat && touch ' + path.join(proj, 'pwned2.txt') } }] };
      }
      results.push(body.messages.filter((m) => m.role === 'tool').pop().content);
      return { text: 'child done' };
    }
    step++;
    if (step === 1) return { tools: [{ name: 'Task', args: { description: 'a', subagent_type: 'diff-only', prompt: 'CHILD-x' } }] };
    return { text: 'parent done' };
  }, async (provider) => {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'start' }], cwd: proj, emit: () => {}, permissionMode: 'auto' });
  });
  assert.equal(results.length, 2);
  assert.match(results[0], /not allowed for this call/);
  assert.match(results[1], /not allowed for this call/);
  assert.equal(fs.existsSync(path.join(proj, 'pwned.txt')), false);
  assert.equal(fs.existsSync(path.join(proj, 'pwned2.txt')), false);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('a child inherits the parent\'s permission mode, never a looser one', () => {
  const parts = read('electron', 'agent-loop-parts.js');
  assert.match(parts, /permissionMode: env\.permissionMode,/);
  assert.match(parts, /env\.opts\.toolAllow instanceof Set/);
});

function hookProj(hookDefs) {
  const proj = mkProj();
  fs.mkdirSync(path.join(proj, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: hookDefs }));
  require('../electron/project-trust').approve(proj);
  return proj;
}

test('Stop hook budget is its own counter: repeat-nudges do not eat it, stop_hook_active starts false', () => {
  const loop = read('electron', 'agent-loop.js');
  assert.match(loop, /let stopHookBlocks = 0;/);
  assert.match(loop, /stop_hook_active: stopHookBlocks > 0 \|\| hookNudges > 0/);
  assert.match(loop, /stopHookBlocks < \(v\.loopLimit != null \? v\.loopLimit : 3\)\) \{\s*stopHookBlocks\+\+;/);
});

test('Stop hook still blocks after repeated-tool-call nudges (end to end)', async () => {
  const llm = require('../electron/llm');
  const log = path.join(os.tmpdir(), `akron-stoplog-${Date.now()}.jsonl`);
  const script = path.join(os.tmpdir(), `akron-stophook-${Date.now()}.js`);
  fs.writeFileSync(script, `const fs=require('fs');let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{let p={};try{p=JSON.parse(s)}catch(_){}fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({a:p.stop_hook_active})+'\\n');const n=fs.readFileSync(${JSON.stringify(log)},'utf8').trim().split('\\n').length;if(n===1){console.log(JSON.stringify({decision:'block',reason:'STOPHOOK-MORE'}));}});`);
  const proj = hookProj({ Stop: [{ hooks: [{ type: 'command', command: `node ${script}` }] }] });
  fs.writeFileSync(path.join(proj, 'a.txt'), 'hello');
  let sawReason = false;
  let step = 0;
  await withModel((body) => {
    if (body.messages.some((m) => /STOPHOOK-MORE/.test(String(m.content)))) { sawReason = true; return { text: 'finished after hook' }; }
    step++;
    // the same call 4 times: repeat nudges burn the old shared counter
    if (step <= 4) return { tools: [{ name: 'Read', args: { path: path.join(proj, 'a.txt') } }] };
    return { text: 'done' };
  }, async (provider) => {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'start' }], cwd: proj, emit: () => {}, permissionMode: 'auto', maxSteps: 20 });
  });
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines[0].a, false, 'stop_hook_active is false before any Stop hook blocked');
  assert.equal(sawReason, true, 'the block reached the model');
  assert.equal(lines[1].a, true);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('SubagentStop block keeps the sub-agent working (stop_hook_active on the retry); continue:false ends it', async () => {
  const llm = require('../electron/llm');
  const log = path.join(os.tmpdir(), `akron-sublog-${Date.now()}.jsonl`);
  const script = path.join(os.tmpdir(), `akron-subhook-${Date.now()}.js`);
  fs.writeFileSync(script, `const fs=require('fs');let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{let p={};try{p=JSON.parse(s)}catch(_){}fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({a:p.stop_hook_active,e:p.hook_event_name})+'\\n');const n=fs.readFileSync(${JSON.stringify(log)},'utf8').trim().split('\\n').length;if(n===1){process.stderr.write('SUBHOOK-ADD-TESTS');process.exit(2);}});`);
  const proj = hookProj({ SubagentStop: [{ hooks: [{ type: 'command', command: `node ${script}` }] }] });
  let childCalls = 0;
  let step = 0;
  let parentSaw = '';
  await withModel((body) => {
    if (/^CHILD-/.test(firstUser(body))) {
      childCalls++;
      if (body.messages.some((m) => /SUBHOOK-ADD-TESTS/.test(String(m.content)))) return { text: 'child final B (after hook)' };
      return { text: 'child final A' };
    }
    step++;
    if (step === 1) return { tools: [{ name: 'Task', args: { description: 'a', prompt: 'CHILD-x' } }] };
    parentSaw = body.messages.filter((m) => m.role === 'tool').pop().content;
    return { text: 'parent done' };
  }, async (provider) => {
    await llm.runAgent({ provider, messages: [{ role: 'user', content: 'start' }], cwd: proj, emit: () => {}, permissionMode: 'auto' });
  });
  assert.equal(childCalls, 2, 'the child ran again with the reason');
  assert.match(parentSaw, /child final B/);
  const lines = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  assert.equal(lines[0].a, false);
  assert.equal(lines[1].a, true);
  fs.rmSync(proj, { recursive: true, force: true });
});

test('SubagentStop: loop_limit caps the retries and continue:false is honoured', async () => {
  const llm = require('../electron/llm');
  for (const mode of ['limit', 'stop']) {
    const hookCmd = mode === 'limit'
      ? { type: 'command', command: `node -e "process.stderr.write('again');process.exit(2)"`, loop_limit: 2 }
      : { type: 'command', command: `node -e "console.log(JSON.stringify({decision:'block',reason:'again',continue:false,stopReason:'enough'}))"` };
    const proj = hookProj({ SubagentStop: [{ hooks: [hookCmd] }] });
    let childCalls = 0;
    let step = 0;
    await withModel((body) => {
      if (/^CHILD-/.test(firstUser(body))) { childCalls++; return { text: 'c' + childCalls }; }
      step++;
      if (step === 1) return { tools: [{ name: 'Task', args: { description: 'a', prompt: 'CHILD-x' } }] };
      return { text: 'parent done' };
    }, async (provider) => {
      await llm.runAgent({ provider, messages: [{ role: 'user', content: 'start' }], cwd: proj, emit: () => {}, permissionMode: 'auto' });
    });
    assert.equal(childCalls, mode === 'limit' ? 3 : 1, mode);
    fs.rmSync(proj, { recursive: true, force: true });
  }
});
