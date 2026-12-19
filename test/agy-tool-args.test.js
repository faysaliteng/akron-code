require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 round 9 (4 Dec 08:10): after a restart an Antigravity worker's terminal read "$ (a command)"
// and "…using run_commandThe files in the project folder are:". Antigravity's run_command sends its
// command as parameters.CommandLine, which the worker card and its saved log did not read, and the
// card put a "using run_command" placeholder into the worker's text, which its next words ran on from.
// The events below are the shape a real `agy -p … --output-format stream-json` run sent (1.5.24),
// with the output cut down. No CLI is started here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const cliRunner = require('../electron/cli-runner');

const ROOT = path.join(__dirname, '..');
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const AGY_EVENTS = [
  { event: 'step_update', step_update: { step_index: 2, state: 'ACTIVE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls -la' } } } },
  { event: 'step_update', step_update: { step_index: 2, state: 'DONE', step_type: 'tool', tool_name: 'run_command', tool_info: { name: 'run_command', parameters: { CommandLine: 'ls -la' }, output: 'Command exited with code 0.\n\nCommand output:\ntotal 8\r\n-rw-r--r--  1 u  staff  3 Dec  4 08:09 a.txt\r\n' } } },
  { event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'The folder lists 3 entries.' } },
];

function runAgy() {
  const state = { streamedText: '', usage: {}, seenToolIds: new Set(), seenAssistantIds: new Set(), cliError: '' };
  const evts = [];
  for (const ev of AGY_EVENTS) cliRunner.parseNdjsonEvent(ev, state, (e) => evts.push(e), () => {}, () => {});
  return evts;
}

test('Antigravity run_command reaches the app with its command line', () => {
  const tool = runAgy().find((e) => e.type === 'tool');
  assert.ok(tool, 'a tool event');
  assert.equal(tool.name, 'run_command');
  assert.deepEqual(tool.args, { CommandLine: 'ls -la' });
});

test('the worker card and its saved log keep the command (not an empty argument)', async () => {
  const { toolArgText } = await esm('src/utils/agentTerminals.js');
  const { reduceProgress } = await esm('src/utils/liveStatus.js');
  assert.equal(toolArgText({ CommandLine: 'ls -la' }), 'ls -la');
  assert.equal(toolArgText({ command: 'npm   test' }), 'npm test');
  assert.equal(toolArgText({ TargetFile: '/p/a.txt' }), '/p/a.txt');
  assert.equal(toolArgText({ Query: 'tip' }), 'tip');
  assert.equal(toolArgText(null), '');
  // liveStatus.js keeps its own copy (it is loaded on its own by older tests): the two agree.
  const live = await esm('src/utils/liveStatus.js');
  for (const a of [{ CommandLine: 'ls -la' }, { command: 'a\n b' }, { cmd: 'x' }, { file_path: '/f' }, { TargetFile: '/t' }, { AbsolutePath: '/a' },
    { DirectoryPath: '/d' }, { SearchPath: '/s' }, { Pattern: 'p' }, { query: 'q' }, { Url: 'u' }, { description: 'd' }, { text: 't' }, {}, null,
    { command: 'c', path: '/p' }, { path: 'x'.repeat(200) }]) {
    assert.equal(live.toolArgText(a), toolArgText(a), JSON.stringify(a));
  }
  let p;
  for (const e of runAgy()) p = reduceProgress(p, e.type === 'text' ? { type: 'delta', text: e.text } : e);
  assert.equal(p.log.length, 1);
  assert.equal(p.log[0].arg, 'ls -la');
  assert.equal(p.log[0].done, true);
  assert.equal(p.last, 'The folder lists 3 entries.', 'no placeholder glued to the worker\'s words');
});

test('the live worker rows read the same helper and add no "using …" placeholder', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'hooks', 'useAutobotEventStream.js'), 'utf8');
  assert.match(src, /const shortArg = toolArgText\(evt\.args\);/);
  assert.doesNotMatch(src, /'using ' \+ evt\.name/);
  const live = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'liveStatus.js'), 'utf8');
  assert.match(live, /const arg = toolArgText\(evt\.args\);/);
});

test('a restored Antigravity worker terminal shows "$ ls -la", live and after a restart', async () => {
  const at = await esm('src/utils/agentTerminals.js');
  at._resetAgentTerminals();
  for (const e of runAgy()) at.feedAgentTerminal('c-live', { ...e, agentId: 't1', subagent: 'List files' });
  const live = at.listAgentTerminals('c-live').map((t) => at.agentTerminalText('c-live', t.key)).join('\n');
  assert.match(live, /ls -la/, live);
  assert.doesNotMatch(live, /\(a command\)/);
  at._resetAgentTerminals();
  at.seedTeamTerminals('c-saved', [{ key: 't1', name: 'List files', status: 'done', ms: 22000, model: 'gemini-4-neon-low',
    progress: { log: [{ kind: 'tool', name: 'run_command', arg: 'ls -la', done: true }], last: 'The folder lists 3 entries.' } }], null);
  const saved = at.listAgentTerminals('c-saved').map((t) => at.agentTerminalText('c-saved', t.key)).join('\n').replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(saved, /\$ .*ls -la/, saved);
  assert.match(saved, /The folder lists 3 entries\./);
});

test('the chat\'s own tool row names an Antigravity command', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'utils', 'appHelpers.jsx'), 'utf8');
  assert.match(src, /const pick = a\.command \|\| a\.cmd \|\| a\.script \|\| a\.CommandLine \|\| a\.commandLine \|\| '';/);
  assert.match(src, /case 'Bash': case 'run_command': case 'run_terminal_cmd': case 'exec_command': case 'shell': return \{ verb: 'Running'/);
});
