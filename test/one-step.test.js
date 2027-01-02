'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 1 Jan 2027, the real programs in the built app: "Which number stands in the picture?" went the one-step way. Claude Code had no
// tool there ("I can't open the image with the tools available in this reply"), Grok spent its one step on reading the picture and
// the chat showed "grok-4.7 sent back an empty reply". electron/one-step.js: what needs the tools takes the ordinary way, and where
// the one step was not enough, the ordinary way answers after all.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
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
async function ask(kind, messages, { mode = '', signal, onShown, files = [] } = {}) {
  const dir = path.join(home, `t${++n}`); fs.mkdirSync(dir); for (const f of files) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), 'Total: 48 euros\n'); } const log = path.join(dir, 'starts.jsonl'); const bin = path.join(dir, { codex: 'codex', cursor: 'cursor-agent', antigravity: 'agy' }[kind] || kind);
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

test('a file named with an @ counts as one when the folder holds it, also without an ending and with spaces', { skip: !posix }, async () => {
  const files = ['Dockerfile', 'Meeting notes March', 'My papers/Tax return.pdf', 'media-list'];
  const ways = async (...said) => (await ask('claude', said.map((s, i) => ({ role: i % 2 ? 'assistant' : 'user', content: s })), { files })).ways.join(',');
  for (const q of ['What does @Dockerfile do?', 'What stands in @Meeting notes March ?', 'How much is it in @My papers/Tax return.pdf ?', 'Who wrote @dockerfile?']) assert.ok(!/quick|lean/.test(await ways(q)), q);
  assert.ok(!/quick|lean/.test(await ways('What does @Dockerfile do?', 'It builds the image.', 'Which port is the right one?')), 'a question after one about such a file');
  for (const q of ['What does @media do in CSS?', 'What would @reviewer say about a mutex?', 'Who is @Meeting?']) assert.equal(await ways(q), 'quick', q);
});

test('a document, a picture, a path of Windows, or files and folders in another language: with the tools', { skip: !posix }, async () => {
  const way = async (q) => (await ask('claude', [{ role: 'user', content: q }])).ways.join(',');
  for (const q of ['What is the total in bill.pdf?', 'Which number stands in scan.png?', 'Who signed contract.docx?', 'What is in C:\\Users\\me\\bill.pdf?', 'What is in D:\\bills?',
    'Welche Dateien sind hier?', 'Was steht in der Datei?', '¿Qué archivos hay en esta carpeta?', 'Quels fichiers sont ici ?', 'Combien de dossiers y a-t-il ici ?', 'Co jest w tym katalogu?', 'ما الملفات الموجودة هنا?', 'এই ফোল্ডারে কী আছে?', 'इस फ़ोल्डर में क्या है?', '这个文件夹里有什么?']) assert.ok(!/quick|lean/.test(await way(q)), q);
  for (const q of ['What does PDF stand for?', 'What is a .docx?', 'What is a dossier?', 'Was ist ein Mutex?', '¿Qué es un mutex?', 'Qui a écrit Hamlet ?', 'Co to jest mutex?', 'ما هو الملفوف?', 'প্রোফাইল মানে কী?', 'प्रोफ़ाइल क्या है?', '什么是互斥锁?']) assert.equal(await way(q), 'quick', q);
});

test('"ok" to an offer is an order to work: with the tools, and with as many steps as it takes', { skip: !posix }, async () => {
  const step = { name: 'Bash', args: { command: 'npm test' }, result: 'ok' };
  for (const kind of ['claude', 'grok']) for (const tools of [[step], []]) for (const yes of ['ok', 'sounds good', 'perfect']) {
    const r = await ask(kind, await payload([user('Repair the first test.'), { role: 'assistant', content: 'Done. Shall I repair the other two as well?', tools }, user(yes)]));
    const what = `${kind}, ${tools.length} steps before, "${yes}"`;
    assert.ok(!r.err, `${what}: ${r.err && r.err.stack}`);
    assert.ok(!/quick|lean/.test(r.ways.join(',')), `${what}: ${r.ways}`); assert.equal(r.starts.length, 1, what);
    assert.ok(!r.starts[0].includes('--max-turns'), `${what}: one step only`); assert.notEqual(r.starts[0][r.starts[0].indexOf('--tools') + 1], '', `${what}: no tools`);
  }
  const thanks = await ask('grok', await payload([user('Repair the first test.'), { role: 'assistant', content: 'Done.', tools: [step] }, user('how are you?')]));
  assert.equal(thanks.ways[0], 'lean', 'small talk after real work stays small talk');
});

test('a model on this computer that knows no function calling gets the tools in words, and still sees the picture', async () => {
  const bodies = []; const said = [];
  const srv = http.createServer(async (req, res) => {
    let raw = ''; for await (const c of req) raw += c;
    const body = JSON.parse(raw || '{}'); bodies.push(body);
    if ((body.tools || []).length) { res.writeHead(400, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'registry.ollama.ai/library/gemma3:4b does not support tools', type: 'api_error', param: null, code: null } })); return; }
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: said.shift() || '4827' }, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  const dir = path.join(home, 'local'); fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'bill.txt'), 'Total: 48 euros\n');
  const run = async (messages) => { bodies.length = 0; let shown = ''; await llm.runAgent({ provider: { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'gemma3:4b', supportsTools: true }, messages, useMemory: false, cwd: dir, localModel: false, emit: (e) => { if (e.type === 'delta') shown += e.text; } }); return shown; };
  const system = (b) => String(b.messages.find((m) => m.role === 'system').content);
  try {
    assert.match(await run(await payload([user('What is in this picture?', shot)])), /4827/);
    const last = bodies[bodies.length - 1];
    assert.ok(bodies[0].tools.length); assert.ok(!(last.tools || []).length); assert.match(system(last), /TOOL PROTOCOL/); assert.match(JSON.stringify(last.messages), /data:image\/png/);
    said.push('```tool\n{"name": "Read", "arguments": {"file_path": "bill.txt"}}\n```', 'It is 48 euros.');
    assert.match(await run([{ role: 'user', content: 'What is the total in bill.txt?' }]), /It is 48 euros/);
    assert.match(JSON.stringify(bodies[bodies.length - 1].messages), /Total: 48 euros/, 'the tool it asked for in words has run');
  } finally { srv.closeAllConnections(); srv.close(); }
  const words = `${llm.SYSTEM_PROMPT}\n\n${llm.TEXT_TOOL_PROTOCOL}`;
  for (const role of ['worker', 'reasoner', 'solo']) assert.ok(llm.workerSystemPrompt(words, dir, role).includes(llm.TEXT_TOOL_PROTOCOL), role);
});

test('which steps only look', () => {
  const { onlyLooked, commandLooks, askAgain } = require('../electron/one-step');
  for (const c of ['ls', 'ls -la src | head -5', 'cat package.json', 'git log --oneline -3 && git status', "/bin/zsh -lc 'ls -la'", 'rg six src 2>/dev/null', 'ls src 2>&1 | head -5',
    'cd src && ls', 'cd "my papers" && cat a.md', 'sed -n 1,40p a.js', 'sed -n "1,40p" a.js', 'sed -n -e 1p -e 5,9p a.js', 'find . -name "*.test.js" | wc -l', 'find . -type f -name a -o -name b', 'grep "=>" a.js', 'grep "a|b;c" a.js | head',
    'Get-Content a.js', 'Get-ChildItem -Recurse -Filter *.js', 'get-item a', 'Select-String -Pattern "foo(" a.js', 'Test-Path a', 'cd src; Get-Location']) assert.ok(commandLooks(c), c);
  if (posix) for (const c of ["grep -rn 'a<b' src", "sed -n '1,5p;10p' a.js", "sed -n '/<a>/,/^}/p' a.js"]) assert.ok(commandLooks(c), c); // cmd.exe knows no '…'
  for (const c of ['', 'rm a', 'ls > a.txt', 'ls; rm a', 'cat `rm a`', 'echo $(touch a)', 'git checkout .', 'sort -o a b', 'ls & rm a', "sh -c 'rm a'", 'find . -delete', 'node a.js', 'cat a\nrm b',
    'cd src && rm a', 'sed 1d a', 'sed -i 1d a', 'sed -n -i 1p a', 'sed -n 1p a -i', 'sed -ni 1p a', 'sed -n --in-place 1p a', 'sed -n "w b" a', "sed -n '1p;w b' a", "sed -n 's/a/b/w c' a", "sed -n 's/a/b/e' a", "sed -n '1e rm a' a", 'sed -n -f x a', 'sed -n "$X" a', 'sed -n 1p a > b',
    'FIND . -delete', 'find . "-delete"', "find . -de''lete", 'find . $X', ...['exec rm {} +', 'execdir rm {} +', 'ok rm {} +', 'okdir rm {} +', 'fprint a', 'fprintf a b', 'fprint0 a', 'fls a'].map((x) => `find . -${x}`), 'find . -name a -exec rm {} \\;',
    'grep "a" b > c', 'grep "a" b & rm c', 'grep "a\nb" c', 'echo \\" > b \\"', 'cat "a; rm b', 'grep "$(rm a)" b', 'Get-Content a > b', 'Get-Content (Remove-Item a)', 'cd (Remove-Item a)', 'Get-ChildItem | Remove-Item', 'Get-ItemProperty a', 'Set-Content a b']) assert.ok(!commandLooks(c), c);
  assert.ok(onlyLooked([{ name: 'read_file' }, { name: 'Glob' }, { name: 'mcp__x__list_runs' }])); assert.ok(!onlyLooked([{ name: 'Read' }, { name: 'search_replace' }])); assert.ok(!onlyLooked([{ name: 'some_new_tool' }]));
  assert.equal(askAgain({ content: 'Six.' }), ''); assert.equal(askAgain({ content: '' }), 'again'); assert.equal(askAgain({ content: 'Let me look.', stepUsedUp: true }), 'again'); assert.equal(askAgain({ content: '', cliEditedFiles: ['/a'] }), 'changed'); assert.equal(askAgain({ content: '', finish_reason: 'content_filter' }), '');
});
