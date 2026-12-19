'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// 5 Dec 2026 path-traversal audit: a name or id from the window or from an agent's tool call was joined
// into a filesystem path without refusing `.`, `..`, `../x` or an absolute path. Worst case: a chat id of
// `..` made "delete for good" remove all of ~/.autobot. Every case here proves the attack input is refused
// or kept inside its folder, and that a real name still works the same as before.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Its own data folder (the runner's sealed home is shared by test files running side by side), set
// before any electron module is loaded, and never the owner's real ~/.autobot.
const HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pt-home-')));
process.env.AUTOBOT_HOME = HOME;
process.on('exit', () => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (_) {} });
assert.notEqual(HOME, path.join(os.userInfo().homedir, '.autobot'));
const ATTACKS = ['..', '.', '../x', '../../etc', '/etc', '/tmp/evil', '.hidden'];

/** A file in AUTOBOT_HOME that must survive every attack. */
function sentinel(name = 'audit-ledger.jsonl') {
  const f = path.join(HOME, name);
  fs.writeFileSync(f, 'keep\n');
  return f;
}

// ---- shared helper -------------------------------------------------------------------------------
const sp = require('../electron/safe-path');

test('safe-path: noDotSegment escapes dot names and keeps real ids unchanged', () => {
  assert.equal(sp.noDotSegment('..'), '_..');
  assert.equal(sp.noDotSegment('.'), '_.');
  assert.equal(sp.noDotSegment('.x'), '_.x');
  assert.equal(sp.noDotSegment(''), 'scratch');
  for (const id of ['xabc123lq', 'cli_m1x_ab12', 'claude-1f2e_3', 'a.b.c', 't1733390000000']) assert.equal(sp.noDotSegment(id), id);
  assert.equal(sp.isInside('/a/b', '/a/b/c'), true);
  assert.equal(sp.isInside('/a/b', '/a/b'), false);
  assert.equal(sp.isInside('/a/b', '/a/bc'), false, 'a sibling with the same prefix is outside');
  assert.equal(sp.isInside('/a/b', '/a/b/../c'), false);
  assert.equal(sp.isDirectChild('/a/b', '/a/b/c'), true);
  assert.equal(sp.isDirectChild('/a/b', '/a/b/c/d'), false);
});

// ---- 1. compaction-archive / cli-images safeId + session-db ids + purgeTrash ----------------------
const ca = require('../electron/compaction-archive');
const ci = require('../electron/cli-images');
const sessionDb = require('../electron/session-db');

test('1a safeId: `..`/`.`/leading dot never name a folder above; real ids map to the same names', () => {
  // Re-hunt 43: compaction-archive adds `-<sha1 8>` to any id it had to change, so two ids never share a
  // folder; the escaped prefix is the same as before.
  const plain = (_mod, id) => ca.legacySafeId(id); // cli-images now uses the same hashed safeId
  for (const bad of ['..', '.', '../x', '/etc']) assert.match(ca.safeId(bad), new RegExp(`^${ca.legacySafeId(bad).replace(/\./g, '\\.')}-[0-9a-f]{8}$`));
  for (const mod of [ca, ci]) {
    assert.equal(plain(mod, '..'), '_..');
    assert.equal(plain(mod, '.'), '_.');
    assert.equal(plain(mod, '../x'), '_.._x');
    assert.equal(plain(mod, '/etc'), '_etc');
    assert.equal(mod.safeId('xk3j9a0lq2m'), 'xk3j9a0lq2m');
    assert.equal(mod.safeId('cli_m1x_ab12'), 'cli_m1x_ab12');
    assert.equal(mod.safeId(''), 'scratch');
  }
});

test('1b removeChatFiles(`..`) never deletes AUTOBOT_HOME; a real chat\'s folders go', () => {
  const keep = sentinel();
  for (const bad of ATTACKS) ca.removeChatFiles(bad);
  assert.ok(fs.existsSync(keep), 'audit-ledger.jsonl survived');
  assert.ok(fs.existsSync(HOME));
  const t = path.join(HOME, 'transcripts', 'xgood1', 'compaction');
  const a = path.join(HOME, 'attachments', 'xgood1');
  fs.mkdirSync(t, { recursive: true }); fs.mkdirSync(a, { recursive: true });
  fs.writeFileSync(path.join(t, 'segment_001.md'), 'x');
  assert.equal(ca.removeChatFiles('xgood1'), true);
  assert.equal(fs.existsSync(path.join(HOME, 'transcripts', 'xgood1')), false);
  assert.equal(fs.existsSync(a), false);
  assert.ok(fs.existsSync(path.join(HOME, 'transcripts')), 'the transcripts folder itself stays');
});

test('1c cli-images saveDataUrl with a `..` chat id stays inside attachments/', () => {
  const png = 'data:image/png;base64,' + Buffer.from('89504e470d0a1a0a', 'hex').toString('base64');
  const f = ci.saveDataUrl(png, '..');
  assert.ok(f, 'saved');
  assert.equal(path.dirname(path.dirname(f)), path.join(HOME, 'attachments'));
  assert.match(path.basename(path.dirname(f)), /^_\.\.-[0-9a-f]{8}$/);
});

test('1d session-db refuses chat ids that are not plain names; real ids still save', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pt-db-'));
  const dbPath = path.join(dir, 'akron.db');
  try {
    await sessionDb.initSessionDb({ dbPath });
    for (const bad of ['..', '.', '.x', 'a/b', '../x', 'a\\b', 'a\0b', '/etc', 'x'.repeat(201)]) {
      const r = await sessionDb.upsertConversation({ id: bad, title: 't' }, { dbPath });
      assert.equal(r.ok, false, JSON.stringify(bad));
      assert.match(r.error, /plain name/);
      assert.equal((await sessionDb.trashConversation(bad, null, { dbPath })).ok, false, 'trash ' + JSON.stringify(bad));
    }
    for (const good of ['xk3j9a0lq2mabc', 'cli_m1x_ab12', 'claude-1f2e3d4c-aaaa-bbbb', 'conv-1', 'a.b', 'x'.repeat(200)]) {
      assert.equal((await sessionDb.upsertConversation({ id: good, title: 't' }, { dbPath })).ok, true, good);
    }
    assert.equal(sessionDb.validConvId('..'), false);
    assert.equal(sessionDb.validConvId('xabc'), true);
  } finally {
    sessionDb.closeSessionDb(dbPath);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('1e purgeTrash of an old `..` row (from the WAL) never deletes AUTOBOT_HOME; a real chat\'s files go', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pt-db-'));
  const dbPath = path.join(dir, 'akron.db');
  const keep = sentinel();
  const mcp = sentinel('mcp.json');
  // A row saved before the id check existed: replayed from the write-ahead log on start-up.
  fs.writeFileSync(sessionDb.walPathFor(dbPath), [
    { v: 1, op: 'upsert_conv', conv: { id: '..', title: 'evil' } },
    { v: 1, op: 'trash_conv', id: '..', at: 1 },
    { v: 1, op: 'upsert_conv', conv: { id: 'xrealchat1', title: 'real' } },
    { v: 1, op: 'trash_conv', id: 'xrealchat1', at: 1 },
  ].map((f) => JSON.stringify(f)).join('\n') + '\n');
  const real = path.join(HOME, 'transcripts', 'xrealchat1');
  fs.mkdirSync(real, { recursive: true });
  try {
    await sessionDb.initSessionDb({ dbPath });
    const r = await sessionDb.purgeTrash({ dbPath, all: true, removeFiles: true });
    assert.deepEqual(r.ids.sort(), ['..', 'xrealchat1']);
    assert.ok(fs.existsSync(keep) && fs.existsSync(mcp), 'AUTOBOT_HOME files survived');
    assert.equal(fs.existsSync(real), false, 'the real chat\'s transcripts went');
  } finally {
    sessionDb.closeSessionDb(dbPath);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- 2. workflow resumeFromRunId -------------------------------------------------------------------
const wf = require('../electron/workflow');
const SCRIPT = "export const meta = { name: 'pt', description: 'path test', phases: ['Explore'] };\nreturn 'done';";

test('2 Workflow refuses a resumeFromRunId that is not a run id and writes nothing outside', async () => {
  const runAgent = async () => 'ok';
  for (const bad of ['..', '.', '../x', '../../etc', '/tmp/evil', 'wf_abc', 'wf_abc_123456/..']) {
    const out = await wf.runWorkflow({ script: SCRIPT, resumeFromRunId: bad, runAgent });
    assert.equal(out.status, 'error', bad);
    assert.match(out.error, /not a workflow run id/, bad);
  }
  assert.equal(fs.existsSync(path.join(wf.ROOT, '..', 'script.js')), false, 'no script.js above the workflows folder');
  assert.equal(fs.existsSync('/tmp/evil/script.js'), false);
  const first = await wf.runWorkflow({ script: SCRIPT, runAgent });
  assert.equal(first.status, 'completed', JSON.stringify(first.error));
  assert.equal(wf.isRunId(first.runId), true, first.runId);
  const again = await wf.runWorkflow({ script: SCRIPT, runAgent, resumeFromRunId: first.runId });
  assert.equal(again.status, 'completed');
  assert.equal(again.runId, first.runId);
});

// ---- 3. Google Drive local saveFile / listFolder ---------------------------------------------------
const gdrive = require('../electron/gdrive');

test('3 Drive local mode: saveFile/listFolder never leave the Drive folder; a real subfolder works', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pt-drive-'));
  const root = path.join(base, 'Drive');
  const sibling = path.join(base, 'Drive-evil');
  fs.mkdirSync(path.join(root, 'Docs'), { recursive: true });
  fs.mkdirSync(sibling, { recursive: true });
  try {
    gdrive.connectLocalFolder(root);
    for (const folderId of ['..', '../..', '/tmp', '../Drive-evil', sibling]) {
      await assert.rejects(gdrive.saveFile({ name: 'x.txt', content: 'pwn', folderId }), /outside configured Drive root/, folderId);
      await assert.rejects(gdrive.listFolder(folderId), /outside configured Drive root/, folderId);
    }
    for (const name of ['..', '.']) {
      await assert.rejects(gdrive.saveFile({ name, content: 'pwn' }), /plain name/, name);
    }
    assert.equal(fs.existsSync(path.join(base, 'x.txt')), false);
    assert.deepEqual(fs.readdirSync(sibling), []);
    const ok = await gdrive.saveFile({ name: 'note.txt', content: 'hi', folderId: 'Docs' });
    assert.equal(ok.path, path.join(root, 'Docs', 'note.txt'));
    assert.equal(fs.readFileSync(path.join(root, 'Docs', 'note.txt'), 'utf8'), 'hi');
    const abs = await gdrive.saveFile({ name: 'a.txt', content: 'a', folderId: path.join(root, 'Docs') });
    assert.equal(abs.path, path.join(root, 'Docs', 'a.txt'));
    const slashed = await gdrive.saveFile({ name: '../escape.txt', content: 'x' });
    assert.equal(slashed.path, path.join(root, '.._escape.txt'), 'slashes in a name become _');
    assert.ok((await gdrive.listFolder('Docs')).files.some((f) => f.name === 'note.txt'));
    await assert.rejects(gdrive.readFile('../Drive-evil/x'), /inside configured Drive folder/);
  } finally {
    try { gdrive.disconnect(); } catch (_) {}
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ---- 4. sessionlog ---------------------------------------------------------------------------------
const sessionlog = require('../electron/sessionlog');

test('4a sessionlog: a `..` chat id never writes into or prunes AUTOBOT_HOME', () => {
  const sessions = path.join(HOME, 'sessions');
  sessionlog.setRoot(sessions);
  const keep = sentinel();
  const other = sentinel('tool-log.jsonl');
  for (const bad of ['..', '.', '../x', '/etc']) {
    const log = sessionlog.open(bad, 't1733390000000', { title: 'x' });
    log.append({ type: 'text', text: 'hi' });
    log.close();
    assert.equal(path.dirname(path.dirname(log.file)), sessions, `${bad} -> ${log.file}`);
  }
  assert.equal(sessionlog.safe('..'), '_..');
  assert.equal(sessionlog.safe('xk3j9a0lq2m'), 'xk3j9a0lq2m');
  sessionlog.prune(HOME);
  sessionlog.prune(path.join(sessions, '..'));
  assert.ok(fs.existsSync(keep) && fs.existsSync(other), 'prune never touches files outside a chat folder');
  assert.deepEqual(sessionlog.read('..').turns.length, 1, 'reads its own escaped folder');
});

test('4b sessionlog prune removes only old turn files (t<digits>.jsonl), keeps the newest 200', () => {
  const sessions = path.join(HOME, 'sessions-prune');
  sessionlog.setRoot(sessions);
  const dir = path.join(sessions, 'xprune');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 205; i++) fs.writeFileSync(path.join(dir, `t${1733390000000 + i}.jsonl`), '{}\n');
  fs.writeFileSync(path.join(dir, 'audit-ledger.jsonl'), 'keep\n');
  sessionlog.prune(dir);
  const left = fs.readdirSync(dir);
  assert.ok(left.includes('audit-ledger.jsonl'), 'a file sessionlog did not write stays');
  assert.equal(left.filter((f) => /^t\d+\.jsonl$/.test(f)).length, 200);
  assert.equal(left.includes('t1733390000000.jsonl'), false, 'the oldest went');
  sessionlog.setRoot(path.join(HOME, 'sessions'));
});

// ---- 5. runtimes rollback --------------------------------------------------------------------------
const { createRuntimes } = require('../electron/runtimes');

test('5 runtimes rollback refuses unknown ids; a known id passes the check', async () => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pt-rt-'));
  // A folder that looks like a runtime with versions, one level above the runtimes folder.
  fs.mkdirSync(path.join(userDir, '1.0.0'), { recursive: true });
  fs.mkdirSync(path.join(userDir, '2.0.0'), { recursive: true });
  try {
    const mgr = createRuntimes({ userDir, bundledDir: '', fetchImpl: async () => { throw new Error('offline'); } });
    for (const bad of ['..', '.', '../x', '/etc', 'nope', '', null]) {
      const r = await mgr.rollback(bad);
      assert.equal(r.ok, false, String(bad));
      assert.match(r.error, /unknown runtime/, String(bad));
    }
    assert.equal(fs.existsSync(path.join(userDir, 'current.ptr')), false, 'nothing repointed above runtimes/');
    assert.equal(fs.existsSync(path.join(userDir, 'current')), false);
    const legit = await mgr.rollback('grok');
    assert.equal(legit.ok, false);
    assert.match(legit.error, /nothing to roll back to/, 'a known id gets past the id check');
  } finally {
    fs.rmSync(userDir, { recursive: true, force: true });
  }
});

// ---- 6. checkpoints --------------------------------------------------------------------------------
const ck = require('../electron/checkpoints');

test('6 checkpoints: `..` chat/turn ids stay inside the checkpoints folder; real ids unchanged', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pt-ck-'));
  try {
    const file = path.join(work, 'a.txt');
    fs.writeFileSync(file, 'before');
    for (const [conv, turn] of [['..', '..'], ['.', '.'], ['../x', '../y'], ['/etc', '/tmp']]) {
      const dir = ck.snapDir(conv, turn);
      assert.equal(path.dirname(path.dirname(dir)), ck.ROOT, `${conv}/${turn} -> ${dir}`);
      const rec = ck.snapshotFile(conv, turn, file);
      assert.ok(rec && rec.existed, 'snapshot still taken');
    }
    assert.equal(fs.existsSync(path.join(HOME, 'meta.json')), false, 'no meta.json in AUTOBOT_HOME');
    assert.equal(fs.existsSync(path.join(path.dirname(ck.ROOT), '..', 'meta.json')), false);
    assert.equal(ck.safeSeg('xk3j9a0lq2m'), 'xk3j9a0lq2m');
    assert.equal(ck.safeSeg('..'), '_..');
    assert.equal(ck.snapDir('xconv1', 't1733390000000'), path.join(ck.ROOT, 'xconv1', 't1733390000000'));
    ck.snapshotFile('xconv1', 't1733390000000', file);
    fs.writeFileSync(file, 'after');
    const cps = ck.listCheckpoints('xconv1');
    assert.equal(cps.length, 1);
    assert.deepEqual(ck.restore('xconv1', cps[0].id).errors, []);
    assert.equal(fs.readFileSync(file, 'utf8'), 'before');
    assert.equal(ck.removeCheckpoint('..', '..'), false, 'a `..` checkpoint id matches nothing');
    assert.equal(ck.removeCheckpoint('..', '_..'), true, 'removes only its own escaped folder');
    assert.ok(fs.existsSync(ck.ROOT) && fs.existsSync(HOME));
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
});

// ---- 7. store.loadSkill ----------------------------------------------------------------------------
const store = require('../electron/store');

test('7 loadSkill never reads a file outside a skills folder; dir/skill and plain names still load', () => {
  const skills = path.join(HOME, 'skills');
  fs.mkdirSync(path.join(skills, 'pt-team', 'pt-review'), { recursive: true });
  fs.writeFileSync(path.join(skills, 'pt-team', 'pt-review', 'SKILL.md'), '---\nname: pt-review\n---\nnested body');
  fs.writeFileSync(path.join(skills, 'pt-flat.md'), '---\nname: pt-flat\n---\nflat body');
  // Targets an attacker would aim at: a SKILL.md and a .md file above the skills folder.
  fs.mkdirSync(path.join(HOME, 'secret'), { recursive: true });
  fs.writeFileSync(path.join(HOME, 'secret', 'SKILL.md'), 'SECRET');
  fs.writeFileSync(path.join(HOME, 'notes.md'), 'SECRET');
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pt-proj-'));
  fs.mkdirSync(path.join(proj, 'outside'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'outside', 'SKILL.md'), 'SECRET');
  try {
    for (const bad of ['../secret', '../notes', 'pt-team/../../secret', '..\\secret', path.join(HOME, 'secret'), '../../outside', 'a\0b']) {
      const got = store.loadSkill(bad, proj);
      assert.ok(got == null || !/SECRET/.test(got), `${JSON.stringify(bad)} -> ${got}`);
    }
    assert.match(String(store.loadSkill('pt-team/pt-review')), /nested body/);
    assert.match(String(store.loadSkill('pt-flat')), /flat body/);
  } finally {
    fs.rmSync(proj, { recursive: true, force: true });
  }
});

// ---- 8. visualize fallback write -------------------------------------------------------------------
const tools = require('../electron/tools');
const text = (o) => (typeof o === 'string' ? o : o && o.content != null ? String(o.content) : String(o));

test('8 visualize without createArtifact keeps the SVG inside the project folder', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pt-viz-'));
  const cwd = path.join(base, 'proj');
  fs.mkdirSync(cwd, { recursive: true });
  const chart = { type: 'bar', title: 'Sales', data: [{ label: 'a', value: 1 }, { label: 'b', value: 2 }] };
  try {
    for (const bad of ['../evil.svg', '../../evil.svg', path.join(base, 'evil.svg'), '..', '.']) {
      const out = text(await tools.runTool('mcp__visualize__visualize', { ...chart, path: bad }, { cwd }));
      assert.match(out, /Saved to /, bad);
      const saved = out.match(/Saved to (.+)\.$/)[1];
      assert.ok(saved.startsWith(cwd + path.sep), `${bad} -> ${saved}`);
    }
    assert.equal(fs.existsSync(path.join(base, 'evil.svg')), false);
    const ok = text(await tools.runTool('mcp__visualize__visualize', { ...chart, path: 'charts/sales.svg' }, { cwd }));
    assert.match(ok, /Saved to /);
    assert.ok(fs.existsSync(path.join(cwd, 'charts', 'sales.svg')));
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});

// ---- 9. ide-extensions importFromFolder ------------------------------------------------------------
const ideExt = require('../electron/ide-extensions');

test('9 importFromFolder copies only files inside the extension, only into its own folder', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pt-ext-'));
  const src = path.join(base, 'ext');
  const target = path.join(base, 'installed');
  fs.mkdirSync(path.join(src, 'themes'), { recursive: true });
  fs.mkdirSync(target, { recursive: true });
  fs.writeFileSync(path.join(base, 'secret.json'), '{"secret":1}');
  fs.writeFileSync(path.join(src, 'themes', 'dark.json'), '{"name":"Dark","colors":{}}');
  fs.writeFileSync(path.join(src, 'package.json'), JSON.stringify({
    name: 'pt-theme', publisher: 'pt', version: '1.0.0',
    contributes: {
      themes: [{ label: 'Dark', uiTheme: 'vs-dark', path: './themes/dark.json' }, { label: 'X', path: 'themes/../../secret.json' }],
      snippets: [{ language: 'js', path: '..\\secret.json' }],
      grammars: [{ path: path.join(base, 'secret.json') }],
    },
  }));
  try {
    const files = ideExt.contributedFiles(src, JSON.parse(fs.readFileSync(path.join(src, 'package.json'), 'utf8')));
    assert.ok(files.includes('themes/dark.json'));
    assert.ok(!files.some((f) => /secret/.test(f)), files.join(','));
    const r = ideExt.importFromFolder(src, 'test', { targetDir: target });
    assert.equal(r.ok, true);
    assert.equal(r.path, path.join(target, 'pt.pt-theme'));
    assert.ok(fs.existsSync(path.join(r.path, 'themes', 'dark.json')));
    const all = [];
    const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else all.push(f); } };
    walk(target);
    assert.ok(all.every((f) => f.startsWith(r.path + path.sep)), all.join(','));
    assert.ok(!all.some((f) => /secret/.test(f)));
    assert.deepEqual(fs.readdirSync(base).sort(), ['ext', 'installed', 'secret.json']);
  } finally {
    fs.rmSync(base, { recursive: true, force: true });
  }
});
