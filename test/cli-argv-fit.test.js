'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Owner, 2 Dec (Windows 1.7.25): "spawn ENAMETOOLONG" while building a website. Windows caps a
// command line at 32,767 characters; long prompts and instructions now leave the command line in
// the way each official CLI documents. Temp files only under a temp folder of this test.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const fit = require('../electron/cli-argv-fit');
const { buildCliInvocation } = require('../electron/cli-runner');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-argv-'));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const WIN_BIN = 'C:\\Users\\Owner\\AppData\\Roaming\\Akron Code\\runtimes\\claude-code\\2.1.334\\bin\\claude.exe';

test('a team worker on Windows: the prompt goes to stdin, the instructions to a file, and it fits', () => {
  const system = 'You are a team worker. '.repeat(1500);  // ~34K characters
  const prompt = 'Build the page described in the plan. '.repeat(600); // ~23K characters
  const args = buildCliInvocation('claude', { model: 'claude-opus-5-5' }, prompt, system, { workerTurn: 'worker', cwd: 'C:\\site' });
  assert.ok(!fit.fits(WIN_BIN, args, 'win32'), 'as built it is over the Windows limit (the owner\'s error)');
  const r = fit.fitCliArgs({ kind: 'claude', bin: WIN_BIN, args, platform: 'win32', dir });
  assert.ok(fit.fits(WIN_BIN, r.args, 'win32'), 'now it fits');
  assert.strictEqual(r.stdin, prompt);
  assert.strictEqual(r.args[0], '-p');
  assert.notStrictEqual(r.args[1], prompt);
  const i = r.args.indexOf('--system-prompt-file');
  assert.ok(i > 0 && !r.args.includes('--system-prompt'), 'instructions by file');
  assert.strictEqual(fs.readFileSync(r.args[i + 1], 'utf8'), system);
  assert.deepStrictEqual(r.moved, ['prompt→stdin', 'system-prompt→file']);
  assert.ok(r.args.includes('--model') && r.args.includes('--tools'), 'the other options stay');
  r.cleanup();
  assert.ok(!fs.existsSync(r.args[i + 1]), 'the file is removed when the process ends');
});

test('Claude: a long prompt alone needs no file; --append-system-prompt becomes its -file form', () => {
  const a1 = buildCliInvocation('claude', { model: 'm' }, 'p'.repeat(31000), 'short', {});
  const r1 = fit.fitCliArgs({ kind: 'claude', bin: WIN_BIN, args: a1, platform: 'win32', dir });
  assert.deepStrictEqual(r1.moved, ['prompt→stdin']);
  assert.strictEqual(r1.files.length, 0);
  assert.ok(r1.args.includes('--append-system-prompt'), 'short instructions stay as they were');
  const a2 = buildCliInvocation('claude', { model: 'm' }, 'p'.repeat(20000), 's'.repeat(35000), {});
  const r2 = fit.fitCliArgs({ kind: 'claude', bin: WIN_BIN, args: a2, platform: 'win32', dir });
  assert.ok(r2.args.includes('--append-system-prompt-file') && !r2.args.includes('--append-system-prompt'));
  r2.cleanup();
});

test('anything that fits is left exactly as it was (no stdin, no files)', () => {
  const args = buildCliInvocation('claude', { model: 'claude-haiku-5-5' }, 'hi', 'Be brief.', { leanTurn: true });
  const r = fit.fitCliArgs({ kind: 'claude', bin: WIN_BIN, args, platform: 'win32', dir });
  assert.deepStrictEqual(r.args, args);
  assert.strictEqual(r.stdin, '');
  assert.deepStrictEqual(r.files, []);
});

test('the limits: Windows line with quoting, a .cmd shim, Linux per argument, macOS total', () => {
  assert.strictEqual(fit.winLineLength('a.exe', ['x"y', 'z\\']), 5 + 3 + (3 + 3 + 1) + (2 + 3 + 1));
  assert.ok(fit.fits('claude.exe', ['x'.repeat(20000)], 'win32'));
  assert.ok(!fit.fits('claude.cmd', ['x'.repeat(8000)], 'win32'), 'cmd.exe allows 8,191');
  assert.ok(!fit.fits('claude', ['x'.repeat(130 * 1024)], 'linux'), 'Linux: 128 KB per argument');
  assert.ok(fit.fits('claude', ['x'.repeat(130 * 1024)], 'darwin'));
  assert.ok(!fit.fits('claude', ['x'.repeat(401 * 1024)], 'darwin'));
});

test('Codex reads "-" from stdin; Grok uses --prompt-file without -p; Gemini appends -p to stdin', () => {
  const big = 'q'.repeat(40000);
  const cx = fit.fitCliArgs({ kind: 'codex', bin: 'codex.exe', args: buildCliInvocation('codex', { model: 'gpt-5' }, big, '', { cwd: 'C:\\w' }), platform: 'win32', dir });
  assert.strictEqual(cx.args[cx.args.length - 1], '-');
  assert.strictEqual(cx.stdin, big);
  const gk = fit.fitCliArgs({ kind: 'grok', bin: 'grok.exe', args: buildCliInvocation('grok', { model: 'grok-4' }, big, '', { cwd: 'C:\\w' }), platform: 'win32', dir });
  assert.strictEqual(gk.args[0], '--prompt-file');
  assert.ok(!gk.args.includes('-p'), 'grok refuses -p with --prompt-file');
  assert.strictEqual(fs.readFileSync(gk.args[1], 'utf8'), big);
  assert.ok(gk.args.includes('--output-format'));
  gk.cleanup();
  const gm = fit.fitCliArgs({ kind: 'gemini', bin: 'gemini.exe', args: buildCliInvocation('gemini', { model: 'gemini-3-pro' }, big, '', { cwd: 'C:\\w', bin: 'gemini.exe' }), platform: 'win32', dir });
  assert.strictEqual(gm.stdin, big);
  assert.strictEqual(gm.args[0], '-p');
  assert.ok(gm.args[1].length < 100);
});

test('Kimi, Copilot, Antigravity and Cursor read the prompt from a file in an allowed folder', () => {
  const big = 'w'.repeat(40000);
  for (const [kind, bin] of [['kimi', 'kimi.exe'], ['copilot', 'copilot.exe'], ['antigravity', 'agy.exe']]) {
    const r = fit.fitCliArgs({ kind, bin, args: buildCliInvocation(kind, { model: '' }, big, '', { cwd: 'C:\\w', bin }), platform: 'win32', dir });
    assert.ok(fit.fits(bin, r.args, 'win32'), kind);
    const f = r.files[0];
    assert.strictEqual(fs.readFileSync(f, 'utf8'), big, kind);
    assert.ok(r.args[1].includes(f) && /Read that whole file first/.test(r.args[1]), kind);
    const ai = r.args.lastIndexOf('--add-dir');
    assert.strictEqual(r.args[ai + 1], path.dirname(f), `${kind} may read the folder`);
    r.cleanup();
  }
  const cu = fit.fitCliArgs({ kind: 'cursor', bin: 'cursor-agent.exe', args: buildCliInvocation('cursor', { model: '' }, big, '', { cwd: 'C:\\w' }), platform: 'win32', dir });
  assert.strictEqual(cu.args[cu.args.length - 2], '--');
  assert.ok(cu.args[cu.args.length - 1].includes(cu.files[0]));
  cu.cleanup();
});

test('wired: every cold CLI start goes through it, with no console window on Windows', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /const fitted = fitCliArgs\(\{ kind: resolved\.kind, bin: binToRun, args \}\);/);
  assert.match(src, /stdio: \[stdinPrompt \? 'pipe' : 'ignore', 'pipe', 'pipe'\],\n\s+windowsHide: true,/);
  assert.match(src, /child\.once\('close', fitted\.cleanup\)/);
});
