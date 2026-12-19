'use strict';
require('./helpers/seal-home');
// Hunt 53 (IDE debugger, tree, search, agent context, SCM, test runner):
//   1. Stop on an attach session must detach, not kill the user's server.
//   2. The built-in pdb fallback must set/clear breakpoints and never report a breakpoint verified it was not.
//   3. A step/continue that gets no (Pdb) prompt back marks the program running and sends nothing to its stdin.
//   4. readTree hides dist/release/build/.next at the project root only (like the watcher and the code index).
//   5. ripgrep/adapter/pdb output: a multibyte character split across chunks, and byte-offset columns.
//   6. Terminal lines, failed-command output, debugger values, evaluate results and ps lines are secret-scrubbed.
//   7. The debug IPC handlers need a trusted sender and a session id owned by the calling window.
//   8. SCM redacts unquoted KEY=value / key: value secrets in staged diffs.
//   9. The npx test-runner fallback never uses shell:true; on Windows every argument is quoted.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const Module = require('module');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tmp = (p) => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), p)));

// ---------------------------------------------------------------- 1. attach sessions detach
test('1. DapSession.stop(): terminateDebuggee only for launch sessions; attach detaches', async () => {
  const dap = require('../electron/ide/dap-session');
  const run = async (request) => {
    const calls = [];
    const child = { on() {}, close() {}, disconnect: async (a) => { calls.push(['child', a]); } };
    const client = { on() {}, close() {}, disconnect: async (a) => { calls.push(['root', a]); } };
    const s = new dap.DapSession({ id: `t_${request}`, adapterId: 'js-debug', adapterID: 'pwa-node', conn: { client }, onEvent() {}, config: { request, port: 9229 }, breakpointsByFile: {} });
    s.children.push(child);
    await s.stop();
    return calls;
  };
  const attach = await run('attach');
  assert.equal(attach.length, 2);
  for (const [, a] of attach) assert.equal(a.terminateDebuggee, false, 'an attach session must not end the user\'s process');
  const launch = await run('launch');
  for (const [, a] of launch) assert.equal(a.terminateDebuggee, true, 'a launch session ends the program it started');
});

// ---------------------------------------------------------------- fake pdb transport
function fakePdbProcess(answer) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  proc.writes = [];
  proc.out = (s) => proc.stdout.emit('data', Buffer.from(s, 'utf8'));
  proc.stdin = { write(s) { const cmd = String(s).replace(/\n$/, ''); proc.writes.push(cmd); answer(cmd, proc); return true; } };
  proc.kill = () => { proc.killed = true; };
  setImmediate(() => proc.out('> /tmp/x.py(1)<module>()\n-> x = 1\n(Pdb) '));
  return proc;
}
const PDB_T = { start: 1000, continue: 150, step: 150, cmd: 400, bp: 400, watch: 400 };

function standardPdbAnswers(state) {
  return (cmd, proc) => {
    if (cmd.startsWith('import json')) return proc.out(`__AKRON_LOCALS__{"x": "1"}\n(Pdb) `);
    if (cmd === 'w') return proc.out(`  /usr/lib/python3/bdb.py(600)run()\n-> exec(cmd, globals, locals)\n> /tmp/x.py(${state.line})<module>()\n-> x = 1\n(Pdb) `);
    if (cmd.startsWith('p ')) return proc.out('1\n(Pdb) ');
    if (cmd.startsWith('b ')) {
      const line = Number(cmd.split(':').pop());
      if (line === 99) return proc.out('*** Blank or comment\n(Pdb) ');
      state.bpNum = (state.bpNum || 0) + 1;
      return proc.out(`Breakpoint ${state.bpNum} at ${cmd.slice(2)}\n(Pdb) `);
    }
    if (cmd.startsWith('cl ')) return proc.out('Deleted breakpoint 1 at /tmp/x.py:4\n(Pdb) ');
    if (cmd === 'c' || cmd === 'n' || cmd === 's' || cmd === 'r') return state.onRun ? state.onRun(cmd, proc) : proc.out(`> /tmp/x.py(${state.line})<module>()\n-> x = 1\n(Pdb) `);
    return undefined;
  };
}

// ---------------------------------------------------------------- 2. pdb breakpoints, honest verification
test('2. pdb fallback: setBreakpoints sends b/cl, reports pdb refusals as verified:false; LegacySession never fakes verified', async () => {
  const dbg = require('../electron/ide/debugger');
  const state = { line: 1 };
  let proc;
  const events = [];
  const session = await dbg._internal.startPythonDebugger({
    sessionId: 'dbg_fake1', cwd: os.tmpdir(), filePath: '/tmp/x.py', onEvent: (e) => events.push(e), pdbTimeouts: PDB_T,
    spawnImpl: () => { proc = fakePdbProcess(standardPdbAnswers(state)); return proc; },
  });
  try {
    const r = await session.command('setBreakpoints', { breakpoints: [{ file: '/tmp/x.py', line: 4 }, { file: '/tmp/x.py', line: 99 }] });
    assert.equal(r.ok, true);
    assert.ok(proc.writes.includes('b /tmp/x.py:4'), `b sent: ${proc.writes}`);
    const l4 = r.breakpoints.find((b) => b.line === 4);
    const l99 = r.breakpoints.find((b) => b.line === 99);
    assert.equal(l4.verified, true);
    assert.equal(l99.verified, false);
    assert.match(l99.message, /Blank or comment/);
    const r2 = await session.command('setBreakpoints', { breakpoints: [] });
    assert.equal(r2.ok, true);
    assert.ok(proc.writes.includes('cl 1'), `cl sent: ${proc.writes}`);

    // The LegacySession passes pdb's answer on; a refusal or a missing answer is never "verified".
    const dap = require('../electron/ide/dap-session');
    const emitted = [];
    const mk = (debugCommand) => new dap.LegacySession({ id: 'dap_l', legacyId: 'dbg_fake1', onEvent: (e) => emitted.push(e), legacy: { debugCommand } });
    const honest = mk(async () => ({ ok: true, breakpoints: [{ file: '/tmp/x.py', line: 4, verified: true, message: '' }, { file: '/tmp/x.py', line: 99, verified: false, message: 'Blank or comment' }] }));
    const a = await honest.command('setBreakpoints', { file: '/tmp/x.py', breakpoints: [{ line: 4 }, { line: 99 }] });
    assert.deepEqual(a.body.breakpoints.map((b) => [b.line, b.verified]), [[4, true], [99, false]]);
    assert.match(a.body.breakpoints[1].message, /Blank or comment/);
    const refused = mk(async () => ({ ok: false, error: 'Unknown pdb action: setBreakpoints' }));
    const b = await refused.command('setBreakpoints', { file: '/tmp/x.py', breakpoints: [{ line: 4 }] });
    assert.equal(b.body.breakpoints[0].verified, false);
    assert.match(b.body.breakpoints[0].message, /Unknown pdb action/);
    const silent = mk(async () => ({ ok: true, count: 1 }));
    const c = await silent.command('setBreakpoints', { file: '/tmp/x.py', breakpoints: [{ line: 4 }] });
    assert.equal(c.body.breakpoints[0].verified, false, 'no per-breakpoint answer: not verified');
    const bpEvents = emitted.filter((e) => e.type === 'breakpoints');
    assert.ok(bpEvents.length >= 3 && bpEvents.every((e) => e.breakpoints.every((x) => typeof x.verified === 'boolean')));
  } finally {
    session.stop();
  }
});

// ---------------------------------------------------------------- 3. no prompt back = running
test('3. pdb: a continue with no (Pdb) prompt marks the program running, writes nothing to its stdin, pauses when the prompt arrives', async () => {
  const dbg = require('../electron/ide/debugger');
  const state = { line: 1 };
  let proc;
  const events = [];
  state.onRun = (cmd, p) => { setTimeout(() => p.out('enter your name: '), 300); }; // the program reads input(); no prompt
  const session = await dbg._internal.startPythonDebugger({
    sessionId: 'dbg_fake2', cwd: os.tmpdir(), filePath: '/tmp/x.py', onEvent: (e) => events.push(e), pdbTimeouts: PDB_T,
    spawnImpl: () => { proc = fakePdbProcess(standardPdbAnswers(state)); return proc; },
  });
  try {
    const pausesBefore = events.filter((e) => e.type === 'paused').length;
    assert.equal(pausesBefore, 1, 'the entry pause');
    const r = await session.command('continue');
    assert.equal(r.ok, true);
    await sleep(450);
    const afterC = proc.writes.slice(proc.writes.indexOf('c') + 1);
    assert.deepEqual(afterC, [], `nothing may be written while the program reads stdin, got ${JSON.stringify(afterC)}`);
    assert.equal(events.filter((e) => e.type === 'paused').length, 1, 'no fake pause on timeout');
    assert.ok(events.some((e) => e.type === 'resumed'), 'the renderer is told the program runs');
    const ev = await session.command('evaluate', { expression: 'x' });
    assert.equal(ev.ok, false);
    assert.match(ev.error, /running/i);
    assert.deepEqual(proc.writes.slice(proc.writes.indexOf('c') + 1), [], 'evaluate while running must not reach the program');
    // The program pauses later: now the paused state is read.
    state.line = 5;
    proc.out('\n> /tmp/x.py(5)<module>()\n-> print(x)\n(Pdb) ');
    for (let i = 0; i < 40 && events.filter((e) => e.type === 'paused').length < 2; i++) await sleep(50); // eslint-disable-line no-await-in-loop
    const paused = events.filter((e) => e.type === 'paused');
    assert.equal(paused.length, 2, 'paused once the prompt came back');
    assert.equal(paused[1].line, 5);
    assert.ok(proc.writes.slice(proc.writes.indexOf('c') + 1).some((w) => w.startsWith('import json')), 'locals read after the prompt');
    assert.equal((await session.command('evaluate', { expression: 'x' })).ok, true, 'commands work again at the prompt');
  } finally {
    session.stop();
  }
});

// ---------------------------------------------------------------- 4. tree ignores build dirs at the root only
test('4. readTree: dist/release/build/.next hidden at the root only; node_modules/.git everywhere', () => {
  const fsw = require('../electron/ide/fs-watcher');
  const root = tmp('akron-tree-');
  for (const d of ['scripts/release', 'release', 'src/build', 'node_modules/m', 'src/node_modules/x', 'dist', 'lib/dist']) fs.mkdirSync(path.join(root, d), { recursive: true });
  for (const f of ['scripts/release/x.js', 'release/out.js', 'src/build/y.js', 'node_modules/m/i.js', 'src/node_modules/x/i.js', 'dist/b.js', 'lib/dist/c.js', 'a.js']) fs.writeFileSync(path.join(root, f), '1');
  try {
    const t = fsw.readTree(root);
    assert.equal(t.ok, true);
    const rels = [];
    const walk = (nodes) => { for (const n of nodes) { rels.push(n.relPath); if (n.children) walk(n.children); } };
    walk(t.nodes);
    assert.ok(rels.includes('scripts/release/x.js'), `scripts/release/x.js in ${rels}`);
    assert.ok(rels.includes('src/build/y.js'), 'src/build is source');
    assert.ok(rels.includes('lib/dist/c.js'), 'a nested dist is source');
    assert.ok(!rels.includes('release'), 'root release/ is build output');
    assert.ok(!rels.includes('dist'), 'root dist/ is build output');
    assert.ok(!rels.some((r) => r.includes('node_modules')), 'node_modules hidden at any depth');
    assert.equal(fsw.isIgnoredWatchPath('scripts/release/x.js'), false, 'same rule as the watcher');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------- 5. decoding
test('5a. byteOffsetToCharIndex converts UTF-8 byte offsets to character columns', () => {
  const { byteOffsetToCharIndex } = require('../electron/ide/search');
  const line = 'héllo wörld match';
  assert.equal(byteOffsetToCharIndex(line, Buffer.byteLength('héllo wörld ')), 12);
  assert.equal(byteOffsetToCharIndex(line, 0), 0);
  assert.equal(byteOffsetToCharIndex(line, 999), line.length);
  assert.equal(byteOffsetToCharIndex('a😀b', 5), 3, 'an astral character is two UTF-16 units');
});

test('5b. ripgrep stream: a multibyte character split across chunks and byte-offset columns', { timeout: 20000 }, async () => {
  const search = require('../electron/ide/search');
  const dir = tmp('akron-rg-');
  const script = path.join(dir, 'fake-rg.js');
  fs.writeFileSync(script, `
    const text = 'héllo wörld match\\n';
    const line = JSON.stringify({ type: 'match', data: { path: { text: './sub/fïle.js' }, lines: { text }, line_number: 3,
      submatches: [{ match: { text: 'match' }, start: Buffer.byteLength('héllo wörld '), end: Buffer.byteLength('héllo wörld match') }] } }) + '\\n';
    const buf = Buffer.from(line, 'utf8');
    const cut = buf.indexOf(Buffer.from('ï', 'utf8')) + 1; // inside the two bytes of ï
    process.stdout.write(buf.subarray(0, cut));
    setTimeout(() => { process.stdout.write(buf.subarray(cut)); }, 40);
  `);
  const rg = path.join(dir, 'rg');
  fs.writeFileSync(rg, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
  try {
    const r = await search._internal.searchWithRipgrep(rg, { cwd: dir, query: 'match', maxResults: 10 });
    assert.equal(r.matches.length, 1);
    const m = r.matches[0];
    assert.equal(m.relPath, 'sub/fïle.js', 'no U+FFFD in the path');
    assert.equal(m.column, 13, 'character column, not byte offset (15)');
    assert.equal(m.text, 'héllo wörld match');
    assert.ok(!m.text.includes('\uFFFD') && !m.relPath.includes('\uFFFD'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('5c. pdb and adapter output: a character split across two chunks is decoded whole', async () => {
  const dbg = require('../electron/ide/debugger');
  const state = { line: 1 };
  let proc;
  const events = [];
  const session = await dbg._internal.startPythonDebugger({
    sessionId: 'dbg_fake3', cwd: os.tmpdir(), filePath: '/tmp/x.py', onEvent: (e) => events.push(e), pdbTimeouts: PDB_T,
    spawnImpl: () => { proc = fakePdbProcess(standardPdbAnswers(state)); return proc; },
  });
  try {
    const before = events.length;
    const whole = Buffer.from('héllo wörld\n', 'utf8');
    proc.stdout.emit('data', whole.subarray(0, 2)); // 'h' + first byte of é
    proc.stdout.emit('data', whole.subarray(2));
    const text = events.slice(before).filter((e) => e.type === 'output' && e.stream === 'stdout').map((e) => e.text).join('');
    assert.equal(text, 'héllo wörld\n');
  } finally {
    session.stop();
  }
  // The DAP adapter's own stdout (dap-session.js).
  const dap = require('../electron/ide/dap-session');
  const out = [];
  const adapter = new EventEmitter();
  adapter.stdout = new EventEmitter();
  const client = { on() {}, close() {} };
  const s = new dap.DapSession({ id: 't_dec', adapterId: 'debugpy', adapterID: 'debugpy', conn: { client, proc: adapter }, onEvent: (e) => { if (e.type === 'output') out.push(e.text); }, config: { request: 'launch' }, breakpointsByFile: {} });
  const whole = Buffer.from('wörld', 'utf8');
  adapter.stdout.emit('data', whole.subarray(0, 2));
  adapter.stdout.emit('data', whole.subarray(2));
  assert.equal(out.join(''), 'wörld');
  s.end();
});

// ---------------------------------------------------------------- 6. secrets never reach the model
test('6. IdeState / IdeDebug / IdeProcesses text is secret-scrubbed', async () => {
  const snapshot = require('../electron/ide/agent-snapshot');
  const agentDebug = require('../electron/ide/agent-debug');
  const ghp = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789';
  const ant = 'sk-ant-api03-' + 'abcdefghijklmnopqrstuvwxyz0123456789';
  snapshot.set({
    cwd: '/w',
    terminal: {
      tabs: [{ id: 't1', title: 'zsh', lines: [`GITHUB_TOKEN=${ghp}`, 'ok'] }],
      commands: [{ tab: 't1', command: `curl -H "Authorization: Bearer ${ghp}" https://api.example`, exitCode: 1, finishedAt: Date.now(), output: `ANTHROPIC_API_KEY=${ant}\nerror` }],
    },
    debug: { active: true, paused: true, file: '/w/a.js', line: 3, description: `key ${ant}`, variables: [{ scope: 'Locals', name: 'key', value: `"${ant}"`, type: 'string' }], console: [{ category: 'stdout', text: `token=${ghp}` }] },
  });
  const full = snapshot.format(undefined, { section: 'all' });
  const brief = snapshot.briefContext();
  for (const txt of [full, brief]) {
    assert.ok(!txt.includes(ghp), 'GitHub token leaked');
    assert.ok(!txt.includes(ant), 'Anthropic key leaked');
  }
  assert.match(full, /\[REDACTED/);
  assert.match(brief, /<terminal_failure/);
  snapshot.clear();

  // IdeDebug evaluate / variables over a fake session.
  const session = {
    id: 'dap_x', kind: 'dap', adapterId: 'js-debug', ended: false, pauseSeq: 1, frameId: 0,
    lastPaused: { reason: 'breakpoint', description: `env ${ant}`, file: '/w/a.js', line: 3, frameId: 0, frames: [{ id: 0, name: 'main', file: '/w/a.js', line: 3 }] },
    breakpointsByFile: {},
    async command(cmd) {
      if (cmd === 'evaluate') return { ok: true, body: { result: `"${ant}"`, type: 'string', variablesReference: 0 } };
      if (cmd === 'scopes') return { ok: true, body: { scopes: [{ name: 'Locals', variablesReference: 1, expensive: false, variables: [{ name: 'tok', value: ghp, type: 'string', variablesReference: 0 }] }] } };
      return { ok: false, error: 'nope' };
    },
  };
  const d = { dap: { currentSession: () => session }, snapshot: { get: () => null }, sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };
  const ev = await agentDebug.runDebug({ action: 'evaluate', expression: 'process.env.KEY' }, { cwd: '/w' }, d);
  assert.ok(!ev.includes(ant), `evaluate leaked: ${ev}`);
  assert.match(ev, /REDACTED/);
  const vars = await agentDebug.runDebug({ action: 'variables' }, { cwd: '/w' }, d);
  assert.ok(!vars.includes(ghp), `variables leaked: ${vars}`);
  const status = await agentDebug.runDebug({ action: 'status' }, { cwd: '/w' }, d);
  assert.ok(!status.includes(ant), `status leaked: ${status}`);

  // IdeProcesses: a --token= argument on a command line.
  const rows = [{ pid: 20, ppid: 10, cpu: 0, rssKb: 1000, elapsed: '00:01', command: `node server.js --token=${ghp} --api-key abcdefgh12345678` }];
  const procs = agentDebug.formatProcesses([{ id: 't1', pid: 10, shell: 'zsh', title: 'zsh' }], rows);
  assert.ok(!procs.includes(ghp) && !procs.includes('abcdefgh12345678'), `ps leaked: ${procs}`);
  assert.match(procs, /node server\.js --token=/);
});

// ---------------------------------------------------------------- 7. debug IPC: trusted sender + ownership
test('7. ide:debugStart/debugCommand/dapCommand/dapConfigs need a trusted sender; commands need the owning window', async () => {
  const origLoad = Module._load;
  Module._load = function (req, parent, ...r) {
    if (req === 'electron') return { BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null }, webContents: { getAllWebContents: () => [] }, shell: {}, ipcMain: {}, app: { isPackaged: false, getPath: () => os.tmpdir() } };
    return origLoad.call(this, req, parent, ...r);
  };
  let ipcMod;
  try { ipcMod = require('../electron/ide/ipc'); } catch (err) { Module._load = origLoad; throw err; }
  const dap = require('../electron/ide/dap-session');
  const dbg = require('../electron/ide/debugger');
  const saved = { startDap: dap.startDap, dapCommand: dap.dapCommand, startDebug: dbg.startDebug, debugCommand: dbg.debugCommand };
  const seen = [];
  dap.startDap = async () => ({ ok: true, sessionId: 'dap_fake', adapter: 'js-debug' });
  dap.dapCommand = async (p) => { seen.push(['dap', p.sessionId, p.command]); return { ok: true }; };
  dbg.startDebug = async () => ({ ok: true, sessionId: 'dbg_fake', language: 'javascript' });
  dbg.debugCommand = async (p) => { seen.push(['legacy', p.sessionId, p.action]); return { ok: true }; };
  const handlers = {};
  try {
    // The stub stays while register() runs: later handlers require('electron') themselves.
    try { ipcMod.register({ ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; }, on() {} }, normalizeProvider: (x) => x, hydrateProvider: (x) => x, hydrateOrchestrator: (x) => x, store: { getSettings: () => ({}), setSettings() {} }, broadcast() {} }); } finally { Module._load = origLoad; }
    const trusted = (id) => ({ sender: { id, send() {}, isDestroyed: () => false } });
    const evil = { sender: { id: 9, send() {}, isDestroyed: () => false, getURL: () => 'https://evil.example/' }, senderFrame: { url: 'https://evil.example/', parent: null } };
    for (const ch of ['ide:debugStart', 'ide:debugCommand', 'ide:dapCommand', 'ide:dapConfigs', 'ide:dapStart']) {
      const r = await handlers[ch](evil, { cwd: '/w', sessionId: 'dap_fake', command: 'continue', action: 'continue' });
      assert.equal(r && r.ok, false, `${ch} from an untrusted page`);
      assert.match(String(r.error), /Untrusted renderer origin/, ch);
    }
    assert.deepEqual(seen, [], 'nothing reached the debuggers');

    const A = trusted(1);
    const B = trusted(2);
    assert.equal((await handlers['ide:dapStart'](A, { cwd: '/w', filePath: '/w/a.js' })).sessionId, 'dap_fake');
    assert.equal((await handlers['ide:debugStart'](A, { cwd: '/w', filePath: '/w/a.js' })).sessionId, 'dbg_fake');
    assert.equal((await handlers['ide:dapCommand'](A, { sessionId: 'dap_fake', command: 'continue' })).ok, true, 'the owner may drive it');
    assert.equal((await handlers['ide:debugCommand'](A, { sessionId: 'dbg_fake', action: 'stepOver' })).ok, true);
    const other = await handlers['ide:dapCommand'](B, { sessionId: 'dap_fake', command: 'stop' });
    assert.equal(other.ok, false);
    assert.match(other.error, /another window/);
    const otherLegacy = await handlers['ide:debugCommand'](B, { sessionId: 'dbg_fake', action: 'stop' });
    assert.equal(otherLegacy.ok, false);
    const unknown = await handlers['ide:dapCommand'](A, { sessionId: 'dap_guess', command: 'stop' });
    assert.equal(unknown.ok, false);
    assert.deepEqual(seen, [['dap', 'dap_fake', 'continue'], ['legacy', 'dbg_fake', 'stepOver']], 'only the owner\'s commands went through');
  } finally {
    Object.assign(dap, { startDap: saved.startDap, dapCommand: saved.dapCommand });
    Object.assign(dbg, { startDebug: saved.startDebug, debugCommand: saved.debugCommand });
  }
});

// ---------------------------------------------------------------- 8. unquoted secrets in diffs
test('8. scm.redactSecrets: unquoted KEY=value and key: value secrets, placeholders kept', () => {
  const { redactSecrets } = require('../electron/ide/scm');
  const hidden = [
    ['+API_KEY=abc123def456', '+API_KEY=[REDACTED]'],
    ['+  token: abcdef123456', '+  token: [REDACTED]'],
    ['+      - DATABASE_PASSWORD=s3cretPassw0rd', '+      - DATABASE_PASSWORD=[REDACTED]'],
    ['+export GITHUB_TOKEN=abcdefgh12345678', '+export GITHUB_TOKEN=[REDACTED]'],
    ['+apiKey: zz11yy22xx33', '+apiKey: [REDACTED]'],
    ['+x-api-key: zz11yy22xx33', '+x-api-key: [REDACTED]'],
    ['+url: https://h/p?token=abcdefgh1234&z=1', '+url: https://h/p?token=[REDACTED]&z=1'],
    ['+PASSWORD = "quoted-secret-1"', '+PASSWORD = "[REDACTED]"'],
  ];
  for (const [input, want] of hidden) assert.equal(redactSecrets(input), want);
  const kept = [
    '+API_KEY=${API_KEY}', '+API_KEY=<your-key>', '+password = changeme', '+SECRET=example', '+TOKEN=short',
    '+const token = getToken();', '+auth: process.env.AUTH_TOKEN', '+monkey = abcdefgh1234', '+tokenizer = abcdefgh1234',
    '+  description: a token is a word', '+KEY=',
  ];
  for (const line of kept) assert.equal(redactSecrets(line), line, line);
});

// ---------------------------------------------------------------- 9. test runner: no shell:true
test('9. test runner: the npx fallback never sets shell:true; Windows .cmd goes through quoted cmd.exe args; a -file is absolute', () => {
  const tr = require('../electron/ide/test-runner');
  const root = tmp('akron-tr-');
  try {
    for (const id of ['vitest', 'jest', 'mocha']) {
      const plan = tr.buildCommand({ id, root }, { file: path.join(root, 'a & b', 'x.test.js'), testName: 'a | b ^ c & d' }, { node: null, bin: null, reportFile: path.join(root, 'r.json') });
      if (plan.error) { assert.match(plan.error, /not installed/); continue; }
      assert.ok(!plan.shell, `${id}: shell:true with user-derived arguments`);
      assert.ok(plan.args.includes('--no-install'));
    }
    // Windows: npx.cmd (not an npm shim here) becomes cmd.exe /d /s /c "<every argument quoted>" with verbatim arguments.
    const cmdFile = path.join(root, 'npx.cmd');
    fs.writeFileSync(cmdFile, '@echo off\r\nrem not a shim\r\n');
    const win = tr.spawnSpecFor({ cmd: cmdFile, args: ['--no-install', 'vitest', 'run', '-t', 'a | b ^ c & d', 'a & b/x.test.js'] }, 'win32');
    assert.match(win.cmd, /cmd(\.exe)?$/i);
    assert.equal(win.verbatim, true);
    assert.deepEqual(win.args.slice(0, 3), ['/d', '/s', '/c']);
    const line = win.args[3];
    assert.ok(line.includes('"a | b ^ c & d"'), `test name quoted: ${line}`);
    assert.ok(line.includes('"a & b/x.test.js"'), `path quoted: ${line}`);
    // Not Windows: untouched.
    const posix = tr.spawnSpecFor({ cmd: '/usr/bin/npx', args: ['a & b'] }, 'darwin');
    assert.deepEqual(posix, { cmd: '/usr/bin/npx', args: ['a & b'], verbatim: false });
    // A test file whose relative path starts with '-' is passed absolute, never as an option.
    const dash = tr.buildCommand({ id: 'node-test', root }, { file: path.join(root, '-x.test.js') }, { node: process.execPath, reporter: null, testScript: '' });
    assert.ok(!dash.args.includes('-x.test.js'));
    assert.ok(dash.args.includes(path.join(root, '-x.test.js')), dash.args.join(' '));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
