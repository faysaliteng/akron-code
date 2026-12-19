'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Found 2 Dec 2026 in the installed app: every Grok turn came back empty. Grok CLI
// 1.0.x prints { type: 'text' | 'thought', data } and ACP-style tool_call events,
// which nothing read; and Akron offered "grok-4-fast", an API-only id the CLI
// rejects. Events below are copied from `grok -p … --output-format streaming-json`.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const cliRunner = require('../electron/cli-runner');

function fakeChild(lines, code = 0) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.stdout.resume = () => {};
  child.stdin = Object.assign(new EventEmitter(), { write() { return true; }, end() {} });
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
  (async () => { await new Promise((r) => setImmediate(r)); for (const l of lines) child.stdout.emit('data', Buffer.from(JSON.stringify(l) + '\n')); setImmediate(() => child.emit('close', code)); })();
  return child;
}
const run = (spawnImpl, model = '') => {
  let text = ''; let thinking = ''; const events = [];
  return cliRunner.runCliTurn({ provider: { oauthProvider: 'grok:me', transport: 'cli', model, oauth: true }, messages: [{ role: 'user', content: 'Read note.txt and tell me its first word.' }], cwd: os.tmpdir(), resolveBin: async () => '/opt/fake/grok', spawnImpl, onDelta: (t, th) => { if (th) thinking += t; else text += t; }, emit: (e) => events.push(e) })
    .then((r) => ({ r, text, thinking, events }));
};

test('a Grok turn: thoughts, text, a tool call with its result, usage', async () => {
  const id = 'call-22a8-0';
  const { r, text, thinking, events } = await run(() => fakeChild([
    { type: 'available_commands', tools: ['read_file', 'grep'] },
    { type: 'thought', data: 'I will read note.txt' },
    { type: 'text', data: "I'll read" }, { type: 'text', data: ' `note.txt`.' },
    { type: 'usage', usage: { input_tokens: 12074, output_tokens: 197, cache_read_input_tokens: 10112 } },
    { type: 'tool_call', toolCallId: id, title: 'grep', kind: 'search', status: 'pending', toolName: 'grep', rawInput: { pattern: '.', glob: 'note.txt' }, content: [], locations: [] },
    { type: 'tool_call_update', toolCallId: id, status: null, content: [], rawOutput: null },
    { type: 'tool_call_update', toolCallId: id, status: 'completed', content: [{ type: 'content', content: { type: 'text', text: 'found 1 matches' } }], rawOutput: { type: 'GrepSearch' } },
    { type: 'text', data: 'The first word is "hello".' },
    { type: 'end', stopReason: 'end_turn', sessionId: 's1', usage: { input_tokens: 24300, output_tokens: 260, cache_read_input_tokens: 22000 } },
  ]));
  assert.equal(text, "I'll read `note.txt`.\n\nThe first word is \"hello\".", 'a new paragraph after the tool call');
  assert.equal(thinking, 'I will read note.txt');
  assert.deepEqual(events.filter((e) => e.type === 'tool_use').map((e) => [e.name, e.args.glob]), [['grep', 'note.txt']]);
  const res = events.find((e) => e.type === 'toolResult');
  assert.deepEqual([res.name, res.result, res.isError], ['grep', 'found 1 matches', false]);
  assert.equal(r.content, text);
  assert.equal(r.usage.prompt_tokens || r.usage.input_tokens, 24300);
});

test('a model the CLI does not know: retried on its default, the answer arrives and the move is reported', async () => {
  const calls = [];
  const { text, events } = await run((bin, args) => {
    calls.push(args.includes('-m'));
    return args.includes('-m')
      ? fakeChild([{ type: 'error', message: "Couldn't set model 'grok-4-fast': Invalid params: \"unknown model id\"." }], 1)
      : fakeChild([{ type: 'text', data: 'Hi' }, { type: 'end', stopReason: 'end_turn', usage: { input_tokens: 10, output_tokens: 1 } }]);
  }, 'grok-4-fast');
  assert.deepEqual(calls, [true, false]);
  assert.equal(text, 'Hi');
  const moved = events.find((e) => e.type === 'provider_rescued');
  assert.deepEqual([moved.from, moved.to], ['grok-4-fast', 'grok default']);
});

test('Grok\'s fast model is one the CLI offers, and a CLI\'s own model list is final', () => {
  const fs = require('node:fs'); const path = require('node:path');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'orch-router.js'), 'utf8'), /fastModel = 'grok-4\.7-build-fast';/);
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-oauth-models.js'), 'utf8');
  assert.match(ipc, /const cliListed = live\.length > 0 && transport === 'cli';/);
  assert.match(ipc, /if \(mergedLive\.length && Array\.isArray\(prov\.models\) && !cliListed\)/);
});
