'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 (owner, 4 Dec 05:00): one live terminal per agent working for a conversation, showing the
// exact commands and output. src/utils/agentTerminals.js turns the chat's events into terminal text.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.resolve(__dirname, '..');
const src = fs.readFileSync(path.join(ROOT, 'src/utils/agentTerminals.js'), 'utf8');
const mod = { exports: {} };
new Function('module', 'exports', esbuild.transformSync(src, { format: 'cjs', target: 'node20' }).code)(mod, mod.exports);
const T = mod.exports;
const plain = (s) => String(s).replace(/\x1b\[[0-9;]*m/g, '');

test('each agent of a conversation gets its own terminal, with the command and its exact output', () => {
  T._resetAgentTerminals();
  const conv = 'c1';
  const heard = [];
  const off = T.subscribeAgentTerminals(conv, (k, s) => heard.push([k, s]));
  // The chat's own agent says something and runs a command whose output streams in two pieces.
  T.feedAgentTerminal(conv, { type: 'delta', text: 'Let me look.\n' });
  T.feedAgentTerminal(conv, { type: 'tool', id: 't1', name: 'Bash', args: { command: 'ls -la' } });
  T.feedAgentTerminal(conv, { type: 'toolStream', id: 't1', name: 'Bash', phase: 'stdout', chunk: 'a.txt\nb' });
  T.feedAgentTerminal(conv, { type: 'toolStream', id: 't1', name: 'Bash', phase: 'stdout', chunk: '.txt\n' });
  T.feedAgentTerminal(conv, { type: 'toolResult', id: 't1', name: 'Bash', result: 'a.txt\nb.txt\n' });
  // Two workers work at the same time.
  T.feedAgentTerminal(conv, { type: 'tool', id: 'w1', name: 'Bash', args: { command: 'npm test' }, subagent: 'api', agentId: 'w-1' });
  T.feedAgentTerminal(conv, { type: 'tool', id: 'w2', name: 'Read', args: { path: 'src/App.jsx' }, subagent: 'ui', agentId: 'w-2' });
  T.feedAgentTerminal(conv, { type: 'toolStream', id: 'w1', phase: 'stdout', chunk: 'ok 1\n', subagent: 'api', agentId: 'w-1' });
  off();
  T.feedAgentTerminal(conv, { type: 'delta', text: 'after unsubscribe' });

  const keys = T.listAgentTerminals(conv).map((x) => x.key);
  assert.deepStrictEqual(keys, ['main', 'w-1', 'w-2'], 'a Swarm worker\'s terminal is keyed by its id, as its card is');
  const main = plain(T.agentTerminalText(conv, 'main'));
  assert.ok(main.startsWith('Let me look.\r\n$ ls -la\r\na.txt\r\nb.txt\r\n'), JSON.stringify(main));
  assert.ok(!/a\.txt\r\nb\.txt\r\na\.txt/.test(main), 'streamed output is not printed again from the result');
  assert.strictEqual(plain(T.agentTerminalText(conv, 'w-1')), '$ npm test\r\nok 1\r\n');
  assert.strictEqual(plain(T.agentTerminalText(conv, 'w-2')), '› Read src/App.jsx\r\n');
  assert.ok(heard.length >= 6 && heard.every(([k]) => ['main', 'w-1', 'w-2'].includes(k)));
  assert.ok(!heard.some(([, s]) => s.includes('after unsubscribe')), 'an unsubscribed terminal hears nothing more');
  assert.strictEqual(T.listAgentTerminals('other').length, 0, 'another conversation has its own terminals');
});

test('a call announced first without arguments prints its command once it is known', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('c2', { type: 'tool', id: 'x', name: 'Bash' });
  assert.strictEqual(T.agentTerminalText('c2', 'main'), '');
  T.feedAgentTerminal('c2', { type: 'tool', id: 'x', name: 'Bash', args: { command: 'git status' } });
  T.feedAgentTerminal('c2', { type: 'tool', id: 'x', name: 'Bash', args: { command: 'git status' } });
  T.feedAgentTerminal('c2', { type: 'toolResult', id: 'x', name: 'Bash', result: 'clean' });
  assert.strictEqual(plain(T.agentTerminalText('c2', 'main')), '$ git status\r\nclean\r\n');
});

test('Antigravity\'s argument names show too (CommandLine, TargetFile)', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('cg', { type: 'tool', id: 'g1', name: 'run_command', args: { CommandLine: 'ls -la', Cwd: '/tmp' } });
  T.feedAgentTerminal('cg', { type: 'toolResult', id: 'g1', name: 'run_command', result: 'total 0' });
  T.feedAgentTerminal('cg', { type: 'tool', id: 'g2', name: 'view_file', args: { AbsolutePath: '/tmp/a.txt' } });
  assert.strictEqual(plain(T.agentTerminalText('cg', 'main')), '$ ls -la\r\ntotal 0\r\n› view_file /tmp/a.txt\r\n');
});

test('a command that did not stream shows its result; a failure says so in red', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('c3', { type: 'tool', id: 'a', name: 'run_command', args: { command: 'false' } });
  T.feedAgentTerminal('c3', { type: 'toolResult', id: 'a', name: 'run_command', result: { content: 'boom' }, isError: true });
  T.feedAgentTerminal('c3', { type: 'tool', id: 'b', name: 'Edit', args: { file_path: 'x.js' } });
  T.feedAgentTerminal('c3', { type: 'toolResult', id: 'b', name: 'Edit', result: 'old_string not found\nmore', isError: true });
  const raw = T.agentTerminalText('c3', 'main');
  assert.strictEqual(plain(raw), '$ false\r\nboom\r\n✗ run_command failed\r\n› Edit x.js\r\n✗ Edit failed: old_string not found\r\n');
  assert.ok(raw.includes('\x1b[31m✗ Edit failed'), 'red');
});

test('the user\'s own lines and note receipts land in the right terminal', () => {
  T._resetAgentTerminals();
  T.noteAgentTerminal('c4', 'main', 'fix the build');
  T.noteAgentTerminal('c4', 'api', 'use port 8080', { label: 'You, to @api' });
  T.feedAgentTerminal('c4', { type: 'steer_receipt', state: 'delivered', worker: 'api-dev', key: 'api', step: 3, text: 'use port 8080' });
  T.feedAgentTerminal('c4', { type: 'steer_receipt', state: 'queued', workers: ['api'] });
  assert.strictEqual(plain(T.agentTerminalText('c4', 'main')), 'You › fix the build\r\n');
  assert.strictEqual(plain(T.agentTerminalText('c4', 'api')), 'You, to @api › use port 8080\r\n› Your note reached it at step 3: use port 8080\r\n');
});

test('a stop shows once in every terminal still at work, even when the run\'s own event never comes', () => {
  T._resetAgentTerminals();
  T.noteAgentTerminal('cs', 'main', 'Count to 80');
  T.feedAgentTerminal('cs', { type: 'delta', text: '1\n2\n' });
  T.feedAgentStatus('cs', { type: 'subagent', id: 'w-1', name: 'api', status: 'running', task: 'build it' });
  T.feedAgentStatus('cs', { type: 'subagent', id: 'w-2', name: 'ui', status: 'running', task: 'draw it' });
  T.feedAgentStatus('cs', { type: 'subagent', id: 'w-2', name: 'ui', status: 'done', ms: 2000 });
  assert.strictEqual(T.stopAgentTerminals('cs'), 2, 'the chat\'s agent and the worker still at work');
  T.feedAgentTerminal('cs', { type: 'cancelled' });
  T.feedAgentStatus('cs', { type: 'subagent', id: 'w-1', name: 'api', status: 'stopped' });
  assert.strictEqual(plain(T.agentTerminalText('cs', 'main')), 'You › Count to 80\r\n1\r\n2\r\n── stopped ──\r\n', 'once');
  assert.ok(plain(T.agentTerminalText('cs', 'w-1')).endsWith('Task › build it\r\n── stopped ──\r\n'));
  assert.ok(plain(T.agentTerminalText('cs', 'w-2')).endsWith('── finished in 2 s ──\r\n'), 'a finished worker is not called stopped');
  // The next turn starts and ends normally; "finished" is written once even if both end events come.
  T.noteAgentTerminal('cs', 'main', 'again');
  T.feedAgentTerminal('cs', { type: 'done' });
  T.feedAgentTerminal('cs', { type: 'complete' });
  assert.ok(plain(T.agentTerminalText('cs', 'main')).endsWith('── stopped ──\r\nYou › again\r\n── finished ──\r\n'));
  const app = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  assert.match(app, /window\.autobot\.cancel\(run\.runId\);\n\s+try \{ if \(cid\) stopAgentTerminals\(cid\); \} catch/, 'the window\'s Stop (and the phone\'s) writes it');
});

test('F4: an empty terminal starts from the chat\'s saved messages, once', () => {
  T._resetAgentTerminals();
  const saved = [
    { role: 'user', content: 'list the folder' },
    { role: 'assistant', content: 'Three entries.', tools: [{ id: 't9', name: 'run_command', args: { CommandLine: 'ls' }, result: 'a\nb\nc', status: 'done' }],
      segments: [{ type: 'text', text: 'Looking.\n' }, { type: 'tools', ids: ['t9'] }, { type: 'text', text: 'Three entries.' }] },
    { role: 'user', content: [{ type: 'text', text: 'and now?' }] },
    { role: 'assistant', content: 'Half\n\n⚠️ **This reply failed:** quota', error: 'quota', tools: [] },
    { role: 'system', content: 'hidden' },
  ];
  assert.strictEqual(T.seedAgentTerminal('cz', []), false, 'nothing saved yet: nothing written, and it can still seed later');
  assert.strictEqual(T.seedAgentTerminal('cz', saved), true);
  assert.strictEqual(plain(T.agentTerminalText('cz', 'main')),
    'You › list the folder\r\nLooking.\r\n$ ls\r\na\r\nb\r\nc\r\nThree entries.\r\n── finished ──\r\nYou › and now?\r\nHalf\r\n✗ quota\r\n');
  assert.strictEqual(T.seedAgentTerminal('cz', saved), false, 'once');
  T._resetAgentTerminals();
  T.noteAgentTerminal('cl', 'main', 'live already');
  assert.strictEqual(T.seedAgentTerminal('cl', saved), false, 'a terminal already live this session is left as it is');
  T._resetAgentTerminals();
  const many = Array.from({ length: 50 }, (_, i) => ({ role: 'user', content: 'm' + i }));
  T.seedAgentTerminal('cm', many);
  assert.ok(plain(T.agentTerminalText('cm', 'main')).startsWith('…10 earlier messages are in the chat…\r\nYou › m10\r\n'));
  const app = fs.readFileSync(path.join(ROOT, 'src/App.jsx'), 'utf8');
  assert.match(app, /try \{ seedAgentTerminal\(convId, currentMessages\); noteAgentTerminal\(convId, 'main', userMsg\.content\); \} catch/, 'a turn starts the terminal from the chat first');
  assert.match(app, /convId=\{activeId\}\n\s+messages=\{messages\}/, 'the panel gets the chat\'s messages');
  const panel = fs.readFileSync(path.join(ROOT, 'src/components/chat/AgentTerminals.jsx'), 'utf8');
  assert.match(panel, /useMemo\(\(\) => \{ try \{ seedAgentTerminal\(convId, messages\); \} catch \(_\) \{\} \}, \[convId, savedCount\]\)/, 'before the terminal first draws');
});

test('a long run keeps the newest output and says the start was cut', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('c5', { type: 'tool', id: 'f', name: 'Bash', args: { command: 'yes' } });
  const line = 'y'.repeat(99) + '\n';
  for (let i = 0; i < 4000; i++) T.feedAgentTerminal('c5', { type: 'toolStream', id: 'f', phase: 'stdout', chunk: line });
  T.feedAgentTerminal('c5', { type: 'toolStream', id: 'f', phase: 'stdout', chunk: 'LAST\n' });
  const text = T.agentTerminalText('c5', 'main');
  assert.ok(text.length <= T.AGENT_TERMINAL_MAX + 200, String(text.length));
  assert.ok(plain(text).startsWith('…[earlier output not kept]…\r\n'));
  assert.ok(text.endsWith('LAST\r\n'));
  assert.ok(T.listAgentTerminals('c5')[0].chars > T.AGENT_TERMINAL_MAX, 'the count still says how much there was');
});

test('only the newest conversations are kept, and an open terminal is never dropped', () => {
  T._resetAgentTerminals();
  const off = T.subscribeAgentTerminals('open', () => {});
  T.feedAgentTerminal('open', { type: 'delta', text: 'kept' });
  for (let i = 0; i < 40; i++) T.feedAgentTerminal('k' + i, { type: 'delta', text: 'x' });
  assert.strictEqual(plain(T.agentTerminalText('open', 'main')), 'kept');
  assert.strictEqual(T.agentTerminalText('k0', 'main'), '', 'an old closed one is gone');
  assert.strictEqual(T.agentTerminalText('k39', 'main'), 'x');
  off();
});

test('a worker card finds its terminal by key, name or handle', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('c6', { type: 'delta', text: 'hi', subagent: 'API Builder' });
  assert.strictEqual(T.terminalKeyForAgent('c6', { key: 'w-1', name: 'API Builder', handle: 'api-builder' }), 'API Builder');
  assert.strictEqual(T.terminalKeyForAgent('c6', { key: 'w-9', name: 'Other', handle: 'api-builder' }), 'API Builder');
  assert.strictEqual(T.terminalKeyForAgent('c6', { key: 'w-2', name: 'New' }), 'New', 'one with no output yet gets its name');
  assert.strictEqual(T.agentKeyOf({ type: 'delta' }), 'main');
  assert.strictEqual(T.agentKeyOf({ type: 'delta', agentId: 7 }), '7');
  assert.strictEqual(T.agentKeyOf({ type: 'delta', subagent: 'API Builder', agentId: 'task-3' }), 'task-3');
  assert.strictEqual(T.agentKeyOf({ type: 'delta', subagent: 'supervisor' }), 'supervisor');
});

test('a team member\'s terminal starts with its task and ends with how it went', () => {
  T._resetAgentTerminals();
  T.feedAgentStatus('c7', { type: 'subagent', id: 'task-1', name: 'API', status: 'running', model: 'claude-haiku-5-5', task: 'Add the /health route' });
  T.feedAgentStatus('c7', { type: 'subagent', id: 'task-1', name: 'API', status: 'running', progress: 'Running Bash…' });
  T.feedAgentTerminal('c7', { type: 'tool', id: 'b', name: 'Bash', args: { command: 'npm test' }, subagent: 'API', agentId: 'task-1' });
  T.feedAgentStatus('c7', { type: 'subagent', id: 'task-1', name: 'API', status: 'done', ms: 12400 });
  T.feedAgentStatus('c7', { type: 'subagent', id: 'task-1', name: 'API', status: 'done', ms: 12400 });
  T.feedAgentStatus('c7', { type: 'subagent', id: 'task-2', name: 'UI', status: 'error', error: 'model refused' });
  assert.strictEqual(plain(T.agentTerminalText('c7', 'task-1')), '── API · claude-haiku-5-5 ──\r\nTask › Add the /health route\r\n$ npm test\r\n── finished in 12 s ──\r\n');
  assert.strictEqual(plain(T.agentTerminalText('c7', 'task-2')), '── error: model refused ──\r\n');
});

test('a message sent to the chat\'s agent while it works shows in its terminal', () => {
  T._resetAgentTerminals();
  assert.strictEqual(T.feedAgentTerminal('c8', { type: 'paused', paused: false, steeringNote: 'use yarn' }), 'main');
  assert.strictEqual(T.feedAgentTerminal('c8', { type: 'paused', paused: true }), '');
  assert.strictEqual(plain(T.agentTerminalText('c8', 'main')), 'You, while it worked › use yarn\r\n');
});

test('wired: the chat\'s events feed the terminals; the Terminal panel shows them; a note reaches one agent', () => {
  const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  const hook = read('src/hooks/useAutobotEventStream.js');
  assert.match(hook, /if \(evt\.type === 'subagent'\) feedAgentStatus\(targetConv, evt\); else feedAgentTerminal\(targetConv, evt\);/);
  assert.ok(hook.indexOf('feedAgentTerminal(targetConv, evt)') < hook.indexOf("const subTag = evt.subagent"), 'before a worker\'s event returns early');
  const app = read('src/App.jsx');
  assert.match(app, /<ConversationTerminals\n\s+key=\{activeId \|\| 'draft'\}\n\s+convId=\{activeId\}/);
  assert.match(app, /noteAgentTerminal\(convId, 'main', userMsg\.content\)/);
  const pane = read('src/components/chat/AgentTerminals.jsx');
  assert.match(pane, /api\.steerAgent\(runId, isMain \? 'main' : agent\.steerTo, t\)/);
  assert.match(pane, /disableStdin: true/, 'the agents\' terminals are read-only; the box below steps in');
  assert.match(pane, /\{mineStarted && <div className="conv-terms-body" hidden=\{view !== 'mine'\}>/, "the user's own terminal starts when opened and keeps running while hidden");
  assert.match(read('electron/main.js'), /require\('\.\/ipc\/ipc-steer'\)\(\{ ipcMain, runs \}\);/);
  assert.match(read('electron/ipc/ipc-steer.js'), /ipcMain\.handle\('autobot:steerAgent'/);
  assert.match(read('electron/preload.js'), /steerAgent: \(runId, agent, note\) => ipcRenderer\.invoke\('autobot:steerAgent', runId, agent, note\)/);
  const { createPauseController } = require('../electron/llm-helpers');
  const pc = createPauseController();
  assert.strictEqual(pc.steerTo('w1', 'x'), false, 'no team listening: the window says the agent is not taking notes');
  const got = [];
  pc.onSteer((n, m) => got.push([n, m && m.to]));
  assert.strictEqual(pc.steerTo('w1', 'only you'), true);
  assert.deepStrictEqual(got, [['only you', 'w1']]);
  assert.deepStrictEqual(pc.drainSteering(), [], 'the chat\'s own agent does not take a worker\'s note');
  assert.strictEqual(pc.steerTo('main', 'everyone hears'), true);
  assert.deepStrictEqual(pc.drainSteering(), ['everyone hears']);
});

test('round 7: after a restart the team\'s terminals start from what the chat saved of each', () => {
  T._resetAgentTerminals();
  const conv = 'team-saved';
  const subAgents = [
    { key: 't1', name: 'List folder entries with ls -la', model: 'claude-haiku-5-5', status: 'done', ms: 38224,
      progress: { log: [
        { kind: 'tool', name: 'Bash', arg: 'cd /w/tip-calc && ls -la', isError: true },
        { kind: 'tool', name: 'Bash', arg: 'ls -la', isError: false },
        { kind: 'think', text: 'x' },
      ], last: "t is the worktree's contents.\n\nREPORT\nFiles: none" } },
    { key: 't2', name: 'Print the current time with date', model: 'claude-haiku-5-5', status: 'error', ms: 5464, progress: { log: [], last: '' } },
  ];
  const swarmInfo = { supervisorState: 'done', ms: 70003, supervisor: { model: 'claude-haiku-5-5', progress: { log: [{ kind: 'tool', name: 'Read', arg: 'tip.js' }], last: 'Entries in tip-calc: 7.' } } };
  assert.strictEqual(T.seedTeamTerminals(conv, subAgents, swarmInfo), 2, 'two had something saved; the second worker had nothing');
  const keyOne = T.terminalKeyForAgent(conv, subAgents[0]);
  const one = plain(T.agentTerminalText(conv, keyOne));
  assert.match(one, /── List folder entries with ls -la · claude-haiku-5-5 ──/);
  assert.ok(one.includes(T.TEAM_SEED_NOTE), 'says the live output was not kept');
  assert.match(one, /\$ cd \/w\/tip-calc && ls -la\r\n✗ Bash failed\r\n\$ ls -la\r\n/);
  assert.match(one, /…t is the worktree's contents\.\r\n\r\nREPORT\r\nFiles: none\r\n── finished in 38 s ──/);
  const sup = plain(T.agentTerminalText(conv, 'supervisor'));
  assert.match(sup, /── Supervisor · claude-haiku-5-5 ──/);
  assert.match(sup, /› Read tip\.js\r\n…Entries in tip-calc: 7\.\r\n── finished in 70 s ──/);
  assert.strictEqual(T.agentTerminalText(conv, T.terminalKeyForAgent(conv, subAgents[1])), '', 'nothing saved: left empty for the panel to say so');
  // Once: a second call (the panel drawn again) adds nothing.
  assert.strictEqual(T.seedTeamTerminals(conv, subAgents, swarmInfo), 0);
  assert.strictEqual(plain(T.agentTerminalText(conv, keyOne)), one);
  // A terminal with live text this session is never seeded over.
  T._resetAgentTerminals();
  T.feedAgentTerminal('live', { type: 'tool', id: 'x', name: 'Bash', args: { command: 'date' }, agentId: 't1' });
  assert.strictEqual(T.seedTeamTerminals('live', subAgents.slice(0, 1), null), 0);
  assert.doesNotMatch(plain(T.agentTerminalText('live', 't1')), /Saved:/);
  // Wired in the panel: only while no run feeds them, and a finished agent with nothing kept says so.
  const view = fs.readFileSync(path.join(ROOT, 'src/components/chat/AgentTerminals.jsx'), 'utf8');
  assert.match(view, /if \(!streaming\) \{ try \{ seedTeamTerminals\(convId, subAgents, swarmInfo\); \} catch \(_\) \{\} \}/);
  assert.match(view, /ENDED\.has\(st\) \? 'Nothing of its work was kept here: its report is in the chat\.'/);
});

test('F8: a call announced first without its arguments shows with them (Claude Code\'s Write)', () => {
  T._resetAgentTerminals();
  const conv = 'f8';
  T.feedAgentTerminal(conv, { type: 'tool', id: 'w1', name: 'Write' });
  assert.strictEqual(plain(T.agentTerminalText(conv, 'main')), '', 'nothing yet: the arguments follow');
  T.feedAgentTerminal(conv, { type: 'tool', id: 'w1', name: 'Write', args: { file_path: '/w/vex/deny-test2.txt', content: 'hi' } });
  T.feedAgentTerminal(conv, { type: 'toolResult', id: 'w1', name: 'Write', result: 'The user declined Write in Akron.', isError: true });
  assert.match(plain(T.agentTerminalText(conv, 'main')), /^› Write \/w\/vex\/deny-test2\.txt\r\n✗ Write failed: The user declined Write in Akron\.\r\n$/);
  // A call that never gets its arguments still shows, at its result.
  T.feedAgentTerminal(conv, { type: 'tool', id: 'x2', name: 'TodoRead' });
  T.feedAgentTerminal(conv, { type: 'toolResult', id: 'x2', name: 'TodoRead', result: 'ok' });
  assert.match(plain(T.agentTerminalText(conv, 'main')), /› TodoRead\r\n$/);
  // A call with arguments but no path-like one prints at once.
  T.feedAgentTerminal(conv, { type: 'tool', id: 'x3', name: 'TodoWrite', args: { todos: [] } });
  assert.match(plain(T.agentTerminalText(conv, 'main')), /› TodoWrite\r\n$/);
});

test('F14: the next team run\'s worker t1 starts on a clean terminal; the earlier one moves aside', async () => {
  const at = await import(require('node:url').pathToFileURL(require('node:path').join(__dirname, '..', 'src', 'utils', 'agentTerminals.js')).href);
  at._resetAgentTerminals();
  const heard = [];
  at.subscribeAgentTerminals('cx', (k, s) => heard.push([k, s]));
  const plain = (k) => at.agentTerminalText('cx', k).replace(/\x1b\[[0-9;]*m/g, '');
  // First team run: worker t1 lists files, the Supervisor answers, both finish.
  at.feedAgentStatus('cx', { type: 'subagent', id: 't1', name: 'List files', model: 'haiku', status: 'running', task: 'run ls' });
  at.feedAgentTerminal('cx', { type: 'tool', id: 'a', name: 'Bash', args: { command: 'ls' }, agentId: 't1' });
  at.feedAgentStatus('cx', { type: 'subagent', id: 't1', name: 'List files', status: 'done', ms: 4000 });
  at.feedAgentTerminal('cx', { type: 'delta', text: 'Both done.', subagent: 'supervisor' });
  at.feedAgentTerminal('cx', { type: 'done', subagent: 'supervisor' });
  assert.match(plain('t1'), /List files[\s\S]*\$ ls[\s\S]*finished in 4 s/);
  // Second team run: t1 is another worker.
  heard.length = 0;
  at.feedAgentStatus('cx', { type: 'subagent', id: 't1', name: 'Read README', model: 'haiku', status: 'running', task: 'read README.md' });
  const t1 = plain('t1');
  assert.match(t1, /── Read README · haiku ──/);
  assert.match(t1, /Task › read README\.md/);
  assert.doesNotMatch(t1, /List files|\$ ls/, 'none of the earlier worker\'s output under the new card');
  assert.match(plain('earlier:List files'), /\$ ls[\s\S]*finished in 4 s/, 'the earlier worker keeps its terminal');
  assert.ok(heard.some(([k, s]) => k === 't1' && s === null), 'an open t1 terminal is told to draw again');
  assert.ok(heard.some(([k, s]) => k === 'earlier:List files' && s === ''), 'the panel hears the earlier key');
  // The next run's Supervisor too.
  at.feedAgentTerminal('cx', { type: 'delta', text: 'New plan.', subagent: 'supervisor' });
  assert.equal(plain('supervisor').trim(), '── Supervisor ──\r\nNew plan.');
  assert.match(plain('earlier:Supervisor'), /Both done\./);
  // A third run of the same key does not overwrite the first earlier one.
  at.feedAgentStatus('cx', { type: 'subagent', id: 't1', name: 'Read README', status: 'done' });
  at.feedAgentStatus('cx', { type: 'subagent', id: 't1', name: 'Read README', status: 'running', task: 'again' });
  assert.ok(at.listAgentTerminals('cx').some((t) => t.key === 'earlier:Read README'));
  assert.ok(at.listAgentTerminals('cx').some((t) => t.key === 'earlier:List files'));
});

test('F13: terminals of earlier turns fold under "Earlier in this chat", not "helper" among the working agents', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'AgentTerminals.jsx'), 'utf8');
  assert.match(src, /const agents = useMemo\(\(\) => agentCards\(convId, \{ subAgents, swarmInfo, turns, mainLabel \}\), \[convId, subAgents, swarmInfo, turns, mainLabel, tick\]\);/);
  assert.match(src, /<span>Earlier in this chat<\/span>/);
  assert.match(src, /const \[showEarlier, setShowEarlier\] = useState\(false\);/, 'folded by default');
  assert.match(src, /if \(s === null\) \{[^}]*term\.reset\(\);/, 'a reused key redraws its terminal');
  // While a turn runs: a cowork helper stays with the team; a terminal left from an earlier turn folds.
  T._resetAgentTerminals();
  T.feedAgentTerminal('cr', { type: 'tool', id: 'x', name: 'Read', args: { path: 'a' }, agentId: 'toolu_old' });
  T.feedAgentTerminal('cr', { type: 'tool', id: 'y', name: 'Read', args: { path: 'b' }, subagent: 'cowork:Rhea' });
  T.feedAgentStatus('cr', { type: 'subagent', id: 't1', name: 'Read files', status: 'running', task: 'read' });
  const { list, earlier } = T.agentCards('cr', { subAgents: [{ key: 't1', name: 'Read files', status: 'running' }], swarmInfo: { phase: 'dispatch' }, turns: null });
  assert.deepStrictEqual(list.map((c) => c.key), ['main', 'supervisor', 't1', 'cowork:Rhea']);
  assert.strictEqual(list.find((c) => c.key === 'cowork:Rhea').role, 'helper');
  assert.deepStrictEqual(earlier.map((c) => [c.key, c.role]), [['toolu_old', 'earlier turn']]);
});

// Item 81 F15 (4 Dec 08:40, after a restart on dist 08:33): the chat keeps every turn's workers and
// helper calls, so Claude Code's helpers of an earlier answer showed among the working agents, and the
// earlier team runs were gone. The chat below has the shape of the one tested (paths cut down).
const team = (names, model, supLast) => ({
  role: 'assistant', content: supLast, model,
  swarmInfo: { phase: 'done', supervisorState: 'done', ms: 60000, supervisor: { model, progress: { tools: 0, chars: 9, last: supLast, log: [] } } },
  subAgents: names.map((n, i) => ({ key: 't' + (i + 1), handle: n.toLowerCase().replace(/\W+/g, '-'), name: n, status: 'done', model, ms: 20000, progress: { tools: 1, last: n + ' done.', log: [{ kind: 'tool', name: 'Read', arg: '/p/' + i, done: true }] } })),
  tools: [{ id: 'sw' + names[0].length, name: 'Swarm', args: {} }],
});
const ccHelpers = { role: 'assistant', content: 'Both helpers read the files.', model: 'claude-haiku-5-5',
  tools: [{ id: 'toolu_A', name: 'Agent', args: { description: 'Worker one: read files forward', subagent_type: 'general-purpose', prompt: 'Read a, b' }, status: 'done', result: 'ok' },
    { id: 'toolu_B', name: 'Agent', args: { description: 'Worker two: read files in reverse', subagent_type: 'general-purpose', prompt: 'Read b, a' }, status: 'done', result: 'ok' }] };
const user = { role: 'user', content: 'Use a team of two workers, in parallel.' };
const CHAT = [user, team(['List folder entries', 'Print the time'], 'claude-haiku-5-5', 'Seven entries.'), user,
  team(['List project folder files', 'Check Node.js version'], 'gemini-pro', 'Four files.'), user, ccHelpers, user,
  team(['Read files in order', 'Read files in reverse order'], 'claude-haiku-5-5', 'No file was read.')];

test('F15: after a restart, the latest team is the working list; earlier helpers and team runs fold, each with its own terminal', async () => {
  const at = await import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'agentTerminals.js')).href);
  const { deriveSubAgents } = await import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  at._resetAgentTerminals();
  const conv = { id: 'cf', swarmInfo: CHAT[7].swarmInfo, subAgents: CHAT[7].subAgents };
  const subAgents = deriveSubAgents([], conv, CHAT, null); // what the app passes the panel
  const turns = at.chatTurns(CHAT);
  assert.strictEqual(turns.team, 'latest');
  at.seedTeamTerminals('cf', subAgents, conv.swarmInfo);
  at.seedTeamTerminals('cf', turns.earlierTeams, null);
  const { list, earlier } = at.agentCards('cf', { subAgents, swarmInfo: conv.swarmInfo, turns, mainLabel: 'Akron' });
  assert.deepStrictEqual(list.map((c) => c.label), ['Akron', 'Supervisor', 'Read files in order', 'Read files in reverse order']);
  assert.deepStrictEqual(earlier.map((c) => c.label), ['Supervisor', 'List folder entries', 'Print the time', 'Supervisor', 'List project folder files', 'Check Node.js version',
    'Worker one: read files forward', 'Worker two: read files in reverse']);
  assert.ok(earlier.every((c) => c.role === 'earlier turn' && c.earlier));
  // Each earlier card draws its own saved terminal, not the latest run's.
  const txt = (k) => at.agentTerminalText('cf', k).replace(/\x1b\[[0-9;]*m/g, '');
  assert.match(txt(earlier[1].key), /List folder entries[\s\S]*List folder entries done\./);
  assert.match(txt(earlier[3].key), /Supervisor · gemini-pro[\s\S]*Four files\./);
  assert.match(txt(list[2].key), /Read files in order done\./);
  assert.doesNotMatch(txt(list[2].key), /List folder entries|List project folder files/);
  assert.match(txt('supervisor'), /No file was read\./);
});

test('F15: a plain answer after a team run moves that team to the earlier turns too', async () => {
  const at = await import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'agentTerminals.js')).href);
  const { deriveSubAgents } = await import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  at._resetAgentTerminals();
  const chat = [...CHAT, user, { role: 'assistant', content: 'Hello.', model: 'claude-haiku-5-5', tools: [] }];
  const conv = { id: 'cp', swarmInfo: CHAT[7].swarmInfo, subAgents: CHAT[7].subAgents };
  const subAgents = deriveSubAgents([], conv, chat, null);
  const turns = at.chatTurns(chat);
  assert.strictEqual(turns.team, 'earlier');
  at.seedTeamTerminals('cp', subAgents, conv.swarmInfo);
  at.seedTeamTerminals('cp', turns.earlierTeams, null);
  const { list, earlier } = at.agentCards('cp', { subAgents, swarmInfo: conv.swarmInfo, turns });
  assert.deepStrictEqual(list.map((c) => c.key), ['main'], 'only the chat\'s agent is working');
  const labels = earlier.map((c) => c.label);
  assert.ok(labels.includes('Read files in order') && labels.includes('Read files in reverse order'), labels.join(', '));
  assert.strictEqual(labels.filter((l) => l === 'Supervisor').length, 3, 'each team run\'s Supervisor once');
  assert.strictEqual(new Set(earlier.map((c) => c.key)).size, earlier.length, 'no card twice');
});

test('F15: a live run\'s "earlier:" keys and the saved ones match, so a card is never doubled', async () => {
  const at = await import(require('node:url').pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'agentTerminals.js')).href);
  at._resetAgentTerminals();
  // Live: run one (t1 "List files"), then run two moves it aside.
  at.feedAgentStatus('cl', { type: 'subagent', id: 't1', name: 'List files', status: 'running', task: 'ls' });
  at.feedAgentTerminal('cl', { type: 'delta', text: 'Done one.', subagent: 'supervisor' });
  at.feedAgentTerminal('cl', { type: 'done', subagent: 'supervisor' });
  at.feedAgentStatus('cl', { type: 'subagent', id: 't1', name: 'List files', status: 'done' });
  at.feedAgentStatus('cl', { type: 'subagent', id: 't1', name: 'Read README', status: 'running', task: 'read' });
  at.feedAgentTerminal('cl', { type: 'delta', text: 'Plan two.', subagent: 'supervisor' });
  // Then the chat saves run two: the earlier run's cards come from the live keys, once each.
  const chat = [user, team(['List files'], 'm', 'Done one.'), user, team(['Read README'], 'm', 'Plan two.')];
  const turns = at.chatTurns(chat);
  assert.deepStrictEqual(turns.earlierTeams.map((a) => a.termKey), ['earlier:Supervisor', 'earlier:List files']);
  at.seedTeamTerminals('cl', turns.earlierTeams, null);
  const { list, earlier } = at.agentCards('cl', { subAgents: chat[3].subAgents, swarmInfo: chat[3].swarmInfo, turns });
  assert.deepStrictEqual(list.map((c) => c.key), ['main', 'supervisor', 't1']);
  assert.deepStrictEqual(earlier.map((c) => c.key), ['earlier:Supervisor', 'earlier:List files']);
  assert.match(at.agentTerminalText('cl', 'earlier:Supervisor'), /Done one\./, 'the live text, not a saved copy over it');
});

// Item 81 F18 (4 Dec 08:41): the Supervisor's live terminal opened on its plan as one raw JSON blob,
// with no name line. The plan below is the one the Supervisor wrote in that run, in the pieces a
// stream sends it.
test('F18: the Supervisor\'s terminal opens with its name and shows its plan as tasks a person reads', () => {
  T._resetAgentTerminals();
  const plan = '{"subtasks":[{"id":"t1","title":"Reply apple","tier":"small","role":"fast","isolation":"readonly","tools":[],"prompt":"Use no tools and do not read, write or change any files. Reply with only the single word: apple","owns":[]},{"id":"t2","title":"Reply pear","tier":"small","role":"fast","isolation":"readonly","tools":[],"prompt":"Use no tools. Reply with only the single word: pear","owns":[]}],"synthesis":"Collect the two replies: t1 gives apple and t2 gives pear."}';
  for (let i = 0; i < plan.length; i += 17) T.feedAgentTerminal('cs', { type: 'delta', text: plan.slice(i, i + 17), subagent: 'supervisor' });
  T.feedAgentTerminal('cs', { type: 'tool', id: 'g', name: 'Bash', args: { command: 'git status --short' }, subagent: 'supervisor' });
  T.feedAgentTerminal('cs', { type: 'delta', text: 'apple\npear', subagent: 'supervisor' });
  const out = plain(T.agentTerminalText('cs', 'supervisor'));
  assert.ok(out.startsWith('── Supervisor ──'), out.slice(0, 60));
  assert.match(out, /Plan › 2 tasks/);
  assert.match(out, /t1 {2}Reply apple · small, fast/);
  assert.match(out, /Reply with only the single word: apple/);
  assert.match(out, /t2 {2}Reply pear · small, fast/);
  assert.match(out, /Then › Collect the two replies/);
  assert.doesNotMatch(out, /"subtasks"|"isolation"|\{"id"/, 'no raw JSON');
  assert.match(out, /\$ git status --short[\s\S]*apple\r\npear/);
});

test('F18: anything else the Supervisor writes shows as written (prose, other JSON, a cut-off plan)', () => {
  T._resetAgentTerminals();
  T.feedAgentTerminal('co', { type: 'delta', text: '{"answer": 4}', subagent: 'supervisor' });
  T.feedAgentTerminal('co', { type: 'delta', text: '\nDone.', subagent: 'supervisor' });
  assert.match(plain(T.agentTerminalText('co', 'supervisor')), /\{"answer": 4\}\r\nDone\./);
  // A plan that never closes (the run stopped) is shown as it came when the next event arrives.
  T.feedAgentTerminal('cc', { type: 'delta', text: '{"subtasks":[{"id":"t1"', subagent: 'supervisor' });
  T.feedAgentTerminal('cc', { type: 'cancelled', subagent: 'supervisor' });
  const cut = plain(T.agentTerminalText('cc', 'supervisor'));
  assert.match(cut, /\{"subtasks":\[\{"id":"t1"[\s\S]*── stopped ──/);
  // A worker's own JSON is never touched.
  T.feedAgentTerminal('cw', { type: 'delta', text: '{"subtasks":[]}', agentId: 't1' });
  assert.strictEqual(plain(T.agentTerminalText('cw', 't1')), '{"subtasks":[]}');
});

test('F16, F17: an earlier turn\'s card has no note box; leaving one agent comes back at its card', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'AgentTerminals.jsx'), 'utf8');
  assert.match(src, /\{!agent\.earlier && (?:!agent\.noNotes && )?<StepIn /);
  assert.match(src, /data-agent-key=\{agent\.key\}/);
  assert.match(src, /if \(f === a\.key\) \{ backTo\.current = a\.key; return null; \}/);
  assert.match(src, /el\.scrollIntoView\(\{ block: 'start' \}\)/);
  assert.match(src, /<div ref=\{listRef\} className=\{'agent-lives'/);
});
