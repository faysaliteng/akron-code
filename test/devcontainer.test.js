'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Dev containers (Cursor parity, 11 Dec 2026): config parsing, docker/podman argv, CLI detection
// and its errors, container reuse, path mapping, and the `container` environment kind. Every
// process is a fake: no docker, podman or container is ever started here.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-dc-'));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(tmp, 'environments.json');
const dc = require('../electron/devcontainer');
const environments = require('../electron/environments');
const execEnv = require('../electron/exec-env');

const trustStore = require('../electron/project-trust');
// Since rehunt 5 every dev container config from a folder needs one approval, so these tests approve what is on disk first.
const dcUp = (dir, opts) => { try { trustStore.approve(dir, [{ kind: 'devcontainer' }]); } catch (_) {} return dc.up(dir, opts); };

const proj = path.join(tmp, 'my-app');
fs.mkdirSync(path.join(proj, '.devcontainer'), { recursive: true });
const write = (rel, text) => fs.writeFileSync(path.join(proj, rel), text);

/** A fake `run`: answers by the first matching rule, records every call. */
function fakeRun(rules) {
  const calls = [];
  const run = async (cmd, args, opts = {}) => {
    calls.push({ cmd, args });
    const line = [path.basename(cmd), ...args].join(' ');
    for (const [re, res] of rules) if (re.test(line)) { const r = typeof res === 'function' ? res(line) : res; if (r.stdout && opts.onData) opts.onData(r.stdout); return { stdout: '', stderr: '', ...r }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  run.calls = calls;
  return run;
}

test('finds .devcontainer/devcontainer.json first, then .devcontainer.json', () => {
  const d = fs.mkdtempSync(path.join(tmp, 'find-'));
  assert.equal(dc.findConfig(d), '');
  fs.writeFileSync(path.join(d, '.devcontainer.json'), '{}');
  assert.equal(dc.findConfig(d), path.join(d, '.devcontainer.json'));
  fs.mkdirSync(path.join(d, '.devcontainer'));
  fs.writeFileSync(path.join(d, '.devcontainer', 'devcontainer.json'), '{}');
  assert.equal(dc.findConfig(d), path.join(d, '.devcontainer', 'devcontainer.json'));
});

test('image config with comments, ports, commands, users, env and mounts', () => {
  write('.devcontainer/devcontainer.json', `{
    // JSONC: comments and trailing commas are fine
    "name": "Node app",
    "image": "mcr.microsoft.com/devcontainers/javascript-node:20",
    "forwardPorts": [3000, "db:5432", 70000],
    "appPort": ["8080:80"],
    "postCreateCommand": "npm ci",
    "postStartCommand": ["node", "-v"],
    "remoteUser": "node",
    "containerEnv": { "FOO": "\${localWorkspaceFolderBasename}", "bad key": "x" },
    "remoteEnv": { "PATH_EXTRA": "/opt/bin" },
    "mounts": ["source=cache,target=/cache,type=volume", { "source": "\${localEnv:HOME}", "target": "/host-home", "type": "bind" }],
    "runArgs": ["--cap-add=SYS_PTRACE"],
    "features": { "ghcr.io/devcontainers/features/go:1": {} },
  }`);
  const r = dc.loadConfig(proj, { env: { HOME: '/Users/me' } });
  assert.equal(r.ok, true, r.error);
  const c = r.config;
  assert.equal(c.name, 'Node app');
  assert.equal(c.source, 'image');
  assert.equal(c.workspaceFolder, '/workspaces/my-app');
  assert.equal(c.workspaceMount, `type=bind,source=${proj},target=/workspaces/my-app`);
  assert.deepEqual(c.ports, ['127.0.0.1:3000:3000', '8080:80']);
  assert.deepEqual(c.postCreate, [{ shell: 'npm ci' }]);
  assert.deepEqual(c.postStart, [{ argv: ['node', '-v'] }]);
  assert.equal(c.remoteUser, 'node');
  assert.deepEqual(c.containerEnv, { FOO: 'my-app' });
  assert.deepEqual(c.mounts, ['source=cache,target=/cache,type=volume', 'type=bind,source=/Users/me,target=/host-home']);
  assert.deepEqual(c.unsupported, [], 'features are supported since 1.8.1');
  assert.deepEqual(c.features, { 'ghcr.io/devcontainers/features/go:1': {} });
  assert.equal(c.overrideCommand, true);
});

test('lifecycle commands: string, array, object of named commands', () => {
  assert.deepEqual(dc.commandSteps('make'), [{ shell: 'make' }]);
  assert.deepEqual(dc.commandSteps(['a', 'b']), [{ argv: ['a', 'b'] }]);
  assert.deepEqual(dc.commandSteps({ one: 'x', two: ['y', 'z'] }), [{ shell: 'x' }, { argv: ['y', 'z'] }]);
  assert.deepEqual(dc.commandSteps(''), []);
  assert.deepEqual(dc.commandSteps(null), []);
});

test('dockerfile and compose configs; bad configs give clear errors', () => {
  const folder = '/work/api';
  const cfgPath = '/work/api/.devcontainer/devcontainer.json';
  const d = dc.normalizeConfig({ build: { dockerfile: 'Dockerfile', context: '..', args: { V: '1' }, target: 'dev' }, workspaceFolder: '/src' }, { folder, configPath: cfgPath });
  assert.equal(d.source, 'dockerfile');
  assert.equal(d.dockerfile, path.resolve('/work/api/.devcontainer/Dockerfile'));
  assert.equal(d.context, path.resolve('/work/api'));
  assert.deepEqual(d.buildArgs, { V: '1' });
  const old = dc.normalizeConfig({ dockerFile: 'Dockerfile' }, { folder, configPath: cfgPath });
  assert.equal(old.source, 'dockerfile');
  assert.equal(old.context, path.resolve('/work/api/.devcontainer'));
  const c = dc.normalizeConfig({ dockerComposeFile: ['../docker-compose.yml', 'extra.yml'], service: 'app', runServices: ['app', 'db'], workspaceFolder: '/workspace' }, { folder, configPath: cfgPath });
  assert.equal(c.source, 'compose');
  assert.deepEqual(c.composeFiles, [path.resolve('/work/api/docker-compose.yml'), path.resolve('/work/api/.devcontainer/extra.yml')]);
  assert.equal(c.service, 'app');
  assert.equal(dc.normalizeConfig({ dockerComposeFile: 'dc.yml', service: 'x' }, { folder, configPath: cfgPath }).workspaceFolder, '/');
  assert.throws(() => dc.normalizeConfig({ name: 'nothing' }, { folder }), /needs an "image"/);
  assert.throws(() => dc.normalizeConfig({ dockerComposeFile: 'a.yml' }, { folder }), /names no "service"/);
  assert.throws(() => dc.normalizeConfig([], { folder }), /not a JSON object/);
  const bad = fs.mkdtempSync(path.join(tmp, 'bad-'));
  fs.writeFileSync(path.join(bad, '.devcontainer.json'), '{ "image": ');
  const r = dc.loadConfig(bad);
  assert.equal(r.ok, false);
  assert.equal(r.found, true);
  assert.match(r.error, /could not be read/);
});

test('argv: build, run (docker and podman), compose, find, exec, terminal', () => {
  const cfg = dc.normalizeConfig({ build: { dockerfile: 'Dockerfile', args: { A: 'b' } }, forwardPorts: [5173], containerUser: 'dev', remoteUser: 'dev', mounts: ['type=volume,source=x,target=/x'], runArgs: ['--init'], containerEnv: { E: '1' } }, { folder: '/p/web', configPath: '/p/web/.devcontainer/devcontainer.json' });
  const tag = dc.imageTag('/p/web');
  assert.match(tag, /^akron-devcontainer-[0-9a-f]{12}$/);
  assert.deepEqual(dc.buildArgv(cfg), ['build', '-f', path.resolve('/p/web/.devcontainer/Dockerfile'), '-t', tag, '--build-arg', 'A=b', path.resolve('/p/web/.devcontainer')]);
  const run = dc.runArgv(cfg);
  const h = dc.folderHash('/p/web');
  assert.deepEqual(run, ['run', '-d', '--label', `akron.devcontainer=${h}`, '--label', `akron.devcontainer.folder=${path.resolve('/p/web')}`,
    '--mount', `type=bind,source=${path.resolve('/p/web')},target=/workspaces/web`, '-w', '/workspaces/web',
    '-p', '127.0.0.1:5173:5173', '-e', 'E=1', '--mount', 'type=volume,source=x,target=/x', '-u', 'dev', '--init', tag, 'sleep', 'infinity']);
  assert.ok(dc.runArgv(cfg, { cli: 'podman' }).includes('--userns=keep-id'));
  const noKeep = dc.normalizeConfig({ image: 'alpine', overrideCommand: false }, { folder: '/p/web' });
  assert.deepEqual(dc.runArgv(noKeep).slice(-1), ['alpine']);

  const comp = dc.normalizeConfig({ dockerComposeFile: 'dc.yml', service: 'app', runServices: ['db'] }, { folder: '/p/web', configPath: '/p/web/.devcontainer/devcontainer.json' });
  assert.deepEqual(dc.composeArgv(comp), ['compose', '-f', path.resolve('/p/web/.devcontainer/dc.yml'), '-p', `akron_${h}`, 'up', '-d', '--build', 'app', 'db']);
  assert.deepEqual(dc.findArgv(comp), ['ps', '-a', '-q', '--no-trunc', '--filter', `label=com.docker.compose.project=akron_${h}`, '--filter', 'label=com.docker.compose.service=app']);
  assert.deepEqual(dc.findArgv(cfg), ['ps', '-a', '-q', '--no-trunc', '--filter', `label=akron.devcontainer=${h}`]);

  const profile = { containerId: 'abc123', workspaceFolder: '/workspaces/web', user: 'dev', remoteEnv: { X: 'y' } };
  assert.deepEqual(dc.execArgv(profile, 'npm test', { workdir: '/workspaces/web/pkg' }), ['exec', '-i', '-u', 'dev', '-e', 'X=y', '-w', '/workspaces/web/pkg', 'abc123', 'sh', ...dc.loginShellArgv('npm test')]);
  const t = dc.terminalArgv(profile);
  assert.deepEqual(t.slice(0, 4), ['exec', '-it', '-u', 'dev']);
  assert.ok(t.includes('TERM=xterm-256color'));
  assert.equal(t[t.indexOf('-w') + 1], '/workspaces/web');
  assert.match(t[t.length - 1], /exec bash -l/);
  assert.deepEqual(dc.stepArgv(profile, { argv: ['make', 'x'] }).slice(-3), ['abc123', 'make', 'x']);
});

test('path mapping host workspace <-> container workspaceFolder', () => {
  const folder = path.resolve('/p/web');
  assert.equal(dc.toContainerPath(path.join(folder, 'src', 'a'), folder, '/workspaces/web'), '/workspaces/web/src/a');
  assert.equal(dc.toContainerPath(folder, folder, '/workspaces/web'), '/workspaces/web');
  assert.equal(dc.toContainerPath(path.resolve('/elsewhere'), folder, '/workspaces/web'), null);
  assert.equal(dc.toHostPath('/workspaces/web/src/a', folder, '/workspaces/web'), path.join(folder, 'src', 'a'));
  assert.equal(dc.toHostPath('/workspaces/web', folder, '/workspaces/web'), folder);
  assert.equal(dc.toHostPath('/workspaces/webby', folder, '/workspaces/web'), null);
  assert.equal(dc.toHostPath('/etc', folder, '/workspaces/web'), null);
});

test('CLI detection: docker first, then podman; clear errors for none and daemon down', async () => {
  const resolve = (name) => `/usr/local/bin/${name}`;
  let run = fakeRun([[/^docker --version/, { code: 0 }], [/^docker info/, { code: 0 }]]);
  assert.deepEqual(await dc.detectCli({ run, resolve }), { cli: 'docker', path: '/usr/local/bin/docker' });

  run = fakeRun([[/^docker --version/, { code: 0 }], [/^docker info/, { code: 1, stderr: 'Cannot connect to the Docker daemon' }], [/^podman --version/, { code: 0 }], [/^podman info/, { code: 0 }]]);
  assert.deepEqual(await dc.detectCli({ run, resolve }), { cli: 'podman', path: '/usr/local/bin/podman' });

  run = fakeRun([[/^docker --version/, { code: 0 }], [/^docker info/, { code: 1 }]]);
  await assert.rejects(dc.detectCli({ run, resolve: (n) => (n === 'docker' ? '/usr/local/bin/docker' : '') }), (e) => e.code === 'DAEMON_DOWN' && /Docker is installed but not running/.test(e.message));

  await assert.rejects(dc.detectCli({ run, resolve: () => '' }), (e) => e.code === 'NO_CLI' && /Docker or Podman was not found/.test(e.message));
  run = fakeRun([[/--version/, { code: null, error: new Error('ENOENT') }]]);
  await assert.rejects(dc.detectCli({ run, resolve }), (e) => e.code === 'NO_CLI');
});

test('resolveCliPath looks in PATH and the usual install folders', () => {
  const have = new Set(['/opt/homebrew/bin/docker']);
  assert.equal(dc.resolveCliPath('docker', { env: { PATH: '/usr/bin' }, platform: 'darwin', exists: (p) => have.has(p) }), '/opt/homebrew/bin/docker');
  assert.equal(dc.resolveCliPath('podman', { env: { PATH: '/usr/bin' }, platform: 'darwin', exists: () => false }), '');
  const win = 'C:\\Program Files\\Docker\\Docker\\resources\\bin\\docker.exe';
  assert.equal(dc.resolveCliPath('docker', { env: { Path: 'C:\\Windows', ProgramFiles: 'C:\\Program Files' }, platform: 'win32', exists: (p) => p === win }), win);
});

test('up: builds and starts a new container, runs postCreate once, reuses it by label next time', async () => {
  write('.devcontainer/devcontainer.json', JSON.stringify({ name: 'App', build: { dockerfile: 'Dockerfile' }, postCreateCommand: 'npm ci', postStartCommand: 'echo hi', forwardPorts: [3000] }));
  const cliInfo = { cli: 'docker', path: '/usr/local/bin/docker' };
  let run = fakeRun([[/ ps -a -q/, { code: 0, stdout: '' }], [/ build /, { code: 0, stdout: 'built\n' }], [/ run -d /, { code: 0, stdout: 'cafe1234\n' }]]);
  const logs = [];
  const r1 = await dcUp(proj, { run, cliInfo, onLog: (s) => logs.push(s) });
  assert.equal(r1.profile.containerId, 'cafe1234');
  assert.equal(r1.profile.postCreateFor, 'cafe1234');
  assert.equal(r1.profile.id, 'dc_' + dc.folderHash(proj));
  const lines = run.calls.map((c) => c.args.join(' '));
  assert.ok(lines.some((l) => l.startsWith('build ')));
  assert.ok(lines.some((l) => l.endsWith(' akron npm ci')));
  assert.ok(lines.some((l) => l.endsWith(' akron echo hi')));
  assert.ok(logs.join('').includes('$ docker build'));
  assert.ok(run.calls.every((c) => c.cmd === '/usr/local/bin/docker'));

  run = fakeRun([[/ ps -a -q/, { code: 0, stdout: 'cafe1234\n' }], [/ inspect /, { code: 0, stdout: 'true\n' }]]);
  const r2 = await dcUp(proj, { run, cliInfo, previous: r1.profile });
  assert.equal(r2.profile.containerId, 'cafe1234');
  assert.equal(r2.started, false);
  const l2 = run.calls.map((c) => c.args.join(' '));
  assert.ok(!l2.some((l) => l.startsWith('build ') || l.startsWith('run ')), 'reused, not rebuilt');
  assert.ok(!l2.some((l) => l.includes('npm ci')), 'postCreate ran once only');
  assert.ok(!l2.some((l) => l.includes('echo hi')), 'already running: no postStart');

  run = fakeRun([[/ ps -a -q/, { code: 0, stdout: 'cafe1234\n' }], [/ inspect /, { code: 0, stdout: 'false\n' }]]);
  const r3 = await dcUp(proj, { run, cliInfo, previous: r1.profile });
  assert.equal(r3.started, true);
  assert.ok(run.calls.some((c) => c.args.join(' ') === 'start cafe1234'));
});

test('up: a failed build reports the tail of its output; image is pulled only when missing', async () => {
  write('.devcontainer/devcontainer.json', JSON.stringify({ build: { dockerfile: 'Dockerfile' } }));
  const cliInfo = { cli: 'docker', path: '/usr/local/bin/docker' };
  const run = fakeRun([[/ ps -a -q/, { code: 0 }], [/ build /, { code: 1, stderr: 'step 3/7: RUN apt-get install nope\nE: Unable to locate package nope' }]]);
  await assert.rejects(dcUp(proj, { run, cliInfo }), (e) => e.code === 'CMD_FAILED' && /did not build|Building the dev container image failed/.test(e.message) && /Unable to locate package nope/.test(e.message));

  write('.devcontainer/devcontainer.json', JSON.stringify({ image: 'alpine:3' }));
  const run2 = fakeRun([[/ ps -a -q/, { code: 0 }], [/ image inspect/, { code: 1 }], [/ run -d/, { code: 0, stdout: 'id9\n' }]]);
  await dcUp(proj, { run: run2, cliInfo });
  assert.ok(run2.calls.some((c) => c.args.join(' ') === 'pull alpine:3'));
  const run3 = fakeRun([[/ ps -a -q/, { code: 0 }], [/ image inspect/, { code: 0 }], [/ run -d/, { code: 0, stdout: 'id9\n' }]]);
  await dcUp(proj, { run: run3, cliInfo });
  assert.ok(!run3.calls.some((c) => c.args[0] === 'pull'));

  const none = fs.mkdtempSync(path.join(tmp, 'none-'));
  await assert.rejects(dcUp(none, { run, cliInfo }), (e) => e.code === 'NO_CONFIG');
});

test('up: compose brings the project up and finds the service container', async () => {
  write('.devcontainer/devcontainer.json', JSON.stringify({ dockerComposeFile: 'compose.yml', service: 'app', workspaceFolder: '/workspace' }));
  // 1.8.17: compose files can mount anything from this computer, so they wait for "Allow for this folder".
  require('../electron/project-trust').approve(proj, [{ kind: 'devcontainer' }]);
  const run = fakeRun([[/ compose /, { code: 0 }], [/ ps -a -q/, { code: 0, stdout: 'feed99\n' }]]);
  const r = await dcUp(proj, { run, cliInfo: { cli: 'podman', path: '/usr/bin/podman' } });
  assert.equal(r.profile.containerId, 'feed99');
  assert.equal(r.profile.source, 'compose');
  assert.ok(run.calls.some((c) => c.args.includes('up')));
  const stopRun = fakeRun([]);
  assert.deepEqual(await dc.stop(r.profile, { run: stopRun }), { ok: true });
  assert.ok(stopRun.calls[0].args.includes('stop') && stopRun.calls[0].args[0] === 'compose');
});

test('environments: container kind is saved, activated and stays a local-files environment', async () => {
  const profile = { id: 'dc_test', label: 'App', folder: proj, configPath: path.join(proj, '.devcontainer', 'devcontainer.json'), containerId: 'cafe1234', cli: 'docker', cliPath: '/usr/local/bin/docker', source: 'image', workspaceFolder: '/workspaces/my-app', user: 'node', remoteEnv: {}, ports: [], token: 'NOPE' };
  assert.equal(environments.saveContainerProfile(profile).ok, true);
  const disk = JSON.parse(fs.readFileSync(process.env.AUTOBOT_ENVIRONMENTS_FILE, 'utf8'));
  assert.equal(disk.containers.length, 1);
  assert.equal(disk.containers[0].token, undefined, 'nothing secret on disk');
  const r = environments.setActive({ kind: 'container', id: 'dc_test' });
  assert.equal(r.ok, true);
  assert.equal(r.active.label, 'Dev container: App');
  assert.equal(r.active.cwd, proj);
  assert.equal(environments.isRemoteActive(), false);
  const st = environments.getState();
  assert.equal(st.active.kind, 'container');
  assert.equal(st.containers[0].id, 'dc_test');
  assert.ok(st.wsl && typeof st.wsl.available === 'boolean');
  // An SSH save keeps the container list (readRawConfig / writeRawConfig preserve it).
  environments.saveSshProfile({ name: 'x', host: 'example.com', port: 22, authMethod: 'agent' });
  assert.equal(environments.getState().containers.length, 1);

  const ex = execEnv.active();
  assert.equal(ex.kind, 'container');
  assert.deepEqual(ex.commandArgv('ls', path.join(proj, 'src')), { bin: '/usr/local/bin/docker', args: ['exec', '-i', '-u', 'node', '-w', '/workspaces/my-app/src', 'cafe1234', 'sh', ...dc.loginShellArgv('ls')] });
  assert.equal(ex.mapCwd('/somewhere/else'), '/workspaces/my-app');
  assert.equal(ex.terminalArgv(proj).bin, '/usr/local/bin/docker');
  const calls = [];
  const wrapped = execEnv.containerWrapper(profile, { run: async (bin, args) => { calls.push(args); return { code: 2, stdout: 'boom', stderr: '' }; } });
  assert.equal(await wrapped.runBash('false', proj), 'boom\n[exit code 2]');
  assert.equal(execEnv.formatResult({ code: 0, stdout: '' }, 'x'), '(no output)');

  assert.equal(environments.deleteContainerProfile('dc_test').ok, true);
  assert.equal(environments.getActive().kind, 'local', 'deleting the active container goes back to This Computer');
  assert.equal(execEnv.active(), null);
});

// ── keys-integrations 1.8.1 test round (11 Dec 2026) ──

test('regression: the agent\'s shell keeps the container\'s PATH although the login profile resets it', { skip: process.platform === 'win32' }, () => {
  // Debian / Ubuntu / Alpine /etc/profile sets PATH from scratch; simulated here by a ~/.profile that does.
  const { spawnSync } = require('child_process');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-dc-login-'));
  const tools = path.join(home, 'image-bin');
  fs.mkdirSync(tools);
  fs.writeFileSync(path.join(tools, 'gotool'), '#!/bin/sh\necho "gotool ran: $1"\n', { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.profile'), 'PATH=/usr/bin:/bin; export PATH; PROFILE_LOADED=yes; export PROFILE_LOADED\n');
  const env = { HOME: home, PATH: `${tools}:/usr/bin:/bin`, ENV: '' };
  const runIn = (cmd) => {
    const argv = dc.execArgv({ containerId: 'c1', workspaceFolder: '/' }, cmd);
    const at = argv.indexOf('c1');
    assert.equal(argv[at + 1], 'sh');
    return spawnSync('/bin/sh', argv.slice(at + 2), { env, cwd: home, encoding: 'utf8' });
  };
  // Before the fix (`sh -lc cmd`) the image's tool was not found:
  const old = spawnSync('/bin/sh', ['-lc', 'gotool x'], { env, cwd: home, encoding: 'utf8' });
  assert.notEqual(old.status, 0, 'a PATH-resetting profile hides the image\'s tools from a plain login shell');
  const r = runIn('gotool "a b" && echo "profile=$PROFILE_LOADED"');
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'gotool ran: a b\nprofile=yes\n', 'tool found, profile still loaded, quoting untouched');
  // Quotes, $, backticks, newlines and the exit code pass through unchanged.
  const q = runIn("x='it''s'; printf '%s|%s\\n' \"$x\" '$HOME'\nexit 7");
  assert.equal(q.stdout, "its|$HOME\n");
  assert.equal(q.status, 7);
  fs.rmSync(home, { recursive: true, force: true });
});

test('regression: ${containerEnv:…} in remoteEnv is filled from the running container, not passed literally', async () => {
  assert.deepEqual(dc.parseInspectEnv('["PATH=/usr/local/go/bin:/usr/bin","GOPATH=/go","EMPTY=","WEIRD=a=b"]\n'), { PATH: '/usr/local/go/bin:/usr/bin', GOPATH: '/go', EMPTY: '', WEIRD: 'a=b' });
  assert.deepEqual(dc.parseInspectEnv('not json'), {});
  assert.deepEqual(dc.resolveContainerEnv({ PATH: '${containerEnv:PATH}:/opt/x', H: '${containerEnv:NOPE:fallback}', N: '${containerEnv:NOPE}', K: 'plain' }, { PATH: '/usr/bin' }),
    { PATH: '/usr/bin:/opt/x', H: 'fallback', N: '', K: 'plain' });
  // Through up(): the container's env is read once and the profile (used by every exec) holds real values.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-dc-env-'));
  fs.mkdirSync(path.join(dir, '.devcontainer'));
  fs.writeFileSync(path.join(dir, '.devcontainer', 'devcontainer.json'), JSON.stringify({ image: 'alpine:3.20', remoteEnv: { PATH: '${containerEnv:PATH}:/workspace-tools', MODE: 'dev' } }));
  const run = fakeRun([[/ ps -a -q/, { code: 0, stdout: '' }], [/ image inspect /, { code: 0 }], [/ run -d /, { code: 0, stdout: 'beef5678\n' }],
    [/ inspect -f \{\{json \.Config\.Env\}\} beef5678/, { code: 0, stdout: '["PATH=/usr/local/sbin:/usr/local/bin:/usr/bin:/bin"]\n' }]]);
  const r = await dcUp(dir, { run, cliInfo: { cli: 'docker', path: '/usr/local/bin/docker' } });
  assert.deepEqual(r.profile.remoteEnv, { PATH: '/usr/local/sbin:/usr/local/bin:/usr/bin:/bin:/workspace-tools', MODE: 'dev' });
  const ex = dc.execArgv(r.profile, 'go version');
  assert.ok(ex.includes('PATH=/usr/local/sbin:/usr/local/bin:/usr/bin:/bin:/workspace-tools'));
  assert.ok(!ex.some((a) => a.includes('${containerEnv')), 'no literal ${containerEnv:…} reaches docker exec');
  // No ${containerEnv:…}: no extra inspect call.
  fs.writeFileSync(path.join(dir, '.devcontainer', 'devcontainer.json'), JSON.stringify({ image: 'alpine:3.20', remoteEnv: { MODE: 'dev' } }));
  const run2 = fakeRun([[/ ps -a -q/, { code: 0, stdout: 'beef5678\n' }], [/ inspect -f \{\{\.State/, { code: 0, stdout: 'true\n' }]]);
  await dcUp(dir, { run: run2, cliInfo: { cli: 'docker', path: '/usr/local/bin/docker' } });
  assert.ok(!run2.calls.some((c) => c.args.includes('{{json .Config.Env}}')));
  fs.rmSync(dir, { recursive: true, force: true });
});

test('hunt 12 Dec 2026: a saved short id still counts as created; an already-running compose service gets no postStart again', async () => {
  assert.equal(dc.sameId('abc123def456', 'abc123def456' + 'f'.repeat(52)), true);
  assert.equal(dc.sameId('', 'abc'), false);
  write('.devcontainer/devcontainer.json', JSON.stringify({ dockerComposeFile: 'compose.yml', service: 'app', workspaceFolder: '/workspace', postCreateCommand: 'createdb app', postStartCommand: 'npm run dev' }));
  // 1.8.17: compose files can mount anything from this computer, so they wait for "Allow for this folder".
  require('../electron/project-trust').approve(proj, [{ kind: 'devcontainer' }]);
  const full = 'feed99' + '0'.repeat(58);
  const run = fakeRun([[/ compose /, { code: 0 }], [/ ps -a -q/, { code: 0, stdout: full + '\n' }], [/ inspect -f/, { code: 0, stdout: 'true\n' }]]);
  await dcUp(proj, { run, cliInfo: { cli: 'docker', path: '/usr/bin/docker' }, previous: { postCreateFor: 'feed99000000' } });
  const lines = run.calls.map((c) => c.args.join(' '));
  assert.ok(!lines.some((l) => l.includes('createdb')), 'create-time command not run again');
  assert.ok(!lines.some((l) => l.includes('npm run dev')), 'postStart not run for a container that was already running');
});

test('hunt 12 Dec 2026: env values never reach the dev container log', async () => {
  assert.deepEqual(dc.logArgs(['run', '-e', 'GITHUB_TOKEN=ghp_secret', '--env', 'A=b=c', 'img']), ['run', '-e', 'GITHUB_TOKEN=***', '--env', 'A=***', 'img']);
  write('.devcontainer/devcontainer.json', JSON.stringify({ image: 'node:20', containerEnv: { GITHUB_TOKEN: 'ghp_SECRET123' } }));
  let log = '';
  const run = fakeRun([[/ ps -a -q/, { code: 0, stdout: '' }], [/ run -d/, { code: 0, stdout: 'abc\n' }]]);
  await dcUp(proj, { run, cliInfo: { cli: 'docker', path: '/usr/bin/docker' }, onLog: (t) => { log += t; } }).catch(() => {});
  assert.ok(!log.includes('ghp_SECRET123'), log);
  assert.match(log, /GITHUB_TOKEN=\*\*\*/);
});
