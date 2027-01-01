'use strict';
// The made-up Claude Code of the walk (scripts/tauri/made-up-claude.js) proves something only if it knows nothing by itself:
// what was said before comes from the chat it is given, and a question about the folder is answered by what is typed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const PROGRAM = path.join(__dirname, '..', 'scripts', 'tauri', 'made-up-claude.js');

test('the made-up agent answers from its chat only, keeps it, and ends when there is none to go on with', () => {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-made-up-claude-')));
  try {
    const run = (args, input = '') => spawnSync(process.execPath, [PROGRAM, ...args], { cwd: home, input, encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: '' } });
    const said = (r) => r.stdout.split('\n').filter((l) => l.includes('"type":"result"')).map((l) => JSON.parse(l).result); const user = (content) => `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`; const talk = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json'];
    assert.deepStrictEqual(said(run([...talk, '--session-id', 'six-1234'], user('What is 17 times 3?') + user('Double that number.'))), ['51', '102']);
    assert.deepStrictEqual(said(run(talk, user('Double that number.'))), ['Which number?'], 'another chat knows nothing of it');
    assert.deepStrictEqual(said(run([...talk, '--resume', 'six-1234'], user('Double that number.'))), ['102'], 'the chat goes on');
    assert.deepStrictEqual(said(run(talk, user('Which number stands in the picture?'))), ['I see no picture.']);
    assert.deepStrictEqual(said(run([...talk, '--resume', 'six-1234'], user('User: What is 12 times 12?\n\nAssistant: 144\n\nDouble that number, then add 1 to the number in the picture'))), ['288 and which picture?'], 'the newest one counts, and no picture was seen');
    const none = run(['--resume', 'nobody-1']); assert.strictEqual(none.status, 1); assert.match(none.stderr, /No conversation found/);
    const first = run(['--resume', 'six-1234'], '\r'); assert.match(first.stdout, /one you trust\?[\s\S]*17 times 3/, 'its own screen: first the question about the folder, then the chat');
    const lines = run(['--resume', 'six-1234'], '\x1b[200~User: What is 5 times 4?\nDouble that number\x1b[201~\r'); assert.match(lines.stdout, /\n40/, 'a pasted message of two lines is one message');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'made-up-trust.json'), 'utf8'))[home], { typed: '\r' }); assert.ok(!/one you trust/.test(run(['--resume', 'six-1234'], 'Double that number\r').stdout), 'asked once');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
