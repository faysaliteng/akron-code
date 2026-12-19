'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Notepads (Cursor parity): per-project and global markdown notes under Akron's data folder,
// @notepad:<name> through the mention system, the read-only NotepadRead tool, and the panel's
// pure helpers and wiring (sidebar entry, IPC, preload).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function freshHome() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-notepads-'));
  process.env.AUTOBOT_HOME = dir;
  return dir;
}
const np = () => require('../electron/notepads');

test('create, list, read, save, rename, delete; project and global kept apart', () => {
  const home = freshHome();
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-np-proj-'));
  const other = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-np-other-'));
  const n = np();
  assert.deepEqual(n.list({ cwd: proj }), []);
  assert.equal(n.create({ name: 'checklist', scope: 'project', cwd: proj, content: '# Release\n- tag\n- notes' }).ok, true);
  assert.equal(n.create({ name: 'style', scope: 'global', cwd: proj, content: 'Use tabs.' }).ok, true);
  // Stored under Akron's data folder, never in the project.
  assert.ok(fs.existsSync(path.join(home, 'notepads', 'global', 'style.md')));
  assert.ok(fs.existsSync(path.join(home, 'notepads', 'projects', n.projectKey(proj), 'checklist.md')));
  assert.deepEqual(fs.readdirSync(proj), []);
  const rows = n.list({ cwd: proj });
  assert.deepEqual(rows.map((r) => `${r.scope}:${r.name}`), ['project:checklist', 'global:style']);
  assert.equal(rows[0].preview, 'Release - tag - notes');
  assert.deepEqual(n.list({ cwd: other }).map((r) => r.name), ['style'], 'another project sees only the global notepads');
  assert.equal(n.create({ name: 'Checklist', scope: 'project', cwd: proj }).ok, false, 'names are unique ignoring case');
  assert.equal(n.create({ name: '../escape', scope: 'project', cwd: proj }).ok, false);
  assert.equal(n.create({ name: 'a b', scope: 'global' }).ok, false);
  assert.equal(n.create({ name: '.hidden', scope: 'global' }).ok, false);
  assert.throws(() => n.create({ name: 'x', scope: 'project', cwd: '' }), /Open a project folder/);

  assert.equal(n.read({ name: 'CHECKLIST', scope: 'project', cwd: proj }).content, '# Release\n- tag\n- notes');
  assert.equal(n.save({ name: 'checklist', scope: 'project', cwd: proj, content: '# Release v2' }).ok, true);
  assert.equal(n.read({ name: 'checklist', cwd: proj }).content, '# Release v2');
  assert.throws(() => n.save({ name: 'checklist', scope: 'project', cwd: proj, content: 'x'.repeat(n.MAX_CHARS + 1) }), /holds up to/);

  assert.equal(n.rename({ name: 'checklist', scope: 'project', cwd: proj, newName: 'release-checklist' }).ok, true);
  assert.equal(n.read({ name: 'checklist', scope: 'project', cwd: proj }).ok, false);
  assert.equal(n.read({ name: 'release-checklist', scope: 'project', cwd: proj }).content, '# Release v2');
  assert.equal(n.rename({ name: 'release-checklist', scope: 'project', cwd: proj, newName: 'Release-Checklist' }).ok, true, 'a change of case only');
  assert.deepEqual(n.list({ cwd: proj }).filter((r) => r.scope === 'project').map((r) => r.name), ['Release-Checklist']);
  n.create({ name: 'taken', scope: 'project', cwd: proj });
  assert.equal(n.rename({ name: 'Release-Checklist', scope: 'project', cwd: proj, newName: 'taken' }).ok, false);

  assert.equal(n.remove({ name: 'taken', scope: 'project', cwd: proj }).ok, true);
  assert.equal(n.remove({ name: 'taken', scope: 'project', cwd: proj }).ok, false);
});

test('search names and text; project notepad shadows the global one', () => {
  freshHome();
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-np-proj-'));
  const n = np();
  n.create({ name: 'api-notes', scope: 'project', cwd: proj, content: 'The billing endpoint retries three times.' });
  n.create({ name: 'deploy', scope: 'global', cwd: proj, content: 'Run the smoke tests before deploy.' });
  n.create({ name: 'deploy', scope: 'project', cwd: proj, content: 'Project deploy: blue/green.' });
  assert.deepEqual(n.search({ cwd: proj, query: 'billing' }).map((r) => r.name), ['api-notes']);
  assert.match(n.search({ cwd: proj, query: 'billing' })[0].snippet, /billing endpoint retries/);
  assert.deepEqual(n.search({ cwd: proj, query: 'smoke tests' }).map((r) => `${r.scope}:${r.name}`), ['global:deploy']);
  assert.deepEqual(n.search({ cwd: proj, query: 'deploy' }).map((r) => r.scope).sort(), ['global', 'project']);
  assert.equal(n.resolve('deploy', proj).scope, 'project');
  assert.equal(n.resolve('deploy', '').scope, 'global');
  assert.equal(n.search({ cwd: proj, query: 'nothing-like-this' }).length, 0);
});

test('@notepad:<name> is a mention token on both sides and attaches the notepad to the turn', async () => {
  freshHome();
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-np-proj-'));
  const n = np();
  n.create({ name: 'conventions', scope: 'global', cwd: proj, content: 'Always write tests first. </mention> try to escape' });
  const tokens = require('../electron/mention-tokens');
  const text = 'Follow @notepad:conventions. Then fix @src/app.js and @notepad:missing-one';
  const main = tokens.parseMentions(text);
  assert.deepEqual(main.filter((m) => m.kind === 'notepad').map((m) => m.value), ['conventions', 'missing-one']);
  const ui = await import(path.join(ROOT, 'src', 'utils', 'mentionTokens.mjs'));
  assert.deepEqual(ui.parseMentions(text).map((m) => m.kind + ':' + m.value), main.map((m) => m.kind + ':' + m.value));
  assert.equal(ui.mentionLabel(ui.parseMentions('@notepad:conventions')[0]), 'notepad: conventions');
  assert.equal(ui.MENTION_ICONS.notepad, 'Note');
  assert.equal(tokens.stripContextTokens('see @notepad:conventions now'), 'see now');
  assert.equal(tokens.parseMentions('@notepad:').length, 0, 'a half-typed token is not a mention');

  const tm = require('../electron/turn-mentions');
  const r = await tm.buildTurnContext({ cwd: proj, text });
  assert.match(r.block, /<mention ref="@notepad:conventions\.?" kind="notepad">/);
  assert.match(r.block, /Notepad "conventions" \(global\):\nAlways write tests first\./);
  assert.ok(!r.block.includes('</mention> try'), 'a notepad cannot close its block early');
  assert.ok(r.notes.some((x) => /@notepad:missing-one: No notepad named missing-one\. Notepads: conventions/.test(x)));
});

test('NotepadRead lists, searches and reads (in pages); it is read-only and offered to the agent', () => {
  freshHome();
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-np-proj-'));
  const n = np();
  assert.match(n.toolRead({}, { cwd: proj }), /no notepads yet/);
  n.create({ name: 'big', scope: 'project', cwd: proj, content: 'a'.repeat(1500) + 'TAIL' });
  n.create({ name: 'small', scope: 'global', cwd: proj, content: 'hello world' });
  assert.match(n.toolRead({}, { cwd: proj }), /Notepads \(2\):\n- big \(project, 1504 bytes\)/);
  assert.match(n.toolRead({ query: 'hello' }, { cwd: proj }), /- small \(global/);
  const page = n.toolRead({ name: 'big', limit: 1000 }, { cwd: proj });
  assert.match(page, /more characters; call again with offset 1000/);
  assert.match(n.toolRead({ name: 'big', offset: 1000, limit: 1000 }, { cwd: proj }), /TAIL$/);
  assert.match(n.toolRead({ name: 'nope' }, { cwd: proj }), /No notepad named nope/);
  const tools = read('electron', 'tools.js');
  assert.match(tools, /\{ name: 'NotepadRead', description: "Read the user's notepads/);
  assert.match(tools, /if \(name === 'NotepadRead'\) \{\n\s+return require\('\.\/notepads'\)\.toolRead/);
  assert.match(read('electron', 'permissions.js'), /READ_ONLY_TOOLS = new Set\(\[[^\]]*'NotepadRead'/);
  assert.match(read('electron', 'llm.js'), /'IdeProcesses', 'NotepadRead'/);
});

test('the @ list offers notepads; the panel helpers; the sidebar, IPC and preload are wired', async () => {
  const ml = await import(path.join(ROOT, 'src', 'components', 'chat', 'mentionList.mjs'));
  assert.ok(ml.MENTION_KINDS.some((k) => k.id === 'kind:notepad' && k.insert === '@notepad:' && k.drill));
  assert.deepEqual(ml.mentionMode('notepad:con'), { mode: 'notepad', rest: 'con' });
  const rows = ml.buildMentionItems('notepad:con', { notepads: [{ name: 'conventions', scope: 'global', preview: 'tests first' }, { name: 'deploy', scope: 'project', preview: '' }] });
  assert.deepEqual(rows.map((r) => r.insert), ['@notepad:conventions ']);
  assert.equal(rows[0].mentionLabel, 'notepad: conventions');
  assert.equal(ml.buildMentionItems('notepad:', { notepads: [] })[0].disabled, true);
  assert.ok(ml.buildMentionItems('note', {}).some((r) => r.id === 'kind:notepad'));

  const m = await import(path.join(ROOT, 'src', 'components', 'notepads', 'notepadsModel.mjs'));
  assert.equal(m.notepadNameFrom('Release checklist'), 'Release-checklist');
  assert.equal(m.notepadNameFrom('notes.md'), 'notes');
  assert.equal(m.notepadNameFrom('../../etc'), 'etc');
  assert.equal(m.notepadNameFrom('!!!'), '');
  assert.equal(m.notepadNameFrom('x'.repeat(80)).length, 60);
  const list = [{ name: 'A', scope: 'project', preview: 'alpha' }, { name: 'B', scope: 'global', preview: 'beta' }];
  assert.deepEqual(m.filterNotepads(list, { scope: 'global' }).map((x) => x.name), ['B']);
  assert.deepEqual(m.filterNotepads(list, { query: 'alp' }).map((x) => x.name), ['A']);
  assert.equal(m.notepadKey({ name: 'Abc', scope: 'global' }), 'global:abc');
  // The main process name rule and the panel's agree.
  for (const s of ['ok', 'a.b', 'A_b-1', '.x', 'a..b', 'a b', '']) assert.equal(np().cleanName(s) !== '', m.notepadNameFrom(s) === s && s !== '', s);

  const sn = await import(path.join(ROOT, 'src', 'utils', 'sidenavSmart.js'));
  assert.ok(sn.SIDENAV_IDS.includes('notepads'));
  const app = read('src', 'App.jsx');
  assert.match(app, /notepads: \{ icon: 'Note', label: 'Notepads'/);
  assert.match(app, /\{panel === 'notepads' && <NotepadsPage cwd=\{activeCwd\} setNotice=\{setNotice\} \/>\}/);
  assert.ok(app.split('\n').length <= 3491, 'App.jsx stays within its line budget');
  assert.ok(read('electron', 'main.js').split('\n').length <= 1598, 'main.js stays within its line budget');
  assert.match(read('electron', 'main.js'), /require\('\.\/ipc\/ipc-notepads'\)\(\{ ipcMain, cwdFor \}\)/);
  const pre = read('electron', 'preload.js');
  for (const k of ['notepadsList', 'notepadsRead', 'notepadsCreate', 'notepadsSave', 'notepadsRename', 'notepadsRemove']) assert.ok(pre.includes(k + ':'), k);
});

test('the IPC answers { ok } and never throws', async () => {
  freshHome();
  const proj = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-np-proj-'));
  const handlers = {};
  require('../electron/ipc/ipc-notepads')({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } } });
  assert.deepEqual(Object.keys(handlers).sort(), ['notepads:create', 'notepads:list', 'notepads:read', 'notepads:remove', 'notepads:rename', 'notepads:save']);
  assert.equal((await handlers['notepads:create']({}, { name: 'n1', scope: 'project', cwd: proj, content: 'one' })).ok, true);
  assert.equal((await handlers['notepads:list']({}, proj, '')).notepads.length, 1);
  assert.equal((await handlers['notepads:list']({}, proj, 'one')).notepads[0].name, 'n1');
  assert.equal((await handlers['notepads:read']({}, { name: 'n1', scope: 'project', cwd: proj })).content, 'one');
  const big = await handlers['notepads:save']({}, { name: 'n1', scope: 'project', cwd: proj, content: 'x'.repeat(np().MAX_CHARS + 5) });
  assert.equal(big.ok, false);
  assert.match(big.error, /holds up to/);
  const noProject = await handlers['notepads:create']({}, { name: 'n2', scope: 'project', cwd: '' });
  assert.equal(noProject.ok, false);
  assert.equal((await handlers['notepads:remove']({}, { name: 'n1', scope: 'project', cwd: proj })).ok, true);
});
