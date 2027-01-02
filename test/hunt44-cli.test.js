'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hunt 44 (18 Dec 2026): how Akron drives external CLIs. Regression checks for each fix.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter } = require('node:events');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-hunt44-cli-'));
process.env.AUTOBOT_HOME = path.join(TMP, 'autobot');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });
test.after(() => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch (_) {} });

const read = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const tb = require('../electron/tool-bridge');
const cli = require('../electron/cli-runner');
const cas = require('../electron/codex-app-server');

// ---------------------------------------------------------------- 1. chat ids in the bridge address

test('1: a chat id with ":" and "." (up to 200 chars) is carried base64url-encoded and read back', () => {
  for (const id of ['cli:abc', 'imp.claude:1f2e.3', 'x'.repeat(200), 'convA']) {
    const url = tb.withConv('http://127.0.0.1:1/mcp?groups=approve', id);
    assert.match(url, /&conv64=[A-Za-z0-9_-]+$/, id);
    assert.equal(tb.convFromQuery(url.split('?')[1]), id, id);
  }
  assert.equal(tb.withConv('http://127.0.0.1:1/mcp', 'x'.repeat(201)), 'http://127.0.0.1:1/mcp', 'over 200 chars: not a chat id');
  assert.equal(tb.withConv('http://127.0.0.1:1/mcp', '../etc'), 'http://127.0.0.1:1/mcp');
  assert.equal(tb.withConv('http://127.0.0.1:1/mcp', ''), 'http://127.0.0.1:1/mcp');
  // The old raw form (entries registered before hunt 44) is still read.
  assert.equal(tb.convFromQuery('groups=approve&conv=convB'), 'convB');
  // A conv64 value that does not decode to a valid chat id names no chat (never falls back to conv=).
  assert.equal(tb.convFromQuery('conv64=' + Buffer.from('a/b').toString('base64url') + '&conv=convB'), '');
  assert.equal(tb.convFromQuery('conv64=Lg'), '', '"." is not a chat id');
  assert.equal(tb.convFromQuery('groups=ui'), '');
});

test('1: Codex exec, Codex app-server and OpenCode addresses name chats with ":" in their id', () => {
  const s = { url: 'http://127.0.0.1:7/mcp', token: 't' };
  const args = tb.codexMcpArgs('/nonexistent', s, null, 'cli:abc');
  const urlArg = args[args.indexOf('-c') + 1];
  assert.match(urlArg, new RegExp('conv64=' + Buffer.from('cli:abc').toString('base64url')));
  const env = tb.opencodeBridgeEnv('open the browser and take a screenshot', {}, s, 'cli:abc.1');
  if (env.OPENCODE_CONFIG_CONTENT) {
    const u = JSON.parse(env.OPENCODE_CONFIG_CONTENT).mcp.servers.akron.url;
    assert.equal(tb.convFromQuery(u.split('?')[1]), 'cli:abc.1');
  }
});

test('1: through the running bridge, a "cli:" chat\'s approval goes to that chat, not to the other busy one', async () => {
  const home = path.join(TMP, 'bridge-home');
  const st = await tb.start({ home, runTool: async () => '', toolDefinitions: [] });
  assert.ok(st && st.url);
  const seen = [];
  const ua = tb.bindApprover('runA', async () => { seen.push('A'); return true; }, '/proj/a', { convId: 'cli:abc', permissionMode: 'bypass' });
  const ub = tb.bindApprover('runB', async () => { seen.push('B'); return false; }, '/proj/b', { convId: 'x.y:2', permissionMode: 'default' });
  const post = (url, body) => new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: 'POST', headers: { host: `127.0.0.1:${u.port}`, authorization: 'Bearer ' + st.token, 'content-type': 'application/json' } }, (res) => {
      let t = ''; res.setEncoding('utf8'); res.on('data', (c) => { t += c; }); res.on('end', () => resolve(t ? JSON.parse(t) : null));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  try {
    const entry = tb.claudeMcpEntry(['approve'], 'cli:abc');
    assert.match(entry.url, /conv64=/);
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'approve_tool_use', arguments: { tool_name: 'Bash', input: { command: 'ls' } } } };
    const r = await post(entry.url, call);
    assert.equal(JSON.parse(r.result.content[0].text).behavior, 'allow');
    assert.deepEqual(seen, ['A'], 'chat A (named by its encoded id) answered, not the strictest other chat');
    seen.length = 0;
    const r2 = await post(tb.claudeMcpEntry(['approve'], 'x.y:2').url, call);
    assert.equal(JSON.parse(r2.result.content[0].text).behavior, 'deny');
    assert.deepEqual(seen, ['B']);
  } finally { ua(); ub(); tb.stop(); }
});

test('1: withAkronApproval keeps the encoded chat id; a chat\'s Codex turn never takes an unbound warm process', () => {
  const src = read('electron/cli-runner.js');
  assert.match(src, /const conv = ak \? bridge\.convFromQuery\(String\(ak\.url\)\.split\('\?'\)\[1\] \|\| ''\) : '';/);
  assert.match(src, /const warmUnbound = Boolean\(conversationId\) && \(resolved\.kind === 'codex' \|\| resolved\.kind === 'chatgpt'\);/);
  assert.match(src, /let warm = sess \|\| warmUnbound \? null : \(wantWarm \? acquireWarmWorker\(/);
  assert.match(read('electron/tool-bridge.js'), /const cm = convFromQuery\(q\);/);
});

// ---------------------------------------------------------------- 2. deleting a chat stops its CLI

test('2: stopChatJobs stops the chat\'s jobs and CLI process and forgets its Claude, Codex and OpenCode resume ids', () => {
  const src = read('electron/ipc/ipc-features.js');
  const start = src.indexOf('const stopChatJobs = (id) => {');
  assert.ok(start > 0);
  const body = src.slice(start, src.indexOf('\n};\n', start) + 3);
  const calls = [];
  const fakeRequire = (m) => ({
    '../bg': { stopOwnedBy: (id) => calls.push(['bg', id]) },
    '../cli-runner': { disposeCliSession: (id, why) => calls.push(['cli', id, why]) },
    '../claude-resume': { forgetChat: (id) => calls.push(['claude', id]) },
    '../codex-app-server': { forgetThread: (id) => calls.push(['codex', id]) },
    '../opencode-cli': { forgetSession: (id) => { calls.push(['opencode', id]); throw new Error('a failure never blocks the delete'); } },
  }[m]);
  // eslint-disable-next-line no-new-func
  const stopChatJobs = new Function('require', `${body}\nreturn stopChatJobs;`)(fakeRequire);
  stopChatJobs('cli:abc');
  assert.deepEqual(calls, [['bg', 'cli:abc'], ['cli', 'cli:abc', 'deleted'], ['claude', 'cli:abc'], ['codex', 'cli:abc'], ['opencode', 'cli:abc']]);
  calls.length = 0;
  stopChatJobs('');
  assert.deepEqual(calls, []);
  assert.equal(typeof cli.disposeCliSession, 'function', 'the exported name it calls exists');
  assert.equal(typeof require('../electron/claude-resume').forgetChat, 'function');
  assert.equal(typeof require('../electron/opencode-cli').forgetSession, 'function');
});

test('2: forgetThread removes only that chat from codex-threads.json', () => {
  const f = cas.threadsFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify({ 'cli:a': { threadId: 't-a', at: 1 }, b: { threadId: 't-b', at: 2 } }));
  assert.equal(cas.forgetThread('cli:a'), true);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(f, 'utf8'))), ['b']);
  assert.equal(cas.forgetThread('cli:a'), false);
  assert.deepEqual(fs.readdirSync(path.dirname(f)).filter((n) => n.endsWith('.tmp')), []);
});

// ---------------------------------------------------------------- 3. permission modes

test('3: Copilot gets --yolo only in Auto / Full access; Accept edits allows writes; Ask first nothing', () => {
  const p = { id: 'copilot', model: 'copilot-auto' };
  const argsFor = (permissions) => cli.buildCliInvocation('copilot', p, 'fix it', '', { cwd: TMP, permissions });
  assert.ok(argsFor('auto').includes('--yolo'));
  assert.ok(argsFor('bypass').includes('--yolo'));
  for (const m of ['ask', 'default', 'acceptEdits']) assert.ok(!argsFor(m).includes('--yolo'), m);
  const ae = argsFor('acceptEdits');
  assert.equal(ae[ae.indexOf('--allow-tool') + 1], 'write');
  assert.ok(!argsFor('ask').includes('--allow-tool'));
  assert.ok(argsFor('plan').includes('--plan'));
  for (const m of ['ask', 'acceptEdits']) {
    const spec = cli.warmSpecForKind('copilot', '/bin/copilot', p, { cwd: TMP, permissions: m });
    assert.ok(!spec.args.includes('--yolo'), 'warm ACP process too: ' + m);
  }
  assert.ok(cli.warmSpecForKind('copilot', '/bin/copilot', p, { cwd: TMP, permissions: 'auto' }).args.includes('--yolo'));
});

test('3: Copilot ACP permission requests are answered by the chat\'s mode (never left hanging)', () => {
  const opts = [{ optionId: 'y', kind: 'allow_once' }, { optionId: 'ya', kind: 'allow_always' }, { optionId: 'n', kind: 'reject_once' }];
  const ask = (kind, perm) => cli.copilotAcpPermissionReply({ toolCall: { kind, title: 't' }, options: opts }, perm);
  assert.deepEqual(ask('execute', 'ask'), { outcome: { outcome: 'selected', optionId: 'n' }, allowed: false });
  assert.deepEqual(ask('edit', 'acceptEdits'), { outcome: { outcome: 'selected', optionId: 'y' }, allowed: true });
  assert.equal(ask('execute', 'acceptEdits').allowed, false);
  assert.equal(ask('execute', 'bypass').allowed, true);
  assert.deepEqual(cli.copilotAcpPermissionReply({ options: [] }, 'ask'), { outcome: { outcome: 'cancelled' }, allowed: false });
  const src = read('electron/cli-runner.js');
  assert.match(src, /parsed\.method === 'session\/request_permission' && parsed\.id != null/);
  assert.match(src, /result: \{ outcome: reply\.outcome \}/);
});

test('3: Ask first / Accept edits on Codex, Kimi, Gemini CLI and Copilot tell the user; Claude and Auto do not', () => {
  assert.equal(cli.cliNoAskNotice('codex', '/x/codex', 'ask'), 'Codex cannot ask before each tool; it will run tools without asking in this mode.');
  assert.match(cli.cliNoAskNotice('chatgpt', '/x/codex', 'acceptEdits'), /^Codex cannot ask/);
  assert.match(cli.cliNoAskNotice('kimi', '/x/kimi', 'default'), /^Kimi cannot ask/);
  assert.match(cli.cliNoAskNotice('antigravity', '/x/gemini', 'ask'), /^Gemini CLI cannot ask/);
  assert.match(cli.cliNoAskNotice('copilot', '/x/copilot', 'acceptEdits'), /Copilot cannot ask.*file edits are allowed/);
  assert.equal(cli.cliNoAskNotice('claude', '/x/claude', 'ask'), '');
  assert.equal(cli.cliNoAskNotice('codex', '/x/codex', 'auto'), '');
  assert.equal(cli.cliNoAskNotice('codex', '/x/codex', 'bypass'), '');
  assert.equal(cli.cliNoAskNotice('codex', '/x/codex', 'plan'), '');
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdout.resume = () => {};
  child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
  setImmediate(() => { child.stdout.emit('data', Buffer.from(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }) + '\n')); setImmediate(() => child.emit('close', 0)); });
  return child;
}

test('3: a Codex turn in Ask first emits the notice once at the start; in Auto it does not', async () => {
  const provider = { cliKind: 'codex', cliMode: true, transport: 'cli', model: 'gpt-5.5' };
  const run = async (permissions) => {
    const events = [];
    const spawned = [];
    try {
      await cli.runCliTurn({ provider, messages: [{ role: 'user', content: 'list files' }], cwd: TMP, permissions, emit: (e) => events.push(e), resolveBin: async () => '/opt/fake/codex', spawnImpl: (b, a) => { spawned.push(a); return fakeChild(); } });
    } catch (_) { /* the turn result does not matter here */ }
    return { notices: events.filter((e) => e.type === 'notice').map((e) => e.text), spawned };
  };
  const ask = await run('ask');
  assert.equal(ask.notices.filter((t) => /^Codex cannot ask before each tool/.test(t)).length, 1);
  assert.ok(ask.spawned.length >= 1, 'the turn still ran');
  const auto = await run('auto');
  assert.equal(auto.notices.filter((t) => /cannot ask before each tool/.test(t)).length, 0);
});

// ---------------------------------------------------------------- 4. Gemini trusted folders

test('4: an unreadable trustedFolders.json is left untouched; a commented one keeps the user\'s entries', () => {
  const home = path.join(TMP, 'gem-home');
  const dir = path.join(home, '.gemini');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'trustedFolders.json');
  const proj = fs.mkdtempSync(path.join(TMP, 'proj-'));
  const broken = '{ "/Users/me/work": "TRUST_FOLDER", oops }';
  fs.writeFileSync(file, broken);
  assert.equal(cli.ensureGeminiTrustedFolder(proj, { homeDir: home }), false);
  assert.equal(fs.readFileSync(file, 'utf8'), broken, 'the user\'s file is not rewritten');
  fs.writeFileSync(file, '{\n  // mine\n  "/Users/me/work": "TRUST_FOLDER",\n  "/Users/me/other": "DO_NOT_TRUST",\n}\n');
  assert.equal(cli.ensureGeminiTrustedFolder(proj, { homeDir: home }), true);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(j['/Users/me/work'], 'TRUST_FOLDER');
  assert.equal(j['/Users/me/other'], 'DO_NOT_TRUST');
  assert.equal(j[path.resolve(proj)], 'TRUST_FOLDER');
  fs.writeFileSync(file, '["not", "an object"]');
  assert.equal(cli.ensureGeminiTrustedFolder(proj, { homeDir: home }), false);
  assert.equal(fs.readFileSync(file, 'utf8'), '["not", "an object"]');
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')), [], 'no temp file left behind');
  // No file yet: it is created with just this folder.
  const fresh = path.join(TMP, 'gem-fresh');
  assert.equal(cli.ensureGeminiTrustedFolder(proj, { homeDir: fresh }), true);
  assert.equal(JSON.parse(fs.readFileSync(path.join(fresh, '.gemini', 'trustedFolders.json'), 'utf8'))[path.resolve(proj)], 'TRUST_FOLDER');
});

// ---------------------------------------------------------------- 5. Codex app-server line cap

test('5: the Codex app-server reader drops a line over the cap and keeps reading the next ones', async () => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stdout.setEncoding = () => {};
  child.stdin = { write: () => true };
  const warn = console.warn; console.warn = () => {};
  try {
    const rpc = cas.createRpc(child, { lineCap: 1024 });
    const p = rpc.request('thread/start', {});
    const flood = '{"jsonrpc":"2.0","id":1,"result":{"bad":"' + 'x'.repeat(2000);
    child.stdout.emit('data', flood);
    child.stdout.emit('data', 'y'.repeat(3000));
    child.stdout.emit('data', 'z"}}\n{"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n');
    assert.deepEqual(await p, { ok: true }, 'the oversized line (and its tail) was skipped, the next line read');
    const p2 = rpc.request('turn/start', {});
    child.stdout.emit('data', '{"jsonrpc":"2.0","id":2,');
    child.stdout.emit('data', '"result":{"n":2}}\n');
    assert.deepEqual(await p2, { n: 2 }, 'a line split across chunks still parses');
  } finally { console.warn = warn; }
});

// ---------------------------------------------------------------- 6. Continue in terminal (Codex)

test('6: "Continue in terminal" for Codex returns the chat\'s folder', () => {
  const dir = path.join(TMP, 'resume-ids');
  fs.mkdirSync(dir, { recursive: true });
  const proj = path.join(TMP, 'my proj');
  fs.writeFileSync(path.join(dir, 'codex-threads.json'), JSON.stringify({
    'cli:new': { threadId: 'thr-0001', cwd: proj, key: `/bin/codex|${proj}|gpt|workspace-write|`, at: 5 },
    old: { threadId: 'thr-0002', key: `/bin/codex|${proj}|gpt|workspace-write|`, at: 4 },
  }));
  const { resumeIdFor } = require('../electron/cli-resume-ids');
  assert.deepEqual(resumeIdFor('cli:new', 'chatgpt', { dir }), { ok: true, agent: 'chatgpt', sessionId: 'thr-0001', cwd: proj, at: 5 });
  assert.equal(resumeIdFor('old', 'chatgpt', { dir }).cwd, proj, 'older entries: the folder from the settings key');
  assert.match(read('electron/codex-app-server.js'), /saveThread\(id, \{ threadId: sess\.threadId, key, cwd: path\.resolve\(String\(cwd \|\| '\.'\)\)/);
});

// ---------------------------------------------------------------- 7. Windows .cmd shims

test('7: on Windows the .exe / .cmd comes before the extensionless sh script', () => {
  const d = fs.mkdtempSync(path.join(TMP, 'win-path-'));
  fs.writeFileSync(path.join(d, 'akronfakecli'), '#!/bin/sh\n');
  fs.writeFileSync(path.join(d, 'akronfakecli.cmd'), '@echo off\n');
  const savedPath = process.env.PATH;
  process.env.PATH = d;
  try {
    assert.equal(cli.whichOnPath('akronfakecli', { platform: 'win32' }), path.join(d, 'akronfakecli.cmd'));
    fs.writeFileSync(path.join(d, 'akronfakecli.exe'), 'MZ');
    assert.equal(cli.whichOnPath('akronfakecli', { platform: 'win32' }), path.join(d, 'akronfakecli.exe'));
  } finally { process.env.PATH = savedPath; }
  assert.deepEqual(cli.winBinExts('codex'), ['.exe', '.cmd', '.bat']);
  assert.deepEqual(cli.winBinExts('node.exe'), ['', '.exe', '.cmd', '.bat']);
});

test('7: an npm .cmd shim runs its .js with node; another .cmd/.bat goes through cmd.exe quoting; elsewhere nothing changes', () => {
  const d = fs.mkdtempSync(path.join(TMP, 'win-shim-'));
  const script = path.join(d, 'node_modules', '@openai', 'codex', 'bin', 'codex.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '');
  const shim = path.join(d, 'codex.cmd');
  fs.writeFileSync(shim, '@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n');
  const sp = cli.winSpawnSpec(shim, ['exec', 'line one\nline "two" 100%'], { platform: 'win32', nodeExe: 'C:\\node\\node.exe' });
  assert.deepEqual(sp, { cmd: 'C:\\node\\node.exe', args: [script, 'exec', 'line one\nline "two" 100%'], verbatim: false });

  const bat = path.join(d, 'other.bat');
  fs.writeFileSync(bat, '@echo off\r\nsomething.exe %*\r\n');
  const b = cli.winSpawnSpec(bat, ['a b', 'x&y', 'q"z'], { platform: 'win32', env: { ComSpec: 'C:\\Windows\\system32\\cmd.exe' } });
  assert.equal(b.cmd, 'C:\\Windows\\system32\\cmd.exe');
  assert.deepEqual(b.args, ['/d', '/s', '/c', `""${bat}" "a b" "x&y" "q""z""`]);
  assert.equal(b.verbatim, true);
  assert.throws(() => cli.winSpawnSpec(bat, ['two\nlines'], { platform: 'win32' }), (e) => e.code === 'EINVAL' && /cmd\.exe cannot pass/.test(e.message));

  // The wrapper passes windowsVerbatimArguments for the cmd.exe route only.
  const seen = [];
  const impl = (c, a, o) => { seen.push({ c, a, o }); return {}; };
  cli.winSafeSpawn(impl, 'win32')(bat, ['a'], { cwd: d });
  assert.equal(seen[0].o.windowsVerbatimArguments, true);
  assert.equal(seen[0].o.cwd, d);
  cli.winSafeSpawn(impl, 'win32')('C:\\x\\codex.exe', ['a'], { cwd: d });
  assert.deepEqual(seen[1], { c: 'C:\\x\\codex.exe', a: ['a'], o: { cwd: d } });
  assert.equal(cli.winSafeSpawn(impl, 'darwin'), impl, 'macOS / Linux: the spawn function itself');
  assert.deepEqual(cli.winSpawnSpec('/usr/bin/codex.cmd', ['a'], { platform: 'linux' }), { cmd: '/usr/bin/codex.cmd', args: ['a'], verbatim: false });

  const src = read('electron/cli-runner.js');
  assert.match(src, /const effectiveSpawn = winSafeSpawn\(spawnImpl \|\| spawn\);/);
  assert.match(src, /const child = winSafeSpawn\(opts\.spawnImpl \|\| spawn\)\(resolved\.bin, spec\.args, \{/);
});
