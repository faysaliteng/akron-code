'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 3 Dec 00:01 (installed 1.7.40): "Set up an automation: in 2 minutes, check whether
// https://akroncode.dev answers…" — Claude Code used its own session cron (job 140ae5c2, gone when the
// process ends) and nothing reached Akron's Automations page. Akron's scheduler now comes through the
// tool bridge, with an approval card, and Claude Code's own timers are off.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-bridge-sched-'));
const bridge = require('../electron/tool-bridge');
test.after(() => fs.rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }));

test('the scheduling words of a request attach the Automations tools', () => {
  for (const p of [
    'Set up an automation: in 2 minutes, check whether the site answers. Run it once only.',
    'Every weekday at 9 check the shop tests and tell me what broke',
    'remind me in 30 minutes to stretch',
    'run this daily and email me the summary',
    'schedule a weekly report',
  ]) {
    assert.ok(bridge.promptWantsBridge(p), p);
    assert.ok(bridge.bridgeGroupsFor(p).includes('schedule'), p);
  }
  for (const p of ['fix the failing test in parser.js', 'what is 17 * 23?']) assert.ok(!bridge.bridgeGroupsFor(p).includes('schedule'), p);
});

test('the bridge offers them, in their own group, and asks before one is made, changed, run or deleted', () => {
  const defs = [...bridge.SCHEDULE_TOOLS].map((name) => ({ name, description: name, parameters: { type: 'object', properties: {} } }))
    .concat([{ name: 'Bash', description: 'shell' }, { name: 'memory_add', description: 'mem' }]);
  const shown = bridge.bridgeTools(defs, ['schedule']).map((t) => t.name).sort();
  assert.deepStrictEqual(shown, [...bridge.SCHEDULE_TOOLS].sort(), 'only the schedule group; never shell');
  for (const n of bridge.SCHEDULE_TOOLS) assert.deepStrictEqual(bridge.groupsOf(n), ['schedule']);
  assert.strictEqual(bridge.needsApproval('scheduled-tasks__create_scheduled_task'), true);
  assert.strictEqual(bridge.needsApproval('scheduled-tasks__run_scheduled_task'), true);
  assert.strictEqual(bridge.needsApproval('scheduled-tasks__delete_scheduled_task'), true);
  assert.strictEqual(bridge.needsApproval('scheduled-tasks__list_scheduled_tasks'), false, 'reading the list needs no card');
});

test('the agent is told to use them, and Claude Code\'s own timers are switched off', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tool-bridge.js'), 'utf8');
  assert.match(src, /are the user\\'s Akron Automations \(they survive restarts and show on the Automations page\)/);
  assert.match(src, /never a CLI\\'s own cron, loop or wake-up timer/);
  const runner = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(runner, /--disallowedTools=Artifact,ArtifactComments,ArtifactData,CronCreate,CronDelete,CronList,ScheduleWakeup/);
  const tools = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  for (const n of bridge.SCHEDULE_TOOLS) assert.ok(tools.includes(`name: '${n}'`), `${n} is one of Akron's tool definitions`);
});
