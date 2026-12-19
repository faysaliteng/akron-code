'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Bug hunt: parity.js (TaskOutput, Search, worktrees), orca-plugins.js (symlinked dirs), repo-packs.js (mcp.json).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const parity = require('../electron/parity');
const tasks = require('../electron/tasks');
const orca = require('../electron/orca-plugins');
const rp = require('../electron/repo-packs');

const tmp = (p) => fs.mkdtempSync(path.join(os.tmpdir(), p));
const text = (r) => (typeof r === 'string' ? r : r.content);
const git = (cwd, ...a) => execFileSync('git', a, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const AGENTS = path.join(process.env.AUTOBOT_HOME, 'agents');

test('TaskOutput never returns a file outside the agents/tasks dirs', async () => {
  const outside = tmp('tout-');
  const secret = path.join(outside, 'id_rsa');
  fs.writeFileSync(secret, 'SECRET-KEY-DATA');
  for (const key of ['outputFile', 'output_file', 'path']) {
    const r = await parity.handle('TaskOutput', { task_id: 'nope-1', [key]: secret }, { cwd: outside });
    assert.ok(!text(r).includes('SECRET-KEY-DATA'), key);
  }
  // an id with separators / .. cannot reach it either
  const rel = path.relative(AGENTS, secret);
  const r2 = await parity.handle('TaskOutput', { task_id: rel }, { cwd: outside });
  assert.ok(!text(r2).includes('SECRET-KEY-DATA'));
  // a symlink inside agents/ pointing outside is refused
  fs.mkdirSync(AGENTS, { recursive: true });
  fs.symlinkSync(secret, path.join(AGENTS, 'linked-agent.txt'));
  const r3 = await parity.handle('TaskOutput', { task_id: 'linked-agent' }, { cwd: outside });
  assert.ok(!text(r3).includes('SECRET-KEY-DATA'));
  fs.rmSync(outside, { recursive: true, force: true });
});

test('TaskOutput still reads a real agent output file (by id and by explicit path)', async () => {
  fs.mkdirSync(AGENTS, { recursive: true });
  const f = path.join(AGENTS, 'agent-abc123.txt');
  fs.writeFileSync(f, 'agent says hi');
  assert.match(text(await parity.handle('TaskOutput', { task_id: 'abc123' }, { cwd: os.tmpdir() })), /agent says hi/);
  assert.match(text(await parity.handle('TaskOutput', { task_id: 'zzz', outputFile: f }, { cwd: os.tmpdir() })), /agent says hi/);
  assert.ok(tasks.TASKS_DIR);
});

test('orca install: a symlinked directory in the plugin does not copy files from outside', () => {
  const outside = tmp('orca-out-');
  fs.writeFileSync(path.join(outside, 'dusk.json'), JSON.stringify({ name: 'x', colors: { 'editor.background': '#112233' } }));
  const plug = tmp('orca-plug-');
  fs.writeFileSync(path.join(plug, 'orca-plugin.json'), JSON.stringify({
    manifestVersion: 2, id: 'link-theme', name: 'Link', version: '1.0.0', execution: 'data', engines: { orca: '>=1.4.245' },
    contributes: { themes: [{ id: 'dusk', title: 'Dusk', path: 'themes/dusk.json' }] }, license: 'MIT', description: 'x',
  }));
  fs.writeFileSync(path.join(plug, 'LICENSE'), 'MIT');
  fs.symlinkSync(outside, path.join(plug, 'themes'));
  const r = orca.installFromDir(plug, { publisher: 'acme' });
  const dest = r && r.dir ? r.dir : path.join(process.env.AUTOBOT_HOME, 'orca-plugins');
  const found = [];
  const walk = (d) => { try { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : found.push(p); } } catch (_) {} };
  walk(process.env.AUTOBOT_HOME);
  assert.ok(!found.some((p) => p.endsWith('dusk.json') && !p.startsWith(outside) && fs.readFileSync(p, 'utf8').includes('112233')), 'outside file was copied: ' + dest);
  fs.rmSync(outside, { recursive: true, force: true });
  fs.rmSync(plug, { recursive: true, force: true });
});

function mcpPack() {
  const repo = tmp('rp-mcp-');
  fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { srv: { command: 'node', args: ['x.js'] } } }));
  const d = path.join(repo, 'skills', 'one');
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, 'SKILL.md'), '---\nname: one\ndescription: one\n---\n# one\n');
  return repo;
}

test('repo-packs: an unparsable mcp.json is never overwritten', () => {
  const repo = mcpPack();
  const man = rp.installFromDir(repo, { slug: 'hunt-mcp' });
  const id = man.id || 'hunt-mcp';
  const file = rp.packDirs().mcpFile;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const broken = '{ "mcpServers": { "mine": { "command": "x" } },  // oops\n';
  fs.writeFileSync(file, broken);
  const r = rp.setOptional(id, { mcp: 'srv', enabled: true });
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), broken);
  // once valid, it merges and keeps the user's entries, with no stray temp files
  fs.writeFileSync(file, JSON.stringify({ mcpServers: { mine: { command: 'x' } } }));
  const r2 = rp.setOptional(id, { mcp: 'srv', enabled: true });
  assert.equal(r2.ok !== false, true);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.ok(j.mcpServers.mine && j.mcpServers[rp.mcpKey(id, 'srv')]);
  assert.deepEqual(fs.readdirSync(path.dirname(file)).filter((n) => n.endsWith('.tmp')), []);
  rp.uninstall(id);
  fs.rmSync(repo, { recursive: true, force: true });
});

test('Search stops at the entry cap with a note', () => {
  const root = tmp('srch-');
  for (let i = 0; i < 25; i++) { const d = path.join(root, 'd' + i); fs.mkdirSync(d); for (let j = 0; j < 900; j++) fs.writeFileSync(path.join(d, j + '.txt'), 'x'); }
  const out = parity.searchTree({ pattern: 'needle-not-here', path: root }, { cwd: root });
  assert.match(out, /search stopped after visiting 20000 entries/);
  fs.rmSync(root, { recursive: true, force: true });
});

test('Search skips node_modules and still finds matches', () => {
  const root = tmp('srch2-');
  fs.mkdirSync(path.join(root, 'node_modules'));
  fs.writeFileSync(path.join(root, 'node_modules', 'a.txt'), 'needle');
  fs.writeFileSync(path.join(root, 'b.txt'), 'a needle here');
  const out = parity.searchTree({ pattern: 'needle', path: root }, { cwd: root });
  assert.match(out, /b\.txt:1/);
  assert.ok(!out.includes('node_modules'));
  fs.rmSync(root, { recursive: true, force: true });
});

function repoWithCommit(subject) {
  const base = fs.realpathSync(tmp('wt-'));
  const repo = path.join(base, 'main');
  fs.mkdirSync(repo);
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, '-c', 'user.name=t', '-c', 'user.email=t@t.t', 'commit', '-q', '--allow-empty', '-m', subject);
  return { base, repo };
}

test('EnterWorktree: success is not failed by the word "error" in the commit subject', async () => {
  const { base, repo } = repoWithCommit('fix error handling and fatal paths');
  let cwd = repo;
  const r = await parity.handle('EnterWorktree', { name: 'feat-x' }, { cwd, setCwd: (c) => { cwd = c; } });
  assert.ok(!(r && r.isError), text(r));
  assert.equal(cwd, path.join(base, 'feat-x'));
  fs.rmSync(base, { recursive: true, force: true });
});

test('EnterWorktree: a real git failure is reported', async () => {
  const base = fs.realpathSync(tmp('wt-nogit-'));
  const r = await parity.handle('EnterWorktree', { name: 'feat-y' }, { cwd: base, setCwd() {} });
  assert.equal(r.isError, true);
  fs.rmSync(base, { recursive: true, force: true });
});

test('ExitWorktree remove runs from the main repo and returns the agent there', async () => {
  const { base, repo } = repoWithCommit('init');
  let cwd = repo;
  const ctx = { get cwd() { return cwd; }, setCwd: (c) => { cwd = c; } };
  await parity.handle('EnterWorktree', { name: 'feat-z' }, ctx);
  const wt = cwd;
  assert.notEqual(wt, repo);
  const r = await parity.handle('ExitWorktree', { action: 'remove' }, ctx);
  assert.ok(!(r && r.isError), text(r));
  assert.equal(cwd, repo);
  assert.ok(!fs.existsSync(wt));
  fs.rmSync(base, { recursive: true, force: true });
});

test('ExitWorktree remove: a failing remove is reported and the cwd stays', async () => {
  const { base, repo } = repoWithCommit('init');
  let cwd = repo;
  const ctx = { get cwd() { return cwd; }, setCwd: (c) => { cwd = c; } };
  await parity.handle('EnterWorktree', { name: 'feat-d' }, ctx);
  const wt = cwd;
  fs.writeFileSync(path.join(wt, 'untracked.txt'), 'dirty');
  const r = await parity.handle('ExitWorktree', { action: 'remove' }, ctx);
  assert.equal(r.isError, true);
  assert.equal(cwd, wt);
  assert.ok(fs.existsSync(wt));
  fs.rmSync(base, { recursive: true, force: true });
});
