'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
// Hunt 61, area "agent": permission rules under every tool name and path form, tool output, patches, shells.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const perms = require('../electron/permissions');
const tools = require('../electron/tools');
const tmp = (n) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `h61-${n}-`)));

test('a file rule is judged on the path the executor opens, whatever the argument is called', () => {
  const cwd = tmp('rules');
  const P = { deny: ['Read(./.env)', 'Read(~/.keys/**)', 'Write(./secret.txt)'], allow: ['Write(src/**)'], ask: [] };
  const d = (t, a) => perms.decide(P, t, a, { cwd, mode: 'manual' }).decision;
  for (const a of [{ path: '.env' }, { filename: '.env' }, { file: '.env' }, { filePath: '.env' }, { path: ' .env' },
    { file_path: 'ok.js', path: '.env' }, { path: '~/.keys/a' }, { path: path.join(os.homedir(), '.keys', 'a') }, { path: '../.env', cwd: 'sub' }]) {
    assert.equal(d('Read', a), 'deny', JSON.stringify(a));
  }
  assert.equal(d('Write', { filename: 'secret.txt', content: 'x' }), 'deny');
  // an allow rule covers the call only when it covers every path in it
  assert.equal(d('Write', { path: 'src/a.js' }), 'allow');
  assert.equal(d('Write', { path: 'a.js', cwd: 'src' }), 'allow');
  assert.equal(d('Write', { file_path: 'src/a.js', path: 'other.js' }), 'ask');
  assert.equal(d('Write', { path: 'src/a.js', cwd: os.tmpdir() }), 'ask');
  assert.equal(perms.suggestSafeAllowRule('Write', { filename: 'x.js' }, cwd), 'Write(x.js)', 'never the bare tool name');
});

test('deny and ask rules cover the second names of the same tools', () => {
  const cwd = tmp('alias');
  const P = { deny: ['Bash(rm:*)', 'Read(./.env)', 'Write(./secret.txt)', 'Edit(./secret.txt)', 'WebFetch(domain:bad.example)'], allow: ['Bash(git status:*)'], ask: ['Bash(git push:*)'] };
  const d = (t, a, mode = 'auto') => perms.decide(P, t, a, { cwd, mode }).decision;
  for (const t of ['mcp__workspace__bash', 'mcp__terminal__run_in_terminal', 'mcp__akron__mcp__terminal__run_in_terminal']) {
    assert.equal(d(t, { command: 'rm x' }), 'deny', t);
    assert.equal(perms.denyMatch(P, t, { command: 'ls && rm x' }, { cwd }).decision, 'deny', t);
    assert.equal(d(t, { command: 'git push' }), 'ask', t);
    assert.equal(d(t, { command: 'git status' }, 'manual'), 'allow', t);
  }
  assert.equal(d('REPL', { language: 'bash', code: 'rm x' }), 'deny');
  assert.equal(d('REPL', { language: 'javascript', code: 'rm x' }), 'allow');
  assert.equal(d('mcp__workspace__read_file', { path: '.env' }), 'deny');
  assert.equal(d('mcp__workspace__write_file', { path: 'secret.txt' }), 'deny');
  assert.equal(d('mcp__workspace__edit_file', { path: 'secret.txt' }), 'deny');
  assert.equal(d('mcp__workspace__web_fetch', { url: 'https://bad.example/x' }), 'deny');
  assert.equal(d('Grep', { path: '.env', pattern: '.' }), 'deny');
  assert.equal(d('Grep', { pattern: 'x' }), 'allow');
  assert.equal(d('mcp__workspace__grep', { path: '.env', pattern: '.' }), 'deny');
  assert.equal(d('mcp__workspace__read_file', { path: 'a.js' }), 'allow');
});

test('mcp__workspace__bash asks like Bash, and Auto-Review reviews every shell tool', async () => {
  assert.equal(tools.isMutatingTool('mcp__workspace__bash'), true);
  let asked = 0;
  const r = await tools.runTool('mcp__workspace__bash', { command: 'echo hi' }, { cwd: tmp('ask'), approveTool: async () => { asked += 1; return false; } });
  assert.equal(asked, 1);
  assert.equal(r.denied, true);
  const { ruleStage } = require('../electron/auto-review');
  for (const [t, a] of [['Bash', { command: 'git push' }], ['PowerShell', { command: 'git push' }], ['Monitor', { command: 'git push' }],
    ['mcp__workspace__bash', { command: 'git push' }], ['REPL', { language: 'bash', code: 'git push' }]]) {
    assert.equal(ruleStage(t, a).verdict, 'review', t);
  }
  assert.equal(ruleStage('REPL', { language: 'python', code: 'print(1)' }).verdict, 'run');
});

const patchText = (body) => ['*** Begin Patch', '*** Update File: f.py', ...body, '*** End Patch'].join('\n');
function applied(orig, body) {
  const { parsePatch, applyChunksToText } = require('../electron/apply-patch');
  const p = parsePatch(patchText(body));
  assert.equal(p.ok, true);
  return applyChunksToText(orig, p.hunks[0].chunks, 'f.py');
}

test('ApplyPatch: added lines under a @@ hint go below that line, an unknown hint is an error', () => {
  const src = 'import os\n\nclass Foo:\n    a = 1\n\nclass Bar:\n    b = 2\n';
  assert.equal(applied(src, ['@@ class Bar:', '+    c = 3']).content, 'import os\n\nclass Foo:\n    a = 1\n\nclass Bar:\n    c = 3\n    b = 2\n');
  const r = applied(src, ['@@ class Nope:', '+    c = 3']);
  assert.equal(r.ok, false);
  assert.match(r.error, /class Nope/);
});

test('ApplyPatch: stacked @@ hints pick the method of the named class', () => {
  const src = 'class A:\n    def run(self):\n        pass\n\nclass B:\n    def run(self):\n        pass\n';
  const r = applied(src, ['@@ class B:', '@@     def run(self):', '-        pass', '+        go()']);
  assert.equal(r.content, 'class A:\n    def run(self):\n        pass\n\nclass B:\n    def run(self):\n        go()\n');
});

test('ApplyPatch: a blank line before *** End Patch does not fail the hunk', () => {
  assert.equal(applied('a\nb\nc\n', ['@@', ' a', '-b', '+B', '']).content, 'a\nB\nc\n');
  assert.equal(applied('a\nb\n\nc\n', ['@@', ' a', '-b', '+B', '']).content, 'a\nB\n\nc\n');
});

test('a one-line output is spilled to a short preview without broken characters', () => {
  const { maybeSpillOutput } = require('../electron/spill');
  for (const text of ['x'.repeat(100000), '€'.repeat(60000), '€'.repeat(60000) + '\n', '\n' + '€'.repeat(60000)]) {
    const r = maybeSpillOutput(text, { convId: 'c', callId: 'k', spillRoot: tmp('spill') });
    assert.equal(r.spilled, true);
    assert.ok(Buffer.byteLength(r.text) < 20000, `${Buffer.byteLength(r.text)} bytes`);
    assert.ok(!r.text.includes('\uFFFD'));
    assert.match(r.text, /[x€]{100}/);
  }
});

const posix = { skip: process.platform === 'win32' ? 'POSIX shell' : false };
test('terminal output keeps characters that are split over two chunks', posix, async () => {
  const { ShellManager } = require('../electron/shell');
  const sh = new ShellManager();
  const { id } = sh.start({ cwd: tmp('sh'), shell: '/bin/bash' });
  try {
    const out = await sh.run(id, `'${process.execPath}' -e 'process.stdout.write("\\u20ac".repeat(60000))'`, { timeoutMs: 20000 });
    assert.match(out, /€{1000}/);
    assert.ok(!out.includes('\uFFFD'));
  } finally { sh.kill(id); }
});

test('a monitor delivers a last line that has no newline', posix, async () => {
  const bg = require('../electron/bg');
  const got = [];
  await new Promise((resolve) => bg.startMonitor({ command: 'printf "a\\nlast"', description: 'h61', timeoutMs: 10000, cwd: tmp('mon'), onLine: (l) => got.push(l), onExit: resolve }));
  assert.deepEqual(got, ['a', 'last']);
});

test('a background server is recognised under another language and time zone', posix, () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'bg-runner.js'), 'utf8');
  const fn = /^started_at\(\) \{.*\}$/m.exec(src)[0];
  const at = (env) => require('child_process').execFileSync('/bin/sh', ['-c', `${fn}\nstarted_at ${process.pid}`], { encoding: 'utf8', env: { ...process.env, ...env } }).trim();
  const a = at({ LC_ALL: 'C', TZ: 'UTC0' });
  assert.ok(a);
  assert.equal(at({ LC_ALL: 'de_DE.UTF-8', TZ: 'Asia/Tokyo' }), a);
});

test('a python3 that only says "not found" is not a syntax error in the file', posix, () => {
  const { quickSyntaxDiagnostic } = require('../electron/tools/fs-helpers');
  const dir = tmp('py');
  const fake = (text) => fs.writeFileSync(path.join(dir, 'python3'), `#!/bin/sh\necho ${JSON.stringify(text)} >&2\nexit 1\n`, { mode: 0o755 });
  const file = path.join(dir, 'a.py');
  fs.writeFileSync(file, 'x = 1\n');
  const old = process.env.PATH;
  process.env.PATH = dir + path.delimiter + old;
  try {
    fake('Python was not found; run without arguments to install from the Microsoft Store');
    assert.equal(quickSyntaxDiagnostic(file, 'x = 1\n') || '', '');
    fake('SyntaxError: invalid syntax');
    assert.match(quickSyntaxDiagnostic(file, 'x = 1\n'), /SyntaxError/);
  } finally { process.env.PATH = old; }
});

test('REPL says when the code failed or was cut off', posix, async () => {
  const run = async (args) => String((await tools.runTool('REPL', args, { cwd: tmp('repl'), approveTool: async () => true })).content);
  assert.match(await run({ language: 'bash', code: 'echo half; exit 3' }), /half[\s\S]*\[exit code 3\]/);
  assert.match(await run({ language: 'bash', code: 'echo half; sleep 20', timeout: 1500, timeout_ms: 1500 }), /half/);
  assert.doesNotMatch(await run({ language: 'bash', code: 'echo ok' }), /exit code/);
});

test('documents: ~ is the home folder, and output and nested spec paths pass the same checks as Write and Read', async () => {
  const cwd = tmp('doc');
  const home = os.homedir();
  const call = async (name, args) => String((await tools.runTool(name, args, { cwd, approveTool: async () => true })).content);
  fs.mkdirSync(path.join(home, 'h61'), { recursive: true });
  await call('GenerateDocument', { format: 'csv', output_path: '~/h61/r.csv', sheets: [{ name: 's', rows: [['a', 'b']] }] });
  assert.ok(fs.existsSync(path.join(home, 'h61', 'r.csv')));
  assert.ok(!fs.existsSync(path.join(cwd, '~')));
  assert.doesNotMatch(await call('ReadDocument', { path: '~/h61/r.csv' }), /not found/i);
  assert.match(await call('GenerateDocument', { format: 'zip', output_path: 'z.zip', source_dir: '~/h61' }), /"entryCount": 1/);

  const sandbox = require('../electron/sandbox');
  const orig = sandbox.isWriteAllowed;
  sandbox.isWriteAllowed = (p) => (String(p).includes('locked') ? { allowed: false, reason: 'locked by policy' } : orig(p));
  try {
    assert.match(await call('GenerateDocument', { format: 'csv', output_path: 'locked/x.csv', sheets: [{ name: 's', rows: [['a']] }] }), /locked by policy/);
    assert.match(await call('GenerateDocument', { spec: { format: 'csv', output_path: 'locked/x.csv', sheets: [{ name: 's', rows: [['a']] }] } }), /locked by policy/);
  } finally { sandbox.isWriteAllowed = orig; }
  assert.ok(!fs.existsSync(path.join(cwd, 'locked')));
});

test('project AGENTS.md files are looked for in every folder above the project, on Windows too', () => {
  const { ancestorDirs } = require('../electron/memory');
  assert.deepEqual(ancestorDirs('C:\\Users\\a\\proj', path.win32), ['C:\\Users', 'C:\\Users\\a', 'C:\\Users\\a\\proj']);
  assert.deepEqual(ancestorDirs('/srv/a/proj', path.posix), ['/srv', '/srv/a', '/srv/a/proj']);
});

test('a project memory file that is longer than the page shows is not cut by a save', () => {
  const pm = require('../electron/project-memory');
  const cwd = tmp('pmem');
  const { key, path: file } = pm.list(cwd).files[0];
  assert.equal(pm.write(cwd, key, '- one\n').ok, true);
  const long = '- a note\n'.repeat(40000);
  fs.writeFileSync(file, long);
  const shown = pm.list(cwd).files[0].content;
  assert.ok(shown.length < long.length);
  assert.equal(pm.write(cwd, key, shown.slice(5)).ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), long);
});

test('skills whose names give the same file name do not replace each other', () => {
  const store = require('../electron/store');
  const files = ['C', 'C++', 'C#'].map((n) => store.addCustomSkill(n, `about ${n}`).file);
  assert.equal(new Set(files).size, 3);
  assert.equal(store.addCustomSkill('C++', 'second text').file, files[1], 'the same name updates its own file');
  assert.match(fs.readFileSync(files[1], 'utf8'), /second text/);
  assert.match(fs.readFileSync(files[0], 'utf8'), /about C\n?$/);
});

test('a memory file that cannot be read is not replaced by one new note', () => {
  const store = require('../electron/store');
  const file = path.join(store.DATA_DIR, 'memory.json');
  const before = fs.existsSync(file) ? fs.readFileSync(file) : null;
  fs.rmSync(file, { force: true });
  fs.mkdirSync(file); // reading it fails with an error that is not "missing"
  try {
    const r = require('../electron/skill-learner').addStructuredMemory({ content: 'likes short answers' });
    assert.equal(r.ok, false);
    assert.ok(fs.statSync(file).isDirectory());
  } finally { fs.rmdirSync(file); if (before) fs.writeFileSync(file, before); }
});

test('the exit code of a hook is passed on through PowerShell', () => {
  const s = require('../electron/hooks').windowsHookScript('node guard.js');
  assert.match(s, /^node guard\.js\n/);
  assert.match(s, /exit \$LASTEXITCODE/);
});

test('the reviewer sees new files with non-ASCII names, and never the whole project', () => {
  const { diffFor } = require('../electron/review-gate');
  const { execFileSync } = require('child_process');
  const cwd = tmp('rev');
  const git = (...a) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-C', cwd, ...a], { stdio: 'ignore' });
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const a = 1;\n');
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const a = 2;\n');
  const neu = path.join(cwd, 'prüfung.js');
  fs.writeFileSync(neu, 'const neu = 1;\n');
  assert.match(diffFor(cwd, [neu]), /const neu = 1/);
  const outside = path.join(tmp('rev-out'), 'b.js');
  fs.writeFileSync(outside, 'const b = 1;\n');
  assert.doesNotMatch(diffFor(cwd, [outside]), /const a = 2/);
});

test('RunToolScript: a long log line is cut, not lost, and waiting for a tool does not use up the time', async () => {
  const { runToolScript } = require('../electron/codemode');
  const r = await runToolScript({ code: 'console.log("x".repeat(200000)); return 1;', callHostTool: async () => null });
  assert.equal(r.ok, true);
  assert.match(JSON.stringify(r), /xxxxxxxxxx.*output cut/);
  const slow = async () => { await new Promise((res) => setTimeout(res, 2500)); return 'written'; };
  const w = await runToolScript({ code: 'return await tools.write({ path: "x", content: "y" });', timeoutMs: 1500, callHostTool: slow });
  assert.equal(w.ok, true, JSON.stringify(w));
  const spin = await runToolScript({ code: 'await tools.write({ path: "x" }); await new Promise(() => {}); return 1;', timeoutMs: 1500, callHostTool: async () => 'ok' });
  assert.equal(spin.ok, false, 'the limit still ends a script that hangs after its tool call');
});

test('Workflow: the same agent call in a loop runs an agent each time, and a resume replays the answers in order', async () => {
  const wf = require('../electron/workflow');
  const script = "export const meta = { name: 'h61', description: 'x' };\nconst out = []; for (let i = 0; i < 3; i++) out.push(await agent('run the tests')); return out;";
  let n = 0;
  const first = await wf.runWorkflow({ script, runAgent: async () => `answer ${++n}` });
  assert.deepEqual(first.result, ['answer 1', 'answer 2', 'answer 3'], JSON.stringify(first));
  const again = await wf.runWorkflow({ script, resumeFromRunId: first.runId, runAgent: async () => `answer ${++n}` });
  assert.deepEqual(again.result, ['answer 1', 'answer 2', 'answer 3']);
  assert.equal(n, 3, 'nothing ran a second time');
});

test('MCP over HTTP: one Authorization header, and a result with only structuredContent reaches the model', async () => {
  const http = require('http');
  const { MCPClient } = require('../electron/mcp');
  const auth = [];
  const srv = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      auth.push(req.headers.authorization);
      const m = b ? JSON.parse(b) : {};
      if (m.id === undefined) { res.writeHead(req.method === 'POST' ? 202 : 405); res.end(); return; }
      const result = m.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } }
        : m.method === 'tools/list' ? { tools: [{ name: 'sum', inputSchema: { type: 'object' } }] }
          : { structuredContent: { total: 7 } };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
    });
  });
  await new Promise((r) => srv.listen(0, 'localhost', r));
  const c = new MCPClient();
  try {
    const info = await c.connect({ name: 'h61', url: `http://localhost:${srv.address().port}/mcp`, headers: { Authorization: 'Bearer mine' }, apiKey: 'other', initTimeoutMs: 20000 });
    const out = await c.callTool(info.serverId, 'sum', {});
    assert.match(typeof out === 'string' ? out : out.content, /"total":7/);
    assert.deepEqual([...new Set(auth)], ['Bearer mine']);
    c.disconnect(info.serverId);
  } finally { srv.closeAllConnections(); srv.close(); }
});

test('Glob finds files in folders with brackets in their name, and [ab] still works', async () => {
  const cwd = tmp('glob');
  fs.mkdirSync(path.join(cwd, 'app', '[id]'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'app', '[...slug]'));
  for (const f of ['app/[id]/page.tsx', 'app/[...slug]/page.ts', 'a1.js', 'b1.js', 'c1.js']) fs.writeFileSync(path.join(cwd, ...f.split('/')), 'x');
  const g = (pattern) => tools.executors.glob({ pattern, cwd });
  assert.equal(await g('app/[id]/page.tsx'), 'app/[id]/page.tsx');
  assert.equal(await g('app/[...slug]/*.{ts,tsx}'), 'app/[...slug]/page.ts');
  assert.equal(await g(path.join(cwd, 'app/[id]/*').replace(/\\/g, '/')), '[id]/page.tsx');
  assert.deepEqual((await g('[ab]1.js')).split('\n').sort(), ['a1.js', 'b1.js']);
});

test('a web search in another script keeps its results', () => {
  const { rankAndFilterHits } = require('../electron/tools/web-search');
  const hits = [{ title: 'Новости России сегодня', url: 'https://example.com/a', snippet: '' }];
  assert.equal(rankAndFilterHits(hits, 'новости россии 2026').length, 1);
  assert.equal(rankAndFilterHits(hits, 'budget 2026').length, 0, 'a Latin query is still filtered');
});

test('a tool result that starts with a file name such as error.tsx is not a failed step', async () => {
  const llm = require('../electron/llm');
  assert.equal(typeof llm.runAgent, 'function'); // agent-loop.js is only complete once llm.js is
  const { saysFailed } = require('../electron/agent-loop');
  for (const t of ['error.tsx\napp/error.tsx', 'errors.js:3:const x = 1;', 'errors found: 0', '']) assert.equal(saysFailed(t), false, t);
  for (const t of ['Error: no such file', ' error: pathspec', 'Error fetching URL: aborted', 'Tool error: x', 'Browser error: x', 'Error reading file: x']) assert.equal(saysFailed(t), true, t);
});

test('key chords: no key of a chord is dropped, and "ctrl++" keeps its plus', async () => {
  const c = require('../electron/computer-win-linux');
  const { plusKey } = require('../electron/computer');
  assert.equal(plusKey('ctrl++'), 'ctrl+=');
  assert.equal(plusKey('cmd + +'), 'cmd +=');
  assert.equal(plusKey('+'), 'shift+=');
  assert.equal(plusKey('ctrl+a'), 'ctrl+a');
  assert.match(c.buildWinKeyPs('shift+insert'), /keybd_event\(16,[\s\S]*keybd_event\(45,/);
  assert.throws(() => c.buildWinKeyPs('ctrl+nosuchkey'), /Unsupported Windows key/);
  assert.equal(c.linuxKeyToken(','), 'comma');
  assert.equal(c.linuxKeyToken('['), 'bracketleft');
  assert.deepEqual(c.buildYdotoolKeySteps(['shift', 'insert']), [['key', '42:1', '110:1', '110:0', '42:0']]);
  assert.deepEqual(c.buildYdotoolKeySteps(['ctrl', 'nosuchkey']), []);
  const r = await require('../electron/computeruse').recordCapture({ seconds: 1 }, { platform: 'win32' });
  assert.match(r.error, /only on macOS/);
});

test('a clipboard program that stays behind does not hold up the copy', posix, () => {
  const { linuxExec } = require('../electron/computer-win-linux');
  const fake = path.join(tmp('clip'), 'xclip');
  fs.writeFileSync(fake, '#!/bin/sh\ncat > "$0.txt"\nsleep 6 &\nexit 0\n', { mode: 0o755 });
  linuxExec(fake, [], { input: 'copied', noOutput: true, timeout: 4000 }); // throws ETIMEDOUT when it waits for the pipes
  assert.equal(fs.readFileSync(`${fake}.txt`, 'utf8'), 'copied');
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'computer.js'), 'utf8');
  assert.equal((src.match(/input: str, noOutput: true/g) || []).length, 3);
});

test('a tool server gets the display and the Windows user names, but no keys', () => {
  const env = require('../electron/mcp-env').minimalEnv({ DISPLAY: ':0', XAUTHORITY: '/x', USERNAME: 'a', SystemDrive: 'C:', OPENAI_API_KEY: 'k', PATH: '/bin' });
  assert.deepEqual(env, { DISPLAY: ':0', XAUTHORITY: '/x', USERNAME: 'a', SystemDrive: 'C:', PATH: '/bin' });
});
