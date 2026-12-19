'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 58: the project store (add a folder, clone, start new; hide, groups,
// settings, order, remove). Temp folders only; nothing in the real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-proj-'));
process.env.AUTOBOT_HOME = path.join(base, 'home');
const ps = require('../electron/projects-store');
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const git = (cwd, ...a) => execFileSync('git', a, { cwd, stdio: 'pipe', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' } });

test('names and parent folders: every refusal has a plain message', () => {
  assert.strictEqual(ps.nameProblem(''), 'Name cannot be empty.');
  assert.strictEqual(ps.nameProblem('a/b'), 'Name cannot contain slashes.');
  assert.strictEqual(ps.nameProblem('..'), 'Name cannot be "." or "..".');
  assert.strictEqual(ps.nameProblem('shop'), '');
  assert.match(ps.parentProblem('relative/dir'), /full path/);
  assert.match(ps.parentProblem(path.join(base, 'nope')), /does not exist/);
  assert.strictEqual(ps.parentProblem(base), '');
  // A typed "~/…" is the home folder, as in a shell (hand test 20:40).
  assert.strictEqual(ps.expandHome('~/code/x'), path.join(os.homedir(), 'code', 'x'));
  assert.strictEqual(ps.expandHome('~'), os.homedir());
  assert.strictEqual(ps.expandHome('/abs/~x'), '/abs/~x');
});

test('three ways in: a folder, a new project, a clone', async () => {
  const plain = path.join(base, 'notes'); fs.mkdirSync(plain);
  const a = await ps.addFolder(plain);
  assert.ok(a.ok); assert.strictEqual(a.project.git, false); assert.strictEqual(a.project.name, 'notes');
  assert.match((await ps.addFolder('relative')).error, /full path/);
  assert.match((await ps.addFolder(path.join(base, 'missing'))).error, /does not exist/);

  const n = await ps.createNew('shop', base);
  assert.ok(n.ok, n.error);
  assert.strictEqual(n.project.git, true);
  assert.ok(fs.existsSync(path.join(base, 'shop', 'README.md')));
  assert.match(execFileSync('git', ['log', '--oneline'], { cwd: path.join(base, 'shop') }).toString(), /Start the project/);
  assert.match((await ps.createNew('shop', base)).error, /already exists/);
  assert.match((await ps.createNew('', base)).error, /empty/);

  const c = await ps.cloneRepo(`file://${path.join(base, 'shop')}`, base, 'shop-copy');
  assert.ok(c.ok, c.error);
  assert.strictEqual(c.project.git, true);
  fs.mkdirSync(path.join(base, 'busy')); fs.writeFileSync(path.join(base, 'busy', 'x'), '1');
  assert.match((await ps.cloneRepo(`file://${path.join(base, 'shop')}`, base, 'busy')).error, /not empty/);
  assert.match((await ps.cloneRepo('not a url', base)).error, /git URL/);
  assert.match((await ps.cloneRepo(`file://${path.join(base, 'no-such-repo')}`, base, 'x1')).error, /Clone failed/);

  // A subfolder of a repository is the repository; adding it twice keeps one row.
  fs.mkdirSync(path.join(base, 'shop', 'src'));
  const again = await ps.addFolder(path.join(base, 'shop', 'src'));
  assert.strictEqual(again.project.path, fs.realpathSync(path.join(base, 'shop')));
  assert.strictEqual(ps.list().filter((p) => p.name === 'shop').length, 1);
  void git;
});

test('hide and show, groups, settings, order, remove (files stay), a moved folder', async () => {
  const shop = ps.list().find((p) => p.name === 'shop');
  assert.ok(ps.setHidden(shop.id, true).ok);
  assert.strictEqual(ps.list({ includeHidden: false }).some((p) => p.id === shop.id), false);
  ps.setHidden(shop.id, false);
  assert.ok(ps.setGroup(shop.id, 'Clients').ok);
  assert.deepStrictEqual(ps.groups(), ['Clients']);
  const s = ps.setSettings(shop.id, { model: 'claude-opus-5-5', swarm: true, setupScript: 'npm ci', env: { PORT: 3100, 'bad key': 'x' }, other: 'ignored' });
  assert.deepStrictEqual(s.project.settings, { model: 'claude-opus-5-5', swarm: true, setupScript: 'npm ci', env: { PORT: '3100' }, branchPrefix: '', baseBranch: '', permissions: '' });
  assert.match(ps.rename(shop.id, 'a/b').error, /slashes/);
  const ids = ps.list().map((p) => p.id).reverse();
  ps.reorder(ids);
  assert.deepStrictEqual(ps.list().map((p) => p.id), ids);
  const notes = ps.list().find((p) => p.name === 'notes');
  fs.renameSync(notes.path, `${notes.path}-moved`);
  assert.strictEqual(ps.list().find((p) => p.id === notes.id).missing, true, 'a moved folder is flagged');
  assert.ok(ps.remove(notes.id).ok);
  assert.ok(fs.existsSync(`${notes.path}-moved`), 'removing a project never deletes files');
  assert.strictEqual(ps.remove('nope').ok, false);
  // Folders chats used are offered only while they still exist (hand test 20:38: 106 offered, some long gone).
  assert.deepStrictEqual(ps.existing([base, path.join(base, 'gone'), 'relative', `${notes.path}-moved`, path.join(base, 'busy', 'x')]), [base, `${notes.path}-moved`]);
});

test('wired: IPC, preload, the Projects page, the sidebar', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  const pre = read('electron', 'preload.js');
  for (const [ch, fn] of [['list', 'projectsList'], ['addFolder', 'projectsAddFolder'], ['clone', 'projectsClone'], ['create', 'projectsCreate'], ['setHidden', 'projectsSetHidden'], ['setSettings', 'projectsSetSettings'], ['remove', 'projectsRemove'], ['existing', 'projectsExisting']]) {
    assert.match(ipc, new RegExp(`ipcMain\\.handle\\('projects:${ch}'`));
    assert.match(pre, new RegExp(`  ${fn}: `));
  }
  const page = read('src', 'components', 'projects', 'ProjectsPage.jsx');
  for (const t of ['Open a folder', 'Clone a repository', 'Start a new project', 'Folder not found: it was moved or deleted.', 'Remove from Akron? Files stay', 'Hidden projects (', 'No projects yet.', 'Setup script (runs once in every new workspace)', 'Folders your chats use (', 'aria-label="Folder path"', 'aria-label="Put it in (folder path)"', 'autobot:projects:lastParent', 'form.cloneName', "import { tildePath } from '../../utils/homePath.js'", 'className="prj-confirm"', '>Cancel</button>']) assert.ok(page.includes(t), t);
  const app = read('src', 'App.jsx');
  assert.match(app, /<ProjectsPage\n/);
  // Hand test 20:27: the page was empty while the sidebar showed projects from chats,
  // and a project added on the page reached the sidebar only after leaving the page.
  assert.match(app, /chatFolders=\{chatFolders\}/);
  assert.match(app, /onChanged=\{onProjectsChanged\}/);
  // Moved into hooks/useStoreProjects.js (App.jsx line budget); still a stable callback.
  assert.match(app, /onProjectsChanged,[^\n]*= useStoreProjects\(panel\)/);
  assert.match(read('src', 'hooks', 'useStoreProjects.js'), /const adopt = useCallback\([\s\S]*onProjectsChanged: adopt/, 'stable, or the page reloads in a loop');
  // Your projects come first; the suggestions after them (hand test 20:38: an added project sat under 106 rows).
  assert.ok(page.indexOf('{groups.map(([g, list])') < page.indexOf('data-testid="projects-from-chats"'), 'projects before suggestions');
  assert.match(app, /hiddenProjectPaths=\{storeProjects\.filter\(\(p\) => p\.hidden\)/);
  assert.match(read('src', 'components', 'sidebar', 'ProjectsSidebar.jsx'), /Hidden projects \(\{hiddenProjectPaths\.length\}\)/);
});
