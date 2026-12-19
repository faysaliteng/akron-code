'use strict';
require('./helpers/seal-home');
// Re-hunt, 12 Dec 2026: wrappers, groups, redirects, quoting and run-time command names past deny/ask rules,
// and allow rules that ignored output redirections.
const test = require('node:test');
const assert = require('node:assert/strict');
const { decide } = require('../electron/permissions');

const P = (o) => ({ allow: [], deny: [], ask: [], customRules: [], ...o });
const run = (perms, command, mode = 'auto') => decide(perms, 'Bash', { command }, { cwd: '/proj', mode });
const RULES = P({ deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'] });
const MODES = ['auto', 'default'];

const RM = [
  '(rm x)', '{ rm x; }', 'bash -c "rm x"', "sh -c 'rm x'", 'zsh -c "rm x"', 'bash -lc "rm x"', 'eval "rm x"', 'xargs rm', 'xargs -n1 rm',
  'find . -exec rm {} +', 'find . -execdir rm {} \;', 'env -u A rm x', '/usr/bin/env rm x', 'sudo -u root rm x', 'nice -n 5 rm x',
  'timeout 5 rm x', 'timeout -s KILL 5 rm x', 'stdbuf -o0 rm x', 'stdbuf -o 0 rm x', 'setsid rm x', 'busybox rm x', 'exec -a x rm y', 'nohup rm x',
  'command -p rm x', 'builtin rm x', '>/dev/null rm x', '2>/dev/null rm x', 'FOO="a b" rm x', 'r""m x', "r''m x", 'r\\m x',
  'echo hi | xargs -I{} rm {}', '(sudo rm x)', 'sh -c "sh -c \'rm x\'"', 'if true; then (rm x); fi',
];
const PUSH = [
  '(git push)', '{ git push; }', "sh -c 'git push'", 'bash -c "git push origin main"', 'zsh -c "git push"', 'eval "git push"', 'xargs git push',
  'find . -exec git push {} +', 'env -u A git push', '/usr/bin/env git push', 'sudo -u root git push', 'nice -n 5 git push', 'timeout 5 git push',
  '>/dev/null git push', '2>/dev/null git push', 'FOO="a b" git push', 'g""it push', 'git  push',
];

for (const mode of MODES) {
  test(`deny rule sees through groups, wrappers, redirects and quoting (${mode})`, () => {
    for (const c of RM) assert.equal(run(RULES, c, mode).decision, 'deny', c);
  });
  test(`ask rule sees through groups, wrappers, redirects and quoting (${mode})`, () => {
    for (const c of PUSH) {
      const v = run(RULES, c, mode);
      assert.equal(v.decision, 'ask', c);
      assert.ok(v.rule, c); // a rule-less ask would let main.js apply the mode
    }
  });
  test(`a command name built at run time is never silently allowed when deny/ask rules exist (${mode})`, () => {
    for (const c of ['rm${IFS}x', '$(echo rm) x', 'a=rm; $a x', '`echo rm` x', '"$CMD" x', 'eval "$X"', 'source "$F"', '. $F', "sh -c '$CMD x'", 'bash -c "$C"', '/bin/r? x', '{rm,x}', "$'r\\x6d' x", 'echo "unterminated']) {
      const v = run(RULES, c, mode);
      assert.notEqual(v.decision, 'allow', c);
      assert.ok(v.rule, c);
    }
  });
}

test('without a deny/ask rule for Bash a run-time command name is left to the mode (no new prompts)', () => {
  assert.equal(run(P({}), '$CMD x').decision, 'allow');
  assert.equal(run(P({ deny: ['Read(.env)'] }), '$CMD x').decision, 'allow');
});

test('allow rules do not cover output redirections (default mode asks)', () => {
  const perms = P({ allow: ['Bash(echo:*)', 'Bash(git status:*)'] });
  for (const c of ['git status > ~/.bashrc', 'echo x >> ~/.zshrc', 'echo x > /etc/hosts', 'echo x >| f', 'echo x &> f', 'echo x &>> f', 'echo x 2> f', 'echo x>f', 'echo x > "$T"']) {
    const v = run(perms, c, 'default');
    assert.equal(v.decision, 'ask', c);
    // Hunt 45: a redirect into a shell start-up file asks through the native box (rule 'protected-config').
    assert.equal(v.rule, /~\/\.(bashrc|zshrc)$/.test(c) ? 'protected-config' : null, c);
  }
});

test('auto mode treats the redirect target of an allowed command as a file write', () => {
  const perms = P({ allow: ['Bash(echo:*)', 'Bash(git status:*)'] });
  for (const c of ['git status > ~/.bashrc', 'echo x >> ~/.zshrc', 'echo x > /etc/hosts', 'echo x > "$T"']) {
    const v = run(perms, c, 'auto');
    assert.equal(v.decision, 'ask', c);
    assert.ok(v.rule, c);
  }
  assert.equal(run(perms, 'echo x > out.txt', 'auto').decision, 'allow'); // inside the project: falls to the mode
  assert.equal(run(perms, 'echo x > out.txt', 'auto').rule, null);
});

test('file deny/ask rules apply to shell redirect targets', () => {
  assert.equal(run(P({ deny: ['Write(**/.env)'] }), 'echo X=1 > /proj/.env').decision, 'deny');
  assert.equal(run(P({ ask: ['Edit(src/**)'] }), 'echo x >> src/a.js').decision, 'ask');
  assert.notEqual(run(P({ deny: ['Write(**/.env)'] }), 'echo X=1 > out.txt').decision, 'deny');
});

test('a custom auto rule does not allow past a redirect', () => {
  const perms = P({ customRules: [{ pattern: 'Bash(echo:*)', mode: 'auto' }] });
  assert.equal(run(perms, 'echo hi', 'default').decision, 'allow');
  assert.notEqual(run(perms, 'echo hi > ~/.bashrc', 'default').decision, 'allow');
});

test('ordinary safe commands keep their decision', () => {
  const perms = P({ allow: ['Bash(ls:*)', 'Bash(git status:*)', 'Bash(npm test:*)', 'Bash(echo:*)'], deny: ['Bash(rm:*)'], ask: ['Bash(git push:*)'] });
  for (const c of ['ls -la', 'git status', 'npm test', 'echo hi > /dev/null', 'echo hi 2>&1', 'ls 2>/dev/null', 'npm test 2>&1 | cat']) {
    const v = run(perms, c, 'auto');
    assert.equal(v.decision, 'allow', c);
  }
  for (const c of ['ls -la', 'git status', 'npm test', 'echo hi > /dev/null', 'echo hi 2>&1']) assert.equal(run(perms, c, 'default').decision, 'allow', c);
  // unrelated commands in auto mode are not asked
  for (const c of ['node build.js', 'cat "$HOME/x"', 'echo $HOME', 'for f in *; do echo "$f"; done', 'git commit -m "rm x"', 'echo "git push"', 'grep -r rm .', 'git rm-cache x']) {
    const v = run(perms, c, 'auto');
    assert.notEqual(v.decision, 'deny', c);
    assert.notEqual(v.decision, 'ask', c);
  }
});
