'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
/**
 * Cursor subscription provider: everything that can be checked without a
 * signed-in Cursor account. The CLI itself is never launched for real here
 * (no login, no network): its output is replayed from what `cursor-agent`
 * 2026.11.22-e9042b2 prints.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { execFileSync } = require('node:child_process');

const SCRATCH_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cursor-'));
process.env.AUTOBOT_HOME = SCRATCH_HOME;

const cursorCli = require('../electron/cursor-cli');
const runtimesMod = require('../electron/runtimes');
const cliRunner = require('../electron/cli-runner');
const po = require('../electron/provider-oauth');
const accountHealth = require('../electron/account-health');
const gate = require('../electron/provider-gate');
const taskRouter = require('../electron/task-router');

const VERSION = '2026.11.22-e9042b2';
const INSTALLER = [
  '#!/usr/bin/env bash',
  `TEMP_EXTRACT_DIR="$HOME/.local/share/cursor-agent/versions/.tmp-${VERSION}-$(date +%s)"`,
  `DOWNLOAD_URL="https://downloads.cursor.com/lab/${VERSION}/\${OS}/\${ARCH}/agent-cli-package.tar.gz"`,
].join('\n');
const INSTALLER_WIN = `$downloadUrl = 'https://downloads.cursor.com/lab/${VERSION}/'\n$version = '${VERSION}'\n`;

test.after(() => { try { fs.rmSync(SCRATCH_HOME, { recursive: true, force: true }); } catch (_) {} });

// ---------------------------------------------------------------- runtime

test('cursor-agent descriptor: on demand, never vendored, binary name', () => {
  const d = runtimesMod.DESCRIPTORS.find((x) => x.id === 'cursor-agent');
  assert.ok(d, 'descriptor exists');
  assert.equal(d.bin, 'cursor-agent');
  assert.equal(d.vendor, 'Cursor');
  assert.equal(d.onDemand, true);
  assert.deepEqual(d.versionArgs, ['--version']);
  assert.equal(d.binPath('/x', 'darwin'), path.join('/x', 'bin', 'cursor-agent'));
  assert.equal(d.binPath('/x', 'win32'), path.join('/x', 'bin', 'cursor-agent.cmd'));
  assert.ok(runtimesMod.ALLOWED_HOSTS.has('cursor.com') && runtimesMod.ALLOWED_HOSTS.has('downloads.cursor.com'));
});

test('version discovery reads the official installer script', () => {
  assert.equal(cursorCli.parseInstallerVersion(INSTALLER), VERSION);
  assert.equal(cursorCli.parseInstallerVersion(INSTALLER_WIN), VERSION);
  assert.equal(cursorCli.parseInstallerVersion('<html>maintenance</html>'), '');
  assert.equal(cursorCli.installerUrl('darwin'), 'https://cursor.com/install');
  assert.equal(cursorCli.installerUrl('win32'), 'https://cursor.com/install?win32=true');
  assert.equal(runtimesMod.parseVersion(VERSION + '\n'), VERSION, 'the --version banner parses as a version');
});

test('package URL per OS / arch, with the sha256 sidecar', () => {
  const cases = [
    ['darwin', 'arm64', 'darwin/arm64/agent-cli-package.tar.gz', 'tgz'],
    ['darwin', 'x64', 'darwin/x64/agent-cli-package.tar.gz', 'tgz'],
    ['linux', 'x64', 'linux/x64/agent-cli-package.tar.gz', 'tgz'],
    ['linux', 'arm64', 'linux/arm64/agent-cli-package.tar.gz', 'tgz'],
    ['win32', 'x64', 'windows/x64/agent-cli-package.zip', 'zip'],
    ['win32', 'arm64', 'windows/arm64/agent-cli-package.zip', 'zip'],
  ];
  for (const [platform, arch, tail, kind] of cases) {
    const u = cursorCli.packageUrls(VERSION, platform, arch);
    assert.equal(u.url, `https://downloads.cursor.com/lab/${VERSION}/${tail}`);
    assert.equal(u.sha256Url, u.url + '.sha256');
    assert.equal(u.sha256AssetName, path.posix.basename(tail));
    assert.equal(u.kind, kind);
  }
  assert.throws(() => cursorCli.packageUrls(VERSION, 'aix', 'ppc64'), /unsupported platform/);
  assert.throws(() => cursorCli.packageUrls('../../etc', 'darwin', 'arm64'), /invalid version/);
});

test('descriptor meta() builds the download from the installer for each OS', async () => {
  const d = runtimesMod.DESCRIPTORS.find((x) => x.id === 'cursor-agent');
  const asked = [];
  const ctxFor = (platform, arch) => ({
    platform,
    arch,
    text: async (url) => { asked.push(url); return platform === 'win32' ? INSTALLER_WIN : INSTALLER; },
  });
  const mac = await d.meta(ctxFor('darwin', 'arm64'));
  assert.equal(mac.version, VERSION);
  assert.equal(mac.kind, 'tgz');
  assert.match(mac.url, /\/lab\/2026\.11\.22-e9042b2\/darwin\/arm64\/agent-cli-package\.tar\.gz$/);
  assert.equal(mac.sha256AssetName, 'agent-cli-package.tar.gz');
  const win = await d.meta(ctxFor('win32', 'x64'));
  assert.equal(win.kind, 'zip');
  assert.match(win.url, /windows\/x64\/agent-cli-package\.zip$/);
  assert.deepEqual(asked, ['https://cursor.com/install', 'https://cursor.com/install?win32=true']);
  for (const u of [mac.url, mac.sha256Url, win.url]) runtimesMod.assertHttps(u);
  await assert.rejects(d.meta({ platform: 'linux', arch: 'x64', text: async () => 'nothing here' }), /names no version/);
});

test('stage(): POSIX keeps the tree and links bin/cursor-agent; Windows writes a shim', async () => {
  const d = runtimesMod.DESCRIPTORS.find((x) => x.id === 'cursor-agent');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cursor-stage-'));
  try {
    // POSIX: one top folder holding the launcher + its node bundle.
    const pkg = path.join(tmp, 'unpacked', 'top');
    fs.mkdirSync(pkg, { recursive: true });
    fs.writeFileSync(path.join(pkg, 'cursor-agent'), '#!/bin/sh\necho ' + VERSION + '\n', { mode: 0o755 });
    fs.writeFileSync(path.join(pkg, 'index.js'), '// bundle\n');
    const dest = path.join(tmp, 'stage');
    await d.stage(pkg, dest, { platform: 'linux', arch: 'x64' });
    const bin = d.binPath(dest, 'linux');
    assert.equal(fs.lstatSync(bin).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(bin), path.join('..', 'pkg', 'cursor-agent'));
    assert.equal(fs.existsSync(path.join(dest, 'pkg', 'index.js')), true, 'the whole package moved in');
    if (process.platform !== 'win32') {
      assert.equal(execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim(), VERSION);
    }

    // Windows zip: `dist-package/` with node.exe + index.js.
    const zipRoot = path.join(tmp, 'unpacked-win');
    fs.mkdirSync(path.join(zipRoot, 'dist-package'), { recursive: true });
    fs.writeFileSync(path.join(zipRoot, 'dist-package', 'node.exe'), 'MZ');
    fs.writeFileSync(path.join(zipRoot, 'dist-package', 'index.js'), '// bundle\n');
    const destWin = path.join(tmp, 'stage-win');
    await d.stage(zipRoot, destWin, { platform: 'win32', arch: 'x64' });
    const shim = fs.readFileSync(path.join(destWin, 'bin', 'cursor-agent.cmd'), 'utf8');
    assert.equal(shim, '@echo off\r\n"%~dp0..\\pkg\\node.exe" "%~dp0..\\pkg\\index.js" %*\r\n');

    // A package that is not Cursor's is refused.
    const bogus = path.join(tmp, 'bogus');
    fs.mkdirSync(bogus);
    await assert.rejects(d.stage(bogus, path.join(tmp, 'stage-bogus'), { platform: 'darwin', arch: 'arm64' }), /does not contain/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('updateAll() never downloads Cursor Agent for a user who does not use it', async () => {
  const userDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cursor-rt-'));
  const savedPath = process.env.PATH;
  process.env.PATH = '';
  const fetched = [];
  try {
    const rt = runtimesMod.createRuntimes({
      userDir,
      bundledDir: '',
      fetchImpl: async (url) => { fetched.push(String(url)); return { ok: false, status: 503, headers: new Map() }; },
    });
    const res = await rt.updateAll();
    assert.ok(!res.results.some((r) => r.id === 'cursor-agent'), 'cursor-agent not attempted');
    assert.ok(!fetched.some((u) => /downloads\.cursor\.com/.test(u)), 'no Cursor package download');
    const row = (res.runtimes || []).find((r) => r.id === 'cursor-agent');
    assert.ok(row && row.source === 'missing');
  } finally {
    process.env.PATH = savedPath;
    fs.rmSync(userDir, { recursive: true, force: true });
  }
});

test('vendor-runtimes skips cursor-agent (never bundled)', () => {
  const out = execFileSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'vendor-runtimes.js'), '--id', 'cursor-agent'], { encoding: 'utf8' });
  assert.match(out, /cursor-agent\s+— not vendored \(installed on demand by the app\)/);
});

// ---------------------------------------------------------------- turns

test('buildArgs: headless stream-json, workspace, trust, model, permissions', () => {
  const a = cursorCli.buildArgs({ prompt: 'fix it', model: 'cursor-gpt-5', cwd: '/w', permissions: 'auto' });
  // Plan item 29: Auto is Cursor's own Auto-review (hand test 3 Dec: headless, no hang, an injected credential upload refused).
  assert.deepEqual(a, ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--trust', '--workspace', '/w', '--model', 'gpt-5', '--auto-review', '--', 'fix it']);
  assert.ok(cursorCli.buildArgs({ prompt: 'x', permissions: 'bypass' }).includes('--force'));
  const offAuto = cursorCli.buildArgs({ prompt: 'x', permissions: 'auto', autoReview: false });
  assert.ok(offAuto.includes('--force') && !offAuto.includes('--auto-review'), 'Auto-Review switched off in Akron: Auto runs everything, as before');
  assert.ok(!cursorCli.buildArgs({ prompt: 'x', permissions: 'bypass' }).includes('--auto-review'));
  const plan = cursorCli.buildArgs({ prompt: 'x', permissions: 'plan' });
  assert.ok(plan.join(' ').includes('--mode plan') && !plan.includes('--force'));
  const ask = cursorCli.buildArgs({ prompt: 'x', permissions: 'ask' });
  assert.ok(!ask.includes('--force') && !ask.includes('--mode'));
  assert.ok(!cursorCli.buildArgs({ prompt: 'x', model: 'cursor-auto', omitModel: true }).includes('--model'));
  assert.equal(cursorCli.buildArgs({ prompt: 'x', model: 'cursor-auto' })[cursorCli.buildArgs({ prompt: 'x', model: 'cursor-auto' }).indexOf('--model') + 1], 'auto');
  const sys = cursorCli.buildArgs({ prompt: '-starts with a dash', systemPrompt: 'Be brief.' });
  assert.deepEqual(sys.slice(-2), ['--', 'Be brief.\n\n-starts with a dash']);
  assert.ok(cursorCli.buildArgs({ prompt: 'x', resume: 'abc-123' }).join(' ').includes('--resume abc-123'));
  assert.ok(!cursorCli.buildArgs({ prompt: 'x', resume: '$(rm -rf /)' }).includes('--resume'));

  // Through the shared runner entry points.
  const prov = { oauthProvider: 'cursor:cli', cliMode: true, transport: 'cli', model: 'cursor-composer-2.5' };
  assert.equal(cliRunner.providerKind(prov), 'cursor');
  assert.equal(cliRunner.providerKind({ cliId: 'cursor-agent' }), 'cursor');
  assert.equal(cliRunner.isCliProvider(prov), true);
  const viaRunner = cliRunner.buildCliInvocation('cursor', prov, 'hi', '', { cwd: '/repo', permissions: 'plan' });
  assert.deepEqual(viaRunner, ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--trust', '--workspace', '/repo', '--model', 'composer-2.5', '--mode', 'plan', '--', 'hi']);
});

function newState() {
  return { model: '', streamedText: '', finalText: '', resultText: '', usage: {}, seenToolIds: new Set(), seenAssistantIds: new Set(), cliError: '', rateLimitError: '' };
}

test('parseEvent: deltas, duplicate segment flush, tool calls, thinking, result', () => {
  const st = newState();
  const events = [];
  const deltas = [];
  const emit = (e) => events.push(e);
  const onDelta = (t, thinking) => deltas.push([t, !!thinking]);
  const feed = (o) => cursorCli.parseEvent(o, st, emit, onDelta);
  assert.equal(feed({ type: 'system', subtype: 'init', model: 'Claude 4.5 Sonnet', session_id: 's1', cwd: '/w' }), true);
  assert.equal(st.model, 'Claude 4.5 Sonnet');
  assert.equal(st.sessionId, 's1');
  feed({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] } });
  feed({ type: 'thinking', subtype: 'delta', text: 'pondering', timestamp_ms: 1 });
  feed({ type: 'thinking', subtype: 'completed', timestamp_ms: 2 });
  feed({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Let me ' }] }, timestamp_ms: 3 });
  feed({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'look.' }] }, timestamp_ms: 4 });
  // The CLI re-sends the finished segment before a tool call: dropped.
  feed({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Let me look.' }] }, model_call_id: 'm1', timestamp_ms: 5 });
  feed({ type: 'tool_call', subtype: 'started', call_id: 'c1', tool_call: { writeToolCall: { args: { path: 'a.txt', fileText: 'x' } } } });
  feed({ type: 'tool_call', subtype: 'completed', call_id: 'c1', tool_call: { writeToolCall: { args: { path: 'a.txt' }, result: { success: { linesCreated: 1 } } } } });
  feed({ type: 'tool_call', subtype: 'started', call_id: 'c2', tool_call: { shellToolCall: { args: { command: 'false' } } } });
  feed({ type: 'tool_call', subtype: 'completed', call_id: 'c2', tool_call: { shellToolCall: { args: { command: 'false' }, result: { failure: { stderr: 'boom', exitCode: 1 } } } } });
  feed({ type: 'tool_call', subtype: 'started', call_id: 'c3', tool_call: { tool: { case: 'readToolCall', value: { args: { path: 'b.js' } } } } });
  feed({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }, timestamp_ms: 6 });
  // End-of-turn flush of the last segment (no timestamp): dropped.
  feed({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } });
  assert.equal(st.turnComplete, undefined);
  feed({ type: 'result', subtype: 'success', is_error: false, result: 'Let me look.Done.', duration_ms: 1200, session_id: 's1', usage: { inputTokens: 10, outputTokens: 5 } });
  assert.equal(feed({ type: 'something_new', x: 1 }), false, 'unknown types are left to other parsers');

  assert.equal(st.turnComplete, true);
  assert.equal(st.cliError, '');
  assert.equal(st.streamedText, 'Let me look.\n\nDone.');
  assert.deepEqual(st.usage, { input_tokens: 10, output_tokens: 5, total_tokens: 15 });
  assert.deepEqual(deltas, [['pondering', true], ['Let me ', false], ['look.', false], ['\n\nDone.', false]]);
  const types = events.map((e) => e.type);
  assert.deepEqual(types, ['thinking', 'text', 'text', 'file_edit', 'tool_use', 'tool', 'toolResult', 'tool_use', 'tool', 'toolResult', 'tool_use', 'tool', 'text']);
  assert.deepEqual(events[3], { type: 'file_edit', path: 'a.txt', tool: 'Write' });
  assert.equal(events[4].name, 'Write');
  assert.equal(events[4].args.file_path, 'a.txt');
  assert.equal(events[7].name, 'Bash');
  assert.equal(events[9].isError, true);
  assert.equal(events[9].result, 'boom');
  assert.equal(events[10].name, 'Read', 'protobuf { tool: { case } } shape is understood');
});

test('parseEvent: without partial output the segment message is the text; errors', () => {
  const st = newState();
  const out = [];
  cursorCli.parseEvent({ type: 'assistant', message: { content: [{ type: 'text', text: 'Whole answer' }] } }, st, (e) => out.push(e), () => {});
  assert.equal(st.streamedText, 'Whole answer');
  const st2 = newState();
  cursorCli.parseEvent({ type: 'result', subtype: 'error', is_error: true, result: 'You have hit your usage limit' }, st2, () => {}, () => {});
  assert.match(st2.cliError, /usage limit/);
  assert.notEqual(st2.turnComplete, true);
  const st3 = newState();
  cursorCli.parseEvent({ type: 'result', subtype: 'success', result: 'only in result' }, st3, () => {}, (t) => out.push(t));
  assert.equal(st3.resultText, 'only in result');
  assert.ok(out.includes('only in result'), 'result text is shown when nothing streamed');
});

function fakeChild(lines, { code = 0, stderr = '' } = {}) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdout.resume = () => {};
  child.kill = () => { child.killed = true; };
  setImmediate(() => {
    for (const l of lines) child.stdout.emit('data', Buffer.from(l + '\n'));
    if (stderr) child.stderr.emit('data', Buffer.from(stderr));
    setImmediate(() => child.emit('close', code));
  });
  return child;
}

test('runCliTurn: a Cursor turn streams text + tools, survives garbage lines, ends on result', async () => {
  let spawned = null;
  const events = [];
  let text = '';
  const res = await cliRunner.runCliTurn({
    provider: { oauthProvider: 'cursor:cli', cliMode: true, transport: 'cli', model: 'cursor-auto' },
    messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'say hi' }],
    cwd: os.tmpdir(),
    permissions: 'auto',
    resolveBin: async () => '/opt/fake/cursor-agent',
    onDelta: (t, thinking) => { if (!thinking) text += t; },
    emit: (e) => events.push(e),
    spawnImpl: (bin, args, opts) => {
      spawned = { bin, args, opts };
      return fakeChild([
        JSON.stringify({ type: 'system', subtype: 'init', model: 'Auto', session_id: 's' }),
        'not json at all',
        '{"type":"assistant", broken',
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }] }, timestamp_ms: 1 }),
        JSON.stringify({ type: 'tool_call', subtype: 'started', call_id: 't', tool_call: { lsToolCall: { args: { path: '.' } } } }),
        JSON.stringify({ type: 'tool_call', subtype: 'completed', call_id: 't', tool_call: { lsToolCall: { args: { path: '.' }, result: { success: { content: 'a\nb' } } } } }),
        JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: ' there' }] }, timestamp_ms: 2 }),
        JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Hi there', session_id: 's' }),
      ]);
    },
  });
  assert.equal(spawned.bin, '/opt/fake/cursor-agent');
  assert.equal(spawned.opts.cwd, os.tmpdir());
  assert.equal(spawned.opts.env.NO_OPEN_BROWSER, '1');
  assert.deepEqual(spawned.args.slice(0, 9), ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--trust', '--workspace', os.tmpdir(), '--model', 'auto']);
  assert.ok(spawned.args.includes('--auto-review') || spawned.args.includes('--force'));
  assert.equal(spawned.args[spawned.args.length - 1], 'Be brief.\n\nsay hi');
  assert.equal(res.model, 'Auto');
  // A non-JSON line is kept as text; the bad JSON line is dropped.
  assert.match(res.content, /^not json at all/);
  assert.ok(res.content.endsWith('Hi\n\n there') && !res.content.includes('broken'));
  assert.ok(events.some((e) => e.type === 'tool_use' && e.name === 'LS'));
  assert.ok(events.some((e) => e.type === 'toolResult' && e.result === 'a\nb'));
  assert.equal(res.cliHandledTools, true);
});

test('runCliTurn: signed-out and quota errors take the existing sign-in / failover paths', async () => {
  const base = {
    provider: { oauthProvider: 'cursor:cli', cliMode: true, transport: 'cli', model: 'cursor-auto' },
    messages: [{ role: 'user', content: 'hi' }],
    cwd: os.tmpdir(),
    resolveBin: async () => '/opt/fake/cursor-agent',
  };
  await assert.rejects(
    cliRunner.runCliTurn({ ...base, spawnImpl: () => fakeChild([], { code: 1, stderr: "Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.\n" }) }),
    (e) => e.code === 'provider_needs_signin' && e.status === 401,
  );
  await assert.rejects(
    cliRunner.runCliTurn({ ...base, spawnImpl: () => fakeChild([JSON.stringify({ type: 'result', subtype: 'error', is_error: true, result: "You've hit your usage limit for this model" })], { code: 1 }) }),
    (e) => e.status === 429 && e.transient === true,
  );
});

// ---------------------------------------------------------------- auth + models

test('status parsing and not-signed-in detection', () => {
  assert.deepEqual(cursorCli.parseStatus('Not logged in\n'), { loggedIn: false, email: '' });
  assert.deepEqual(cursorCli.parseStatus('\u001b[32m✓\u001b[0m Logged in as dev@example.com\n'), { loggedIn: true, email: 'dev@example.com' });
  assert.equal(cursorCli.parseStatus('Logged in', false).loggedIn, false, 'a failed status run proves nothing');
  assert.equal(cursorCli.parseStatus('').loggedIn, false);
  assert.ok(cursorCli.isNotSignedIn("Error: Authentication required. Run 'agent login', pass --api-key/--auth-token, or set CURSOR_API_KEY/CURSOR_AUTH_TOKEN."));
  assert.ok(cursorCli.isNotSignedIn('Not logged in'));
  assert.ok(!cursorCli.isNotSignedIn('Logged in as dev@example.com'));
});

test('models: text listing, JSON, and errors', () => {
  const listing = [
    '\u001b[2mAvailable models\u001b[22m',
    '',
    '\u001b[32mauto\u001b[39m \u001b[2m- Auto\u001b[22m\u001b[2m (current, default)\u001b[22m',
    '\u001b[36mcomposer-2.5\u001b[39m \u001b[2m- Composer 2.5\u001b[22m',
    'gpt-5 - GPT-5',
    'sonnet-4.5-thinking - Claude 4.5 Sonnet (Thinking)',
    'claude-opus-4-8[context=1m] - Claude Opus 4.8',
    'gpt-5',
    '',
    'Tip: use --model <id> (or /model <id> in interactive mode) to switch.',
  ].join('\n');
  const m = cursorCli.parseModels(listing);
  assert.deepEqual(m.map((x) => x.id), ['cursor-auto', 'cursor-composer-2.5', 'cursor-gpt-5', 'cursor-sonnet-4.5-thinking', 'cursor-claude-opus-4-8[context=1m]']);
  assert.equal(m[0].label, 'Auto');
  assert.equal(m[0].recommended, true);
  assert.equal(m[0].current, true);
  assert.equal(m[1].label, 'Composer 2.5');
  assert.equal(m[3].label, 'Claude 4.5 Sonnet (Thinking)');
  assert.equal(m[3].thinking, true);
  assert.equal(cursorCli.wireModel(m[4].id), 'claude-opus-4-8[context=1m]');
  assert.deepEqual(cursorCli.parseModels("Error: Authentication required. Run 'agent login'"), []);
  assert.deepEqual(cursorCli.parseModels('No models available for this account.'), []);
  assert.deepEqual(cursorCli.parseModels('Loading\n'), []);
  assert.deepEqual(cursorCli.parseModels(JSON.stringify([{ modelId: 'gpt-5', displayName: 'GPT-5' }, 'auto'])).map((x) => [x.id, x.label]), [['cursor-gpt-5', 'GPT-5'], ['cursor-auto', 'auto']]);
});

test('probeCliModels runs `cursor-agent models` and parses it', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-cursor-bin-'));
  try {
    const bin = path.join(dir, 'cursor-agent');
    fs.writeFileSync(bin, '#!/bin/sh\n[ "$1" = models ] || exit 3\nprintf "Available models\\n\\nauto - Auto (default)\\ngpt-5 - GPT-5\\n"\n', { mode: 0o755 });
    const got = await cliRunner.probeCliModels('cursor', bin);
    assert.deepEqual(got.map((x) => x.id), ['cursor-auto', 'cursor-gpt-5']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Cursor is registered as a CLI subscription that only signs in through the CLI', () => {
  const p = po.provider('cursor');
  assert.ok(p);
  assert.equal(p.label, 'Cursor');
  assert.equal(p.kind, 'cli');
  assert.equal(p.cliId, 'cursor-agent');
  assert.equal(p.bin, 'cursor-agent');
  assert.deepEqual(p.authLoginArgs, ['login']);
  assert.deepEqual(p.authStatusArgs, ['status']);
  assert.equal(p.allowBearer, false, 'no API key path around the CLI');
  assert.ok(p.models.every((m) => m.id.startsWith('cursor-')));
  assert.equal(po.provider('cursor-agent'), p);
  const row = po.status().providers.find((x) => x.id === 'cursor');
  assert.equal(row.canCliSignIn, true);
  assert.equal(row.canPasteKey, false);
});

test('"Not logged in" marks Cursor signed out: greyed out, never auto-picked', async () => {
  const fakeBin = '/opt/fake/cursor-agent';
  const execSignedIn = async (bin, args) => ({ ok: true, code: 0, stdout: args[0] === 'status' ? 'Logged in as dev@example.com\n' : '', stderr: '' });
  const execSignedOut = async (bin, args) => ({ ok: true, code: 0, stdout: args[0] === 'status' ? 'Not logged in\n' : '', stderr: '' });
  const resolveBin = async () => fakeBin;

  const probeIn = await po.probeCliAuthStatus('cursor', { execCli: execSignedIn, resolveBin });
  assert.equal(probeIn.loggedIn, true);
  assert.equal(probeIn.account, 'dev_example.com');
  const sync1 = await po.syncCliAccounts('cursor', { execCli: execSignedIn, resolveBin });
  assert.deepEqual(sync1.imported, ['cursor:dev_example.com']);
  let row = po.status().providers.find((x) => x.id === 'cursor');
  assert.equal(row.signedIn, true);

  // Signed in → Auto may use it.
  let accounts = po.listAccounts();
  let roster = taskRouter.buildAvailableRoster({ oauthAccounts: accounts, store: false }).all;
  assert.ok(roster.some((c) => String(c.oauthProvider || '').startsWith('cursor:')), 'signed-in Cursor is eligible for Auto');

  const probeOut = await po.probeCliAuthStatus('cursor', { execCli: execSignedOut, resolveBin });
  assert.equal(probeOut.loggedIn, false);
  await po.syncCliAccounts('cursor', { execCli: execSignedOut, resolveBin });
  row = po.status().providers.find((x) => x.id === 'cursor');
  assert.equal(row.signedIn, false);
  assert.ok(row.accounts.every((a) => a.needsSignIn), 'the account is flagged');
  accounts = po.listAccounts();
  assert.equal(accountHealth.isSignedOutRow({ oauthProvider: 'cursor:dev_example.com', model: 'cursor-auto' }, accounts), true);
  roster = taskRouter.buildAvailableRoster({ oauthAccounts: accounts, store: false }).all;
  assert.ok(!roster.some((c) => String(c.oauthProvider || '').startsWith('cursor:')), 'signed-out Cursor is never auto-picked');
  await assert.rejects(po.resolve('cursor:dev_example.com'), (e) => e.code === 'provider_needs_signin');

  // A turn that fails with "not signed in" flags it the same way.
  await po.syncCliAccounts('cursor', { execCli: execSignedIn, resolveBin });
  assert.equal(po.status().providers.find((x) => x.id === 'cursor').signedIn, true);
  assert.equal(po.markNeedsSignIn('cursor'), true);
  assert.equal(po.status().providers.find((x) => x.id === 'cursor').signedIn, false);
});

test('provider gate: one Cursor allowance across every Cursor model', () => {
  const a = gate.accountKeyOf({ oauthProvider: 'cursor:me', model: 'cursor-gpt-5' });
  const b = gate.accountKeyOf({ oauthProvider: 'cursor:me', model: 'cursor-sonnet-4.5' });
  assert.equal(a, 'acct|cursor:me|all');
  assert.equal(a, b);
  assert.notEqual(gate.accountKeyOf({ oauthProvider: 'antigravity:x', model: 'claude-opus-5-5-high' }), gate.accountKeyOf({ oauthProvider: 'antigravity:x', model: 'gemini-4-neon-high' }));
});

test('Cursor usage counts cache and reasoning tokens and adds per-call lines (2 Dec 2026 probe: ~41K, shown as ~10K)', () => {
  const cc = require('../electron/cursor-cli');
  const state = {};
  const noop = () => {};
  cc.parseEvent({ type: 'usage', usage: { inputTokens: 5000, outputTokens: 100, cacheReadTokens: 10000 } }, state, noop, noop);
  cc.parseEvent({ type: 'usage', usage: { inputTokens: 4762, outputTokens: 154, cacheReadTokens: 21232, reasoningTokens: 69 } }, state, noop, noop);
  assert.equal(state.usage.total_tokens, 5000 + 100 + 10000 + 4762 + 154 + 21232);
  cc.parseEvent({ type: 'result', subtype: 'success', result: 'ok', usage: { inputTokens: 9762, outputTokens: 254, cacheReadTokens: 31232, cacheWriteTokens: 0, reasoningTokens: 69 } }, state, noop, noop);
  assert.equal(state.usage.input_tokens, 9762);
  assert.equal(state.usage.cache_read_input_tokens, 31232);
  assert.equal(state.usage.reasoning_tokens, 69);
  assert.equal(state.usage.total_tokens, 9762 + 31232 + 254);
});
