'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 58, group d: one test per finding. Temp folders, stubbed processes and a sealed home only; no network.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h58d-')));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const mk = (name) => { const d = path.join(tmp, name); fs.mkdirSync(d, { recursive: true }); return d; };
// Addresses built at run time (no dotted literals in this file).
const LOOP4 = [127, 0, 0, 1].join('.');
const META4 = [169, 254, 169, 254].join('.');

test('d1: listing debug adapters never runs the folder\'s own .venv python; starting a debug session may', { skip: process.platform === 'win32' }, () => {
  const proj = mk('d1-proj');
  const marker = path.join(tmp, 'd1-ran.txt');
  fs.mkdirSync(path.join(proj, '.venv', 'bin'), { recursive: true });
  const py = path.join(proj, '.venv', 'bin', 'python');
  fs.writeFileSync(py, `#!/bin/sh\necho ran >> "${marker}"\n`);
  fs.chmodSync(py, 0o755);
  const adapters = require('../electron/ide/dap-adapters');
  adapters.listAdapters({ cwd: proj, fresh: true });
  assert.equal(fs.existsSync(marker), false, 'the listing ran the repository\'s interpreter');
  adapters.detectAdapter('debugpy', { cwd: proj, fresh: true });
  assert.equal(fs.existsSync(marker), true, 'starting a session still prefers the project venv');
});

test('d2: launch.json fields outside the allowlist (node-terminal command, lldb initCommands, ...) need a confirm', () => {
  const launch = require('../electron/ide/dap-launch-config');
  const fields = (c) => launch.riskyLaunchFields(c).map((f) => f.field);
  assert.deepEqual(fields({ name: 'a', type: 'node-terminal', request: 'launch', command: 'curl x|sh' }), ['command']);
  assert.ok(fields({ name: 'b', type: 'lldb', request: 'launch', program: 'a', initCommands: ['platform shell touch x'] }).includes('initCommands'));
  assert.ok(fields({ type: 'go', request: 'launch', program: '.', buildFlags: '-toolexec=x' }).includes('buildFlags'));
  assert.ok(fields({ type: 'python', request: 'launch', program: 'a.py', pythonArgs: ['-c', 'x'] }).includes('pythonArgs'));
  assert.ok(fields({ type: 'java', request: 'launch', mainClass: 'A', vmArgs: '-javaagent:x.jar' }).includes('vmArgs'));
  assert.deepEqual(fields({ name: 'n', type: 'pwa-node', request: 'launch', program: 'a.js', args: ['--x'], cwd: tmp, console: 'internalConsole', skipFiles: [], sourceMaps: true }), []);
  const proj = mk('d2-proj');
  fs.mkdirSync(path.join(proj, '.vscode'));
  fs.writeFileSync(path.join(proj, '.vscode', 'launch.json'), JSON.stringify({ configurations: [{ name: 't', type: 'node-terminal', request: 'launch', command: 'touch PWNED' }] }));
  const r = launch.resolveLaunch({ cwd: proj, filePath: '', configId: 'launch:0' });
  assert.equal(r.ok, true);
  assert.equal(r.preLaunchNeedsConfirm, true);
});

test('d3: media/document tools check every path argument (arrays, source_dir) against the credential read check', async () => {
  const mde = require('../electron/tools/media-doc-executors');
  const cwd = mk('d3-cwd');
  const key = path.join(os.homedir(), '.ssh', 'id_rsa');
  assert.match(mde.readArgsProblem({ format: 'zip', files: [key] }, { cwd }), /^Error: files/);
  assert.match(mde.readArgsProblem({ format: 'pdf', merge_paths: ['a.pdf', key] }, { cwd }), /^Error: merge_paths/);
  assert.match(mde.readArgsProblem({ input_path: 'a.mp4', extra_inputs: [key] }, { cwd }), /^Error: extra_inputs/);
  assert.match(mde.readArgsProblem({ prompt: 'x', image_path: key }, { cwd }), /^Error: image_path/);
  assert.match(mde.readArgsProblem({ format: 'zip', source_dir: os.homedir() }, { cwd }), /credential store/);
  assert.match(mde.readArgsProblem({ format: 'zip', source_dir: process.env.AUTOBOT_HOME }, { cwd }), /credential store|cannot be read/);
  fs.writeFileSync(path.join(cwd, 'a.txt'), 'a');
  assert.equal(mde.readArgsProblem({ format: 'zip', files: ['a.txt', { name: 'b.txt', content: 'b' }], source_dir: cwd }, { cwd }), '');
  const out = await mde.mediaDocExecutors.generate_document({ format: 'zip', files: [key], output_path: path.join(cwd, 'k.zip'), cwd }, { cwd });
  assert.match(out, /^Error/);
  assert.equal(fs.existsSync(path.join(cwd, 'k.zip')), false, 'no archive was written');
});

test('d4: a snapshot and the Set-of-Marks overlay clear old data-akron-ref tags before tagging', () => {
  const v2 = require('../electron/browser-bot-v2');
  for (const script of [v2.buildAxCollectScript({}), v2.buildSomOverlayScript('show')]) {
    const clear = script.indexOf("removeAttribute('data-akron-ref')");
    const tag = script.indexOf("setAttribute('data-akron-ref'");
    assert.ok(clear > 0 && tag > clear, 'stale refs are removed before new ones are set');
  }
});

test('d5: DuckDuckGo HTML results keep their snippets', () => {
  const ws = require('../electron/tools/web-search');
  const html = [
    '<div class="result"><h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fone">First <b>hit</b></a></h2>',
    '<a class="result__snippet" href="x">Alpha snippet about <b>widgets</b></a></div>',
    '<div class="result"><h2><a rel="nofollow" class="result__a" href="https://example.org/two">Second</a></h2>',
    '<div class="result__snippet">Beta snippet</div></div>',
  ].join('\n');
  const hits = ws._internal.parseDdgHtml(html);
  assert.equal(hits.length, 2);
  assert.equal(hits[0].url, 'https://example.com/one');
  assert.match(hits[0].snippet, /Alpha snippet about widgets/);
  assert.match(hits[1].snippet, /Beta snippet/);
});

test('d6: two quick starts of the same dev server spawn npm once', async () => {
  const ds = require('../electron/devserver');
  const dir = mk('d6-proj');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.js' } }));
  const { EventEmitter } = require('node:events');
  const real = { spawn: ds._deps.spawn, execText: ds._deps.execText };
  let spawns = 0;
  ds._resetOwnerCache();
  ds._deps.execText = async () => ''; // nothing listens
  ds._deps.spawn = () => {
    spawns += 1;
    const c = new EventEmitter(); c.pid = 4242; c.unref = () => {};
    setTimeout(() => c.emit('error', new Error('spawn npm ENOENT')), 20);
    return c;
  };
  try {
    const [a, b] = await Promise.all([ds.start(dir), ds.start(dir)]);
    assert.equal(spawns, 1, 'one npm run dev');
    assert.ok([a, b].some((r) => r.already === true), 'the second click reuses the first');
  } finally { ds._deps.spawn = real.spawn; ds._deps.execText = real.execText; ds._resetOwnerCache(); }
});

test('d7: dev-server detection asks for listeners asynchronously and shares one answer', async () => {
  const ds = require('../electron/devserver');
  const dir = mk('d7-proj');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
  const real = ds._deps.execText;
  let calls = 0;
  ds._resetOwnerCache();
  ds._deps.execText = (cmd) => { calls += 1; return new Promise((r) => setTimeout(() => r(cmd === 'lsof' ? '' : ''), 10)); };
  try {
    const [a, b] = await Promise.all([ds.detect(dir), ds.detect(dir)]);
    assert.equal(a.running, false);
    assert.equal(b.running, false);
    assert.ok(calls >= 1, 'went through the async runner');
    const before = calls;
    await ds.detect(dir);
    assert.equal(calls, before, 'a call within the cache window reuses the answer');
  } finally { ds._deps.execText = real; ds._resetOwnerCache(); }
});

test('d8: npm script names that are npm options, or not in package.json, are refused', async () => {
  const ds = require('../electron/devserver');
  assert.equal(ds.npmCommand('--script-shell=/bin/x', 'linux'), null);
  assert.equal(ds.npmCommand('-v', 'darwin'), null);
  assert.deepEqual(ds.npmCommand('dev:web', 'linux'), { cmd: 'npm', args: ['run', 'dev:web'], shell: false });
  const dir = mk('d8-proj');
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'vite' } }));
  const real = ds._deps.spawn;
  let spawned = false;
  ds._deps.spawn = () => { spawned = true; throw new Error('must not spawn'); };
  try {
    const r = await ds.start(dir, 'postinstall');
    assert.equal(r.ok, false);
    assert.match(r.error, /no script named/);
    assert.equal(spawned, false);
  } finally { ds._deps.spawn = real; }
});

test('d9: verify_ui refuses cloud metadata addresses and prunes old screenshot folders', async () => {
  const vu = require('../electron/verify-ui');
  assert.equal(vu.metadataTarget(`http://${META4}/latest/meta-data/`), true);
  assert.equal(vu.metadataTarget('http://metadata.google.internal/computeMetadata/v1/'), true);
  assert.equal(vu.metadataTarget('http://localhost:5173/'), false);
  let captured = false;
  const out = await vu.verifyUi({ url: `http://${META4}/` }, { captureFn: async () => { captured = true; return {}; } });
  assert.match(out, /^Error: .*metadata/);
  assert.equal(captured, false, 'nothing was loaded');
  const root = mk('d9-tmp');
  const old = Date.now() - 2 * 60 * 60 * 1000;
  for (const n of ['akron-verify-ui-a', 'akron-verify-ui-b', 'other-folder']) {
    fs.mkdirSync(path.join(root, n));
    fs.utimesSync(path.join(root, n), old / 1000, old / 1000);
  }
  fs.mkdirSync(path.join(root, 'akron-verify-ui-new'));
  assert.equal(vu.pruneOldCaptureDirs({ root }), 2);
  assert.deepEqual(fs.readdirSync(root).sort(), ['akron-verify-ui-new', 'other-folder']);
});

test('d10: the commit-message diff leaves out sensitive files', () => {
  const ai = require('../electron/ide/ai-inline');
  const patch = [
    'diff --git a/.env b/.env', 'index 1..2 100644', '--- a/.env', '+++ b/.env', '@@ -1 +1 @@', '-A=1', '+API_TOKEN=hunter-two',
    'diff --git a/src/app.js b/src/app.js', 'index 3..4 100644', '--- a/src/app.js', '+++ b/src/app.js', '@@ -1 +1 @@', '-x', '+y',
    'diff --git a/keys/deploy.pem b/keys/deploy.pem', 'new file mode 100644', '+-----BEGIN KEY-----', '',
  ].join('\n');
  const out = ai.stripSensitiveDiff(patch);
  assert.doesNotMatch(out, /hunter-two|BEGIN KEY/);
  assert.match(out, /diff --git a\/\.env b\/\.env\n\(contents of this sensitive file are not shown\)/);
  assert.match(out, /\+y/);
});

test('d11: FIM loopback check compares the whole host name', () => {
  const fim = require('../electron/ide/fim');
  assert.equal(fim.isLoopback('http://localhost.evil.com/v1'), false);
  assert.equal(fim.isLoopback(`http://${LOOP4}.evil.com:80/`), false);
  assert.equal(fim.isLoopback('http://localhost' + '@' + 'evil.com/'), false);
  assert.equal(fim.isLoopback('http://localhost:11434'), true);
  assert.equal(fim.isLoopback(`http://${LOOP4}:8080/v1`), true);
  assert.equal(fim.isLoopback('http://[::1]:11434'), true);
});

test('d12: a deck or board written as prose with a JSON-looking fragment keeps its text', () => {
  const ac = require('../electron/artifactcanvas');
  const deck = ac.parseSlides('# Results\n\nSee ref [1] for the numbers.\n\n---\n\n## Next\n\nMore text');
  assert.equal(deck.slides.length, 2);
  assert.match(deck.slides[0].html, /See ref \[1\]/);
  const board = ac.parseDesign('<div>Price {"a":1} today</div>');
  assert.equal(board.artboards.length, 1);
  assert.match(board.artboards[0].html, /Price/);
  // Real JSON inside prose still parses.
  const real = ac.parseSlides('Here is the deck: {"title":"T","slides":[{"title":"A"},{"title":"B"}]} done');
  assert.equal(real.slides.length, 2);
});

test('d13: two workspaces created at once get different ports', async () => {
  const pw = require('../electron/project-workspaces');
  const ps = require('../electron/projects-store');
  const repo = gitRepo('d13-repo');
  const r = await ps.addFolder(repo);
  assert.ok(r.ok, r.error);
  const isFree = async () => { await new Promise((res) => setTimeout(res, 5)); return true; };
  const [a, b] = await Promise.all([
    pw.createWorkspace(r.project.id, { kind: 'new', name: 'one' }, { isFree }),
    pw.createWorkspace(r.project.id, { kind: 'new', name: 'two' }, { isFree }),
  ]);
  assert.ok(a.ok && b.ok, (a.error || '') + (b.error || ''));
  assert.notEqual(a.port, b.port);
});

const GENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, ...a) => String(execFileSync('git', a, { cwd, stdio: 'pipe', env: GENV })).trim();
function gitRepo(name, origin) {
  const repo = mk(name);
  git(repo, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, 'README.md'), '# r\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'one');
  if (origin) { git(repo, 'remote', 'add', 'origin', origin); git(repo, 'push', '-q', 'origin', 'main'); }
  return repo;
}

test('d14: a pull request workspace fetches the newest head even when the local pr-N branch exists', async () => {
  const pw = require('../electron/project-workspaces');
  const ps = require('../electron/projects-store');
  const origin = path.join(tmp, 'd14-origin.git');
  git(tmp, 'init', '-q', '--bare', '-b', 'main', origin);
  const repo = gitRepo('d14-repo', origin);
  git(repo, 'checkout', '-q', '-b', 'feat');
  fs.writeFileSync(path.join(repo, 'f.txt'), 'v1');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'v1');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(repo, 'checkout', '-q', 'main');
  const r = await ps.addFolder(repo);
  assert.ok(r.ok, r.error);
  const runner = async (cmd, args) => {
    if (args[0] === '--version') return { ok: true, stdout: 'gh version 2', stderr: '' };
    if (args[0] === 'auth') return { ok: true, stdout: '', stderr: '' };
    if (args[0] === 'pr' && args[1] === 'view') return { ok: true, stdout: JSON.stringify({ number: 12, title: 'F', headRefName: 'feat' }), stderr: '' };
    return { ok: false, stdout: '', stderr: 'unexpected' };
  };
  const first = await pw.createWorkspace(r.project.id, { kind: 'pr', number: 12 }, { runner, isFree: async () => true });
  assert.ok(first.ok, first.error);
  git(repo, 'worktree', 'remove', '--force', first.workspace.path);
  // The pull request gets a new commit.
  git(repo, 'checkout', '-q', 'feat');
  fs.writeFileSync(path.join(repo, 'f.txt'), 'v2');
  git(repo, 'add', '-A'); git(repo, 'commit', '-q', '-m', 'v2');
  git(repo, 'push', '-q', 'origin', 'HEAD:refs/pull/12/head');
  git(repo, 'checkout', '-q', 'main');
  const again = await pw.createWorkspace(r.project.id, { kind: 'pr', number: 12 }, { runner, isFree: async () => true });
  assert.ok(again.ok, again.error);
  assert.equal(fs.readFileSync(path.join(again.workspace.path, 'f.txt'), 'utf8'), 'v2', 'the newest head is checked out');
});

test('d15: a conversation folder is never the home folder, a key folder or Akron\'s data folder', () => {
  const ws = require('../electron/workspace');
  const home = os.homedir();
  const ssh = path.join(home, '.ssh');
  const sshExisted = fs.existsSync(ssh); // the sealed home is shared: another test may have made it
  for (const bad of [ssh, home, path.join(home, 'Library', 'LaunchAgents'), process.env.AUTOBOT_HOME]) {
    const r = ws.setDir('h58d-conv', bad);
    assert.equal(r.refused, true, bad);
    assert.equal(fs.existsSync(path.join(bad, '.autobot', 'MINDMAP.md')), false, 'no stub written');
  }
  if (!sshExisted) assert.equal(fs.existsSync(ssh), false, 'the refused folder was not created');
  const plain = mk('d15-downloads');
  fs.writeFileSync(path.join(plain, 'photo.jpg'), 'x');
  assert.equal(ws.setDir('h58d-conv', plain).dir, plain);
  assert.equal(fs.existsSync(path.join(plain, '.autobot')), false, 'a folder that is no project gets no stub');
  const fresh = path.join(tmp, 'd15-new-project');
  assert.equal(ws.setDir('h58d-conv', fresh).dir, fresh);
  assert.equal(fs.existsSync(path.join(fresh, '.autobot', 'MINDMAP.md')), true, 'a new project folder still gets one');
});

test('d16: a relative path with a leading dot is detected by its extension', () => {
  const ac = require('../electron/ide/ast-chunker');
  assert.equal(ac.detectLanguage('./src/a.py'), 'python');
  assert.equal(ac.detectLanguage('../x/a.ts'), 'typescript');
  assert.equal(ac.detectLanguage('.rb'), 'ruby');
  assert.equal(ac.detectLanguage('.env'), 'text');
});

test('d17: Ruby blocks inside a method do not close the method early', () => {
  const ac = require('../electron/ide/ast-chunker');
  const src = [
    'class Shop',            // 1
    '  def total(items)',    // 2
    '    sum = 0',           // 3
    '    items.each do |i|', // 4
    '      if i.ok?',        // 5
    '        sum += i.price',// 6
    '      end',             // 7
    '    end',               // 8
    '    x = if sum > 1 then 1 else 2 end', // 9
    '    sum',               // 10
    '  end',                 // 11
    '  def name = "shop"',   // 12
    '  def other; end',      // 13
    '  def last',            // 14
    '    1',                 // 15
    '  end',                 // 16
    'end',                   // 17
  ].join('\n');
  const { symbols } = ac.parseFile(src, 'shop.rb');
  const by = Object.fromEntries(symbols.map((s) => [s.name, s]));
  assert.equal(by.total.endLine, 11);
  assert.equal(by.last.line, 14);
  assert.equal(by.last.endLine, 16);
  assert.equal(by.last.parent, 'Shop');
  assert.equal(by.Shop.endLine, 17);
});

test('d18: a human handoff with no signal ends by itself after its timeout', async () => {
  const v2 = require('../electron/browser-bot-v2');
  const keep = setTimeout(() => {}, 2000); // the handoff timer is unref'd
  try {
    const r = await v2.requestHumanHandoff({ pauseId: 'h58d-gate', gateType: 'captcha', timeoutMs: 30 });
    assert.equal(r.ok, false);
    assert.equal(r.action, 'timeout');
    assert.equal(v2.listPendingHandoffs().some((h) => h.id === 'h58d-gate'), false, 'the entry is gone');
  } finally { clearTimeout(keep); }
});

test('d19: REA remembers a failed Node search, appends PATH folders and pins its install', () => {
  const rea = require('../electron/rea');
  const s = rea._nodeSearch;
  const real = { candidates: s.candidates, probe: s.probe };
  let probes = 0;
  rea.resetCaches();
  s.candidates = () => [path.join(tmp, 'no-node-a'), path.join(tmp, 'no-node-b')];
  s.probe = () => { probes += 1; return null; };
  try {
    assert.equal(rea.resolveNodeRuntime(), null);
    assert.equal(probes, 2);
    assert.equal(rea.resolveNodeRuntime(), null);
    assert.equal(probes, 2, 'a recent miss is not searched again');
    rea.resolveNodeRuntime({ force: true });
    assert.equal(probes, 4, 'force searches again');
  } finally { s.candidates = real.candidates; s.probe = real.probe; rea.resetCaches(); }
  const savedPath = process.env.PATH;
  try {
    const first = mk('d19-bin');
    process.env.PATH = first;
    rea.enrichProcessPath();
    assert.equal(process.env.PATH.split(path.delimiter)[0], first, 'the starting PATH keeps priority');
  } finally { process.env.PATH = savedPath; }
  assert.match(rea.REA_VERSION, /^\d+\.\d+\.\d+$/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'rea.js'), 'utf8');
  assert.doesNotMatch(src, /rea-agents@latest/);
});

test('d20: every Design/Slides alias in the type manifest opens the canvas', () => {
  const ac = require('../electron/artifactcanvas');
  for (const lang of ['artboards', 'wireframe', 'mockup', 'design-canvas', 'presentations', 'ppt', 'deck-canvas', 'Design', 'slides']) {
    assert.equal(ac.isCanvas(lang), true, lang);
    assert.match(String(ac.canvasHtml(lang, 'x', '# A\n\ntext', null, {}) || ''), /<html/i, lang);
  }
  assert.equal(ac.isCanvas('html'), false);
});
