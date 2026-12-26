'use strict';
require('./helpers/seal-home');
// Hunt round 22, group "win": Windows-only defects in the Electron main process, tested on any OS by standing in
// for process.platform / Windows path spellings.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

if (!process.env.AUTOBOT_HOME) process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60win-home-'));

function withPlatform(p, fn) {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...desc, value: p });
  try { return fn(); } finally { Object.defineProperty(process, 'platform', desc); }
}
async function withPlatformAsync(p, fn) {
  const desc = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...desc, value: p });
  try { return await fn(); } finally { Object.defineProperty(process, 'platform', desc); }
}
// Windows' JS realpath neither expands 8.3 short names nor resolves a `subst` drive; only the native one does.
// Here a symlink alias plays the short name: the JS realpath is made to leave it alone, the native one resolves it.
function withWindowsLikeRealpath(fn, { native = true } = {}) {
  const orig = fs.realpathSync;
  const stub = (p) => path.resolve(String(p));
  stub.native = native ? orig.native : stub;
  fs.realpathSync = stub;
  const done = () => { fs.realpathSync = orig; };
  try {
    const r = fn();
    if (r && typeof r.then === 'function') return r.finally(done);
    done();
    return r;
  } catch (e) { done(); throw e; }
}
function git(cwd, ...args) { return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }); }
function makeRepo() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60win-')));
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 'nobody');
  git(repo, 'config', 'user.name', 'T');
  git(repo, 'config', 'core.autocrlf', 'false');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'committed\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'one');
  return { base, repo };
}

// ---- permissions: deny rules written for Windows ----------------------------------------------------------
test('matchGlob: a spec with backslashes (or `~/` expanded onto C:\\Users\\me) matches the Windows path', () => {
  const { matchGlob } = require('../electron/permissions');
  assert.strictEqual(matchGlob('C:\\Users\\me/secret/**', 'C:\\Users\\me\\secret\\key.pem', true), true);
  assert.strictEqual(matchGlob('C:\\secret\\**', 'c:\\secret\\a\\b.txt', true), true);
  assert.strictEqual(matchGlob('C:\\secret\\key.pem', 'C:\\secret\\key.pem', true), true);
  assert.strictEqual(matchGlob('C:\\secret\\**', 'C:\\public\\a.txt', true), false);
  // POSIX specs are unchanged
  assert.strictEqual(matchGlob('/etc/**', '/etc/hosts', false), true);
  assert.strictEqual(matchGlob('src/*.js', '/p/src/a.js', false), true);
});

test('ruleMatches: a `~\\…` deny spec means the home folder on Windows', () => {
  const { ruleMatches } = require('../electron/permissions');
  const target = path.join(os.homedir(), 'secret', 'a.txt');
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60win-cwd-'));
  withPlatform('win32', () => {
    assert.strictEqual(ruleMatches('Write(~\\secret\\**)', 'Write', { file_path: target }, cwd), true);
    assert.strictEqual(ruleMatches('Write(~/secret/**)', 'Write', { file_path: target }, cwd), true);
  });
});

// ---- shell.js: KillShell ends the whole tree on Windows ---------------------------------------------------
test('ShellManager.kill on Windows runs taskkill /T before ending the shell (its children kept running)', () => {
  const cp = require('child_process');
  const { ShellManager } = require('../electron/shell');
  const m = new ShellManager();
  const calls = [];
  let killed = 0;
  const fakeProc = { pid: 4242, kill: () => { killed++; } };
  m.shells.set('shX', { proc: fakeProc, buffer: '', listeners: [], cwd: '/', exited: false });
  const origExecFile = cp.execFile;
  cp.execFile = (file, args, opts, cb) => { calls.push([file, args]); if (typeof cb === 'function') cb(null, '', ''); return { on() {} }; };
  try {
    withPlatform('win32', () => { assert.strictEqual(m.kill('shX'), true); });
  } finally { cp.execFile = origExecFile; }
  assert.deepStrictEqual(calls[0], ['taskkill', ['/PID', '4242', '/T', '/F']]);
  assert.strictEqual(killed, 1, 'the shell itself is ended after taskkill answers');
  assert.strictEqual(m.shells.has('shX'), false);
});

// ---- tools.js Glob: `~/…` patterns on Windows -------------------------------------------------------------
test('Glob with a `~/…` pattern finds files when the home path comes back with backslashes (Windows)', async () => {
  const paths = require('../electron/paths');
  const realExpand = paths.expandPath;
  // Windows: path.join gives C:\Users\me\proj\*.txt. Keep the leading `/` so the stand-in still reads as absolute here.
  paths.expandPath = (p) => {
    const r = realExpand(p);
    return typeof p === 'string' && /^~[\\/]/.test(p.trim()) && typeof r === 'string' ? r[0] + r.slice(1).replace(/\//g, '\\') : r;
  };
  delete require.cache[require.resolve('../electron/tools')];
  let tools;
  try { tools = require('../electron/tools'); } finally { paths.expandPath = realExpand; }
  const proj = path.join(os.homedir(), 'h60win-glob');
  fs.mkdirSync(proj, { recursive: true });
  fs.writeFileSync(path.join(proj, 'one.txt'), 'x');
  const out = await tools.executors.glob({ pattern: '~/h60win-glob/*.txt', cwd: proj });
  assert.match(String(out), /one\.txt/);
});

// ---- worktree-safety: Delete / Sleep of a worktree reached through a short name --------------------------
test('checkWorktree: the folder asked about is the top folder even when only the native realpath resolves it', async () => {
  const { base, repo } = makeRepo();
  const wt = path.join(base, 'akron-wt-long-name');
  git(repo, 'worktree', 'add', '-q', '-b', 'wt-branch', wt);
  const alias = path.join(base, 'AKRON-~1');
  fs.symlinkSync(wt, alias);
  delete require.cache[require.resolve('../electron/worktree-safety')];
  const ws = require('../electron/worktree-safety');
  const c = await withWindowsLikeRealpath(() => ws.checkWorktree(alias));
  assert.strictEqual(c.ok, true, JSON.stringify(c));
  assert.strictEqual(c.isTop, true);
  assert.strictEqual(c.primary, false);
});

// ---- git.js: files of a repository reached through a short name / subst drive ----------------------------
test('fileAtHead: an absolute path through an alias of the repository is inside it (native realpath)', async () => {
  const { base, repo } = makeRepo();
  const alias = path.join(base, 'REPO~1');
  fs.symlinkSync(repo, alias);
  const g = require('../electron/git');
  const r = await withWindowsLikeRealpath(() => g.fileAtHead(repo, path.join(alias, 'a.txt')));
  assert.strictEqual(r.existsAtHead, true, JSON.stringify(r));
  assert.strictEqual(r.content, 'committed\n');
});

// ---- checkpoints: a rewind never writes HEAD's bytes over uncommitted edits -------------------------------
test('captureWorkspaceState: a folder git places elsewhere (short name) still records its dirty files', () => {
  const { base, repo } = makeRepo();
  fs.writeFileSync(path.join(repo, 'a.txt'), 'uncommitted edit\n');
  const alias = path.join(base, 'REPO~2');
  fs.symlinkSync(repo, alias);
  const cps = require('../electron/checkpoints');
  const st = withWindowsLikeRealpath(() => cps.captureWorkspaceState(alias));
  const dirtyFile = path.join(alias, 'a.txt');
  assert.ok(st.dirty.has(dirtyFile), `dirty: ${[...st.dirty].join(', ')}`);
  assert.ok(st.preBytes.has(dirtyFile));
  assert.strictEqual(String(st.preBytes.get(dirtyFile)), 'uncommitted edit\n');
});

test('captureWorkspaceState: when the folder cannot be placed under git\'s top folder, no blob is trusted', () => {
  const { base, repo } = makeRepo();
  fs.writeFileSync(path.join(repo, 'a.txt'), 'uncommitted edit\n');
  const alias = path.join(base, 'REPO~3');
  fs.symlinkSync(repo, alias);
  const cps = require('../electron/checkpoints');
  const st = withWindowsLikeRealpath(() => cps.captureWorkspaceState(alias), { native: false });
  assert.strictEqual(st.gitFailed, true);
  assert.strictEqual(st.blobs.size, 0, 'a clean-looking blob would put HEAD back over the edit');
});

// ---- ipc-runtimes: the shared bin folder on Windows -------------------------------------------------------
test('syncBundledBinsToDir (Windows): a .cmd launcher is never copied, a stale copy goes, an .exe is copied once', () => {
  const { syncBundledBinsToDir } = require('../electron/ipc/ipc-runtimes');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60win-bins-'));
  const binDir = path.join(tmp, 'bin');
  const rt = path.join(tmp, 'runtimes', 'gemini', 'bin');
  fs.mkdirSync(rt, { recursive: true });
  fs.mkdirSync(binDir, { recursive: true });
  const cmd = path.join(rt, 'gemini.cmd');
  fs.writeFileSync(cmd, '@echo off\r\nnode "%~dp0..\\bundle\\gemini.js" %*\r\n');
  fs.copyFileSync(cmd, path.join(binDir, 'gemini.cmd')); // what an older build left there
  const exe = path.join(tmp, 'runtimes', 'claude.exe');
  fs.writeFileSync(exe, 'MZ-fake');
  let copies = 0;
  const origCopy = fs.copyFileSync;
  fs.copyFileSync = (...a) => { copies++; return origCopy(...a); };
  try {
    withPlatform('win32', () => {
      const r1 = syncBundledBinsToDir({ binDir, links: [{ name: 'gemini', target: cmd }, { name: 'claude', target: exe }] });
      assert.ok(!fs.existsSync(path.join(binDir, 'gemini.cmd')), 'the broken %~dp0 copy is removed');
      assert.ok(fs.existsSync(path.join(binDir, 'claude.exe')));
      assert.deepStrictEqual(r1.linked.map((x) => x.name), ['claude.exe']);
      const t = fs.statSync(exe);
      fs.utimesSync(path.join(binDir, 'claude.exe'), t.atime, t.mtime);
      const before = copies;
      syncBundledBinsToDir({ binDir, links: [{ name: 'gemini', target: cmd }, { name: 'claude', target: exe }] });
      assert.strictEqual(copies, before, 'an unchanged binary is not copied again');
      fs.writeFileSync(exe, 'MZ-fake-v2');
      syncBundledBinsToDir({ binDir, links: [{ name: 'claude', target: exe }] });
      assert.strictEqual(String(fs.readFileSync(path.join(binDir, 'claude.exe'))), 'MZ-fake-v2');
    });
  } finally { fs.copyFileSync = origCopy; }
  // a user's own .cmd of another name in the folder is left alone
  fs.writeFileSync(path.join(binDir, 'gemini.cmd'), '@echo off\r\necho mine\r\n');
  withPlatform('win32', () => syncBundledBinsToDir({ binDir, links: [{ name: 'gemini', target: cmd }] }));
  assert.ok(fs.existsSync(path.join(binDir, 'gemini.cmd')));
});

// ---- permissions: PowerShell's null device, home dotfiles behind a redirect ------------------------------
test('decide (Windows): `2>$null` / `> NUL` are the null device, not a run-time redirect target', () => {
  const p = require('../electron/permissions');
  const perms = { allow: ['Bash(git status:*)'], deny: ['Write(~/.ssh/**)'], ask: [] };
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h60win-null-'));
  for (const command of ['git status 2>$null', 'git status 2> $NULL', 'git status > NUL']) {
    const v = p.decide(perms, 'Bash', { command }, { cwd, mode: 'auto', platform: 'win32' });
    assert.strictEqual(v.decision, 'allow', `${command}: ${JSON.stringify(v)}`);
    assert.strictEqual(v.rule, 'Bash(git status:*)');
  }
  // elsewhere `$null` is an ordinary (unset) variable and still asks; `$nullx` is never the null device
  assert.strictEqual(p.decide(perms, 'Bash', { command: 'git status 2>$null' }, { cwd, mode: 'auto', platform: 'darwin' }).decision, 'ask');
  assert.strictEqual(p.decide(perms, 'Bash', { command: 'git status > $nullx' }, { cwd, mode: 'auto', platform: 'win32' }).decision, 'ask');
});

test('decide (Windows paths): an allowed command that appends to a home dotfile asks, as on macOS', () => {
  const p = require('../electron/permissions');
  const perms = { allow: ['Bash(echo:*)'], deny: [], ask: [] };
  const keys = ['resolve', 'join', 'relative', 'isAbsolute', 'dirname', 'basename', 'parse', 'normalize', 'sep'];
  const save = {};
  for (const k of keys) save[k] = path[k];
  const home = os.homedir;
  const tmp = os.tmpdir;
  let dot;
  let plain;
  try {
    for (const k of keys) path[k] = path.win32[k];
    os.homedir = () => 'C:\\Users\\me';
    os.tmpdir = () => 'C:\\Temp';
    dot = p.decide(perms, 'Bash', { command: 'echo x >> .h60-notes' }, { cwd: 'C:\\Users\\me', mode: 'auto', platform: 'win32' });
    plain = p.decide(perms, 'Bash', { command: 'echo x >> notes.txt' }, { cwd: 'C:\\Users\\me', mode: 'auto', platform: 'win32' });
  } finally {
    for (const k of keys) path[k] = save[k];
    os.homedir = home;
    os.tmpdir = tmp;
  }
  assert.strictEqual(dot.decision, 'ask', JSON.stringify(dot));
  assert.strictEqual(dot.rule, 'redirect');
  assert.strictEqual(plain.decision, 'allow', JSON.stringify(plain));
});
