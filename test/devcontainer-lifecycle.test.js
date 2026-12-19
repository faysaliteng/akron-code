'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Dev container lifecycle completeness (1.8.1): initializeCommand (on this computer, before create),
// onCreateCommand, updateContentCommand, postCreateCommand, postStartCommand, postAttachCommand in the
// spec's order (string, array and object forms), containerEnv / remoteEnv (with ${containerEnv:…}),
// remoteUser, workspaceFolder / workspaceMount, init / privileged / capAdd / securityOpt, and features
// (electron/devcontainer-features.js): references, options → variables, install order, the tar reader,
// the anonymous OCI pull with a fake registry, the generated Dockerfile and build context, the cache by
// hash, and `up` building and reusing the derived image. Every process and download is a fake: no docker,
// no registry, no network.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-dclife-'));
process.env.AUTOBOT_ENVIRONMENTS_FILE = path.join(tmp, 'environments.json');
process.on('exit', () => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });
const dc = require('../electron/devcontainer');
const F = require('../electron/devcontainer-features');

let projN = 0;
function project(json, files = {}) {
  const dir = path.join(tmp, `proj-${++projN}`);
  fs.mkdirSync(path.join(dir, '.devcontainer'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.devcontainer', 'devcontainer.json'), typeof json === 'string' ? json : JSON.stringify(json, null, 2));
  for (const [rel, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); }
  // initializeCommand runs on this computer only once the folder allowed it (project-trust); the refusal itself is tested in project-files-rehunt4.
  require('../electron/project-trust').approve(dir, [{ kind: 'devcontainer' }]);
  return dir;
}

/** A fake `run`: answers by the first matching rule, records every call as one line. */
function fakeRun(rules = []) {
  const calls = [];
  const run = async (cmd, args, opts = {}) => {
    const line = [path.basename(cmd), ...args].join(' ');
    calls.push(line);
    for (const [re, res] of rules) if (re.test(line)) { const r = typeof res === 'function' ? res(line) : res; return { code: 0, stdout: '', stderr: '', ...r }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  run.calls = calls;
  return run;
}
const CLI = { cli: 'docker', path: '/usr/local/bin/docker' };

// ---------- a tiny tar writer (ustar) for the fake registry ----------
function tarHeader(name, size, type, mode) {
  const h = Buffer.alloc(512, 0);
  h.write(name, 0, 100, 'utf8');
  h.write(mode.toString(8).padStart(7, '0') + '\0', 100, 8, 'ascii');
  h.write('0000000\0', 108, 8, 'ascii');
  h.write('0000000\0', 116, 8, 'ascii');
  h.write(size.toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  h.write('00000000000\0', 136, 12, 'ascii');
  h.write('        ', 148, 8, 'ascii');
  h.write(type, 156, 1, 'ascii');
  h.write('ustar\0', 257, 6, 'ascii');
  h.write('00', 263, 2, 'ascii');
  let sum = 0;
  for (const b of h) sum += b;
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  return h;
}
function makeTar(entries) {
  const parts = [];
  for (const e of entries) {
    const data = e.type === '5' || e.type === '2' ? Buffer.alloc(0) : Buffer.from(e.data || '');
    parts.push(tarHeader(e.name, data.length, e.type || '0', e.mode || 0o644));
    if (data.length) { parts.push(data); parts.push(Buffer.alloc((512 - (data.length % 512)) % 512)); }
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}
const featureTar = (meta, install = '#!/bin/sh\necho installing\n') => makeTar([
  { name: './', type: '5' },
  { name: './devcontainer-feature.json', data: JSON.stringify(meta) },
  { name: './install.sh', data: install, mode: 0o755 },
  { name: './lib/', type: '5' },
  { name: './lib/helper.sh', data: 'echo helper\n' },
]);
const digestOf = (buf) => 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex');

/** A fake registry speaking the OCI distribution API with ghcr-style anonymous tokens. */
function fakeRegistry(features) {
  const log = [];
  const byRepo = new Map();
  for (const [repo, f] of Object.entries(features)) {
    const blob = f.tar;
    const manifest = Buffer.from(JSON.stringify({ schemaVersion: 2, mediaType: 'application/vnd.oci.image.manifest.v1+json', config: { mediaType: 'application/vnd.devcontainers', digest: 'sha256:' + '0'.repeat(64), size: 2 }, layers: [{ mediaType: F.LAYER_MEDIA, digest: f.badDigest || digestOf(blob), size: blob.length }] }));
    byRepo.set(repo, { blob, manifest, layerDigest: f.badDigest || digestOf(blob) });
  }
  const res = (status, body, headers = {}) => ({
    ok: status >= 200 && status < 300, status,
    headers: { get: (k) => headers[k.toLowerCase()] || null },
    arrayBuffer: async () => { const b = Buffer.isBuffer(body) ? body : Buffer.from(String(body)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); },
    json: async () => JSON.parse(String(body)),
  });
  const fetchImpl = async (url, opts = {}) => {
    const u = new URL(url);
    log.push(`${u.host}${u.pathname}`);
    if (fetchImpl.offline) throw new TypeError('fetch failed');
    if (u.pathname === '/token') return res(200, JSON.stringify({ token: 'anon-token' }));
    const auth = opts.headers && opts.headers.Authorization;
    const m = /^\/v2\/(.+)\/(manifests|blobs)\/(.+)$/.exec(u.pathname);
    if (!m) return res(404, 'nope');
    if (auth !== 'Bearer anon-token') return res(401, 'auth', { 'www-authenticate': `Bearer realm="https://${u.host}/token",service="${u.host}",scope="repository:${m[1]}:pull"` });
    const f = byRepo.get(m[1]);
    if (!f) return res(404, 'unknown');
    if (m[2] === 'manifests') return res(200, f.manifest);
    if (m[3] !== f.layerDigest) return res(404, 'no blob');
    return res(200, f.blob);
  };
  fetchImpl.log = log;
  return fetchImpl;
}

// =============================================================== parsing

test('lifecycle commands in every form, with variables; runtime flags; compose features flagged', () => {
  const dir = project(`{
    "image": "alpine:3.20",
    "workspaceFolder": "/src/app",
    "initializeCommand": "echo \${localWorkspaceFolderBasename} > .init-ran",
    "onCreateCommand": ["sh", "-c", "echo \${containerWorkspaceFolder}"],
    "updateContentCommand": { "deps": "npm ci", "build": ["npm", "run", "build"] },
    "postCreateCommand": "make setup",
    "postStartCommand": { "svc": "service x start" },
    "postAttachCommand": "echo attached",
    "init": true, "privileged": true, "capAdd": ["SYS_PTRACE", "bad cap"], "securityOpt": ["seccomp=unconfined"],
    "overrideFeatureInstallOrder": ["ghcr.io/devcontainers/features/common-utils"],
  }`);
  const c = dc.loadConfig(dir).config;
  const base = path.basename(dir);
  assert.deepEqual(c.initialize, [{ shell: `echo ${base} > .init-ran` }]);
  assert.deepEqual(c.onCreate, [{ argv: ['sh', '-c', 'echo /src/app'] }]);
  assert.deepEqual(c.updateContent, [{ shell: 'npm ci' }, { argv: ['npm', 'run', 'build'] }], 'object form: one after another, in the order written');
  assert.deepEqual(c.postCreate, [{ shell: 'make setup' }]);
  assert.deepEqual(c.postStart, [{ shell: 'service x start' }]);
  assert.deepEqual(c.postAttach, [{ shell: 'echo attached' }]);
  assert.equal(c.init, true);
  assert.equal(c.privileged, true);
  assert.deepEqual(c.capAdd, ['SYS_PTRACE']);
  assert.deepEqual(c.securityOpt, ['seccomp=unconfined']);
  assert.deepEqual(c.overrideFeatureInstallOrder, ['ghcr.io/devcontainers/features/common-utils']);
  assert.deepEqual(c.unsupported, []);
  const s = dc.summarize(c);
  assert.deepEqual(s.lifecycle, ['initialize', 'onCreate', 'updateContent', 'postCreate', 'postStart', 'postAttach']);
  const compose = project({ dockerComposeFile: 'compose.yml', service: 'app', features: { 'ghcr.io/devcontainers/features/node:1': {} } });
  assert.deepEqual(dc.loadConfig(compose).config.unsupported, ['features'], 'features on Compose are not added yet, and the card says so');
});

test('workspaceFolder / workspaceMount, containerEnv, remoteUser and runtime flags reach docker run and exec', () => {
  const dir = project({ image: 'alpine:3.20', workspaceFolder: '/w', workspaceMount: 'type=bind,source=${localWorkspaceFolder},target=/w,consistency=cached', containerEnv: { A: '1' }, remoteUser: 'dev', containerUser: 'root', init: true, capAdd: ['NET_ADMIN'] });
  const c = dc.loadConfig(dir).config;
  const argv = dc.runArgv(c);
  assert.deepEqual(argv.slice(argv.indexOf('--mount'), argv.indexOf('--mount') + 2), ['--mount', `type=bind,source=${dir},target=/w,consistency=cached`]);
  assert.deepEqual(argv.slice(argv.indexOf('-w'), argv.indexOf('-w') + 2), ['-w', '/w']);
  assert.ok(argv.includes('A=1'));
  assert.deepEqual(argv.slice(argv.indexOf('-u'), argv.indexOf('-u') + 2), ['-u', 'root']);
  assert.ok(argv.includes('--init'));
  assert.ok(argv.includes('--cap-add=NET_ADMIN'));
  assert.deepEqual(argv.slice(-3), ['alpine:3.20', 'sleep', 'infinity']);
  const ex = dc.execArgv({ containerId: 'c1', user: 'dev', workspaceFolder: '/w', remoteEnv: { B: '2' } }, 'ls');
  assert.deepEqual(ex, ['exec', '-i', '-u', 'dev', '-e', 'B=2', '-w', '/w', 'c1', 'sh', ...dc.loginShellArgv('ls')]);
});

test('feature entrypoints run before the keep-alive loop; extra runtime args are not doubled', () => {
  const c = dc.loadConfig(project({ image: 'alpine:3.20', privileged: true })).config;
  const argv = dc.runArgv(c, { image: 'akron-devcontainer-x:features-abc', extraArgs: ['--privileged', '--init'], entrypoints: ['/usr/local/share/docker-init.sh'] });
  assert.equal(argv.filter((a) => a === '--privileged').length, 1);
  const i = argv.indexOf('--entrypoint');
  assert.deepEqual(argv.slice(i, i + 4), ['--entrypoint', '/bin/sh', 'akron-devcontainer-x:features-abc', '-c']);
  assert.equal(argv[i + 4], 'echo Container started\ntrap "exit 0" 15\n/usr/local/share/docker-init.sh\nexec "$@"\nwhile sleep 1 & wait $!; do :; done');
  assert.equal(argv[i + 5], '-');
});

test('host commands, env output and ${containerEnv:…} in remoteEnv', () => {
  assert.deepEqual(dc.hostCommand({ shell: 'echo hi' }, { platform: 'darwin' }), { cmd: '/bin/sh', args: ['-c', 'echo hi'] });
  assert.deepEqual(dc.hostCommand({ shell: 'echo hi' }, { platform: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } }), { cmd: 'C:\\Windows\\system32\\cmd.exe', args: ['/d', '/s', '/c', '"echo hi"'], verbatim: true });
  assert.deepEqual(dc.hostCommand({ argv: ['node', 'x.js'] }, { platform: 'linux' }), { cmd: 'node', args: ['x.js'] });
  const env = dc.parseEnvOutput('PATH=/usr/bin:/bin\nHOME=/root\r\nEMPTY=\nbad line\nX=a=b\n');
  assert.deepEqual(env, { PATH: '/usr/bin:/bin', HOME: '/root', EMPTY: '', X: 'a=b' });
  assert.deepEqual(dc.resolveRemoteEnv({ PATH: '${containerEnv:PATH}:/opt/x', H: '${containerEnv:NOPE:/fallback}', N: '${containerEnv:NOPE}', K: 'plain' }, env),
    { PATH: '/usr/bin:/bin:/opt/x', H: '/fallback', N: '', K: 'plain' });
});

// =============================================================== up: order

test('up (new container): initializeCommand on this computer first, then create, then the lifecycle in the spec\'s order', async () => {
  const dir = project({
    image: 'alpine:3.20', remoteUser: 'dev',
    remoteEnv: { PATH: '${containerEnv:PATH}:/home/dev/bin' },
    initializeCommand: 'echo init',
    onCreateCommand: 'echo create',
    updateContentCommand: ['echo', 'update'],
    postCreateCommand: { a: 'echo post-a', b: 'echo post-b' },
    postStartCommand: 'echo start',
    postAttachCommand: 'echo attach',
  });
  const run = fakeRun([
    [/ ps -a -q/, { stdout: '' }],
    [/ image inspect alpine/, { code: 0 }],
    [/ run -d /, { stdout: 'newcontainer123\n' }],
    [/ exec newcontainer123 env$/, { stdout: 'PATH=/usr/local/bin:/usr/bin\n' }],
  ]);
  const { profile, started } = await dc.up(dir, { run, cliInfo: CLI, platform: 'linux' });
  assert.equal(started, true);
  const lines = run.calls;
  assert.equal(lines[0], 'sh -c echo init', 'initializeCommand runs before any docker command');
  const at = (re) => lines.findIndex((l) => re.test(l));
  const order = [/ ps -a -q/, / run -d /, / exec newcontainer123 env$/, / akron echo create$/, /newcontainer123 echo update$/, / akron echo post-a$/, / akron echo post-b$/, / akron echo start$/, / akron echo attach$/].map(at);
  assert.ok(order.every((i) => i > 0), JSON.stringify(lines, null, 1));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'in order: create, onCreate, updateContent, postCreate (a, b), postStart, postAttach');
  assert.deepEqual(profile.remoteEnv, { PATH: '/usr/local/bin:/usr/bin:/home/dev/bin' });
  assert.ok(lines[at(/ akron echo create$/)].includes('-e PATH=/usr/local/bin:/usr/bin:/home/dev/bin'), 'lifecycle commands get the resolved remoteEnv');
  assert.ok(lines[at(/ akron echo create$/)].includes('-u dev'), 'and run as remoteUser');
  assert.equal(profile.postCreateFor, 'newcontainer123');

  // Brought up again, still running: initializeCommand and postAttachCommand only.
  const again = fakeRun([
    [/ ps -a -q/, { stdout: 'newcontainer123\n' }],
    [/ inspect -f \{\{\.State\.Running\}\}/, { stdout: 'true\n' }],
    [/ exec newcontainer123 env$/, { stdout: 'PATH=/usr/bin\n' }],
  ]);
  await dc.up(dir, { run: again, cliInfo: CLI, previous: profile, platform: 'linux' });
  const l2 = again.calls.join('\n');
  assert.match(l2, /^sh -c echo init/);
  assert.doesNotMatch(l2, /echo create|echo update|echo post-a|echo start/);
  assert.match(l2, / akron echo attach/);

  // Stopped, then started: postStartCommand and postAttachCommand, still no create commands.
  const restart = fakeRun([
    [/ ps -a -q/, { stdout: 'newcontainer123\n' }],
    [/ inspect -f/, { stdout: 'false\n' }],
  ]);
  await dc.up(dir, { run: restart, cliInfo: CLI, previous: profile, platform: 'linux' });
  const l3 = restart.calls.join('\n');
  assert.match(l3, /docker start newcontainer123/);
  assert.match(l3, /echo start[\s\S]*echo attach/);
  assert.doesNotMatch(l3, /echo create/);
});

test('up: a failing initializeCommand stops before anything is created; on Windows it goes through cmd.exe', async () => {
  const dir = project({ image: 'alpine:3.20', initializeCommand: 'exit 3' });
  const run = fakeRun([[/^sh -c exit 3$/, { code: 3, stderr: 'boom' }]]);
  await assert.rejects(dc.up(dir, { run, cliInfo: CLI, platform: 'darwin' }), (e) => e.code === 'CMD_FAILED' && /initializeCommand failed/.test(e.message) && /boom/.test(e.message));
  assert.deepEqual(run.calls, ['sh -c exit 3']);
  const win = fakeRun([[/ ps -a -q/, { stdout: 'c9\n' }], [/ inspect -f/, { stdout: 'true\n' }]]);
  await dc.up(dir, { run: win, cliInfo: CLI, platform: 'win32', env: { ComSpec: 'cmd.exe' } });
  assert.equal(win.calls[0], 'cmd.exe /d /s /c "exit 3"');
});

// =============================================================== features: pieces

test('feature references: OCI (tag, digest, any registry), local folders inside .devcontainer, clear refusals', () => {
  const r = F.parseFeatureRef('ghcr.io/devcontainers/features/node:1');
  assert.deepEqual(r, { type: 'oci', registry: 'ghcr.io', repo: 'devcontainers/features/node', tag: '1', digest: '', key: 'ghcr.io/devcontainers/features/node', id: 'node' });
  assert.equal(F.parseFeatureRef('ghcr.io/devcontainers/features/node').tag, 'latest');
  const d = 'sha256:' + 'b'.repeat(64);
  assert.equal(F.parseFeatureRef(`registry.example.com:5000/team/tools/lint@${d}`).digest, d);
  const cfgDir = path.join(tmp, 'cfg', '.devcontainer');
  assert.equal(F.parseFeatureRef('./my-feature', { configDir: cfgDir }).dir, path.join(cfgDir, 'my-feature'));
  assert.throws(() => F.parseFeatureRef('../outside', { configDir: cfgDir }), /inside \.devcontainer\//);
  assert.throws(() => F.parseFeatureRef('https://example.com/f.tgz'), /tarball URL/);
  assert.throws(() => F.parseFeatureRef('devcontainers/features/node'), /not a feature reference/);
  assert.throws(() => F.parseFeatureRef(''), /empty/);
  assert.equal(F.featureKey('ghcr.io/devcontainers/features/node:2'), F.featureKey('ghcr.io/devcontainers/features/node'));
});

test('options → variables: spec names, user value else default, shorthand string = version, single-quoted env file', () => {
  assert.equal(F.optionEnvName('version'), 'VERSION');
  assert.equal(F.optionEnvName('install-zsh'), 'INSTALL_ZSH');
  assert.equal(F.optionEnvName('node.gyp'), 'NODE_GYP');
  assert.equal(F.optionEnvName('3dTool'), '_DTOOL');
  assert.deepEqual(F.userOptions('18'), { version: '18' });
  assert.deepEqual(F.userOptions(true), {});
  assert.deepEqual(F.userOptions({ version: 'lts', installYarn: false, bad: { x: 1 }, 'no spaces': 1 }), { version: 'lts', installYarn: false });
  const meta = { options: { version: { type: 'string', default: 'lts' }, installYarn: { type: 'boolean', default: true }, nodeGypDependencies: { type: 'boolean' } } };
  assert.deepEqual(F.featureEnv(meta, { installYarn: false, extra: 'x' }), { VERSION: 'lts', INSTALLYARN: 'false', NODEGYPDEPENDENCIES: '', EXTRA: 'x' });
  assert.equal(F.envFileText({ A: "it's $(rm -rf /)", B: 'x' }), "A='it'\\''s $(rm -rf /)'\nB='x'\n");
});

test('install order: dependsOn and installsAfter first, then overrideFeatureInstallOrder, then the file\'s order; cycles refused', () => {
  const f = (ref, meta = {}) => ({ ref, key: F.featureKey(ref), meta });
  const list = [
    f('ghcr.io/x/features/node:1', { installsAfter: ['ghcr.io/x/features/common-utils'] }),
    f('ghcr.io/x/features/python:1'),
    f('ghcr.io/x/features/common-utils:2'),
    f('ghcr.io/x/features/tool:1', { dependsOn: { 'ghcr.io/x/features/python:1': {} } }),
    f('ghcr.io/x/features/absent-after:1', { installsAfter: ['ghcr.io/x/features/not-here'] }),
  ];
  assert.deepEqual(F.orderFeatures(list).map((x) => x.ref), ['ghcr.io/x/features/python:1', 'ghcr.io/x/features/common-utils:2', 'ghcr.io/x/features/node:1', 'ghcr.io/x/features/tool:1', 'ghcr.io/x/features/absent-after:1']);
  assert.deepEqual(F.orderFeatures(list, { override: ['ghcr.io/x/features/absent-after', 'ghcr.io/x/features/tool'] }).map((x) => x.ref.split('/').pop()),
    ['absent-after:1', 'python:1', 'tool:1', 'common-utils:2', 'node:1'], 'override wins among features that are ready; dependencies still first');
  assert.throws(() => F.orderFeatures([f('ghcr.io/x/f/a:1', { installsAfter: ['ghcr.io/x/f/b'] }), f('ghcr.io/x/f/b:1', { dependsOn: { 'ghcr.io/x/f/a:1': {} } })]), /cycle/);
});

test('tar reader: plain and gzipped, folders and files; ".." paths and links refused; checksum checked', () => {
  const tar = featureTar({ id: 'x' });
  const entries = F.readTar(tar);
  assert.deepEqual(entries.map((e) => [e.name, e.type]), [['devcontainer-feature.json', 'file'], ['install.sh', 'file'], ['lib', 'dir'], ['lib/helper.sh', 'file']]);
  assert.equal(entries[1].mode & 0o111, 0o111);
  assert.deepEqual(F.readTar(zlib.gzipSync(tar)).map((e) => e.name), entries.map((e) => e.name));
  assert.throws(() => F.readTar(makeTar([{ name: '../evil.sh', data: 'x' }])), /unsafe path/);
  assert.throws(() => F.readTar(makeTar([{ name: '/etc/passwd', data: 'x' }])), /unsafe path/);
  assert.throws(() => F.readTar(makeTar([{ name: 'link', type: '2' }])), /link or special file/);
  const bad = Buffer.from(tar); bad[10] ^= 0xff;
  assert.throws(() => F.readTar(bad), /checksum/);
});

test('registry: anonymous token on 401, manifest, layer verified by digest, cached by digest, offline copy reused', async () => {
  const cacheDir = fs.mkdtempSync(path.join(tmp, 'cache-'));
  const reg = fakeRegistry({ 'devcontainers/features/hello': { tar: featureTar({ id: 'hello', version: '1.0.2', options: { greeting: { type: 'string', default: 'hey' } } }) } });
  const ref = F.parseFeatureRef('ghcr.io/devcontainers/features/hello:1');
  const got = await F.fetchOciFeature(ref, { fetchImpl: reg, cacheDir });
  assert.equal(got.meta.id, 'hello');
  assert.ok(fs.existsSync(path.join(got.dir, 'install.sh')));
  assert.ok(fs.existsSync(path.join(got.dir, 'lib', 'helper.sh')));
  assert.ok(got.dir.startsWith(path.join(cacheDir, 'blobs')));
  assert.deepEqual(reg.log, ['ghcr.io/v2/devcontainers/features/hello/manifests/1', 'ghcr.io/token', 'ghcr.io/v2/devcontainers/features/hello/manifests/1', 'ghcr.io/v2/devcontainers/features/hello/blobs/' + got.digest]);
  reg.log.length = 0;
  await F.fetchOciFeature(ref, { fetchImpl: reg, cacheDir });
  assert.ok(!reg.log.some((l) => l.includes('/blobs/')), 'the layer is downloaded once per digest');
  // Local-only mode: no request at all; the copy downloaded before is used, a new feature is refused.
  reg.log.length = 0;
  const lo = await F.fetchOciFeature(ref, { fetchImpl: reg, cacheDir, localOnly: true });
  assert.equal(lo.digest, got.digest);
  assert.deepEqual(reg.log, [], 'nothing sent in Local-only mode');
  await assert.rejects(F.fetchOciFeature(F.parseFeatureRef('ghcr.io/devcontainers/features/other:1'), { fetchImpl: reg, cacheDir, localOnly: true }), /Local-only mode is on/);
  reg.offline = true;
  const off = await F.fetchOciFeature(ref, { fetchImpl: reg, cacheDir, onLog: () => {} });
  assert.equal(off.digest, got.digest, 'offline: the copy downloaded before');
  await assert.rejects(F.fetchOciFeature(F.parseFeatureRef('ghcr.io/devcontainers/features/never:1'), { fetchImpl: reg, cacheDir }), /Could not download/);
  reg.offline = false;
  await assert.rejects(F.fetchOciFeature(F.parseFeatureRef('ghcr.io/devcontainers/features/missing:1'), { fetchImpl: reg, cacheDir }), /HTTP 404/);
  // The manifest names one digest, the blob served is another file: refused, nothing unpacked.
  const tampered = fakeRegistry({ 'devcontainers/features/evil': { tar: featureTar({ id: 'evil' }), badDigest: 'sha256:' + 'c'.repeat(64) } });
  await assert.rejects(F.fetchOciFeature(F.parseFeatureRef('ghcr.io/devcontainers/features/evil:1'), { fetchImpl: tampered, cacheDir }), /does not match its digest/);
  assert.ok(!fs.existsSync(path.join(cacheDir, 'blobs', 'c'.repeat(64))));
});

test('resolveFeatures: OCI + local, dependsOn added with its options, ordered, variables built', async () => {
  const dir = project({ image: 'alpine:3.20' }, {
    '.devcontainer/local-tool/devcontainer-feature.json': JSON.stringify({ id: 'local-tool', version: '0.1.0', installsAfter: ['ghcr.io/acme/features/base'] }),
    '.devcontainer/local-tool/install.sh': '#!/bin/sh\necho local\n',
  });
  const cacheDir = fs.mkdtempSync(path.join(tmp, 'cache-'));
  const reg = fakeRegistry({
    'acme/features/app': { tar: featureTar({ id: 'app', version: '2.0.0', options: { flavor: { type: 'string', default: 'plain' } }, dependsOn: { 'ghcr.io/acme/features/base:1': { level: 'full' } } }) },
    'acme/features/base': { tar: featureTar({ id: 'base', version: '1.0.0', options: { level: { type: 'string', default: 'min' } } }) },
  });
  const out = await F.resolveFeatures({ 'ghcr.io/acme/features/app:2': 'v9', './local-tool': {} }, { configDir: path.join(dir, '.devcontainer'), fetchImpl: reg, cacheDir });
  assert.deepEqual(out.map((f) => f.id), ['base', 'app', 'local-tool']);
  assert.deepEqual(out[0].env, { LEVEL: 'full' }, 'a dependsOn feature gets the options it was listed with');
  assert.deepEqual(out[1].env, { FLAVOR: 'plain', VERSION: 'v9' });
  assert.match(out[2].digest, /^local:[0-9a-f]{64}$/);
  await assert.rejects(F.resolveFeatures({ './nope': {} }, { configDir: path.join(dir, '.devcontainer'), fetchImpl: reg, cacheDir }), /could not be read/);
});

test('generated Dockerfile and build context: base image arg, root, one RUN per feature, ENV, user restored', () => {
  const cacheDir = fs.mkdtempSync(path.join(tmp, 'cache-'));
  const src = fs.mkdtempSync(path.join(tmp, 'feat-'));
  fs.writeFileSync(path.join(src, 'install.sh'), '#!/bin/sh\necho hi\n');
  fs.writeFileSync(path.join(src, 'devcontainer-feature.json'), '{}');
  const features = [
    { id: 'node', version: '1.6.0', dir: src, digest: 'sha256:1', env: { VERSION: 'lts' }, meta: { containerEnv: { NVM_DIR: '/usr/local/share/nvm', PATH: '/usr/local/share/nvm/current/bin:${PATH}', 'bad key': 'x' } } },
    { id: 'git', version: '', dir: src, digest: 'sha256:2', env: {}, meta: {} },
  ];
  const text = F.generateDockerfile(features, { remoteUser: 'node' });
  const lines = text.split('\n');
  assert.equal(lines[1], 'ARG _DEV_CONTAINERS_BASE_IMAGE=placeholder');
  assert.equal(lines[2], 'FROM $_DEV_CONTAINERS_BASE_IMAGE');
  assert.equal(lines[4], 'USER root');
  assert.equal(lines[5], 'COPY ./akron-features/ /tmp/dev-container-features/');
  assert.match(lines[6], /^RUN CU=''; .*RU='node'; .*> \/tmp\/dev-container-features\/devcontainer-features\.builtin\.env$/);
  assert.match(lines[6], /_REMOTE_USER_HOME/);
  assert.equal(lines[7], 'RUN cd /tmp/dev-container-features/0_node && chmod +x ./devcontainer-features-install.sh && ./devcontainer-features-install.sh');
  assert.equal(lines[8], 'ENV NVM_DIR="/usr/local/share/nvm" PATH="/usr/local/share/nvm/current/bin:${PATH}"');
  assert.equal(lines[9], 'RUN cd /tmp/dev-container-features/1_git && chmod +x ./devcontainer-features-install.sh && ./devcontainer-features-install.sh');
  assert.equal(lines[10], 'USER $_DEV_CONTAINERS_IMAGE_USER');
  assert.throws(() => F.generateDockerfile(features, { remoteUser: "x'; rm -rf /" }), /not a user name/);
  const ctx = F.writeBuildContext(features, { cacheDir, hash: 'abc123def456', remoteUser: 'node' });
  assert.equal(fs.readFileSync(ctx.dockerfile, 'utf8'), text);
  const d0 = path.join(ctx.contextDir, 'akron-features', '0_node');
  assert.equal(fs.readFileSync(path.join(d0, 'devcontainer-features.env'), 'utf8'), "VERSION='lts'\n");
  const wrapper = fs.readFileSync(path.join(d0, 'devcontainer-features-install.sh'), 'utf8');
  assert.match(wrapper, /set -a\n\. \.\.\/devcontainer-features\.builtin\.env\n\. \.\/devcontainer-features\.env\nset \+a/);
  assert.match(wrapper, /\.\/install\.sh\n$/);
  assert.ok(fs.existsSync(path.join(d0, 'install.sh')));
  assert.deepEqual(F.buildArgv({ dockerfile: ctx.dockerfile, contextDir: ctx.contextDir, tag: 't:1', baseImage: 'alpine:3.20', imageUser: '' }),
    ['build', '-f', ctx.dockerfile, '-t', 't:1', '--build-arg', '_DEV_CONTAINERS_BASE_IMAGE=alpine:3.20', '--build-arg', '_DEV_CONTAINERS_IMAGE_USER=root', ctx.contextDir]);
});

test('runtime needs, entrypoints and the cache hash', () => {
  const feats = [
    { meta: { privileged: true, init: true, capAdd: ['SYS_PTRACE', 'bad cap'], securityOpt: ['seccomp=unconfined'], entrypoint: '/usr/local/share/docker-init.sh', mounts: [{ source: 'dind-var-lib-docker-${devcontainerId}', target: '/var/lib/docker', type: 'volume' }] } },
    { meta: { privileged: true, entrypoint: 'rm -rf / ;' } },
  ];
  assert.deepEqual(F.runtimeArgs(feats, { devcontainerId: 'abc' }), ['--privileged', '--init', '--cap-add=SYS_PTRACE', '--security-opt=seccomp=unconfined', '--mount', 'type=volume,source=dind-var-lib-docker-abc,target=/var/lib/docker']);
  assert.deepEqual(F.entrypoints(feats), ['/usr/local/share/docker-init.sh']);
  const base = [{ key: 'ghcr.io/a/b', digest: 'sha256:1', env: { V: '1' } }];
  const h = F.featuresHash(base, { baseImageId: 'sha256:img', imageUser: '', remoteUser: 'dev' });
  assert.match(h, /^[0-9a-f]{12}$/);
  assert.equal(F.featuresHash(base, { baseImageId: 'sha256:img', imageUser: '', remoteUser: 'dev' }), h, 'stable');
  assert.notEqual(F.featuresHash([{ ...base[0], env: { V: '2' } }], { baseImageId: 'sha256:img', remoteUser: 'dev' }), h, 'options change it');
  assert.notEqual(F.featuresHash(base, { baseImageId: 'sha256:other', remoteUser: 'dev' }), h, 'a new base image changes it');
  assert.equal(F.derivedTag('0123456789ab', h), `akron-devcontainer-0123456789ab:features-${h}`);
});

// =============================================================== up with features

test('up with features: base pulled, derived image built from the generated Dockerfile, run from it; reused by hash next time', async () => {
  const dir = project({
    image: 'alpine:3.20', remoteUser: 'root',
    features: { 'ghcr.io/acme/features/hello:1': { greeting: 'hi' } },
    postCreateCommand: 'hello',
  });
  const cacheDir = fs.mkdtempSync(path.join(tmp, 'cache-'));
  const reg = fakeRegistry({ 'acme/features/hello': { tar: featureTar({ id: 'hello', version: '1.0.0', options: { greeting: { type: 'string', default: 'hey' } }, containerEnv: { HELLO_HOME: '/opt/hello' }, init: true }) } });
  let built = false;
  const rules = () => [
    [/ ps -a -q/, { stdout: '' }],
    [/ image inspect alpine:3\.20$/, { code: 1 }],
    [/ image inspect -f \{\{\.Id\}\}\|\{\{\.Config\.User\}\} alpine:3\.20$/, { stdout: 'sha256:base123|\n' }],
    [/ image inspect akron-devcontainer-[0-9a-f]+:features-[0-9a-f]+$/, () => ({ code: built ? 0 : 1 })],
    [/ build -f .*Dockerfile -t akron-devcontainer-/, () => { built = true; return { code: 0 }; }],
    [/ run -d /, { stdout: 'cid42\n' }],
  ];
  const run = fakeRun(rules());
  const logs = [];
  const r = await dc.up(dir, { run, cliInfo: CLI, platform: 'linux', featureDeps: { fetch: reg, cacheDir }, onLog: (s) => logs.push(s) });
  const lines = run.calls;
  const at = (re) => lines.findIndex((l) => re.test(l));
  assert.ok(at(/ pull alpine:3\.20$/) > 0, 'the base image is pulled');
  const bi = at(/ build -f /);
  assert.ok(bi > at(/ pull /), 'then the derived image is built');
  const build = lines[bi];
  assert.match(build, /--build-arg _DEV_CONTAINERS_BASE_IMAGE=alpine:3\.20 --build-arg _DEV_CONTAINERS_IMAGE_USER=root /);
  const tag = /-t (akron-devcontainer-[0-9a-f]{12}:features-[0-9a-f]{12})/.exec(build)[1];
  const runLine = lines[at(/ run -d /)];
  assert.ok(runLine.endsWith(`${tag} sleep infinity`), 'the container runs from the derived image');
  assert.match(runLine, / --init /, 'the feature asked for an init process');
  assert.ok(at(/ akron hello$/) > at(/ run -d /));
  assert.deepEqual(r.features, ['ghcr.io/acme/features/hello:1']);
  // The build context on disk: the Dockerfile and the feature with its variables.
  const ctxDir = path.join(cacheDir, 'builds', tag.split('features-')[1]);
  const df = fs.readFileSync(path.join(ctxDir, 'Dockerfile'), 'utf8');
  assert.match(df, /RUN cd \/tmp\/dev-container-features\/0_hello && /);
  assert.match(df, /ENV HELLO_HOME="\/opt\/hello"/);
  assert.equal(fs.readFileSync(path.join(ctxDir, 'akron-features', '0_hello', 'devcontainer-features.env'), 'utf8'), "GREETING='hi'\n");
  assert.ok(logs.join('').includes('Features, in install order: ghcr.io/acme/features/hello:1'));

  // A new container for the same config (the old one removed): the image is reused, not built again.
  const run2 = fakeRun(rules());
  await dc.up(dir, { run: run2, cliInfo: CLI, platform: 'linux', featureDeps: { fetch: reg, cacheDir }, onLog: () => {} });
  assert.equal(run2.calls.filter((l) => / build /.test(l)).length, 0, 'cache by hash');
  assert.ok(run2.calls.some((l) => l.includes(` ${tag} sleep infinity`)));

  // A feature that cannot be fetched: a clear FEATURE error, no container started.
  const bad = project({ image: 'alpine:3.20', features: { 'devcontainers/features/node': {} } });
  const run3 = fakeRun([[/ ps -a -q/, { stdout: '' }]]);
  await assert.rejects(dc.up(bad, { run: run3, cliInfo: CLI, platform: 'linux', featureDeps: { fetch: reg, cacheDir } }), (e) => e.code === 'FEATURE' && /not a feature reference/.test(e.message));
  assert.ok(!run3.calls.some((l) => / run -d /.test(l)));
});

test('up with features on a Dockerfile config: the built image is the base; Compose only notes it', async () => {
  const dir = project({ build: { dockerfile: 'Dockerfile' }, features: { 'ghcr.io/acme/features/hello:1': {} } }, { '.devcontainer/Dockerfile': 'FROM alpine:3.20\n' });
  const cacheDir = fs.mkdtempSync(path.join(tmp, 'cache-'));
  const reg = fakeRegistry({ 'acme/features/hello': { tar: featureTar({ id: 'hello' }) } });
  const run = fakeRun([
    [/ ps -a -q/, { stdout: '' }],
    [/ image inspect -f .* akron-devcontainer-[0-9a-f]{12}$/, { stdout: 'sha256:built|node\n' }],
    [/ image inspect akron-devcontainer-[0-9a-f]+:features-/, { code: 1 }],
    [/ run -d /, { stdout: 'cid\n' }],
  ]);
  await dc.up(dir, { run, cliInfo: CLI, platform: 'linux', featureDeps: { fetch: reg, cacheDir }, onLog: () => {} });
  const builds = run.calls.filter((l) => / build /.test(l));
  assert.equal(builds.length, 2, 'the Dockerfile image, then the one with features');
  assert.match(builds[1], new RegExp(`_DEV_CONTAINERS_BASE_IMAGE=${dc.imageTag(dir)} --build-arg _DEV_CONTAINERS_IMAGE_USER=node `));

  const comp = project({ dockerComposeFile: 'compose.yml', service: 'app', features: { 'ghcr.io/acme/features/hello:1': {} } });
  const crun = fakeRun([[/ ps -a -q/, { stdout: 'svc1\n' }]]);
  const logs = [];
  await dc.up(comp, { run: crun, cliInfo: CLI, platform: 'linux', featureDeps: { fetch: reg, cacheDir }, onLog: (s) => logs.push(s) });
  assert.ok(logs.join('').includes('features are not added to Docker Compose dev containers yet'));
  assert.ok(!crun.calls.some((l) => / build -f /.test(l)));
});
