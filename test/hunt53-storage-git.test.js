'use strict';
require('./helpers/seal-home');
// Hunt 53 (storage + git): durable background checkpoints, renames in Source Control, detached HEAD and
// unborn branches, unified-diff hunk placement and headers, created files ending with a newline, and
// checkpoint backup names on very deep paths. Temp folders only; every repository is created here.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));
function mkRepo(opts = {}) {
  const d = tmp('h53-git-');
  const g = (...a) => execFileSync('git', a, { cwd: d, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
  g('init', '-q', '-b', 'main', '.');
  g('config', 'user.email', 'test@example.com');
  g('config', 'user.name', 'Test');
  g('config', 'commit.gpgsign', 'false');
  if (!opts.unborn) {
    fs.writeFileSync(path.join(d, 'a.txt'), 'one\ntwo\n');
    g('add', '.');
    g('commit', '-q', '-m', 'init');
  }
  return { d, g };
}

// ---------------------------------------------------------------- 1. session-db: durable background checkpoint

test('1. autoCheckpoint fsyncs the new file before the rename and empties the WAL only after it', async () => {
  const dir = tmp('h53-db-');
  const dbPath = path.join(dir, 'akron.db');
  const sdb = require('../electron/session-db');
  const events = [];
  const realOpen = fs.promises.open;
  const realRename = fs.renameSync;
  const realWriteFileSync = fs.writeFileSync;
  const realPromisesWriteFile = fs.promises.writeFile;
  try {
    await sdb.upsertConversation({ id: 'a', title: 'A', ts: 1, updatedAt: 1, messages: [{ role: 'user', content: 'hi' }] }, { dbPath });
    const inst = sdb._instanceFor(dbPath);
    assert.ok(inst && inst.walFrames >= 1, 'the change is in the WAL first');
    fs.promises.open = async (...a) => {
      const fh = await realOpen(...a);
      if (String(a[0]).startsWith(dbPath + '.tmp.')) {
        const sync = fh.sync.bind(fh);
        fh.sync = async () => { events.push('fsync:file'); return sync(); };
      }
      return fh;
    };
    fs.promises.writeFile = async (...a) => { if (String(a[0]).startsWith(dbPath + '.tmp.')) events.push('plain-writeFile'); return realPromisesWriteFile(...a); };
    fs.renameSync = (a, b) => { if (b === dbPath) events.push('rename'); return realRename(a, b); };
    fs.writeFileSync = (f, data, ...rest) => { if (f === sdb.walPathFor(dbPath) && data === '') events.push('wal-empty'); return realWriteFileSync(f, data, ...rest); };
    if (inst.db.rust) { // Rust writes and syncs the file itself, unseen by Node: here its answer counts (docs/RUST-PORT.md, section 6)
      const snapshot = inst.db.snapshot.bind(inst.db);
      inst.db.snapshot = () => { const s = snapshot(); const writeTo = s.writeTo.bind(s); s.writeTo = async (f) => { const r = await writeTo(f); events.push('fsync:file'); return r; }; return s; };
    }
    inst.lastCheckpointAt = 0;
    assert.strictEqual(sdb._autoCheckpoint(inst), true, 'started');
    for (let i = 0; i < 300 && inst.checkpointing; i++) await sleep(10);
    assert.strictEqual(inst.checkpointing, false, 'finished');
    assert.ok(!events.includes('plain-writeFile'), 'no plain writeFile for the database: ' + events.join(','));
    assert.deepStrictEqual(events, ['fsync:file', 'rename', 'wal-empty'], 'fsync, then rename, then the WAL is emptied');
    assert.strictEqual(inst.walFrames, 0);
    assert.strictEqual(fs.readFileSync(sdb.walPathFor(dbPath), 'utf8'), '');
    sdb.closeSessionDb(dbPath);
    assert.deepStrictEqual((await sdb.listConversations({ dbPath })).map((r) => r.id), ['a'], 'the chat is in the database file');
  } finally {
    fs.promises.open = realOpen;
    fs.promises.writeFile = realPromisesWriteFile;
    fs.renameSync = realRename;
    fs.writeFileSync = realWriteFileSync;
    try { sdb.closeSessionDb(dbPath); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('1b. a non-numeric updatedAt is stored as a real time stamp, never NULL', async () => {
  const dir = tmp('h53-db2-');
  const dbPath = path.join(dir, 'akron.db');
  const sdb = require('../electron/session-db');
  try {
    const before = Date.now();
    await sdb.upsertConversation({ id: 'n', title: 'N', ts: 'soon', updatedAt: 'not-a-number', messages: [] }, { dbPath });
    const [row] = await sdb.listConversations({ dbPath });
    assert.ok(Number.isFinite(row.updated_at) && row.updated_at >= before, `updated_at=${row.updated_at}`);
    assert.ok(Number.isFinite(row.created_at) && row.created_at >= before, `created_at=${row.created_at}`);
  } finally {
    try { sdb.closeSessionDb(dbPath); } catch (_) {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- 2 + 9. git: renames

test('2. gitStatusDetailed lists a staged rename under its new path (old path as `from`); unstage resets both ends', async () => {
  const git = require('../electron/git');
  const { d, g } = mkRepo();
  try {
    g('mv', 'a.txt', 'b.txt');
    const st = await git.gitStatusDetailed(d);
    assert.deepStrictEqual(st.staged.map((f) => [f.relPath, f.status, f.from]), [['b.txt', 'R', 'a.txt']]);
    assert.strictEqual(st.staged[0].path, path.join(d, 'b.txt'));
    assert.ok(!st.staged.some((f) => f.relPath === 'a.txt') && !st.unstaged.some((f) => f.relPath === 'a.txt'), 'no ghost of the old path');
    const un = await git.unstageFiles(d, ['b.txt']);
    assert.ok(un.ok, un.error);
    assert.deepStrictEqual(un.status.staged, [], 'nothing left staged (the old path is not left as a staged delete)');
    assert.deepStrictEqual(un.status.untracked.map((f) => f.relPath), ['b.txt']);
    assert.deepStrictEqual(un.status.unstaged.map((f) => [f.relPath, f.status]), [['a.txt', 'D']]);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('9. gitChangedPaths (sync + async) consume a rename\'s old path in either column; no bogus path', async () => {
  const git = require('../electron/git');
  const { d, g } = mkRepo();
  try {
    g('mv', 'a.txt', 'b.txt');
    fs.writeFileSync(path.join(d, 'c.txt'), 'c\n');
    const sync = git.gitChangedPaths(d);
    assert.deepStrictEqual(sync.changed.sort(), [path.join(d, 'a.txt'), path.join(d, 'b.txt'), path.join(d, 'c.txt')]);
    const asyncReal = await git.gitChangedPathsAsync(d);
    assert.deepStrictEqual(asyncReal.changed.sort(), sync.changed.sort());
    // A rename in the WORKTREE column (" R new\0old\0"): the old code tested only the index column.
    const exec = async (args) => (args[0] === 'rev-parse' ? d + '\n' : ' R new.txt\0old.txt\0 M other.txt\0');
    const r = await git.gitChangedPathsAsync(d, { exec });
    assert.deepStrictEqual(r.changed, [path.join(d, 'new.txt'), path.join(d, 'old.txt'), path.join(d, 'other.txt')]);
    assert.ok(!r.changed.some((p) => p.endsWith(path.sep + '.txt')), 'no ".txt" path cut from the old-path token');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 3 + 4. git: detached HEAD, unborn branch, odd names

test('3. listBranches on a detached HEAD: real branches only, `|` in a name kept, detached + sha reported', async () => {
  const git = require('../electron/git');
  const { d, g } = mkRepo();
  try {
    g('branch', 'we|ird');
    let r = await git.listBranches(d);
    assert.deepStrictEqual(r.branches.map((b) => b.name).sort(), ['main', 'we|ird']);
    assert.strictEqual(r.current, 'main');
    assert.strictEqual(r.detached, undefined);
    g('checkout', '-q', '--detach');
    r = await git.listBranches(d);
    assert.deepStrictEqual(r.branches.map((b) => b.name).sort(), ['main', 'we|ird'], 'no "(HEAD detached at …)" entry');
    assert.ok(r.branches.every((b) => !b.current && !b.name.startsWith('(')));
    assert.strictEqual(r.current, '');
    assert.strictEqual(r.detached, true);
    assert.match(r.sha, /^[0-9a-f]{7,}$/);
    const co = await git.checkoutBranch(d, 'we|ird');
    assert.ok(co.ok, co.error);
    assert.strictEqual(co.current, 'we|ird');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('4. gitInfo: "(detached at <sha>)" when detached, the unborn branch name on a repository with no commits', async () => {
  const git = require('../electron/git');
  const { d, g } = mkRepo();
  const u = mkRepo({ unborn: true });
  try {
    let info = await git.gitInfo(d);
    assert.strictEqual(info.branch, 'main');
    assert.strictEqual(info.detached, false);
    assert.strictEqual(info.unborn, false);
    g('checkout', '-q', '--detach');
    info = await git.gitInfo(d);
    assert.match(info.branch, /^\(detached at [0-9a-f]{7,}\)$/, info.branch);
    assert.notStrictEqual(info.branch, 'HEAD');
    assert.strictEqual(info.detached, true);
    const st = await git.gitStatusDetailed(d);
    assert.strictEqual(st.branch, info.branch);
    const unborn = await git.gitInfo(u.d);
    assert.strictEqual(unborn.isRepo, true);
    assert.strictEqual(unborn.branch, 'main', 'not "(detached)"');
    assert.strictEqual(unborn.unborn, true);
    assert.strictEqual(unborn.detached, false);
  } finally { fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(u.d, { recursive: true, force: true }); }
});

test('note. removeWorktree resolves a relative path against the repository root for hooks and git alike', async () => {
  const git = require('../electron/git');
  const { d } = mkRepo();
  const other = tmp('h53-cwd-');
  const cwd0 = process.cwd();
  try {
    const added = await git.addWorktree(d, 'feat-x', 'wts/x', { skipScripts: true });
    assert.ok(added.ok, added.error);
    assert.strictEqual(added.path, path.join(d, 'wts', 'x'));
    process.chdir(other); // a process cwd that is NOT the repository: the old code resolved hooks here
    const rm = await git.removeWorktree(d, 'wts/x');
    assert.ok(rm.ok, rm.error);
    assert.ok(!fs.existsSync(path.join(d, 'wts', 'x')));
    assert.ok(!fs.existsSync(path.join(other, 'wts')));
  } finally { process.chdir(cwd0); fs.rmSync(d, { recursive: true, force: true }); fs.rmSync(other, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 5, 6, 7. apply-patch

test('5. a zero-context unified hunk lands at its stated line; repeated context goes to the stated copy', () => {
  const ap = require('../electron/apply-patch');
  const d = tmp('h53-patch-');
  try {
    fs.writeFileSync(path.join(d, 'f.txt'), '1\n2\n3\n4\n');
    let r = ap.applyPatchToWorkspace({ patch: '--- a/f.txt\n+++ b/f.txt\n@@ -3,0 +4,1 @@\n+NEW\n', cwd: d });
    assert.ok(r.ok, r.error);
    assert.strictEqual(fs.readFileSync(path.join(d, 'f.txt'), 'utf8'), '1\n2\n3\nNEW\n4\n');
    // Two zero-context hunks: the second is placed with the first's added lines accounted for.
    fs.writeFileSync(path.join(d, 'g.txt'), '1\n2\n3\n4\n');
    r = ap.applyPatchToWorkspace({ patch: '--- a/g.txt\n+++ b/g.txt\n@@ -1,0 +2,1 @@\n+A\n@@ -3,0 +5,1 @@\n+B\n', cwd: d });
    assert.ok(r.ok, r.error);
    assert.strictEqual(fs.readFileSync(path.join(d, 'g.txt'), 'utf8'), '1\nA\n2\n3\nB\n4\n');
    // Insert at the very top (`-0,0`).
    fs.writeFileSync(path.join(d, 't.txt'), 'x\n');
    r = ap.applyPatchToWorkspace({ patch: '--- a/t.txt\n+++ b/t.txt\n@@ -0,0 +1,1 @@\n+TOP\n', cwd: d });
    assert.ok(r.ok, r.error);
    assert.strictEqual(fs.readFileSync(path.join(d, 't.txt'), 'utf8'), 'TOP\nx\n');
    // Context that repeats: the hunk says lines 3-4, so the SECOND "x/y" pair changes, not the first.
    fs.writeFileSync(path.join(d, 'r.txt'), 'x\ny\nx\ny\n');
    r = ap.applyPatchToWorkspace({ patch: '--- a/r.txt\n+++ b/r.txt\n@@ -3,2 +3,2 @@\n x\n-y\n+Z\n', cwd: d });
    assert.ok(r.ok, r.error);
    assert.strictEqual(fs.readFileSync(path.join(d, 'r.txt'), 'utf8'), 'x\ny\nx\nZ\n');
    // A stated line that is off by a little (an earlier edit shifted the file) still applies by a nearby match.
    fs.writeFileSync(path.join(d, 's.txt'), 'pad\n1\n2\n3\n');
    r = ap.applyPatchToWorkspace({ patch: '--- a/s.txt\n+++ b/s.txt\n@@ -2,1 +2,1 @@\n-2\n+TWO\n', cwd: d });
    assert.ok(r.ok, r.error);
    assert.strictEqual(fs.readFileSync(path.join(d, 's.txt'), 'utf8'), 'pad\n1\nTWO\n3\n');
    // A stated line that is far off falls back to the search (never a silent misplacement into wrong text).
    fs.writeFileSync(path.join(d, 'w.txt'), Array.from({ length: 30 }, (_, i) => 'l' + i).join('\n') + '\nTARGET\n');
    r = ap.applyPatchToWorkspace({ patch: '--- a/w.txt\n+++ b/w.txt\n@@ -2,1 +2,1 @@\n-TARGET\n+HIT\n', cwd: d });
    assert.ok(r.ok, r.error);
    assert.ok(fs.readFileSync(path.join(d, 'w.txt'), 'utf8').endsWith('l29\nHIT\n'));
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('6. `--- a/f.txt<TAB>timestamp` headers name f.txt: no tab, no time stamp, no bogus rename', () => {
  const ap = require('../electron/apply-patch');
  const p = ap.parsePatch('--- a/f.txt\t2020-01-01 10:00:00.000000000 +0000\n+++ b/f.txt\t2020-01-02 10:00:00.000000000 +0000\n@@ -1,1 +1,1 @@\n-a\n+b\n');
  assert.ok(p.ok);
  assert.strictEqual(p.hunks[0].path, 'f.txt');
  assert.strictEqual(p.hunks[0].moveTo, null);
  const add = ap.parsePatch('--- /dev/null\t1970-01-01 00:00:00.000000000 +0000\n+++ b/new.txt\t2020-01-02 10:00:00.000000000 +0000\n@@ -0,0 +1,1 @@\n+hello\n');
  assert.strictEqual(add.hunks[0].type, 'add');
  assert.strictEqual(add.hunks[0].path, 'new.txt');
  const d = tmp('h53-patch6-');
  try {
    fs.writeFileSync(path.join(d, 'f.txt'), 'a\n');
    const r = ap.applyPatchToWorkspace({ patch: '--- a/f.txt\t2020-01-01 10:00:00 +0000\n+++ b/f.txt\t2020-01-02 10:00:00 +0000\n@@ -1,1 +1,1 @@\n-a\n+b\n', cwd: d });
    assert.ok(r.ok, r.error);
    assert.strictEqual(fs.readFileSync(path.join(d, 'f.txt'), 'utf8'), 'b\n');
    assert.deepStrictEqual(fs.readdirSync(d), ['f.txt'], 'no file named with a tab and a date');
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test('7. a created file ends with a newline unless the patch says "\\ No newline at end of file"', () => {
  const ap = require('../electron/apply-patch');
  const v4a = ap.parsePatch('*** Begin Patch\n*** Add File: n.txt\n+a\n+b\n*** End Patch');
  assert.strictEqual(v4a.hunks[0].content, 'a\nb\n');
  const v4aNoEol = ap.parsePatch('*** Begin Patch\n*** Add File: n.txt\n+a\n+b\n\\ No newline at end of file\n*** End Patch');
  assert.strictEqual(v4aNoEol.hunks[0].content, 'a\nb');
  const uni = ap.parsePatch('--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n');
  assert.strictEqual(uni.hunks[0].content, 'a\nb\n');
  const uniNoEol = ap.parsePatch('--- /dev/null\n+++ b/n.txt\n@@ -0,0 +1,2 @@\n+a\n+b\n\\ No newline at end of file\n');
  assert.strictEqual(uniNoEol.hunks[0].content, 'a\nb');
  const empty = ap.parsePatch('*** Begin Patch\n*** Add File: e.txt\n*** End Patch');
  assert.strictEqual(empty.hunks[0].content, '');
  const d = tmp('h53-patch7-');
  try {
    const r = ap.applyPatchToWorkspace({ patch: '*** Begin Patch\n*** Add File: n.txt\n+a\n+b\n*** End Patch', cwd: d });
    assert.ok(r.ok, r.error);
    assert.strictEqual(fs.readFileSync(path.join(d, 'n.txt'), 'utf8'), 'a\nb\n');
    assert.match(String(r.summaries[0]), /\+2\b/, 'two lines added, the newline is not a line: ' + r.summaries[0]);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

// ---------------------------------------------------------------- 8. checkpoints: deep paths

test('8. a backup of a very deep path gets a short hashed name; snapshot + rewind still restore the bytes', () => {
  const cp = require('../electron/checkpoints');
  assert.strictEqual(cp.backupName(0, '/short/file.txt'), '0-short__file.txt');
  const root = tmp('h53-deep-');
  let deep = root;
  for (let i = 0; i < 3; i++) deep = path.join(deep, 'd' + String(i).repeat(100)); // 3 levels: inside the snapshot walk's depth, over 255 bytes in all
  fs.mkdirSync(deep, { recursive: true });
  const file = path.join(deep, 'target-file.txt');
  assert.ok(Buffer.byteLength(file) > 255, 'the path alone is over the file-name limit');
  const name = cp.backupName(3, file);
  assert.ok(Buffer.byteLength(name, 'utf8') <= 200, name);
  assert.match(name, /^3-[0-9a-f]{16}-target-file\.txt$/);
  assert.notStrictEqual(cp.backupName(3, file + '2'), name, 'a different path hashes differently');
  const conv = 'h53-deep-' + process.pid;
  try {
    fs.writeFileSync(file, 'original\n');
    const rec = cp.snapshotFile(conv, 1, file);
    assert.ok(rec && rec.existed === true && rec.backup, 'the copy succeeded: ' + JSON.stringify(rec));
    assert.strictEqual(rec.path, file, 'the record keeps the full path');
    assert.ok(Buffer.byteLength(path.basename(rec.backup), 'utf8') <= 200);
    const [first] = cp.listCheckpoints(conv);
    assert.ok(fs.existsSync(path.join(first.dir, rec.backup)));
    fs.writeFileSync(file, 'changed\n');
    const res = cp.restore(conv, first.id);
    assert.deepStrictEqual(res.errors, []);
    assert.deepStrictEqual(res.restored, [file]);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'original\n');
    // The Bash-turn path (old bytes come from git for a clean tracked file): the workspace snapshot used to throw
    // from writeFileSync on the over-long backup name.
    fs.writeFileSync(file, 'before bash\n');
    const g = (...a) => execFileSync('git', a, { cwd: root, stdio: ['ignore', 'pipe', 'ignore'], encoding: 'utf8' });
    g('init', '-q', '-b', 'main', '.'); g('config', 'user.email', 'test@example.com'); g('config', 'user.name', 'Test'); g('config', 'commit.gpgsign', 'false');
    g('add', '.'); g('commit', '-q', '-m', 'init');
    const before = cp.captureWorkspaceState(root);
    fs.writeFileSync(file, 'after bash\n');
    const changed = cp.snapshotWorkspaceChanges(conv, 2, root, before);
    const r2 = changed.find((f) => f.path === file);
    assert.ok(r2 && r2.existed === true && r2.backup, JSON.stringify(changed));
    const second = cp.listCheckpoints(conv).find((c) => String(c.turn) === '2');
    assert.strictEqual(fs.readFileSync(path.join(second.dir, r2.backup), 'utf8'), 'before bash\n');
  } finally {
    try { cp.removeConversation(conv); } catch (_) {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});
