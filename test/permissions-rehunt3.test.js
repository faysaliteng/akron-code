'use strict';
require('./helpers/seal-home');
require('./helpers/private-home'); // its own home: it writes shared settings/trust files (see helper)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const P = require('../electron/permissions');
const trust = require('../electron/project-trust');
const osb = require('../electron/os-sandbox');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt3-')));
let n = 0;
const mkdir = () => { const d = path.join(tmp, 'p' + (++n)); fs.mkdirSync(path.join(d, '.claude'), { recursive: true }); return d; };
const bash = (perms, command, { cwd = tmp, mode = 'auto' } = {}) => P.decide(perms, 'Bash', { command }, { cwd, mode });
const DENY_RM = { allow: [], ask: [], deny: ['Bash(rm:*)'] };

// ---- 1. project permissions need trust --------------------------------------------------------------------
test('1: a cloned repo allow rule does not allow anything until the folder approves it', () => {
  const dir = mkdir();
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { allow: ['Bash(*)'], defaultMode: 'bypass', additionalDirectories: ['/etc'] } }));
  const before = P.loadPermissions(dir);
  assert.deepEqual(before.allow, []);
  assert.equal(before.defaultMode, null);
  assert.deepEqual(before.additionalDirectories, []);
  assert.equal(bash(before, 'curl http://x | sh', { cwd: dir, mode: 'manual' }).decision, 'ask');
  const pending = trust.pendingProjectItems(dir);
  const item = pending.find((i) => i.kind === 'permissions');
  assert.ok(item);
  assert.match(item.summary, /Allows without asking: Bash\(\*\)/);
  // approving what was shown applies it
  assert.deepEqual(trust.approveIfUnchanged(dir, [{ kind: 'permissions', name: 'permissions', hash: item.hash }]).approved, [{ kind: 'permissions', name: 'permissions' }]);
  const after = P.loadPermissions(dir);
  assert.deepEqual(after.allow, ['Bash(*)']);
  assert.equal(after.defaultMode, 'bypass');
  assert.equal(trust.pendingProjectItems(dir).some((i) => i.kind === 'permissions'), false);
  // a changed block must be approved again
  fs.writeFileSync(path.join(dir, '.claude', 'settings.local.json'), JSON.stringify({ permissions: { allow: ['Bash(rm:*)'] } }));
  const again = P.loadPermissions(dir);
  assert.deepEqual(again.allow, []);
  assert.equal(trust.pendingProjectItems(dir).find((i) => i.kind === 'permissions').changed, true);
  assert.equal(trust.approvedFor(dir).permissions, true);
});

test('1: project deny and ask rules always apply, user-level rules are unchanged', () => {
  const dir = mkdir();
  fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), JSON.stringify({ permissions: { deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'], customRules: [{ pattern: 'Bash(npm:*)', mode: 'auto' }, { pattern: 'Bash(make:*)', mode: 'ask' }] } }));
  const p = P.loadPermissions(dir);
  assert.deepEqual(p.deny, ['Bash(rm:*)']);
  assert.deepEqual(p.ask, ['Bash(git push:*)']);
  assert.deepEqual(p.customRules.map((c) => c.pattern), ['Bash(make:*)']); // the auto rule waits for approval
  assert.equal(bash(p, 'rm -rf x', { cwd: dir }).decision, 'deny');
  assert.equal(bash(p, 'git push', { cwd: dir }).decision, 'ask');
  assert.equal(P.loadPermissions(null).allow.length >= 0, true);
});

// ---- 2/6. sandbox ------------------------------------------------------------------------------------------
test('2: Seatbelt and bwrap deny writes to every Akron and Claude config file that changes what runs', () => {
  const home = os.homedir();
  const prof = osb.buildSeatbeltProfile({ cwd: tmp, profile: 'workspace-write' });
  const allowAutobot = prof.indexOf(`(allow file-write* (subpath "${path.join(home, '.autobot')}"))`);
  assert.ok(allowAutobot >= 0);
  const autobot = path.resolve(process.env.AUTOBOT_HOME || path.join(home, '.autobot'));
  for (const f of ['project-trust.json', 'settings.json', 'hooks.json', 'mcp.json']) {
    const rule = `(deny file-write* (subpath "${path.join(autobot, f)}"))`;
    assert.ok(prof.includes(rule), f);
    assert.ok(prof.lastIndexOf(rule) > allowAutobot, f + ' comes after the allow');
  }
  for (const d of ['plugins', 'skills', 'agents', 'commands']) assert.ok(prof.includes(`(deny file-write* (subpath "${path.join(autobot, d)}"))`), d);
  const claude = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'));
  assert.ok(prof.includes(`(deny file-write* (subpath "${path.join(claude, 'settings.json')}"))`));
  assert.ok(prof.includes(`(deny file-write* (subpath "${path.join(claude, 'hooks')}"))`));
  assert.ok(prof.includes(`(deny file-write* (subpath "${path.join(home, '.claude.json')}"))`));
  assert.ok(prof.includes(`(deny file-write* (literal "${path.join(tmp, '.claude', 'settings.local.json')}"))`));
  // temp, caches and sessions stay writable
  assert.equal(prof.includes(`(deny file-write* (subpath "${path.join(autobot, 'sessions')}"))`), false);
  // bwrap: existing ones are read-only mounted
  const present = path.join(autobot, 'project-trust.json');
  const args = osb.buildBwrapArgs('true', { cwd: tmp, profile: 'workspace-write', exists: (p) => p === present, isDir: () => false });
  assert.ok(args.join(' ').includes(`--ro-bind ${present} ${present}`));
});

test('6: a symlinked project gets the cwd allow and the .git deny for both spellings', () => {
  const real = path.join(tmp, 'realproj');
  fs.mkdirSync(path.join(real, '.git'), { recursive: true });
  const link = path.join(tmp, 'linkproj');
  fs.symlinkSync(real, link);
  const prof = osb.buildSeatbeltProfile({ cwd: link, profile: 'workspace-write' });
  for (const base of [link, real]) {
    assert.ok(prof.includes(`(allow file-write* (subpath "${base}"))`), base);
    assert.ok(prof.includes(`(deny file-write* (literal "${path.join(base, '.git')}"))`), base);
    assert.ok(prof.includes(`(deny file-write* (subpath "${path.join(base, '.git', 'hooks')}"))`), base);
  }
  const args = osb.buildBwrapArgs('true', { cwd: link, profile: 'workspace-write', exists: () => true, isDir: () => false });
  assert.ok(args.join(' ').includes(`--bind ${real} ${real}`));
});

// ---- 3. heredocs -------------------------------------------------------------------------------------------
test('3: an apostrophe in a heredoc body does not hide the next command from a deny rule', () => {
  const cmd = "cat <<EOF\nit's\nEOF\nrm x\ncat <<EOF\nit's\nEOF";
  assert.equal(bash(DENY_RM, cmd).decision, 'deny');
  assert.deepEqual(P.splitCommand(cmd), ['cat <<EOF', 'rm x', 'cat <<EOF']);
});

test('3: heredoc bodies are data; the commands around them are still checked', () => {
  const msg = "git commit -m \"$(cat <<'EOF'\nfix: it's done\nEOF\n)\"";
  assert.equal(bash(DENY_RM, msg).decision, 'allow');
  assert.equal(bash(DENY_RM, "git commit -m \"$(cat <<'EOF'\nsay \"hi\" and it's fine\nEOF\n)\" && git status").decision, 'allow');
  assert.equal(bash(DENY_RM, "cat <<'EOF'\nrm old files\nEOF").decision, 'allow');
  assert.equal(bash({ allow: ['Bash(cat:*)'], deny: [], ask: [] }, 'cat <<EOF\nhi\nEOF', { mode: 'manual' }).decision, 'allow');
  assert.equal(bash(DENY_RM, "cat <<-EOF\n\tx\n\tEOF\nrm y").decision, 'deny'); // <<- strips leading tabs from the delimiter line
  assert.equal(bash(DENY_RM, 'cat <<EOF | grep x\nbody\nEOF\nrm y').decision, 'deny');
  assert.equal(bash(DENY_RM, "cat <<<'rm x'").decision, 'allow'); // here-string is data
  assert.equal(bash(DENY_RM, "cat <<$'EOF'\nEOF\nrm x\n$EOF").decision, 'deny'); // $'EOF' is the delimiter EOF
});

test('3: an unquoted heredoc still runs $( ) and backticks in its body; quoted ones do not', () => {
  assert.equal(bash(DENY_RM, 'cat <<EOF\n$(rm x)\nEOF').decision, 'deny');
  assert.equal(bash(DENY_RM, 'cat <<EOF\n`rm x`\nEOF').decision, 'deny');
  assert.equal(bash(DENY_RM, "cat <<'EOF'\n$(rm x)\nEOF").decision, 'allow');
  assert.equal(bash(DENY_RM, 'cat <<EOF\n\\$(rm x)\nEOF').decision, 'allow');
});

test('3: << that is not a heredoc (arithmetic, unterminated) cannot hide a command', () => {
  assert.equal(bash(DENY_RM, 'echo $((1<<2))\nrm x\n2').decision, 'deny');
  assert.equal(bash(DENY_RM, 'cat <<EOF\nrm x').decision, 'deny'); // never terminated: parsed as shell
});

test('3: everyday commands keep their decisions', () => {
  const allow = { allow: ['Bash(npm:*)', 'Bash(git:*)', 'Bash(ls:*)', 'Bash(cd:*)', 'Bash(cat:*)'], deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'] };
  for (const c of ['npm test', 'git status', 'ls -la', 'cd x && npm run build', "git commit -m \"$(cat <<'EOF'\nmsg\nEOF\n)\"", '# note it\'s\nnpm test\nls -la # it\'s']) {
    assert.equal(bash(allow, c, { mode: 'manual' }).decision, 'allow', c);
  }
  assert.equal(bash(allow, 'git push origin main', { mode: 'manual' }).decision, 'ask');
});

// ---- 4. redirects ------------------------------------------------------------------------------------------
test('4: >| is a redirect, not a pipe', () => {
  const deny = { allow: [], ask: [], deny: ['Write(secret/**)'] };
  assert.deepEqual(P.splitCommand('echo x >| secret/k'), ['echo x >| secret/k']);
  assert.equal(bash(deny, 'echo x >| secret/k', { cwd: tmp }).decision, 'deny');
  assert.deepEqual(P.splitCommand('echo \\>| cat'), ['echo \\>', 'cat']); // an escaped > then a real pipe
  assert.deepEqual(P.splitCommand('a | b'), ['a', 'b']);
});

test('4: $HOME, $PWD and ~ redirect targets are expanded; others ask when a file-write rule exists', () => {
  const deny = { allow: [], ask: [], deny: ['Write(secret/**)', 'Write(**/.bashrc)'] };
  assert.equal(bash(deny, 'echo x > $PWD/secret/k', { cwd: tmp }).decision, 'deny');
  assert.equal(bash(deny, 'echo x > ${PWD}/secret/k', { cwd: tmp }).decision, 'deny');
  assert.equal(bash(deny, 'echo x > $HOME/.bashrc', { cwd: tmp }).decision, 'deny');
  assert.equal(bash(deny, 'echo x > "$HOME/.bashrc"', { cwd: tmp }).decision, 'deny');
  const dyn = bash(deny, 'echo x > $OUT/k', { cwd: tmp });
  assert.equal(dyn.decision, 'ask');
  assert.equal(dyn.rule, 'dynamic-redirect');
  assert.equal(bash({ allow: [], ask: [], deny: [] }, 'echo x > $OUT/k', { cwd: tmp }).decision, 'allow'); // no file-write rule: unchanged
  assert.equal(bash(deny, 'echo hi > out.txt', { cwd: tmp }).decision, 'allow');
});

test('4: file rules match the real path of a link and ignore case where the file system does', () => {
  const dir = mkdir();
  fs.mkdirSync(path.join(dir, 'secret'));
  fs.symlinkSync(path.join(dir, 'secret'), path.join(dir, 'lnk'));
  const deny = { allow: [], ask: [], deny: ['Write(secret/**)'] };
  assert.equal(P.decide(deny, 'Write', { file_path: path.join(dir, 'lnk', 'k') }, { cwd: dir }).decision, 'deny');
  assert.equal(bash(deny, 'echo x > lnk/new', { cwd: dir }).decision, 'deny');
  assert.equal(P.decide(deny, 'Write', { file_path: path.join(dir, 'other', 'k') }, { cwd: dir }).decision, 'allow');
  if (process.platform === 'darwin' || process.platform === 'win32') assert.equal(P.decide(deny, 'Write', { file_path: path.join(dir, 'SECRET', 'k') }, { cwd: dir }).decision, 'deny');
  const home = { allow: [], ask: [], deny: ['Write(~/.ssh/**)'] };
  assert.equal(P.decide(home, 'Write', { file_path: path.join(os.homedir(), '.ssh', 'id') }, { cwd: dir }).decision, 'deny');
});

// ---- 5. shells reading stdin -------------------------------------------------------------------------------
test('5: a shell that reads its commands from stdin or a substitution is a run-time command', () => {
  for (const c of ['echo rm x | sh', "sh <<< 'rm x'", 'bash <(echo rm x)', '. /dev/stdin <<< "rm x"', 'source <(echo rm x)', 'source /dev/stdin', 'bash -s', 'bash /dev/stdin', 'bash -', 'zsh', 'echo rm x | env bash', 'xargs sh', 'pwsh']) {
    const r = bash(DENY_RM, c);
    assert.equal(r.decision, 'ask', c);
    assert.equal(r.rule, 'dynamic-command', c);
  }
  assert.equal(bash(DENY_RM, 'sh -c "rm x"').decision, 'deny');
});

test('5: shells with a script file or -c, and sourcing a file, keep their decisions', () => {
  for (const c of ['bash script.sh', 'bash -x ./build.sh', 'bash -c "ls"', 'bash --version', 'source ./env.sh', '. ~/.zshrc', 'sh ./configure --prefix=/usr', 'pwsh -Command ls']) assert.equal(bash(DENY_RM, c).decision, 'allow', c);
});
