'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Java debugging = java-debug loaded into Eclipse JDT LS as a bundle. Detection is
// enabled only when a Java runtime, jdtls AND the java-debug plugin jar are all found;
// otherwise the error carries install hints. Start-up is exercised against a fake
// jdtls (speaks LSP on stdio, answers vscode.java.startDebugSession with a DAP port).

const fs = require('fs');
const os = require('os');
const path = require('path');

// Isolate from the real machine (~/.vscode/extensions, ~/.akron) before the module reads HOME.
const SANDBOX = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-dap-java-')));
process.env.HOME = SANDBOX;
process.env.USERPROFILE = SANDBOX;
process.env.AKRON_DEBUG_ADAPTERS_DIR = path.join(SANDBOX, 'adapters');
delete process.env.AKRON_JAVA_DEBUG_JAR;
delete process.env.AKRON_JDTLS;

const test = require('node:test');
const assert = require('node:assert');
const adapters = require('../electron/ide/dap-adapters');
const launchConfig = require('../electron/ide/dap-launch-config');

const IS_WIN = process.platform === 'win32';
test.after(() => fs.rmSync(SANDBOX, { recursive: true, force: true }));

function writeExe(file, body) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
  fs.chmodSync(file, 0o755);
  return file;
}

// A jdtls stand-in: records initializationOptions, serves a minimal DAP server on
// startDebugSession, and answers resolveClasspath.
const FAKE_JDTLS = `#!${process.execPath}
const fs = require('fs'); const net = require('net');
const log = process.env.FAKE_JDTLS_LOG;
let buf = Buffer.alloc(0);
const send = (m) => { const b = Buffer.from(JSON.stringify(m)); process.stdout.write('Content-Length: ' + b.length + '\\r\\n\\r\\n'); process.stdout.write(b); };
function dap() {
  return new Promise((resolve) => {
    const srv = net.createServer((sock) => {
      let d = Buffer.alloc(0);
      sock.on('data', (c) => {
        d = Buffer.concat([d, c]);
        for (;;) {
          const i = d.indexOf('\\r\\n\\r\\n'); if (i < 0) break;
          const len = +/Content-Length: (\\d+)/i.exec(d.slice(0, i).toString())[1];
          if (d.length < i + 4 + len) break;
          const msg = JSON.parse(d.slice(i + 4, i + 4 + len).toString()); d = d.slice(i + 4 + len);
          const body = Buffer.from(JSON.stringify({ seq: 1, type: 'response', request_seq: msg.seq, success: true, command: msg.command, body: { supportsConfigurationDoneRequest: true, adapter: 'fake-java-debug' } }));
          sock.write('Content-Length: ' + body.length + '\\r\\n\\r\\n'); sock.write(body);
        }
      });
    });
    srv.listen(0, '127.0.0.1', () => resolve(srv.address().port));
  });
}
process.stdin.on('data', async (c) => {
  buf = Buffer.concat([buf, c]);
  for (;;) {
    const i = buf.indexOf('\\r\\n\\r\\n'); if (i < 0) break;
    const len = +/Content-Length: (\\d+)/i.exec(buf.slice(0, i).toString())[1];
    if (buf.length < i + 4 + len) break;
    const msg = JSON.parse(buf.slice(i + 4, i + 4 + len).toString()); buf = buf.slice(i + 4 + len);
    if (log) fs.appendFileSync(log, JSON.stringify({ method: msg.method, params: msg.params, argv: process.argv.slice(2) }) + '\\n');
    if (msg.method === 'initialize') send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { executeCommandProvider: { commands: ['vscode.java.startDebugSession'] } } } });
    else if (msg.method === 'workspace/executeCommand' && msg.params.command === 'vscode.java.startDebugSession') send({ jsonrpc: '2.0', id: msg.id, result: await dap() });
    else if (msg.method === 'workspace/executeCommand' && msg.params.command === 'vscode.java.resolveClasspath') send({ jsonrpc: '2.0', id: msg.id, result: [['/mp'], ['/cp/classes', '/cp/lib.jar']] });
    else if (msg.id != null) send({ jsonrpc: '2.0', id: msg.id, result: null });
  }
});
`;

test('java-debug: listed with install hints when jdtls or the java-debug jar is missing', () => {
  process.env.AKRON_JAVA_BINARY = writeExe(path.join(SANDBOX, 'jdk', 'bin', 'java'), '#!/bin/sh\nexit 0\n');
  const d = adapters.detectAdapter('java-debug', { cwd: SANDBOX, fresh: true });
  assert.strictEqual(d.available, false, 'no java-debug jar anywhere in the sandbox');
  assert.match(d.error, /java-debug plugin jar is not installed/);
  assert.match(d.error, /vscjava\.vscode-java-debug/);
  assert.match(d.error, /com\.microsoft\.java\.debug\.plugin-<version>\.jar/);
  if (!require('../electron/ide/lsp-registry').findBinary('jdtls', SANDBOX)) {
    assert.match(d.error, /jdtls\) is not installed: brew install jdtls/);
  }
  const listed = adapters.listAdapters({ cwd: SANDBOX }).find((a) => a.id === 'java-debug');
  assert.ok(listed && listed.languages.includes('java'));
});

test('java-debug: jar alone (no jdtls) stays disabled; jdtls + jar + java enables it', { skip: IS_WIN }, () => {
  const jarDir = path.join(SANDBOX, 'adapters', 'java-debug');
  fs.mkdirSync(jarDir, { recursive: true });
  fs.writeFileSync(path.join(jarDir, 'com.microsoft.java.debug.plugin-0.53.2.jar'), 'PK');
  const jdtlsOnMachine = require('../electron/ide/lsp-registry').findBinary('jdtls', SANDBOX);
  if (!jdtlsOnMachine) {
    const d = adapters.detectAdapter('java-debug', { cwd: SANDBOX, fresh: true });
    assert.strictEqual(d.available, false, 'the jar without jdtls is not enough');
    assert.doesNotMatch(d.error, /plugin jar is not installed/);
    assert.match(d.error, /jdtls/);
  }
  process.env.AKRON_JDTLS = writeExe(path.join(SANDBOX, 'jdtls-bin', 'jdtls'), FAKE_JDTLS);
  const ok = adapters.detectAdapter('java-debug', { cwd: SANDBOX, fresh: true });
  assert.strictEqual(ok.available, true, ok.error);
  assert.strictEqual(ok.command, process.env.AKRON_JDTLS);
  assert.strictEqual(path.basename(ok.bundle), 'com.microsoft.java.debug.plugin-0.53.2.jar');
  assert.match(ok.detail, /java-debug com\.microsoft\.java\.debug\.plugin-0\.53\.2\.jar via jdtls/);

  // Without a Java runtime it is disabled again.
  process.env.AKRON_JAVA_BINARY = path.join(SANDBOX, 'nope', 'java');
  const savedJavaHome = process.env.JAVA_HOME;
  const savedPath = process.env.PATH;
  delete process.env.JAVA_HOME;
  process.env.PATH = path.join(SANDBOX, 'empty-path');
  try {
    const noJava = adapters.detectAdapter('java-debug', { cwd: SANDBOX, fresh: true });
    if (!fs.existsSync('/usr/bin/java') && !fs.existsSync('/opt/homebrew/bin/java') && !fs.existsSync('/usr/local/bin/java')) {
      assert.strictEqual(noJava.available, false);
      assert.match(noJava.error, /Java runtime/);
    }
  } finally {
    process.env.PATH = savedPath;
    if (savedJavaHome !== undefined) process.env.JAVA_HOME = savedJavaHome;
    process.env.AKRON_JAVA_BINARY = path.join(SANDBOX, 'jdk', 'bin', 'java');
  }
});

test('java-debug: starts jdtls with the bundle, gets the DAP port, resolves the classpath', { skip: IS_WIN }, async () => {
  const log = path.join(SANDBOX, 'jdtls.log');
  process.env.FAKE_JDTLS_LOG = log;
  const det = adapters.detectAdapter('java-debug', { cwd: SANDBOX, fresh: true });
  assert.strictEqual(det.available, true, det.error);
  const conn = await adapters.startAdapter('java-debug', { cwd: SANDBOX, config: { type: 'java', request: 'launch', mainClass: 'demo.App', projectName: 'demo' } });
  try {
    const res = await conn.client.request('initialize', { adapterID: 'java', clientID: 'akron' });
    assert.strictEqual(res.adapter, 'fake-java-debug', 'DAP traffic reaches the port jdtls returned');
    assert.deepStrictEqual(conn.launchPatch, { modulePaths: ['/mp'], classPaths: ['/cp/classes', '/cp/lib.jar'] });
    assert.strictEqual(conn.proc.stdout, undefined, 'jdtls stdout (LSP) is not piped to the debug console');
    const msgs = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const init = msgs.find((m) => m.method === 'initialize');
    assert.deepStrictEqual(init.params.initializationOptions, { bundles: [det.bundle] });
    assert.strictEqual(init.argv[0], '-data');
    const cmds = msgs.filter((m) => m.method === 'workspace/executeCommand').map((m) => [m.params.command, m.params.arguments]);
    assert.deepStrictEqual(cmds, [['vscode.java.startDebugSession', []], ['vscode.java.resolveClasspath', ['demo.App', 'demo']]]);
  } finally {
    try { conn.client.close(); } catch (_) {}
    conn.proc.kill();
  }
});

test('launch config: .java files default to the java-debug adapter with the package-qualified main class', () => {
  const dir = path.join(SANDBOX, 'proj', 'src', 'demo');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'App.java');
  fs.writeFileSync(file, '// x\npackage demo;\n\npublic class App { public static void main(String[] a) {} }\n');
  const r = launchConfig.resolveLaunch({ cwd: path.join(SANDBOX, 'proj'), filePath: file });
  assert.strictEqual(r.ok, true, r.error);
  assert.strictEqual(r.adapter, 'java-debug');
  assert.strictEqual(r.config.type, 'java');
  assert.strictEqual(r.config.mainClass, 'demo.App');
  assert.strictEqual(launchConfig.adapterForType('java'), 'java-debug');
});
