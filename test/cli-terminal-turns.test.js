'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 63: "Continue in chat". The turns typed in the agent's own terminal since it opened are read
// back from the CLI's session file (Claude Code, Codex) and join the chat; the chat's resume record
// then points at that session, so its next turn continues it with only the new message.
// Code: electron/cli-terminal-turns.js, the button in src/components/chat/AgentTerminal.jsx,
// continueInChat in src/App.jsx.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const turns = require('../electron/cli-terminal-turns');

function tmp() { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cic-'))); }
const iso = (ms) => new Date(ms).toISOString();

function claudeSession(cfgDir, cwd, sessionId, lines) {
  const dir = path.join(cfgDir, 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${sessionId}.jsonl`);
  fs.writeFileSync(f, lines.map((l) => JSON.stringify({ sessionId, cwd, ...l })).join('\n') + '\n');
  return f;
}
const cUser = (text, ms) => ({ type: 'user', timestamp: iso(ms), message: { role: 'user', content: text } });
const cBot = (text, ms, extra = []) => ({ type: 'assistant', timestamp: iso(ms), message: { role: 'assistant', model: 'claude-test', content: [{ type: 'text', text }, ...extra] } });

test('Claude Code: only the turns since the terminal opened, from the session it resumed', () => {
  const cfg = tmp(); const cwd = '/Users/Shared/proj a';
  const t0 = Date.now() - 60000;
  claudeSession(cfg, cwd, 'sess-1111', [
    cUser('old question from the chat', t0 - 50000), cBot('old answer', t0 - 49000),
    cUser('add a test for the cart', t0 + 1000),
    cBot('Added test/cart.test.js', t0 + 5000, [{ type: 'tool_use', id: 'tu1', name: 'Write', input: { file_path: 'test/cart.test.js', content: 'x' } }]),
  ]);
  const r = turns.terminalTurns({ agentId: 'claude', sessionId: 'sess-1111', cwd, since: t0, env: { CLAUDE_CONFIG_DIR: cfg } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.sessionId, 'sess-1111');
  assert.deepStrictEqual(r.messages.map((m) => [m.role, m.content]), [['user', 'add a test for the cart'], ['assistant', 'Added test/cart.test.js']]);
  assert.strictEqual(r.messages[1].tools[0].name, 'Write', 'the tools it ran come along');
});

test('a second click brings only turns after the last one brought, even when they were written in the same second (hand round 1, 1.7.58)', () => {
  const cfg = tmp(); const t0 = Date.now() - 60000;
  claudeSession(cfg, '/w4', 'sess-4444', [
    cUser('add a cart page', t0 + 100), cBot('done cart', t0 + 300),
    cUser('rename the button', t0 + 500), cBot('done rename', t0 + 700),
  ]);
  const env = { CLAUDE_CONFIG_DIR: cfg };
  const first = turns.terminalTurns({ agentId: 'claude', cwd: '/w4', since: t0, env });
  assert.strictEqual(first.messages.length, 4);
  const last = Math.max(...first.messages.map((m) => m.ts));
  assert.deepStrictEqual(turns.terminalTurns({ agentId: 'claude', cwd: '/w4', since: t0, after: last, env }), { ok: false, reason: 'nothing_new' });
  fs.appendFileSync(path.join(cfg, 'projects', '-w4', 'sess-4444.jsonl'), [cUser('dark mode', t0 + 900), cBot('done dark', t0 + 950)].map((l) => JSON.stringify({ sessionId: 'sess-4444', cwd: '/w4', ...l })).join('\n') + '\n');
  const next = turns.terminalTurns({ agentId: 'claude', cwd: '/w4', since: t0, after: last, env });
  assert.deepStrictEqual(next.messages.map((m) => m.content), ['dark mode', 'done dark']);
});

test('Claude Code: a new terminal session is found by its folder; another folder is not taken', () => {
  const cfg = tmp(); const t0 = Date.now() - 60000;
  claudeSession(cfg, '/work/other', 'sess-other', [cUser('elsewhere', t0 + 2000), cBot('no', t0 + 3000)]);
  claudeSession(cfg, '/work/mine', 'sess-mine', [cUser('rename the button', t0 + 1000), cBot('Renamed it', t0 + 1500)]);
  const r = turns.terminalTurns({ agentId: 'claude', sessionId: '', cwd: '/work/mine/', since: t0, env: { CLAUDE_CONFIG_DIR: cfg } });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.sessionId, 'sess-mine');
  assert.strictEqual(r.messages[0].content, 'rename the button');
  const none = turns.terminalTurns({ agentId: 'claude', cwd: '/work/none', since: t0, env: { CLAUDE_CONFIG_DIR: cfg } });
  assert.deepStrictEqual(none, { ok: false, reason: 'nothing_new' });
});

test('nothing typed yet, an agent without readable sessions, or no terminal: a plain reason', () => {
  const cfg = tmp(); const t0 = Date.now();
  claudeSession(cfg, '/w', 'sess-2222', [cUser('before', t0 - 90000), cBot('before', t0 - 80000)]);
  assert.deepStrictEqual(turns.terminalTurns({ agentId: 'claude', sessionId: 'sess-2222', cwd: '/w', since: t0, env: { CLAUDE_CONFIG_DIR: cfg } }), { ok: false, reason: 'nothing_new' });
  assert.deepStrictEqual(turns.terminalTurns({ agentId: 'grok', cwd: '/w', since: t0 }), { ok: false, reason: 'not_supported' });
  assert.deepStrictEqual(turns.terminalTurns({ agentId: 'claude', cwd: '/w', since: 0 }), { ok: false, reason: 'no_terminal' });
});

test('what Akron put in front of the first message does not come back into the chat as the person\'s words', () => {
  const cfg = tmp(); const home = tmp(); const t0 = Date.now() - 60000; const { missedBy } = require('../electron/cli-session-history');
  const { before } = missedBy([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }], [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'quick one' }, { role: 'assistant', content: 'its answer' }]); assert.match(before, /quick one/);
  claudeSession(cfg, '/w5', 'sess-5555', [cUser(`${before}now in the terminal\nand a second line`, t0 + 500), cBot('ok', t0 + 900)]);
  assert.deepStrictEqual(turns.terminalTurns({ agentId: 'claude', sessionId: 'sess-5555', cwd: '/w5', since: t0, env: { CLAUDE_CONFIG_DIR: cfg } }).messages.map((m) => m.content), ['now in the terminal\nand a second line', 'ok']);
  const dir = path.join(home, 'sessions', '2026', '12', '05'); fs.mkdirSync(dir, { recursive: true }); const id = '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0002';
  fs.writeFileSync(path.join(dir, `rollout-2026-12-05T19-00-00-${id}.jsonl`), [{ type: 'session_meta', timestamp: iso(t0), payload: { id, cwd: '/w5' } }, { type: 'event_msg', timestamp: iso(t0 + 500), payload: { type: 'user_message', message: `${before}now in the terminal` } }, { type: 'event_msg', timestamp: iso(t0 + 900), payload: { type: 'agent_message', message: 'ok' } }].map((l) => JSON.stringify(l)).join('\n'));
  assert.deepStrictEqual(turns.terminalTurns({ agentId: 'chatgpt', sessionId: id, cwd: '/w5', since: t0, env: { CODEX_HOME: home } }).messages.map((m) => m.content), ['now in the terminal', 'ok']);
});

test('a reply without its question at the start is left out', () => {
  const cfg = tmp(); const t0 = Date.now() - 60000;
  claudeSession(cfg, '/w2', 'sess-3333', [cUser('long task', t0 - 5000), cBot('done after it opened', t0 + 500), cUser('next', t0 + 900), cBot('ok', t0 + 1200)]);
  const r = turns.terminalTurns({ agentId: 'claude', sessionId: 'sess-3333', cwd: '/w2', since: t0, env: { CLAUDE_CONFIG_DIR: cfg } });
  assert.deepStrictEqual(r.messages.map((m) => m.content), ['next', 'ok']);
});

test('Codex: user and agent messages from the rollout file, with its thread id', () => {
  const home = tmp(); const t0 = Date.now() - 60000;
  const dir = path.join(home, 'sessions', '2026', '12', '05');
  fs.mkdirSync(dir, { recursive: true });
  const id = '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000';
  const L = [
    { type: 'session_meta', timestamp: iso(t0 - 9000), payload: { id, cwd: '/w3' } },
    { type: 'event_msg', timestamp: iso(t0 - 5000), payload: { type: 'user_message', message: 'old' } },
    { type: 'response_item', timestamp: iso(t0 + 1000), payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>x</environment_context>' }] } },
    { type: 'event_msg', timestamp: iso(t0 + 1000), payload: { type: 'user_message', message: 'make the header sticky' } },
    { type: 'event_msg', timestamp: iso(t0 + 3000), payload: { type: 'agent_message', message: 'Looking at the CSS.' } },
    { type: 'event_msg', timestamp: iso(t0 + 4000), payload: { type: 'agent_message', message: 'Done: header is sticky.' } },
  ];
  fs.writeFileSync(path.join(dir, `rollout-2026-12-05T19-00-00-${id}.jsonl`), L.map((l) => JSON.stringify(l)).join('\n'));
  const r = turns.terminalTurns({ agentId: 'chatgpt', sessionId: id, cwd: '/w3', since: t0, env: { CODEX_HOME: home } });
  assert.strictEqual(r.ok, true, JSON.stringify(r));
  assert.strictEqual(r.sessionId, id);
  assert.deepStrictEqual(r.messages.map((m) => [m.role, m.content]), [['user', 'make the header sticky'], ['assistant', 'Looking at the CSS.\n\nDone: header is sticky.']]);
});

test('adoptSession: the chat\'s Claude record points at the terminal session, so the next turn resumes it with only the new message', () => {
  const resume = require('../electron/claude-resume');
  const now = Date.now();
  resume.record('conv-cic', { sessionId: 'chat-sess-1', key: 'K1', history: [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }], cwd: '/w', now });
  const history = [
    { role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' },
    { role: 'user', content: 'add a test for the cart', fromTerminal: 'Claude Code' }, { role: 'assistant', content: 'Added test/cart.test.js' },
  ];
  assert.strictEqual(turns.adoptSession('conv-cic', { agentId: 'claude', sessionId: 'term-sess-9', history, now }), true);
  const plan = resume.planResume('conv-cic', { key: 'K1', incoming: [...history.map((m) => ({ role: m.role, content: m.content })), { role: 'user', content: 'now run it' }], now: now + 1000 });
  assert.deepStrictEqual(plan, { ok: true, sessionId: 'term-sess-9', text: 'now run it' });
  // No record (a chat that never ran on Claude Code), a draft or a bad id: nothing is written.
  assert.strictEqual(turns.adoptSession('conv-none', { agentId: 'claude', sessionId: 'term-sess-9', history, now }), false);
  assert.strictEqual(turns.adoptSession('draft', { agentId: 'claude', sessionId: 'term-sess-9', history, now }), false);
  assert.strictEqual(turns.adoptSession('conv-cic', { agentId: 'claude', sessionId: 'x; rm -rf ~', history, now }), false);
});

test('adoptSession: a chat whose last turn was an ordinary coding turn goes on in that session, and is told nothing twice', () => {
  const resume = require('../electron/claude-resume'); const now = Date.now();
  const first = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'hello' }]; const history = [...first, { role: 'user', content: 'and in the terminal' }, { role: 'assistant', content: 'done there' }];
  resume.record('conv-two', { sessionId: 'full-sess-1', key: 'FULL', history: first, cwd: '/w', now: now - 5000 }); resume.record('conv-two#solo', { sessionId: 'solo-sess-1', key: 'SOLO', history: first, cwd: '/w', now: now - 1000 });
  assert.strictEqual(turns.adoptSession('conv-two', { agentId: 'claude', sessionId: 'solo-sess-1', history, now }), true);
  const next = [...history, { role: 'user', content: 'now run it' }];
  assert.deepStrictEqual(resume.planResume('conv-two#solo', { key: 'SOLO', incoming: next, now: now + 1000 }), { ok: true, sessionId: 'solo-sess-1', text: 'now run it' });
  const entries = JSON.parse(fs.readFileSync(resume.file(), 'utf8')).entries; assert.strictEqual(entries['conv-two'].sessionId, 'full-sess-1', 'the other one is left as it was');
});

test('adoptSession: Codex thread record too', () => {
  const file = path.join(process.env.AUTOBOT_HOME, 'codex-threads.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ 'conv-cx': { threadId: 'old-thread', key: 'KC', at: 1, history: [] } }));
  assert.strictEqual(turns.adoptSession('conv-cx', { agentId: 'chatgpt', sessionId: '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000', history: [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }] }), true);
  const rec = JSON.parse(fs.readFileSync(file, 'utf8'))['conv-cx'];
  assert.strictEqual(rec.threadId, '0199aaaa-bbbb-4ccc-8ddd-eeeeffff0000');
  assert.strictEqual(rec.key, 'KC');
  assert.strictEqual(rec.history.length, 2);
});

test('the terminal bar offers Continue in chat and the app adds the turns, tagged, then adopts the session', () => {
  const root = path.join(__dirname, '..');
  const term = fs.readFileSync(path.join(root, 'src/components/chat/AgentTerminal.jsx'), 'utf8');
  assert.match(term, /CONTINUE_IN_CHAT = new Set\(\['claude', 'chatgpt'\]\)/);
  assert.match(term, /data-testid="agent-term-continue-chat"/);
  assert.match(term, /since: L\.startedAt,\s*after: L\.broughtTo \|\| 0/, 'a second click brings only what is new');
  const app = fs.readFileSync(path.join(root, 'src/App.jsx'), 'utf8');
  assert.strictEqual((app.match(/onContinueInChat=\{/g) || []).length, 2, 'both terminals (main surface and right pane)');
  assert.match(app, /const continueInChat = useContinueInChat\(/);
  const hook = fs.readFileSync(path.join(root, 'src/hooks/useContinueInChat.js'), 'utf8');
  assert.match(hook, /fromTerminal: label \|\| 'terminal'/);
  assert.match(hook, /window\.autobot\.cliAdoptSession\(convId, agentId, sessionId/);
  // Hand round 2 (1.7.58): a chat made from a draft works in the terminal's folder, saved before it becomes active.
  assert.match(term, /cwd: r\.cwd \|\| \(launch && launch\.dir\) \|\| cwd \|\| ''/);
  const cic = fs.readFileSync(path.join(root, 'src/hooks/useContinueInChat.js'), 'utf8');
  assert.ok(cic.indexOf('window.autobot.setWorkspace(convId, dir)') > -1 && cic.indexOf('window.autobot.setWorkspace(convId, dir)') < cic.indexOf('setActiveId(convId)'), 'folder saved before the chat becomes active');
  assert.match(cic, /cwd: dir, cwdFromTerminal: true/);
  assert.match(app, /conv\.cwdFromTerminal\)\) \{ setSessionCwd\(conv\.cwd, targetId\); return; \}/);
  assert.match(app, /data-testid="msg-from-terminal"><Icon name="CommandLine" size=\{11\} \/> From the terminal · \{m\.fromTerminal\}/);
  const pre = fs.readFileSync(path.join(root, 'electron/preload.js'), 'utf8');
  assert.match(pre, /cliTerminalTurns: \(agentId, opts\) => ipcRenderer\.invoke\('autobot:cliTerminalTurns'/);
  assert.match(pre, /cliAdoptSession: \(convId, agentId, sessionId, history\) => ipcRenderer\.invoke\('autobot:cliAdoptSession'/);
});
