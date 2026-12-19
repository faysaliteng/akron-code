'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Hunt 43: checkpoint / rewind data-loss fixes.
//  1. a failed backup copy (or a stat error other than ENOENT) is 'unknown', never existed:false (rewind deleted the file)
//  3. autobot:rewind passes skipped files and reasons on, with `partial`
//  4. rewind never overwrites a file changed after the agent's last write ('changed since')
//  5. a chat deleted for good takes its checkpoints and chat-archive file along (trash does not); restored files keep their mode
//  6. chat-archive de-duplicates messages without an id and counts every message
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ck = require('../electron/checkpoints');
const editGuard = require('../electron/ide/edit-guard');

const made = [];
function tmp(tag) { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `akron-h43-${tag}-`))); made.push(d); return d; }
let n = 0;
const cid = () => `h43-${process.pid}-${++n}`;
test.after(() => {
  for (const d of made) {
    try { fs.chmodSync(d, 0o700); } catch (_) {}
    try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
  }
});
const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
const posix = process.platform !== 'win32';

// ---- 1. snapshotFile: only ENOENT means "did not exist" ------------------------------------------------------

test('1a a file whose backup copy fails is recorded unknown and survives rewind', { skip: !posix || isRoot }, () => {
  const d = tmp('copyfail');
  const f = path.join(d, 'secret.txt');
  fs.writeFileSync(f, 'precious');
  fs.chmodSync(f, 0o000); // stat works, the copy fails with EACCES
  const conv = cid();
  const rec = ck.snapshotFile(conv, 't1', f);
  fs.chmodSync(f, 0o600);
  assert.equal(rec.state, 'unknown');
  assert.equal(rec.existed, null);
  const r = ck.restore(conv, 't1');
  assert.equal(fs.existsSync(f), true, 'the user\'s file was not deleted');
  assert.equal(fs.readFileSync(f, 'utf8'), 'precious');
  assert.ok(r.skipped.includes(f));
  assert.ok(!r.removed.includes(f));
  assert.equal(fs.readdirSync(path.join(ck.ROOT, conv, 't1')).filter((x) => x !== 'meta.json').length, 0, 'no partial backup left');
});

test('1b a stat error other than ENOENT (EACCES) is unknown, not absent', { skip: !posix || isRoot }, () => {
  const d = tmp('staterr');
  const locked = path.join(d, 'locked');
  fs.mkdirSync(locked);
  const f = path.join(locked, 'kept.txt');
  fs.writeFileSync(f, 'keep me');
  fs.chmodSync(locked, 0o000); // stat(locked/kept.txt) -> EACCES
  const conv = cid();
  const rec = ck.snapshotFile(conv, 't1', f);
  fs.chmodSync(locked, 0o700);
  assert.equal(rec.state, 'unknown');
  ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'keep me');
});

test('1c a truly missing file is still existed:false and a created file is removed on rewind', () => {
  const d = tmp('enoent');
  const f = path.join(d, 'new.txt');
  const conv = cid();
  const rec = ck.snapshotFile(conv, 't1', f);
  assert.equal(rec.existed, false);
  fs.writeFileSync(f, 'agent made this');
  const r = ck.restore(conv, 't1');
  assert.equal(fs.existsSync(f), false);
  assert.ok(r.removed.includes(f));
});

// ---- 4. changed since the agent's write ------------------------------------------------------------------------

function agentWrite(map, f, body) { fs.writeFileSync(f, body); editGuard.recordFileRead(map, f, body); }

test('4a a file the user edited after the agent wrote it is skipped as "changed since", not overwritten', () => {
  const d = tmp('changed');
  const f = path.join(d, 'app.js');
  fs.writeFileSync(f, 'v1');
  const conv = cid();
  const map = new Map();
  ck.snapshotFile(conv, 't1', f, { readMtimes: map });
  agentWrite(map, f, 'agent v2');
  fs.writeFileSync(f, 'user v3 after the agent'); // the user (or another chat) edits it later
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'user v3 after the agent');
  assert.ok(r.skipped.includes(f));
  assert.equal(r.skippedReasons[f], 'changed since');
  assert.ok(!r.restored.includes(f));
});

test('4b an untouched agent write is restored; the post state is stored at the next snapshot', () => {
  const d = tmp('same');
  const f = path.join(d, 'a.txt');
  const g = path.join(d, 'b.txt');
  fs.writeFileSync(f, 'old a'); fs.writeFileSync(g, 'old b');
  const conv = cid();
  const map = new Map();
  ck.snapshotFile(conv, 't1', f, { readMtimes: map });
  agentWrite(map, f, 'new a');
  ck.snapshotFile(conv, 't1', g, { readMtimes: map }); // flushes a.txt's post state
  const meta = ck.listCheckpoints(conv)[0];
  assert.ok(meta.files.find((x) => x.path === f).post.sha256, 'post signature saved');
  agentWrite(map, g, 'new b');
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'old a');
  assert.equal(fs.readFileSync(g, 'utf8'), 'old b');
  assert.deepEqual(r.skipped, []);
});

test('4c a write that has not finished (agent record unchanged) gets no post state and keeps the old behaviour', () => {
  const d = tmp('pending');
  const f = path.join(d, 'x.txt');
  fs.writeFileSync(f, 'old');
  const conv = cid();
  const map = new Map();
  editGuard.recordFileRead(map, f, 'old');
  ck.snapshotFile(conv, 't1', f, { readMtimes: map });
  fs.writeFileSync(f, 'someone else'); // no agent write recorded
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'old');
  assert.ok(r.restored.includes(f));
});

test('4d an old checkpoint without a post signature keeps overwriting (unchanged behaviour)', () => {
  const d = tmp('legacy');
  const f = path.join(d, 'y.txt');
  fs.writeFileSync(f, 'old');
  const conv = cid();
  ck.snapshotFile(conv, 't1', f);
  fs.writeFileSync(f, 'later');
  ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'old');
});

test('4e the newest write decides: a later turn\'s untouched write lets both turns rewind', () => {
  const d = tmp('turns');
  const f = path.join(d, 'z.txt');
  fs.writeFileSync(f, 'v0');
  const conv = cid();
  const map = new Map();
  ck.snapshotFile(conv, 't1', f, { readMtimes: map });
  agentWrite(map, f, 'v1');
  ck.snapshotFile(conv, 't2', f, { readMtimes: map });
  agentWrite(map, f, 'v2');
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'v0');
  assert.deepEqual(r.skipped, []);
});

test('4f a Bash change records its post state: a later edit is skipped, a deleted-then-recreated file too', () => {
  const proj = tmp('bashpost');
  const f = path.join(proj, 'cfg.txt');
  fs.writeFileSync(f, 'before');
  const st = fs.lstatSync(f);
  const sig = `${st.size}:${Math.floor(st.mtimeMs)}`;
  const conv = cid();
  const before = { cwd: proj, stats: new Map([[f, sig]]), preBytes: new Map([[f, Buffer.from('before')]]), preSigs: new Map([[f, sig]]), dirty: new Set([f]), blobs: new Map(), conv: new Set() };
  fs.writeFileSync(f, 'after the step, longer');
  ck.snapshotWorkspaceChanges(conv, 't1', proj, before, new Map([[f, 'x:y']]));
  const rec = ck.listCheckpoints(conv)[0].files[0];
  assert.ok(rec.post && rec.post.sig);
  fs.writeFileSync(f, 'user edit, a different size');
  const r = ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), 'user edit, a different size');
  assert.equal(r.skippedReasons[f], 'changed since');
});

// ---- 5. modes, and permanent delete -------------------------------------------------------------------------

test('5a a script a Bash step deleted comes back executable', { skip: !posix }, () => {
  const proj = tmp('mode');
  const f = path.join(proj, 'run.sh');
  fs.writeFileSync(f, '#!/bin/sh\necho hi\n');
  fs.chmodSync(f, 0o755);
  const st = fs.lstatSync(f);
  const sig = `${st.size}:${Math.floor(st.mtimeMs)}`;
  const before = { cwd: proj, stats: new Map([[f, sig]]), preBytes: new Map([[f, fs.readFileSync(f)]]), preSigs: new Map([[f, sig]]), preModes: new Map([[f, 0o755]]), dirty: new Set([f]), blobs: new Map(), conv: new Set() };
  fs.unlinkSync(f);
  const conv = cid();
  ck.snapshotWorkspaceChanges(conv, 't1', proj, before, new Map());
  const r = ck.restore(conv, 't1');
  assert.ok(r.restored.includes(f));
  assert.equal(fs.statSync(f).mode & 0o777, 0o755);
});

test('5b a clean tracked executable a Bash step deletes comes back from git with its executable bit', { skip: !posix }, () => {
  const { execFileSync } = require('child_process');
  const proj = tmp('gitmode');
  const g = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd: proj, stdio: 'ignore' });
  g('init', '-q');
  const f = path.join(proj, 'tool.sh');
  fs.writeFileSync(f, '#!/bin/sh\necho tool\n');
  fs.chmodSync(f, 0o755);
  g('add', '.'); g('commit', '-q', '-m', 'init');
  const cap = ck.captureWorkspaceState(proj);
  assert.ok(cap.execs.has(f), 'git mode 100755 noted');
  fs.unlinkSync(f);
  const conv = cid();
  ck.snapshotWorkspaceChanges(conv, 't1', proj, cap);
  ck.restore(conv, 't1');
  assert.equal(fs.readFileSync(f, 'utf8'), '#!/bin/sh\necho tool\n');
  assert.equal(fs.statSync(f).mode & 0o777, 0o755);
});

test('5c removeConversation deletes only that chat\'s checkpoint folder', () => {
  const d = tmp('rmconv');
  const f = path.join(d, 'a.txt');
  fs.writeFileSync(f, 'x');
  const a = cid(); const b = cid();
  ck.snapshotFile(a, 't1', f); ck.snapshotFile(b, 't1', f);
  assert.equal(ck.removeConversation(a), true);
  assert.equal(ck.listCheckpoints(a).length, 0);
  assert.equal(ck.listCheckpoints(b).length, 1);
  assert.equal(ck.removeConversation(''), false, 'never the shared default folder');
  assert.equal(fs.existsSync(ck.ROOT), true);
});

test('5d permanent delete and purge remove checkpoints + chat archive; move-to-trash keeps them', async () => {
  const sdb = require('../electron/session-db');
  const arch = require('../electron/chat-archive');
  const archDir = tmp('archive');
  arch.register({ ipcMain: { handle() {} }, dir: archDir });
  const dbDir = tmp('db');
  const o = { dbPath: path.join(dbDir, 'chats.sqlite'), checkpointThreshold: 1e9, idleMs: 600000, removeFiles: true };
  const work = tmp('work');
  const f = path.join(work, 'w.txt');
  fs.writeFileSync(f, 'x');
  const ids = ['h43trash1', 'h43del1', 'h43keep1'];
  for (const id of ids) {
    await sdb.upsertConversation({ id, title: id, updatedAt: 10, messages: [] }, o);
    ck.snapshotFile(id, 't1', f);
    arch.append(archDir, id, [{ id: 'm1', role: 'user', content: 'hello ' + id }]);
  }
  const archOf = (id) => path.join(archDir, id + '.jsonl');
  try {
    await sdb.trashConversation('h43trash1', null, o);
    assert.equal(ck.listCheckpoints('h43trash1').length, 1, 'trash keeps checkpoints (the chat can come back)');
    assert.equal(fs.existsSync(archOf('h43trash1')), true, 'trash keeps the archive');
    await sdb.purgeTrash({ ...o, all: true });
    assert.equal(ck.listCheckpoints('h43trash1').length, 0, 'purge removes checkpoints');
    assert.equal(fs.existsSync(archOf('h43trash1')), false, 'purge removes the archive');
    await sdb.deleteConversation('h43del1', o);
    assert.equal(ck.listCheckpoints('h43del1').length, 0, 'delete removes checkpoints');
    assert.equal(fs.existsSync(archOf('h43del1')), false, 'delete removes the archive');
    assert.equal(ck.listCheckpoints('h43keep1').length, 1, 'another chat is untouched');
    assert.equal(fs.existsSync(archOf('h43keep1')), true);
  } finally { sdb.closeSessionDb(o.dbPath); }
});

// ---- 3. the rewind IPC handler ------------------------------------------------------------------------------

function featuresHandlers() {
  const handlers = new Map();
  require('../electron/ipc/ipc-features')({
    app: { getVersion: () => '1.0.0', getPath: () => os.tmpdir() }, ipcMain: { handle: (ch, fn) => handlers.set(ch, fn), on() {} },
    shell: {}, dialog: {}, BrowserWindow: function () {}, session: {}, store: require('../electron/store'), workspace: { scratch: () => os.tmpdir() },
    mcp: { listTools: () => [], servers: new Map(), connect: async () => { throw new Error('stub'); } }, mcpStatus: () => [],
    autoConnectMcp: async () => {}, shells: {}, git: {}, pluginsDir: os.tmpdir(), scheduler: {}, sandbox: require('../electron/sandbox'),
    secretstore: { get: () => '', set: () => {} }, search: {}, sessionDb: {}, environments: { getState: () => ({}) }, depManager: {},
    updater: { createUpdateScheduler: () => ({ runOnce: async () => {}, start: () => {}, stop: () => {} }) },
    browser: { setEnsurePane: () => {}, setTabCommand: () => {} }, gdrive: {}, runAgent: async () => [], providertransport: {},
    providerOauth: { listAccounts: async () => [] }, permGate: {}, questionGate: {}, pendingQuestions: new Map(), windows: new Set(),
    winFor: () => null, cwdFor: (d) => d || os.tmpdir(), winTitleBarOverlay: () => ({}), applyFeatures: () => {}, runtimePathPrefix: async () => '',
    hydrateProvider: async (p) => p, freellmFallbackApiKey: () => '', broadcast: () => {}, mainWindow: () => null,
    oneLine: (e) => String(e && e.message ? e.message : e), humanizeLLMError: (e) => String(e), rea: {}, mcpoauth: {}, freellm: {},
    poolNoticeDeduper: { reset: () => {} }, sessionlog: {}, paths: require('../electron/paths'), describeConnectError: (e) => String(e),
  });
  return handlers;
}

test('3 autobot:rewind reports skipped files and reasons, and `partial`', async () => {
  const d = tmp('ipc');
  const f = path.join(d, 'edited.txt');
  const g = path.join(d, 'clean.txt');
  fs.writeFileSync(f, 'v1'); fs.writeFileSync(g, 'g1');
  const conv = cid();
  const map = new Map();
  ck.snapshotFile(conv, 't1', f, { readMtimes: map });
  agentWrite(map, f, 'v2');
  ck.snapshotFile(conv, 't1', g, { readMtimes: map });
  agentWrite(map, g, 'g2');
  fs.writeFileSync(f, 'user v3');
  const rewind = featuresHandlers().get('autobot:rewind');
  const r = await rewind({}, conv, 't1');
  assert.equal(r.ok, true, 'still ok: the renderer\'s success path is unchanged');
  assert.equal(r.partial, true);
  assert.equal(r.restored, 1);
  assert.equal(r.skipped, 1);
  assert.deepEqual(r.skippedFiles, [f]);
  assert.equal(r.skippedReasons[f], 'changed since');
  assert.equal(fs.readFileSync(f, 'utf8'), 'user v3');
  assert.equal(fs.readFileSync(g, 'utf8'), 'g1');
  const clean = await rewind({}, conv, 't1');
  assert.equal(clean.partial, true, 'the edited file is still reported on a second rewind');
});

// ---- 6. chat-archive de-duplication -----------------------------------------------------------------------

test('6 chat-archive: id-less messages are not appended twice; count is every message in the file', () => {
  const arch = require('../electron/chat-archive');
  const dir = tmp('arch6');
  const msgs = [
    { role: 'user', content: 'hi', ts: 1 },
    { role: 'assistant', content: 'hello', ts: 2 },
    { id: 'm3', role: 'user', content: 'with id' },
  ];
  const a = arch.append(dir, 'conv6', msgs);
  assert.equal(a.added, 3);
  assert.equal(a.count, 3);
  const b = arch.append(dir, 'conv6', msgs);
  assert.equal(b.added, 0, 'a repeat call appends nothing');
  assert.equal(b.count, 3);
  assert.equal(arch.load(dir, 'conv6').length, 3);
  const c = arch.append(dir, 'conv6', [{ role: 'user', content: 'hi', ts: 99 }]); // same words, another time: a new message
  assert.equal(c.added, 1);
  assert.equal(c.count, 4);
  assert.equal(arch.count(dir, 'conv6'), 4);
});
