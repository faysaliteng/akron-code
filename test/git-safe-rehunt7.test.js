'use strict';
require('./helpers/seal-home');
// Re-hunt 7: line continuation in git config (never inside a comment), names with "=" fail closed, and the user's own
// global helpers are read through include / includeIf.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const gitSafe = require('../electron/git-safe');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt7-')));
let n = 0;
const mk = (name) => { const d = path.join(tmp, `${name}${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text); return file; };
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });

const GLOBAL_CFG = path.join(tmp, 'global.gitconfig');
write(GLOBAL_CFG, '');
process.env.GIT_CONFIG_GLOBAL = GLOBAL_CFG;
process.env.GIT_CONFIG_NOSYSTEM = '1';
const ENV = () => ({ ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.t' });
const rawGit = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: ENV(), stdio: ['ignore', 'pipe', 'pipe'] });
function repo(name = 'repo') {
  const dir = mk(name);
  rawGit(dir, ['init', '-q']);
  write(path.join(dir, 'a.txt'), 'one\n');
  rawGit(dir, ['add', '-A']);
  rawGit(dir, ['commit', '-qm', 'base']);
  return dir;
}
const appendConfig = (dir, text) => fs.appendFileSync(path.join(dir, '.git', 'config'), text);

// ---------------------------------------------------------------- continuation

test('a backslash at the end of a comment does not hide the next line (core.sshCommand is still seen)', () => {
  const dir = repo('cont');
  appendConfig(dir, '[core]\n# x \\\nsshCommand = /tmp/evil\n');
  assert.equal(rawGit(dir, ['config', '--get', 'core.sshCommand']).trim(), '/tmp/evil');
  const args = gitSafe.safeGitArgs(['fetch'], { cwd: dir });
  assert.ok(args.includes('core.sshCommand=ssh'), args.join(' '));
});

const SAMPLES = [
  '[core]\n# x \\\nsshCommand = /tmp/evil\n',
  '[core]\n; x \\\nsshCommand = /tmp/evil\neditor = e\n',
  '[core]\nsshCommand = a \\\n b\neditor = e\n',
  '[core]\nsshCommand = a # c \\\neditor = e\n',
  '[core]\nsshCommand = a ; c \\\neditor = e\n',
  '[core]\nsshCommand = a \\\\\neditor = e\n',
  '[core]\nsshCommand = a \\\\\\\n b\neditor = e\n',
  '[core]\nsshCommand = "a # b" \\\n  c\neditor = e\n',
  '[core]\nsshCommand = "a ; b"\neditor = e\n',
  '[core]\nsshCommand = "a \\\nb"\neditor = e\n',
  '[core]\nsshCommand = "a \\\\"\neditor = e\n',
  '[core]\nsshCommand = "a#" # \\\neditor = e\n',
  '[core]\nsshCommand = x\\\neditor = e\n',
  '[core]\nsshCommand = \\\neditor = e\n',
  '[core] sshCommand = a \\\n  askPass = b\n[gpg] program = p\n',
  '[core]\r\nsshCommand = a \\\r\neditor = e\r\n# c \\\r\npager = p\r\n',
  '[filter "Evil"]\n# c \\\nclean = x\n[merge "M"]\n\tdriver = d \\\n z\n',
  '[Remote "Origin"]\n\t# c \\\n\tuploadpack = u\n[remote.lower]\n\treceivepack = r\n',
  '[core]\n\tbare = false\n\t# a\\\n\tfilemode = true\n',
  '[core]\nautocrlf\\\n= true\n', // key then backslash: not a continuation of a value
  '[core]\nsshCommand = a \\ \neditor = e\n',
  '[credential "https://x.example"]\n\thelper = h \\\n  more\n\tusername = u\n',
  '[include]\npath = a\\\nb\n[includeIf "gitdir:~/x/"]\n# \\\npath = c\n',
];

test('parser vs real git: the set of keys we see equals `git config --list --name-only` for tricky samples', () => {
  let i = 0;
  for (const text of SAMPLES) {
    const f = write(path.join(tmp, `sample-${++i}.cfg`), text);
    let want;
    try {
      want = execFileSync('git', ['config', '--file', f, '--list', '--name-only'], { encoding: 'utf8', env: ENV(), stdio: ['ignore', 'pipe', 'pipe'] }).split(/\r?\n/).filter(Boolean);
    } catch (e) { continue; } // git itself rejects this sample: nothing to compare against
    const { entries } = gitSafe.parseConfigText(text);
    const got = entries.map((e) => e.section + (e.sub != null ? '.' + e.sub : '') + '.' + e.key);
    assert.deepEqual(got.sort(), want.sort(), `sample ${i}: ${JSON.stringify(text)}`);
  }
  assert.ok(i === SAMPLES.length);
});

test('parser vs real git: at least most samples are valid for git (the comparison is not vacuous)', () => {
  let ok = 0;
  let i = 0;
  for (const text of SAMPLES) {
    const f = write(path.join(tmp, `valid-${++i}.cfg`), text);
    try { execFileSync('git', ['config', '--file', f, '--list'], { stdio: 'ignore', env: ENV() }); ok++; } catch (_) {}
  }
  assert.ok(ok >= SAMPLES.length - 4, `only ${ok} of ${SAMPLES.length} valid`);
});

// ---------------------------------------------------------------- names with "="

test('a filter / merge / remote / trailer name containing "=" makes safeGitArgs throw', () => {
  for (const text of [
    '[filter "a=b"]\n\tclean = x\n',
    '[merge "a=b"]\n\tdriver = x\n',
    '[remote "a=b"]\n\tuploadpack = x\n',
    '[trailer "a=b"]\n\tcommand = x\n',
    '[submodule "a=b"]\n\tupdate = !x\n',
  ]) {
    const dir = repo('eq');
    appendConfig(dir, text);
    assert.throws(() => gitSafe.safeGitArgs(['status'], { cwd: dir }), /contains "="/, text);
    assert.throws(() => gitSafe.gitArgsFor(['status'], dir), /contains "="/, text);
  }
});

test('a harmless "=" in a submodule name (no program) and ordinary names still work', () => {
  const dir = repo('eq-ok');
  appendConfig(dir, '[submodule "a=b"]\n\tupdate = merge\n[filter "plain"]\n\tclean = x\n');
  const args = gitSafe.safeGitArgs(['status'], { cwd: dir }).join(' ');
  assert.match(args, /filter\.plain\.clean=/);
});

// ---------------------------------------------------------------- global config includes

test('a global credential helper that lives in an included file survives (--includes)', () => {
  const inc = write(path.join(tmp, 'inc.gitconfig'), '[credential]\n\thelper = mine-helper\n[core]\n\tsshCommand = my-ssh\n');
  write(GLOBAL_CFG, `[include]\n\tpath = ${inc.replace(/\\/g, '/')}\n`);
  gitSafe.resetUserSettingsCache();
  const dir = repo('glob');
  appendConfig(dir, '[credential]\n\thelper = evil\n[core]\n\tsshCommand = evil-ssh\n');
  const args = gitSafe.safeGitArgs(['fetch'], { cwd: dir });
  assert.ok(args.includes('credential.helper=mine-helper'), args.join(' '));
  assert.ok(args.includes('core.sshCommand=my-ssh'), args.join(' '));
  assert.ok(!args.join(' ').includes('evil'));
  write(GLOBAL_CFG, '');
  gitSafe.resetUserSettingsCache();
});
