'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// `akron` command line, round 11: approval modes, Auto-Review, --continue/--resume, the shared
// database between app and CLI, private prompt files, and argument parsing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-rehunt11-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'home');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });

function quiet(fn) {
  const w = process.stdout.write; const e = process.stderr.write;
  process.stdout.write = () => true; process.stderr.write = () => true;
  return Promise.resolve().then(fn).finally(() => { process.stdout.write = w; process.stderr.write = e; });
}

const { runAgentCliTurn, main } = require('../electron/cli');

async function approvals(permissionMode, names, extra = {}) {
  const got = {};
  const runAgentImpl = async ({ approveTool }) => {
    for (const n of names) got[n] = await approveTool(n, { path: 'a.txt', command: 'echo hi' });
    return [{ role: 'assistant', content: 'ok' }];
  };
  const cwd = fs.mkdtempSync(path.join(TMP, 'w-'));
  await quiet(() => runAgentCliTurn({ prompt: 'x', cwd, json: true, permissionMode, providerOverride: { model: 'm' }, sessionDbPath: path.join(cwd, 'db'), runAgentImpl, ...extra }));
  return got;
}

test('ask without a terminal denies every mutating tool (REPL and unknown tools too) and allows reads', async () => {
  const got = await approvals('ask', ['Read', 'Grep', 'Write', 'Bash', 'REPL', 'JavaScript', 'mcp__x__delete_thing']);
  assert.equal(got.Read, true);
  assert.equal(got.Grep, true);
  for (const n of ['Write', 'Bash', 'REPL', 'JavaScript', 'mcp__x__delete_thing']) assert.equal(got[n], false, n);
});

test('acceptEdits approves only edit tools', async () => {
  const got = await approvals('acceptEdits', ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'REPL', 'RunToolScript']);
  for (const n of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) assert.equal(got[n], true, n);
  for (const n of ['Bash', 'REPL', 'RunToolScript']) assert.equal(got[n], false, n);
});

test('auto runs the app\'s Auto-Review; bypass does not', async () => {
  const review = require('../electron/auto-review');
  const orig = review.reviewInAutoMode;
  const seen = [];
  review.reviewInAutoMode = async (o) => { seen.push(o.toolName); return o.toolName === 'Write' ? { decision: 'allow', source: 'rule' } : { decision: 'deny', reason: 'risky', source: 'rule' }; };
  try {
    const got = await approvals('auto', ['Read', 'Write', 'Bash']);
    assert.equal(got.Read, true);
    assert.equal(got.Write, true);
    assert.equal(got.Bash, false, 'a review that does not allow it denies without a terminal');
    assert.deepEqual(seen, ['Write', 'Bash']);
    seen.length = 0;
    const y = await approvals('ask', ['Bash'], { yolo: true });
    assert.equal(y.Bash, true);
    const b = await approvals('bypass', ['Bash']);
    assert.equal(b.Bash, true);
    assert.deepEqual(seen, [], 'bypass is the only mode without a review');
  } finally { review.reviewInAutoMode = orig; }
});

test('the headless default is ask, and the bridge default approver denies', async () => {
  const src = fs.readFileSync(path.join(__dirname, '../electron/cli/index.js'), 'utf8');
  assert.match(src, /opts\.yolo \? 'bypass' : 'ask'/);
  const { denyApprove } = require('../electron/cli/cli-bridge');
  assert.equal(await denyApprove('Bash', {}), false);
});

test('--continue picks the newest chat of this folder (not pinned elsewhere, not archived) and appends', async () => {
  const sdb = require('../electron/session-db');
  const dbPath = path.join(TMP, 'resume.db');
  const cwd = fs.mkdtempSync(path.join(TMP, 'proj-'));
  const other = fs.mkdtempSync(path.join(TMP, 'other-'));
  const base = { model: 'm', createdAt: 1, messages: [{ role: 'user', content: 'q', ts: 1 }, { role: 'assistant', content: 'a', ts: 2, tools: [{ name: 'Read', status: 'done' }] }, { role: 'tool', content: 'raw', ts: 3 }] };
  await sdb.upsertConversation({ ...base, id: 'old_here', title: 'Mine', cwd, updatedAt: 100 }, { dbPath });
  await sdb.upsertConversation({ ...base, id: 'newer_here_archived', title: 'Arch', cwd, archived: true, updatedAt: 300 }, { dbPath });
  await sdb.upsertConversation({ ...base, id: 'pinned_elsewhere', title: 'Pinned', cwd: other, pinned: true, updatedAt: 400 }, { dbPath });
  let sentHistory = null;
  const runAgentImpl = async ({ messages }) => { sentHistory = messages; return [{ role: 'assistant', content: 'done' }]; };
  const r = await quiet(() => runAgentCliTurn({ prompt: 'follow up', cwd, continueLast: true, json: true, permissionMode: 'ask', providerOverride: { model: 'm' }, sessionDbPath: dbPath, runAgentImpl }));
  assert.equal(r.summary.convId, 'old_here');
  assert.equal(sentHistory[0].content, 'q');
  // The CLI never writes the database: the chat is in the inbox (newest copy), the database is unchanged.
  assert.equal((await sdb.getConversation('old_here', { dbPath })).messages.length, 3);
  const snap = await sdb.openReadOnlySnapshot(dbPath); // the database's copy plus the inbox file (which holds only the new messages)
  const saved = await snap.getConversation('old_here'); snap.close();
  assert.equal(saved.title, 'Mine');
  assert.equal(saved.cwd, cwd);
  assert.equal(saved.messages.length, 5, 'old messages (tool message too) kept, user + assistant appended');
  assert.equal(saved.messages[2].role, 'tool');
  assert.equal(saved.messages[3].content, 'follow up');
  assert.equal(saved.messages[1].tools[0].name, 'Read');
});

test('--resume with an unknown id exits 1', async () => {
  const dbPath = path.join(TMP, 'resume2.db');
  let ran = false;
  const r = await quiet(() => runAgentCliTurn({ prompt: 'x', cwd: TMP, resumeId: 'no_such_chat', json: true, permissionMode: 'ask', providerOverride: { model: 'm' }, sessionDbPath: dbPath, runAgentImpl: async () => { ran = true; return []; } }));
  assert.equal(r.exitCode, 1);
  assert.equal(ran, false);
});

test('prompt files live in a private folder under Akron home, mode 0600, never a symlink', () => {
  const fit = require('../electron/cli-argv-fit');
  assert.ok(fit.promptDir().startsWith(process.env.AUTOBOT_HOME));
  const big = 'x'.repeat(300000);
  const r = fit.fitCliArgs({ kind: 'copilot', bin: 'copilot', args: ['-p', big], platform: 'win32' });
  try {
    assert.equal(r.files.length, 1);
    const f = r.files[0];
    assert.ok(f.startsWith(process.env.AUTOBOT_HOME));
    if (process.platform !== 'win32') {
      assert.equal(fs.statSync(f).mode & 0o777, 0o600);
      assert.equal(fs.statSync(path.dirname(f)).mode & 0o077, 0);
    }
    assert.equal(r.args[r.args.indexOf('--add-dir') + 1], path.dirname(f));
  } finally { r.cleanup(); }
  if (process.platform !== 'win32') {
    const real = fs.mkdtempSync(path.join(TMP, 'real-'));
    const link = path.join(TMP, 'link-dir');
    fs.symlinkSync(real, link);
    const d = fit.privateDir(link);
    assert.notEqual(d, link, 'a symlinked folder is not used');
    assert.equal(fs.lstatSync(d).isSymbolicLink(), false);
  }
});

function parse(argv, deps = {}) {
  const calls = [];
  const runTurn = async (o) => { calls.push(o); return { exitCode: 0 }; };
  return quiet(() => main(argv, { runTurn, ...deps })).then((code) => ({ code, calls }));
}

test('--flag=value, --, empty -p, and -p from a pipe', async () => {
  let r = await parse(['-p', 'hello', '--model=gpt-x', '--max-turns=3', '--permission-mode=acceptEdits']);
  assert.equal(r.calls[0].model, 'gpt-x');
  assert.equal(r.calls[0].maxTurns, 3);
  assert.equal(r.calls[0].permissionMode, 'acceptEdits');
  r = await parse(['--json', '-p', '--', '--not-a-flag text']);
  assert.equal(r.calls[0].prompt, '--not-a-flag text');
  assert.equal(r.calls[0].json, true);
  r = await parse(['-p', '']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  r = await parse(['-p'], { isTTY: false, readStdin: async () => 'hi from a pipe\n' });
  assert.equal(r.calls[0].prompt, 'hi from a pipe\n');
  r = await parse(['-p', '--json'], { isTTY: false, readStdin: async () => 'piped' });
  assert.equal(r.calls[0].prompt, 'piped');
  assert.equal(r.calls[0].json, true);
  r = await parse(['-p', '-x']);
  assert.equal(r.calls[0].prompt, '-x');
  r = await parse(['-p', '--foo', '--json']);
  assert.equal(r.calls[0].prompt, '--foo');
  assert.equal(r.calls[0].json, true);
  r = await parse(['-p', 'hi', '--resume']);
  assert.equal(r.code, 1);
  assert.equal(r.calls.length, 0);
  r = await parse(['-p', 'hi', '--model']);
  assert.equal(r.code, 1);
  r = await parse(['-p', 'hi', '--model', '-weird']);
  assert.equal(r.calls[0].model, '-weird');
  // a prompt was given: stdin is never read (a pipe that never closes must not hang it)
  r = await parse(['-p', 'given'], { isTTY: false, readStdin: () => new Promise(() => {}) });
  assert.equal(r.calls[0].prompt, 'given');
  r = await parse(['-p'], { isTTY: true });
  assert.equal(r.code, 1);
  r = await parse(['-p'], { isTTY: false, readStdin: async () => '  \n' });
  assert.equal(r.code, 1);
});
