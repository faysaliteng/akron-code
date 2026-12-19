'use strict';
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const HOME = process.env.AUTOBOT_HOME;
assert.ok(HOME && HOME !== path.join(require('node:os').userInfo().homedir, '.autobot'), 'sealed temp home');

const lifecycle = require('../electron/lifecycle');
const sessionlog = require('../electron/sessionlog');
const cliRunner = require('../electron/cli-runner');
const KEY = 'sk-ant-api03-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4';

test('uncaught log: private folder and file, scrubbed, symlink refused, rotated', { skip: process.platform === 'win32' }, () => {
  const file = lifecycle.rejectionLogPath();
  assert.ok(file.startsWith(path.join(HOME, 'logs')), 'under AUTOBOT_HOME/logs, not the shared temp folder');
  assert.ok(!file.startsWith(os.tmpdir()) || HOME.startsWith(os.tmpdir()));
  const line = lifecycle.logRejection(new Error(`boom ${KEY} at ${os.homedir()}/x by me@example.com`));
  assert.ok(line.includes('unhandledRejection'));
  const text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes(KEY) && !text.includes('me@example.com'), 'keys and emails scrubbed');
  assert.strictEqual(fs.statSync(file).mode & 0o777, 0o600);
  assert.strictEqual(fs.statSync(path.dirname(file)).mode & 0o777, 0o700);
  // main.js's uncaught path uses the same helper
  assert.ok(lifecycle.appendUncaughtLog(`uncaught ${KEY}`));
  assert.ok(!fs.readFileSync(file, 'utf8').includes(KEY));
  // rotation at 1 MB keeps one .1
  fs.writeFileSync(file, 'x'.repeat(1024 * 1024 + 10), { mode: 0o600 });
  lifecycle.appendUncaughtLog('after rotation');
  assert.ok(fs.existsSync(file + '.1'));
  assert.ok(fs.statSync(file).size < 1000);
  // a pre-planted symlink: nothing is written through it
  const victim = path.join(HOME, 'victim.txt');
  fs.writeFileSync(victim, 'keep');
  fs.rmSync(file, { force: true });
  fs.symlinkSync(victim, file);
  assert.strictEqual(lifecycle.appendUncaughtLog('attack'), false);
  assert.strictEqual(fs.readFileSync(victim, 'utf8'), 'keep');
  fs.unlinkSync(file);
});

test('main.js uses the shared helper, no temp-folder log', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');
  assert.ok(!/akron-uncaught\.log/.test(src));
  assert.ok(/lifecycle'\)\.appendUncaughtLog\(/.test(src));
  assert.ok(src.split('\n').length <= 1598);
});

test('MCP config: private 0700 folder, 0600 file, deleted when the CLI exits, swept', { skip: process.platform === 'win32' }, () => {
  const f = cliRunner.writeIsolatedMcpConfigFile({ mcpServers: { demo: { command: 'x', env: { TOKEN: 'abc' } } } });
  assert.ok(f.startsWith(path.join(HOME, 'run')), f);
  assert.ok(!f.startsWith(os.tmpdir() + path.sep + 'akron-mcp-'));
  assert.strictEqual(fs.statSync(f).mode & 0o777, 0o600);
  assert.strictEqual(fs.statSync(path.dirname(f)).mode & 0o777, 0o700);
  assert.strictEqual(cliRunner.writeIsolatedMcpConfigFile({ mcpServers: { demo: { command: 'x', env: { TOKEN: 'abc' } } } }), f, 'same set, same path');
  // the file goes when the child that used it is gone (not before: "touched" grace is 5 s, so age it)
  const child = new EventEmitter();
  const other = new EventEmitter();
  cliRunner.releaseMcpConfigOnExit(child, ['--mcp-config', f]);
  cliRunner.releaseMcpConfigOnExit(other, ['--mcp-config', f]);
  cliRunner._mcpConfigs.get(f).touched = Date.now() - 60000;
  child.emit('close');
  assert.ok(fs.existsSync(f), 'still used by the other CLI');
  other.emit('close');
  assert.ok(!fs.existsSync(f), 'deleted when the last CLI exited');
  const f2 = cliRunner.writeIsolatedMcpConfigFile({ mcpServers: { demo: { command: 'x', env: { TOKEN: 'abc' } } } });
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.ok((src.match(/releaseMcpConfigOnExit\(child/g) || []).length >= 3, 'wired at every spawn site');
  // sweep: a stale file is removed, a fresh one kept; all with maxAge 0
  const dir = path.dirname(f2);
  const stale = path.join(dir, 'akron-mcp-1-abcdef0123.json');
  fs.writeFileSync(stale, '{}', { mode: 0o600 });
  const old = new Date(Date.now() - 2 * 3600 * 1000);
  fs.utimesSync(stale, old, old);
  assert.ok(cliRunner.sweepMcpConfigs() >= 1);
  assert.ok(!fs.existsSync(stale) && fs.existsSync(f2));
  assert.ok(cliRunner.sweepMcpConfigs(0) >= 1);
  assert.ok(!fs.existsSync(f2));
});

test('MCP config: a symlinked run folder is not used', { skip: process.platform === 'win32' }, () => {
  const run = path.join(HOME, 'run');
  fs.rmSync(run, { recursive: true, force: true });
  const evil = fs.mkdtempSync(path.join(os.tmpdir(), 'evil-'));
  fs.symlinkSync(evil, run);
  try {
    const d = cliRunner.mcpRunDir();
    assert.ok(!d.startsWith(evil) && !d.startsWith(run), 'fell back to a private folder');
    assert.strictEqual(fs.statSync(d).mode & 0o777, 0o700);
    fs.rmSync(d, { recursive: true, force: true });
  } finally { fs.unlinkSync(run); fs.rmSync(evil, { recursive: true, force: true }); }
});

test('session log: results and args are scrubbed, typed text and secret fields masked', () => {
  const r = sessionlog.shape({ type: 'toolResult', result: `API_KEY=${KEY}\nok` });
  assert.ok(!r.result.includes(KEY));
  const t = sessionlog.shape({ type: 'tool', name: 'browser_type', args: { selector: '#pw', text: 'hunter2-secret' } });
  assert.strictEqual(t.args.text, '[REDACTED]');
  assert.strictEqual(t.args.selector, '#pw');
  const e = sessionlog.shape({ type: 'tool', name: 'ext_browser', args: { action: 'type', text: '4111 1111 1111 1111' } });
  assert.strictEqual(e.args.text, '[REDACTED]');
  const c = sessionlog.shape({ type: 'tool', name: 'mcp__computer__type', args: { text: 'pass1234' } });
  assert.strictEqual(c.args.text, '[REDACTED]');
  const f = sessionlog.shape({ type: 'tool', name: 'Bash', args: { command: `curl -H "Authorization: Bearer ${KEY}" x`, password: 'p', card_number: '4111', timeout: 5, nested: { api_key: 'z' } } });
  assert.ok(!JSON.stringify(f.args).includes(KEY));
  assert.strictEqual(f.args.password, '[REDACTED]');
  assert.strictEqual(f.args.card_number, '[REDACTED]');
  assert.strictEqual(f.args.nested.api_key, '[REDACTED]');
  assert.strictEqual(f.args.timeout, 5);
  const ok = sessionlog.shape({ type: 'tool', name: 'Read', args: { file_path: '/a/b.js', text: 'normal' } });
  assert.strictEqual(ok.args.text, 'normal', 'non-typing tools keep a plain text field');
  // end to end: nothing secret reaches the file
  const root = path.join(HOME, 'sessions');
  sessionlog.setRoot(root);
  const log = sessionlog.open('c1', 't1');
  log.append({ type: 'toolResult', result: `token ${KEY}` });
  log.append({ type: 'tool', name: 'browser_type', args: { text: 'hunter2' } });
  if (log.close) log.close();
  const raw = fs.readdirSync(path.join(root, 'c1')).map((n) => fs.readFileSync(path.join(root, 'c1', n), 'utf8')).join('');
  assert.ok(raw.includes('toolResult') && !raw.includes(KEY) && !raw.includes('hunter2'));
});

test('deleting a chat for good removes its run logs; unsafe ids touch nothing', async () => {
  const root = path.join(HOME, 'sessions');
  sessionlog.setRoot(root);
  fs.mkdirSync(path.join(root, 'gone'), { recursive: true });
  fs.writeFileSync(path.join(root, 'gone', 't1.jsonl'), '{}\n');
  fs.writeFileSync(path.join(root, 'keep.txt'), 'x');
  const arch = require('../electron/compaction-archive');
  assert.ok(arch.removeChatFiles('gone'));
  assert.ok(!fs.existsSync(path.join(root, 'gone')));
  for (const bad of ['..', '.', '../x', '/', '']) sessionlog.removeConv(bad);
  assert.ok(fs.existsSync(path.join(root, 'keep.txt')) && fs.existsSync(HOME));
});
