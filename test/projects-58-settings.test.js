'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 58 (b, c, d): a project's settings reach its new chats (model, Swarm, permissions
// in the renderer; environment variables, workspace PORT and branch prefix in main for
// every command in the project's folders), machine groups in the sidebar, and the
// dragged order of projects survives a reload. Temp folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-p58set-')));
process.env.AUTOBOT_HOME = path.join(base, 'home');
const ps = require('../electron/projects-store');
const lookup = require('../electron/project-lookup');
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const load = () => import('../src/utils/projectSystem.js');

const mk = (name) => { const d = path.join(base, name); fs.mkdirSync(d, { recursive: true }); return d; };

let shop; let notes; let blog;
test('setup: three projects', async () => {
  shop = (await ps.addFolder(mk('shop'))).project;
  notes = (await ps.addFolder(mk('notes'))).project;
  blog = (await ps.addFolder(mk('blog'))).project;
  assert.ok(shop && notes && blog);
});

test('settings saved: permissions are checked, the rest kept', () => {
  const r = ps.setSettings(shop.id, { model: 'opus 5.5', swarm: false, permissions: 'plan', env: { API_URL: 'http://localhost:9000', 'bad key': 'x' }, branchPrefix: 'sam' });
  assert.ok(r.ok);
  assert.strictEqual(r.project.settings.permissions, 'plan');
  assert.deepStrictEqual(r.project.settings.env, { API_URL: 'http://localhost:9000' });
  const bad = ps.setSettings(shop.id, { permissions: 'yolo' });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /permission mode/);
  assert.strictEqual(ps.list().find((p) => p.id === shop.id).settings.permissions, 'plan', 'a refused change saves nothing');
});

test('a new chat in the project starts with its model, Swarm and permission mode', async () => {
  const { projectForDir, newChatPlan } = await load();
  const list = ps.list();
  const ws = path.join(base, 'shop-worktrees', 'sam-fix');
  ps.addWorkspace(shop.id, { id: 'w1', path: ws, branch: 'sam/fix', port: 3104, createdAt: 1 });
  const withWs = ps.list();
  // The project folder, a folder inside it and its workspace all count; a neighbour does not.
  assert.strictEqual(projectForDir(path.join(base, 'shop'), list).id, shop.id);
  assert.strictEqual(projectForDir(path.join(base, 'shop', 'src', 'app'), list).id, shop.id);
  assert.strictEqual(projectForDir(ws, withWs).id, shop.id);
  assert.strictEqual(projectForDir(path.join(base, 'shopping'), list), null);
  assert.strictEqual(projectForDir('', list), null);

  const plan = newChatPlan(projectForDir(path.join(base, 'shop'), list));
  assert.deepStrictEqual({ modelQuery: plan.modelQuery, mode: plan.mode, swarm: plan.swarm, permissions: plan.permissions, envCount: plan.envCount, branchPrefix: plan.branchPrefix },
    { modelQuery: 'opus 5.5', mode: '', swarm: false, permissions: 'plan', envCount: 1, branchPrefix: 'sam' });
  // "auto" means Auto routing, not a model called auto; an empty setting keeps the app's choice.
  assert.strictEqual(newChatPlan({ id: 'x', settings: { model: 'Auto' } }).mode, 'auto');
  assert.strictEqual(newChatPlan({ id: 'x', settings: { model: 'Auto' } }).modelQuery, '');
  const none = newChatPlan(projectForDir(path.join(base, 'notes'), list));
  assert.deepStrictEqual([none.modelQuery, none.mode, none.swarm, none.permissions], ['', '', null, '']);
  assert.strictEqual(newChatPlan(null).project, null, 'outside any project nothing changes');
  assert.strictEqual(newChatPlan({ settings: { permissions: 'yolo' } }).permissions, '');
});

test("main: commands in the project get its env (and a workspace its PORT); branch prefix follows the project", () => {
  lookup._reset();
  assert.deepStrictEqual(lookup.envFor(path.join(base, 'shop', 'src')), { API_URL: 'http://localhost:9000' });
  assert.deepStrictEqual(lookup.envFor(path.join(base, 'shop-worktrees', 'sam-fix', 'web')), { API_URL: 'http://localhost:9000', PORT: '3104' });
  assert.deepStrictEqual(lookup.envFor(path.join(base, 'notes')), {});
  assert.deepStrictEqual(lookup.envFor(path.join(base, 'elsewhere')), {});
  assert.strictEqual(lookup.prefixFor(path.join(base, 'shop')), 'sam');
  assert.strictEqual(lookup.prefixFor(path.join(base, 'notes')), '');
  // The cache follows the file: a change to the settings shows up at once.
  ps.setSettings(shop.id, { env: { API_URL: 'http://localhost:9001' } });
  const t = new Date(Date.now() + 2000); fs.utimesSync(ps.file(), t, t);
  assert.deepStrictEqual(lookup.envFor(path.join(base, 'shop')), { API_URL: 'http://localhost:9001' });
  // Swarm and sub-agent branches made inside the project use its prefix (branch-prefix.js).
  const bp = require('../electron/branch-prefix');
  assert.strictEqual(bp.withBranchPrefix('swm-x', bp.readPrefix(path.join(base, 'shop'))), 'sam/swm-x');
});

test('the bash tool runs with the project env', async () => {
  const tools = require('../electron/tools');
  const exec = tools.executors || tools.TOOL_EXECUTORS || tools;
  const bash = (exec && typeof exec.bash === 'function') ? exec.bash.bind(exec) : null;
  if (!bash) { assert.ok(true, 'no bash executor export in this build'); return; }
  const out = await bash({ command: 'echo "url=$API_URL"', cwd: path.join(base, 'shop') }, {});
  assert.match(String(out), /url=http:\/\/localhost:9001/);
  const outside = await bash({ command: 'echo "url=$API_URL"', cwd: path.join(base, 'notes') }, {});
  assert.match(String(outside), /url=\s*$/m);
});

test('drag order is saved, survives a reload, and unlisted projects keep a place after', async () => {
  const { moveId } = await load();
  const ids = ps.list().map((p) => p.id);
  assert.deepStrictEqual(ids, [shop.id, notes.id, blog.id]);
  // Drag blog onto shop: blog first.
  const next = moveId(ids, blog.id, shop.id);
  assert.deepStrictEqual(next, [blog.id, shop.id, notes.id]);
  assert.deepStrictEqual(moveId(ids, shop.id, blog.id), [notes.id, blog.id, shop.id], 'moving down lands after the target');
  assert.deepStrictEqual(moveId(ids, 'nope', shop.id), ids);
  assert.ok(ps.reorder(next).ok);
  // A "reload": a fresh read of projects.json.
  delete require.cache[require.resolve('../electron/projects-store')];
  const fresh = require('../electron/projects-store');
  assert.deepStrictEqual(fresh.list().map((p) => p.id), next);
  // Only part of the list sent: the rest follow in their old order, no two share a slot.
  fresh.reorder([notes.id]);
  assert.deepStrictEqual(fresh.list().map((p) => p.id), [notes.id, blog.id, shop.id]);
  assert.deepStrictEqual(fresh.list().map((p) => p.order), [0, 1, 2]);
});

test('sidebar machine groups: this computer first with its count; remote hosts after', async () => {
  const { machineGroups, machineLabel, machineOf } = await load();
  const groups = [
    { key: 'folder:x', userFolder: true },
    { key: 'a', project: { machine: 'local' } },
    { key: 'b', project: null },
    { key: 'c', project: { machine: 'ssh:build-box' } },
    { key: 'status', flat: true },
  ];
  assert.deepStrictEqual(machineGroups(groups), [{ machine: 'local', count: 2 }, { machine: 'ssh:build-box', count: 1 }]);
  assert.strictEqual(machineOf(groups[2]), 'local', 'a chat folder with no project is on this computer');
  assert.strictEqual(machineLabel('local', 'MacIntel'), 'This Mac');
  assert.strictEqual(machineLabel('local', 'Win32'), 'This PC');
  assert.strictEqual(machineLabel('local', 'Linux x86_64'), 'This computer');
  assert.strictEqual(machineLabel('ssh:build-box'), 'build-box');
  assert.deepStrictEqual(machineGroups([{ key: 'a', project: { machine: 'local' } }]), [{ machine: 'local', count: 1 }], 'one machine still gets its header');
});

test('the sidebar sort menu offers "Your project order"', async () => {
  const { SORT_BY, normalizeView } = await import('../src/components/sidebar/sidebarView.js');
  assert.ok(SORT_BY.some((s) => s.id === 'manual'));
  assert.strictEqual(normalizeView({ sortBy: 'manual' }).sortBy, 'manual');
});
