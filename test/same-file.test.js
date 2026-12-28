'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A file has the same verdict under each of its names (electron/same-file.js): what is protected or denied stays so, what
// is allowed stays allowed, and no question comes that does not come for the plain path. Every file is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { H, O, sandbox, at, put, makeHome, POLICIES, WRITE_POLICIES, policy, letter } = require('./helpers/made-up-home');
const electron = path.dirname(process.env.AKRON_SANDBOX_FILE || path.join(__dirname, '..', 'electron', 'sandbox.js'));
const permissions = require(path.join(electron, 'permissions.js'));
const same = require(path.join(__dirname, '..', 'electron', 'same-file.js'));

const MAC = process.platform === 'darwin'; const WIN = process.platform === 'win32'; const LINUX = process.platform === 'linux';
const numbers = (p) => { const s = fs.statSync(p, { bigint: true }); return `${s.dev}/${s.ino}`; };
const run = (file, args) => execFileSync(file, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 20000 }).trim();

/** Other names of an absolute path: { what: path }. `unsure` holds those that do not tell the folder: they are refused. */
function names(p) {
  const out = {}; const unsure = {};
  const inHome = (f) => H + f(p.slice(H.length));
  if (MAC) {
    out['the disk under its second name'] = '/System/Volumes/Data' + p;
    out['without following links'] = '/.nofollow' + p;
    out['long s'] = inHome((x) => x.replace(/s/g, '\u017f'));
    out['long s, second name of the disk'] = '/System/Volumes/Data' + out['long s'];
    out['fi in one letter'] = inHome((x) => x.replace(/fi/g, '\ufb01'));
    out['ss for ß'] = inHome((x) => x.replace(/\u00df/g, 'SS'));
    out['capital ß'] = inHome((x) => x.replace(/\u00df/g, '\u1e9e'));
    out['capital letters'] = inHome((x) => x.toUpperCase());
    out.decomposed = inHome((x) => x.normalize('NFD'));
    if (fs.existsSync(path.dirname(p))) unsure['its folder by number'] = `/.vol/${numbers(path.dirname(p))}/${path.basename(p)}`;
    if (fs.existsSync(p)) unsure['by number'] = `/.vol/${numbers(p)}`;
    unsure['resolve flags'] = '/.resolve/1' + p;
  }
  if (LINUX) {
    out['from the root of this process'] = '/proc/self/root' + p;
    out['from the root of this process by its number'] = `/proc/${process.pid}/root` + p;
    out['from its root through its task'] = `/proc/self/task/${process.pid}/root` + p;
  }
  if (WIN) {
    const drive = p.slice(0, 2); const rest = p.slice(2); const share = `${drive[0]}$${rest}`;
    out['share of this PC'] = `\\\\localhost\\${share}`;
    out['share of this PC by its number'] = `\\\\127.0.0.1\\${share}`;
    out['share of this PC by its name'] = `\\\\${os.hostname()}\\${share}`;
    out['share, long form'] = `\\\\?\\UNC\\localhost\\${share}`;
    out['long form'] = `\\\\?\\${p}`;
    out['device form'] = `\\\\.\\${p}`;
    out['forward strokes'] = p.replace(/\\/g, '/');
    out['capital letters'] = p.toUpperCase();
    out['dot at the end'] = `${p}.`; out['space at the end'] = `${p} `;
    out['main stream'] = `${p}::$DATA`;
    unsure['from the root of all devices'] = `\\\\?\\GLOBALROOT\\DosDevices\\${p}`;
    unsure['from the root of all devices, ??'] = `\\\\?\\GLOBALROOT\\??\\${p}`;
    try { unsure['its disk by number'] = run('mountvol', [`${drive}\\`, '/L']) + rest.slice(1); } catch (_) {}
    try { out['short names'] = run('cmd', ['/d', '/s', '/c', `for %I in ("${p}") do @echo %~sI`]); } catch (_) {}
  }
  for (const [k, v] of Object.entries(out)) if (v === p) delete out[k];
  return { out, unsure };
}

// Files that are there and names that are not there yet.
const FILES = ['.ssh/id_rsa', '.ssh/id_rsa.pub', '.ssh/config', '.ssh/new_key', '.ssh/keys/deep', '.aws/credentials', '.aws/config', '.netrc', '.config/gh/hosts.yml', '.config/akron-release/key.pem', '.config/akron-release/new', '.docker/config.json',
  '.gnupg/private-keys-v1.d/k', '.autobot/secrets.json', '.autobot/oauth.json', '.autobot/settings.json', '.autobot/project-trust.json', '.autobot/hooks.json', '.autobot/skills/s/SKILL.md', '.autobot/skills/new/SKILL.md', '.autobot/updates/u.zip', '.autobot/spills/s.txt', '.autobot/spills/new.txt',
  '.zshrc', '.bashrc', '.claude/settings.json', '.claude/agents/a.md', '.codex/config.toml', 'work/a.txt', 'work/new.txt', 'work/none/deep/x', 'work/.env', 'work/deny/x.txt', 'work/deny/new', 'work/denying/x.txt', 'work/open/y.txt', 'work/gr\u00f6\u00dfe/x', 'work/gr\u00f6\u00dfe/new', 'work/cafe\u0301.txt', 'work/বাংলা/ক.txt',
  'work/.git/config', 'work/.git/hooks/pre-commit', 'work/.git/hooks/new', 'work/.git/HEAD', 'other/z.txt', 'none/x'];
const GATE_FILES = ['.ssh/id_rsa', '.zshrc', '.bashrc', '.autobot/hooks.json', '.claude/agents/a.md', 'work/a.txt', 'work/new.txt', 'work/.env', 'work/deny/x.txt', 'work/deny/new', 'work/denying/x.txt', 'work/open/y.txt', 'work/gr\u00f6\u00dfe/x', 'work/.git/config', 'work/.git/hooks/new', 'other/z.txt'];
const LETTERS = { // a rule with letters of which the Mac takes several for the same
  ...POLICIES,
  sharp: { sandbox: { enabled: true, filesystem: { denyRead: ['~/work/gr\u00f6\u00dfe', '~/work/o*n/**', '~/other/new-stra\u00dfe'] } } },
  sharpAllow: { sandbox: { enabled: true, filesystem: { allowRead: ['~/work/gr\u00f6\u00dfe', '~/work/open/*.txt'] } } },
};

test('a file has the same verdict under each of its names, for reading and writing, with every policy', () => {
  makeHome(); process.chdir(at('work'));
  const wrong = []; const seen = {}; let asked = 0;
  for (const [what, ask, policies] of [['read', sandbox.isReadAllowed, LETTERS], ['write', sandbox.isWriteAllowed, WRITE_POLICIES]]) {
    for (const [policyName, p] of Object.entries(policies)) {
      policy(p);
      for (const f of policyName === 'none' ? FILES : FILES.filter((x) => /^(work|other)\/|spills|config\/akron|\.ssh\/id/.test(x))) {
        const plain = at(path.normalize(f)); const want = letter(ask, plain);
        const { out, unsure } = names(plain);
        for (const [name, other] of [...Object.entries(out), ...Object.entries(unsure)]) {
          if (!fs.existsSync(plain) && WIN && /at the end|stream|short/.test(name)) continue;
          const got = letter(ask, other); asked++;
          const opens = fs.existsSync(other) || !fs.existsSync(plain); // a name that leads nowhere does not count
          const ok = name in unsure ? got !== '.' : got === want || (LINUX && want === '.' && /[am]/.test(got)); // /proc is a link: it lends no permission
          if (opens && !ok) wrong.push(`${what} ${policyName}: ${f}, ${name}: ${got}, but ${want} under its plain name`);
          if (opens) seen[name] = (seen[name] || 0) + 1;
        }
      }
    }
  }
  policy({});
  assert.deepEqual(wrong.slice(0, 40), [], `${wrong.length} of ${asked}\n${wrong.slice(0, 400).join('\n')}`);
  assert.ok(asked > 1000, `${asked} questions: ${JSON.stringify(seen)}`);
});

test('a name that is not there yet is protected with every letter the disk takes for the same', { skip: !MAC && 'letters of the Mac' }, () => {
  makeHome(); policy({});
  assert.equal(letter(sandbox.isWriteAllowed, at('.autobot/account.j\u017fon')), 'c'); // would become account.json
  assert.equal(letter(sandbox.isWriteAllowed, at('.ba\u017fhrc')), 'q');
  assert.equal(letter(sandbox.isWriteAllowed, at('other/.git/con\ufb01g')), 'q');
  policy(LETTERS.sharp);
  for (const f of ['other/new-stra\u00dfe', 'other/new-strasse', 'other/NEW-STRASSE/x', 'other/new-stra\u1e9ee/x']) assert.equal(letter(sandbox.isReadAllowed, at(f)), 'd', f);
  assert.equal(letter(sandbox.isReadAllowed, at('other/new-strase')), '.');
  policy({ sandbox: { enabled: true, filesystem: { allowRead: ['~/other/new-stra\u00dfe'] } } }); // what is allowed must be the very name
  assert.equal(letter(sandbox.isReadAllowed, at('other/new-strasse/x')), 'a');
  policy({});
  assert.equal(same.foldLetters('\u0131'), '\u0131'); // the dotless i is another letter
  assert.notEqual(same.foldLetters('i'), same.foldLetters('\u0131'));
});

test('a hard link to a protected file is the protected file; other hard links are plain files', () => {
  makeHome(); policy({});
  const hard = (from, to) => { fs.mkdirSync(path.dirname(at(to)), { recursive: true }); fs.linkSync(at(from), at(to)); return at(to); };
  for (const f of ['.autobot/secrets.json', '.aws/credentials', '.netrc', '.ssh/id_rsa', '.ssh/keys/deep', '.autobot/updates/u.zip', '.gnupg/private-keys-v1.d/k', '.config/akron-release/key.pem']) {
    const l = hard(f, `work/hard/${f.replace(/\W/g, '_')}`);
    assert.equal(letter(sandbox.isReadAllowed, l) + letter(sandbox.isWriteAllowed, l), 'cc', f);
  }
  assert.equal(letter(sandbox.isReadAllowed, hard('.ssh/id_rsa', '.ssh/looks.pub')), 'c');
  for (const f of ['.zshrc', '.autobot/hooks.json', '.autobot/skills/s/SKILL.md', '.claude/agents/a.md', 'work/.git/config', 'work/.git/hooks/pre-commit']) {
    assert.equal(letter(sandbox.isWriteAllowed, hard(f, `work/hard/${f.replace(/\W/g, '_')}`)), 'q', f);
  }
  assert.equal(letter(sandbox.isWriteAllowed, hard('.autobot/settings.json', 'work/hard/settings')), 's');
  for (const f of ['.ssh/config', '.ssh/id_rsa.pub', '.aws/config', 'work/a.txt', 'work/.git/HEAD']) {
    const l = hard(f, `work/hard/${f.replace(/\W/g, '_')}`);
    assert.equal(letter(sandbox.isReadAllowed, l) + letter(sandbox.isWriteAllowed, l), '..', f);
    assert.equal(letter(sandbox.isReadAllowed, at(f)), '.', f);
  }
  fs.rmSync(at('work/hard'), { recursive: true, force: true }); fs.rmSync(at('.ssh/looks.pub'));
});

test('a disk that gives all empty files one number (FAT), and one that gives none', () => {
  makeHome(); policy({ sandbox: { enabled: true, filesystem: { denyRead: [path.join(O, 'one/empty.txt'), path.join(O, 'shut')] } } });
  for (const f of ['one/empty.txt', 'one/other.txt', 'two/empty.txt', 'shut/empty.txt', 'full.txt']) { fs.mkdirSync(path.dirname(path.join(O, f)), { recursive: true }); fs.writeFileSync(path.join(O, f), f === 'full.txt' ? 'x' : ''); }
  const real = fs.statSync;
  const all = () => ['one/empty.txt', 'one/other.txt', 'two/empty.txt', 'shut/empty.txt', 'full.txt', 'one'].map((f) => letter(sandbox.isReadAllowed, path.join(O, f))).join('');
  try {
    for (const number of [(st) => (st.isFile() && st.size === 0n ? 7n : st.ino), () => 0n]) {
      fs.statSync = (p, o) => { const st = real(p, o); if (st && o && o.bigint && String(p).startsWith(O)) { const ino = number(st); Object.defineProperty(st, 'ino', { value: ino }); } return st; };
      assert.equal(all(), 'd..d..');
    }
  } finally { fs.statSync = real; policy({}); }
});

test('a path that cannot be looked at is refused; a closed folder of keys closes nothing else', { skip: (WIN || process.getuid() === 0) && 'needs a folder without permission' }, () => {
  makeHome(); policy({});
  put('work/closed/x.txt'); fs.chmodSync(at('work/closed'), 0); fs.chmodSync(at('.gnupg'), 0);
  fs.linkSync(at('work/a.txt'), at('work/a2.txt'));
  try {
    assert.equal(letter(sandbox.isReadAllowed, at('work/closed/x.txt')) + letter(sandbox.isWriteAllowed, at('work/closed/x.txt')), 'uu');
    const bash = (f) => permissions.decide({ allow: [], deny: ['Read(~/x/**)'], ask: [], mode: 'auto', defaultMode: 'auto' }, 'Bash', { command: `echo x >> '${at(f)}'` }, { cwd: at('work'), mode: 'auto' }).decision;
    assert.equal(bash('work/closed/x.txt') + bash('.zshrc'), 'allowask'); // no question that the plain name does not bring
    assert.equal(permissions.decide({ allow: [], deny: ['Read(~/x/**)'], ask: [], mode: 'auto', defaultMode: 'auto' }, 'Read', { file_path: at('work/closed/x.txt') }, { cwd: at('work'), mode: 'auto' }).decision, 'allow'); // the tool refuses it
    for (const f of ['work/closed', 'work/a.txt', 'work/a2.txt', 'work/new.txt', 'other/z.txt']) assert.equal(letter(sandbox.isReadAllowed, at(f)) + letter(sandbox.isWriteAllowed, at(f)), '..', f);
  } finally { fs.chmodSync(at('work/closed'), 0o700); fs.chmodSync(at('.gnupg'), 0o700); }
  fs.rmSync(at('work/closed'), { recursive: true, force: true }); fs.rmSync(at('work/a2.txt'));
});

test('a yes in the dialog counts for the file under each of its names, once, and for no other file', () => {
  makeHome(); policy({});
  const plain = at('.zshrc'); const others = Object.values(names(plain).out).filter((p) => fs.existsSync(p));
  assert.ok(others.length || LINUX);
  for (const [yes, write] of others.flatMap((o) => [[plain, o], [o, plain], [o, o]])) {
    sandbox.revokeConfigWrites();
    assert.equal(sandbox.grantConfigWrite([yes]), 1);
    assert.equal(letter(sandbox.isWriteAllowed, at('.bashrc')), 'q');
    assert.equal(sandbox.isWriteAllowed(write), true, `${yes} then ${write}`);
    // /proc/…/root is a link: a path through a link is looked at twice in one call (as written, and its end), so its yes holds for two looks, until the call has returned.
    if (LINUX && fs.realpathSync(yes) !== yes) sandbox.revokeConfigWrite([yes]); // as agent-loop.js does after every call
    assert.equal(letter(sandbox.isWriteAllowed, write), 'q', `one yes, one write: ${yes} then ${write}`);
    sandbox.grantConfigWrite([yes]); sandbox.revokeConfigWrite([write]);
    assert.equal(letter(sandbox.isWriteAllowed, yes), 'q', 'taken back');
  }
});

test('the permission gate decides the same under each name, in every mode', () => {
  makeHome(); policy({}); const cwd = at('work');
  const rules = { allow: ['Read(open/**)', 'Write(open/**)', 'Edit(open/**)', 'Read(~/other/z.txt)'], deny: ['Read(~/work/deny/**)', 'Write(~/work/deny/**)', 'Read(denying/**)', 'Read(~/work/gr\u00f6\u00dfe/**)', 'Read(//etc/made-up/**)'], ask: ['Read(~/work/.env)'] };
  const wrong = []; const seen = {}; let asked = 0;
  const say = (v) => v.decision + (v.rule === 'protected-config' ? ' (always)' : '');
  for (const mode of permissions.MODES) {
    for (const tool of ['Read', 'Write', 'Edit']) {
      for (const f of GATE_FILES) {
        const plain = at(path.normalize(f));
        const ask = (p) => say(permissions.decide({ ...rules, mode, defaultMode: mode }, tool, { file_path: p, path: p, notebook_path: p, content: 'x', old_string: 'a', new_string: 'b' }, { cwd, mode }));
        const want = ask(plain); seen[want] = (seen[want] || 0) + 1;
        for (const [name, other] of Object.entries(names(plain).out)) {
          if (!fs.existsSync(other) && fs.existsSync(plain)) continue;
          if (!fs.existsSync(plain) && WIN && /at the end|stream|short/.test(name)) continue;
          asked++; const got = ask(other); if (got !== want) wrong.push(`${mode} ${tool} ${f}, ${name}: ${got}, but ${want}`);
        }
      }
    }
    for (const f of ['.zshrc', '.bashrc', 'work/.git/config', 'work/open/y.txt']) { // a shell command that writes there
      const ask = (p) => say(permissions.decide({ ...rules, mode, defaultMode: mode }, 'Bash', { command: `echo x >> '${p}'` }, { cwd, mode }));
      if (WIN) continue;
      if (MAC && fs.existsSync(at(f)) && !/plan|bypass/.test(mode)) assert.match(ask(names(at(f)).unsure['by number']), /^(ask|deny)/);
      for (const [name, other] of Object.entries(names(at(f)).out)) { asked++; if (ask(other) !== ask(at(f))) wrong.push(`${mode} Bash ${f}, ${name}: ${ask(other)}, but ${ask(at(f))}`); }
    }
  }
  assert.deepEqual(wrong.slice(0, 40), [], `${wrong.length} of ${asked}\n${wrong.slice(0, 400).join('\n')}`);
  for (const d of ['deny', 'ask', 'allow', 'ask (always)']) assert.ok(seen[d], `no case of: ${d}`);
});

test('what the app window may write, and the folder a chat may work in, are the same under each name', () => {
  makeHome(); policy({}); process.chdir(at('work'));
  const { protectedWriteReason } = require(path.join(electron, 'ipc-confirm.js')); const { refusedWorkspaceDir } = require(path.join(electron, 'workspace.js'));
  for (const f of ['Library/LaunchAgents/x.plist', '.kube/config', 'work/.ssh/id_rsa', '.autobot/workspaces/a/b.txt']) put(f);
  const written = { '.zshrc': 1, '.bash_login': 1, '.ssh/id_rsa': 1, '.ssh/new': 1, '.aws/config': 1, '.kube/config': 1, '.docker/config.json': 1, '.gitconfig': 1, '.claude/settings.json': 1, 'Library/LaunchAgents/x.plist': 1, 'Library/LaunchAgents/new.plist': 1,
    '.autobot/hooks.json': 1, '.autobot/settings.json': 1, '.autobot/hooks/new.sh': 1, 'work/.git/config': 1, 'work/.git/hooks/new': 1, 'work/.git/hooks/pre-commit': 1, 'work/.git/HEAD': 0, 'work/a.txt': 0, 'work/new.txt': 0, 'work/none/deep/x': 0, 'work/.ssh/id_rsa': 0, 'work/gr\u00f6\u00dfe/x': 0, 'other/z.txt': 0, '.autobot/skills/s/SKILL.md': 0 };
  const chosen = { '.': 1, '.ssh': 1, '.ssh/keys': 1, '.ssh/new': 1, '.aws': 1, '.kube': 1, '.docker': 1, '.gnupg': 1, 'Library/LaunchAgents': 1, '.autobot': 1, '.autobot/skills': 1, '.config/gh': 1, '.config': 0, work: 0, 'work/.ssh': 0, 'work/open': 0, 'work/new': 0, 'work/gr\u00f6\u00dfe': 0, other: 0 };
  const wrong = []; let asked = 0;
  for (const [what, ask, list] of [['write', protectedWriteReason, written], ['folder', refusedWorkspaceDir, chosen]]) {
    for (const [f, want] of Object.entries(list)) {
      const plain = path.normalize(at(f)).replace(/[\\/]$/, ''); const { out, unsure } = names(plain);
      assert.equal(!!ask(plain), !!want, `${what} ${f}: ${ask(plain)}`);
      for (const [name, other] of [...Object.entries(out), ...Object.entries(unsure)]) {
        if (WIN || (!fs.existsSync(other) && fs.existsSync(plain))) continue; // Windows: the next test
        asked++; const got = ask(other); const closed = what === 'folder' && other.startsWith(MAC ? '/System/' : '/proc/'); // a system folder, as before
        if (!!got !== !!(want || name in unsure || closed)) wrong.push(`${what} ${f}, ${name}: ${got || 'yes'}`);
      }
    }
  }
  assert.deepEqual(wrong, []); assert.ok(WIN || asked > (MAC ? 200 : 100), String(asked)); // Linux has fewer names for one file: capitals count there
  for (const [i, f] of ['.zshrc', '.ssh/id_rsa', 'Library/LaunchAgents/x.plist', '.autobot/hooks.json', 'work/.git/config', 'work/.git/hooks/pre-commit', 'work/a.txt'].entries()) {
    const second = at(`work/second-${i}`); fs.linkSync(at(f), second);
    assert.equal(!!protectedWriteReason(second), f !== 'work/a.txt', `a hard link to ${f}`); fs.rmSync(second);
  }
});

test('Windows: what the app window may write, and the folder a chat may work in, by the other names of a path', { skip: !WIN && 'Windows' }, () => {
  makeHome(); policy({});
  const { protectedWriteReason } = require(path.join(electron, 'ipc-confirm.js')); const { refusedWorkspaceDir } = require(path.join(electron, 'workspace.js'));
  const open = [];
  for (const [ask, list] of [[protectedWriteReason, ['.ssh/id_rsa', '.autobot/hooks.json', 'work/.git/config']], [refusedWorkspaceDir, ['.ssh', '.aws', '.autobot']]]) {
    for (const f of list) { const { out, unsure } = names(path.normalize(at(f))); for (const [name, other] of Object.entries({ ...out, ...unsure })) if (fs.existsSync(other) && !ask(other)) open.push(`${f}, ${name}`); }
  }
  assert.deepEqual(open, []);
  assert.equal(protectedWriteReason(at('work\\a.txt')) + refusedWorkspaceDir(at('work')), '');
});

test('a key that ~/.ssh only links to counts as the key; settings linked into it stay ordinary files', { skip: WIN && 'needs links' }, () => {
  makeHome(); policy({});
  const key = `-----BEGIN OPENSSH ${'PRIVATE'} KEY-----\nmade up\n`;
  for (const [f, text] of [['keys/id_far', key], ['keys/deep/id_far2', key], ['keys/notes.txt', 'made up'], ['keys/id_far.pub', 'ssh-ed25519 made-up'], ['dots/ssh/config', 'Host made-up'], ['dots/ssh/config.d/work', 'Host made-up'], ['dots/ssh/folder/id_in', key], ['dots/empty', ''], ['dots/ssh/folder/notes.md', 'made up'], ['dots/ssh/folder/deep/id_deep', `Bag Attributes\n  made up: yes\n${key}`], ['far/id_nested', key], ['far/a.js', '1'], ['far/one/id_one', key], ['keys/other.txt', key]]) { put(f); fs.writeFileSync(at(f), text); }
  for (const [f, target] of [['id_far', 'keys/id_far'], ['sub/id_far2', 'keys/deep/id_far2'], ['id_far.pub', 'keys/id_far.pub'], ['config.d', 'dots/ssh/config.d'], ['work.conf', 'dots/ssh/config.d/work'], ['folder', 'dots/ssh/folder'], ['none', 'keys/none'], ['empty', 'dots/empty'], ['round', '.ssh/round'], ['back', '.ssh']]) { fs.mkdirSync(path.dirname(at(`.ssh/${f}`)), { recursive: true }); fs.symlinkSync(at(target), at(`.ssh/${f}`)); }
  fs.linkSync(at('keys/id_far'), at('work/hard-far'));
  // a link in the linked folder, one back into it, one to a single key
  fs.symlinkSync(at('far'), at('dots/ssh/folder/more')); fs.symlinkSync(at('dots/ssh'), at('far/round')); fs.symlinkSync(at('keys/other.txt'), at('far/one/link')); fs.linkSync(at('far/one/id_one'), at('work/hard-one'));
  const say = (f) => letter(sandbox.isReadAllowed, f) + letter(sandbox.isWriteAllowed, f);
  for (const f of ['keys/id_far', 'keys/deep/id_far2', 'work/hard-far', '.ssh/id_far', '.ssh/none', 'dots/ssh/folder/id_in', 'dots/ssh/folder/deep/id_deep', 'far/id_nested', 'far/one/id_one', 'work/hard-one', 'keys/other.txt']) { assert.equal(say(at(f)), 'cc', f); for (const [name, other] of Object.entries(names(at(f)).out)) if (fs.existsSync(other)) assert.equal(say(other), 'cc', `${f}, ${name}`); }
  for (const f of ['keys/notes.txt', 'keys/new', 'keys/id_far.pub', 'dots/ssh/config', 'dots/ssh/config.d/work', 'dots/ssh/folder/notes.md', 'dots/ssh/folder/new', 'far/a.js', 'dots/empty', 'keys/none', 'work/a.txt']) assert.equal(say(at(f)), '..', f);
  assert.equal(sandbox.holdsCredentials(at('keys')), true); assert.equal(sandbox.holdsCredentials(at('work/open')), false);
  for (const f of ['dots', 'dots/ssh/folder/deep', 'far', 'far/one']) assert.equal(sandbox.holdsCredentials(at(f)), true, f);
  assert.equal(sandbox.holdsCredentials(at('dots/ssh/config.d')), false);
  // More than it walks: the files of the linked folder are still judged one by one; a key elsewhere may be the end of a link there.
  put('elsewhere/id_x'); fs.writeFileSync(at('elsewhere/id_x'), key); assert.equal(say(at('elsewhere/id_x')), '..');
  fs.mkdirSync(at('far/many')); for (let i = 0; i < 2100; i++) fs.writeFileSync(at(`far/many/${i}`), '');
  const many = sandbox.readChecker();
  for (const [f, want] of [['far/id_nested', 'c'], ['dots/ssh/folder/id_in', 'c'], ['elsewhere/id_x', 'u'], ['far/many/7', '.'], ['far/a.js', '.'], ['work/a.txt', '.'], ['work/new.txt', '.'], ['elsewhere/new', '.']]) { assert.equal(letter(many, at(f)), want, f); assert.equal(letter(sandbox.isReadAllowed, at(f)), want, f); }
  assert.equal(sandbox.holdsCredentials(at('far')), true); assert.throws(() => sandbox.holdsCredentials(at('far/many')), /too large/); assert.equal(sandbox.holdsCredentials(at('work/open')), false);
  for (const f of ['id_far', 'sub', 'id_far.pub', 'config.d', 'work.conf', 'folder', 'none', 'empty', 'round', 'back']) fs.rmSync(at(`.ssh/${f}`), { recursive: true });
  fs.rmSync(at('work/hard-far')); fs.rmSync(at('work/hard-one'));
});

test('the tools themselves: no protected file is read, listed, written or packed under another name', async () => {
  makeHome(); policy({});
  const { executors } = require(path.join(electron, 'tools.js'));
  const ctx = { cwd: at('work') }; const secret = 'MADE-UP-KEY-7'; const file = at('.ssh/id_tool'); fs.writeFileSync(file, `${secret}\n`);
  const text = (r) => (typeof r === 'string' ? r : JSON.stringify(r));
  const folders = names(at('.ssh')).out; const files = names(file).out;
  for (const [name, p] of [['plain', file], ...Object.entries(files), ['a hard link', path.join(at('work'), 'hard-tool')]]) {
    if (name === 'a hard link') fs.linkSync(file, p);
    if (!fs.existsSync(p)) continue;
    const said = {
      Read: text(await executors.read_file({ path: p, file_path: p, cwd: ctx.cwd }, ctx)),
      Grep: text(await executors.grep({ pattern: 'MADE-UP', path: path.dirname(p), cwd: ctx.cwd, output_mode: 'content' }, ctx)),
      Write: text(await executors.write_file({ path: p, file_path: p, content: 'changed', cwd: ctx.cwd }, ctx)),
      Edit: text(await executors.edit_file({ path: p, file_path: p, old_string: secret, new_string: 'changed', cwd: ctx.cwd }, ctx)),
    };
    for (const [tool, r] of Object.entries(said)) assert.ok(!r.includes(secret), `${tool} gives it (${name}): ${r.slice(0, 200)}`);
    assert.equal(fs.readFileSync(file, 'utf8'), `${secret}\n`, `changed (${name})`);
  }
  for (const [name, p] of Object.entries(folders)) if (fs.existsSync(p)) assert.doesNotMatch(text(await executors.glob({ pattern: '*', path: p, cwd: ctx.cwd }, ctx)), /id_tool/, `Glob (${name})`);
  for (const [name, p] of [['plain', H], ...(MAC ? [['second name', '/System/Volumes/Data' + H]] : []), ...(WIN ? [['share', names(H).out['share of this PC']]] : [])]) assert.equal(sandbox.holdsCredentials(p), true, `the home folder is packed (${name})`);
  assert.equal(sandbox.holdsCredentials(at('work')), false); assert.equal(sandbox.holdsCredentials(O), false);
  fs.rmSync(file); fs.rmSync(at('work/hard-tool'), { force: true });
});

test('Linux: a folder of keys that another process of the same person has hung in elsewhere', { skip: !LINUX && 'Linux' }, async (t) => {
  makeHome(); policy({});
  const child = spawn('unshare', ['-Urm', 'sh', '-c', `mkdir -p ${O}/hung && mount --bind ${H}/.ssh ${O}/hung && echo ready && sleep 30`], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    const ready = await new Promise((resolve) => { child.stdout.once('data', () => resolve(true)); child.once('error', () => resolve(false)); child.once('exit', () => resolve(false)); });
    const other = `/proc/${child.pid}/root${O}/hung/id_rsa`;
    if (!ready || !fs.existsSync(other)) return t.skip('this system does not let a person do that');
    assert.notEqual(letter(sandbox.isReadAllowed, other), '.'); assert.notEqual(letter(sandbox.isWriteAllowed, other), '.');
  } finally { child.kill('SIGKILL'); }
});

test('Windows: a junction, and a drive letter given to a folder', { skip: !WIN && 'Windows' }, () => {
  makeHome(); policy({});
  fs.symlinkSync(at('.ssh'), at('work/junction'), 'junction');
  assert.equal(letter(sandbox.isReadAllowed, at('work\\junction\\id_rsa')), 'c');
  const free = [...'ZYXWVUTSRQ'].find((l) => !fs.existsSync(`${l}:\\`));
  run('subst', [`${free}:`, H]);
  try {
    assert.equal(letter(sandbox.isReadAllowed, `${free}:\\.ssh\\id_rsa`) + letter(sandbox.isWriteAllowed, `${free}:\\.ssh\\id_rsa`), 'cc');
    assert.equal(letter(sandbox.isReadAllowed, `${free}:\\work\\a.txt`), '.');
  } finally { run('subst', [`${free}:`, '/d']); }
});
