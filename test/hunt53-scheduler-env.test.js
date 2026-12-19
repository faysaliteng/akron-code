'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Hunt 53: scheduler update() (cadence away from cron, time-zone change), runNow's lost result, devcontainer
// log masking and config-change recreation, environments' host-server toggle vs. a concurrent save, and the SSH
// fileAtHead with the default '~' cwd. Every docker / ssh process is a fake; nothing touches the real ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const { EventEmitter } = require('node:events');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h53-')));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(tmp, 'environments.json');
process.env.SSH_AUTH_SOCK = path.join(tmp, 'fake-agent.sock');
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });

// ---- fake ssh2 (as environments-rehunt17): every exec'd command runs in a local shell with HOME = a temp home ----
const fake = { execs: [], handler: null };
class FakeStream extends EventEmitter { constructor() { super(); this.stderr = new EventEmitter(); } signal() {} close() {} }
class FakeClient extends EventEmitter {
  connect() { setImmediate(() => this.emit('ready')); }
  end() {}
  exec(cmd, cb) {
    fake.execs.push(cmd);
    const stream = new FakeStream();
    setImmediate(() => { cb(null, stream); if (fake.handler) fake.handler(cmd, stream); });
  }
}
const realSsh2 = require('ssh2');
require.cache[require.resolve('ssh2')].exports = { ...realSsh2, Client: FakeClient };

const schedMod = require('../electron/scheduler');
const dc = require('../electron/devcontainer');
const environments = require('../electron/environments');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function mkSched(extra = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'sched-')));
  return { dir, s: schedMod.createScheduler({ dataDir: dir, durableFile: path.join(dir, '.d.json'), ...extra }) };
}
const onDisk = (s, id) => JSON.parse(fs.readFileSync(s.TASKS_FILE, 'utf8')).tasks.find((t) => t.id === id);

// ---------------------------------------------------------------- 1. cadence away from cron
test('update: moving a cron task to daily without cron:null drops the cron (no silent revert)', () => {
  const { s } = mkSched();
  const c = s.create({ prompt: 'p', name: 'cron task', cron: '*/5 * * * *', permissionMode: 'plan' });
  assert.equal(c.ok, true);
  assert.equal(c.task.cadence, 'cron');
  const u = s.update(c.task.id, { cadence: 'daily', time: '10:00' });
  assert.equal(u.ok, true);
  assert.equal(u.task.cadence, 'daily');
  assert.equal(u.task.cron, null);
  assert.equal(u.task.cronExpression, null);
  assert.equal(u.task.time, '10:00');
  assert.match(u.task.schedule, /^daily at 10:00/);
  const saved = onDisk(s, c.task.id);
  assert.equal(saved.cadence, 'daily');
  assert.equal(saved.cron, null);
  assert.equal(saved.triggers[0].cadence, 'daily');
  assert.equal(saved.triggers[0].cron, null);
  // and the next slot is a 10:00 slot, not a 5-minute one
  const d = new Date(saved.nextRunAt);
  assert.equal(d.getMinutes(), 0);
  assert.equal(d.getHours(), 10);
});

test('update: a cron patch still wins, and cadence:"cron" with a new expression keeps working', () => {
  const { s } = mkSched();
  const c = s.create({ prompt: 'p', name: 'c2', cron: '0 9 * * 1', permissionMode: 'plan' });
  const u = s.update(c.task.id, { cadence: 'cron', cron: '0 8 * * 2' });
  assert.equal(u.ok, true);
  assert.equal(u.task.cadence, 'cron');
  assert.equal(u.task.cron, '0 8 * * 2');
  const u2 = s.update(c.task.id, { name: 'renamed' }); // an unrelated patch leaves the cron alone
  assert.equal(u2.task.cron, '0 8 * * 2');
  assert.equal(u2.task.cadence, 'cron');
});

// ---------------------------------------------------------------- 2. time-zone change recomputes in the new zone
test('update: a timeZone-only patch recomputes nextRunAt in the new zone', () => {
  const { s } = mkSched();
  const c = s.create({ prompt: 'p', name: 'tz', cadence: 'daily', time: '10:00', timeZone: 'UTC', permissionMode: 'plan' });
  assert.equal(c.ok, true);
  const before = onDisk(s, c.task.id);
  assert.equal(before.triggers[0].timeZone, 'UTC');
  assert.equal(new Date(before.nextRunAt).getUTCHours(), 10);
  const u = s.update(c.task.id, { timeZone: 'Asia/Tokyo' });
  assert.equal(u.ok, true);
  const after = onDisk(s, c.task.id);
  assert.equal(after.timeZone, 'Asia/Tokyo');
  assert.equal(after.triggers[0].timeZone, 'Asia/Tokyo', 'the trigger carries the new zone');
  assert.notEqual(after.nextRunAt, before.nextRunAt);
  assert.equal(new Date(after.nextRunAt).getUTCHours(), 1, '10:00 Tokyo is 01:00 UTC');
});

test('update: a timeZone patch keeps a multi-trigger list and re-zones every schedule trigger', () => {
  const { s } = mkSched();
  const c = s.create({ prompt: 'p', name: 'multi', permissionMode: 'plan', timeZone: 'UTC', triggers: [
    { type: 'schedule', cadence: 'daily', time: '10:00' },
    { type: 'schedule', cadence: 'weekly', dayOfWeek: 1, time: '09:00' },
    { type: 'manual' },
  ] });
  assert.equal(c.ok, true);
  const u = s.update(c.task.id, { timeZone: 'Europe/Warsaw' });
  assert.equal(u.ok, true);
  const t = onDisk(s, c.task.id);
  assert.equal(t.triggers.length, 3);
  assert.deepEqual(t.triggers.filter((x) => x.type === 'schedule').map((x) => x.timeZone), ['Europe/Warsaw', 'Europe/Warsaw']);
});

// ---------------------------------------------------------------- 6. runNow: a result that cannot be saved is kept
test('runNow: an ETASKSIO after the run keeps the result, records it later, and a once task is switched off', async () => {
  const { s } = mkSched();
  const c = s.create({ prompt: 'p', name: 'once', fireAt: Date.now() + 60 * 60 * 1000, permissionMode: 'plan' });
  assert.equal(c.ok, true);
  const id = c.task.id;
  const events = [];
  let runs = 0;
  let snapshot = '';
  s.start(async () => {
    runs++;
    // While the run goes, the tasks file and its .bak become unreadable (I/O error, not "no tasks").
    snapshot = fs.readFileSync(s.TASKS_FILE, 'utf8');
    fs.rmSync(s.TASKS_FILE); fs.mkdirSync(s.TASKS_FILE);
    fs.rmSync(s.TASKS_FILE + '.bak', { force: true }); fs.mkdirSync(s.TASKS_FILE + '.bak');
    return { output: 'done' };
  }, (ev) => events.push(ev));
  try {
    const r = await s.runNow(id);
    assert.equal(r.ok, true, 'the run itself succeeded');
    assert.equal(r.saved, false, 'its record is pending');
    assert.equal(runs, 1);
    assert.ok(events.some((e) => e.type === 'ran' && e.saved === false));
    // the file comes back: the next tick writes the pending record
    fs.rmdirSync(s.TASKS_FILE); fs.rmdirSync(s.TASKS_FILE + '.bak');
    fs.writeFileSync(s.TASKS_FILE, snapshot);
    await s.tick();
    const t = onDisk(s, id);
    assert.equal(t.runCount, 1, 'the run is in the history');
    assert.equal(t.runs.length, 1);
    assert.equal(t.runs[0].trigger, 'manual');
    assert.equal(t.enabled, false, 'a once task does not run a second time');
    assert.equal(t.nextRunAt, null);
    assert.ok(events.some((e) => e.type === 'ran-saved' && e.taskId === id));
    // and nothing runs it again
    await s.tick();
    assert.equal(runs, 1);
  } finally { s.stop(); }
});

test('runNow: with a healthy file the record is saved at once (recurring task gets its next slot)', async () => {
  const { s } = mkSched();
  const c = s.create({ prompt: 'p', name: 'rec', cadence: 'every', everyMinutes: 30, permissionMode: 'plan' });
  s.start(async () => ({ output: 'ok' }), null);
  try {
    const r = await s.runNow(c.task.id);
    assert.equal(r.ok, true);
    assert.equal(r.saved, true);
    const t = onDisk(s, c.task.id);
    assert.equal(t.runCount, 1);
    assert.equal(t.enabled, true);
    assert.ok(t.nextRunAt > Date.now() + 25 * 60 * 1000);
  } finally { s.stop(); }
});

// ---------------------------------------------------------------- 3. devcontainer log masking
test('logArgs masks --build-arg, --env=, -e=, --secret and secret-looking KEY=VALUE arguments', () => {
  const out = dc.logArgs([
    'build', '--build-arg', 'GITHUB_TOKEN=ghp_abc', '--build-arg=NPM_TOKEN=npm_x', '--build-arg', 'NODE_VERSION=22',
    'run', '-e', 'FOO=bar', '--env=API_KEY=k1', '-e=DB_PASSWORD=p', '--env', 'HOME=/h',
    '--secret', 'id=mytoken,src=/tmp/t', '--secret=id=other,src=/x',
    'AWS_SECRET_ACCESS_KEY=aws', 'MY_PASS=p', 'PGPASSWORD=p', 'AUTH_TOKEN=t', 'PATH=/usr/bin', '--label', 'akron=1', 'image:1',
  ]);
  assert.deepEqual(out, [
    'build', '--build-arg', 'GITHUB_TOKEN=***', '--build-arg=NPM_TOKEN=***', '--build-arg', 'NODE_VERSION=***',
    'run', '-e', 'FOO=***', '--env=API_KEY=***', '-e=DB_PASSWORD=***', '--env', 'HOME=***',
    '--secret', 'id=***', '--secret=id=***',
    'AWS_SECRET_ACCESS_KEY=***', 'MY_PASS=***', 'PGPASSWORD=***', 'AUTH_TOKEN=***', 'PATH=/usr/bin', '--label', 'akron=1', 'image:1',
  ]);
  assert.ok(!out.join(' ').includes('ghp_abc'));
});

test('up(): the build and run command lines in the log carry no build-arg or env values', async () => {
  const dir = project({ build: { dockerfile: 'Dockerfile', args: { GITHUB_TOKEN: '${localEnv:GITHUB_TOKEN}' } }, containerEnv: { API_KEY: 'sk-live-xyz' } }, { '.devcontainer/Dockerfile': 'FROM scratch\n' });
  const run = fakeRun([[/ run -d /, { stdout: 'c'.repeat(64) + '\n' }]]);
  const log = [];
  const r = await dc.up(dir, { run, cliInfo: CLI, onLog: (s) => log.push(s), env: { GITHUB_TOKEN: 'ghp_secret_value' } });
  assert.equal(r.started, true);
  const text = log.join('');
  assert.ok(!text.includes('ghp_secret_value'), text);
  assert.ok(!text.includes('sk-live-xyz'), text);
  assert.match(text, /--build-arg GITHUB_TOKEN=\*\*\*/);
  assert.match(text, /-e API_KEY=\*\*\*/);
});

// ---------------------------------------------------------------- 4. devcontainer: changed settings recreate
let projN = 0;
function project(json, files = {}) {
  const dir = path.join(tmp, `proj-${++projN}`);
  fs.mkdirSync(path.join(dir, '.devcontainer'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.devcontainer', 'devcontainer.json'), JSON.stringify(json, null, 2));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
  // A dev container runs only after the folder allowed it (project-trust); the refusal itself is tested elsewhere.
  require('../electron/project-trust').approve(dir, [{ kind: 'devcontainer' }]);
  return dir;
}
function fakeRun(rules = []) {
  const calls = [];
  const run = async (cmd, args) => {
    const line = [path.basename(cmd), ...args].join(' ');
    calls.push(line);
    for (const [re, res] of rules) if (re.test(line)) { const r = typeof res === 'function' ? res(line) : res; return { code: 0, stdout: '', stderr: '', ...r }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  run.calls = calls;
  return run;
}
const CLI = { cli: 'docker', path: '/usr/local/bin/docker' };
const OLD = 'a'.repeat(64);
const NEW = 'b'.repeat(64);

test('up(): a new container carries the config fingerprint label and the fingerprint follows the settings', async () => {
  const dir = project({ image: 'node:22', containerEnv: { A: '1' } });
  const run = fakeRun([[/ run -d /, { stdout: NEW + '\n' }]]);
  const r = await dc.up(dir, { run, cliInfo: CLI });
  const fp = dc.configFingerprint(r.config);
  assert.match(fp, /^[0-9a-f]{16}$/);
  const runLine = run.calls.find((l) => / run -d /.test(l));
  assert.ok(runLine.includes(`--label ${dc.CONFIG_LABEL}=${fp}`), runLine);
  // a different env / image / mounts / ports / runArgs / Dockerfile gives a different fingerprint
  const cfg = r.config;
  for (const change of [{ containerEnv: { A: '2' } }, { image: 'node:20' }, { mounts: ['type=volume,source=v,target=/v'] }, { ports: ['127.0.0.1:3000:3000'] }, { runArgs: ['--cpus=2'] }]) {
    assert.notEqual(dc.configFingerprint({ ...cfg, ...change }), fp, JSON.stringify(change));
  }
  const dfile = path.join(dir, 'Dockerfile');
  fs.writeFileSync(dfile, 'FROM a\n');
  const f1 = dc.configFingerprint({ ...cfg, source: 'dockerfile', dockerfile: dfile, image: '' });
  fs.writeFileSync(dfile, 'FROM b\n');
  assert.notEqual(dc.configFingerprint({ ...cfg, source: 'dockerfile', dockerfile: dfile, image: '' }), f1, 'Dockerfile bytes count');
});

test('up(): a container made from other settings is stopped, removed (volumes kept) and created again', async () => {
  const dir = project({ image: 'node:22', containerEnv: { A: '1' }, postCreateCommand: 'npm ci' });
  const run = fakeRun([
    [/ ps -a -q /, { stdout: OLD + '\n' }],
    [new RegExp(` inspect -f {{index .Config.Labels "${dc.CONFIG_LABEL}"}} `), { stdout: 'deadbeefdeadbeef\n' }],
    [/ inspect -f {{.State.Running}} /, { stdout: 'true\n' }],
    [/ run -d /, { stdout: NEW + '\n' }],
  ]);
  const log = [];
  const r = await dc.up(dir, { run, cliInfo: CLI, previous: { postCreateFor: OLD }, onLog: (s) => log.push(s) });
  const calls = run.calls;
  const iStop = calls.findIndex((l) => l === `docker stop ${OLD}`);
  const iRm = calls.findIndex((l) => l === `docker rm ${OLD}`);
  const iRun = calls.findIndex((l) => / run -d /.test(l));
  assert.ok(iStop >= 0 && iRm > iStop && iRun > iRm, calls.join('\n'));
  assert.ok(!calls.some((l) => /docker rm (-v|--volumes) /.test(l)), 'volumes are kept');
  assert.ok(!calls.some((l) => l === `docker start ${OLD}`));
  assert.equal(r.profile.containerId, NEW);
  assert.equal(r.started, true);
  assert.match(log.join(''), /settings changed since container aaaaaaaaaaaa was created/);
  // create-time commands run again for the new container
  assert.ok(calls.some((l) => l.startsWith(`docker exec`) && l.includes(NEW) && l.includes('npm ci')), calls.join('\n'));
  assert.equal(r.profile.postCreateFor, NEW);
});

test('up(): a container with the same fingerprint is reused, and a legacy one without the label too', async () => {
  const dir = project({ image: 'node:22', containerEnv: { A: '1' } });
  const fp = dc.configFingerprint(dc.loadConfig(dir).config);
  for (const label of [fp, '']) {
    const run = fakeRun([
      [/ ps -a -q /, { stdout: OLD + '\n' }],
      [new RegExp(` inspect -f {{index .Config.Labels "${dc.CONFIG_LABEL}"}} `), { stdout: label + '\n' }],
      [/ inspect -f {{.State.Running}} /, { stdout: 'true\n' }],
    ]);
    const log = [];
    const r = await dc.up(dir, { run, cliInfo: CLI, previous: { postCreateFor: OLD }, onLog: (s) => log.push(s) });
    assert.ok(!run.calls.some((l) => / rm /.test(l) || / stop /.test(l) || / run -d /.test(l)), run.calls.join('\n'));
    assert.equal(r.profile.containerId, OLD);
    assert.equal(r.started, false);
    assert.match(log.join(''), /Reusing container aaaaaaaaaaaa/);
    if (!label) assert.match(log.join(''), /created before Akron tracked its settings/);
  }
});

// ---------------------------------------------------------------- 5. host-server toggle vs. a concurrent save
test('toggleHostServer: a profile saved while the server starts is not overwritten by the stale config', async () => {
  const rs = require('../electron/remote-server');
  const real = rs.createRemoteServer;
  let release;
  const gate = new Promise((r) => { release = r; });
  rs.createRemoteServer = () => ({
    start: async () => { await gate; return { ok: true, port: 45873, url: 'http://127.0.0.1:45873', token: 't' }; },
    stop: async () => {},
  });
  try {
    const toggling = environments.toggleHostServer(true, { port: 45873 });
    await sleep(20); // the toggle has read the config and is waiting on start()
    const saved = environments.saveSshProfile({ id: 'h53_box', host: '192.0.2.10', username: 'dev', authMethod: 'agent' });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    assert.equal(environments.setActive({ kind: 'ssh', id: 'h53_box' }).ok, true);
    release();
    const r = await toggling;
    assert.equal(r.ok, true);
    const cfg = JSON.parse(fs.readFileSync(process.env.AUTOBOT_ENVIRONMENTS_FILE, 'utf8'));
    assert.ok(cfg.sshProfiles.some((p) => p.id === 'h53_box'), 'the profile saved meanwhile survives');
    assert.deepEqual({ kind: cfg.active.kind, id: cfg.active.id }, { kind: 'ssh', id: 'h53_box' }, 'so does the activation');
    assert.equal(cfg.hostServer.enabled, true);
    assert.equal(cfg.hostServer.port, 45873);
    // the same on the way down
    const stopping = environments.toggleHostServer(false);
    const saved2 = environments.saveSshProfile({ id: 'h53_two', host: '198.51.100.7', username: 'dev', authMethod: 'agent' });
    assert.equal(saved2.ok, true);
    await stopping;
    const cfg2 = JSON.parse(fs.readFileSync(process.env.AUTOBOT_ENVIRONMENTS_FILE, 'utf8'));
    assert.ok(cfg2.sshProfiles.some((p) => p.id === 'h53_two'));
    assert.ok(cfg2.sshProfiles.some((p) => p.id === 'h53_box'));
    assert.equal(cfg2.hostServer.enabled, false);
  } finally {
    rs.createRemoteServer = real;
    await environments.toggleHostServer(false);
    environments.setActive({ kind: 'local', id: '' });
  }
});

// ---------------------------------------------------------------- 7. SSH fileAtHead with the default '~' cwd
let n = 0;
const newProfile = () => ({ id: 'h53q' + (++n), host: '203.0.113.' + n, username: 'dev', authMethod: 'agent' });
function localShell(home) {
  return (cmd, stream) => {
    const r = cp.spawnSync('sh', ['-c', cmd], { env: { ...process.env, HOME: home }, encoding: 'utf8' });
    if (r.stdout) stream.emit('data', Buffer.from(r.stdout));
    if (r.stderr) stream.stderr.emit('data', Buffer.from(r.stderr));
    stream.emit('close', r.status == null ? 1 : r.status);
  };
}
function mkRepo() {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(tmp, 'home-')));
  const repo = path.join(home, 'proj');
  fs.mkdirSync(path.join(repo, 'sub'), { recursive: true });
  const git = (...a) => cp.execFileSync('git', a, { cwd: repo, env: { ...process.env, HOME: home, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }, encoding: 'utf8' });
  git('init', '-q'); git('checkout', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'sub', 'f.txt'), 'old content\n');
  git('add', '.'); git('commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(repo, 'sub', 'f.txt'), 'new content\n');
  fs.writeFileSync(path.join(repo, 'sub', 'untracked.txt'), 'brand new\n');
  return { home, repo };
}
async function gitOp(home, op, payload) {
  environments.closeSshPool(); fake.execs.length = 0;
  fake.handler = localShell(home);
  try { return await environments._internal.sshGitOp(newProfile(), op, payload); } finally { environments.closeSshPool(); fake.handler = null; }
}

test('sshGitOp fileAtHead: an absolute path with the default ~ cwd returns the HEAD version', async () => {
  const { home, repo } = mkRepo();
  const r = await gitOp(home, 'fileAtHead', { cwd: '~', path: path.join(repo, 'sub', 'f.txt') });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.content, 'old content\n');
  assert.equal(r.existsAtHead, true);
  assert.ok(!fake.execs[0].includes('..'), fake.execs[0]);
  // the same without any cwd, and from a cwd that is the repo itself
  assert.equal((await gitOp(home, 'fileAtHead', { path: path.join(repo, 'sub', 'f.txt') })).content, 'old content\n');
  assert.equal((await gitOp(home, 'fileAtHead', { cwd: repo, path: path.join(repo, 'sub', 'f.txt') })).content, 'old content\n');
  // a relative path still resolves against cwd
  assert.equal((await gitOp(home, 'fileAtHead', { cwd: repo, path: 'sub/f.txt' })).content, 'old content\n');
});

test('sshGitOp fileAtHead: a file not at HEAD is empty-but-ok; a git failure is reported, not an empty file', async () => {
  const { home, repo } = mkRepo();
  const u = await gitOp(home, 'fileAtHead', { cwd: '~', path: path.join(repo, 'sub', 'untracked.txt') });
  assert.equal(u.ok, true);
  assert.equal(u.content, '');
  assert.equal(u.existsAtHead, false);
  fs.mkdirSync(path.join(home, 'norepo'));
  fs.writeFileSync(path.join(home, 'norepo', 'x.txt'), 'x');
  const bad = await gitOp(home, 'fileAtHead', { cwd: '~', path: path.join(home, 'norepo', 'x.txt') });
  assert.equal(bad.ok, false);
  assert.match(bad.error, /not a git repository|fatal/i);
  assert.equal(bad.content, '');
});
