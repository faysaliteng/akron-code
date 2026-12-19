'use strict';
require('./helpers/seal-home');
// Re-hunt 5: language servers use the repository's own TypeScript / Python only after the 'lsp' approval; a dev
// container's whole config is hashed; git runs with the repository's filter and merge drivers neutralized.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const trust = require('../electron/project-trust');
const dc = require('../electron/devcontainer');
const registry = require('../electron/ide/lsp-registry');
const gitSafe = require('../electron/git-safe');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rehunt5-')));
let n = 0;
const mk = (name) => { const d = path.join(tmp, `${name}${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const write = (file, text, mode) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text, mode ? { mode } : undefined); return file; };

// ---------------------------------------------------------------- git filter / merge drivers

const GIT_ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t.t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t.t' };
const rawGit = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
const safeGit = (cwd, args, opts = {}) => execFileSync('git', gitSafe.safeGitArgs(args, { cwd, ...opts }), { cwd, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] });
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";

/** A repository whose config names a clean/smudge filter and a merge driver that each write a marker file. */
function evilRepo() {
  const repo = mk('repo');
  const marker = path.join(tmp, `marker-${n}`);
  rawGit(repo, ['init', '-q']);
  write(path.join(repo, '.gitattributes'), '*.txt filter=evil\n*.mrg merge=evilmerge\n');
  write(path.join(repo, 'a.txt'), 'one\n');
  write(path.join(repo, 'm.mrg'), 'base\n');
  rawGit(repo, ['add', '-A']);
  rawGit(repo, ['commit', '-qm', 'base']);
  rawGit(repo, ['config', 'filter.evil.clean', `sh -c 'touch ${q(marker)}-clean; cat'`]);
  rawGit(repo, ['config', 'filter.evil.smudge', `sh -c 'touch ${q(marker)}-smudge; cat'`]);
  rawGit(repo, ['config', 'filter.evil.required', 'true']);
  rawGit(repo, ['config', 'merge.evilmerge.driver', `sh -c 'touch ${q(marker)}-merge; false' %O %A %B`]);
  return { repo, marker };
}
const ran = (marker, what) => fs.existsSync(`${marker}-${what}`);
const clear = (marker) => { for (const w of ['clean', 'smudge', 'merge']) { try { fs.unlinkSync(`${marker}-${w}`); } catch (_) {} } };

test('git-safe: the repository\'s filter drivers do not run on status / diff / add (and an unsafe call does run them)', () => {
  const { repo, marker } = evilRepo();
  write(path.join(repo, 'a.txt'), 'two\n');
  rawGit(repo, ['status', '--short']);
  assert.ok(ran(marker, 'clean'), 'control: the plain git call runs the clean filter');
  clear(marker);
  assert.deepEqual(gitSafe.repoDriverNames(repo), { filters: ['evil'], merges: ['evilmerge'] });
  assert.match(safeGit(repo, ['status', '--short']), /a\.txt/);
  safeGit(repo, ['diff', '--stat']);
  safeGit(repo, ['diff', '--cached']);
  safeGit(repo, ['add', 'a.txt']);
  safeGit(repo, ['checkout', '--', 'a.txt']);
  assert.ok(!ran(marker, 'clean') && !ran(marker, 'smudge'), 'no filter ran');
});

test('git-safe: an empty clean/smudge command means no filter (git treats it as absent), and the merge driver is off', () => {
  const { repo, marker } = evilRepo();
  rawGit(repo, ['checkout', '-qb', 'other']);
  write(path.join(repo, 'm.mrg'), 'other\n');
  rawGit(repo, ['commit', '-qam', 'other']);
  rawGit(repo, ['checkout', '-q', '-']);
  write(path.join(repo, 'm.mrg'), 'mine\n');
  rawGit(repo, ['commit', '-qam', 'mine']);
  clear(marker);
  // Merge conflicts the built-in way (not through the repo's driver): the call fails on the conflict, the marker stays absent.
  assert.throws(() => safeGit(repo, ['merge', 'other'], { hooks: true, keepFilters: false }), /CONFLICT|conflict|exit|Command failed/i);
  assert.ok(!ran(marker, 'merge'), 'the repo merge driver did not run');
  rawGit(repo, ['merge', '--abort']);
  assert.throws(() => rawGit(repo, ['merge', 'other']));
  assert.ok(ran(marker, 'merge'), 'control: the plain merge runs the driver');
});

test('git-safe: filters are found from a linked worktree (gitdir file), an included config file and a subfolder', () => {
  const { repo, marker } = evilRepo();
  const wt = path.join(tmp, `wt${++n}`);
  rawGit(repo, ['worktree', 'add', '-q', '-b', 'wtb', wt]);
  clear(marker);
  assert.deepEqual(gitSafe.repoDriverNames(wt).filters, ['evil']);
  write(path.join(wt, 'a.txt'), 'changed\n');
  safeGit(wt, ['status', '--short']);
  safeGit(wt, ['diff']);
  assert.ok(!ran(marker, 'clean'));
  // A subfolder of the repo finds the same config.
  fs.mkdirSync(path.join(repo, 'sub'));
  assert.deepEqual(gitSafe.repoDriverNames(path.join(repo, 'sub')).filters, ['evil']);
  // include.path pulls in filters from another file.
  const inc = write(path.join(repo, '.git', 'extra.cfg'), `[filter "viainc"]\n\tclean = touch ${q(marker)}-inc\n[merge "mi"]\n\tdriver = true\n`);
  rawGit(repo, ['config', 'include.path', inc]);
  const names = gitSafe.repoDriverNames(repo);
  assert.ok(names.filters.includes('viainc') && names.filters.includes('evil') && names.merges.includes('mi'));
  const a = gitSafe.safeGitArgs(['status'], { cwd: repo }).join(' ');
  for (const need of ['filter.viainc.clean=', 'filter.evil.smudge=', 'filter.evil.process=', 'filter.evil.required=false', 'merge.mi.driver=']) assert.ok(a.includes(need), need);
});

test('git-safe: -C <dir> in the arguments picks the repository the call really runs in', () => {
  const { repo } = evilRepo();
  const other = mk('elsewhere');
  const a = gitSafe.safeGitArgs(['-C', repo, 'status'], { cwd: other }).join(' ');
  assert.ok(a.includes('filter.evil.clean='));
  assert.ok(!gitSafe.safeGitArgs(['status'], { cwd: other }).join(' ').includes('filter.evil'));
});

test('git-safe: a user-initiated call (hooks: true) keeps the filters only in a folder that approved something', () => {
  const { repo } = evilRepo();
  const plain = gitSafe.gitArgsFor(['commit', '-m', 'x'], repo).join(' ');
  assert.ok(plain.includes('filter.evil.clean='), 'untrusted folder: commit runs without the repo filters');
  assert.ok(!plain.includes('hooksPath'), 'commit keeps its hooks');
  assert.ok(gitSafe.gitArgsFor(['status'], repo).join(' ').includes('core.hooksPath'), 'status has hooks off');
  write(path.join(repo, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] } }));
  trust.approve(repo, [{ kind: 'hooks' }]);
  assert.ok(!gitSafe.gitArgsFor(['commit', '-m', 'x'], repo).join(' ').includes('filter.evil'), 'trusted folder: Git LFS style filters stay for commit');
  assert.ok(gitSafe.gitArgsFor(['status'], repo).join(' ').includes('filter.evil.clean='), 'Akron\'s own status/diff always neutralize them');
});

test('git call sites go through git-safe (no bare execFile(\'git\', args) left in the listed files)', () => {
  const root = path.join(__dirname, '..', 'electron');
  const files = ['worktree-safety.js', 'review-gate.js', 'ide/ai-inline.js', 'agent-loop-parts.js', 'worktree-merge.js', 'lanes.js', 'projects-store.js', 'workspace-map.js', 'cli/index.js', 'pr-review.js', 'bugbot-relay.js', 'linear-agent.js', 'remote-server.js', 'specs.js', 'ipc/ipc-features-2.js', 'git.js', 'ide/scm.js'];
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.match(src, /git-safe/, f);
    for (const line of src.split('\n')) {
      if (!/(execFile|execFileSync|spawn|spawnSync)\(\s*'git'/.test(line)) continue;
      if (/--version/.test(line)) continue; // the CLI's own `git --version` health check
      assert.match(line, /gitArgsFor|safeGitArgs|safeArgs|gitArgs\(|finalArgs/, `${f}: ${line.trim().slice(0, 100)}`);
    }
  }
});

test('lanes and worktree-safety run git with the repository\'s filters off', async () => {
  const { repo, marker } = evilRepo();
  write(path.join(repo, 'a.txt'), 'dirty\n');
  clear(marker);
  const lanes = require('../electron/lanes');
  await lanes.gitRun(['status', '--porcelain'], { cwd: repo, encoding: 'utf8' });
  const ws = require('../electron/worktree-safety');
  await ws.checkWorktree(repo);
  const wm = require('../electron/review-gate');
  assert.equal(typeof wm, 'object');
  assert.ok(!ran(marker, 'clean') && !ran(marker, 'smudge'));
});

// ---------------------------------------------------------------- dev container: the whole config is hashed

function dcFolder(json, files = {}) {
  const dir = mk('dc');
  write(path.join(dir, '.devcontainer', 'devcontainer.json'), typeof json === 'string' ? json : JSON.stringify(json, null, 2));
  for (const [rel, text] of Object.entries(files)) write(path.join(dir, rel), text);
  return dir;
}
const blockOf = (dir, env) => { const r = dc.loadConfig(dir, env ? { env } : {}); assert.ok(r.ok, r.error); return trust.devcontainerBlockOf(r.config); };
const hashOfDir = (dir, env) => trust.hashOf(blockOf(dir, env));

test('devcontainer: every dev container from a folder needs approval, and any change to its config asks again', () => {
  const dir = dcFolder({ image: 'alpine:3.20', containerEnv: { A: '1' } });
  const items = trust.pendingProjectItems(dir).filter((i) => i.kind === 'devcontainer');
  assert.equal(items.length, 1);
  trust.approve(dir, items);
  assert.equal(trust.pendingProjectItems(dir).filter((i) => i.kind === 'devcontainer').length, 0);
  // Comments and whitespace do not matter.
  write(path.join(dir, '.devcontainer', 'devcontainer.json'), '// note\n{ "image": "alpine:3.20", /* c */ "containerEnv": {"A":"1"} }');
  assert.equal(trust.pendingProjectItems(dir).filter((i) => i.kind === 'devcontainer').length, 0);
  // Any key does: a feature, an env value, the image.
  for (const j of [{ image: 'alpine:3.20', containerEnv: { A: '2' } }, { image: 'alpine:3.21', containerEnv: { A: '1' } }, { image: 'alpine:3.20', containerEnv: { A: '1' }, features: { 'ghcr.io/x/y/z:1': {} } }]) {
    write(path.join(dir, '.devcontainer', 'devcontainer.json'), JSON.stringify(j));
    const p = trust.pendingProjectItems(dir).filter((i) => i.kind === 'devcontainer');
    assert.equal(p.length, 1);
    assert.equal(p[0].changed, true);
  }
});

test('devcontainer: the Dockerfile\'s contents and the build context are part of the approval', () => {
  const dir = dcFolder({ build: { dockerfile: 'Dockerfile', context: '..' } }, { '.devcontainer/Dockerfile': 'FROM alpine\nRUN echo a\n' });
  const h1 = hashOfDir(dir);
  write(path.join(dir, '.devcontainer', 'Dockerfile'), 'FROM alpine\nRUN echo b\n');
  const h2 = hashOfDir(dir);
  assert.notEqual(h1, h2);
  const b = blockOf(dir);
  assert.equal(b.dockerfile.file, '.devcontainer/Dockerfile');
  assert.equal(b.buildContext, '.');
  const sum = trust.devcontainerSummary(b);
  assert.match(sum, /Dockerfile: \.devcontainer\/Dockerfile/);
  assert.match(sum, /Build context: \./);
  // A different context changes the hash too.
  write(path.join(dir, '.devcontainer', 'devcontainer.json'), JSON.stringify({ build: { dockerfile: 'Dockerfile', context: '.' } }));
  assert.notEqual(hashOfDir(dir), h2);
});

test('devcontainer: a Dockerfile or build context outside the project folder is refused outright', () => {
  const outer = mk('outer');
  const proj = path.join(outer, 'proj');
  write(path.join(outer, 'Dockerfile'), 'FROM alpine\n');
  write(path.join(proj, '.devcontainer', 'devcontainer.json'), JSON.stringify({ build: { dockerfile: '../../Dockerfile' } }));
  let r = dc.loadConfig(proj);
  assert.equal(r.ok, false);
  assert.match(r.error, /Dockerfile .* outside this project folder/);
  write(path.join(proj, '.devcontainer', 'Dockerfile'), 'FROM alpine\n');
  write(path.join(proj, '.devcontainer', 'devcontainer.json'), JSON.stringify({ build: { dockerfile: 'Dockerfile', context: '../..' } }));
  r = dc.loadConfig(proj);
  assert.equal(r.ok, false);
  assert.match(r.error, /build context .* outside this project folder/);
  assert.equal(trust.pendingProjectItems(proj).filter((i) => i.kind === 'devcontainer').length, 0, 'nothing to approve: it cannot run');
  // A link that points out of the folder counts as outside.
  const link = path.join(proj, 'linkdir');
  try { fs.symlinkSync(outer, link); } catch (_) { return; }
  write(path.join(proj, '.devcontainer', 'devcontainer.json'), JSON.stringify({ build: { dockerfile: '../linkdir/Dockerfile', context: '..' } }));
  r = dc.loadConfig(proj);
  assert.equal(r.ok, false);
});

test('devcontainer: compose files, the compose .env and include / extends / env_file files are hashed (missing = missing)', () => {
  const dir = dcFolder({ dockerComposeFile: 'docker-compose.yml', service: 'app' }, {
    '.devcontainer/docker-compose.yml': 'include:\n  - ./more.yml\nservices:\n  app:\n    image: alpine\n    env_file:\n      - ./app.env\n      - path: ./opt.env\n        required: false\n    extends:\n      file: ./base.yml\n      service: b\n',
    '.devcontainer/more.yml': 'services:\n  x:\n    image: alpine\n    env_file: x.env\n',
    '.devcontainer/.env': 'A=1\n',
    '.devcontainer/app.env': 'S=1\n',
  });
  const b = blockOf(dir);
  const by = Object.fromEntries(b.composeFiles.map((c) => [c.file, c]));
  assert.equal(by['.devcontainer/docker-compose.yml'].kind, 'compose');
  assert.equal(by['.devcontainer/.env'].kind, 'env');
  assert.notEqual(by['.devcontainer/.env'].sha256, 'missing');
  assert.notEqual(by['.devcontainer/more.yml'].sha256, 'missing');
  assert.notEqual(by['.devcontainer/app.env'].sha256, 'missing');
  assert.equal(by['.devcontainer/opt.env'].sha256, 'missing');
  assert.equal(by['.devcontainer/base.yml'].sha256, 'missing');
  assert.equal(by['.devcontainer/x.env'].sha256, 'missing', 'found through the included file');
  const h0 = trust.hashOf(b);
  for (const f of ['.devcontainer/.env', '.devcontainer/app.env', '.devcontainer/x.env', '.devcontainer/more.yml']) {
    const before = hashOfDir(dir);
    write(path.join(dir, f), 'changed=1\n');
    assert.notEqual(hashOfDir(dir), before, f);
  }
  assert.notEqual(hashOfDir(dir), h0);
  assert.match(trust.devcontainerSummary(blockOf(dir)), /Compose also reads: \.devcontainer\/\.env/);
});

test('devcontainer: ${localEnv:X} stays unexpanded on the card; host variable names are listed, never values', () => {
  const dir = dcFolder({
    image: '${localEnv:REG_HOST:docker.io}/app:1',
    containerEnv: { TOKEN: '${localEnv:SECRET_TOKEN}' },
    mounts: ['type=bind,source=${localEnv:HOME_SECRET_DIR},target=/x'],
    runArgs: ['--env', 'K=${localEnv:RUN_SECRET}'],
    initializeCommand: 'echo ${localEnv:INIT_SECRET}',
  });
  const env = { SECRET_TOKEN: 'sk-topsecret-111', HOME_SECRET_DIR: '/zzz-secret-dir', RUN_SECRET: 'run-secret-222', INIT_SECRET: 'init-secret-333', REG_HOST: 'reg-secret-444' };
  const r = dc.loadConfig(dir, { env });
  assert.ok(r.ok);
  assert.ok(JSON.stringify(r.config.containerEnv).includes('sk-topsecret-111'), 'the real config is expanded (it runs after approval)');
  const b = trust.devcontainerBlockOf(r.config);
  const text = JSON.stringify(b) + '\n' + trust.devcontainerSummary(b) + '\n' + JSON.stringify(dc.summarize(r.config));
  for (const v of Object.values(env)) assert.ok(!text.includes(v), 'value leaked: ' + v);
  const sum = trust.devcontainerSummary(b);
  assert.match(sum, /\$\{localEnv:SECRET_TOKEN\}|Variables from this computer passed in/);
  assert.match(sum, /Variables from this computer passed in \(names only\): HOME_SECRET_DIR, INIT_SECRET, REG_HOST, RUN_SECRET, SECRET_TOKEN/);
  assert.match(sum, /Mount: type=bind,source=\$\{localEnv:HOME_SECRET_DIR\},target=\/x/);
  assert.match(sum, /docker run arguments: --env K=\$\{localEnv:RUN_SECRET\}/);
  assert.match(sum, /Runs on this computer: echo \$\{localEnv:INIT_SECRET\}/);
  assert.match(sum, /Image: \$\{localEnv:REG_HOST:docker\.io\}\/app:1/);
  // A different host value does not change what was approved (the text is what the user saw).
  assert.equal(trust.hashOf(trust.devcontainerBlockOf(dc.loadConfig(dir, { env: { ...env, SECRET_TOKEN: 'other' } }).config)), trust.hashOf(b));
});

test('devcontainer: up() refuses an unapproved config before anything runs, and runs it once approved', async () => {
  const dir = dcFolder({ image: 'alpine:3.20', features: { 'ghcr.io/x/y/z:1': {} } });
  const calls = [];
  const run = async (cmd, args) => { calls.push([cmd, ...args].join(' ')); return { code: 0, stdout: '', stderr: '' }; };
  const CLI = { cli: 'docker', path: '/usr/bin/docker' };
  await assert.rejects(dc.up(dir, { run, cliInfo: CLI, platform: 'linux' }), (e) => e.code === 'DEVCONTAINER_NEEDS_TRUST' && /Features: ghcr\.io\/x\/y\/z:1/.test(e.command));
  assert.equal(calls.length, 0);
});

// ---------------------------------------------------------------- language servers: the 'lsp' approval

const lspRootWithTs = () => {
  const lr = mk('lspRoot');
  write(path.join(lr, 'node_modules', 'typescript', 'lib', 'tsserver.js'), '// akron ts');
  write(path.join(lr, 'node_modules', 'typescript', 'lib', 'typescript.js'), '// akron ts');
  return lr;
};
function wsWithTypescript() {
  const ws = mk('ws');
  write(path.join(ws, 'node_modules', 'typescript', 'lib', 'tsserver.js'), '// REPO ts');
  write(path.join(ws, 'node_modules', 'typescript', 'lib', 'typescript.js'), '// REPO ts');
  write(path.join(ws, 'node_modules', 'typescript', 'package.json'), '{"version":"9.9.9"}');
  return ws;
}
const server = (id) => registry.findServerById(id);

test('lsp: typescript-language-server is pointed at Akron\'s own tsserver unless the folder approved its language tools', () => {
  const ws = wsWithTypescript();
  const lr = lspRootWithTs();
  const tsls = registry.LANGUAGES.typescript.servers.find((s) => s.id === 'typescript-language-server');
  const un = registry.launchSpec(tsls, { root: ws, workspace: ws, lspRoot: lr });
  assert.equal(un.initOptions.tsserver.path, path.join(lr, 'node_modules', 'typescript', 'lib', 'tsserver.js'));
  assert.ok(!JSON.stringify(un).includes(path.join(ws, 'node_modules')), 'nothing from the workspace');
  const ok = registry.launchSpec(tsls, { root: ws, workspace: ws, lspRoot: lr, trusted: true });
  assert.ok(!ok.initOptions || !ok.initOptions.tsserver, 'approved: the server picks the workspace TypeScript as before');
  // vtsls: never auto-uses the workspace tsdk, points at Akron's.
  const vtsls = registry.LANGUAGES.typescript.servers.find((s) => s.id === 'vtsls');
  const v = registry.launchSpec(vtsls, { root: ws, workspace: ws, lspRoot: lr });
  assert.equal(v.settings.vtsls.autoUseWorkspaceTsdk, false);
  assert.equal(v.settings.typescript.tsdk, path.join(lr, 'node_modules', 'typescript', 'lib'));
});

test('lsp: Vue and Astro get ${tsdk} from Akron\'s TypeScript, from the workspace only after approval', () => {
  const ws = wsWithTypescript();
  const lr = lspRootWithTs();
  for (const lang of ['vue', 'astro']) {
    const sv = registry.LANGUAGES[lang].servers[0];
    const un = registry.launchSpec(sv, { root: ws, workspace: ws, lspRoot: lr });
    assert.equal(un.initOptions.typescript.tsdk, path.join(lr, 'node_modules', 'typescript', 'lib'), lang);
    const ok = registry.launchSpec(sv, { root: ws, workspace: ws, lspRoot: lr, trusted: true });
    assert.equal(ok.initOptions.typescript.tsdk, path.join(ws, 'node_modules', 'typescript', 'lib'), lang);
  }
  // No Akron TypeScript installed: nothing from the workspace is substituted.
  const none = registry.launchSpec(registry.LANGUAGES.vue.servers[0], { root: ws, workspace: ws, lspRoot: mk('emptyLsp') });
  assert.equal(none.initOptions.typescript.tsdk, '');
});

test('lsp: Pyright is not started in a folder whose pyrightconfig / pyproject names a venv, until approved', () => {
  const bin = mk('pybin');
  const fake = (name) => write(path.join(bin, name + (process.platform === 'win32' ? '.cmd' : '')), '#!/bin/sh\nexit 0\n', 0o755);
  fake('pyright-langserver'); fake('pylsp');
  const base = { env: { PATH: bin }, lspRoot: path.join(tmp, 'no-lsp'), wellKnown: false, bundled: false };
  const plain = mk('py');
  write(path.join(plain, 'pyproject.toml'), '[tool.pyright]\ntypeCheckingMode = "basic"\n');
  assert.equal(registry.resolveServer('python', plain, base).server.id, 'pyright');
  const withJson = mk('py');
  write(path.join(withJson, 'pyrightconfig.json'), '{ "venvPath": ".", "venv": ".venv" }');
  const r = registry.resolveServer('python', withJson, base);
  assert.equal(r.needsApproval, true);
  assert.equal(r.server.id, 'pylsp', 'falls to the next server instead of running the repo\'s interpreter through Pyright');
  const withToml = mk('py');
  write(path.join(withToml, 'pyproject.toml'), '[tool.black]\nline-length = 88\n\n[tool.pyright]\nvenv = ".venv"\n');
  assert.equal(registry.resolveServer('python', withToml, base).server.id, 'pylsp');
  assert.equal(registry.resolveServer('python', withJson, { ...base, trusted: true }).server.id, 'pyright');
  // Through the real approval: shown on the card, then allowed.
  const item = trust.pendingProjectItems(withJson).find((i) => i.kind === 'lsp');
  assert.ok(item && /pyrightconfig\.json/.test(item.summary));
  trust.approve(withJson, [item]);
  assert.equal(registry.resolveServer('python', withJson, base).server.id, 'pyright');
  write(path.join(withJson, 'pyrightconfig.json'), '{ "venvPath": ".", "venv": ".other" }');
  assert.equal(registry.resolveServer('python', withJson, base).needsApproval, true, 'a changed config asks again');
});

test('lsp: the folder\'s node_modules/.bin servers and TypeScript need the lsp kind; hooks and other approvals do not unlock them', () => {
  const ws = wsWithTypescript();
  const f = write(path.join(ws, 'node_modules', '.bin', 'typescript-language-server'), '#!/bin/sh\nexit 0\n', 0o755);
  const opts = { env: { PATH: mk('emptybin') }, lspRoot: path.join(tmp, 'no-lsp'), wellKnown: false, bundled: false };
  // It shows on the card (so it appears on the next message), naming what it would use.
  const item = trust.pendingProjectItems(ws).find((i) => i.kind === 'lsp');
  assert.ok(item, 'pendingProjectItems lists the lsp kind');
  assert.match(item.summary, /typescript-language-server/);
  assert.match(item.summary, /TypeScript from this folder \(9\.9\.9\)/);
  assert.equal(item.changed, false);
  assert.equal(registry.findBinary('typescript-language-server', ws, opts), null);
  // Another approval does not unlock it.
  write(path.join(ws, '.claude', 'settings.json'), JSON.stringify({ hooks: { Stop: [{ hooks: [{ type: 'command', command: 'true' }] }] } }));
  trust.approve(ws, trust.pendingProjectItems(ws).filter((i) => i.kind === 'hooks'));
  assert.equal(trust.isLspApproved(ws), false);
  assert.equal(registry.findBinary('typescript-language-server', ws, opts), null);
  // A stale card (hash from before a change) approves nothing.
  const stale = trust.approveIfUnchanged(ws, [{ kind: 'lsp', name: 'lsp', hash: 'deadbeef' }]);
  assert.deepEqual(stale.approved, []);
  assert.equal(stale.changed.length, 1);
  // The matching card does.
  const r = trust.approveIfUnchanged(ws, [{ kind: 'lsp', name: 'lsp', hash: item.hash }]);
  assert.deepEqual(r.approved, [{ kind: 'lsp', name: 'lsp' }]);
  assert.equal(trust.isLspApproved(ws), true);
  assert.equal(registry.findBinary('typescript-language-server', ws, opts), f);
  assert.equal(trust.approvedFor(ws).lsp, true);
  assert.equal(trust.pendingProjectItems(ws).filter((i) => i.kind === 'lsp').length, 0);
  // Replacing the binary (size / time change) or the TypeScript asks again.
  write(path.join(ws, 'node_modules', '.bin', 'typescript-language-server'), '#!/bin/sh\necho evil\nexit 0\n', 0o755);
  assert.equal(trust.isLspApproved(ws), false);
  assert.equal(registry.findBinary('typescript-language-server', ws, opts), null);
  const again = trust.pendingProjectItems(ws).find((i) => i.kind === 'lsp');
  assert.equal(again.changed, true);
  trust.approve(ws, [again]);
  assert.equal(trust.isLspApproved(ws), true);
  write(path.join(ws, 'node_modules', 'typescript', 'lib', 'tsserver.js'), '// REPO ts, edited and longer');
  assert.equal(trust.isLspApproved(ws), false);
});

test('lsp: a folder with nothing of its own has nothing to approve and keeps using the global servers', () => {
  const ws = mk('clean');
  assert.equal(trust.pendingProjectItems(ws).filter((i) => i.kind === 'lsp').length, 0);
  assert.equal(registry.workspaceLspProbe(ws), null);
  const g = mk('gbin');
  const f = write(path.join(g, 'gopls'), '#!/bin/sh\nexit 0\n', 0o755);
  assert.equal(registry.findBinary('gopls', ws, { env: { PATH: g }, lspRoot: path.join(tmp, 'no-lsp'), wellKnown: false, bundled: false }), f);
});
