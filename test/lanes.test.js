'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Lanes: a Swarm worker's worktree can run the project (dependencies, private
// .env and database, its own port, setup hooks), and none of that can be
// committed by the worker.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const lanes = require('../electron/lanes');
const git = require('../electron/git');

const sh = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function makeProject() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-lane-')));
  const repo = path.join(root, 'shop');
  fs.mkdirSync(path.join(repo, 'data'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'node_modules', 'left-pad'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'web', 'node_modules', 'react'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'shop', scripts: { start: 'node server.js' } }));
  fs.writeFileSync(path.join(repo, 'web', 'package.json'), JSON.stringify({ name: 'web' }));
  fs.writeFileSync(path.join(repo, 'server.js'), 'require("http").createServer().listen(process.env.PORT || 3000);\n');
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n.env\n*.db\n');
  fs.writeFileSync(path.join(repo, '.env'), 'SECRET=abc\nPORT=3000\n');
  fs.writeFileSync(path.join(repo, '.env.example'), 'SECRET=\n');
  fs.writeFileSync(path.join(repo, 'data', 'app.db'), 'SQLite format 3\u0000fake');
  fs.writeFileSync(path.join(repo, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;');
  fs.writeFileSync(path.join(repo, 'web', 'node_modules', 'react', 'index.js'), 'module.exports = 2;');
  fs.mkdirSync(path.join(repo, '.akron'));
  fs.writeFileSync(path.join(repo, '.akron', 'worktree.json'), JSON.stringify({ setup: ['echo ready > .lane-ready'] }));
  fs.appendFileSync(path.join(repo, '.gitignore'), '.lane-ready\n');
  sh(repo, 'init', '-q');
  sh(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'add', '-A');
  sh(repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'start');
  const wt = path.join(root, 'lane-1');
  sh(repo, 'worktree', 'add', '-q', '-b', 'swm-test', wt, 'HEAD');
  return { root, repo, wt };
}

test('a lane links dependencies, copies .env and the database, sets its own port and runs the setup hook', async () => {
  const { root, repo, wt } = makeProject();
  try {
    // A bare worktree has none of the ignored files.
    assert.equal(fs.existsSync(path.join(wt, 'node_modules')), false);
    assert.equal(fs.existsSync(path.join(wt, '.env')), false);

    require('../electron/project-trust').approve(repo, null); // the repo's setup scripts need "Allow for this folder"
    const lane = await lanes.prepareLane({ gitRoot: repo, wtDir: wt, index: 3, runHooks: git.runWorktreeHooks });

    assert.deepEqual(lane.linked.sort(), ['node_modules', path.join('web', 'node_modules')].sort());
    assert.equal(fs.lstatSync(path.join(wt, 'node_modules')).isSymbolicLink(), true);
    assert.equal(fs.readFileSync(path.join(wt, 'node_modules', 'left-pad', 'index.js'), 'utf8'), 'module.exports = 1;');
    assert.ok(fs.existsSync(path.join(wt, 'web', 'node_modules', 'react', 'index.js')));

    assert.ok(lane.copied.includes('.env'));
    assert.ok(!lane.copied.includes('.env.example'), 'tracked example files are already in the worktree');
    assert.deepEqual(lane.databases, [path.join('data', 'app.db')]);
    // The database is a private copy: writing it does not touch the main one.
    fs.writeFileSync(path.join(wt, 'data', 'app.db'), 'changed by worker');
    assert.equal(fs.readFileSync(path.join(repo, 'data', 'app.db'), 'utf8'), 'SQLite format 3\u0000fake');

    assert.ok(lane.port >= 4100, 'port ' + lane.port);
    const env = fs.readFileSync(path.join(wt, '.env'), 'utf8');
    assert.match(env, new RegExp('^PORT=' + lane.port + '$', 'm'));
    assert.match(env, /^SECRET=abc$/m);
    assert.match(fs.readFileSync(path.join(repo, '.env'), 'utf8'), /^PORT=3000$/m, 'the main .env keeps its port');

    assert.equal(lane.hooks.length, 1);
    assert.equal(lane.hooks[0].ok, true);
    assert.ok(fs.existsSync(path.join(wt, '.lane-ready')));

    // Nothing the lane added can be committed by the worker.
    assert.equal(sh(wt, 'status', '--porcelain'), '');
    // "node_modules/" only matches folders, so a local exclude rule covers the links; .gitignore is untouched.
    // Hunt 58: the rule is anchored to the link's place (a bare name hid every nested folder of that name in the main repo).
    assert.match(fs.readFileSync(path.join(repo, '.git', 'info', 'exclude'), 'utf8'), /# Akron lanes[^\n]*\n\/node_modules\n/);
    assert.equal(fs.readFileSync(path.join(repo, '.gitignore'), 'utf8'), 'node_modules/\n.env\n*.db\n.lane-ready\n');
    assert.equal(sh(repo, 'status', '--porcelain'), '', 'the main checkout is unchanged');

    const note = lanes.laneNote(lane);
    assert.match(note, new RegExp('port ' + lane.port));
    assert.match(note, /data\/app\.db are your private copy|data\\app\.db are your private copy/);
    assert.match(note, /do not reinstall or delete them/);
    lanes.releasePort(lane.port);
  } finally {
    try { sh(repo, 'worktree', 'remove', '--force', wt); } catch (_) {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('two lanes started together get different ports', async () => {
  const [a, b] = await Promise.all([lanes.lanePort(0), lanes.lanePort(0)]);
  assert.ok(a && b && a !== b, `${a} vs ${b}`);
  lanes.releasePort(a); lanes.releasePort(b);
});

// 5 Dec (item 47a): a 127.0.0.1-only probe called a port free while a server held it on all
// addresses, so the dev server started there died with EADDRINUSE.
test('a port held on all addresses, or on 127.0.0.1 alone, is not free', async () => {
  const net = require('node:net');
  for (const host of ['', '127.0.0.1']) {
    const held = net.createServer();
    await new Promise((r) => held.listen(host ? { port: 0, host } : { port: 0 }, r));
    const port = held.address().port;
    try {
      const got = await lanes.freePort(port, 3);
      assert.ok(got !== port, `port ${port} held on ${host || 'all addresses'} was handed out`);
    } finally { await new Promise((r) => held.close(r)); }
  }
});

test('files a project does not ignore are never linked or copied', async () => {
  const { root, repo, wt } = makeProject();
  try {
    // Un-ignore .env in this project: it must not be copied into the lane.
    fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n*.db\n.lane-ready\n');
    const lane = await lanes.prepareLane({ gitRoot: repo, wtDir: wt, index: 9 });
    assert.ok(!lane.copied.includes('.env'));
    assert.equal(fs.existsSync(path.join(wt, '.env')), false);
    lanes.releasePort(lane.port);
  } finally {
    try { sh(repo, 'worktree', 'remove', '--force', wt); } catch (_) {}
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('gitRun is asynchronous and time-limited; Swarm no longer blocks on git', async () => {
  const p = lanes.gitRun(['--version'], { encoding: 'utf8' });
  assert.ok(p instanceof Promise);
  assert.match(await p, /git version/);
  await assert.rejects(lanes.gitRun(['definitely-not-a-git-command'], { encoding: 'utf8' }));
  const swarm = fs.readFileSync(path.join(__dirname, '..', 'electron', 'swarm.js'), 'utf8');
  assert.doesNotMatch(swarm, /execFileSync/, 'every git call in swarm.js is asynchronous');
  assert.match(swarm, /lane = await prepareLane\(\{ gitRoot: worktreeInfo\.gitRoot, wtDir: worktreeInfo\.wtDir/);
  assert.match(swarm, /laneNote\(lane\)/);
});
