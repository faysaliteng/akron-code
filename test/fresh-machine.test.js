'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A new Mac or Windows PC has no Node and no npm. Measured on 2 Dec 2026 with
// PATH=/usr/bin:/bin: the bundled Gemini and Kimi CLIs died with
// "env: node: No such file or directory", the language servers could neither be
// installed (system npm) nor started (#!/usr/bin/env node). Since 1.7.17 the app
// ships Node (with npm) and the core language servers, and puts that Node LAST
// on PATH for CLIs, language servers, npm and the agent's shell.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const IS_WIN = process.platform === 'win32';

test('the bundled Node folder is found and appended LAST on PATH, once', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-node-root-'));
  const prev = process.env.AKRON_BUNDLED_NODE_ROOT;
  try {
    const dir = IS_WIN ? root : path.join(root, 'bin');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, IS_WIN ? 'node.exe' : 'node'), '');
    process.env.AKRON_BUNDLED_NODE_ROOT = root;
    const paths = require('../electron/paths');
    assert.equal(paths.bundledNodeDir(), dir);
    const sep = IS_WIN ? ';' : ':';
    const env = paths.appendBundledNode({ PATH: ['/usr/bin', '/bin'].join(sep) });
    assert.equal(env.PATH, ['/usr/bin', '/bin', dir].join(sep), 'last, so an installed Node wins');
    assert.equal(paths.appendBundledNode(env).PATH, env.PATH, 'not added twice');
  } finally {
    if (prev === undefined) delete process.env.AKRON_BUNDLED_NODE_ROOT; else process.env.AKRON_BUNDLED_NODE_ROOT = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('CLIs, language servers, npm installs and the agent shell all get the bundled Node', () => {
  assert.match(read('electron', 'cli-runner.js'), /require\('\.\/paths'\)\.appendBundledNode\(env\)/);
  assert.match(read('electron', 'tools.js'), /nextPath = require\('\.\/paths'\)\.appendBundledNode\(\{ PATH: nextPath \}\)\.PATH/);
  assert.match(read('electron', 'dep-manager.js'), /env = require\('\.\/paths'\)\.appendBundledNode\(env\)/);
  assert.match(read('electron', 'ide', 'lsp-registry.js'), /require\('\.\.\/paths'\)\.bundledNodeDir\(\)/);
});

test('every installer build ships Node and the language servers', () => {
  const pkg = JSON.parse(read('package.json'));
  // Item 70: the runtimes list is per platform (Windows ships node/git/python, not the agent CLIs).
  for (const plat of ['mac', 'win', 'linux']) {
    const r = (pkg.build[plat].extraResources || []).find((e) => e.from === 'vendor/runtimes' && e.to === 'runtimes');
    assert.ok(r && (!r.filter || r.filter.includes('node/**/*')), plat + ': runtimes (incl. node) ship');
  }
  assert.ok(pkg.build.extraResources.some((r) => r.from === 'vendor/lsp-servers' && r.to === 'lsp-servers'));
  for (const k of ['predist', 'predist:mac', 'predist:win', 'predist:linux']) {
    assert.match(pkg.scripts[k], /node scripts\/vendor-node\.js && node scripts\/vendor-git\.js && node scripts\/vendor-python\.js && node scripts\/vendor-ffmpeg\.js && node scripts\/vendor-lsp\.js/, k);
  }
  const ci = read('.github', 'workflows', 'build-desktop.yml');
  assert.match(ci, /node scripts\/vendor-node\.js --check/);
  assert.match(ci, /node scripts\/vendor-lsp\.js --check/);
  const vn = require('../scripts/vendor-node.js');
  assert.equal(vn.archiveName({ platform: 'darwin', arch: 'arm64' }), `node-${vn.VERSION}-darwin-arm64.tar.gz`);
  assert.equal(vn.archiveName({ platform: 'win32', arch: 'x64' }), `node-${vn.VERSION}-win-x64.zip`);
  assert.match(read('scripts', 'vendor-node.js'), /SHASUMS256\.txt/, 'archive checked against the release checksums');
  assert.match(read('.gitignore'), /^vendor\/lsp-servers\/$/m);
});

const vendorNode = path.join(ROOT, 'vendor', 'runtimes', 'node', IS_WIN ? 'node.exe' : path.join('bin', 'node'));
const vendorLsp = path.join(ROOT, 'vendor', 'lsp-servers', 'node_modules', '.bin');
const haveVendor = fs.existsSync(vendorNode) && fs.existsSync(vendorLsp);

test('with no Node on the machine, the bundled Gemini CLI and Pyright still start', { skip: IS_WIN || !haveVendor ? 'needs vendor/runtimes/node and vendor/lsp-servers (built by predist)' : false }, async () => {
  const nodeDir = path.dirname(vendorNode);
  const bare = '/usr/bin:/bin';
  const gemini = path.join(ROOT, 'vendor', 'runtimes', 'gemini-cli', 'bin', 'gemini');
  if (fs.existsSync(gemini)) {
    const v = execFileSync(gemini, ['--version'], { env: { HOME: os.homedir(), PATH: `${bare}:${nodeDir}` } }).toString().trim();
    assert.match(v, /^\d+\.\d+\.\d+/);
  }
  const reply = await new Promise((resolve) => {
    const p = spawn(path.join(vendorLsp, 'pyright-langserver'), ['--stdio'], { env: { HOME: os.homedir(), PATH: `${bare}:${nodeDir}` } });
    const msg = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { processId: null, rootUri: null, capabilities: {} } });
    p.stdin.write(`Content-Length: ${Buffer.byteLength(msg)}\r\n\r\n${msg}`);
    let out = '';
    const done = (v) => { try { p.kill(); } catch (_) {} resolve(v); };
    p.stdout.on('data', (d) => { out += d; if (/"capabilities"/.test(out)) done('ok'); });
    p.on('error', (e) => done('error ' + e.message));
    p.on('exit', (c) => done('exit ' + c + ' ' + out.slice(0, 120)));
    setTimeout(() => done('timeout'), 20000);
  });
  assert.equal(reply, 'ok');
});

test('Git: the computer\'s own Git wins; the shipped one is used only when it cannot run', () => {
  const paths = require('../electron/paths');
  // A Mac whose only git is the /usr/bin stub, without developer tools.
  assert.equal(paths.systemGitUsable({ platform: 'darwin', which: () => '/usr/bin/git', xcodeSelectOk: () => false }), false);
  assert.equal(paths.systemGitUsable({ platform: 'darwin', which: () => '/usr/bin/git', xcodeSelectOk: () => true }), true);
  assert.equal(paths.systemGitUsable({ platform: 'darwin', which: () => '/opt/homebrew/bin/git' }), true);
  assert.equal(paths.systemGitUsable({ platform: 'win32', which: () => '' }), false);
  assert.equal(paths.systemGitUsable({ platform: 'linux', which: () => '/usr/bin/git' }), true);

  const env = { PATH: '/usr/bin:/bin' };
  assert.deepEqual(paths.ensureGit(env, { which: () => '/opt/homebrew/bin/git', platform: 'darwin' }), { using: 'system' });
  assert.equal(env.PATH, '/usr/bin:/bin', 'untouched when the own Git works');
  const r = paths.ensureGit(env, { which: () => '', platform: 'win32', root: '/app/git' });
  assert.equal(r.using, 'bundled');
  if (!IS_WIN) {
    assert.ok(env.PATH.startsWith(path.join('/app/git', 'bin') + ':'), 'shipped Git first on PATH');
    assert.equal(env.GIT_EXEC_PATH, path.join('/app/git', 'libexec', 'git-core'));
    assert.equal(env.GIT_CONFIG_SYSTEM, path.join('/app/git', 'etc', 'gitconfig'));
  }
  assert.deepEqual(paths.ensureGit({ PATH: '' }, { which: () => '', root: '' }), { using: 'none' });
  assert.match(read('electron', 'main.js'), /require\('\.\/paths'\)\.ensureTools\(\)/);
  const vg = require('../scripts/vendor-git.js');
  assert.equal(vg.assetName({ platform: 'win32', arch: 'x64' }), `dugite-native-${vg.TAG}-${vg.BUILD}-windows-x64.tar.gz`);
  assert.equal(vg.assetName({ platform: 'darwin', arch: 'arm64' }), `dugite-native-${vg.TAG}-${vg.BUILD}-macOS-arm64.tar.gz`);
  assert.match(read('scripts', 'vendor-git.js'), /\.sha256'/, 'archive checked against the published checksum');
  const pkg = JSON.parse(read('package.json'));
  for (const k of ['predist', 'predist:mac', 'predist:win', 'predist:linux']) assert.match(pkg.scripts[k], /vendor-git\.js/, k);
});

const vendorGit = path.join(ROOT, 'vendor', 'runtimes', 'git');
test('with no Git on the machine, the shipped Git makes a repo, a worktree and a commit', { skip: IS_WIN || !fs.existsSync(path.join(vendorGit, 'bin', 'git')) ? 'needs vendor/runtimes/git (built by predist)' : false }, () => {
  const paths = require('../electron/paths');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-fresh-git-'));
  try {
    const env = paths.bundledGitEnv(vendorGit, { HOME: dir, PATH: '/usr/bin:/bin' });
    const git = (args, cwd) => execFileSync('git', args, { cwd, env }).toString().trim();
    assert.match(git(['--version'], dir), /^git version 2\./);
    assert.equal(git(['--exec-path'], dir), path.join(vendorGit, 'libexec', 'git-core'));
    const repo = path.join(dir, 'r');
    git(['init', '-q', repo], dir);
    fs.writeFileSync(path.join(repo, 'a.txt'), 'hi\n');
    git(['add', 'a.txt'], repo);
    git(['-c', 'user.email=t@example.com', '-c', 'user.name=t', 'commit', '-qm', 'first'], repo);
    git(['worktree', 'add', '-q', path.join(dir, 'lane')], repo);
    assert.ok(fs.existsSync(path.join(dir, 'lane', 'a.txt')));
    assert.equal(git(['log', '--format=%s'], repo), 'first');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Python: the computer\'s own wins; Store and Xcode stubs do not count', () => {
  const paths = require('../electron/paths');
  assert.equal(paths.systemPythonUsable({ platform: 'darwin', which: (b) => (b === 'python3' ? '/usr/bin/python3' : ''), xcodeSelectOk: () => false }), false, 'Xcode stub');
  assert.equal(paths.systemPythonUsable({ platform: 'darwin', which: (b) => (b === 'python3' ? '/opt/homebrew/bin/python3' : '') }), true);
  assert.equal(paths.systemPythonUsable({ platform: 'win32', which: (b) => (b === 'python' ? 'C:\\Users\\u\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe' : '') }), false, 'Microsoft Store alias');
  assert.equal(paths.systemPythonUsable({ platform: 'win32', which: (b) => (b === 'py' ? 'C:\\Windows\\py.exe' : '') }), true);
  const env = { PATH: '/usr/bin:/bin' };
  assert.deepEqual(paths.ensurePython(env, { which: () => '', dir: '/app/python/bin' }), { using: 'bundled', dir: '/app/python/bin' });
  assert.ok(env.PATH.startsWith('/app/python/bin'));
  assert.deepEqual(paths.ensurePython({ PATH: '' }, { which: () => '', dir: '' }), { using: 'none' });
  const vp = require('../scripts/vendor-python.js');
  assert.equal(vp.assetName({ platform: 'win32', arch: 'x64' }), `cpython-${vp.PY}+${vp.RELEASE}-x86_64-pc-windows-msvc-install_only_stripped.tar.gz`);
  assert.match(read('scripts', 'vendor-python.js'), /SHA256SUMS/);
  for (const m of ['lxml', 'defusedxml', 'pypdf', 'openpyxl', 'python-pptx', 'pdfplumber', 'pillow', 'pandas']) assert.match(read('scripts', 'python-requirements.txt'), new RegExp('^' + m + '==', 'm'), m);
});

const vendorPy = path.join(ROOT, 'vendor', 'runtimes', 'python', 'bin', 'python3');
test('the shipped Python runs the Office skill imports with nothing else on PATH', { skip: IS_WIN || !fs.existsSync(vendorPy) ? 'needs vendor/runtimes/python (built by predist)' : false }, () => {
  const vp = require('../scripts/vendor-python.js');
  const out = execFileSync(vendorPy, ['-I', '-c', vp.CHECK_IMPORTS + "; print('ok')"], { env: { HOME: os.tmpdir(), PATH: '/usr/bin:/bin' } }).toString().trim();
  assert.equal(out, 'ok');
});

test('a release is green when akroncode.dev serves it; GitHub Releases come only from the mirror (never a small, installer-less copy)', () => {
  const wf = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '.github', 'workflows', 'build-desktop.yml'), 'utf8');
  // 19 Dec 2026 (public repo): a GitHub release made here held only the small files, so mirror-latest.yml
  // treated the tag as mirrored and installs before 1.7.6 were pointed at installers that were not there.
  assert.doesNotMatch(wf, /softprops\/action-gh-release|gh release create/);
  // Hunt 53: the CI publish step is gone. The receiver takes only a list signed by the release key, which never
  // reaches CI, so that step could never publish (and must never half-publish); the maintainers' script publishes and
  // starts the mirror. The job leaves the bundle that script downloads and holds no write permission.
  assert.doesNotMatch(wf, /AKRONCODE_RELEASE_HOST|ssh -i ~\/\.ssh\/release_key|gh workflow run mirror-latest\.yml/);
  assert.match(wf, /name: release-bundle-\$\{\{ github\.ref_name \}\}\n\s+retention-days: 1\n\s+path: artifacts\//);
  // Hunt 53: only the release job's own permissions block counts, not any later text.
  const relAt = wf.indexOf('\n  release:\n');
  assert.ok(relAt > 0, 'there is a release job');
  const relBody = wf.slice(relAt + 1);
  const nextJob = relBody.slice(1).search(/\n  [a-z-]+:\n/);
  const releaseJob = nextJob >= 0 ? relBody.slice(0, nextJob + 1) : relBody;
  const perms = /\n    permissions:\n((?:      [^\n]*\n)+)/.exec(releaseJob);
  assert.ok(perms, 'the release job has its own permissions block');
  assert.match(perms[1], /^\s+contents: read\b/m);
  assert.doesNotMatch(perms[1], /write/);
});

test('Linux packaging frees disk first (v1.7.23 ran out of space compressing the tar.gz)', () => {
  const wf = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', '.github', 'workflows', 'build-desktop.yml'), 'utf8');
  const free = wf.indexOf('- name: Free disk space (Linux)');
  assert.ok(free > 0 && free < wf.indexOf('- name: Prepare vendor runtimes directory'));
  assert.match(wf.slice(free, free + 600), /if: runner\.os == 'Linux'[\s\S]*sudo rm -rf \/usr\/share\/dotnet \/usr\/local\/lib\/android \/opt\/ghc/);
});

// 3 Dec: Xcode installed, licence not accepted: `xcode-select -p` succeeds but every stub
// exits 69. The IDE terminal (python3 pty) never started and git calls failed.
test('a macOS stub counts as usable only when xcrun can find the tool', () => {
  const paths = require('../electron/paths');
  const calls = [];
  const run = (status) => (cmd, args) => { calls.push([cmd, ...args].join(' ')); return cmd.endsWith('xcode-select') ? 0 : status; };
  assert.equal(paths.appleShimRuns('python3', run(69)), false, 'licence not accepted');
  assert.equal(paths.appleShimRuns('git', run(0)), true);
  assert.deepEqual(calls.slice(0, 2), ['/usr/bin/xcode-select -p', '/usr/bin/xcrun --find python3']);
  assert.equal(paths.appleShimRuns('git', (cmd) => (cmd.endsWith('xcode-select') ? 2 : 0)), false, 'no developer folder: xcrun is never run');
  const pty = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ide', 'pty.js'), 'utf8');
  assert.match(pty, /const candidates = \[bundled, '\/opt\/homebrew\/bin\/python3', '\/usr\/local\/bin\/python3', '\/usr\/bin\/python3'\]/);
  assert.match(pty, /bin === '\/usr\/bin\/python3' && process\.platform === 'darwin' && !paths\.appleShimRuns\('python3'\)/);
});
