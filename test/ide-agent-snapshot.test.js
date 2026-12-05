'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The agent sees the IDE: terminal output, finished commands and the debugger reach
// the IdeState tool and the per-turn context.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const snap = require('../electron/ide/agent-snapshot');

const sample = () => ({
  cwd: '/w/app',
  terminal: {
    tabs: [{ id: 'p1', title: 'zsh #1', shell: '/bin/zsh', active: true, lines: ['$ npm test', '\x1b[31mFAIL\x1b[0m src/a.test.js', '  expected 2, got 3'] }],
    commands: [
      { tab: 'p1', command: 'ls', exitCode: 0, cwd: '/w/app', durationMs: 4, finishedAt: Date.now() - 5000, output: 'a\nb' },
      { tab: 'p1', command: 'npm test', exitCode: 1, cwd: '/w/app', durationMs: 900, finishedAt: Date.now() - 1000, output: 'FAIL src/a.test.js\n  expected 2, got 3' },
    ],
  },
  debug: {
    active: true, paused: true, adapter: 'node', configName: 'Launch app', reason: 'breakpoint',
    file: '/w/app/src/a.js', line: 12,
    callStack: [{ name: 'add', file: '/w/app/src/a.js', line: 12 }, { name: 'main', file: '/w/app/src/index.js', line: 3 }],
    variables: [{ scope: 'Local', name: 'x', value: '2', type: 'number' }],
    watches: [{ expression: 'x + 1', value: '3' }],
    breakpoints: [{ file: '/w/app/src/a.js', line: 12 }],
    console: [{ category: 'stdout', text: 'starting' }],
  },
});

test('IdeState shows terminal tabs, ANSI-free output, commands and the failed command output', () => {
  snap.set(sample());
  const t = snap.format(undefined, { section: 'terminal' });
  assert.match(t, /IDE workspace: \/w\/app/);
  assert.match(t, /### zsh #1 \(active\)/);
  assert.match(t, /FAIL src\/a\.test\.js/);
  assert.doesNotMatch(t, /\x1b\[/, 'ANSI colour codes are stripped');
  assert.match(t, /`npm test` — FAILED \(exit 1\)/);
  assert.match(t, /`ls` — ok \(exit 0\)/);
  assert.match(t, /Output of the last failed command/);
  assert.doesNotMatch(t, /## Debugger/, 'section=terminal leaves the debugger out');
});

test('IdeState shows the paused debugger with relative paths, stack, variables, watches and breakpoints', () => {
  snap.set(sample());
  const d = snap.format(undefined, { section: 'debug' });
  assert.match(d, /PAUSED on breakpoint/);
  assert.match(d, /Paused at src\/a\.js:12/);
  assert.match(d, /0\. add — src\/a\.js:12/);
  assert.match(d, /\[Local\] x = 2 \(number\)/);
  assert.match(d, /x \+ 1 = 3/);
  assert.match(d, /Breakpoints: src\/a\.js:12/);
  assert.match(d, /starting/);
});

test('brief per-turn context names a fresh failure and a paused debugger, and nothing when idle', () => {
  snap.set(sample());
  const b = snap.briefContext();
  assert.match(b, /<terminal_failure command="npm test" exit="1">/);
  assert.match(b, /<debugger paused_at="src\/a\.js:12" reason="breakpoint">/);
  const idle = sample();
  idle.terminal.commands = idle.terminal.commands.slice(0, 1);
  idle.debug.active = false; idle.debug.paused = false;
  snap.set(idle);
  assert.strictEqual(snap.briefContext(), '');
});

test('no IDE open: a plain explanation instead of an empty answer; input is bounded', () => {
  snap.clear();
  assert.match(snap.format(), /The IDE is not open/);
  const huge = sample();
  huge.terminal.tabs[0].lines = Array.from({ length: 5000 }, (_, i) => 'line ' + i);
  snap.set(huge);
  assert.ok(snap.get().terminal.tabs[0].lines.length <= 200);
  assert.ok(snap.format(undefined, { lines: 9999 }).length < 40000);
  snap.clear();
});

test('IdeState is a registered, read-only core tool wired to the IDE snapshot', () => {
  const tools = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(tools, /name: 'IdeState'/);
  assert.match(tools, /if \(name === 'IdeState'\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'permissions.js'), 'utf8'), /'IdeState'\]\)/);
  assert.match(require('./helpers/split-src').readSplit('electron/llm.js'), /'KillShell', 'IdeState'/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8'), /ideAgentSnapshot:/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'electron', 'ide', 'ipc.js'), 'utf8'), /'ide:agentSnapshot'/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'ide', 'IdeWorkbench.jsx'), 'utf8'), /snapshotRef=\{termSnapRef\}/);
});

test('terminal file links: errors, stack frames and tracebacks are clickable; URLs and versions are not', async () => {
  const { findFileLinks, resolveTerminalPath } = await import('../src/ide/terminalFileLinks.js');
  const at = (s) => findFileLinks(s).map((l) => [l.path, l.line, l.col]);
  assert.deepStrictEqual(at('src/app.ts:12:5 - error TS2322'), [['src/app.ts', 12, 5]]);
  assert.deepStrictEqual(at('    at add (/w/app/src/a.js:12:7)'), [['/w/app/src/a.js', 12, 7]]);
  assert.deepStrictEqual(at('  File "main.py", line 7, in <module>'), [['main.py', 7, 1]]);
  assert.deepStrictEqual(at('lib/x.py(3,1): warning'), [['lib/x.py', 3, 1]]);
  assert.deepStrictEqual(at('Node.js v20.1.0 and version 1.2.3'), []);
  assert.ok(!at('see https://github.com/a/b.js:3').some(([p]) => /github/.test(p)));
  assert.strictEqual(resolveTerminalPath('./src/a.js', '/w/app'), '/w/app/src/a.js');
  assert.strictEqual(resolveTerminalPath('../b/c.js', '/w/app'), '/w/b/c.js');
  assert.strictEqual(resolveTerminalPath('/x/y.js', '/w'), '/x/y.js');
});

test('js-debug one-click install picks the DAP tarball and requires GitHub\'s SHA-256', () => {
  const { pickJsDebugAsset } = require('../electron/ide/dap-install');
  const rel = { tag_name: 'v1.140.1', assets: [
    { name: 'js-debug-v1.140.1.tar.gz', browser_download_url: 'x', size: 1 },
    { name: 'js-debug-dap-v1.140.1.tar.gz', browser_download_url: 'https://github.com/microsoft/vscode-js-debug/releases/download/v1.140.1/js-debug-dap-v1.140.1.tar.gz', size: 10, digest: 'sha256:' + 'a'.repeat(64) },
  ] };
  const a = pickJsDebugAsset(rel);
  assert.strictEqual(a.name, 'js-debug-dap-v1.140.1.tar.gz');
  assert.strictEqual(a.sha256, 'a'.repeat(64));
  assert.strictEqual(a.version, '1.140.1');
  assert.strictEqual(pickJsDebugAsset({ assets: [] }), null);
  rel.assets[1].digest = '';
  assert.strictEqual(pickJsDebugAsset(rel).sha256, '', 'no digest -> installer refuses');
});

test('js-debug install refuses a download whose checksum does not match', async () => {
  const { installJsDebug } = require('../electron/ide/dap-install');
  const body = Buffer.from('not the real tarball');
  const fetchImpl = async (url) => (url.includes('api.github.com')
    ? { ok: true, json: async () => ({ tag_name: 'v1.0.0', assets: [{ name: 'js-debug-dap-v1.0.0.tar.gz', browser_download_url: 'https://example.invalid/t.tgz', size: body.length, digest: 'sha256:' + '0'.repeat(64) }] }) }
    : { ok: true, arrayBuffer: async () => body });
  const r = await installJsDebug({ fetchImpl });
  assert.strictEqual(r.ok, false);
  assert.match(r.error, /checksum/);
});

test('legacy Node debugger stops at a breakpoint in a folder whose path has a space (~/Akron Bot)', { timeout: 30000 }, async () => {
  const os = require('os');
  const dbg = require('../electron/ide/debugger');
  if (!dbg.resolveNodeForDebug()) return; // no node binary on this machine
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'Akron Bot '));
  const file = path.join(dir, 'dbg.js');
  fs.writeFileSync(file, 'function add(a, b) {\n  const total = a + b;\n  return total;\n}\nconsole.log(add(40, 2));\n');
  const events = [];
  let paused;
  const gotPause = new Promise((resolve) => { paused = resolve; });
  const r = await dbg.startDebug({ cwd: dir, filePath: file, breakpoints: [{ file, line: 2 }], onEvent: (e) => { events.push(e.type); if (e.type === 'paused') paused(e); if (e.type === 'terminated') paused(null); } });
  assert.ok(r.ok, r.error);
  const evt = await Promise.race([gotPause, new Promise((res) => setTimeout(() => res('timeout'), 20000))]);
  try { dbg.stopAllDebuggers(); } catch (_) {}
  fs.rmSync(dir, { recursive: true, force: true });
  assert.ok(evt && evt !== 'timeout', 'paused at the breakpoint instead of running to the end (events: ' + events.join(',') + ')');
  assert.strictEqual(evt.line || evt.pausedLine || (evt.callStack && evt.callStack[0] && evt.callStack[0].line), 2);
});

test('crash-proof replies: a cut-off reply comes back as an interrupted message with what was written', () => {
  const esbuild = require('esbuild');
  const load = (rel, stubs) => {
    const raw = fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');
    const code = esbuild.transformSync(raw, { loader: 'jsx', format: 'cjs' }).code;
    const mod = { exports: {} };
    const req = (s) => (stubs[s] !== undefined ? stubs[s] : Object.entries(stubs).find(([k]) => s.endsWith(k))?.[1] ?? require(s));
    new Function('require', 'module', 'exports', code)(req, mod, mod.exports);
    return mod.exports;
  };
  const react = { useEffect: () => {}, useRef: (v) => ({ current: v }), useCallback: (f) => f, useState: (i) => [i, () => {}], useMemo: (f) => f() };
  const runs = load('src/hooks/useSessionRuns.js', { react, 'appHelpers.jsx': { uid: () => 'id1' } });
  const res = load('src/hooks/useAppResilience.js', { react, 'appHelpers.jsx': { saveConvsJSON: () => ({ ok: true }) }, 'useCrossWindowConvSync.js': { useCrossWindowConvSync: () => {} }, 'convStore.js': { convSignature: () => '', changedConvs: () => [] } });

  const run = { active: true, runId: 'r1', startedAt: 1, live: { content: 'Half of the answer', model: 'm', tools: [{ id: 't', name: 'Bash', status: 'running', result: 'x'.repeat(5000) }] } };
  const snap = res.snapshotRun(run, 'w1');
  assert.strictEqual(snap.runId, 'r1');
  assert.ok(snap.live.tools[0].result.length <= 2000, 'big tool output is trimmed');
  assert.strictEqual(res.snapshotRun({ ...run, live: { content: '', tools: [] } }), null, 'nothing written yet: nothing to keep');

  const convs = [{ id: 'c1', messages: [{ role: 'user', content: 'q' }] }];
  const out = res.interruptedReplies({ c1: snap }, new Set(), convs, runs.buildCommittedAssistantMessage);
  assert.strictEqual(out.length, 1);
  assert.match(out[0].msg.content, /Half of the answer/);
  assert.match(out[0].msg.content, /Interrupted:.*closed or restarted/s);
  assert.strictEqual(out[0].msg.segments, undefined, 'renders from content, so the text written so far shows');
  assert.strictEqual(out[0].msg.interrupted, true);
  assert.strictEqual(out[0].msg.tools[0].status, 'error', 'a step that never finished is not a spinner forever');
  assert.strictEqual(res.interruptedReplies({ c1: snap }, new Set(['r1']), convs, runs.buildCommittedAssistantMessage).length, 0, 'a run the main process still runs is re-attached, not recovered');
  const done = [{ id: 'c1', messages: [...convs[0].messages, out[0].msg] }];
  assert.strictEqual(res.interruptedReplies({ c1: snap }, new Set(), done, runs.buildCommittedAssistantMessage).length, 0, 'recovered once only');
});

test('crash-proof replies: snapshots live in a file the main process writes; each window owns its entries', () => {
  const os = require('os');
  const prev = process.env.AUTOBOT_HOME;
  process.env.AUTOBOT_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-live-'));
  const lr = require('../electron/live-runs');
  lr._reset();
  lr.put('w1', { c1: { runId: 'r1', live: { content: 'a' } } });
  lr.put('w2', { c2: { runId: 'r2', live: { content: 'b' } } });
  assert.deepStrictEqual(Object.keys(lr.list()).sort(), ['c1', 'c2']);
  lr._reset(); // a new process reads the file
  assert.strictEqual(lr.list().c1.runId, 'r1');
  lr.put('w1', {}); // window 1's reply finished
  assert.deepStrictEqual(Object.keys(lr.list()), ['c2']);
  lr.drop([{ convId: 'c2', runId: 'other' }]);
  assert.ok(lr.list().c2, 'a different run id is not dropped');
  lr.drop([{ convId: 'c2', runId: 'r2' }]);
  assert.ok(!fs.existsSync(lr.file()), 'empty -> file removed');
  fs.rmSync(process.env.AUTOBOT_HOME, { recursive: true, force: true });
  if (prev === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prev;
});

test('a chat the database has but local storage lost is restored only if newer than every local chat', () => {
  const esbuild = require('esbuild');
  const raw = fs.readFileSync(path.join(__dirname, '..', 'src/hooks/useAppResilience.js'), 'utf8');
  const code = esbuild.transformSync(raw, { loader: 'jsx', format: 'cjs' }).code;
  const mod = { exports: {} };
  const react = { useEffect: () => {}, useRef: (v) => ({ current: v }) };
  const req = (s) => (s === 'react' ? react : s.endsWith('appHelpers.jsx') ? { saveConvsJSON: () => ({ ok: true }) } : s.endsWith('useCrossWindowConvSync.js') ? { useCrossWindowConvSync: () => {} } : s.endsWith('convStore.js') ? { convSignature: () => '', changedConvs: () => [] } : require(s));
  new Function('require', 'module', 'exports', code)(req, mod, mod.exports);
  const now = 10 * 86400000;
  const local = [{ id: 'a', createdAt: now - 3600000 }];
  const rows = [
    { id: 'a', created_at: now - 3600000 },
    { id: 'lost', created_at: now - 60000 },          // newer than every local chat: restored
    { id: 'deleted-long-ago', created_at: now - 7200000 }, // older than the newest local chat: stays gone
    { id: 'archived', created_at: now - 1000, archived: 1 },
  ];
  assert.deepStrictEqual(mod.exports.chatsToRestore(rows, local, now).map((r) => r.id), ['lost']);
});

test('verified completion reports only problems in the files this turn changed', () => {
  const vg = require('../electron/verify-gate');
  const cwd = '/w/app';
  const res = { ok: false, checks: [
    { name: 'tsc --noEmit', ok: false, output: "src/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\nsrc/old.ts(9,1): error TS1005: ';' expected." },
    { name: 'syntax-scan', ok: false, output: '/w/app/src/b.py:\n  File "/w/app/src/b.py", line 2\n    def x(:\nSyntaxError: invalid syntax' },
    { name: 'npm run lint', ok: true, output: '' },
  ] };
  const p = vg.problemsInChangedFiles(res, ['/w/app/src/a.ts', '/w/app/src/b.py'], cwd);
  assert.match(p, /\[tsc --noEmit\]\nsrc\/a\.ts\(3,7\): error TS2322/);
  assert.doesNotMatch(p, /old\.ts/, 'a pre-existing error in a file this turn did not touch is left out');
  assert.match(p, /\[syntax-scan\]/);
  assert.match(p, /SyntaxError|def x/);
  assert.strictEqual(vg.problemsInChangedFiles({ ok: true, checks: [] }, ['/w/app/src/a.ts'], cwd), '');
  assert.strictEqual(vg.problemsInChangedFiles(res, ['/w/app/src/c.ts'], cwd), '', 'nothing about the changed files -> no nudge');
  assert.ok(vg.isCodeFile('x.tsx') && !vg.isCodeFile('notes.md'));
});

test('Computer Use focus guard: a click inside the target app\'s window is detected even when another app is on top', () => {
  const { pointInAppWindow } = require('../electron/computer');
  const wins = [
    { app: 'Claude', x: 0, y: 0, width: 1000, height: 800 },     // on top, covering
    { app: 'Calculator', x: 100, y: 200, width: 230, height: 400 },
  ];
  assert.strictEqual(pointInAppWindow(wins, 'Calculator', 177, 309), true);
  assert.strictEqual(pointInAppWindow(wins, 'Calculator', 900, 700), false, 'a click elsewhere is left alone');
  assert.strictEqual(pointInAppWindow(wins, 'calculator', 120, 590), true, 'app names compare case-insensitively');
  assert.strictEqual(pointInAppWindow([], 'Calculator', 1, 1), false);
});

test('lsappinfo app names parse in both output formats', () => {
  const { parseLsappinfoName } = require('../electron/computer');
  assert.strictEqual(parseLsappinfoName('"TextEdit" ASN:0x0-0x953953: (in front) \n    bundleID=[ NULL ]'), 'TextEdit');
  assert.strictEqual(parseLsappinfoName('"LSDisplayName"="Calculator"'), 'Calculator');
  assert.strictEqual(parseLsappinfoName(''), '');
});

test('ax_click picks the exact control name before partial matches', () => {
  const { pickAxMatch } = require('../electron/computer');
  const items = [
    { role: 'AXButton', title: 'AllClear', x: 0, y: 0, width: 40, height: 40, centerX: 20, centerY: 20 },
    { role: 'AXButton', title: 'Clear', x: 50, y: 0, width: 40, height: 40, centerX: 70, centerY: 20 },
    { role: 'AXButton', title: 'Hidden', x: 0, y: 0, width: 0, height: 0 },
  ];
  assert.strictEqual(pickAxMatch(items, 'clear').title, 'Clear', 'exact name wins over "AllClear"');
  assert.strictEqual(pickAxMatch(items, 'all').title, 'AllClear');
  assert.strictEqual(pickAxMatch(items, 'hidden'), null, 'zero-size elements are never clicked');
  assert.strictEqual(pickAxMatch(items, 'clear', 5), null);
});
