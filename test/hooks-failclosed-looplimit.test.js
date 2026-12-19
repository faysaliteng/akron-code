'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('hooks-failclosed-looplimit (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Plan item 29 (study 04 §8): failClosed and loop_limit on hook entries; tokens and estimated cost in
// the Stop hook; a SubagentStop event.
process.env.AUTOBOT_DISABLE_USER_HOOKS = '1';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const hooks = require('../electron/hooks');

const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hooks-'));
test.after(() => fs.rmSync(proj, { recursive: true, force: true }));
const writeHooks = (h) => { fs.mkdirSync(path.join(proj, '.claude'), { recursive: true }); fs.writeFileSync(path.join(proj, '.claude', 'settings.json'), JSON.stringify({ hooks: h })); require('../electron/project-trust').approve(proj); }; // project hooks run only once approved for the folder

test('failClosed: a hook that crashes or times out blocks; without it, it is ignored as before', async () => {
  writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'exit 1', failClosed: true }] }] });
  const v = await hooks.runEvent('PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }, { cwd: proj });
  assert.equal(v.blocked, true);
  assert.match(v.reason, /^A hook set to fail closed did not answer \(exit 1\): exit 1/);
  writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'exit 1' }] }] });
  assert.equal((await hooks.runEvent('PreToolUse', { tool_name: 'Bash' }, { cwd: proj })).blocked, false, 'fail open stays the default');
  writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'sleep 3', timeout: 1, fail_closed: true }] }] });
  const t = await hooks.runEvent('PreToolUse', { tool_name: 'Bash' }, { cwd: proj });
  assert.equal(t.blocked, true);
  assert.match(t.reason, /timed out/);
  writeHooks({ PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'exit 0', failClosed: true }] }] });
  assert.equal((await hooks.runEvent('PreToolUse', { tool_name: 'Bash' }, { cwd: proj })).blocked, false, 'a hook that answers is fine');
});

test('loop_limit: the smallest limit of the event\'s hooks is reported', async () => {
  writeHooks({ Stop: [{ hooks: [{ type: 'command', command: 'echo \'{"continue": false, "stopReason": "tests still fail"}\'', loop_limit: 2 }, { type: 'command', command: 'true', loopLimit: 5 }] }] });
  const v = await hooks.runEvent('Stop', { transcript_length: 3 }, { cwd: proj });
  assert.equal(v.stop, true);
  assert.equal(v.loopLimit, 2);
  writeHooks({ Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] });
  assert.equal((await hooks.runEvent('Stop', {}, { cwd: proj })).loopLimit, undefined, 'no limit set: the loop keeps its own (3)');
});

test('SubagentStop is an event a hook can listen to, and gets the sub-agent\'s figures', async () => {
  const out = path.join(proj, 'sub.json');
  writeHooks({ SubagentStop: [{ hooks: [{ type: 'command', command: `cat > ${JSON.stringify(out)}` }] }] });
  await hooks.runEvent('SubagentStop', { agent_id: 'a1', agent_type: 'explore', status: 'done', tool_count: 4, duration_ms: 900 }, { cwd: proj });
  const got = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.deepEqual([got.hook_event_name, got.agent_type, got.tool_count], ['SubagentStop', 'explore', 4]);
});

test('wired: Stop gets tokens and estimated cost and honours loop_limit; sub-agents fire SubagentStop', () => {
  const loop = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(loop, /runHook\('Stop', \{ stop_hook_active: stopHookBlocks > 0 \|\| hookNudges > 0, transcript_length: messages\.length, model: activeServedModel \|\| provider\.model, usage: \{ input_tokens:/);
  assert.match(loop, /estimated_cost: estimatedCost \}\);/);
  assert.match(loop, /if \(v\.blocked && !v\.stop && stopHookBlocks < \(v\.loopLimit != null \? v\.loopLimit : 3\)\)/); // round 25: block = keep going
  const parts = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop-parts.js'), 'utf8');
  assert.match(parts, /env\.runHook\('SubagentStop', \{ agent_id: agentId, agent_name: name, agent_type:/);
});
