'use strict';
require('./helpers/seal-home');
// Hunt round 23, group "data": sessions, checkpoints, search, projects, git views and mentions. Temp folders only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h61data-')));
process.env.AUTOBOT_HOME = path.join(base, 'home');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });
test.after(() => fs.rmSync(base, { recursive: true, force: true }));

const ENV = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' };
const git = (cwd, ...a) => String(execFileSync('git', a, { cwd, stdio: 'pipe', env: ENV })).trim();
let n = 0;
function makeRepo(files = { 'foo.js': 'a\n' }) {
  const dir = path.join(base, `repo${++n}`);
  fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main');
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'first');
  return dir;
}
const tick = () => new Promise((r) => setTimeout(r, 15));

test('rewinding one turn further back also restores files the first rewind wrote', async () => {
  const ck = require('../electron/checkpoints');
  const f = path.join(base, 'step.txt');
  fs.writeFileSync(f, 'v0');
  ck.snapshotFile('step', 't1', f); fs.writeFileSync(f, 'v1'); ck.capturePostWrites('step');
  await tick();
  ck.snapshotFile('step', 't2', f); fs.writeFileSync(f, 'v2'); ck.capturePostWrites('step');
  assert.deepEqual(ck.restore('step', 't2').skipped, []);
  assert.equal(fs.readFileSync(f, 'utf8'), 'v1');
  const r = ck.restore('step', 't1');
  assert.deepEqual(r.skipped, []);
  assert.equal(fs.readFileSync(f, 'utf8'), 'v0');
  // An edit the user makes after a rewind is still theirs.
  fs.writeFileSync(f, 'mine');
  assert.equal(ck.restore('step', 't1').skippedReasons[f], 'changed since');
  assert.equal(fs.readFileSync(f, 'utf8'), 'mine');
});

test('a YAML list written at the key\'s own column is read', () => {
  const { parseFrontmatter } = require('../electron/frontmatter');
  const fm = parseFrontmatter('---\nname: x\nallowed-tools:\n- Read\n- Grep\ndescription: hi\nempty:\n---\nbody');
  assert.deepEqual(fm, { name: 'x', 'allowed-tools': ['Read', 'Grep'], description: 'hi', empty: '' });
});

test('createTask takes blocked_by', () => {
  const r = require('../electron/tasks').createTask({ team: 'h61', subject: 'x', blocked_by: ['1'] });
  assert.deepEqual(r.task.blockedBy, ['1']);
});

test('opening a folder that is already a project keeps its name, group and settings', async () => {
  const ps = require('../electron/projects-store');
  const repo = makeRepo();
  const { project } = await ps.addFolder(repo);
  ps.rename(project.id, 'My shop'); ps.setGroup(project.id, 'Work'); ps.setSettings(project.id, { setupScript: 'npm ci', env: { A: '1' } });
  ps.setHidden(project.id, true);
  const again = (await ps.addFolder(repo)).project;
  assert.equal(again.id, project.id);
  assert.equal(again.name, 'My shop');
  assert.equal(again.group, 'Work');
  assert.equal(again.settings.setupScript, 'npm ci');
  assert.deepEqual(again.settings.env, { A: '1' });
  assert.equal(again.addedAt, project.addedAt);
  assert.equal(again.hidden, false);
  assert.equal(ps.list().filter((p) => p.path === repo).length, 1);
});

test('a workspace opens on an existing branch whose name has special characters', async () => {
  const ps = require('../electron/projects-store');
  const pw = require('../electron/project-workspaces');
  const repo = makeRepo();
  git(repo, 'branch', 'fix#12');
  const { project } = await ps.addFolder(repo);
  const r = await pw.createWorkspace(project.id, { kind: 'branch', branch: 'fix#12' }, { isFree: async () => true });
  assert.equal(r.ok, true, r.error);
  assert.equal(git(r.workspace.path, 'rev-parse', '--abbrev-ref', 'HEAD'), 'fix#12');
});

test('@git:branch reads the names git lists, and a name before punctuation', async () => {
  const { gitContext } = require('../electron/turn-mentions');
  const repo = makeRepo();
  git(repo, 'branch', 'fix#12');
  git(repo, 'branch', 'feature/größe');
  const ask = (value) => gitContext(repo, { kind: 'git', sub: 'branch', value });
  for (const v of ['fix#12', 'feature/größe', 'fix#12,', 'main.']) { const r = await ask(v); assert.equal(r.ok, true, `${v}: ${r.text}`); }
  for (const v of ['main~1', 'HEAD^', 'main..fix#12', '--output=x', 'main@{1}', 'nope']) assert.equal((await ask(v)).ok, false, v);
});

test('diffs keep their a/ b/ paths whatever the user\'s diff prefix settings are', () => {
  const { gitDiffFiles } = require('../electron/git');
  const scm = require('../electron/ide/scm');
  const repo = makeRepo({ 'foo.js': 'a\n', 'credentials.json': '{"x":1}\n' });
  fs.writeFileSync(path.join(repo, 'foo.js'), 'b\n');
  fs.writeFileSync(path.join(repo, 'credentials.json'), '{"x":"hello-there"}\n');
  for (const key of ['diff.mnemonicPrefix', 'diff.noprefix']) {
    git(repo, 'config', key, 'true');
    assert.deepEqual(gitDiffFiles(repo).map((f) => f.relPath).sort(), ['credentials.json', 'foo.js'], key);
    const raw = String(execFileSync('git', require('../electron/git-safe').gitArgsFor(['diff', 'HEAD'], repo), { cwd: repo }));
    assert.deepEqual(scm.filterDiffForModel(raw).omitted, ['credentials.json'], key);
    git(repo, 'config', '--unset', key);
  }
});

test('Search finds typed text, not a pattern, and uses the bundled ripgrep', { skip: !require('../electron/ide/search').resolveRipgrep() }, async () => {
  const { searchFiles } = require('../electron/search');
  const dir = path.join(base, 'find');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'a.js'), 'const x = useState(1);\nlist[0] = 1;\n');
  const PATH = process.env.PATH;
  process.env.PATH = path.join(base, 'no-programs-here');
  try {
    assert.equal((await searchFiles({ query: 'useState(', cwd: dir })).length, 1);
    assert.equal((await searchFiles({ query: 'list[0]', cwd: dir })).length, 1);
    assert.equal((await searchFiles({ query: 'x.=', cwd: dir })).length, 0);
  } finally { process.env.PATH = PATH; }
});

function writeTurn(root, conv, id, startedAt, title, text) {
  fs.mkdirSync(path.join(root, conv), { recursive: true });
  fs.writeFileSync(path.join(root, conv, `${id}.jsonl`), [
    { t: 0, type: 'turn', turnId: id, convId: conv, startedAt, title },
    { t: text.length * 100, type: 'text', text },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n');
}

test('Ask History: newest first, in every script, and a word at a sentence end is found', async () => {
  const { searchHistory } = require('../electron/session-index');
  const root = path.join(base, 'sessions'); const dbPath = path.join(base, 'idx', 'i.db');
  const now = Date.now();
  writeTurn(root, 'old', 't1', now - 9e8, 'Old', 'We fixed the callback. It took a very long while to find out why.');
  writeTurn(root, 'new', 't2', now - 1e5, 'New', 'We fixed the callback.');
  writeTurn(root, 'ru', 't3', now - 5e5, 'Привет', 'Исправлена Ошибка входа.');
  const find = async (query) => (await searchHistory({ query, sessionsRoot: root, dbPath })).hits;
  const hits = await find('callback');
  assert.deepEqual(hits.map((h) => h.convId), ['new', 'old']);
  assert.ok(Math.abs(hits[0].ts - now) < 2e5, 'a real date, not milliseconds since the turn began');
  assert.deepEqual((await find('ошибка')).map((h) => h.convId), ['ru']);
});

test('Ask History: an unreadable or older index is made again', async () => {
  const { searchHistory } = require('../electron/session-index');
  const root = path.join(base, 'sessions2');
  writeTurn(root, 'c', 't1', Date.now(), 'T', 'pineapple');
  const broken = path.join(base, 'broken.db');
  fs.writeFileSync(broken, Buffer.alloc(8192));
  assert.equal((await searchHistory({ query: 'pineapple', sessionsRoot: root, dbPath: broken })).hits.length, 1);
  const junk = path.join(base, 'junk.db');
  fs.writeFileSync(junk, 'this is not a database '.repeat(400));
  assert.equal((await searchHistory({ query: 'pineapple', sessionsRoot: root, dbPath: junk })).hits.length, 1);
});

test('docs search terms keep words of every script', () => {
  const { queryTerms } = require('../electron/docs-index');
  assert.deepEqual(queryTerms('How do I установить пакет?'), ['do', 'установить', 'пакет']);
});

// ---------------------------------------------------------------- documents
test('documents: entities, CSV text, RTF text and an unknown sheet name', async () => {
  const ds = require('../electron/doc-studio');
  const JSZip = require('jszip');
  const zip = new JSZip();
  zip.file('ppt/slides/slide1.xml', '<p:sld><a:t>write &amp;lt;b&amp;gt; &amp; go</a:t></p:sld>');
  const pptx = path.join(base, 'e.pptx');
  fs.writeFileSync(pptx, await zip.generateAsync({ type: 'nodebuffer' }));
  assert.match((await ds.readDocument(pptx)).text, /write &lt;b&gt; & go/);

  const csv = path.join(base, 'a.csv');
  fs.writeFileSync(csv, 'naam,größe,code\nПривет,é,00712\n');
  assert.match((await ds.readDocument(csv)).text, /größe[\s\S]*Привет[\s\S]*00712/);
  const bad = await ds.readDocument(csv, { sheet: 'nope' }).then((r) => (r.ok === false ? r.error : 'no error'), (e) => e.message);
  assert.match(bad, /No sheet named "nope"/);

  const rtf = path.join(base, 'a.rtf');
  fs.writeFileSync(rtf, "{\\rtf1\\ansi\\ansicpg1252{\\fonttbl{\\f0 Helvetica;}}\\uc1 It\\u8217\\'92s \\u1055?\\u1088? ok\\par next}", 'latin1');
  assert.equal((await ds.readDocument(rtf)).text, 'It’s Пр ok\nnext');
});

test('archives: long tar paths are kept, links make no empty files, two files of one name both go in a zip', { skip: process.platform === 'win32' }, async () => {
  const ds = require('../electron/doc-studio');
  const long = `${'d'.repeat(60)}/${'e'.repeat(60)}/${'f'.repeat(60)}`;
  fs.mkdirSync(path.join(base, 'tar', 'src', long), { recursive: true });
  fs.writeFileSync(path.join(base, 'tar', 'src', long, 'x.txt'), 'hi');
  fs.symlinkSync('nowhere', path.join(base, 'tar', 'src', 'link'));
  execFileSync('tar', ['-czf', path.join(base, 'a.tgz'), '-C', path.join(base, 'tar'), 'src'], { env: { ...process.env, COPYFILE_DISABLE: '1' } });
  const out = path.join(base, 'untar');
  ds.extractArchive(path.join(base, 'a.tgz'), out);
  assert.equal(fs.readFileSync(path.join(out, 'src', long, 'x.txt'), 'utf8'), 'hi');
  assert.deepEqual(fs.readdirSync(path.join(out, 'src')), ['d'.repeat(60)]);
  assert.deepEqual(fs.readdirSync(out), ['src']);

  for (const d of ['p', 'q']) { fs.mkdirSync(path.join(base, d)); fs.writeFileSync(path.join(base, d, 'index.js'), d); }
  const z = path.join(base, 'two.zip');
  await ds.generateDocument({ format: 'zip', path: z, files: ['p/index.js', 'q/index.js'], cwd: base });
  const back = await require('jszip').loadAsync(fs.readFileSync(z));
  const texts = await Promise.all(Object.values(back.files).filter((f) => !f.dir).map((f) => f.async('string')));
  assert.deepEqual(texts.sort(), ['p', 'q']);
});

test('the workspace mind map shows the goal and the tasks of the last run', () => {
  const mm = require('../electron/mindmap');
  const w = path.join(base, 'mm');
  fs.mkdirSync(w);
  mm.updateFromRun(w, { messages: [
    { role: 'user', content: 'Build a shop' },
    { role: 'assistant', content: '', tool_calls: [{ id: '1', function: { name: 'TodoWrite', arguments: { todos: [{ content: 'cart page', status: 'pending' }] } } }] },
  ] });
  const md = mm.buildWorkspaceMarkdown(w);
  assert.match(md, /Build a shop/);
  assert.match(md, /## Tasks\n- .*cart page/);
});

// ---------------------------------------------------------------- IDE
test('the file tree follows .gitignore as git does: /anchored, dir/ only and !kept', () => {
  const p = path.join(base, 'tree');
  for (const d of ['src/build', 'src/lib', 'build', 'cfg']) fs.mkdirSync(path.join(p, d), { recursive: true });
  for (const f of ['src/build/a.js', 'src/lib/a.js', 'build/b.js', '.env', '.env.example', 'cfg/logs']) fs.writeFileSync(path.join(p, f), '1');
  fs.writeFileSync(path.join(p, '.gitignore'), '/build\n/lib\n.env*\n!.env.example\nlogs/\n');
  const seen = [];
  (function walk(nodes) { for (const x of nodes) { seen.push(x.relPath.replace(/\\/g, '/')); if (x.children) walk(x.children); } })(require('../electron/ide/fs-watcher').readTree(p).nodes);
  for (const f of ['src/build', 'src/lib', 'cfg/logs', '.env.example']) assert.ok(seen.includes(f), `${f} is shown`);
  for (const f of ['build', '.env']) assert.ok(!seen.includes(f), `${f} is hidden`);
});

const hasPython = (() => { try { execFileSync('python3', ['-c', 'import pdb'], { stdio: 'ignore' }); return true; } catch (_) { return false; } })();
test('the Python debugger ends with the script and does not run it a second time', { skip: !hasPython }, async () => {
  const dbg = require('../electron/ide/debugger');
  const py = path.join(base, 'x.py');
  fs.writeFileSync(py, `x = 1\nopen(${JSON.stringify(path.join(base, 'runs.txt'))}, "a").write("run ")\n`);
  const events = [];
  const r = await dbg.startDebug({ cwd: base, filePath: py, breakpoints: [{ file: py, line: 2 }], onEvent: (e) => events.push(e) });
  assert.ok(r.sessionId, JSON.stringify(r));
  events.length = 0;
  try {
    await dbg.debugCommand({ sessionId: r.sessionId, action: 'continue' });
    for (let i = 0; i < 100 && !events.some((e) => e.type === 'terminated'); i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.ok(events.some((e) => e.type === 'terminated'));
    assert.ok(!events.some((e) => e.type === 'paused'));
    assert.equal(fs.readFileSync(path.join(base, 'runs.txt'), 'utf8'), 'run ');
  } finally { dbg.stopAllDebuggers(); }
});

test('the IDE layout keeps the Extensions and Debug tabs and a wide right panel', () => {
  const l = require('../electron/ide/layout-store').sanitizeLayout({ cwd: base, leftTab: 'extensions', bottomTab: 'debug', rightW: 700 });
  assert.deepEqual([l.leftTab, l.bottomTab, l.rightW], ['extensions', 'debug', 700]);
});

test('an SSH terminal shows a character that arrives in two chunks', async () => {
  const { EventEmitter } = require('events');
  const env = require('../electron/environments');
  const keep = { isRemoteActive: env.isRemoteActive, getActive: env.getActive, openSshShell: env.openSshShell };
  const stream = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), write() {}, setWindow() {}, end() {}, close() {} });
  Object.assign(env, { isRemoteActive: () => true, getActive: () => ({ id: 'h', kind: 'ssh' }), openSshShell: async () => ({ conn: { end() {} }, stream }) });
  try {
    let text = '';
    const pty = require('../electron/ide/pty');
    const r = await pty.createPty({ cwd: base }, { onData: (_id, d) => { text += d; }, onExit() {} });
    assert.equal(r.backend, 'ssh-pty', JSON.stringify(r));
    await tick();
    const b = Buffer.from('größe ✓');
    for (const byte of b) stream.emit('data', Buffer.from([byte]));
    assert.equal(text, 'größe ✓');
    stream.emit('close');
  } finally { Object.assign(env, keep); }
});

// ---------------------------------------------------------------- browser cookies, design canvas
test('cookies.txt: HttpOnly cookies (sign-ins) are imported, comments are not', () => {
  const { parseCookiesTxt } = require('../electron/ipc/ipc-features-2');
  const row = (...f) => f.join('\t');
  const list = parseCookiesTxt(['# Netscape HTTP Cookie File', '',
    row('#HttpOnly_.example.com', 'TRUE', '/', 'TRUE', '1900000000', 'sid', 'abc'),
    row('example.com', 'FALSE', '/a', 'FALSE', '0', 'theme', 'dark'),
    row('# example.com', 'FALSE', '/', 'FALSE', '0', 'off', '1')].join('\r\n'));
  assert.deepEqual(list, [
    { domain: '.example.com', cpath: '/', secure: true, httpOnly: true, expires: '1900000000', name: 'sid', value: 'abc' },
    { domain: 'example.com', cpath: '/a', secure: false, httpOnly: false, expires: '0', name: 'theme', value: 'dark' },
  ]);
});

test('duplicating an artboard leaves the comments of the later artboards on their own artboard', () => {
  const { designRuntime } = require('../electron/artifactcanvas-runtime');
  const on = {};
  let saved = null;
  const document = { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: (t, fn) => { on[t] = fn; } };
  const window = { helioArtifact: { save: async (s) => { saved = JSON.parse(JSON.stringify(s)); } } };
  new Function('document', 'window', `(${designRuntime})({ boards: [{ name: 'A' }, { name: 'B' }], comments: [{ i: 0, x: 5, y: 5, text: 'on A' }, { i: 1, x: 5, y: 5, text: 'on B' }] })`)(document, window);
  const btn = { getAttribute: (k) => ({ 'data-act': 'dup', 'data-i': '0' })[k] };
  on.click({ target: { closest: () => btn } });
  assert.deepEqual(saved.boards.map((b) => b.name), ['A', 'A copy', 'B']);
  assert.deepEqual(saved.comments.map((c) => [saved.boards[c.i].name, c.text]), [['A', 'on A'], ['B', 'on B']]);
});
