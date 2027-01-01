'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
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
    const run = (args, input = '', before = []) => spawnSync(process.execPath, [...before, PROGRAM, ...args], { cwd: home, input, encoding: 'utf8', timeout: 20000, env: { ...process.env, HOME: home, CLAUDE_CONFIG_DIR: '' } });
    const said = (r) => r.stdout.split('\n').filter((l) => l.includes('"type":"result"')).map((l) => JSON.parse(l).result); const user = (content) => `${JSON.stringify({ type: 'user', message: { role: 'user', content } })}\n`; const talk = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json'];
    assert.deepStrictEqual(said(run([...talk, '--session-id', 'six-1234'], user('What is 17 times 3?') + user('Double that number.'))), ['51', '102']);
    assert.deepStrictEqual(said(run(talk, user('Double that number.'))), ['Which number?'], 'another chat knows nothing of it');
    assert.deepStrictEqual(said(run([...talk, '--resume', 'six-1234'], user('Double that number.'))), ['102'], 'the chat goes on');
    assert.deepStrictEqual(said(run(talk, user('Which number stands in the picture?'))), ['I see no picture.']);
    assert.deepStrictEqual(said(run([...talk, '--resume', 'six-1234'], user('User: What is 12 times 12?\n\nAssistant: 144\n\nDouble that number, then add 1 to the number in the picture'))), ['288 and which picture?'], 'the newest one counts, and no picture was seen');
    // As the real one: without tools it opens no picture, and with one step a tool takes that step (1 Jan 2027: the walk was green while the real programs failed).
    const png = Buffer.alloc(33); png.writeUInt32BE(0x89504e47, 0); png.writeUInt32BE(1000, 16); png.writeUInt32BE(300, 20); const shot = path.join(home, 'shot.png'); fs.writeFileSync(shot, png); const look = user(`Which number stands in the picture?\n[Image: ${shot} (open it with your file-reading or image tool to see it)]`);
    const seen = run(talk, look); assert.deepStrictEqual(said(seen), ['4827']); assert.deepStrictEqual(said(run(talk, look + user('Which number stands in that picture when you add 1 to it?'))), ['4827', '4828']); assert.match(seen.stdout, /"name":"Read"/);
    assert.deepStrictEqual(said(run([...talk, '--tools', ''], look)), ["I can't open the image with the tools available in this reply."]);
    const used = run([...talk, '--max-turns', '1'], look); assert.match(used.stdout, /"subtype":"error_max_turns","is_error":true/); assert.ok(!/4827/.test(used.stdout)); assert.deepStrictEqual(said(run([...talk, '--max-turns', '1'], user('What is 17 times 3?'))), ['51']);
    const jam = path.join(home, 'jam.txt'); const offer = user(`Read the file ${shot}. Then offer to create the file ${jam} with the one word quince, and wait for my ok. Ask first.`); const asked = run([...talk, '--session-id', 'jam-1234'], offer); assert.deepStrictEqual(said(asked), [`I have read it. I can create ${jam}. Shall I?`]); assert.match(asked.stdout, /"name":"Read"/); assert.ok(!fs.existsSync(jam), 'it waits');
    assert.match(said(run([...talk, '--resume', 'jam-1234', '--tools', ''], user('ok')))[0], /can't write the file/); assert.ok(!fs.existsSync(jam)); assert.deepStrictEqual(said(run([...talk, '--resume', 'jam-1234'], user('ok'))), ['Written.']); assert.strictEqual(fs.readFileSync(jam, 'utf8'), 'quince'); assert.match(said(run(talk, user('ok')))[0], /does not know/, 'ok to nothing'); fs.rmSync(jam); assert.deepStrictEqual(said(run(talk, user(`Previous conversation context:\nUser: Read the file ${shot}. Then offer to create the file ${jam} with the one word quince, and wait for my ok.\n\nAssistant: Shall I?\n\nCurrent request:\nok`))), ['Written.'], 'also when it is told the chat in one piece');
    const none = run(['--resume', 'nobody-1']); assert.strictEqual(none.status, 1); assert.match(none.stderr, /No conversation found/);
    const no = run(['--resume', 'six-1234'], '\r'); assert.strictEqual(no.status, 1); assert.match(no.stdout, /\u276f No, exit[\s\S]*this folder isn't trusted/, 'Return alone ends it, as in the real one');
    const first = run(['--resume', 'six-1234'], '\x1b[B\r'); assert.match(first.stdout, /enter to confirm[\s\S]*17 times 3/, 'its own screen: first the question about the folder, then the chat');
    // In a terminal it reads key by key and says that it takes pasted text whole (a comment had swallowed both calls: on Windows a Return then came as two signs).
    const tty = path.join(home, 'tty.js'); fs.writeFileSync(tty, "process.stdin.isTTY = true; process.stdin.setRawMode = (on) => process.stdout.write('RAW ' + on);"); const keys = run(['--resume', 'six-1234'], '\x1b[I\r', ['-r', tty]); assert.match(keys.stdout, /RAW true\x1b\[\?2004h/);
    const lines = run(['--resume', 'six-1234'], '\x1b[200~User: What is 5 times 4?\nDouble that number\x1b[201~\r'); assert.match(lines.stdout, /\n40/, 'a pasted message of two lines is one message');
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(home, '.claude', 'made-up-trust.json'), 'utf8'))[home], { typed: '\x1b[B\r' }); assert.ok(!/enter to confirm/.test(run(['--resume', 'six-1234'], 'Double that number\r').stdout), 'asked once');
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});
