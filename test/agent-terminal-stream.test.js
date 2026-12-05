require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 81 (owner, 4 Dec 05:00): each agent working for a conversation gets a live terminal with
// "the exact input and output". The Bash tool used to send only the last 600 characters of a
// command's output every 150 ms, so a terminal built on it would miss everything in between.
// Each event now carries the output since the previous one, and the end is always sent.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const { runTool } = require('../electron/tools');
const text = (r) => (typeof r === 'string' ? r : (r && r.content) || '');

test('the Bash tool streams every piece of output once, in order, and flushes the end', async () => {
  const events = [];
  // Three bursts with pauses shorter and longer than the 150 ms throttle, the last with no newline.
  const command = 'printf "one\\n"; sleep 0.05; printf "two\\n"; sleep 0.3; for i in 1 2 3 4 5; do printf "line $i\\n"; done; sleep 0.05; printf "end-no-newline"';
  const res = await runTool('Bash', { command }, { cwd: ROOT, currentToolId: 'bash_term_1', emit: (e) => events.push(e) });
  const out = typeof res === 'string' ? res : (res && res.content) || '';
  const streams = events.filter((e) => e.type === 'toolStream' && e.phase === 'stdout');
  assert.ok(streams.length >= 2, `several live events, got ${streams.length}`);
  const joined = streams.map((e) => e.chunk || '').join('');
  assert.strictEqual(joined, 'one\ntwo\nline 1\nline 2\nline 3\nline 4\nline 5\nend-no-newline', 'the pieces add up to the exact output');
  assert.ok(out.includes('end-no-newline'));
  assert.ok(streams.every((e) => e.id === 'bash_term_1'), 'every piece names its call');
  assert.ok(streams[streams.length - 1].preview.endsWith('end-no-newline'), 'the last event is the end of the output');
});

test('a flood keeps the newest end of a piece and says how much was skipped', async () => {
  const events = [];
  // ~200 KB at once: more than one piece may carry (64 KB).
  const res = await runTool('Bash', { command: 'head -c 200000 /dev/zero | tr "\\0" "x"; printf "\\nTAIL"' }, { cwd: ROOT, currentToolId: 'bash_term_2', emit: (e) => events.push(e) });
  assert.ok(text(res).includes('TAIL'), text(res).slice(0, 200));
  const joined = events.filter((e) => e.type === 'toolStream').map((e) => e.chunk || '').join('');
  assert.ok(joined.endsWith('\nTAIL'), 'the end always arrives');
  assert.ok(joined.length <= 200005, 'never more than the output');
  if (joined.length < 200005) assert.match(joined, /…\[\d+ characters skipped\]…/, 'a cut piece says so');
});

test('nothing streams without a listener, and the result is unchanged', async () => {
  const res = await runTool('Bash', { command: 'printf "plain"' }, { cwd: ROOT });
  assert.ok(text(res).includes('plain'));
});
