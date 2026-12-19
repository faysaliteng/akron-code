'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)

// DAP client tests against a fake in-process debug adapter: wire framing,
// request/response sequencing, the launch handshake, a breakpoint round
// trip, and the stopped -> stackTrace -> scopes -> variables flow.

const test = require('node:test');
// The fake adapters talk over in-memory streams, which don't keep Node 22's event loop alive
// while a test awaits a reply; a timer does (cleared when the file finishes).
const keepAlive = setInterval(() => {}, 60 * 1000);
require('node:test').after(() => clearInterval(keepAlive));
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { PassThrough } = require('stream');

const {
  DapClient, MessageParser, encodeMessage, connectTcp,
} = require('../electron/ide/dap-client');
const session = require('../electron/ide/dap-session');
const launchConfig = require('../electron/ide/dap-launch-config');
const adapters = require('../electron/ide/dap-adapters');

// ---- Fake adapter -------------------------------------------------------
// Behaves like debugpy: the launch response is held back until
// configurationDone; "initialized" is sent once launch arrives.
function createFakeAdapter({ input, output, programFile = '/work/app.py' } = {}) {
  const log = [];
  let seq = 0;
  let pendingLaunch = null;
  let breakpoints = {};
  let line = 3;
  const send = (m) => output.write(encodeMessage({ ...m, seq: ++seq }));
  const respond = (req, body, message) => send({
    type: 'response', request_seq: req.seq, command: req.command, success: !message, ...(message ? { message } : {}), body,
  });
  const event = (name, body) => send({ type: 'event', event: name, body });
  const stopAt = (reason) => event('stopped', { reason, threadId: 7, allThreadsStopped: true });
  const parser = new MessageParser((req) => {
    if (req.type === 'response') { log.push(`response:${req.command}`); return; }
    log.push(req.command);
    const a = req.arguments || {};
    switch (req.command) {
      case 'initialize':
        respond(req, { supportsConfigurationDoneRequest: true, supportsEvaluateForHovers: true, exceptionBreakpointFilters: [{ filter: 'uncaught', label: 'Uncaught', default: true }, { filter: 'raised', label: 'Raised' }] });
        break;
      case 'launch':
        if (a.program === '/missing') { respond(req, { error: { id: 1, format: 'No such file: {path}', variables: { path: a.program } } }, 'launch failed'); break; }
        pendingLaunch = req;
        event('initialized', {});
        break;
      case 'setBreakpoints':
        breakpoints[a.source.path] = a.breakpoints.map((b) => b.line);
        respond(req, { breakpoints: a.breakpoints.map((b, i) => ({ id: i + 1, verified: b.line !== 999, line: b.line, ...(b.line === 999 ? { message: 'No code on line' } : {}) })) });
        break;
      case 'setExceptionBreakpoints':
        log.push(`filters=${a.filters.join(',')}`);
        respond(req, {});
        break;
      case 'configurationDone':
        respond(req, {});
        respond(pendingLaunch, {});
        event('output', { category: 'stdout', output: 'hello from program\n' });
        if ((breakpoints[programFile] || []).length) { line = breakpoints[programFile][0]; stopAt('breakpoint'); }
        break;
      case 'threads':
        respond(req, { threads: [{ id: 7, name: 'MainThread' }] });
        break;
      case 'stackTrace':
        assert.strictEqual(a.threadId, 7);
        respond(req, {
          stackFrames: [
            { id: 100, name: 'compute', line, column: 1, source: { path: programFile, name: path.basename(programFile) } },
            { id: 101, name: '<module>', line: 20, column: 1, source: { path: programFile, name: path.basename(programFile) } },
          ],
          totalFrames: 2,
        });
        break;
      case 'scopes':
        respond(req, { scopes: [{ name: 'Locals', variablesReference: 1000 + a.frameId, expensive: false }, { name: 'Globals', variablesReference: 2000, expensive: true }] });
        break;
      case 'variables':
        if (a.variablesReference === 1100) respond(req, { variables: [{ name: 'x', value: '42', type: 'int', variablesReference: 0 }, { name: 'items', value: '[1, 2]', type: 'list', variablesReference: 1200, evaluateName: 'items' }] });
        else if (a.variablesReference === 1200) respond(req, { variables: [{ name: '0', value: '1', type: 'int', variablesReference: 0 }, { name: '1', value: '2', type: 'int', variablesReference: 0 }] });
        else respond(req, { variables: [] });
        break;
      case 'evaluate':
        if (a.expression === 'boom') respond(req, undefined, 'NameError: boom');
        else respond(req, { result: a.expression === 'x * 2' ? '84' : `<${a.expression}>`, type: 'int', variablesReference: 0 });
        break;
      case 'next':
        respond(req, {});
        line += 1;
        setImmediate(() => stopAt('step'));
        break;
      case 'continue':
        respond(req, { allThreadsContinued: true });
        setImmediate(() => { event('exited', { exitCode: 0 }); event('terminated', {}); });
        break;
      case 'disconnect':
        respond(req, {});
        event('terminated', {});
        break;
      default:
        respond(req, undefined, `unsupported: ${req.command}`);
    }
  });
  input.on('data', (c) => parser.push(c));
  return { log, get breakpoints() { return breakpoints; }, send };
}

// Client <-> fake adapter over two in-memory pipes.
function pair(opts = {}) {
  const toAdapter = new PassThrough();
  const toClient = new PassThrough();
  const fake = createFakeAdapter({ input: toAdapter, output: toClient, ...opts });
  const client = new DapClient({ reader: toClient, writer: toAdapter, name: 'fake' });
  return { client, fake };
}

// ---- Framing ------------------------------------------------------------
test('framing: Content-Length counts bytes; split, merged and multibyte messages parse', () => {
  const msgs = [
    { seq: 1, type: 'event', event: 'output', body: { output: 'héllo wörld ✓ 日本\n' } },
    { seq: 2, type: 'response', request_seq: 1, success: true, command: 'threads', body: { threads: [] } },
    { seq: 3, type: 'event', event: 'initialized' },
  ];
  const wire = Buffer.concat(msgs.map(encodeMessage));
  const header = encodeMessage(msgs[0]).toString('latin1').split('\r\n')[0];
  assert.strictEqual(header, `Content-Length: ${Buffer.byteLength(JSON.stringify(msgs[0]), 'utf8')}`);

  // Feed one byte at a time (splits headers, bodies and UTF-8 sequences).
  const got = [];
  const p = new MessageParser((m) => got.push(m));
  for (let i = 0; i < wire.length; i++) p.push(wire.slice(i, i + 1));
  assert.deepStrictEqual(got, msgs);

  // All in one chunk.
  const got2 = [];
  new MessageParser((m) => got2.push(m)).push(wire);
  assert.deepStrictEqual(got2, msgs);
});

test('framing: a bad header or bad JSON is reported and the stream recovers', () => {
  const got = [];
  const errs = [];
  const p = new MessageParser((m) => got.push(m), (e) => errs.push(e.message));
  p.push(Buffer.from('X-Junk: 1\r\n\r\n'));
  p.push(Buffer.from('Content-Length: 5\r\n\r\n{bad}'));
  p.push(encodeMessage({ seq: 9, type: 'event', event: 'ok' }));
  assert.strictEqual(got.length, 1);
  assert.strictEqual(got[0].event, 'ok');
  assert.strictEqual(errs.length, 2);
  assert.match(errs[0], /Content-Length/);
  assert.match(errs[1], /not JSON/);
});

// ---- Request / response sequencing ---------------------------------------
test('sequencing: seq increments, out-of-order responses reach the right caller, errors reject', async () => {
  const toAdapter = new PassThrough();
  const toClient = new PassThrough();
  const client = new DapClient({ reader: toClient, writer: toAdapter, timeoutMs: 2000 });
  const seen = [];
  const parser = new MessageParser((m) => seen.push(m));
  toAdapter.on('data', (c) => parser.push(c));

  const pA = client.request('threads');
  const pB = client.request('evaluate', { expression: '1+1' });
  const pC = client.request('stackTrace', { threadId: 1 });
  await new Promise((r) => setImmediate(r));
  assert.deepStrictEqual(seen.map((m) => [m.seq, m.type, m.command]), [[1, 'request', 'threads'], [2, 'request', 'evaluate'], [3, 'request', 'stackTrace']]);
  assert.deepStrictEqual(seen[1].arguments, { expression: '1+1' });

  // Answer in reverse order; C fails with a formatted DAP error.
  toClient.write(encodeMessage({ seq: 1, type: 'response', request_seq: 3, command: 'stackTrace', success: false, message: 'x', body: { error: { id: 5, format: 'Thread {t} is gone', variables: { t: '1' } } } }));
  toClient.write(encodeMessage({ seq: 2, type: 'response', request_seq: 2, command: 'evaluate', success: true, body: { result: '2' } }));
  toClient.write(encodeMessage({ seq: 3, type: 'response', request_seq: 1, command: 'threads', success: true, body: { threads: [{ id: 1, name: 'main' }] } }));
  assert.deepStrictEqual(await pA, { threads: [{ id: 1, name: 'main' }] });
  assert.deepStrictEqual(await pB, { result: '2' });
  await assert.rejects(pC, (e) => e.name === 'DapError' && e.command === 'stackTrace' && e.message === 'Thread 1 is gone');
  assert.strictEqual(client.pending.size, 0);

  // Timeout, then close rejects anything still pending.
  await assert.rejects(client.request('pause', { threadId: 1 }, { timeout: 30 }), /timed out/);
  const hanging = client.request('next', { threadId: 1 }, { timeout: 0 });
  client.close('test');
  await assert.rejects(hanging, /closed/);
  await assert.rejects(client.request('threads'), /closed/);
});

test('reverse requests: answered by a handler, or refused when nobody handles them', async () => {
  const toAdapter = new PassThrough();
  const toClient = new PassThrough();
  const client = new DapClient({ reader: toClient, writer: toAdapter });
  const replies = [];
  const parser = new MessageParser((m) => replies.push(m));
  toAdapter.on('data', (c) => parser.push(c));
  toClient.write(encodeMessage({ seq: 1, type: 'request', command: 'runInTerminal', arguments: { args: ['x'] } }));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(replies[0].type, 'response');
  assert.strictEqual(replies[0].request_seq, 1);
  assert.strictEqual(replies[0].success, false);

  client.on('reverseRequest', (req, respond) => respond({ handled: req.command }));
  toClient.write(encodeMessage({ seq: 2, type: 'request', command: 'startDebugging', arguments: {} }));
  await new Promise((r) => setImmediate(r));
  assert.strictEqual(replies[1].success, true);
  assert.deepStrictEqual(replies[1].body, { handled: 'startDebugging' });
  client.close();
});

// ---- Handshake + breakpoint round trip -----------------------------------
test('launch handshake: initialize, launch, setBreakpoints, exception filters, configurationDone', async () => {
  const { client, fake } = pair();
  const outputs = [];
  client.on('output', (b) => outputs.push(b.output));
  const stopped = client.waitForEvent('stopped', { timeout: 3000 });
  const res = await session.runLaunchSequence(client, {
    request: 'launch',
    config: { program: '/work/app.py' },
    adapterID: 'debugpy',
    breakpointsByFile: { '/work/app.py': [{ line: 5 }, { line: 999 }], '/work/lib.py': [{ line: 2, condition: 'n > 1' }] },
  });
  assert.deepStrictEqual(fake.log.slice(0, 6), ['initialize', 'launch', 'setBreakpoints', 'setBreakpoints', 'setExceptionBreakpoints', 'filters=uncaught']);
  assert.strictEqual(fake.log[6], 'configurationDone');
  assert.strictEqual(res.capabilities.supportsConfigurationDoneRequest, true);
  assert.deepStrictEqual(res.breakpoints['/work/app.py'], [
    { line: 5, verified: true, message: '' },
    { line: 999, verified: false, message: 'No code on line' },
  ]);
  assert.deepStrictEqual(fake.breakpoints, { '/work/app.py': [5, 999], '/work/lib.py': [2] });
  const body = await stopped;
  assert.strictEqual(body.reason, 'breakpoint');
  assert.deepStrictEqual(outputs, ['hello from program\n']);
  client.close();
});

test('launch handshake: a failed launch rejects with the adapter message', async () => {
  const { client } = pair();
  await assert.rejects(
    session.runLaunchSequence(client, { config: { program: '/missing' } }),
    /No such file: \/missing/,
  );
  client.close();
});

// ---- stopped -> stackTrace -> scopes -> variables -------------------------
test('stopped -> stackTrace -> scopes -> variables, plus nested expansion and evaluate', async () => {
  const { client, fake } = pair();
  const stopped = client.waitForEvent('stopped', { timeout: 3000 });
  await session.runLaunchSequence(client, { config: { program: '/work/app.py' }, breakpointsByFile: { '/work/app.py': [{ line: 5 }] } });
  const ev = await stopped;
  const state = await session.fetchPausedState(client, { threadId: ev.threadId });
  assert.strictEqual(state.threadId, 7);
  assert.strictEqual(state.file, '/work/app.py');
  assert.strictEqual(state.line, 5);
  assert.strictEqual(state.frameId, 100);
  assert.deepStrictEqual(state.frames.map((f) => `${f.name}@${f.line}`), ['compute@5', '<module>@20']);
  assert.strictEqual(state.scopes.length, 2);
  assert.deepStrictEqual(state.scopes[0].variables.map((v) => `${v.name}=${v.value}`), ['x=42', 'items=[1, 2]']);
  assert.strictEqual(state.scopes[1].expensive, true);
  assert.strictEqual(state.scopes[1].variables, undefined, 'expensive scopes load lazily');

  const items = state.scopes[0].variables[1];
  const nested = await client.variables(items.variablesReference);
  assert.deepStrictEqual(nested.variables.map((v) => v.value), ['1', '2']);

  const ev2 = await client.evaluate('x * 2', state.frameId, 'hover');
  assert.strictEqual(ev2.result, '84');
  await assert.rejects(client.evaluate('boom', state.frameId), /NameError/);
  assert.ok(fake.log.includes('stackTrace') && fake.log.includes('scopes') && fake.log.includes('variables'));
  client.close();
});

// ---- Full session through startDap / dapCommand ---------------------------
test('session: startDap emits paused, supports evaluate/variables/step/setBreakpoints and ends on stop', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-dap-'));
  const program = path.join(tmp, 'app.py');
  fs.writeFileSync(program, 'x = 42\nprint(x)\n');
  const events = [];
  const waitFor = (pred, ms = 3000) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      const hit = events.find(pred);
      if (hit) return resolve(hit);
      if (Date.now() - t0 > ms) return reject(new Error('event timeout; got ' + events.map((e) => e.type).join(',')));
      setTimeout(tick, 10);
    };
    tick();
  });
  let fake;
  const res = await session.startDap({
    cwd: tmp,
    filePath: program,
    breakpoints: [{ file: program, line: 1 }],
    onEvent: (e) => events.push(e),
    _startAdapter: async () => {
      const toAdapter = new PassThrough();
      const toClient = new PassThrough();
      fake = createFakeAdapter({ input: toAdapter, output: toClient, programFile: program });
      return { client: new DapClient({ reader: toClient, writer: toAdapter }), proc: null, detail: 'fake adapter' };
    },
  });
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.adapter, 'debugpy');
  assert.strictEqual(res.legacy, false);
  assert.strictEqual(res.config.type, 'python');
  const sid = res.sessionId;

  const paused = await waitFor((e) => e.type === 'paused');
  assert.strictEqual(paused.sessionId, sid);
  assert.strictEqual(paused.file, program);
  assert.strictEqual(paused.line, 1);
  assert.strictEqual(paused.scopes[0].variables[0].name, 'x');
  assert.ok(events.some((e) => e.type === 'breakpoints' && e.file === program && e.breakpoints[0].verified));
  assert.ok(events.some((e) => e.type === 'output' && /hello from program/.test(e.text)));

  const evalRes = await session.dapCommand({ sessionId: sid, command: 'evaluate', args: { expression: 'x * 2', context: 'watch' } });
  assert.deepStrictEqual(evalRes, { ok: true, body: { result: '84', type: 'int', variablesReference: 0 } });
  const vars = await session.dapCommand({ sessionId: sid, command: 'variables', args: { variablesReference: 1200 } });
  assert.strictEqual(vars.body.variables.length, 2);
  const scopes = await session.dapCommand({ sessionId: sid, command: 'scopes', args: { frameId: 100 } });
  assert.strictEqual(scopes.body.scopes[0].variables.length, 2);
  const bad = await session.dapCommand({ sessionId: sid, command: 'evaluate', args: { expression: 'boom' } });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /NameError/);

  const bp = await session.dapCommand({ sessionId: sid, command: 'setBreakpoints', args: { file: program, breakpoints: [{ line: 2 }, { line: 999 }] } });
  assert.deepStrictEqual(bp.body.breakpoints.map((b) => b.verified), [true, false]);
  assert.deepStrictEqual(fake.breakpoints[program], [2, 999]);

  events.length = 0;
  const step = await session.dapCommand({ sessionId: sid, command: 'stepOver' });
  assert.strictEqual(step.ok, true);
  assert.ok(events.some((e) => e.type === 'continued'));
  const paused2 = await waitFor((e) => e.type === 'paused');
  assert.strictEqual(paused2.line, 2);
  assert.strictEqual(paused2.reason, 'step');

  await session.dapCommand({ sessionId: sid, command: 'continue' });
  await waitFor((e) => e.type === 'terminated');
  assert.ok(events.some((e) => e.type === 'exited' && e.exitCode === 0));
  const gone = await session.dapCommand({ sessionId: sid, command: 'threads' });
  assert.strictEqual(gone.ok, false);
  fs.rmSync(tmp, { recursive: true, force: true });
});

// ---- TCP transport ---------------------------------------------------------
test('tcp: connectTcp retries until the adapter listens, then speaks DAP', async () => {
  const srv = net.createServer((sock) => createFakeAdapter({ input: sock, output: sock }));
  const port = await new Promise((r) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
  setTimeout(() => srv.listen(port, '127.0.0.1'), 200); // adapter starts late
  const client = await connectTcp({ port, timeoutMs: 4000, retryMs: 50 });
  const caps = await client.initialize({ adapterID: 'fake' });
  assert.strictEqual(caps.supportsConfigurationDoneRequest, true);
  const th = await client.threads();
  assert.strictEqual(th.threads[0].name, 'MainThread');
  client.close();
  await new Promise((r) => srv.close(r));
});

// ---- launch.json and defaults ---------------------------------------------
test('launch.json: JSONC comments and trailing commas, ${variables}, type mapping', () => {
  const text = `{
    // comment with "quotes"
    "version": "0.2.0",
    /* block
       comment */
    "configurations": [
      { "type": "node", "request": "launch", "name": "App", "program": "\${workspaceFolder}/src/\${fileBasenameNoExtension}.js", "args": ["--url=http://x//y", "\${env:AKRON_DAP_TEST_ENV}"], },
      { "type": "python", "request": "attach", "name": "Attach", "connect": { "port": 5678, }, },
    ],
  }`;
  const parsed = launchConfig.parseJsonc(text);
  assert.strictEqual(parsed.configurations.length, 2);
  assert.strictEqual(parsed.configurations[0].args[0], '--url=http://x//y', 'slashes inside strings survive');

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-launch-'));
  fs.mkdirSync(path.join(tmp, '.vscode'));
  fs.writeFileSync(path.join(tmp, '.vscode', 'launch.json'), text);
  const file = path.join(tmp, 'src', 'main.ts');
  process.env.AKRON_DAP_TEST_ENV = 'from-env';
  const list = launchConfig.listConfigs({ cwd: tmp, filePath: file });
  assert.deepStrictEqual(list.configurations.map((c) => [c.id, c.adapter, c.source]), [
    ['launch:0', 'js-debug', 'launch.json'],
    ['launch:1', 'debugpy', 'launch.json'],
    ['default', 'js-debug', 'default'],
  ]);
  const r = launchConfig.resolveLaunch({ cwd: tmp, filePath: file, configId: 'launch:0' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.adapter, 'js-debug');
  assert.strictEqual(r.config.type, 'pwa-node');
  assert.strictEqual(r.config.program, `${tmp}/src/main.js`);
  assert.strictEqual(r.config.args[1], 'from-env');
  assert.strictEqual(r.config.console, 'internalConsole');
  const att = launchConfig.resolveLaunch({ cwd: tmp, filePath: file, configId: 'launch:1' });
  assert.strictEqual(att.config.request, 'attach');
  assert.strictEqual(att.config.connect.port, 5678);
  fs.rmSync(tmp, { recursive: true, force: true });
  delete process.env.AKRON_DAP_TEST_ENV;
});

test('defaults: per-language launch config for the active file', () => {
  const d = (f) => launchConfig.defaultConfigFor(f, '/ws');
  assert.strictEqual(d('/ws/a.js').type, 'pwa-node');
  assert.strictEqual(d('/ws/a.ts').type, 'pwa-node');
  assert.strictEqual(d('/ws/a.py').type, 'python');
  assert.strictEqual(d('/ws/cmd/srv/main.go').program, '/ws/cmd/srv');
  assert.strictEqual(d('/ws/x.c').type, 'lldb');
  assert.deepStrictEqual(d('/ws/x.cpp').akronPreLaunch.args.slice(0, 2), ['-g', '-O0']);
  assert.strictEqual(d('/ws/notes.md'), null);
  const none = launchConfig.resolveLaunch({ cwd: os.tmpdir(), filePath: '/ws/notes.md' });
  assert.strictEqual(none.ok, false);
  const bad = launchConfig.resolveLaunch({ cwd: '/ws', filePath: '/ws/a.c', config: { type: 'cppdbg', request: 'launch' } });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.error, /lldb/);
});

test('adapters: all five are reported, each available or with an install hint (never installed)', () => {
  const list = adapters.listAdapters({ cwd: os.tmpdir() });
  assert.deepStrictEqual(list.map((a) => a.id), ['js-debug', 'debugpy', 'delve', 'codelldb', 'java-debug']);
  for (const a of list) {
    if (a.available) assert.ok(a.detail, `${a.id} detail`);
    else assert.match(a.error, /install|not found|download/i, `${a.id} error`);
  }
});

test('breakpoint grouping de-duplicates and keeps conditions', () => {
  const g = session.groupBreakpoints([
    { file: '/a/x.js', line: 3 }, { file: '/a/x.js', line: 3 }, { file: '/a/x.js', line: 9, condition: 'i > 2' },
    { file: '/a/y.js', line: 0 }, { line: 4 }, null,
  ]);
  assert.deepStrictEqual(g, { [path.resolve('/a/x.js')]: [{ line: 3 }, { line: 9, condition: 'i > 2' }] });
});

// ---- js-debug style child sessions (startDebugging reverse request) -------
test('session: startDebugging opens a child connection that gets breakpoints and owns the pause', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-dap-js-'));
  const program = path.join(tmp, 'app.js');
  fs.writeFileSync(program, 'let a = 1;\nconsole.log(a);\n');
  const events = [];
  const waitFor = (pred, ms = 3000) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => {
      const hit = events.find(pred);
      if (hit) return resolve(hit);
      if (Date.now() - t0 > ms) return reject(new Error('event timeout; got ' + events.map((e) => e.type).join(',')));
      setTimeout(tick, 10);
    };
    tick();
  });

  // Root adapter: handshake, then asks for a child session.
  const rootLog = [];
  const toRoot = new PassThrough();
  const fromRoot = new PassThrough();
  let rseq = 0;
  const rsend = (m) => fromRoot.write(encodeMessage({ ...m, seq: ++rseq }));
  let rootLaunch = null;
  const rootParser = new MessageParser((req) => {
    rootLog.push(req.type === 'response' ? `response:${req.command}:${req.success}` : req.command);
    if (req.type !== 'request') return;
    const ok = (body) => rsend({ type: 'response', request_seq: req.seq, command: req.command, success: true, body: body || {} });
    if (req.command === 'initialize') ok({ supportsConfigurationDoneRequest: true });
    else if (req.command === 'launch') { rootLaunch = req; rsend({ type: 'event', event: 'initialized' }); }
    else if (req.command === 'configurationDone') {
      ok();
      rsend({ type: 'response', request_seq: rootLaunch.seq, command: 'launch', success: true, body: {} });
      rsend({ type: 'request', command: 'startDebugging', arguments: { request: 'launch', configuration: { type: 'pwa-node', __pendingTargetId: 't1' } } });
    } else if (req.command === 'disconnect') { ok(); rsend({ type: 'event', event: 'terminated' }); } else ok();
  });
  toRoot.on('data', (c) => rootParser.push(c));

  let childFake;
  const res = await session.startDap({
    cwd: tmp,
    filePath: program,
    breakpoints: [{ file: program, line: 2 }],
    onEvent: (e) => events.push(e),
    _startAdapter: async () => ({
      client: new DapClient({ reader: fromRoot, writer: toRoot }),
      proc: null,
      detail: 'fake js-debug',
      connectChild: async () => {
        const a = new PassThrough();
        const b = new PassThrough();
        childFake = createFakeAdapter({ input: a, output: b, programFile: program });
        return new DapClient({ reader: b, writer: a });
      },
    }),
  });
  assert.strictEqual(res.ok, true, res.error);
  assert.strictEqual(res.adapter, 'js-debug');
  const paused = await waitFor((e) => e.type === 'paused');
  assert.strictEqual(paused.line, 2);
  assert.ok(rootLog.includes('response:startDebugging:true'));
  assert.ok(childFake.log.indexOf('launch') > childFake.log.indexOf('initialize'));
  assert.deepStrictEqual(childFake.breakpoints[program], [2]);
  // Commands go to the child that owns the pause.
  const ev = await session.dapCommand({ sessionId: res.sessionId, command: 'evaluate', args: { expression: 'x * 2' } });
  assert.strictEqual(ev.body.result, '84');
  assert.ok(childFake.log.includes('evaluate'));
  await session.dapCommand({ sessionId: res.sessionId, command: 'stop' });
  await waitFor((e) => e.type === 'terminated');
  assert.ok(childFake.log.includes('disconnect') && rootLog.includes('disconnect'));
  fs.rmSync(tmp, { recursive: true, force: true });
});
