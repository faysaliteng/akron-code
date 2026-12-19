'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 2 Dec 21:59: the Browser Bot browsed in Akron Code's internal browser instead of its own
// bound tab, because a CLI model behind "akron-default" ran as its own agent. The CLI now answers
// as a plain model; the extension's tab tools are described in text and its calls go back to it.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const emu = require('../electron/ext-tool-emulation');

const tools = [
  { type: 'function', function: { name: 'navigate', description: 'Open a URL in the bound tab', parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] } } },
  { type: 'function', function: { name: 'get_page_text', description: 'Read the page', parameters: { type: 'object', properties: {} } } },
];

test('the prompt names the bound tab and forbids any other browser', () => {
  const p = emu.toolProtocol(tools);
  assert.match(p, /act on the tab the Browser Bot is bound to/);
  assert.match(p, /Never open, mention or use any other browser \(no built-in, desktop or headless browser\)\./);
  assert.match(p, /- navigate\(url\*: string\): Open a URL in the bound tab/);
  assert.ok(!/browser_open|built-in browser use/.test(p), 'no Akron browser tools offered');
});

test('history with tool calls and results becomes a text transcript', () => {
  const t = emu.toTextTranscript([
    { role: 'user', content: 'open akroncode.dev' },
    { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'navigate', arguments: '{"url":"https://akroncode.dev"}' } }] },
    { role: 'tool', tool_call_id: 'c1', content: 'Opened https://akroncode.dev' },
    { role: 'tool', tool_call_id: 'c2', name: 'screenshot', content: [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA' } }] },
  ], tools);
  assert.strictEqual(t[0].role, 'system');
  assert.strictEqual(t[2].content, '```tool\n{"name":"navigate","arguments":{"url":"https://akroncode.dev"}}\n```');
  assert.deepStrictEqual(t[3], { role: 'user', content: 'TOOL RESULT c1 (navigate):\nOpened https://akroncode.dev' });
  assert.strictEqual(t[4].content[0].text, 'TOOL RESULT c2 (screenshot):');
  assert.strictEqual(t[4].content[1].type, 'image_url', 'screenshots stay images');
  assert.ok(t.every((m) => !m.tool_calls && m.role !== 'tool'));
});

test('a reply\'s tool blocks become tool_calls for the extension; unknown tools are ignored', () => {
  const r = emu.fromTextReply('Opening the site.\n```tool\n{"name":"navigate","arguments":{"url":"https://akroncode.dev/#tour"}}\n```\n```tool\n{"name":"browser_open","arguments":{"url":"x"}}\n```', tools);
  assert.strictEqual(r.toolCalls.length, 1);
  assert.strictEqual(r.toolCalls[0].function.name, 'navigate');
  assert.deepStrictEqual(JSON.parse(r.toolCalls[0].function.arguments), { url: 'https://akroncode.dev/#tour' });
  assert.match(r.toolCalls[0].id, /^call_ext_/);
  assert.strictEqual(r.content, 'Opening the site.');
  const done = emu.fromTextReply('Here are the demos: Tip calculator, Swarm run.', tools);
  assert.deepStrictEqual(done.toolCalls, []);
  assert.strictEqual(done.content, 'Here are the demos: Tip calculator, Swarm run.');
});

test('wired: the bridge emulates tools only for a CLI model, hands calls back, never streams raw blocks', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'extbridge.js'), 'utf8');
  assert.match(src, /emulate = Boolean\(extTools && list\[0\] && require\('\.\/cli-runner'\)\.isCliProvider\(list\[0\]\)\)/);
  assert.match(src, /messages: emulate \? emu\.toTextTranscript\(normalizedMessages, extTools\) : normalizedMessages,\n\s+tools: emulate \? undefined : \(extTools \|\| undefined\),/, 'the CLI gets no tools of its own (plain model, one turn)');
  assert.match(src, /if \(emulate\) return; \/\/ the reply may hold tool blocks/);
  assert.match(src, /const tcs = emulate \? emuCalls :/);
  assert.match(src, /const finish = emulate \? \(tcs \? 'tool_calls' : 'stop'\)/, 'live check 22:18: finish_reason was "stop" with a tool call');
});

test('owner\'s Brave run, 3 Dec 01:10: <invoke> calls reach the extension; made-up results are dropped', () => {
  const emu = require('../electron/ext-tool-emulation');
  const tools = ['navigate', 'open_tab', 'read_text', 'list_tabs'].map((name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } }));
  const reply = [
    '<invoke name="navigate">',
    '<parameter name="url">https://akroncode.dev</parameter>',
    '</invoke>',
    '"""',
    '{"error": "Tool \'navigate\' is not available in this environment."}',
    '"""',
    '',
    '<invoke name="open_tab">',
    '<parameter name="url">https://akroncode.dev</parameter>',
    '<parameter name="active">true</parameter>',
    '</invoke>',
    '"""',
    '{"error": "Tool \'open_tab\' is not available in this environment."}',
    '"""',
    'I couldn\'t open akroncode.dev. Every browser tool I tried returned "Tool not available in this environment."',
  ].join('\n');
  const r = emu.fromTextReply(reply, tools);
  // Only the first call runs (one per reply); the model sees its real result next.
  assert.deepStrictEqual(r.toolCalls.map((c) => [c.function.name, JSON.parse(c.function.arguments)]), [
    ['navigate', { url: 'https://akroncode.dev' }],
  ]);
  const inv = emu.parseInvokeCalls(reply);
  assert.deepStrictEqual(inv.map((c) => [c.name, c.args]), [['navigate', { url: 'https://akroncode.dev' }], ['open_tab', { url: 'https://akroncode.dev', active: true }]], 'both <invoke> formats parse');
  assert.strictEqual(r.content, '', 'the made-up results and the give-up text are not shown');
  // Text before a call stays; a tool the extension does not have is not called.
  const r2 = emu.fromTextReply('Opening the site.\n<invoke name="navigate"><parameter name="url">https://x.test</parameter></invoke>\n<invoke name="rm_rf"><parameter name="p">/</parameter></invoke>', tools);
  assert.deepStrictEqual(r2.toolCalls.map((c) => c.function.name), ['navigate']);
  assert.strictEqual(r2.content, 'Opening the site.');
  // ```tool blocks still work, and text after them is dropped too.
  const r3 = emu.fromTextReply('Sure.\n```tool\n{"name": "list_tabs", "arguments": {}}\n```\nTOOL RESULT: (invented)', tools);
  assert.deepStrictEqual(r3.toolCalls.map((c) => c.function.name), ['list_tabs']);
  assert.strictEqual(r3.content, 'Sure.');
  assert.match(emu.toolProtocol(tools), /ONE tool block per reply[\s\S]*Then STOP[\s\S]*Never write a result yourself/);
});

// Owner's Brave run, 3 Dec 01:30, "even with Opus 5.5 it is faking it". A CLI's instructions are
// capped at 12,000 characters; the Browser Bot's 38 tools with full schemas came first and the cap cut
// them mid-list, so the model never saw the protocol or the Bot's own instructions. Measured: 6 runs of
// the cut prompt, 3 stalled for over 30 s after the first word, one invented a whole session's results.
test('the protocol and the Bot\'s instructions survive the CLI cap with 40 big tools', () => {
  const { formatMessagesPrompt } = require('../electron/cli-runner');
  const big = Array.from({ length: 40 }, (_, i) => ({ type: 'function', function: {
    name: `tool_${i}`,
    description: 'Does a thing on the page. '.repeat(30),
    parameters: { type: 'object', properties: Object.fromEntries(Array.from({ length: 12 }, (_, k) => [`arg${k}`, { type: 'string', description: 'x'.repeat(200) }])), required: ['arg0'] },
  } }));
  big.push({ type: 'function', function: { name: 'browser_batch', description: 'Run several actions', parameters: { type: 'object', properties: { actions: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, args: { type: 'object' } } } } }, required: ['actions'] } } });
  const t = emu.toTextTranscript([
    { role: 'system', content: 'BOT RULE START. ' + 'Be careful with forms. '.repeat(400) },
    { role: 'user', content: 'open akroncode.dev' },
  ], big);
  assert.strictEqual(t.filter((m) => m.role === 'system').length, 1, 'one system block: protocol, tools, then the Bot\'s instructions');
  const { systemPrompt } = formatMessagesPrompt(t);
  assert.ok(systemPrompt.length <= emu.EMU_SYSTEM_BUDGET, `fits: ${systemPrompt.length}`);
  assert.ok(systemPrompt.startsWith('You are the model behind the Akron Browser Bot'));
  assert.match(systemPrompt, /HOW TO CALL A TOOL[\s\S]*```tool/);
  assert.match(systemPrompt, /- tool_39\(arg0\*: string, arg1: string/, 'every tool is listed');
  assert.match(systemPrompt, /- browser_batch\(actions\*: \{name,args\}\[\]\)/, 'array items show their fields');
  assert.match(systemPrompt, /THE BROWSER BOT'S INSTRUCTIONS:\nBOT RULE START\./, 'the Bot\'s own instructions follow, trimmed to fit');
});

test('one call per reply: a chain of guessed calls runs only its first', () => {
  const tl = ['navigate', 'find', 'read_text'].map((name) => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } }));
  const reply = ['```tool\n{"name":"navigate","arguments":{"url":"https://akroncode.dev"}}\n```', '```tool\n{"name":"find","arguments":{"query":"demo"}}\n```', '```tool\n{"name":"navigate","arguments":{"url":"https://akroncode.dev/demos/editor"}}\n```'].join('\n');
  const r = emu.fromTextReply(reply, tl);
  assert.deepStrictEqual(r.toolCalls.map((c) => c.function.name), ['navigate']);
  assert.deepStrictEqual(JSON.parse(r.toolCalls[0].function.arguments), { url: 'https://akroncode.dev' });
});

test('wired: a client that gives up stops its turn, and a stalled CLI fails over in seconds', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'extbridge.js'), 'utf8');
  assert.match(src, /res\.on\('close', \(\) => \{ if \(!res\.writableEnded\) ac\.abort\(\); \}\);/);
  assert.ok(!/req\.on\('close'/.test(src), 'req "close" fires after the body is read, before any listener');
  assert.match(src, /\.\.\.\(emulate \? \{ timeoutMs: 120000, cliIdleMs: 25000, cliFirstEventMs: 30000 \} : \{\}\)/);
  const llm = fs.readFileSync(path.join(__dirname, '..', 'electron', 'llm.js'), 'utf8');
  assert.match(llm, /idleMs: opts\.cliIdleMs,\n\s+firstEventMs: opts\.cliFirstEventMs,/);
  assert.match(llm, /idleMs: cliOpts\.idleMs,\n\s+firstEventMs: cliOpts\.firstEventMs,/);
  const cr = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(cr, /if \(Number\(idleMs\) > 0\) wdLimits\.idleMs = Math\.min\(wdLimits\.idleMs, Number\(idleMs\)\);/);
  assert.match(cr, /limits: wdLimits,/);
});
