'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// `akron -p --json` records (item 74d/74g showcase runs, 5 Dec 2026): every tool call was listed
// twice (the loop sends 'tool' and 'tool_start'), mutatedFiles read 0 when the end event had no
// name, toolCount was the number of tools offered, the debug log said 1.6.0, and Akron's own
// tools never reached a subscription CLI because the CLI never started the tool bridge.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

function quiet(fn) {
  const w = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = () => true; process.stderr.write = () => true;
  return fn().finally(() => { process.stdout.write = w; process.stderr.write = e; });
}

test('one record per tool call; mutated files counted from the start record', async () => {
  const { runAgentCliTurn } = require('../electron/cli');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-rec-'));
  const runAgentImpl = async ({ emit }) => {
    emit({ type: 'delta', text: 'Looking for a Python with Pillow… ' });
    for (const [id, name] of [['t1', 'Write'], ['t2', 'Bash'], ['t3', 'Edit'], ['t4', 'mcp__akron__GenerateImage'], ['t5', 'Read']]) {
      emit({ type: 'tool', id, name, args: {} });
      emit({ type: 'tool_start', id, name, args: { path: 'a.txt' } });
      emit({ type: 'toolResult', id, result: 'ok' });
      emit({ type: 'tool_end', id, result: 'ok' });
    }
    emit({ type: 'delta', text: 'done' });
    return [{ role: 'assistant', content: 'done' }];
  };
  const { summary, messages } = await quiet(() => runAgentCliTurn({ prompt: 'x', cwd, json: true, permissionMode: 'bypass', sessionDbPath: path.join(cwd, 'db.sqlite'), runAgentImpl }));
  assert.equal(summary.toolCalls.length, 5, JSON.stringify(summary.toolCalls));
  assert.ok(summary.toolCalls.every((t) => t.status === 'done'));
  assert.equal(summary.toolCount, 5);
  assert.equal(summary.response, 'done', 'the answer only, not the progress text before the tools');
  assert.ok(summary.toolsOffered > 5);
  assert.equal(summary.turns, 5);
  assert.equal(summary.mutatedFiles, 4, 'Write, Bash, Edit and an Akron image count as changes; Read does not');
  const saved = messages[messages.length - 1].tools;
  assert.ok(saved.every((t) => t.args && t.args.path === 'a.txt'), 'the full arguments from the later report are kept');
  assert.ok(saved.every((t) => !('counted' in t)));

});

test('the debug log carries the package version without setAppVersion', () => {
  delete require.cache[require.resolve('../electron/debug-logger')];
  const src = fs.readFileSync(path.join(__dirname, '../electron/debug-logger.js'), 'utf8');
  assert.doesNotMatch(src, /_appVersion = '1\.6\.0'/);
  assert.match(src, /require\('\.\.\/package\.json'\)\.version/);
});

test('the CLI starts its own tool bridge, never as the primary copy, and stops it', async () => {
  const bridge = require('../electron/tool-bridge');
  const { startCliBridge, stopCliBridge } = require('../electron/cli/cli-bridge');
  const h = await startCliBridge({ cwd: os.tmpdir(), approve: async () => true, version: 'test' });
  try {
    assert.ok(h && h.owned);
    const entry = bridge.claudeMcpEntry(['media']);
    assert.ok(entry && /^http:\/\/127\.0\.0\.1:\d+\/mcp\?groups=media$/.test(entry.url), JSON.stringify(entry));
    assert.equal(bridge.isPrimary(), false);
    assert.ok(fs.existsSync(path.join(process.env.AUTOBOT_HOME, 'cli-bridge', 'tool-bridge.json')));
  } finally { stopCliBridge(h); }
  assert.equal(bridge.claudeMcpEntry(), null);
});
