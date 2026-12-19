'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Terminal shell integration: OSC 133/633 parsing, per-shell scripts, user rc files untouched,
// and a real zsh/bash run under a pty when available. No network.
const test = require('node:test');
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const si = require(path.join(ROOT, 'electron', 'ide', 'shell-integration.js'));

function loadEsm(rel) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const out = esbuild.transformSync(src, { loader: rel.endsWith('x') ? 'jsx' : 'js', format: 'cjs', target: 'node20' });
  const mod = { exports: {} };
  new Function('require', 'module', 'exports', out.code)(require, mod, mod.exports);
  return mod.exports;
}
const P = loadEsm('src/ide/shellIntegration.js');

// Mirrors the escaping the shell scripts apply to E / P values.
function shellEscape(s) {
  return s.replace(/\\/g, '\\\\').replace(/;/g, '\\x3b').replace(/[\x00-\x1f\x7f]/g, (c) => '\\x' + c.charCodeAt(0).toString(16).padStart(2, '0'));
}

function sha(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function fakeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-si-home-'));
  const rc = {
    '.zshrc': 'export AKRON_TEST_USER_ZSHRC=1\nPS1="zsh> "\n',
    '.zshenv': 'export AKRON_TEST_USER_ZSHENV=1\n',
    '.bashrc': 'export AKRON_TEST_USER_BASHRC=1\nPS1="bash> "\nPROMPT_COMMAND="true;"\n',
    '.bash_profile': '# user profile\n',
    '.config/fish/config.fish': 'set -gx AKRON_TEST_USER_FISH 1\n',
    'Documents/WindowsPowerShell/Microsoft.PowerShell_profile.ps1': '$env:AKRON_TEST_USER_PS = 1\n',
  };
  for (const [rel, content] of Object.entries(rc)) {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), content);
  }
  return home;
}

function snapshotTree(dir) {
  const out = {};
  const walk = (d) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const fp = path.join(d, ent.name);
      if (ent.isDirectory()) walk(fp);
      else out[path.relative(dir, fp)] = sha(fp) + ':' + fs.statSync(fp).mtimeMs;
    }
  };
  walk(dir);
  return out;
}

// ---------------------------------------------------------------------------------------------
// OSC parsing

const NONCE = 'abc123deadbeef00abc123deadbeef00';
const parseN = (ident, data) => P.parseShellIntegrationOsc(ident, data == null ? data : data + ';' + NONCE, NONCE);

test('parses OSC 133 A/B/C/D and 633 E/P payloads', () => {
  assert.deepStrictEqual(parseN(133, 'A'), { type: 'promptStart' });
  assert.deepStrictEqual(parseN(133, 'B'), { type: 'commandStart' });
  assert.deepStrictEqual(parseN(133, 'C'), { type: 'executed' });
  assert.deepStrictEqual(parseN(133, 'D;0'), { type: 'finished', exitCode: 0 });
  assert.deepStrictEqual(parseN(133, 'D;127'), { type: 'finished', exitCode: 127 });
  assert.deepStrictEqual(parseN(133, 'D;1;aid=42'), { type: 'finished', exitCode: 1 });
  assert.deepStrictEqual(parseN(133, 'D'), { type: 'finished', exitCode: undefined });
  assert.deepStrictEqual(parseN(633, 'D;2'), { type: 'finished', exitCode: 2 });
  assert.deepStrictEqual(parseN(633, 'E;npm run build\\x3b echo ok'), { type: 'commandLine', commandLine: 'npm run build; echo ok' });
  assert.deepStrictEqual(parseN(633, 'P;Cwd=/Users/me/my\\x3bdir'), { type: 'property', key: 'Cwd', value: '/Users/me/my;dir' });
  assert.strictEqual(parseN(133, 'E;ls'), null, 'E is a 633 extension');
  assert.strictEqual(parseN(133, 'Z'), null);
  assert.strictEqual(parseN(7, 'A'), null);
});

test('unescape reverses the shell-side escaping for awkward command lines', () => {
  const samples = ['echo "a;b"', 'printf "x\\ny"', 'C:\\Users\\me> dir', 'multi\nline\tcmd', 'emoji ✓ ünïcode', '\\x41 literal'];
  for (const s of samples) assert.strictEqual(P.unescapeOscValue(shellEscape(s)), s, s);
});

test('command tracker yields command, cwd, exit code and duration per command', () => {
  let t = 1000;
  const tr = P.createCommandTracker({ now: () => t, cwd: '/start' });
  const feed = (ident, data, anchor = null) => tr.handle(parseN(ident, data), anchor);
  assert.strictEqual(feed(633, 'P;Cwd=/repo'), null);
  feed(133, 'A', 'a1');
  feed(133, 'B', 'b1');
  feed(633, 'E;npm test');
  feed(133, 'C', 'c1');
  t = 3500;
  const rec = feed(133, 'D;1', 'd1');
  assert.ok(rec);
  assert.strictEqual(rec.commandLine, 'npm test');
  assert.strictEqual(rec.cwd, '/repo');
  assert.strictEqual(rec.exitCode, 1);
  assert.strictEqual(rec.durationMs, 2500);
  assert.deepStrictEqual(rec.anchors, { prompt: 'a1', command: 'b1', output: 'c1', end: 'd1' });
  assert.ok(P.isFailure(rec));

  // Empty Enter: prompt without C/D never produces a record; D without C is ignored.
  feed(133, 'A');
  feed(133, 'B');
  assert.strictEqual(feed(133, 'D;0'), null);

  // Ctrl-C at a running command in a shell that skips D: next prompt starts fresh.
  feed(133, 'A'); feed(133, 'B'); feed(633, 'E;sleep 10'); feed(133, 'C');
  feed(133, 'A');
  feed(133, 'B'); feed(633, 'E;true'); feed(133, 'C');
  const ok = feed(133, 'D;0');
  assert.strictEqual(ok.commandLine, 'true');
  assert.strictEqual(ok.exitCode, 0);
  assert.ok(!P.isFailure(ok));
});

test('Fix Error prompt carries command, cwd, exit code and output capped at ~8KB', () => {
  const big = Array.from({ length: 2000 }, (_, i) => `line ${i} \x1b[31mred\x1b[0m`).join('\n') + '\nError: the real failure';
  const prompt = P.buildFixErrorPrompt({ commandLine: 'npm run build', cwd: '/repo', exitCode: 2, output: big, shell: 'zsh', durationMs: 1234 });
  assert.match(prompt, /Command: `npm run build`/);
  assert.match(prompt, /Working directory: \/repo/);
  assert.match(prompt, /Exit code: 2/);
  assert.match(prompt, /Error: the real failure/, 'keeps the tail where errors are');
  assert.ok(!prompt.includes('\x1b['), 'ANSI stripped');
  assert.ok(!prompt.includes('line 0 '), 'head dropped');
  const fenced = prompt.split('```')[1];
  assert.ok(Buffer.byteLength(fenced, 'utf8') <= 8 * 1024 + 2, `output block is ${Buffer.byteLength(fenced)} bytes`);
  const cap = P.capOutput('é'.repeat(10000), 8192);
  assert.ok(cap.truncated && Buffer.byteLength(cap.text, 'utf8') <= 8192);
  assert.strictEqual(P.badgeLabel({ exitCode: 0, durationMs: 1200 }), '✓ 1.2s');
  assert.strictEqual(P.badgeLabel({ exitCode: 3, durationMs: 40 }), '✗ 3 · 40ms');
});

test('a command badge never covers the command (owner, 4 Dec)', () => {
  const full = '✓ 2.2s';
  // Room on the first command row: full label there.
  assert.deepStrictEqual(P.placeBadge([{ row: 5, room: 20 }], null, full, '✓'), { row: 5, label: full, tight: false });
  // A command over two rows, the first full: the second row with room.
  assert.deepStrictEqual(P.placeBadge([{ row: 5, room: 0 }, { row: 6, room: 30 }], null, full, '✓'), { row: 6, label: full, tight: false });
  // Only a little room left (4 cells): the short mark, not a box over "stty si…".
  assert.deepStrictEqual(P.placeBadge([{ row: 5, room: 4 }], { row: 6, room: 40 }, full, '✓'), { row: 5, label: '✓', tight: false });
  // No room at all on the command: the first output row with room.
  assert.deepStrictEqual(P.placeBadge([{ row: 5, room: 0 }], { row: 6, room: 40 }, full, '✓'), { row: 6, label: full, tight: false });
  // No room and no output: the short mark on a solid background.
  assert.deepStrictEqual(P.placeBadge([{ row: 5, room: 1 }], null, full, '✓'), { row: 5, label: '✓', tight: true });
  assert.strictEqual(P.badgeShortLabel({ exitCode: 0 }), '✓');
  assert.strictEqual(P.badgeShortLabel({ exitCode: 2 }, true), '✗ Fix ▸');
  assert.strictEqual(P.badgeShortLabel({ exitCode: null }), '•');
});

// ---------------------------------------------------------------------------------------------
// Per-shell scripts

test('shellKind recognises zsh, bash, fish, PowerShell and nothing else', () => {
  assert.strictEqual(si.shellKind('/bin/zsh'), 'zsh');
  assert.strictEqual(si.shellKind('/opt/homebrew/bin/bash'), 'bash');
  assert.strictEqual(si.shellKind('/usr/local/bin/fish'), 'fish');
  assert.strictEqual(si.shellKind('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe'), 'pwsh');
  assert.strictEqual(si.shellKind('pwsh'), 'pwsh');
  assert.strictEqual(si.shellKind('/bin/sh'), null);
  assert.strictEqual(si.shellKind('cmd.exe'), null);
});

test('every shell script emits A/B/C/D plus the E command line and P Cwd', () => {
  const all = si.scripts();
  const body = {
    zsh: all.zsh['.zshrc'],
    bash: all.bash['akron.bash'],
    fish: all.fish['akron.fish'],
    pwsh: all.pwsh['akron.ps1'],
  };
  for (const [kind, src] of Object.entries(body)) {
    for (const seq of ['133;A', '133;B', '133;C', '133;D;', '633;E;', '633;P;Cwd=']) {
      assert.ok(src.includes(seq), `${kind} script must emit ${seq}`);
    }
  }
  // zsh/bash hook via precmd/preexec (bash: PROMPT_COMMAND + DEBUG trap, or bash-preexec arrays)
  assert.match(body.zsh, /precmd_functions=\(__akron_precmd/);
  assert.match(body.zsh, /preexec_functions\+=\(__akron_preexec\)/);
  assert.match(body.bash, /trap '__akron_preexec "\$_"/);
  assert.match(body.bash, /PROMPT_COMMAND=/);
  assert.match(body.bash, /preexec_functions\+=\(__akron_bp_preexec\)/);
  assert.match(body.fish, /--on-event fish_preexec/);
  assert.match(body.fish, /--on-event fish_prompt/);
  assert.match(body.pwsh, /function Global:prompt/);
  assert.match(body.pwsh, /PSConsoleHostReadLine/);
  // The user's own startup files are sourced, never written.
  assert.match(body.zsh, /\. "\$AKRON_USER_ZDOTDIR\/\.zshrc"/);
  assert.match(all.zsh['.zshenv'], /\. "\$AKRON_USER_ZDOTDIR\/\.zshenv"/);
  assert.match(body.bash, /\. "\$HOME\/\.bashrc"/);
  for (const [kind, src] of Object.entries(body)) {
    assert.ok(!/(^|[^<])>>?\s*["']?(\$HOME|~|\$AKRON_USER_ZDOTDIR|\$PROFILE)/m.test(src), `${kind} script must not redirect into user rc files`);
  }
});

test('prepareShellIntegration: args/env per shell, scripts in a private dir, user rc files untouched', () => {
  const home = fakeHome();
  const before = snapshotTree(home);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-si-base-'));
  try {
    const env = { HOME: home, PATH: process.env.PATH || '' };
    const zsh = si.prepareShellIntegration({ shellBin: '/bin/zsh', env, baseDir: base });
    assert.strictEqual(zsh.enabled, true);
    assert.deepStrictEqual(zsh.args, ['-i']);
    assert.strictEqual(zsh.env.AKRON_USER_ZDOTDIR, home);
    assert.ok(zsh.env.ZDOTDIR.startsWith(base), 'ZDOTDIR points at our generated dir, not $HOME');
    for (const f of ['.zshenv', '.zprofile', '.zshrc']) assert.ok(fs.existsSync(path.join(zsh.env.ZDOTDIR, f)), f);

    const zshCustom = si.prepareShellIntegration({ shellBin: 'zsh', env: { ...env, ZDOTDIR: path.join(home, '.config/zsh') }, baseDir: base });
    assert.strictEqual(zshCustom.env.AKRON_USER_ZDOTDIR, path.join(home, '.config/zsh'));
    assert.strictEqual(zshCustom.env.AKRON_ZDOTDIR_WAS_SET, '1');

    const bash = si.prepareShellIntegration({ shellBin: '/bin/bash', env, baseDir: base });
    assert.strictEqual(bash.args[0], '--init-file');
    assert.ok(bash.args[1].startsWith(base) && fs.existsSync(bash.args[1]));
    assert.strictEqual(bash.args[2], '-i');

    const fish = si.prepareShellIntegration({ shellBin: '/usr/bin/fish', env, baseDir: base });
    assert.deepStrictEqual(fish.args.slice(0, 2), ['-i', '--init-command']);
    assert.ok(fs.existsSync(fish.env.AKRON_SHELL_INTEGRATION_SCRIPT));

    const pwsh = si.prepareShellIntegration({ shellBin: 'powershell.exe', env, defaultArgs: ['-NoLogo'], baseDir: base });
    assert.deepStrictEqual(pwsh.args.slice(0, 3), ['-NoLogo', '-NoExit', '-EncodedCommand']);
    const decoded = Buffer.from(pwsh.args[3], 'base64').toString('utf16le');
    assert.strictEqual(decoded, si.PWSH_LOADER);
    assert.match(decoded, /\$env:AKRON_SHELL_INTEGRATION_SCRIPT/, 'loader reads the script by env var (no quoting, no execution-policy file run)');

    // Unsupported / disabled -> plain launch with default args.
    const sh = si.prepareShellIntegration({ shellBin: '/bin/sh', env, baseDir: base });
    assert.deepStrictEqual([sh.enabled, sh.args], [false, ['-i']]);
    const off = si.prepareShellIntegration({ shellBin: '/bin/zsh', env, baseDir: base, opts: { shellIntegration: false } });
    assert.strictEqual(off.enabled, false);
    assert.strictEqual(off.env.ZDOTDIR, undefined);
    const offEnv = si.prepareShellIntegration({ shellBin: '/bin/bash', env: { ...env, AKRON_DISABLE_SHELL_INTEGRATION: '1' }, baseDir: base });
    assert.strictEqual(offEnv.enabled, false);

    // Generated files live only under baseDir; $HOME is byte-for-byte unchanged with no new files.
    assert.deepStrictEqual(snapshotTree(home), before);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test('default script dir is private to the current user', { skip: process.platform === 'win32' }, () => {
  const dir = si.integrationDir();
  const st = fs.statSync(dir);
  assert.ok(st.isDirectory());
  if (typeof process.getuid === 'function') assert.strictEqual(st.uid, process.getuid());
  assert.strictEqual(st.mode & 0o022, 0, 'not group/world writable');
  assert.ok(!dir.startsWith(os.homedir() + path.sep) || dir.startsWith(os.tmpdir()), 'not inside the home config');
});

test('pty.js launches local shells with the integration args and env', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'ide', 'pty.js'), 'utf8');
  const helper = fs.readFileSync(path.join(ROOT, 'electron', 'ide', 'pty-python-helper.js'), 'utf8'); // shared with the persistent host
  assert.match(src, /prepareShellIntegration\(/);
  assert.match(helper, /shell_args = sys\.argv\[4:\] or \["-i"\]/);
  assert.match(helper, /os\.execv\(shell, \[shell\] \+ shell_args\)/);
  assert.match(src, /shellArgs,\s*\n\s*env,/, 'node-pty worker receives the integration args');
});

test('TerminalPanel parses markers with registerOscHandler and wires Fix Error with Agent', () => {
  const tp = fs.readFileSync(path.join(ROOT, 'src', 'ide', 'TerminalPanel.jsx'), 'utf8');
  const wb = fs.readFileSync(path.join(ROOT, 'src', 'ide', 'IdeWorkbench.jsx'), 'utf8');
  assert.match(tp, /parser\.registerOscHandler\(OSC_FINAL_TERM/);
  assert.match(tp, /parser\.registerOscHandler\(OSC_VSCODE/);
  assert.match(tp, /allowProposedApi: true/);
  assert.match(tp, /registerDecoration\(/);
  assert.match(tp, /Fix Error with Agent/);
  assert.match(tp, /buildFixErrorPrompt\(/);
  assert.match(tp, /onSendToAgent\(buildFixErrorPrompt\(.*\{ raw: true/);
  assert.match(wb, /opts && opts\.raw \? snippet :/, 'Send to Agent path passes raw prompts through');
  // existing Send to Agent still wraps plain snippets
  assert.match(wb, /Explain or fix this terminal output/);
});

// ---------------------------------------------------------------------------------------------
// Real shells under a pty (zsh / bash ship with macOS and most Linux distros)

const PY_BRIDGE = `
import os, sys, pty, select
pid, fd = pty.fork()
if pid == 0:
    os.execv(sys.argv[1], [sys.argv[1]] + sys.argv[2:])
while True:
    r, _, _ = select.select([fd, 0], [], [], 0.1)
    if fd in r:
        try:
            d = os.read(fd, 4096)
        except OSError:
            break
        if not d:
            break
        os.write(1, d)
    if 0 in r:
        d = os.read(0, 4096)
        if not d:
            break
        os.write(fd, d)
    try:
        w, _ = os.waitpid(pid, os.WNOHANG)
        if w == pid:
            break
    except ChildProcessError:
        break
`;

function havePython() {
  if (process.platform === 'win32') return null;
  // The same order as the app's terminal (electron/ide/pty.js): Akron's own Python first,
  // the macOS stub only when it can run (not before the Xcode licence is accepted).
  const paths = require('../electron/paths');
  const dir = paths.bundledPythonDir();
  if (dir && fs.existsSync(path.join(dir, 'python3'))) return path.join(dir, 'python3');
  for (const p of ['/opt/homebrew/bin/python3', '/usr/local/bin/python3']) if (fs.existsSync(p)) return p;
  if (fs.existsSync('/usr/bin/python3') && (process.platform !== 'darwin' || paths.appleShimRuns('python3'))) return '/usr/bin/python3';
  const r = spawnSync('python3', ['-c', 'print(1)'], { encoding: 'utf8' });
  return r.status === 0 ? 'python3' : null;
}

function runShell(shellBin, commands) {
  const python = havePython();
  const home = fakeHome();
  const before = snapshotTree(home);
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-si-run-'));
  const env = { HOME: home, PATH: process.env.PATH || '/usr/bin:/bin', TERM: 'xterm-256color', HISTFILE: '/dev/null', LANG: 'en_US.UTF-8', PYTHONDONTWRITEBYTECODE: '1' };
  const integ = si.prepareShellIntegration({ shellBin, env, baseDir: base });
  return new Promise((resolve, reject) => {
    const child = spawn(python, ['-B', '-u', '-c', PY_BRIDGE, shellBin, ...integ.args], { cwd: home, env: integ.env });
    let out = '';
    let prompts = 0;
    let sent = 0;
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('shell timed out; output so far:\n' + JSON.stringify(out.slice(-2000)))); }, 15000);
    child.stdout.on('data', (d) => {
      out += d.toString('utf8');
      const n = (out.match(/\x1b\]133;B;[0-9a-f]+\x07/g) || []).length;
      if (n > prompts) {
        prompts = n;
        if (sent < commands.length) child.stdin.write(commands[sent++] + '\r');
        else if (sent === commands.length) { sent++; child.stdin.write('exit\r'); }
      }
    });
    child.on('close', () => {
      clearTimeout(timer);
      const after = snapshotTree(home);
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(base, { recursive: true, force: true });
      resolve({ out, before, after, home, nonce: integ.nonce });
    });
  });
}

function recordsFrom(out, nonce) {
  const tr = P.createCommandTracker({});
  const recs = [];
  for (const m of out.matchAll(/\x1b\](133|633);([^\x07]*)\x07/g)) {
    const r = tr.handle(P.parseShellIntegrationOsc(Number(m[1]), m[2], nonce), m.index);
    if (r) recs.push(r);
  }
  return recs;
}

for (const shellBin of ['/bin/zsh', '/bin/bash']) {
  const skip = !fs.existsSync(shellBin) || !havePython() ? `${shellBin} or python3 unavailable` : false;
  test(`${path.basename(shellBin)} emits OSC 133 markers with exit codes, command lines and cwd (real pty)`, { skip, timeout: 30000 }, async () => {
    const { out, before, after, nonce } = await runShell(shellBin, [
      'echo "hi;there"',
      'false',
      'cd / && (exit 3)',
      'echo $AKRON_TEST_USER_ZSHRC$AKRON_TEST_USER_BASHRC',
    ]);
    const recs = recordsFrom(out, nonce);
    const byCmd = Object.fromEntries(recs.map((r) => [r.commandLine, r]));
    assert.strictEqual(byCmd['echo "hi;there"'] && byCmd['echo "hi;there"'].exitCode, 0, JSON.stringify(recs.map((r) => [r.commandLine, r.exitCode])));
    assert.strictEqual(byCmd.false.exitCode, 1);
    assert.strictEqual(byCmd['cd / && (exit 3)'].exitCode, 3);
    assert.strictEqual(byCmd['cd / && (exit 3)'].cwd !== '/', true, 'cwd is the dir the command started in');
    assert.strictEqual(recs[recs.length - 1].cwd, '/', 'Cwd property follows cd');
    // The user's own rc was loaded (sourced) ...
    // Strip OSC and CSI sequences (Ubuntu bash wraps each line in bracketed-paste codes) before matching.
    const output = out.replace(/\x1b\][^\x07]*\x07/g, '').replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
    assert.match(output, /(^|[\r\n])1\r?\n/, 'user rc file was sourced');
    // ... and left exactly as it was.
    for (const f of ['.zshrc', '.zshenv', '.bashrc', '.bash_profile']) assert.strictEqual(after[f], before[f], `${f} untouched`);
    const added = Object.keys(after).filter((k) => !(k in before));
    assert.deepStrictEqual(added.filter((k) => !/^\.(zsh|bash)_history$|^\.zcompdump|^Library\//.test(k)), [], 'no new files in HOME');
  });
}
