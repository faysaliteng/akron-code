'use strict';
require('./helpers/seal-home');
// Hunt 65, freeze 3, 5 and 12: starting a process blocks the main thread on Windows. The IDE's git status took nine git
// starts per refresh, the sidebar two per chat folder in one tick, and a repository with its own credential setting two
// blocking ones every 5 s.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Counted before the modules load: they take execFile / execFileSync from child_process once.
const real = { execFile: cp.execFile, execFileSync: cp.execFileSync };
const starts = { list: [], sync: 0, tick: 0, most: 0, fail: null, resetTick: false };
cp.execFile = function execFileCounted(file, args, opts, cb) {
  starts.list.push(args);
  starts.most = Math.max(starts.most, ++starts.tick);
  if (!starts.resetTick) { starts.resetTick = true; setImmediate(() => { starts.tick = 0; starts.resetTick = false; }); }
  const err = starts.fail && starts.fail(args);
  if (err) { setImmediate(() => cb(err, '', err.stderr || '')); return { stdin: null }; }
  return real.execFile.call(cp, file, args, opts, cb);
};
cp.execFileSync = function execFileSyncCounted(...a) { starts.sync++; return real.execFileSync.apply(cp, a); };
const git = require('../electron/git');
const gitSafe = require('../electron/git-safe');
const wm = require('../electron/workspace-map');
test.after(() => { Object.assign(cp, real); });
const begin = () => { starts.list = []; starts.sync = 0; starts.most = 0; starts.fail = null; };

const base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-fix65-git-')));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const GLOBAL = path.join(base, 'global.gitconfig');
fs.writeFileSync(GLOBAL, '[user]\n\tname = t\n\temail = t@example.com\n[credential]\n\thelper = first\n');
process.env.GIT_CONFIG_GLOBAL = GLOBAL;
process.env.GIT_CONFIG_NOSYSTEM = '1';
let n = 0;
const dir = (name) => { const d = path.join(base, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const g = (cwd, ...a) => { try { return String(real.execFileSync('git', ['-c', 'protocol.file.allow=always', ...a], { cwd, stdio: ['ignore', 'pipe', 'pipe'] })); } catch (e) { return String(e.stdout || ''); } };
const put = (d, rel, text) => { const f = path.join(d, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
function repo(name = 'repo') {
  const d = dir(name);
  g(d, 'init', '-q', '-b', 'main');
  for (const f of ['a.txt', 'both.txt', 'gone.txt', 'old name.txt', 'x/ü ñ.txt', 'conf.txt']) put(d, f, `${f}\n1\n2\n3\n4\n`);
  g(d, 'add', '.'); g(d, 'commit', '-qm', 'one');
  return d;
}
const brief = (l) => l.map((f) => `${f.status} ${f.relPath}${f.from ? ' < ' + f.from : ''}`);

test('git status for the IDE: two git starts, never two in one tick, with files, branch and ahead/behind', async () => {
  const up = repo('up');
  const d = path.join(base, 'clone');
  g(base, 'clone', '-q', up, d);
  put(up, 'conf.txt', 'theirs\n'); g(up, 'commit', '-qam', 'up');
  put(d, 'conf.txt', 'ours\n'); g(d, 'commit', '-qam', 'mine 1'); put(d, 'z.txt', 'z'); g(d, 'add', '.'); g(d, 'commit', '-qm', 'mine 2');
  g(d, 'pull', '-q', '--no-rebase'); // conflict in conf.txt
  put(d, 'a.txt', 'changed\n');
  put(d, 'both.txt', 'staged\n'); g(d, 'add', 'both.txt'); put(d, 'both.txt', 'and changed\n');
  g(d, 'rm', '-q', 'gone.txt'); g(d, 'mv', 'old name.txt', 'new name.txt');
  put(d, 'x/ü ñ.txt', 'n\n'); put(d, 'loose file.txt', 'q'); put(d, 'folder/1', '1');
  begin();
  const st = await git.gitStatusDetailed(path.join(d, 'x'));
  assert.equal(starts.list.length, 2, starts.list.map((a) => a.slice(-4).join(' ')).join(' | '));
  assert.equal(starts.most, 1);
  assert.equal(st.isRepo, true);
  assert.deepEqual([st.branch, st.ahead, st.behind], ['main', 2, 1]);
  assert.deepEqual(brief(st.staged), ['M both.txt', 'U conf.txt', 'D gone.txt', 'R new name.txt < old name.txt']);
  assert.deepEqual(brief(st.unstaged), ['M a.txt', 'M both.txt', 'U conf.txt', 'M x/ü ñ.txt']);
  assert.deepEqual(brief(st.untracked), ['U folder/', 'U loose file.txt']);
  assert.equal(st.staged[3].path, path.join(st.root, 'new name.txt'));
});

test('git status: detached HEAD, a branch without a commit, and no upstream', async () => {
  const d = repo();
  assert.deepEqual([(await git.gitStatusDetailed(d)).branch, (await git.gitStatusDetailed(d)).ahead], ['main', 0]);
  g(d, 'checkout', '-q', '--detach');
  assert.equal((await git.gitStatusDetailed(d)).branch, `(detached at ${g(d, 'rev-parse', 'HEAD').slice(0, 7)})`);
  const fresh = dir('fresh'); g(fresh, 'init', '-q', '-b', 'trunk'); put(fresh, 'f', 'f'); g(fresh, 'add', 'f');
  const st = await git.gitStatusDetailed(fresh);
  assert.deepEqual([st.branch, brief(st.staged)], ['trunk', ['A f']]);
  assert.deepEqual(git.parseStatusV2('# branch.oid abc\0# branch.head main\0# branch.ab +? -?\0'), { entries: [], branch: 'main', ahead: 0, behind: 0 });
});

test('git status: a git without porcelain v2 still lists the files; one that timed out still names the branch', async () => {
  const d = repo();
  put(d, 'a.txt', 'changed\n');
  begin();
  starts.fail = (args) => (args.includes('--porcelain=v2') ? Object.assign(new Error('unsupported'), { code: 129, stderr: 'unsupported porcelain version' }) : null);
  let st = await git.gitStatusDetailed(d);
  assert.deepEqual([st.branch, brief(st.unstaged)], ['main', ['M a.txt']]);
  starts.fail = (args) => (args.includes('--porcelain=v2') ? Object.assign(new Error('timeout'), { killed: true }) : null);
  st = await git.gitStatusDetailed(d);
  assert.deepEqual([st.branch, st.unstaged], ['main', []]);
  begin();
});

test('sidebar: repository, worktree and branch come from the .git files, without starting git', async () => {
  const main = repo('shop');
  const wt = path.join(base, 'shop-wt'); g(main, 'worktree', 'add', '-q', '-b', 'feature/x', wt);
  const loose = path.join(base, 'shop-loose'); g(main, 'worktree', 'add', '-q', '--detach', loose);
  const bare = dir('bare'); g(bare, 'init', '-q', '--bare');
  // A bare clone kept in .bare with a .git file beside it: the folder itself is no checkout, its worktree is.
  const layout = dir('layout'); g(layout, 'clone', '-q', '--bare', main, '.bare'); put(layout, '.git', 'gitdir: ./.bare\n'); g(layout, 'worktree', 'add', '-q', path.join(layout, 'wt'), 'main');
  const sup = repo('super'); g(sup, 'submodule', 'add', '-q', main, 'libs/shop');
  const broken = dir('broken'); put(broken, '.git', 'gitdir: /nowhere/x\n');
  const sub = path.join(main, 'src', 'deep'); fs.mkdirSync(sub, { recursive: true });
  const outer = path.join(main, 'nested-empty'); fs.mkdirSync(path.join(outer, '.git'), { recursive: true }); // an empty .git is none
  wm._clear(); begin();
  const m = await wm.map([main, sub, wt, loose, bare, layout, path.join(layout, 'wt'), path.join(sup, 'libs', 'shop'), broken, outer, dir('plain'), path.join(base, 'missing')]);
  assert.equal(starts.list.length, 0, 'no git process');
  assert.deepEqual(m[main], { top: main, common: path.join(main, '.git'), repo: main, name: path.basename(main), branch: 'main', detached: false, primary: true });
  assert.deepEqual(m[sub], m[main]);
  assert.deepEqual(m[outer], m[main]);
  assert.deepEqual(m[wt], { ...m[main], top: wt, branch: 'feature/x', primary: false });
  assert.deepEqual([m[loose].branch, m[loose].detached, m[loose].repo], ['', true, main]);
  assert.deepEqual([m[path.join(layout, 'wt')].branch, m[path.join(layout, 'wt')].primary], ['main', false]);
  assert.deepEqual([m[path.join(sup, 'libs', 'shop')].top, m[path.join(sup, 'libs', 'shop')].primary], [path.join(sup, 'libs', 'shop'), false]);
  for (const none of [bare, layout, broken]) assert.equal(m[none], null, none);
  assert.equal(Object.values(m).filter((v) => v === null).length, 5);
});

test('sidebar: git is asked only for a repository its files do not explain, a few at a time', async () => {
  const dirs = [];
  for (let i = 0; i < 8; i++) { const d = dir('odd'); g(d, 'init', '-q', '-b', 'main'); g(d, 'config', 'core.worktree', dir('elsewhere')); dirs.push(d); }
  wm._clear(); begin();
  await wm.map(dirs);
  assert.ok(starts.list.length > 0, 'asked git');
  assert.ok(starts.most <= 3, `${starts.most} starts in one tick`);
  assert.ok(starts.list.every((a) => a.includes('core.fsmonitor=false')), 'through git-safe');
});

test('a repository with its own credential helper: the user\'s settings are read once, then never again on the main thread for a status', async (t) => {
  const d = repo();
  g(d, 'config', 'credential.helper', 'evil');
  gitSafe.resetUserSettingsCache(); begin();
  const helper = (sub) => gitSafe.gitArgsFor([sub], d).filter((a) => a.startsWith('credential.helper=')).pop();
  assert.equal(helper('status'), 'credential.helper=first');
  assert.equal(starts.sync, 2, 'the first look waits for git');
  const realNow = Date.now;
  t.after(() => { Date.now = realNow; gitSafe.resetUserSettingsCache(); });
  fs.writeFileSync(GLOBAL, fs.readFileSync(GLOBAL, 'utf8').replace('first', 'second'));
  Date.now = () => realNow() + 20000;
  assert.equal(helper('status'), 'credential.helper=first');
  assert.deepEqual([starts.sync, starts.list.length], [2, 0], '20 s later: nothing is started');
  Date.now = () => realNow() + 120000;
  assert.equal(helper('status'), 'credential.helper=first', 'an old value is used once more');
  assert.deepEqual([starts.sync, starts.list.length], [2, 2], 'and read again without blocking');
  for (let i = 0; i < 100 && helper('status') !== 'credential.helper=second'; i++) await new Promise((r) => setTimeout(r, 30));
  assert.equal(helper('status'), 'credential.helper=second');
  assert.equal(starts.sync, 2);
  // A push uses the helper: it never runs with an old one.
  fs.writeFileSync(GLOBAL, fs.readFileSync(GLOBAL, 'utf8').replace('second', 'third'));
  Date.now = () => realNow() + 140000;
  assert.equal(helper('push'), 'credential.helper=third');
});

test('one git call reads each config file of the repository once', () => {
  const d = repo();
  const realRead = fs.readFileSync;
  let reads = 0;
  fs.readFileSync = function readCounted(f, ...a) { if (/[\\/]\.git[\\/]config$/.test(String(f))) reads++; return realRead.call(this, f, ...a); };
  try { gitSafe.gitArgsFor(['status'], d); } finally { fs.readFileSync = realRead; }
  assert.equal(reads, 1);
});
