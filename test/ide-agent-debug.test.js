require('./helpers/seal-home');
// The agent's IdeDebug tool (breakpoints, stepping, evaluate, stack, variables through the
// running DAP session) and IdeProcesses (what runs in the IDE terminals). Fakes only: no
// debug adapter, no real terminal.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ad = require('../electron/ide/agent-debug');
const perms = require('../electron/permissions');

function fakeSession(over = {}) {
  const calls = [];
  const s = {
    id: 'dap_x', kind: 'dap', adapterId: 'js-debug', ended: false, pauseSeq: 1, frameId: 7,
    breakpointsByFile: {},
    lastPaused: { reason: 'breakpoint', file: '/proj/src/a.js', line: 3, frameId: 7, threadId: 1, frames: [{ id: 7, name: 'main', file: '/proj/src/a.js', line: 3 }] },
    calls,
    async command(cmd, args) {
      calls.push([cmd, args]);
      if (cmd === 'setBreakpoints') { s.breakpointsByFile[args.file] = args.breakpoints; return { ok: true, body: { breakpoints: args.breakpoints.map((b) => ({ line: b.line, verified: true })) } }; }
      if (cmd === 'next' || cmd === 'stepIn' || cmd === 'stepOut' || cmd === 'continue') {
        s.lastPaused = null;
        setTimeout(() => { s.pauseSeq++; s.lastPaused = { reason: 'step', file: '/proj/src/a.js', line: 4, frameId: 8, frames: [{ id: 8, name: 'main', file: '/proj/src/a.js', line: 4 }] }; }, 20);
        return { ok: true };
      }
      if (cmd === 'evaluate') return { ok: true, body: { result: '42', type: 'number', variablesReference: 0 } };
      if (cmd === 'stackTrace') return { ok: true, body: { stackFrames: [{ id: 7, name: 'main', file: '/proj/src/a.js', line: 3 }, { id: 6, name: 'run', file: '/proj/src/b.js', line: 10 }] } };
      if (cmd === 'scopes') return { ok: true, body: { scopes: [{ name: 'Local', variablesReference: 11, expensive: false, variables: [{ name: 'x', value: '1', type: 'number', variablesReference: 0 }, { name: 'obj', value: '{…}', type: 'Object', variablesReference: 12 }] }, { name: 'Global', variablesReference: 13, expensive: true }] } };
      if (cmd === 'variables') return { ok: true, body: { variables: [{ name: 'a', value: '"hi"', type: 'string', variablesReference: 0 }] } };
      return { ok: false, error: 'unknown' };
    },
    ...over,
  };
  return s;
}

const deps = (session, snap = null) => ({
  dap: { currentSession: () => session },
  snapshot: { get: () => snap },
  sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 10))),
});

test('IdeDebug: set and clear a breakpoint in the running session, and tell the IDE window', async () => {
  const s = fakeSession();
  const seen = [];
  ad.setNotifier((evt) => seen.push(evt));
  const out = await ad.runDebug({ action: 'set_breakpoint', file: 'src/a.js', line: 9, condition: 'i > 2' }, { cwd: '/proj' }, deps(s));
  assert.match(out, /Breakpoint set at src\/a\.js:9 if i > 2 — verified/);
  assert.deepEqual(s.breakpointsByFile['/proj/src/a.js'], [{ line: 9, condition: 'i > 2' }]);
  await ad.runDebug({ action: 'set_breakpoint', file: '/proj/src/a.js', line: 2 }, { cwd: '/proj' }, deps(s));
  assert.deepEqual(s.breakpointsByFile['/proj/src/a.js'].map((b) => b.line), [2, 9], 'merged and sorted, not replaced');
  const cleared = await ad.runDebug({ action: 'clear_breakpoint', file: 'src/a.js', line: 9 }, { cwd: '/proj' }, deps(s));
  assert.match(cleared, /Cleared the breakpoint at src\/a\.js:9\. 1 left/);
  assert.equal(seen.length, 3);
  assert.deepEqual(seen[2], { type: 'breakpoints', file: '/proj/src/a.js', breakpoints: [{ line: 2 }] });
  ad.setNotifier(null);
});

test('IdeDebug: with no session a breakpoint is saved for later and the snapshot follows', async () => {
  const snap = { cwd: '/proj', debug: { breakpoints: [{ file: '/proj/x.py', line: 1, condition: '' }] } };
  const out = await ad.runDebug({ action: 'set_breakpoint', file: 'x.py', line: 5 }, {}, deps(null, snap));
  assert.match(out, /saved; it applies when a debug session starts/);
  assert.deepEqual(snap.debug.breakpoints.map((b) => b.line).sort(), [1, 5]);
  assert.match(await ad.runDebug({ action: 'list_breakpoints' }, {}, deps(null, snap)), /x\.py:1[\s\S]*x\.py:5/);
  assert.match(await ad.runDebug({ action: 'step_over' }, {}, deps(null, snap)), /No debug session is running/);
  assert.match(await ad.runDebug({ action: 'status' }, {}, deps(null, snap)), /No debug session/);
});

test('IdeDebug: step waits for the next pause and reports the new location', async () => {
  const s = fakeSession();
  const out = await ad.runDebug({ action: 'step_over', wait_ms: 2000 }, { cwd: '/proj' }, deps(s));
  assert.equal(s.calls[0][0], 'next');
  assert.match(out, /step_over: done\.\nPaused on step at src\/a\.js:4/);
  assert.match(out, /0\. main — src\/a\.js:4 \[frameId 8\]/);
});

test('IdeDebug: step on a running program is refused; a session that ends is reported', async () => {
  const s = fakeSession({ lastPaused: null });
  assert.match(await ad.runDebug({ action: 'step_into' }, {}, deps(s)), /not paused/);
  const s2 = fakeSession();
  s2.command = async () => { s2.ended = true; return { ok: true }; };
  assert.match(await ad.runDebug({ action: 'continue' }, {}, deps(s2)), /session ended/);
});

test('IdeDebug: evaluate, stack and variables read the live session', async () => {
  const s = fakeSession();
  assert.equal(await ad.runDebug({ action: 'evaluate', expression: '6*7' }, {}, deps(s)), '6*7 = 42 (number)');
  assert.match(await ad.runDebug({ action: 'evaluate' }, {}, deps(s)), /Give "expression"/);
  const st = await ad.runDebug({ action: 'stack' }, { cwd: '/proj' }, deps(s));
  assert.match(st, /0\. main — src\/a\.js:3 \[frameId 7\]\n1\. run — src\/b\.js:10 \[frameId 6\]/);
  const v = await ad.runDebug({ action: 'variables' }, { cwd: '/proj' }, deps(s));
  assert.match(v, /\[Local\]\n- x = 1 \(number\)\n- obj = \{…\} \(Object\) \[variablesReference 12\]/);
  assert.match(v, /\[Global\] \(expensive, not loaded\)/);
  const child = await ad.runDebug({ action: 'variables', variablesReference: 12 }, {}, deps(s));
  assert.equal(child, '- a = "hi" (string)');
  assert.match(await ad.runDebug({ action: 'jump' }, {}, deps(s)), /Unknown action/);
});

test('IdeDebug permissions: read actions pass acceptEdits, control actions ask; IdeProcesses is read-only', () => {
  const p = { allow: [], deny: [], ask: [] };
  assert.equal(perms.decide(p, 'IdeDebug', { action: 'stack' }, { mode: 'acceptEdits' }).decision, 'allow');
  assert.equal(perms.decide(p, 'IdeDebug', { action: 'evaluate', expression: 'x' }, { mode: 'acceptEdits' }).decision, 'ask');
  assert.equal(perms.decide(p, 'IdeDebug', { action: 'step_over' }, { mode: 'manual' }).decision, 'ask');
  assert.equal(perms.decide(p, 'IdeProcesses', {}, { mode: 'acceptEdits' }).decision, 'allow');
  assert.equal(perms.decide({ allow: [], deny: ['IdeDebug'], ask: [] }, 'IdeDebug', { action: 'status' }, { mode: 'auto' }).decision, 'deny');
  assert.equal(ad.isReadOnlyAction('variables'), true);
  assert.equal(ad.isReadOnlyAction('continue'), false);
});

test('IdeDebug and IdeProcesses are normal tool definitions with handlers, open on every plan', () => {
  const { toolDefinitions } = require('../electron/tools');
  const names = toolDefinitions.map((t) => t.name);
  assert.ok(names.includes('IdeDebug') && names.includes('IdeProcesses'));
  const dbg = toolDefinitions.find((t) => t.name === 'IdeDebug');
  assert.deepEqual(dbg.parameters.properties.action.enum, ad.ACTIONS);
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(src, /if \(name === 'IdeDebug'\)/);
  assert.match(src, /if \(name === 'IdeProcesses'\)/);
  const ent = require('../electron/entitlements');
  const free = { gate: true, tier: 'free', serverKey: false };
  assert.equal(ent.lockedTool('IdeDebug', {}, free), '');
  assert.equal(ent.lockedTool('IdeProcesses', {}, free), '');
});

test('IdeProcesses: ps parsing, process trees per terminal, helpers and the bare shell hidden', async () => {
  const ps = [
    '  100     1   0.0  2000 01:00:00 python3 -u -c import os',
    '  101   100   0.0  3000 01:00:00 /bin/zsh -i',
    '  102   101  12.5 90000    05:12 node /proj/node_modules/.bin/vite --port 5173',
    '  103   102   1.0  1000    05:11 esbuild --service=0.25.0',
    '  200     1   0.0  2000 02:00:00 /bin/zsh -i',
    '  999     1   0.0  1000 10:00:00 /usr/sbin/unrelated',
  ].join('\n');
  const rows = ad.parsePs(ps);
  assert.equal(rows.length, 6);
  assert.deepEqual(ad.descendants(rows, 100).map((r) => [r.pid, r.depth]), [[101, 0], [102, 1], [103, 2]]);
  assert.equal(ad.isBareShell('/bin/zsh -i'), true);
  assert.equal(ad.isBareShell('bash build.sh'), false);
  const out = await ad.listProcesses({}, {
    pty: { listPtys: () => [{ id: 'pty-1', pid: 100, shell: 'zsh', backend: 'python-pty' }, { id: 'pty-2', pid: 200, shell: 'zsh', backend: 'python-pty' }, { id: 'pty-3', pid: 0, shell: 'ssh', backend: 'ssh-pty' }] },
    snapshot: { get: () => ({ terminal: { tabs: [{ id: 'pty-1', title: 'dev server' }] } }) },
    readProcessTable: () => rows,
  });
  assert.match(out, /^2 processes running in 3 IDE terminals:/);
  assert.match(out, /### dev server \(zsh, terminal pty-1\)\n- pid 102: node \/proj\/node_modules\/\.bin\/vite --port 5173 \(running 05:12, 12\.5% cpu, 88 MB\)\n  - pid 103: esbuild/);
  assert.match(out, /terminal pty-2\)\nidle — no command running/);
  assert.match(out, /process id unknown \(ssh-pty terminal\)/);
  assert.doesNotMatch(out, /unrelated|python3 -u/);
  assert.equal(await ad.listProcesses({}, { pty: { listPtys: () => [] }, snapshot: { get: () => null } }), 'No IDE terminal is open.');
});

test('IdeProcesses: Windows CSV from Get-CimInstance', () => {
  const csv = '"ProcessId","ParentProcessId","WorkingSetSize","Name","CommandLine"\r\n"10","4","1048576","powershell.exe","powershell.exe -NoLogo"\r\n"11","10","2097152","node.exe","node server.js ""a,b"""\r\n';
  const rows = ad.parseWinCsv(csv);
  assert.deepEqual(rows.map((r) => [r.pid, r.ppid, r.rssKb]), [[10, 4, 1024], [11, 10, 2048]]);
  assert.equal(rows[1].command, 'node server.js "a,b"');
});

test('hunt 12 Dec 2026: shells started by Akron\'s shell integration still count as idle', () => {
  const { isBareShell } = require('../electron/ide/agent-debug');
  assert.equal(isBareShell('/bin/bash --init-file /home/me/.config/Application Support/Akron Code/shell-integration/akron.bash -i'), true);
  assert.equal(isBareShell('fish -i --init-command source "$AKRON_SHELL_INTEGRATION_SCRIPT"'), true);
  assert.equal(isBareShell('pwsh.exe -NoLogo -NoExit -EncodedCommand JABhAGsAcgBvAG4A'), true);
  assert.equal(isBareShell('/bin/bash ./deploy.sh'), false);
  assert.equal(isBareShell('bash -c npm run dev'), false);
});
