'use strict';
require('./helpers/seal');
/** Jobs through the Claude Code of this computer: what it is started with, what comes back, and that it is closed in. A made-up `claude` plays its part. */
const test = require('node:test');
const assert = require('node:assert');
const { EventEmitter } = require('events');
const fs = require('fs');
const { createClaudeDriver, findClaude, envFor, RULES } = require('../src/claude-driver');

function fake(play) {
  const made = [];
  const spawnFn = (cmd, args, opt) => {
    const c = new EventEmitter(); c.cmd = cmd; c.args = args; c.opt = opt; c.heard = []; c.stdout = new EventEmitter(); c.stderr = new EventEmitter(); c.stdout.setEncoding = c.stderr.setEncoding = () => {};
    const gone = () => { if (!c.dead) { c.dead = true; setImmediate(() => c.emit('close', 0)); } };
    c.say = (m) => c.stdout.emit('data', `${JSON.stringify(m)}\n`);
    c.stdin = { on() {}, end() { c.ended = true; gone(); }, write: (l) => { c.heard.push(JSON.parse(l)); play(c, c.heard.length); } }; c.kill = gone;
    const flag = (n) => args[args.indexOf(n) + 1]; c.config = JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')); c.rules = fs.readFileSync(flag('--system-prompt-file'), 'utf8');
    made.push(c); return c;
  };
  return { made, spawnFn };
}
const use = (c, id, name, input) => c.say({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name: `mcp__swoopdive__${name}`, input }] } });
const got = (c, id, text, bad) => c.say({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, ...(bad ? { is_error: true } : {}), content: [{ type: 'text', text }, { type: 'image' }] }] } });
const over = (c, result, more = {}) => c.say({ type: 'result', subtype: 'success', result, ...more });
const entry = { command: '/x/swoopdive', args: ['mcp'], env: { A: '1' } };
const driver = (f, o = {}) => createClaudeDriver({ entry, bin: '/x/bin/claude', spawnFn: f.spawnFn, ...o });

test('claude: a job goes in over stdin, its steps come out as events, and done is what the screen has proven', async () => {
  const f = fake((c) => {
    c.say({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'swoopdive', status: 'connected' }] });
    use(c, '1', 'swoopdive_start', { task: 'x', app: 'browser', steps: [{ action: 'key', combo: 'cmd+t' }, { action: 'type', text: 'example.com\n' }], expect: 'Example' });
    got(c, '1', '2 steps done. Job ended (done): "Example" is on the screen. [2 actions, 2.0 s]'); over(c, 'It is open.');
  });
  const seen = []; const r = await driver(f).run({ task: 'open "example.com"; rm -rf /', onEvent: (e) => seen.push(e) });
  assert.deepStrictEqual([r.status, r.message, r.actions], ['done', 'It is open.', 3]);
  assert.deepStrictEqual(seen.filter((e) => e.kind !== 'doing').map((e) => e.command || e.kind), ['started', 'open browser', 'press cmd+t', 'type 12 characters', 'ended']); assert.deepStrictEqual([seen[1].kind, seen[1].commands], ['doing', ['open browser', 'press cmd+t', 'type 12 characters']], 'told when they begin, not only when they are done');
  const c = f.made[0]; assert.strictEqual(c.heard[0].message.content[0].text, 'open "example.com"; rm -rf /'); assert.ok(!c.args.join(' ').includes('example.com'), 'the task is on no command line');
  assert.deepStrictEqual(c.config, { mcpServers: { swoopdive: { type: 'stdio', command: '/x/swoopdive', args: ['mcp'], env: { A: '1', SWOOPDIVE_SAY: '1', SWOOPDIVE_HOST_PID: String(process.pid) } } } }); assert.strictEqual(c.rules, RULES);
  const after = (n) => c.args[c.args.indexOf(n) + 1];
  assert.deepStrictEqual([after('--tools'), after('--allowedTools'), after('--setting-sources')], ['', 'mcp__swoopdive', ''], 'no shell, no files, no settings or hooks of the user'); assert.ok(c.args.includes('--strict-mcp-config') && !c.args.some((a) => /dangerously|bypass/i.test(a)));
  for (let i = 0; i < 100 && !(c.ended && !fs.existsSync(c.opt.cwd)); i++) await new Promise((x) => setTimeout(x, 20)); assert.ok(c.ended && !fs.existsSync(c.opt.cwd), 'it is closed and its folder is gone');
});

test('claude: started ahead it takes the next job, and a question needs no computer', async () => {
  const f = fake((c) => over(c, '42.')); const d = driver(f); d.warm(); d.warm(); assert.strictEqual(f.made.length, 1); assert.strictEqual(f.made[0].heard.length, 0, 'nothing is asked ahead');
  const r = await d.run({ task: 'what is 7 times 6' }); assert.deepStrictEqual([r.status, r.message, r.actions, f.made.length], ['done', '42.', 0, 1]);
  d.warm(); d.close(); assert.ok(f.made[1].ended, 'one that waits is closed too');
});

test('claude: a job it leaves open or gives up is not done, and a step that failed is not counted', async () => {
  const open = fake((c) => { use(c, '1', 'swoopdive_start', { task: 'x' }); got(c, '1', 'Ready. Picture 1, 800×500 pixels.'); over(c, 'All done!'); });
  assert.strictEqual((await driver(open).run({ task: 'x' })).status, 'failed', 'its word alone is no proof');
  const seen = []; const bad = fake((c) => { use(c, '1', 'swoopdive_steps', { steps: [{ action: 'key', combo: 'a' }, { action: 'click', name: 'Save' }, { action: 'key', combo: 'b' }] }); got(c, '1', 'Step 2 of 3 (later ones were not done): Not done: no control named “Save”. Picture 2, 8×5 pixels.', true); use(c, '2', 'swoopdive_stop', {}); got(c, '2', 'Stopped after 1 actions.'); over(c, 'There is no Save button.'); });
  const r = await driver(bad).run({ task: 'x', onEvent: (e) => e.kind === 'action' && seen.push([e.command, e.ok]) });
  assert.deepStrictEqual([r.status, r.message, r.actions, seen], ['failed', 'There is no Save button.', 1, [['press a', true], ['click Save', false]]]);
});

test('claude: Esc twice and the Stop button end it, a word goes in while it works, a second job is refused', async () => {
  const esc = fake((c) => { use(c, '1', 'swoopdive_start', { task: 'x' }); got(c, '1', 'Job ended (stopped): Stopped by you. [1 action, 1.0 s]', true); });
  assert.deepStrictEqual((await driver(esc).run({ task: 'x' })).status, 'stopped');
  const f = fake(() => {}); const d = driver(f); const job = d.run({ task: 'long' }); assert.ok(d.busy()); assert.strictEqual((await d.run({ task: 'other' })).status, 'failed');
  assert.ok(d.steer('the blue one').ok); assert.strictEqual(f.made[0].heard[1].message.content[0].text, 'the blue one'); assert.ok(d.stop()); assert.strictEqual((await job).status, 'stopped'); assert.ok(f.made[0].ended); assert.ok(!d.stop() && !d.steer('x').ok);
});

test('claude: what is wrong is said in plain words', async () => {
  for (const [text, want] of [['Invalid API key · Please run /login', /not signed in/], ['Claude AI usage limit reached|1766500000', /reached its limit/], ['Credit balance is too low', /no credit/]]) assert.match((await driver(fake((c) => over(c, text, { is_error: true }))).run({ task: 'x' })).message, want);
  assert.match((await driver(fake((c) => { c.stderr.emit('data', 'boom'); c.kill(); })).run({ task: 'x' })).message, /boom/);
  assert.match((await driver(fake((c) => c.say({ type: 'system', subtype: 'init', mcp_servers: [{ name: 'swoopdive', status: 'failed' }] }))).run({ task: 'x' })).message, /own tools/);
  assert.match((await driver(fake(() => {}), { silentMs: 20 }).run({ task: 'x' })).message, /did not answer/);
});

test('claude: it is found without a shell PATH, and nothing of a session around it goes along', () => {
  assert.strictEqual(findClaude({ env: { PATH: '/usr/bin' }, home: '/Users/me', platform: 'darwin', exists: (p) => p === '/opt/homebrew/bin/claude' }), '/opt/homebrew/bin/claude');
  assert.strictEqual(findClaude({ env: { APPDATA: 'C:\\R' }, home: 'C:\\U', platform: 'win32', exists: (p) => p === 'C:\\R\\npm\\claude.cmd' }), 'C:\\R\\npm\\claude.cmd');
  assert.strictEqual(findClaude({ env: { PATH: '.:bin' }, home: '/h', platform: 'darwin', exists: (p) => !p.startsWith('/') }), '', 'never from the current folder');
  const e = envFor({ PATH: '/usr/bin', HOME: '/h', CLAUDECODE: '1', CLAUDE_CODE_SESSION_ID: 'x', CLAUDE_CODE_OAUTH_TOKEN: 't', NODE_OPTIONS: '--inspect', ELECTRON_RUN_AS_NODE: '1' }, '/x/bin/claude');
  assert.deepStrictEqual([e.CLAUDECODE, e.CLAUDE_CODE_SESSION_ID, e.NODE_OPTIONS, e.ELECTRON_RUN_AS_NODE, e.CLAUDE_CODE_OAUTH_TOKEN, e.HOME], [undefined, undefined, undefined, undefined, 't', '/h']); assert.match(e.PATH, /^\/x\/bin/);
});

// The owner, 27 Dec 2026, on a Windows PC: "even though claude code installed is not detecting". It was looked for in three places only.
test('claude: it is found wherever its installers put it, also as the copy of the VS Code extension; the Claude app alone is told apart', () => {
  const { claudeInApp } = require('../src/claude-driver'); const U = 'C:\\Users\\kim'; const L = `${U}\\AppData\\Local`; const R = `${U}\\AppData\\Roaming`; const env = { APPDATA: R, LOCALAPPDATA: L, ProgramFiles: 'C:\\Program Files', Path: `C:\\Windows;${L}\\Microsoft\\WindowsApps` };
  const win = (files, dirs = {}) => ({ env, home: U, platform: 'win32', exists: (f) => files.includes(f), names: (d) => dirs[d] || [] });
  for (const f of [`${U}\\.local\\bin\\claude.exe`, `${R}\\npm\\claude.cmd`, `${L}\\Microsoft\\WinGet\\Links\\claude.exe`, 'C:\\Program Files\\WinGet\\Links\\claude.exe', `${L}\\pnpm\\claude.cmd`, `${L}\\Volta\\bin\\claude.exe`, `${U}\\scoop\\shims\\claude.exe`, `${U}\\.bun\\bin\\claude.exe`, 'C:\\Windows\\claude.exe']) assert.strictEqual(findClaude(win([f])), f);
  const pack = 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8wekyb3d8bbwe'; assert.strictEqual(findClaude(win([`${L}\\Microsoft\\WinGet\\Packages\\${pack}\\claude.exe`], { [`${L}\\Microsoft\\WinGet\\Packages`]: ['Git.Git_x', pack] })), `${L}\\Microsoft\\WinGet\\Packages\\${pack}\\claude.exe`);
  const ext = (v) => `${U}\\.vscode\\extensions\\anthropic.claude-code-${v}-win32-x64\\resources\\native-binary\\claude.exe`; const dirs = { [`${U}\\.vscode\\extensions`]: ['anthropic.claude-code-2.1.99-win32-x64', 'openai.chatgpt-26.1-win32-x64', 'anthropic.claude-code-2.1.358-win32-x64'] };
  assert.strictEqual(findClaude(win([ext('2.1.99'), ext('2.1.358')], dirs)), ext('2.1.358'), 'the newest'); assert.strictEqual(findClaude(win([ext('2.1.99')], dirs)), ext('2.1.99')); assert.strictEqual(findClaude(win([ext('2.1.358'), `${R}\\npm\\claude.cmd`], dirs)), `${R}\\npm\\claude.cmd`, 'an installed one goes first');
  assert.strictEqual(findClaude(win([`${L}\\Microsoft\\WindowsApps\\claude.exe`])), '', 'that name opens the Claude app');
  assert.strictEqual(findClaude({ env: {}, home: '/Users/alice', platform: 'darwin', names: (d) => (d === '/Users/alice/.cursor/extensions' ? ['anthropic.claude-code-2.1.358-darwin-arm64'] : []), exists: (f) => f.endsWith('/resources/native-binary/claude') }), '/Users/alice/.cursor/extensions/anthropic.claude-code-2.1.358-darwin-arm64/resources/native-binary/claude');
  assert.ok(claudeInApp(win([], { [`${R}\\Claude\\claude-code`]: ['2.1.358'] }))); assert.ok(claudeInApp(win([], { [`${L}\\Packages`]: ['Microsoft.Paint_8', 'Claude_pzs8sxrjxfjjc'], [`${L}\\Packages\\Claude_pzs8sxrjxfjjc\\LocalCache\\Roaming\\Claude\\claude-code`]: ['2.1.358'] })));
  assert.ok(claudeInApp({ env: {}, home: '/Users/alice', platform: 'darwin', names: (d) => (d === '/Users/alice/Library/Application Support/Claude/claude-code' ? ['predownload-version', '2.1.358'] : []) })); assert.ok(!claudeInApp(win([], { [`${R}\\Claude\\claude-code`]: ['predownload-version'] })));
});

test('claude: a .cmd on Windows goes through the shell, with every part in quotes and none of the user\'s words', async () => {
  const f = fake((c) => over(c, 'ok')); const seen = []; const d = createClaudeDriver({ entry, bin: 'C:\\R x\\npm\\claude.cmd', platform: 'win32', spawnFn: (cmd, args, opt) => { seen.push([cmd, args.every((a) => /^"[^"]*"$/.test(a)), opt.shell]); return f.spawnFn(cmd, args.map((a) => a.slice(1, -1)), opt); } });
  await d.run({ task: 'say "hi" & calc' }); assert.deepStrictEqual(seen, [['"C:\\R x\\npm\\claude.cmd"', true, true]]);
});

test('claude: a sentence that came with the proof ends the job at once; without the proof it counts for nothing', async () => {
  const f = fake((c) => { use(c, '1', 'swoopdive_start', { task: 'x', app: 'Calculator', steps: [{ action: 'type', text: '63*27=' }], expect: '1701', say: '63 mal 27 ist 1701.' }); got(c, '1', '1 step done. Job ended (done): "1701" is on the screen. [2 actions, 0.6 s]'); });
  const r = await driver(f).run({ task: 'x' }); assert.deepStrictEqual([r.status, r.message, r.actions], ['done', '63 mal 27 ist 1701.', 2], 'no further word from the model is waited for');
  const g = fake((c) => { use(c, '1', 'swoopdive_start', { task: 'x', steps: [{ action: 'type', text: '63*27=' }], expect: '1701', say: 'It is 1701.' }); got(c, '1', '1 step done. "1701" is not on the screen. Picture 2, 800×500 pixels.'); over(c, 'It did not work.'); });
  const no = await driver(g).run({ task: 'x' }); assert.deepStrictEqual([no.status, no.message], ['failed', 'It did not work.']);
});

test('mcp: the sentence is offered only to a driver that reads it out', async () => {
  const { PassThrough } = require('stream'); const { serve } = require('../src/mcp');
  const list = async () => { const input = new PassThrough(); const output = new PassThrough(); let got = ''; output.on('data', (d) => { got += d; }); const over = serve({ tools: { close: async () => {} }, input, output }); input.write('{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n'); input.end(); await over; return JSON.parse(got).result.tools.filter((t) => t.inputSchema.properties.say).map((t) => t.name); };
  assert.deepStrictEqual(await list(), []); process.env.SWOOPDIVE_SAY = '1'; try { assert.deepStrictEqual(await list(), ['swoopdive_start', 'swoopdive_steps', 'swoopdive_finish']); } finally { delete process.env.SWOOPDIVE_SAY; }
});

test('claude: a planned last word counts as the answer only when it is one', () => {
  const { answers } = require('../src/claude-driver');
  assert.strictEqual(answers('open the article on Apollo 11 and tell me on which date it landed', 'The Apollo 11 article is open.', 'Apollo 11'), '', 'where it stands is no answer');
  assert.strictEqual(answers('What is 63 times 27?', '63 times 27 is 1,701.', '1701'), '63 times 27 is 1,701.');
  assert.strictEqual(answers('Work out 63 times 27', 'It is 1,701.', '1701'), 'It is 1,701.'); assert.strictEqual(answers('open a new tab', 'A new tab is open.', 'New Tab'), 'A new tab is open.');
  assert.strictEqual(answers('Sag mir, wann der Zug fährt', 'Der Fahrplan ist offen.', 'Fahrplan'), '');
});
