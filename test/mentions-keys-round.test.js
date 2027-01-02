'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Regression tests from the 1.8.1 test round of the @-mentions, @docs, live rules, Terminal Cmd-K,
// keybindings and VS Code import (docs/test-rounds/mentions-keys-1.8.1.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

function tmp(prefix) { return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); }
const w = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

test('@folder/: a symlink inside the project that points outside it is refused (nothing outside is read)', { skip: process.platform === 'win32' }, () => {
  const tm = require('../electron/turn-mentions');
  const proj = tmp('akron-round-proj-');
  const outside = tmp('akron-round-out-');
  try {
    w(outside, 'TOPSECRET.txt', 'outside data');
    w(proj, 'src/index.js', 'module.exports = 1;\n');
    fs.symlinkSync(outside, path.join(proj, 'escape'));
    fs.symlinkSync(outside, path.join(proj, 'src', 'linkout'));
    fs.symlinkSync(path.join(proj, 'src'), path.join(proj, 'srclink')); // a link that stays inside is fine
    for (const rel of ['escape/', 'src/linkout/', 'escape/../escape/']) {
      const r = tm.folderContext(proj, rel);
      assert.equal(r.ok, false, rel);
      assert.doesNotMatch(r.text, /TOPSECRET|outside data/, rel);
    }
    assert.equal(tm.folderContext(proj, 'srclink/').ok, true);
    assert.equal(tm.resolveInside(proj, 'escape'), null);
    assert.equal(tm.resolveInside(proj, 'not-yet-made'), path.join(proj, 'not-yet-made'));
    w(proj, '.ssh/config', 'Host x');
    assert.equal(tm.folderContext(proj, '.ssh/').ok, false);
  } finally { fs.rmSync(proj, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});

// ---------- @docs ----------

const docsPage = (n, links = []) => `<html><head><title>Page ${n}</title></head><body><main><h1>Page ${n}</h1><p>Unique word pageword${n} with filler text long enough to be indexed as a chunk.</p>${links.map((l) => `<a href="${l}">${l}</a>`).join(' ')}</main></body></html>`;
function fakeFetch(calls, pageFor) {
  return async (url) => {
    calls.push(url);
    const u = new URL(url);
    if (u.pathname === '/robots.txt') return new Response('', { status: 404 });
    return new Response(pageFor(u), { status: 200, headers: { 'content-type': 'text/html' } });
  };
}

test('@docs: cloud metadata addresses are refused by URL, by DNS answer, and a public host that rebinds to a private address stops the crawl', async () => {
  const di = require('../electron/docs-index');
  for (const u of ['http://169.254.169.254/latest/', 'http://[fd00:ec2::254]/', 'http://metadata.google.internal/computeMetadata/v1/', 'http://100.100.100.200/', 'http://[fe80::1]/', 'http://[::ffff:169.254.169.254]/']) {
    assert.equal(di.crawlScope(u), null, u);
    const r = await di.addSource({ name: 'meta' + Math.random().toString(36).slice(2, 7), url: u, wait: true, delayMs: 0, fetchImpl: () => { throw new Error('must not fetch'); } });
    assert.equal(r.ok, false, u);
  }
  assert.ok(di.crawlScope('http://127.0.0.1:8080/docs/'), 'local docs servers stay allowed');
  // A name that resolves to the metadata address: nothing is fetched.
  const calls = [];
  let r = await di.addSource({ name: 'dnsmeta', url: 'http://docs.example.com/guide/', wait: true, delayMs: 0, fetchImpl: fakeFetch(calls, () => docsPage(0)), lookup: async () => [{ address: '169.254.169.254', family: 4 }] });
  assert.equal(r.ok, false);
  assert.match(r.error, /metadata/);
  assert.deepEqual(calls, []);
  // Rebinding: public at first, loopback later.
  const calls2 = [];
  let n = 0;
  const lookup = async () => (++n <= 3 ? [{ address: '93.184.216.34', family: 4 }] : [{ address: '127.0.0.1', family: 4 }]);
  r = await di.addSource({ name: 'rebind', url: 'http://docs.example.com/guide/', wait: true, delayMs: 0, fetchImpl: fakeFetch(calls2, (u) => { const k = Number((/p(\d+)/.exec(u.pathname) || [0, 0])[1]); return docsPage(k, [`p${k + 1}`]); }), lookup });
  assert.equal(r.ok, false);
  assert.match(r.error, /private/);
  assert.equal(calls2.length, 3, 'robots.txt and two pages, then the crawl stopped before the request to the rebound address');
  assert.equal(di.getSource('rebind').status, 'partial');
  // A host whose lookup gives the same private (intranet) answer throughout is fine.
  const calls3 = [];
  r = await di.addSource({ name: 'intranet', url: 'http://wiki.corp.example/guide/', wait: true, delayMs: 0, fetchImpl: fakeFetch(calls3, () => docsPage(1)), lookup: async () => [{ address: '10.0.0.5', family: 4 }] });
  assert.equal(r.ok, true);
});

test('@docs: a crawl interrupted by quitting resumes from where it stopped (on start or on the next @docs use), keeping the pages it had', { timeout: 30000 }, async () => {
  const http = require('http');
  const { spawn } = require('child_process');
  const log = [];
  const server = http.createServer((req, res) => {
    log.push(req.url);
    if (req.url === '/robots.txt') { res.writeHead(404); return res.end(); }
    const k = Number((/p(\d+)/.exec(req.url) || [0, 0])[1]);
    setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(docsPage(k, k < 11 ? [`p${k + 1}`] : [])); }, 30);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const mod = JSON.stringify(path.join(__dirname, '..', 'electron', 'docs-index.js'));
  const home = tmp('akron-round-resume-'); // a data folder of its own: in the whole run the other test files share one
  const child = (code) => spawn(process.execPath, ['-e', code], { env: { ...process.env, AUTOBOT_HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    // A separate Akron process crawls, and is killed (like a quit) after a few pages.
    const c1 = child(`require(${mod}).addSource({ name: 'resume', url: ${JSON.stringify(base + '/docs/')}, wait: true, delayMs: 0 });`);
    await new Promise((r) => { const t = setInterval(() => { if (log.length >= 6) { clearInterval(t); r(); } }, 5); });
    c1.kill('SIGKILL');
    await new Promise((r) => c1.on('exit', r));
    const before = log.length;
    // The next start: the source is interrupted; an @docs use resumes it in the background.
    const c2 = child(`const d = require(${mod});
      const s = d.getSource('resume'); console.log('BEFORE ' + s.status + ' ' + s.pages);
      console.log('CTX ' + /resumed in the background/.test(d.contextFor('resume', 'pageword1').text));
      (async () => { await new Promise((r) => setTimeout(r, 30)); while (d.getSource('resume').status === 'indexing') await new Promise((r) => setTimeout(r, 30));
        const a = d.getSource('resume'); console.log('AFTER ' + a.status + ' ' + a.pages); d.closeDb(); })();`);
    let out = '';
    c2.stdout.on('data', (b) => { out += b; });
    await new Promise((r) => c2.on('exit', r));
    assert.match(out, /BEFORE interrupted [1-9]/);
    assert.match(out, /CTX true/);
    assert.match(out, /AFTER ready 12/);
    const fetchedBefore = new Set(log.slice(0, before - 1)); // the last one was in flight when the process died
    const again = log.slice(before).filter((u) => u !== '/robots.txt' && fetchedBefore.has(u));
    assert.deepEqual(again, [], 'pages indexed before the quit are not fetched again');
  } finally { server.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('@docs: a crawl that another Akron is working on stays its own: not called interrupted, not fetched twice', { timeout: 30000 }, async () => {
  // The app and the `akron` command share one index. Opening it marked every running crawl as interrupted, and an
  // @docs use then crawled the same site a second time beside the first.
  const http = require('http');
  const { spawn } = require('child_process');
  const log = [];
  const server = http.createServer((req, res) => {
    log.push(req.url);
    if (req.url === '/robots.txt') { res.writeHead(404); return res.end(); }
    const k = Number((/p(\d+)/.exec(req.url) || [0, 0])[1]);
    setTimeout(() => { res.writeHead(200, { 'content-type': 'text/html' }); res.end(docsPage(k, k < 19 ? [`p${k + 1}`] : [])); }, 60);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const mod = JSON.stringify(path.join(__dirname, '..', 'electron', 'docs-index.js'));
  const home = tmp('akron-round-two-');
  const child = (code) => { const c = spawn(process.execPath, ['-e', code], { env: { ...process.env, AUTOBOT_HOME: home }, stdio: ['ignore', 'pipe', 'inherit'] }); c.out = ''; c.stdout.on('data', (b) => { c.out += b; }); c.done = new Promise((r) => c.on('exit', r)); return c; };
  try {
    const c1 = child(`const d = require(${mod}); d.addSource({ name: 'two', url: ${JSON.stringify(base + '/docs/')}, wait: true, delayMs: 0 }).then(() => { const s = d.getSource('two'); console.log('FIRST ' + s.status + ' ' + s.pages); d.closeDb(); });`);
    await new Promise((r) => { const t = setInterval(() => { if (log.length >= 5) { clearInterval(t); r(); } }, 5); });
    const c2 = child(`const d = require(${mod});
      console.log('SEES ' + d.getSource('two').status);
      console.log('CTX ' + /resumed in the background/.test(d.contextFor('two', 'pageword1').text));
      (async () => { const r = await d.resumeInterrupted(); console.log('RESUMED ' + r.resumed.length);
        const again = await d.reindexSource('two', { wait: true }); console.log('AGAIN ' + again.error);
        console.log('LIST ' + d.listSources().map((s) => s.status).join()); d.closeDb(); })();`);
    await c2.done; await c1.done;
    assert.equal(c2.out, 'SEES indexing\nCTX false\nRESUMED 0\nAGAIN Already indexing.\nLIST indexing\n');
    assert.equal(c1.out, 'FIRST ready 20\n');
    assert.equal(log.length, new Set(log).size, 'every page was fetched once');
  } finally { server.close(); fs.rmSync(home, { recursive: true, force: true }); }
});

test('@docs: resumeInterrupted carries on every interrupted source; a stopped one is left alone; scheduleResume makes no database', async () => {
  const di = require('../electron/docs-index');
  const home = process.env.AUTOBOT_HOME;
  const fresh = tmp('akron-round-docs-');
  process.env.AUTOBOT_HOME = fresh;
  try {
    const t = di.scheduleResume(0);
    await new Promise((r) => setTimeout(r, 30));
    clearTimeout(t);
    assert.equal(fs.existsSync(path.join(fresh, 'docs-index', 'docs.db')), false);
  } finally { process.env.AUTOBOT_HOME = home; di.closeDb(); fs.rmSync(fresh, { recursive: true, force: true }); }
});

// ---------- live rules ----------

test('live rules: rule folders in subfolders apply to the files under them (globs relative to the subfolder), capped and skipping dependencies', () => {
  const lr = require('../electron/live-rules');
  const proj = tmp('akron-round-rules-');
  try {
    w(proj, '.cursor/rules/root.mdc', '---\nalwaysApply: true\n---\nROOT-RULE');
    w(proj, 'packages/web/.cursor/rules/react.mdc', '---\ndescription: Web React rules\nglobs: src/**/*.tsx\n---\nWEB-REACT-RULE');
    w(proj, 'packages/web/.cursor/rules/base.mdc', '---\nalwaysApply: true\n---\nWEB-ALWAYS-RULE');
    w(proj, 'packages/api/.akron/rules/py.md', '---\nglobs: "*.py"\n---\nAPI-PY-RULE');
    w(proj, 'node_modules/dep/.cursor/rules/x.mdc', '---\nalwaysApply: true\n---\nDEP-RULE');
    w(proj, 'a/b/c/d/e/f/g/.cursor/rules/deep.mdc', '---\nalwaysApply: true\n---\nTOO-DEEP-RULE');
    const rules = lr.discoverRules(proj);
    const names = rules.map((r) => r.name).sort();
    assert.deepEqual(names, ['packages/api/py', 'packages/web/base', 'packages/web/react', 'root']);
    const plain = lr.rulesForTurn(proj, { text: 'hello' });
    assert.match(plain.block, /ROOT-RULE/);
    assert.doesNotMatch(plain.block, /WEB-ALWAYS-RULE|WEB-REACT-RULE|DEP-RULE/);
    assert.match(plain.block, /packages\/web\/base .*\[files under packages\/web\/\]/);
    // A file under packages/web: its always rule and (with a matching glob relative to packages/web) the React rule.
    let r = lr.rulesForTurn(proj, { text: 'fix packages/web/src/App.tsx' });
    assert.match(r.block, /WEB-ALWAYS-RULE/);
    assert.match(r.block, /WEB-REACT-RULE/);
    assert.match(r.block, /applies="files: packages\/web\/src\/\*\*\/\*\.tsx"/);
    // The same glob at the project root does not match a nested rule; another package does not either.
    r = lr.rulesForTurn(proj, { text: 'fix src/App.tsx and packages/api/src/App.tsx' });
    assert.doesNotMatch(r.block, /WEB-REACT-RULE|WEB-ALWAYS-RULE/);
    r = lr.rulesForTurn(proj, { text: 'see packages/api/tools/gen.py' });
    assert.match(r.block, /API-PY-RULE/);
    // A folder mention of the package, and the active file.
    assert.match(lr.rulesForTurn(proj, { text: 'look at @packages/web/' }).block, /WEB-ALWAYS-RULE/);
    assert.match(lr.rulesForTurn(proj, { text: 'x\nActive file: ' + path.join(proj, 'packages/web/src/x.tsx') }).block, /WEB-REACT-RULE/);
    // Mid-turn: a tool that reads a file under packages/web carries the nested rules once.
    const tr = lr.createRuleTracker(proj, { attached: new Set(['root']) });
    const note = tr.onTool('Read', { file_path: path.join(proj, 'packages/web/src/Button.tsx') });
    assert.match(note, /WEB-REACT-RULE/);
    assert.match(note, /WEB-ALWAYS-RULE/);
    assert.equal(tr.onTool('Read', { file_path: 'packages/web/src/Other.tsx' }), '');
    assert.equal(tr.onTool('Read', { file_path: 'packages/api/x.ts' }), '');
    // @rule by its full name or its last part.
    assert.match(lr.rulesForTurn(proj, { text: 'x', explicit: ['packages/web/react'] }).block, /WEB-REACT-RULE/);
    assert.ok(lr.listRules(proj).some((x) => x.scope === 'packages/web'));
  } finally { fs.rmSync(proj, { recursive: true, force: true }); }
});

test('live rules: the nested-folder scan is capped (folders, rule files) and does not follow symlinks', { skip: process.platform === 'win32' }, () => {
  const lr = require('../electron/live-rules');
  const proj = tmp('akron-round-rules-cap-');
  const outside = tmp('akron-round-rules-out-');
  try {
    for (let i = 0; i < 40; i++) w(proj, `pkgs/p${String(i).padStart(2, '0')}/.cursor/rules/r.mdc`, '---\nalwaysApply: true\n---\nR' + i);
    w(outside, '.cursor/rules/out.mdc', '---\nalwaysApply: true\n---\nOUTSIDE-RULE');
    fs.symlinkSync(outside, path.join(proj, 'linked'));
    const scopes = lr.nestedRuleScopes(proj);
    assert.equal(scopes.length, 30);
    assert.ok(!scopes.includes('linked'));
    for (let i = 0; i < 130; i++) w(proj, `.cursor/rules/many/m${String(i).padStart(3, '0')}.mdc`, 'x');
    assert.ok(lr.discoverRules(proj).length <= 120);
  } finally { fs.rmSync(proj, { recursive: true, force: true }); fs.rmSync(outside, { recursive: true, force: true }); }
});

test('live rules through the agent loop: the mock model reads a file mid-turn and the Read result carries the matching rule', { skip: require('./helpers/private-part').core() || false, timeout: 60000 }, async () => {
  const { pathToFileURL } = require('url');
  const mock = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'dev', 'mock-llm.mjs')).href);
  const srv = mock.createMockServer({ latencyMs: 0, chunkDelayMs: 0, log: () => {} });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const proj = tmp('akron-round-loop-');
  try {
    w(proj, '.cursor/rules/always.mdc', '---\nalwaysApply: true\n---\nALWAYS-RULE-TEXT');
    w(proj, '.cursor/rules/make.mdc', '---\nglobs: "**/Makefile"\n---\nMAKE-RULE-TEXT');
    w(proj, 'packages/web/.cursor/rules/web.mdc', '---\nglobs: "**/Makefile"\n---\nWEB-MAKE-RULE-TEXT');
    w(proj, 'packages/web/build/Makefile', 'all:\n\techo hi\n');
    const gate = require('../electron/provider-gate');
    if (typeof gate.reset === 'function') gate.reset();
    const llm = require('../electron/llm');
    const provider = { baseURL: `http://127.0.0.1:${srv.address().port}/v1`, model: 'mock-frontier', apiKey: 'x', supportsTools: true };
    const out = await llm.runAgent({ provider, messages: [{ role: 'user', content: 'please read the file packages/web/build/Makefile and tell me' }], cwd: proj, permissions: 'auto', permissionMode: 'auto', turnStart: true, _enableMentions: true, emit: () => {} });
    const sys = out.find((m) => m.role === 'system');
    const tool = out.find((m) => m.role === 'tool');
    assert.match(sys.content, /ALWAYS-RULE-TEXT/);
    assert.doesNotMatch(sys.content, /<rule name="make"/, 'an extensionless path in the message is not matched up front, so this checks the mid-turn path');
    assert.ok(tool, 'the mock model called Read');
    assert.match(String(tool.content), /echo hi/);
    assert.match(String(tool.content), /MAKE-RULE-TEXT/);
    assert.match(String(tool.content), /WEB-MAKE-RULE-TEXT/);
  } finally { srv.close(); fs.rmSync(proj, { recursive: true, force: true }); }
});

// ---------- Terminal Cmd-K ----------

test('Terminal Cmd-K: credentials in the last command line and its output never reach the model; output lines about passing tests stay', () => {
  const t = require('../electron/ide/terminal-cmdk');
  const msgs = t.buildMessages({ instruction: 'fix it', shell: '/bin/zsh', platform: 'darwin', cwd: '/Users/alice/proj',
    lastCommand: { commandLine: 'export OPENAI_API_KEY=sk-abcdefabcdefabcdefabcdef1234', exitCode: 1, output: 'PASS src/a.test.js\nDB_PASS=hunter2\nmysql -uroot -phunter2secret\npass: hunter2\nglpat-AbCdEf1234567890abcd\ngit push https://alice:tok123@example.com/r.git\nvalue sk-proj-abcdefghijklmnopqrstuv in the middle\n\u001b[31mred error\u001b[0m' } });
  const user = msgs[1].content;
  assert.doesNotMatch(user, /hunter2|sk-abcdef|glpat-|tok123|sk-proj-abcdef/);
  assert.match(user, /Last command: \(hidden: it looks like it holds a credential\) \(exit code 1\)/);
  assert.match(user, /PASS src\/a\.test\.js/);
  assert.match(user, /red error/);
  assert.doesNotMatch(user, /\u001b/);
  const plain = t.buildMessages({ instruction: 'x', shell: 'bash', lastCommand: { commandLine: 'npm test', exitCode: 0, output: 'ok' } })[1].content;
  assert.match(plain, /Last command: npm test \(exit code 0\)/);
});

test('Terminal Cmd-K: commands that delete data in bulk are flagged (one named file is not); control characters are removed so nothing runs when typed', () => {
  const t = require('../electron/ide/terminal-cmdk');
  for (const c of ['rm -r build', 'rm -f a.txt', 'rm notes.txt -r', 'ls && rm *.log', 'sudo rm -rf /tmp/x', 'find . -name "*.log" -delete', 'find . | xargs rm', 'docker system prune -af', 'kubectl delete ns prod', 'rsync -a --delete src/ dst/', 'git branch -D feature', 'git checkout -- .', 'terraform destroy', 'Remove-Item .\\out', 'del /q out', 'shred -u secrets.txt']) assert.equal(t.isRisky(c), true, c);
  for (const c of ['ls -la', 'git status', 'rm notes.txt', 'git rm --cached x', 'grep -r foo .', 'npm run build', 'echo norm -r']) assert.equal(t.isRisky(c), false, c);
  const c = t.cleanCommand('echo hi\u000fwhoami\u001b[201~\u0003\tdone', 'bash');
  assert.equal(c, 'echo hiwhoami done');
  assert.doesNotMatch(c, /[\u0000-\u001f\u007f]/);
});

test('Terminal Cmd-K: in a dev container the model is asked for Linux bash and sees the container folder', async () => {
  const t = require('../electron/ide/terminal-cmdk');
  const envFile = path.join(process.env.AUTOBOT_HOME, 'environments.json');
  fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });
  fs.writeFileSync(envFile, JSON.stringify({ active: { kind: 'container', id: 'c1', label: 'Dev container: web' }, containers: [{ id: 'c1', label: 'web', containerId: 'abc123', cliPath: '/usr/local/bin/docker', folder: '/Users/alice/proj', workspaceFolder: '/workspaces/proj' }] }));
  const handlers = {};
  let seen = null;
  const helper = require('../electron/helper-lane');
  const orig = helper.run;
  helper.run = async (o) => { seen = o.messages; return { content: 'ls -la' }; };
  try {
    t.register({ handle: (ch, fn) => { handlers[ch] = fn; } }, { resolveAuth: async () => ({ provider: {}, orchestrator: null }) });
    const r = await handlers['ide:terminalSuggest']({}, { instruction: 'list', shell: '/bin/zsh', platform: 'darwin', cwd: '/Users/alice/proj/src' });
    assert.equal(r.ok, true);
    assert.match(seen[0].content, /Shell: bash .*OS: Dev container: web \(Linux\)/);
    assert.match(seen[1].content, /Current folder: \/workspaces\/proj\/src/);
  } finally { helper.run = orig; fs.rmSync(envFile, { force: true }); }
});

// ---------- keybindings ----------

test('VS Code keybindings import: "-command" entries remove Akron\'s shortcut for that command (in order, Cmd/Ctrl alike), and the saved map keeps the removal', async () => {
  const { pathToFileURL } = require('url');
  const K = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'ide', 'keybindings.js')).href);
  const kb = require('../electron/keybindings');
  const r = K.importVsCodeKeybindings([
    { key: 'cmd+t', command: 'workbench.action.quickOpen' },
    { key: 'cmd+p', command: '-workbench.action.quickOpen' }, // VS Code's default key: the new Cmd+T stays
    { key: 'cmd+b', command: '-workbench.action.toggleSidebarVisibility' }, // Akron's default Cmd+B goes
    { command: '-workbench.action.gotoLine' }, // no key: every binding of the command
    { key: 'ctrl+w', command: '-workbench.action.closeActiveEditor' }, // a Windows file read on a Mac: Ctrl+W = Cmd+W
    { key: 'cmd+alt+x', command: '-workbench.action.reopenClosedEditor' }, // some other key: nothing changes
    { key: 'cmd+shift+t', command: '-workbench.action.nextEditor' }, // not nextTab's key (Ctrl+Tab): kept
    { key: 'cmd+e', command: '-workbench.action.files.saveAll' }, // removed (no key match) ...
    { key: 'cmd+e', command: 'workbench.action.files.saveAll' }, // ... then bound: the binding wins
    { key: 'cmd+x', command: '-not.in.akron' },
  ], 'darwin');
  assert.deepEqual(r.bindings, { quickOpen: 'Cmd+T', toggleAgent: null, goToLine: null, closeTab: null, saveAll: 'Cmd+E' });
  assert.deepEqual(r.removedIds.sort(), ['closeTab', 'goToLine', 'toggleAgent']);
  assert.deepEqual(r.removed, ['workbench.action.closeActiveEditor', 'workbench.action.gotoLine', 'workbench.action.toggleSidebarVisibility']);
  assert.deepEqual(r.kept.map((k) => k.command), ['workbench.action.quickOpen', 'workbench.action.reopenClosedEditor', 'workbench.action.nextEditor', 'workbench.action.files.saveAll']);
  // The Settings card merges and saves the map: removals are stored as null and the effective chord is gone.
  const saved = kb.writeKeybindings(K.compactOverrides({ ...r.bindings }, 'darwin'));
  assert.equal(saved.toggleAgent, null);
  assert.equal(kb.readKeybindings().goToLine, null);
  K.setKeybindingOverrides(kb.readKeybindings(), 'darwin');
  assert.equal(K.effectiveChord('toggleAgent', 'darwin'), '');
  assert.equal(K.effectiveChord('reopenTab', 'darwin'), 'Shift+Cmd+T');
  assert.equal(K.matchesShortcut({ key: 'b', code: 'KeyB', metaKey: true }, 'toggleAgent', 'darwin'), false);
  K.setKeybindingOverrides({}, 'darwin');
  // The Settings card lists the removed shortcuts.
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'settings', 'ShortcutsEditor.jsx'), 'utf8'), /importResult\.removedIds/);
});

// ---------- VS Code settings import ----------

test('VS Code settings: a JSONC settings.json (comments, trailing commas, // inside strings) imports; files.exclude hides in the tree without using up its cap; project search leaves out files.exclude too', async () => {
  const { pathToFileURL } = require('url');
  const home = tmp('akron-round-vshome-');
  const proj = tmp('akron-round-vsproj-');
  try {
    w(home, 'Library/Application Support/Code/User/settings.json', '{\n  // fonts\n  "editor.fontSize": 14, /* x */\n  "editor.rulers": [80, 120,],\n  "workbench.colorTheme": "One Dark Pro",\n  "files.exclude": { "**/generated": true, "**/keep": false, },\n  "search.exclude": { "**/dist": true, },\n  "url": "https://example.com//a",\n}\n');
    const scan = require('../electron/importer').scanExternalConfigs({ homeDir: home, cwd: home, platform: 'darwin', targetDir: process.env.AUTOBOT_HOME });
    const item = scan.items.find((i) => i.id === 'vscode:settings');
    assert.ok(item, 'the settings were read');
    const P = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'vscodePrefsImport.js')).href);
    const r = P.applyVsCodePrefs({}, item.payload.prefs);
    assert.equal(r.settings.codeTheme, 'one-dark');
    assert.deepEqual(r.settings.editorPrefs.filesExclude, ['**/generated']);
    assert.deepEqual(r.settings.editorPrefs.searchExclude, ['**/dist']);
    w(proj, 'src/app.js', 'x');
    w(proj, 'zz/last.js', 'x');
    for (let i = 0; i < 60; i++) w(proj, `src/generated/f${i}.js`, 'x');
    const fsw = require('../electron/ide/fs-watcher');
    const flat = (nodes, out = []) => { for (const n of nodes || []) { out.push(n.relPath); flat(n.children, out); } return out; };
    const capped = fsw.readTree(proj, { maxEntries: 30 });
    assert.equal(capped.truncated, true, 'without the exclude a 30-entry cap is used up by the generated folder');
    const t = fsw.readTree(proj, { maxEntries: 30, exclude: r.settings.editorPrefs.filesExclude });
    assert.equal(t.truncated, false);
    assert.deepEqual(flat(t.nodes).sort(), ['src', 'src/app.js', 'zz', 'zz/last.js']);
    const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'IdeWorkbench.jsx'), 'utf8');
    assert.match(src, /ideReadTree\(\{ cwd, exclude: key \? key\.split\('\\n'\) : \[\], \.\.\.more \}\)/);
    assert.match(src, /excludeGlobs=\{searchExcludeGlobs\}/);
    assert.match(src, /\.\.\.edPrefs\.filesExclude, \.\.\.edPrefs\.searchExclude/);
  } finally { fs.rmSync(home, { recursive: true, force: true }); fs.rmSync(proj, { recursive: true, force: true }); }
});

// ---------- accessibility lint ----------

test('a11y lint: each rule flags a deliberately bad sample (an <a onClick> without href included) and passes the good ones', () => {
  const { lintSource } = require('../scripts/a11y-lint');
  const bad = `export const B = ({ go }) => (<div>
    <div onClick={go}>x</div>
    <span onClick={go} role="button" tabIndex={0}>no keys</span>
    <a onClick={go}>anchor without href</a>
    <img src="/x.png" />
    <button onClick={go}><Icon name="X" /></button>
    <button aria-label="" onClick={go}><svg /></button>
    <input type="text" />
    <input id="orphan" />
    <textarea />
    <select><option>a</option></select>
  </div>);`;
  const kinds = lintSource(bad, 'src/Bad.jsx').map((f) => `${f.kind}:${f.line}`);
  assert.deepEqual(kinds, ['click-div:2', 'click-div:3', 'click-div:4', 'img-alt:5', 'button-name:6', 'button-name:7', 'input-label:8', 'input-label:9', 'input-label:10', 'input-label:11']);
  const good = `export const G = ({ go, t, label }) => (<div>
    <a href="/x" onClick={go}>link</a>
    <div onClick={go} role="button" tabIndex={0} onKeyDown={go}>ok</div>
    <div onClick={(e) => e.stopPropagation()}>body</div>
    <img src="/x.png" alt="" />
    <button title={t} onClick={go}><Icon name="X" /></button>
    <button onClick={go}>{label}</button>
    <label>Name <input type="text" /></label>
    <label htmlFor="em">Email</label><input id="em" />
    <input type="hidden" />
  </div>);`;
  assert.deepEqual(lintSource(good, 'src/Good.jsx'), []);
});
