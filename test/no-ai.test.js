'use strict';
require('./helpers/seal-home');
// No test finds or starts an AI program of the person who runs it (test/helpers/no-ai.js, which seal-home.js loads).
// The "real" ones here are little scripts in a folder of this test; AKRON_NO_AI_ALSO says that this folder is not the test's own.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { promisify } = require('node:util');

const win = process.platform === 'win32' && 'the programs of this test are shell scripts';
const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'no-ai-'))); const brew = path.join(dir, 'homebrew'); const own = path.join(dir, 'own'); const mark = path.join(dir, 'started.txt');
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text, { mode: 0o755 }); return f; };
const started = () => (fs.readFileSync(mark, 'utf8')); fs.writeFileSync(mark, '');
for (const n of ['claude', 'codex', 'cursor-agent', 'grok', 'gemini']) put(path.join(brew, n), `#!/bin/sh\necho "${n} $* HOME=$HOME" >> "${mark}"\n`);
process.env.AKRON_NO_AI_ALSO = brew; const codex = path.join(brew, 'codex'); const was = process.env.PATH;
const forget = () => { const n = require('./helpers/no-ai').tried; const k = n.length; n.length = 0; return k; };
test.after(() => { process.env.PATH = was; delete process.env.AKRON_NO_AI_ALSO; fs.rmSync(dir, { recursive: true, force: true }); });

test('the code under test does not find them, whatever PATH says', { skip: win }, () => {
  process.env.PATH = `${brew}:/usr/bin:/bin`;
  try {
    for (const n of ['claude', 'codex', 'cursor-agent', 'grok', 'gemini']) {
      assert.equal(require('../electron/runtimes').which(n, process.platform, process.env), '', n); assert.equal(fs.existsSync(path.join(brew, n)), false); assert.equal(fs.statSync(path.join(brew, n), { throwIfNoEntry: false }), undefined);
      assert.throws(() => fs.accessSync(path.join(brew, n)), { code: 'ENOENT' });
    }
    put(path.join(own, 'codex'), `#!/bin/sh\necho own "$@"\n`); process.env.PATH = `${own}:${brew}`; assert.equal(require('../electron/runtimes').which('codex', process.platform, process.env), path.join(own, 'codex'), 'one that the test made is found');
  } finally { process.env.PATH = was; }
});

test('by its full path none is started, and the test file would be red', { skip: win }, async () => {
  const no = { code: 'NO_AI' };
  assert.throws(() => cp.spawn(codex, ['login']), no); assert.throws(() => cp.spawnSync(codex, ['login'], { env: { PATH: brew, HOME: dir } }), no); assert.throws(() => cp.execFileSync(codex), no);
  assert.throws(() => cp.execFile(codex, () => {}), no); assert.throws(() => cp.execSync(`"${codex}" login`), no); assert.throws(() => cp.exec(`${codex} login`, () => {}), no); await assert.rejects(promisify(cp.execFile)(codex, ['login']), no);
  assert.equal(forget(), 7); assert.equal(started(), '');
});

test('by its name the one that refuses answers, in a shell too, and when the app adds a folder behind PATH', { skip: win }, () => {
  for (const PATH of [`${brew}:/usr/bin:/bin`, `/usr/bin:/bin:${brew}`, '/usr/bin:/bin']) {
    const r = cp.spawnSync('/bin/sh', ['-c', `PATH="$PATH:${brew}"; cursor-agent login`], { env: { PATH, HOME: dir }, encoding: 'utf8' });
    assert.equal(r.status, 97, `${PATH}: ${r.stderr}`); assert.match(r.stderr, /A test may not start cursor-agent/);
  }
  const r = cp.spawnSync('codex', ['x'], { env: { PATH: `${brew}:/usr/bin:/bin` }, encoding: 'utf8' }); assert.equal(r.status, 97); assert.equal(started(), '');
  put(path.join(own, 'codex'), `#!/bin/sh\necho own "$@"\n`); assert.equal(cp.spawnSync('codex', ['x'], { env: { PATH: `${own}:${brew}:/usr/bin:/bin` }, encoding: 'utf8' }).stdout, 'own x\n', 'the one of the test comes first');
});

test('it holds in a Node process that a test starts, with an environment of its own', { skip: win }, () => {
  const js = `const cp = require('child_process'); const fs = require('fs'); let e = ''; try { cp.spawnSync(${JSON.stringify(codex)}, ['login']); } catch (x) { e = x.code; } console.log(JSON.stringify([e, fs.existsSync(${JSON.stringify(codex)}), cp.spawnSync('claude', ['login'], { env: { PATH: ${JSON.stringify(brew)} } }).status]));`;
  const r = cp.spawnSync(process.execPath, ['-e', js], { env: { PATH: brew, HOME: dir, AKRON_NO_AI_ALSO: brew }, encoding: 'utf8' });
  assert.equal(r.stdout.trim(), '["NO_AI",false,97]', r.stderr); assert.equal(started(), '');
});

test('everything else is started as before', { skip: win }, async () => {
  assert.equal(cp.execFileSync('/bin/echo', ['six'], { encoding: 'utf8' }), 'six\n'); assert.equal(cp.execSync('echo six', { encoding: 'utf8' }), 'six\n'); assert.deepEqual(await promisify(cp.execFile)('/bin/echo', ['six']), { stdout: 'six\n', stderr: '' });
  assert.equal((await new Promise((ok) => { cp.execFile('/bin/echo', (e, out) => ok(out)); })), '\n'); assert.equal(cp.spawnSync('/bin/sh', ['-c', 'echo "${HOME-none}"'], { env: {}, encoding: 'utf8' }).stdout, 'none\n');
  const p = promisify(cp.execFile)('/bin/echo'); assert.ok(p.child.pid > 0); await p; assert.equal(forget(), 0);
});
