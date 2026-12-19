'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The CLI stdout line buffer is bounded: a 20 MB line with no newline is dropped, later lines still
// parse; stderr keeps only its last 64 KB.
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { EventEmitter } = require('node:events');

process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt8-'));
test.after(() => { try { fs.rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true }); } catch (_) {} });
const cliRunner = require('../electron/cli-runner');

function streamChild(feed, code = 0) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdout.resume = () => {};
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
  (async () => {
    await new Promise((r) => setImmediate(r));
    await feed(child);
    setImmediate(() => child.emit('close', code));
  })();
  return child;
}
const baseTurn = {
  provider: { oauthProvider: 'claude:me', cliMode: true, transport: 'cli', model: 'claude-opus-5-5' },
  messages: [{ role: 'user', content: 'continue' }],
  cwd: os.tmpdir(),
  resolveBin: async () => '/opt/fake/claude',
};

test('a 20 MB line without a newline is dropped and later lines still parse', async () => {
  const warn = console.warn; const warns = [];
  console.warn = (...a) => warns.push(a.join(' '));
  let text = '';
  try {
    const res = await cliRunner.runCliTurn({
      ...baseTurn,
      onDelta: (t, th) => { if (!th) text += t; },
      spawnImpl: () => streamChild(async (c) => {
        const piece = Buffer.alloc(1024 * 1024, 'a');
        for (let i = 0; i < 20; i++) c.stdout.emit('data', piece);
        c.stdout.emit('data', Buffer.from('\n'));
        c.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'assistant', message: { model: 'claude-opus-5-5', content: [{ type: 'text', text: 'after the flood' }] } }) + '\n'));
        c.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'after the flood' }) + '\n'));
      }),
    });
    assert.equal(res.content, 'after the flood');
    assert.ok(!text.includes('aaaa'), 'the oversized line never reached the chat');
    assert.equal(warns.filter((w) => /oversized stdout line/.test(w)).length, 1, 'one notice');
  } finally { console.warn = warn; }
});

test('stderr is kept to its last 64 KB (the CLI error text still comes from the tail)', async () => {
  let err = null;
  try {
    await cliRunner.runCliTurn({
      ...baseTurn,
      spawnImpl: () => streamChild(async (c) => {
        for (let i = 0; i < 40; i++) c.stderr.emit('data', Buffer.alloc(1024 * 1024, 'x'));
        c.stderr.emit('data', Buffer.from('\nFINAL-ERROR-MARKER'));
      }, 1),
    });
  } catch (e) { err = e; }
  assert.ok(err, 'a CLI that exits without an answer fails');
  assert.ok(String(err.message).length < 70000, 'error text is bounded');
  assert.match(String(err.message), /FINAL-ERROR-MARKER/);
});

test('re-hunt 42: exit 0 with no answer and an error on stderr is a failed turn, not an empty answer', async () => {
  let err = null;
  try {
    await cliRunner.runCliTurn({
      ...baseTurn,
      spawnImpl: () => streamChild(async (c) => { c.stderr.emit('data', Buffer.from('Error: unknown option --bogus\n')); }, 0),
    });
  } catch (e) { err = e; }
  assert.ok(err, 'the turn fails');
  assert.match(String(err.message), /unknown option/);
});

test('re-hunt 42: exit 0 with an answer and stderr noise still succeeds', async () => {
  const res = await cliRunner.runCliTurn({
    ...baseTurn,
    spawnImpl: () => streamChild(async (c) => {
      c.stderr.emit('data', Buffer.from('some warning\n'));
      c.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'fine' }) + '\n'));
    }, 0),
  });
  assert.equal(res.content, 'fine');
});
