'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 7 Dec 2026: "when i give a prompt i do not sure or do not see what is going on.
// i cannot see detail like claude app". A quiet model download showed "Running tool… 7m 4s".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const qw = require('../electron/quiet-watch');

function loadEsm(rel) {
  const esbuild = require('esbuild');
  const code = esbuild.transformSync(read(...rel.split('/')), { loader: 'js', format: 'cjs' }).code;
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', code)(require, mod, mod.exports);
  return mod.exports;
}

test('quiet-watch finds the folders a command writes to', () => {
  const home = os.homedir();
  const p = qw.pathsInCommand('mkdir -p ~/models/Qwen4-35B-A3B-GGUF && huggingface-cli download unsloth/Qwen4-35B-A3B-GGUF --include "*Q4_K_M*" --local-dir ~/models/Qwen4-35B-A3B-GGUF', '/tmp/w');
  assert.ok(p.includes(path.join(home, 'models/Qwen4-35B-A3B-GGUF')), p.join(','));
  assert.ok(p.includes(path.join(home, '.cache', 'huggingface')), 'the Hugging Face cache too');
  assert.ok(!p.some((x) => x.includes('unsloth')) || p.every((x) => path.isAbsolute(x)), 'a repo id is not a path');
  assert.deepEqual(qw.pathsInCommand('curl -L -o out/model.bin https://example.com/x', '/tmp/w'), ['/tmp/w/out/model.bin']);
  assert.deepEqual(qw.pathsInCommand('npm run build > logs/build.txt', '/tmp/w'), ['/tmp/w/logs/build.txt']);
  assert.deepEqual(qw.pathsInCommand('ls / && du -sh ~', '/tmp/w'), [], 'never the whole disk or home');
});

test('the quiet line says how long, what grows and the CPU', () => {
  assert.equal(qw.describeQuiet({ quietMs: 170000, growth: { path: '/Users/x/models/Qwen4-35B', bytes: 4.2 * 1024 ** 3, rate: 31 * 1024 ** 2 }, cpu: 14 }),
    'No output for 2m 50s · models/Qwen4-35B 4.20 GB, +31.0 MB/s · CPU 14%');
  assert.equal(qw.describeQuiet({ quietMs: 9000, growth: null, cpu: 0 }), 'No output for 9s · CPU idle (waiting)');
  assert.equal(qw.describeQuiet({ quietMs: 61000, growth: { path: '/a/b', bytes: 10, rate: 0 }, cpu: null }), 'No output for 1m 1s · a/b 10 B, not growing');
});

test('a real quiet command that writes a file is reported while it runs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qw-'));
  const cmd = `for i in 1 2 3 4 5 6; do head -c 300000 /dev/zero >> ${dir}/dl/part.bin; sleep 0.5; done`;
  fs.mkdirSync(path.join(dir, 'dl'));
  const child = spawn('/bin/sh', ['-c', cmd], { detached: true, stdio: 'ignore' });
  const notes = [];
  const stop = qw.start({ pid: child.pid, command: cmd, cwd: dir, lastOutputAt: () => 0, onNote: (t, info) => notes.push({ t, info }), everyMs: 600, quietAfterMs: 0 });
  await new Promise((r) => child.on('exit', r));
  stop();
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(notes.length >= 2, `notes: ${notes.length}`);
  assert.ok(notes.some((n) => n.info.growth && n.info.growth.rate > 0 && /dl\/part\.bin .*\+.*\/s/.test(n.t)), notes.map((n) => n.t).join(' | '));
});

test('progress bars drawn with \\r show as a terminal would show them', () => {
  const { termTail } = loadEsm('src/utils/termTail.js');
  assert.equal(termTail('Fetching 1 files\n 10%|█  | 2G/20G\r 40%|████  | 8G/20G\r 55%|█████ | 11G/20G'), 'Fetching 1 files\n 55%|█████ | 11G/20G');
  assert.equal(termTail('\x1b[32mok\x1b[0m\n'), 'ok');
  assert.equal(termTail(Array.from({ length: 30 }, (_, i) => 'l' + i).join('\n'), 3), 'l27\nl28\nl29');
});

test('Bash runs the quiet watcher and stops it when the command ends; the app shows its line', () => {
  const tools = read('electron', 'tools.js');
  assert.match(tools, /require\('\.\/quiet-watch'\)\.start\(\{/);
  assert.match(tools, /note: text, phase: 'quiet'/);
  assert.match(tools, /if \(stopQuietWatch\) \{ try \{ stopQuietWatch\(\); \} catch \(_\) \{\} \}/);
  const hook = read('src', 'hooks', 'useAutobotEventStream.js');
  assert.match(hook, /if \(evt\.phase === 'quiet'\)/);
  assert.match(hook, /liveNote: String\(evt\.note \|\| ''\)/);
  const card = read('src', 'components', 'LiveProgress.jsx');
  assert.match(card, /className="live-tool-note"/);
  assert.match(card, /className="live-tool-command"/);
  assert.match(card, /termTail\(output\)/);
});

test('the status names the step, a running group names its step, and the model says what it does', () => {
  const v = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.ok(!/label = 'Running tool…';/.test(v), 'no more "Running tool…"');
  assert.ok(!/toolgroup-latest/.test(v), 'no preview rows under a group: one line, as in the Claude app');
  assert.match(v, /const headText = curD \?/);
  assert.match(v, /<span className="toolgroup-text" title=\{info\.text\}>\{headText\}<\/span>/);
  const llm = read('electron', 'llm.js');
  assert.match(llm, /before each new step \(a group of tool calls\), write one short plain sentence in the same message/);
  assert.match(llm, /Never send tool calls without that sentence\./);
});

test('a CLI chat (Claude Code, Codex, agy) gets the quiet line too', () => {
  const { createQuietTap, shellCommand } = require('../electron/quiet-tap');
  assert.equal(shellCommand('Bash', { command: 'ls dl' }), 'ls dl');
  assert.equal(shellCommand('run_shell_command', { command: 'npm i' }), 'npm i');
  assert.equal(shellCommand('exec_command', { cmd: ['bash', '-lc', 'curl -o m.bin x'] }), 'curl -o m.bin x');
  assert.equal(shellCommand('Read', { command: 'x' }), '');
  // The owner's own case, 7 Dec: Antigravity's run_command with CommandLine, paths kept in variables.
  const agy = 'DIR="/srv/models/Qwen4-35B-A3B-GGUF/UD-IQ2_S"\nF1="q-00001.gguf"\ncurl -L -C - -o "$DIR/$F1" "https://h/$F1" 2>/tmp/dl.log &\nwait';
  assert.equal(shellCommand('run_command', { CommandLine: agy, Cwd: '/srv' }), agy.trim());
  const qw = require('../electron/quiet-watch');
  assert.deepEqual(qw.pathsInCommand(agy, '/srv/p').slice(0, 2), ['/srv/models/Qwen4-35B-A3B-GGUF/UD-IQ2_S', '/srv/models/Qwen4-35B-A3B-GGUF/UD-IQ2_S/q-00001.gguf']);
  const started = [];
  const sent = [];
  const fake = (opts) => { const w = { opts, stopped: false }; started.push(w); return () => { w.stopped = true; }; };
  const tap = createQuietTap({ emit: (e) => sent.push(e), cwd: () => '/srv/p', start: fake });
  tap.see({ type: 'tool', id: 'own', name: 'Bash', args: { command: 'ls' }, mode: 'auto' });
  assert.equal(started.length, 0, "Akron's own loop watches its Bash itself");
  tap.see({ type: 'tool', id: 'c1', name: 'Bash', args: { command: 'hf download q --local-dir models/q' } });
  assert.equal(started.length, 1);
  assert.equal(started[0].opts.cwd, '/srv/p');
  assert.equal(started[0].opts.pid, 0);
  started[0].opts.onNote('No output for 9s · models/q 1.0 GB, +20 MB/s');
  assert.deepEqual(sent[0], { type: 'toolStream', id: 'c1', name: 'Bash', target: 'hf download q --local-dir models/q', note: 'No output for 9s · models/q 1.0 GB, +20 MB/s', phase: 'quiet' });
  tap.see({ type: 'toolResult', id: 'c1' });
  assert.ok(started[0].stopped);
  tap.see({ type: 'tool', id: 'c2', name: 'shell', args: { command: 'make' } });
  tap.see({ type: 'done' });
  assert.ok(started[1].stopped);
  assert.equal(tap.size(), 0);
  const main = read('electron', 'main.js');
  assert.match(main, /require\('\.\/quiet-tap'\)\.createQuietTap\(/);
  assert.match(main, /if \(quietTap\) quietTap\.see\(evt\);/);
});
