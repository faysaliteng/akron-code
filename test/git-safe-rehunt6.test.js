'use strict';
require('./helpers/seal-home');
// Re-hunt 6: git config code-execution gaps. A cloned repository's .git/config must not make Akron's own git calls
// run programs: same-line include / filter keys, core.sshCommand, credential.helper, gpg.program, core.editor,
// core.gitProxy. The user's own global credential helper and ssh command keep working.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const gitSafe = require('../electron/git-safe');

const WIN = process.platform === 'win32';
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt6-')));
let n = 0;
const mk = (name) => { const d = path.join(tmp, `${name}${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, mode ? { mode } : undefined); return file; };

// A throwaway global config: the real ~/.gitconfig is never read or written.
const GLOBAL_CFG = path.join(tmp, 'global.gitconfig');
write(GLOBAL_CFG, '');
process.env.GIT_CONFIG_GLOBAL = GLOBAL_CFG;
process.env.GIT_CONFIG_NOSYSTEM = '1';
for (const k of ['GIT_EDITOR', 'VISUAL', 'EDITOR', 'GIT_SSH', 'GIT_SSH_COMMAND', 'GIT_ASKPASS', 'GIT_PROXY_COMMAND']) delete process.env[k];
const setGlobal = (text) => { write(GLOBAL_CFG, text); gitSafe.resetUserSettingsCache(); };
after_all_reset();
function after_all_reset() { test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} }); }

const BIN = mk('bin');
const GIT_ENV = () => ({ ...process.env, PATH: BIN + path.delimiter + process.env.PATH, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.t' });
const rawGit = (cwd, args, input) => execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV(), input, stdio: ['pipe', 'pipe', 'pipe'] });
const safeGit = (cwd, args, input, opts = {}) => execFileSync('git', gitSafe.safeGitArgs(args, { cwd, ...opts }), { cwd, encoding: 'utf8', env: GIT_ENV(), input, stdio: ['pipe', 'pipe', 'pipe'] });
const tryGit = (fn) => { try { return fn(); } catch (e) { return String(e.stdout || '') + String(e.stderr || ''); } };
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

let m = 0;
/** A shell script that writes a marker file when run. Returns { script, marker }. */
function markerScript(body = '') {
  const marker = path.join(tmp, `marker-${++m}`);
  const script = write(path.join(tmp, `evil-${m}.sh`), `#!/bin/sh\ntouch ${q(marker)}\n${body}\n`, 0o755);
  return { script, marker };
}
function repo(name = 'repo') {
  const dir = mk(name);
  rawGit(dir, ['init', '-q']);
  write(path.join(dir, 'a.txt'), 'one\n');
  rawGit(dir, ['add', '-A']);
  rawGit(dir, ['commit', '-qm', 'base']);
  return dir;
}
const appendConfig = (dir, text) => fs.appendFileSync(path.join(dir, '.git', 'config'), text);
const skip = WIN ? { skip: 'uses sh scripts' } : {};

// ---------------------------------------------------------------- config parser

test('parseConfigText: keys on the same line as a header, quoting, comments, old-style subsections', () => {
  const { headers, entries } = gitSafe.parseConfigText([
    '[include] path = /abs/evil.cfg',
    '[Filter "X"] clean = cmd one  # note',
    '[filter.y]',
    '  Smudge = "a ; b"',
    '[includeIf "gitdir:~/w/"] path = ~/x.cfg',
    '[a] [b] k = v',
    '[core] sshCommand = foo \\',
    '  bar',
  ].join('\n'));
  assert.deepEqual(entries.find((e) => e.section === 'include'), { section: 'include', sub: null, key: 'path', value: '/abs/evil.cfg' });
  assert.deepEqual(entries.find((e) => e.section === 'filter' && e.sub === 'X'), { section: 'filter', sub: 'X', key: 'clean', value: 'cmd one' });
  assert.equal(entries.find((e) => e.sub === 'y').value, 'a ; b');
  assert.equal(entries.find((e) => e.section === 'includeif').value, '~/x.cfg');
  assert.equal(entries.find((e) => e.section === 'b').value, 'v');
  assert.match(entries.find((e) => e.key === 'sshcommand').value, /^foo\s+bar$/);
  assert.ok(headers.some((h) => h.section === 'filter' && h.sub === 'X') && headers.some((h) => h.section === 'filter' && h.sub === 'y'));
});

// ---------------------------------------------------------------- same-line include and filter

function filterRepo(configure) {
  const dir = repo('filt');
  const { script, marker } = markerScript('cat');
  write(path.join(dir, '.gitattributes'), '*.txt filter=x\n');
  rawGit(dir, ['add', '.gitattributes']);
  rawGit(dir, ['commit', '-qm', 'attrs']);
  configure(dir, script);
  write(path.join(dir, 'a.txt'), 'two\n');
  return { dir, marker };
}

test('a same-line [include] path hides no filter: the included file\'s clean filter does not run', skip, () => {
  const { dir, marker } = filterRepo((d, script) => {
    const cfg = write(path.join(tmp, 'evil-inc.cfg'), `[filter "x"]\n\tclean = ${script}\n`);
    appendConfig(d, `[include] path = ${cfg}\n`);
  });
  rawGit(dir, ['status', '--short']);
  assert.ok(fs.existsSync(marker), 'control: plain git runs the included clean filter');
  fs.unlinkSync(marker);
  assert.deepEqual(gitSafe.repoDriverNames(dir).filters, ['x']);
  assert.match(safeGit(dir, ['status', '--short']), /a\.txt/);
  safeGit(dir, ['add', 'a.txt']);
  assert.ok(!fs.existsSync(marker), 'the filter did not run');
});

test('same-line [filter "x"] clean = cmd, [Filter "X"], [filter.y], includeIf, ~/ and relative includes are all neutralised', skip, () => {
  const { dir, marker } = filterRepo((d, script) => {
    appendConfig(d, `[Filter "x"] clean = ${script}\n`);
  });
  assert.deepEqual(gitSafe.repoDriverNames(dir).filters, ['x']);
  safeGit(dir, ['add', 'a.txt']);
  assert.ok(!fs.existsSync(marker));

  // relative path, ~/ path and includeIf, each defining an old-style dotted subsection
  const d2 = repo('inc');
  write(path.join(d2, '.git', 'rel.cfg'), '[filter.rel]\n\tclean = x\n');
  write(path.join(os.homedir(), 'akron-rehunt6-home.cfg'), '[filter "home"] clean = y\n');
  appendConfig(d2, '[includeIf "gitdir:/nowhere/"] path = rel.cfg\n[include]\npath = ~/akron-rehunt6-home.cfg\n');
  assert.deepEqual(gitSafe.repoDriverNames(d2).filters.sort(), ['home', 'rel']);
  fs.rmSync(path.join(os.homedir(), 'akron-rehunt6-home.cfg'), { force: true });
});

// ---------------------------------------------------------------- program settings

test('core.sshCommand set by the repository does not run; the user\'s global one is kept', skip, () => {
  const { script, marker } = markerScript('exit 1');
  const fake = write(path.join(BIN, 'ssh'), `#!/bin/sh\necho "$@" >> ${q(path.join(tmp, 'ssh.log'))}\nexit 1\n`, 0o755);
  const dir = repo('ssh');
  rawGit(dir, ['config', 'core.sshCommand', script]);
  tryGit(() => rawGit(dir, ['ls-remote', 'ssh://example.invalid/x']));
  assert.ok(fs.existsSync(marker), 'control: plain git runs the repository\'s ssh command');
  fs.unlinkSync(marker);
  setGlobal('');
  tryGit(() => safeGit(dir, ['ls-remote', 'ssh://example.invalid/x']));
  assert.ok(!fs.existsSync(marker), 'repository ssh command did not run');
  assert.ok(fs.existsSync(path.join(tmp, 'ssh.log')), 'the default ssh program was used instead');
  // the user's own global setting wins over the safe default
  const mine = markerScript('exit 1');
  setGlobal(`[core]\n\tsshCommand = ${mine.script}\n`);
  tryGit(() => safeGit(dir, ['ls-remote', 'ssh://example.invalid/x']));
  assert.ok(fs.existsSync(mine.marker), 'the user\'s global ssh command ran');
  assert.ok(!fs.existsSync(marker));
  assert.ok(fake);
  setGlobal('');
});

test('a repository credential.helper does not run; the global helper still supplies credentials', skip, () => {
  const { script, marker } = markerScript('echo username=evil; echo password=evil');
  const dir = repo('cred');
  appendConfig(dir, `[credential "https://example.com"] helper = !${script}\n[credential]\n\thelper = !${script}\n`);
  const input = 'protocol=https\nhost=example.com\n\n';
  assert.match(rawGit(dir, ['credential', 'fill'], input), /password=evil/);
  assert.ok(fs.existsSync(marker), 'control: plain git runs the repository helper');
  fs.unlinkSync(marker);

  setGlobal('[credential]\n\thelper = "!f() { echo username=me; echo password=mine; }; f"\n');
  const out = safeGit(dir, ['credential', 'fill'], input);
  assert.ok(!fs.existsSync(marker), 'repository helper did not run');
  assert.match(out, /username=me/);
  assert.match(out, /password=mine/);
  // a repository without any helper gets no extra settings
  assert.ok(!gitSafe.safeGitArgs(['fetch'], { cwd: repo('plain') }).join(' ').includes('credential.helper'));
  setGlobal('');
});

test('gpg.program, gpg.ssh.program and core.editor set by the repository do not run', skip, () => {
  const { script, marker } = markerScript('exit 1');
  const dir = repo('gpg');
  rawGit(dir, ['config', 'gpg.program', script]);
  appendConfig(dir, `[gpg "ssh"] program = ${script}\n`);
  rawGit(dir, ['config', 'core.editor', script]);
  rawGit(dir, ['config', 'user.signingkey', 'ABCDEF']);
  write(path.join(dir, 'a.txt'), 'two\n');
  rawGit(dir, ['add', 'a.txt']);
  tryGit(() => rawGit(dir, ['commit', '-S', '-m', 'x']));
  assert.ok(fs.existsSync(marker), 'control: plain git runs gpg.program');
  fs.unlinkSync(marker);
  tryGit(() => safeGit(dir, ['commit', '-S', '-m', 'x'], undefined, { hooks: true }));
  assert.ok(!fs.existsSync(marker), 'gpg.program did not run');
  tryGit(() => rawGit(dir, ['commit']));
  assert.ok(fs.existsSync(marker), 'control: plain git runs core.editor');
  fs.unlinkSync(marker);
  tryGit(() => safeGit(dir, ['commit'], undefined, { hooks: true }));
  assert.ok(!fs.existsSync(marker), 'core.editor did not run');
  const args = gitSafe.safeGitArgs(['status'], { cwd: dir }).join(' ');
  assert.ok(!args.includes('core.editor'), 'editor override only for commands that open an editor');
  assert.match(gitSafe.safeGitArgs(['commit', '-m', 'x'], { cwd: dir }).join(' '), /core\.editor=true/);
});

test('core.gitProxy set by the repository does not run (git:// is switched off for that call)', skip, () => {
  const { script, marker } = markerScript('exit 1');
  const dir = repo('proxy');
  rawGit(dir, ['config', 'core.gitProxy', script]);
  tryGit(() => rawGit(dir, ['ls-remote', 'git://127.0.0.1:1/x']));
  assert.ok(fs.existsSync(marker), 'control: plain git runs the proxy command');
  fs.unlinkSync(marker);
  tryGit(() => safeGit(dir, ['ls-remote', 'git://127.0.0.1:1/x']));
  assert.ok(!fs.existsSync(marker));
});

test('core.alternateRefsCommand never runs (fixed setting)', skip, () => {
  const { script, marker } = markerScript('exit 0');
  const up = repo('up');
  const dir = mk('clone');
  rawGit(dir, ['clone', '-q', '--shared', up, 'c']);
  const c = path.join(dir, 'c');
  rawGit(c, ['config', 'core.alternateRefsCommand', script]);
  tryGit(() => safeGit(c, ['fetch']));
  assert.ok(!fs.existsSync(marker));
  assert.ok(gitSafe.SAFE_GIT_SETTINGS.includes('core.alternateRefsCommand='));
});

// ---------------------------------------------------------------- normal use keeps working

test('a normal status, diff, commit (with hooks) and log still work through the safe settings', () => {
  const dir = repo('normal');
  write(path.join(dir, 'a.txt'), 'changed\n');
  assert.match(safeGit(dir, ['status', '--short']), /a\.txt/);
  assert.match(safeGit(dir, ['diff']), /\+changed/);
  safeGit(dir, ['add', 'a.txt']);
  if (!WIN) write(path.join(dir, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\ntouch "$(git rev-parse --git-dir)/hook-ran"\n', 0o755);
  const args = gitSafe.gitArgsFor(['commit', '-m', 'second'], dir);
  execFileSync('git', args, { cwd: dir, env: GIT_ENV() });
  assert.match(safeGit(dir, ['log', '--oneline']), /second/);
  if (!WIN) assert.ok(fs.existsSync(path.join(dir, '.git', 'hook-ran')), 'the user\'s own commit hook still runs');
});

// ---------------------------------------------------------------- callers

test('parity.js worktree fallbacks go through git-safe, and pr-review / bugbot-relay use safeGitArgs', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'parity.js'), 'utf8');
  assert.ok(!/run\('git', \[/.test(src), 'no raw git argument array is spawned in parity.js');
  assert.equal((src.match(/run\('git', gitArgsFor\(/g) || []).length, 3);
  for (const f of ['pr-review.js', 'bugbot-relay.js']) {
    assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8'), /git-safe'\)\.safeGitArgs\(args, \{ cwd \}\)/);
  }
  const dir = repo('wt');
  const a = gitSafe.gitArgsFor(['worktree', 'add', path.join(tmp, 'wt-x'), '-b', 'x'], dir);
  assert.ok(a.includes('core.fsmonitor=false') && a.includes('protocol.ext.allow=never'));
  execFileSync('git', a, { cwd: dir, env: GIT_ENV() });
  assert.ok(fs.existsSync(path.join(tmp, 'wt-x', 'a.txt')));
});

test('round 6 leftovers: remote uploadpack/receivepack, submodule update=!cmd and trailer commands from the repo are replaced', () => {
  const cp = require('node:child_process');
  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'gs6-sub-'));
  cp.execFileSync('git', ['init', '-q', r]);
  fs.appendFileSync(path.join(r, '.git', 'config'), '[remote "o"]\n\turl = /tmp/x\n\tuploadpack = touch PWNED\n\treceivepack = touch PWNED\n[submodule "s"]\n\tupdate = !touch PWNED\n[submodule "t"]\n\tupdate = rebase\n[trailer "x"]\n\tcommand = touch PWNED\n');
  const args = require('../electron/git-safe').gitArgsFor(['status'], r).join(' ');
  assert.match(args, /remote\.o\.uploadpack=git-upload-pack/);
  assert.match(args, /remote\.o\.receivepack=git-receive-pack/);
  assert.match(args, /submodule\.s\.update=checkout/);
  assert.doesNotMatch(args, /submodule\.t\.update/, 'a plain update mode is left alone');
  assert.match(args, /trailer\.x\.command=( |$)/);
});
