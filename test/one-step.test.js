'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 1 Jan 2027, the real programs in the built app: "Which number stands in the picture?" went the one-step way. Claude Code had no
// tool there ("I can't open the image with the tools available in this reply"), Grok spent its one step on reading the picture and
// the chat showed "grok-4.7 sent back an empty reply". electron/one-step.js: what needs the tools takes the ordinary way, and where
// the one step was not enough, the ordinary way answers after all.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const llm = require('../electron/llm');
const cli = require('../electron/cli-runner');
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const posix = process.platform !== 'win32';
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-one-step-'));
test.after(() => { cli.disposeAllCliSessions(); cli.clearWarmCliPool(); fs.rmSync(home, { recursive: true, force: true }); });

/** One message to a made-up program of this kind: what the chat shows, how often and how the program was started. */
let n = 0;
async function ask(kind, messages, { mode = '', signal, onShown } = {}) {
  const dir = path.join(home, `t${++n}`); fs.mkdirSync(dir); const log = path.join(dir, 'starts.jsonl'); const bin = path.join(dir, { codex: 'codex', cursor: 'cursor-agent', antigravity: 'agy' }[kind] || kind);
  fs.writeFileSync(bin, `#!/bin/sh\nMADE_UP_KIND='${kind}' MADE_UP_MODE='${mode}' MADE_UP_LOG='${log}' exec '${process.execPath}' '${path.join(__dirname, 'fixtures', 'made-up-one-step.js')}' "$@"\n`, { mode: 0o755 });
  const events = []; let shown = '';
  const out = { events };
  try {
    out.messages = await llm.runAgent({ provider: { transport: 'cli', cliMode: true, cliKind: kind, cliBin: bin, model: 'made-up-fast' }, messages, useMemory: false, cwd: dir, convId: `one-step-${n}`, signal, localModel: false, emit: (e) => { events.push(e); if (e.type === 'delta') { shown += e.text; if (onShown) onShown(shown); } } });
  } catch (e) { out.err = e; }
  out.shown = shown; out.starts = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
  out.ways = events.filter((e) => e.type === 'prompt-breakdown').map((e) => e.parts.profile);
  return out;
}
const payload = async (chat) => (await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'imageAttach.js')).href)).buildPayloadMessages(chat);
const user = (content, ...attachments) => ({ role: 'user', content, attachments });
const shot = { name: 'picture.png', isImage: true, size: 70, dataUrl: PNG };
const QUESTION = 'Which number stands in it? Answer with the number only.';

test('a question with a picture is answered with the tools, by every program', { skip: !posix }, async () => {
  for (const kind of ['claude', 'grok', 'codex', 'cursor', 'opencode', 'kimi', 'antigravity', 'gemini']) {
    const r = await ask(kind, await payload([user(QUESTION, shot)]));
    assert.ok(!r.err, `${kind}: ${r.err && r.err.stack}`);
    assert.equal(r.shown.trim(), '4827', `${kind}: ${r.shown}`);
    assert.equal(r.starts.length, 1, `${kind}: started once`);
    assert.doesNotMatch(r.starts[0].join('\n'), /No tools are available for this reply/, kind);
    assert.ok(!r.starts[0].includes('--max-turns'), `${kind}: ${r.starts[0]}`);
  }
});

test('each kind of attachment takes the ordinary way, and a plain question stays the quick one', { skip: !posix }, async () => {
  const pdf = { name: 'bill.pdf', size: 9000, isText: true, content: 'Total: 48 euros' }; const binary = { name: 'bill.zip', size: 9000, isText: false };
  const earlier = [user(QUESTION, shot), { role: 'assistant', content: '4827' }];
  const ways = async (chat) => (await ask('claude', await payload(chat))).ways.join(',');
  assert.equal(await ways([user('What is 17 times 3?')]), 'quick', 'nothing attached');
  for (const [what, chat] of Object.entries({
    picture: [user('What is the total?', shot)], 'picture without a word': [user('', shot)], 'two pictures': [user('Which is the larger one?', shot, { ...shot, name: 'two.png' })],
    'a greeting with a picture': [user('hi', shot)], pdf: [user('What is the total?', pdf)], 'another file': [user('What is the total?', binary)],
    'a second question about the picture': [...earlier, user('Is the number even?')], 'a file named with an @': [user('What is the total in @bill.md?')],
    'a question after one about such a file': [user('What is the total in @bill.md?'), { role: 'assistant', content: '48 euros' }, user('Is the number even?')],
    'a file named in words': [user('What is in package.json?')], 'the folder': [user('Which files are here?')],
  })) assert.ok(!/quick|lean/.test(await ways(chat)), `${what}: ${await ways(chat)}`);
  assert.equal(await ways([user('What does @media do in CSS?')]), 'quick', 'no file is named here');
  const thanks = await ask('claude', await payload([...earlier, user('thanks')]));
  assert.equal(thanks.starts.length, 0, 'a thank-you after a picture starts nothing'); assert.ok(thanks.shown.trim());
});

test('where the one step went into a tool, the ordinary way answers, once', { skip: !posix }, async () => {
  for (const [kind, mode] of [['grok', ''], ['grok', 'ls'], ['claude', 'uses its step']]) {
    const r = await ask(kind, [{ role: 'user', content: 'What does the header say?' }], { mode });
    assert.ok(!r.err, `${kind}: ${r.err && r.err.stack}`);
    assert.equal(r.shown.trim(), 'Six.', `${kind} ${mode}: ${r.shown}`);
    assert.equal(r.starts.length, 2, `${kind} ${mode}`); assert.deepEqual(r.ways.slice(0, 1), ['quick']); assert.ok(!/quick|lean/.test(r.ways[1]), r.ways.join(','));
    assert.equal(r.messages[r.messages.length - 1].content.trim(), 'Six.');
  }
  const never = await ask('grok', [{ role: 'user', content: 'What does the header say?' }], { mode: 'always empty' });
  assert.equal(never.starts.length, 2, 'not in a loop'); assert.match(never.shown, /sent back an empty reply/);
});

test('a step that may have changed something is not done twice, and Stop ends the message', { skip: !posix }, async () => {
  const r = await ask('grok', [{ role: 'user', content: 'What does the header say?' }], { mode: 'bash' });
  assert.equal(r.starts.length, 1); assert.match(r.shown, /stopped after one step, and that step may have changed something/);
  const ac = new AbortController(); const stopped = await ask('grok', [{ role: 'user', content: 'What does the header say?' }], { mode: 'slow', signal: ac.signal, onShown: () => ac.abort() });
  assert.equal(stopped.starts.length, 1); assert.ok(stopped.err, 'the message ends as stopped'); assert.doesNotMatch(stopped.shown, /empty reply/);
});

test('which steps only look', () => {
  const { onlyLooked, commandLooks, askAgain } = require('../electron/one-step');
  for (const c of ['ls', 'ls -la src | head -5', 'cat package.json', 'git log --oneline -3 && git status', "/bin/zsh -lc 'ls -la'", 'rg six src 2>/dev/null']) assert.ok(commandLooks(c), c);
  for (const c of ['', 'rm a', 'ls > a.txt', 'ls; rm a', 'cat `rm a`', 'echo $(touch a)', 'git checkout .', 'sort -o a b', 'ls & rm a', "sh -c 'rm a'", 'find . -delete', 'node a.js', 'cat a\nrm b']) assert.ok(!commandLooks(c), c);
  assert.ok(onlyLooked([{ name: 'read_file' }, { name: 'Glob' }, { name: 'mcp__x__list_runs' }])); assert.ok(!onlyLooked([{ name: 'Read' }, { name: 'search_replace' }])); assert.ok(!onlyLooked([{ name: 'some_new_tool' }]));
  assert.equal(askAgain({ content: 'Six.' }), ''); assert.equal(askAgain({ content: '' }), 'again'); assert.equal(askAgain({ content: 'Let me look.', stepUsedUp: true }), 'again'); assert.equal(askAgain({ content: '', cliEditedFiles: ['/a'] }), 'changed'); assert.equal(askAgain({ content: '', finish_reason: 'content_filter' }), '');
});
