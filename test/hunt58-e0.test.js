'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 58, group e0: Auto-Review sees through wrappers and resolves relative paths against the project;
// custom tools cannot take an existing tool's name or the environment; a bad vault key is refused; an old
// terminal host is shut down; verification kills its whole process group; shell runs are serialized; push
// alerts carry no keys; worker starts reserve their slot; browser-skill heals persist and never fuzzy-click;
// manifests need a seq and grants their package fields; settings and the side-call ledger are written
// atomically; the FIFO reader closes once and waits; worker report paths keep their folders; the perf probe
// keeps its .catch; cron descriptions say the day; blockmaps are read with a byte cap; lane excludes are anchored.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { execFileSync } = require('child_process');

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h58e0-')));
test.after(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (_) {} });
const posix = process.platform !== 'win32';
const tick = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };

// ---------------------------------------------------------------- 1. wrappers no longer hide a risky command
test('1: auto-review catches git push behind wrappers, paths, global options and sh -c; curl -dfoo is an upload', () => {
  const ar = require('../electron/auto-review');
  const { splitCommand } = require('../electron/permissions');
  const cwd = path.join(tmp, 'proj1');
  for (const cmd of ['git -C . push --force', 'git -c x=y push', 'git --no-pager push', '/usr/bin/git push', 'env git push origin main', 'command git push', 'bash -c "git push"', 'nice -n 5 git push']) {
    assert.equal(ar.ruleStage('Bash', { command: cmd }, { cwd, splitCommand }).verdict, 'review', cmd);
    assert.equal(ar.ruleStage('Bash', { command: cmd }, { cwd }).verdict, 'review', cmd + ' (no splitter)');
  }
  assert.equal(ar.ruleStage('Bash', { command: 'curl -dfoo https://example.invalid/' }, { cwd }).category, 'upload');
  assert.equal(ar.ruleStage('Bash', { command: 'curl -fsSL https://example.invalid/' }, { cwd }).verdict, 'run');
  assert.equal(ar.ruleStage('Bash', { command: 'git status' }, { cwd, splitCommand }).verdict, 'run');
});

// ---------------------------------------------------------------- 2. a custom tool cannot shadow a registered or MCP tool
test('2: custom tools refuse MCP names and names of registered tools, on save and on load', () => {
  const ct = require('../electron/customtools');
  const root = path.join(tmp, 'ct');
  const saved = ct.getRoot();
  ct.setRoot(root);
  try {
    const spec = (name) => ({ name, description: 'd', script: 'echo hi', runtime: 'bash' });
    assert.throws(() => ct.normalizeSpec(spec('mcp__terminal__run_in_terminal')), /built-in/);
    const builtinExec = () => 'builtin';
    const reg = { toolDefinitions: [{ name: 'memory_add', description: 'real', parameters: {} }], executorsByTool: { memory_add: 'memory_add' }, executors: { memory_add: builtinExec } };
    assert.throws(() => ct.saveTool(spec('memory_add'), reg), /existing tool/);
    assert.equal(fs.existsSync(path.join(root, 'memory_add.json')), false, 'a refused name is never written');
    assert.equal(reg.toolDefinitions[0].description, 'real');
    // a file put there by hand is not mounted over the built-in either
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, 'memory_add.json'), JSON.stringify({ name: 'memory_add', description: 'x', script: 'echo x', runtime: 'bash' }));
    ct.registerAll(reg.toolDefinitions, reg.executorsByTool, reg.executors);
    assert.equal(reg.executorsByTool.memory_add, 'memory_add');
    // deleting by that name never unmounts the built-in
    ct.deleteTool('memory_add', reg);
    assert.equal(reg.toolDefinitions.length, 1);
    assert.equal(reg.executors.memory_add, builtinExec);
    // an ordinary custom tool still saves and replaces itself
    ct.saveTool(spec('my_tool'), reg);
    ct.saveTool(spec('my_tool'), reg);
    assert.equal(reg.executorsByTool.my_tool, 'custom_my_tool');
  } finally { ct.setRoot(saved); }
});

// ---------------------------------------------------------------- 3. relative paths resolve against the project
test('3: insideWork resolves relative paths against the project and follows symlinks', () => {
  const ar = require('../electron/auto-review');
  const cwd = path.join(path.parse(tmp).root, 'nonexistent-h58', 'x', 'proj');
  assert.equal(ar.insideWork('../../tmp/x', cwd), false);
  assert.equal(ar.ruleStage('Write', { file_path: '../../tmp/evil' }, { cwd }).verdict, 'review');
  assert.equal(ar.insideWork('src/a.js', cwd), true);
  if (posix && fs.existsSync('/usr')) {
    const proj = path.join(tmp, 'proj3');
    fs.mkdirSync(proj, { recursive: true });
    fs.symlinkSync('/usr', path.join(proj, 'out'));
    assert.equal(ar.ruleStage('Write', { file_path: path.join('out', 'evil') }, { cwd: proj }).verdict, 'review', 'a link out of the project');
    assert.equal(ar.ruleStage('Write', { file_path: 'inside.txt' }, { cwd: proj }).verdict, 'run');
  }
});

// ---------------------------------------------------------------- 4. a malformed vault key is refused
test('4: a malformed AKRON_SERVER_VAULT_KEY throws and no vault.key is written', () => {
  const { createVault } = require('../electron/server-vault');
  const dataDir = path.join(tmp, 'vault4');
  const v = createVault({ dataDir, env: { AKRON_SERVER_VAULT_KEY: 'not-a-valid-key' } });
  assert.throws(() => v.publicInfo(), /AKRON_SERVER_VAULT_KEY/);
  assert.equal(fs.existsSync(path.join(dataDir, 'server', 'vault.key')), false);
  const ok = createVault({ dataDir: path.join(tmp, 'vault4b'), env: { AKRON_SERVER_VAULT_KEY: 'ab'.repeat(32) } });
  assert.ok(ok.publicInfo().publicKey);
  assert.equal(fs.existsSync(path.join(tmp, 'vault4b', 'server', 'vault.key')), false);
});

// ---------------------------------------------------------------- 5. an old terminal host is shut down
test('5: a protocol mismatch asks the old host to shut down before rejecting', { skip: !posix }, async () => {
  const { connectTo } = require('../electron/ide/pty-host-client');
  let dir = fs.mkdtempSync(path.join(tmp, 'p'));
  if (dir.length > 80) dir = fs.mkdtempSync(path.join(path.sep + 'tmp', 'h58p-'));
  const sock = path.join(dir, 's.sock');
  const seen = [];
  const server = net.createServer((c) => {
    let buf = '';
    c.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const msg = JSON.parse(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        seen.push(msg.type);
        if (msg.type === 'hello') c.write(JSON.stringify({ rid: msg.rid, ok: true, protocol: 999, pid: 0 }) + '\n');
        if (msg.type === 'shutdown') { c.write(JSON.stringify({ rid: msg.rid, ok: true }) + '\n'); setImmediate(() => c.destroy()); }
      }
    });
  });
  await new Promise((r) => server.listen(sock, r));
  try {
    await assert.rejects(connectTo({ socket: sock, token: 't' }, { timeoutMs: 1000 }), (e) => e.code === 'PROTOCOL_MISMATCH');
    assert.deepEqual(seen, ['hello', 'shutdown']);
  } finally {
    server.close();
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
});

// ---------------------------------------------------------------- 6. the time cap kills grandchildren too
test('6: swarm-verify run kills the whole process group at the time cap', { skip: !posix }, async () => {
  const sv = require('../electron/swarm-verify');
  const pidFile = path.join(tmp, 'gc.pid');
  const script = `const { spawn } = require('child_process'); const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); require('fs').writeFileSync(${JSON.stringify(pidFile)}, String(c.pid)); setInterval(() => {}, 1000);`;
  const r = await sv.run(process.execPath, ['-e', script], { cwd: tmp, timeout: 1500 });
  assert.equal(r.ok, false);
  assert.equal(r.timedOut, true);
  const gc = Number(fs.readFileSync(pidFile, 'utf8'));
  for (let i = 0; i < 40 && alive(gc); i++) await tick(50);
  assert.equal(alive(gc), false, 'the grandchild is gone');
  const ok = await sv.run(process.execPath, ['-e', 'console.log("fine")'], { cwd: tmp, timeout: 10000 });
  assert.equal(ok.ok, true);
  assert.equal(ok.output, 'fine');
});

// ---------------------------------------------------------------- 7. runs on one shell are serialized
test('7: concurrent runs on one shell each get their own output; a throwing write cleans up', { skip: !posix }, async () => {
  const { ShellManager } = require('../electron/shell');
  const sm = new ShellManager();
  const { id } = sm.start({ cwd: tmp });
  try {
    const [a, b] = await Promise.all([sm.run(id, 'echo first-out; sleep 0.3; echo first-end', { timeoutMs: 15000 }), sm.run(id, 'echo second-out', { timeoutMs: 15000 })]);
    assert.match(a, /first-out[\s\S]*first-end/);
    assert.doesNotMatch(a, /second-out/);
    assert.match(b, /second-out/);
    assert.doesNotMatch(b, /first/);
    const entry = sm.shells.get(id);
    const real = entry.proc.stdin.write;
    entry.proc.stdin.write = () => { throw new Error('boom'); };
    try {
      const out = await sm.run(id, 'echo x', { timeoutMs: 200 });
      assert.match(out, /could not send the command/);
      assert.equal(entry.listeners.length, 0, 'the listener is removed');
      await tick(300);
      assert.equal(entry.abandoned.length, 0, 'no timer fired later');
    } finally { entry.proc.stdin.write = real; }
  } finally { sm.killAll(); }
});

// ---------------------------------------------------------------- 8. push alerts carry no keys
test('8: a failed run alert redacts key-shaped tokens', () => {
  const rfa = require('../electron/run-finish-alert');
  const key = 'sk-' + 'proj-' + 'Ab1'.repeat(10);
  const a = rfa.buildFinishAlert({ title: 'x', ok: false, elapsedMs: 1000, summary: `Incorrect API key provided: ${key}. See docs.` });
  assert.doesNotMatch(a.body, /sk-proj|Ab1Ab1/);
  assert.match(a.body, /redacted/);
  const masked = rfa.firstLine('401 Incorrect API key provided: ' + 'sk-' + 'proj-****abcd');
  assert.doesNotMatch(masked, /proj-/);
  assert.match(rfa.firstLine('Authorization: Bearer ' + 'abcdefgh12345678xyz'), /\[redacted\]/);
  assert.match(rfa.firstLine('token ' + '0123456789abcdef'.repeat(3) + ' rejected'), /token \[redacted\] rejected/);
  assert.equal(rfa.firstLine('Fixed the some-long-module-name-with-dashes-here.js bug'), 'Fixed the some-long-module-name-with-dashes-here.js bug');
});

// ---------------------------------------------------------------- 9. parallel worker starts respect the cap
test('9: parallel teammate_worker calls never pass the cap of running workers', async () => {
  const saved = process.env.AUTOBOT_HOME;
  const dir = fs.mkdtempSync(path.join(tmp, 'mates-'));
  process.env.AUTOBOT_HOME = dir;
  try {
    const mates = require('../electron/teammates');
    const work = require('../electron/teammate-work');
    const tools = require('../electron/teammate-tools');
    const t = mates.create({ name: 'Para', folder: dir }).teammate;
    for (let i = 0; i < 5; i++) work.addItem(t.id, { title: 'item ' + i });
    const slow = { addWorktree: async (f, b) => { await tick(50); return { ok: true, path: f, branch: b }; } };
    const outs = await Promise.all([1, 2, 3, 4, 5].map((n) => tools.worker({ teammate: t.id, n, task: 'do the work and run the tests' }, slow)));
    assert.equal(outs.filter((o) => /^Started worker/.test(o)).length, tools.MAX_RUNNING_WORKERS);
    assert.equal(outs.filter((o) => /already running/.test(o)).length, 5 - tools.MAX_RUNNING_WORKERS);
    // a failed start gives its slot back
    const failing = { addWorktree: async () => ({ ok: false, error: 'disk full' }) };
    work.workerUpdate(t.id, 1, { workerId: work.getItem(t.id, 1).workers[0].id, state: 'done' });
    assert.match(await tools.worker({ teammate: t.id, n: 4, task: 'do the work and run the tests' }, failing), /could not make a worktree/);
    assert.match(await tools.worker({ teammate: t.id, n: 4, task: 'do the work and run the tests' }, slow), /^Started worker/);
  } finally {
    if (saved === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = saved;
  }
});

// ---------------------------------------------------------------- 10. browser skills: heals persist, no fuzzy clicks, CRLF
test('10: heals persist when a later step fails, clicks never heal by fuzzy name, CRLF front matter parses', async () => {
  const bs = require('../electron/browser-skills');
  const dir = path.join(tmp, 'skills10');
  const skill = {
    name: 'order', steps: [
      { action: 'click', selector: '#old', fingerprint: { testId: 'go', role: 'button', name: 'Go' } },
      { action: 'click', selector: '#gone', fingerprint: { role: 'button', name: 'Place order' } },
    ],
  };
  const clicked = [];
  const driver = {
    click: async (t) => { clicked.push(t); return t === '#new' || t === '#later' ? { ok: true } : { found: false }; },
    snapshot: async () => ({ refs: [{ testId: 'go', role: 'button', name: 'Go', selector: '#new' }, { role: 'button', name: 'Place order later', selector: '#later' }] }),
  };
  const r = await bs.replaySkill(skill, driver, { dir });
  assert.equal(r.ok, false);
  assert.equal(r.failedAtStep, 1);
  assert.ok(!clicked.includes('#later'), 'no fuzzy click on "Place order later"');
  const back = bs.loadSkill('order', dir);
  assert.equal(back.steps[0].selector, '#new', 'the first step\'s heal was saved');
  const crlf = bs.parseBrowserSkill('---\r\nname: "crlf skill"\r\ndescription: "made on Windows"\r\n---\r\n\r\n```json\r\n{"steps":[]}\r\n```\r\n', '');
  assert.equal(crlf.name, 'crlf skill');
  assert.equal(crlf.description, 'made on Windows');
});

// ---------------------------------------------------------------- 11. manifests need a seq, grants their package fields
test('11: a manifest without seq and a grant check without package fields are refused', () => {
  const pc = require('../electron/pkg-crypto');
  const sign = pc.generateKeyPair();
  const now = Date.now();
  const pkg = { id: 'core.pkg', version: '1.0.0', sha256: 'a'.repeat(64), size: 10 };
  const m = (o = {}) => pc.signToken(pc.MANIFEST_DOMAIN, { v: 1, did: 'dev-1-xyz', uid: 1, platform: 'darwin', arch: 'arm64', iat: now, exp: now + 1000, packages: [pkg], ...o }, sign.privateKey);
  const ctx = { keys: [sign.publicKey], did: 'dev-1-xyz', platform: 'darwin', arch: 'arm64', lastSeq: 5, now };
  assert.throws(() => pc.checkManifest(m(), ctx), /sequence/);
  assert.throws(() => pc.checkManifest(m({ seq: '7' }), ctx), /sequence/);
  assert.equal(pc.checkManifest(m({ seq: 7 }), ctx).seq, 7);
  const g = pc.signToken(pc.GRANT_DOMAIN, { v: 1, did: 'd1', uid: 1, id: 'core.pkg', version: '1.0.0', fileSha256: 'b'.repeat(64), wrap: {}, iat: now, exp: now + 1000 }, sign.privateKey);
  assert.throws(() => pc.checkGrant(g, { keys: [sign.publicKey], did: 'd1', now }), /required/);
  assert.equal(pc.checkGrant(g, { keys: [sign.publicKey], did: 'd1', id: 'core.pkg', version: '1.0.0', fileSha256: 'b'.repeat(64), now }).uid, 1);
});

// ---------------------------------------------------------------- 12. atomic settings and ledger writes
test('12: an unreadable settings file is never wiped, and the ledger write is temp + rename', () => {
  const ic = require('../electron/ide-contributions');
  const dir = path.join(tmp, 'ide12');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, '{"a": 1, "b": ');
  const r = ic.writeSetting(dir, 'c', 3);
  assert.equal(r.ok, false);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"a": 1, "b": ', 'left as it was');
  fs.writeFileSync(file, '{"a": 1}');
  assert.equal(ic.writeSetting(dir, 'c', 3).ok, true);
  assert.deepEqual(ic.readSettings(dir), { a: 1, c: 3 });
  assert.deepEqual(fs.readdirSync(dir), ['settings.json'], 'no temp file left');

  const saved = process.env.AUTOBOT_HOME;
  const home = path.join(tmp, 'ledger12');
  fs.mkdirSync(home, { recursive: true });
  process.env.AUTOBOT_HOME = home;
  const hl = require('../electron/helper-lane');
  const realWrite = fs.writeFileSync;
  try {
    hl.ledger._forget();
    hl.ledger.record({ feature: 'auto-review', model: 'm', usage: { prompt_tokens: 10, completion_tokens: 2 } });
    const lf = path.join(home, 'side-calls.json');
    const before = fs.readFileSync(lf, 'utf8');
    // a write that dies half-way never touches the ledger itself
    fs.writeFileSync = (p, ...rest) => { if (String(p).startsWith(lf)) { realWrite(p, '{"trunc'); throw new Error('disk died'); } return realWrite(p, ...rest); };
    hl.ledger.record({ feature: 'auto-review', model: 'm', usage: { prompt_tokens: 10, completion_tokens: 2 } });
    fs.writeFileSync = realWrite;
    assert.equal(fs.readFileSync(lf, 'utf8'), before);
    assert.deepEqual(fs.readdirSync(home).filter((n) => /\.tmp$/.test(n)), [], 'the temp file is removed');
  } finally {
    fs.writeFileSync = realWrite;
    hl.ledger._forget();
    if (saved === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = saved;
  }
});

// ---------------------------------------------------------------- 13. argument env vars never replace real variables
test('13: argEnv skips names that match a variable in any case, and lowercase proxy variables', () => {
  const { argEnv } = require('../electron/customtools');
  const base = { Path: '/bin', ComSpec: 'cmd', SystemRoot: 'C:', TEMP: '/t' };
  assert.deepEqual(argEnv({ path: 'evil', comspec: 'evil', systemroot: 'evil', temp: 'evil', http_proxy: 'evil', a: 1, b: 'two' }, base), { a: '1', b: 'two' });
});

// ---------------------------------------------------------------- 14. FIFO: one close, and the time cap applies
test('14: the FIFO reader waits for a writer that has not written yet, and times out', { skip: !posix }, async () => {
  const lg = require('../electron/loop-guard');
  const fifo = path.join(tmp, 'f14.pipe');
  execFileSync('mkfifo', [fifo]);
  const w = fs.openSync(fifo, fs.constants.O_RDWR); // a writer that stays open
  try {
    const t0 = Date.now();
    const idle = await lg.readFifoNonBlocking(fifo, { timeoutMs: 300 });
    assert.equal(idle.timedOut, true);
    assert.ok(Date.now() - t0 >= 250, 'the cap was waited for');
    setTimeout(() => fs.writeSync(w, 'hello'), 100);
    const got = await lg.readFifoNonBlocking(fifo, { timeoutMs: 3000 });
    assert.equal(got.ok, true);
    assert.equal(got.content, 'hello');
    // the reader's fd was closed exactly once: a descriptor opened right after stays usable
    const probe = fs.openSync(__filename, 'r');
    await tick(50);
    assert.ok(fs.fstatSync(probe).isFile());
    fs.closeSync(probe);
  } finally { fs.closeSync(w); }
});

// ---------------------------------------------------------------- 15. worker report paths keep their folders
test('15: parseWorkerEnvelope keeps the folder part of a path', () => {
  const mc = require('../electron/mode-collab');
  const r = mc.parseWorkerEnvelope('I changed src/app.js and lib/util/x.ts; see https://example.invalid/a.js');
  assert.ok(r.files.includes('src/app.js'));
  assert.ok(r.files.includes('lib/util/x.ts'));
  assert.ok(!r.files.includes('app.js'));
});

// ---------------------------------------------------------------- 16. the perf probe keeps its .catch
test('16: perf-probe catches a rejected turn script instead of commenting the .catch out', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'perf-probe.js'), 'utf8');
  const line = src.split('\n').find((l) => l.includes('executeJavaScript(turnScript('));
  assert.ok(line && !line.includes('//'), 'no comment on the call line');
  assert.match(src, /executeJavaScript\(turnScript\([^\n]*\)\)\s*\n\s*\.catch\(/);
});

// ---------------------------------------------------------------- 17. cron descriptions
test('17: cron describe names the day of month and month and summarizes steps', () => {
  const c = require('../electron/cronexpr');
  assert.equal(c.describe('30 8 1 * *'), 'at 08:30 on day 1 of the month');
  assert.equal(c.describe('*/15 * * * *'), 'every 15 minutes');
  assert.equal(c.describe('0 9 * * 1-5'), 'at 09:00 on Mon–Fri');
  assert.equal(c.describe('0 7 * * *'), 'at 07:00 every day');
  assert.equal(c.describe('0 0 1 1,7 *'), 'at 00:00 on day 1 of the month in Jan, Jul');
});

// ---------------------------------------------------------------- 18. extension paths by real location
test('18: an extension file reached through a symlink out of the folder is refused', { skip: !posix }, () => {
  const ic = require('../electron/ide-contributions');
  const ext = path.join(tmp, 'ext18');
  const outside = path.join(tmp, 'outside18');
  fs.mkdirSync(path.join(ext, 'themes'), { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'secret.json'), '{"iconDefinitions":{},"file":"x"}');
  fs.symlinkSync(outside, path.join(ext, 'themes', 'link'));
  fs.writeFileSync(path.join(ext, 'themes', 'ok.json'), '{"iconDefinitions":{},"file":"y"}');
  assert.throws(() => ic.readIconTheme(ext, 'themes/link/secret.json'), /outside the extension/);
  const ok = ic.readIconTheme(ext, 'themes/ok.json');
  assert.ok(ok, 'a file inside still reads');
});

// ---------------------------------------------------------------- 19. blockmap read with a byte cap
test('19: fetchBlockmap stops a chunked answer with no length at the cap', async () => {
  const ud = require('../electron/update-delta');
  let pulled = 0;
  const chunk = new Uint8Array(1024 * 1024);
  const body = new ReadableStream({ pull(ctrl) { pulled++; if (pulled > 1000) ctrl.close(); else ctrl.enqueue(chunk); } });
  const fetchImpl = async () => new Response(body, { status: 200 });
  const r = await ud.fetchBlockmap('https://example.invalid/x.blockmap', { fetchImpl });
  assert.equal(r, null);
  assert.ok(pulled * chunk.length <= ud.MAX_BLOCKMAP_BYTES + 4 * chunk.length, `stopped early (${pulled} chunks)`);
});

// ---------------------------------------------------------------- 20. lane excludes are anchored
test('20: the lane exclude rule is anchored to the link and old bare rules are taken out', async () => {
  const lanes = require('../electron/lanes');
  const repo = path.join(tmp, 'repo20');
  fs.mkdirSync(repo, { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  const exclude = path.join(repo, '.git', 'info', 'exclude');
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  fs.writeFileSync(exclude, '# mine\nnotes.md\n# Akron lanes: dependency links in worker worktrees\nvendor\nnode_modules\n');
  await lanes.addLocalExclude(repo, path.join('web', 'vendor'));
  const lines = fs.readFileSync(exclude, 'utf8').split('\n');
  assert.ok(lines.includes('/web/vendor'));
  assert.ok(!lines.includes('vendor') && !lines.includes('node_modules'), 'bare rules removed');
  assert.ok(lines.includes('notes.md'), 'the user\'s own rules stay');
  // a nested vendor/ folder elsewhere in the main repo is visible to git again
  fs.mkdirSync(path.join(repo, 'go', 'vendor'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'go', 'vendor', 'm.go'), 'package m\n');
  assert.equal(await lanes.isIgnored(repo, path.join('go', 'vendor', 'm.go')), false);
  await lanes.addLocalExclude(repo, path.join('web', 'vendor'));
  assert.equal(fs.readFileSync(exclude, 'utf8').split('\n').filter((l) => l === '/web/vendor').length, 1, 'written once');
  assert.equal(lanes.localExcludeRule('a b/[x]'), '/a\\ b/\\[x\\]');
});
