'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { PassThrough } = require('node:stream');
const { execFileSync } = require('node:child_process');

const cli = require('../electron/cli/index.js');
const { createReplLineSource, promptTtyApproval, setReplApprover } = cli._internal;

test('REPL approval answer is consumed once and never reaches the prompt loop', async () => {
  const input = new PassThrough();
  const errOut = new PassThrough();
  let asked = '';
  errOut.on('data', (d) => { asked += d; });
  const rl = readline.createInterface({ input, output: new PassThrough() });
  const src = createReplLineSource(rl, errOut);
  const prev = setReplApprover((q) => src.ask(q));
  const origIn = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
  const origErr = Object.getOwnPropertyDescriptor(process.stderr, 'isTTY');
  Object.defineProperty(process.stdin, 'isTTY', { value: true, configurable: true });
  Object.defineProperty(process.stderr, 'isTTY', { value: true, configurable: true });
  try {
    const got = [];
    const loop = (async () => {
      for await (const line of src.lines()) {
        got.push(line);
        if (line === 'run it') {
          const ok = await promptTtyApproval('Bash', { command: 'ls' });
          got.push(ok ? 'APPROVED' : 'DENIED');
        }
      }
    })();
    input.write('run it\n');
    await new Promise((r) => setTimeout(r, 30));
    input.write('y\n');
    await new Promise((r) => setTimeout(r, 30));
    input.write('next\n');
    await new Promise((r) => setTimeout(r, 30));
    input.end();
    await loop;
    assert.deepEqual(got, ['run it', 'APPROVED', 'next']);
    assert.match(asked, /Allow Bash \(ls\)\? \[y\/N\]/);
  } finally {
    setReplApprover(prev);
    if (origIn) Object.defineProperty(process.stdin, 'isTTY', origIn); else delete process.stdin.isTTY;
    if (origErr) Object.defineProperty(process.stderr, 'isTTY', origErr); else delete process.stderr.isTTY;
    rl.close();
  }
});

test('a non-yes approval answer denies', async () => {
  const input = new PassThrough();
  const rl = readline.createInterface({ input });
  const src = createReplLineSource(rl, new PassThrough());
  const p = src.ask('? ');
  input.write('n\n');
  assert.equal(await p, 'n');
  rl.close();
});

test('akron review --ci exits 1 when files changed and no review ran', () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ci-')));
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'ignore' });
  g('init', '-q'); g('config', 'user.email', 't@t.t'); g('config', 'user.name', 't');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\n'); g('add', '.'); g('commit', '-qm', 'i');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'two\n');
  const script = `process.exitCode = 0; require(${JSON.stringify(path.resolve(__dirname, '../electron/cli/index.js'))}).runReviewCli({cwd:${JSON.stringify(dir)}, ci:true}).then(c=>{process.exitCode=c;});`;
  const { spawnSync } = require('node:child_process');
  const r = spawnSync(process.execPath, ['-e', script], { env: process.env, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /no review ran/);
  fs.rmSync(dir, { recursive: true, force: true });
});
