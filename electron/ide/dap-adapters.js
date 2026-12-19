'use strict';

// Debug adapters Akron can drive over DAP. Each one is detected on disk; a
// missing adapter yields a plain "install X" message. Akron never installs
// an adapter by itself; js-debug installs with one click (dap-install.js).
//
//   js-debug  Node / TypeScript   node dapDebugServer.js <port>   (TCP)
//   debugpy   Python              python -m debugpy.adapter        (stdio)
//   delve     Go                  dlv dap --listen 127.0.0.1:<p>   (TCP)
//   codelldb  Rust / C / C++      codelldb --port <port>           (TCP)
//   java-debug Java               jdtls + java-debug bundle -> vscode.java.startDebugSession -> port (TCP)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFileSync } = require('child_process');
const { fromProcess, connectTcp, freePort } = require('./dap-client');

const IS_WIN = process.platform === 'win32';
const HOME = os.homedir();

function isFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; }
}

// GUI-launched apps on macOS get a thin PATH, so look in the usual
// toolchain folders too.
function searchDirs() {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const extra = IS_WIN
    ? [path.join(HOME, 'go', 'bin'), path.join(HOME, '.cargo', 'bin')]
    : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', path.join(HOME, 'go', 'bin'), path.join(HOME, '.cargo', 'bin'), path.join(HOME, '.local', 'bin')];
  if (process.env.GOPATH) extra.push(path.join(process.env.GOPATH, 'bin'));
  if (process.env.GOBIN) extra.push(process.env.GOBIN);
  for (const d of extra) if (!dirs.includes(d)) dirs.push(d);
  return dirs;
}

function findOnPath(name) {
  const names = IS_WIN ? [`${name}.exe`, `${name}.cmd`, name] : [name];
  for (const dir of searchDirs()) {
    for (const n of names) {
      const cand = path.join(dir, n);
      if (isFile(cand)) return cand;
    }
  }
  return null;
}

// Newest matching folder under ~/.vscode/extensions (and Insiders / Cursor /
// VSCodium) whose name starts with `prefix`.
function findExtensionDirs(prefix) {
  const roots = ['.vscode', '.vscode-insiders', '.cursor', '.vscode-oss', '.windsurf']
    .map((r) => path.join(HOME, r, 'extensions'));
  const out = [];
  for (const root of roots) {
    let names = [];
    try { names = fs.readdirSync(root); } catch (_) { continue; }
    for (const n of names.filter((x) => x.toLowerCase().startsWith(prefix)).sort().reverse()) out.push(path.join(root, n));
  }
  return out;
}

function adaptersHome() {
  return process.env.AKRON_DEBUG_ADAPTERS_DIR || path.join(HOME, '.akron', 'debug-adapters');
}

function runQuiet(bin, args, env) {
  try {
    return execFileSync(bin, args, {
      encoding: 'utf8', timeout: 6000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...(env || {}) },
    });
  } catch (_) { return null; }
}

// ---- Python / debugpy ----
// Hunt 58 (d1): a folder's own virtualenv interpreter (<cwd>/.venv/bin/python) is a program the repository ships.
// Listing adapters (Run & Debug opening) ran it with `-c import debugpy` before the user asked to debug anything, so a
// cloned repo's `.venv/bin/python` script ran with no prompt. A listing now uses it only when the folder was approved
// (project trust: language tools or any other approval); starting a debug session, which the user asked for and
// which runs the project's own code anyway, still prefers it.
function workspaceInterpretersAllowed(cwd) {
  if (!cwd) return false;
  try {
    const pt = require('../project-trust');
    return Boolean(pt.isFolderTrusted(cwd) || pt.isLspApproved(cwd));
  } catch (_) { return false; }
}

function pythonCandidates(cwd, config, { workspace = true } = {}) {
  const c = [];
  if (config && (config.python || config.pythonPath)) c.push(String(config.python || config.pythonPath));
  if (process.env.AKRON_PYTHON) c.push(process.env.AKRON_PYTHON);
  if (cwd && workspace) {
    for (const venv of ['.venv', 'venv', 'env']) {
      c.push(IS_WIN ? path.join(cwd, venv, 'Scripts', 'python.exe') : path.join(cwd, venv, 'bin', 'python'));
    }
  }
  if (IS_WIN) c.push(findOnPath('python'), findOnPath('python3'), findOnPath('py'));
  else c.push('/opt/homebrew/bin/python3', '/usr/local/bin/python3', findOnPath('python3'), '/usr/bin/python3', findOnPath('python'));
  return [...new Set(c.filter((p) => p && isFile(p)))];
}

function detectDebugpy({ cwd, config, listOnly = false } = {}) {
  const pys = pythonCandidates(cwd, config, { workspace: !listOnly || workspaceInterpretersAllowed(cwd) });
  if (!pys.length) {
    return { available: false, error: 'Python was not found. Install Python 3, then run: python3 -m pip install debugpy' };
  }
  const probe = 'import debugpy,sys;print(debugpy.__version__)';
  for (const py of pys) {
    const out = runQuiet(py, ['-c', probe]);
    if (out) return { available: true, command: py, args: ['-m', 'debugpy.adapter'], env: {}, version: out.trim(), detail: `debugpy ${out.trim()} (${py})` };
  }
  // debugpy shipped inside an installed VS Code Python Debugger extension.
  for (const ext of findExtensionDirs('ms-python.debugpy-')) {
    const libs = path.join(ext, 'bundled', 'libs');
    if (!fs.existsSync(path.join(libs, 'debugpy'))) continue;
    const env = { PYTHONPATH: [libs, process.env.PYTHONPATH].filter(Boolean).join(path.delimiter) };
    const out = runQuiet(pys[0], ['-c', probe], env);
    if (out) return { available: true, command: pys[0], args: ['-m', 'debugpy.adapter'], env, version: out.trim(), detail: `debugpy ${out.trim()} from ${path.basename(ext)} (${pys[0]})` };
  }
  return { available: false, error: `debugpy is not installed for ${pys[0]}. Install it with: ${pys[0]} -m pip install debugpy` };
}

// ---- js-debug (vscode-js-debug standalone DAP server) ----
function jsDebugCandidates() {
  const c = [];
  const env = process.env.AKRON_JS_DEBUG_PATH;
  if (env) c.push(env, path.join(env, 'src', 'dapDebugServer.js'), path.join(env, 'js-debug', 'src', 'dapDebugServer.js'));
  const home = adaptersHome();
  c.push(path.join(home, 'js-debug', 'src', 'dapDebugServer.js'), path.join(home, 'js-debug', 'js-debug', 'src', 'dapDebugServer.js'));
  for (const ext of findExtensionDirs('ms-vscode.js-debug')) c.push(path.join(ext, 'src', 'dapDebugServer.js'), path.join(ext, 'dist', 'src', 'dapDebugServer.js'));
  return c;
}

function detectJsDebug() {
  let nodeBin = null;
  try { nodeBin = require('./debugger').resolveNodeForDebug(); } catch (_) {}
  const server = jsDebugCandidates().find((p) => /\.js$/i.test(p) && isFile(p));
  if (!nodeBin) return { available: false, error: 'Node.js was not found. Install Node.js (https://nodejs.org) or set AKRON_NODE_BINARY.' };
  if (!server) {
    return {
      available: false,
      error: `js-debug is not installed. Click "Install JavaScript / TypeScript debugger" in Run & Debug, or download js-debug-dap-<version>.tar.gz from https://github.com/microsoft/vscode-js-debug/releases and extract it to ${path.join(adaptersHome(), 'js-debug')} (or set AKRON_JS_DEBUG_PATH).`,
    };
  }
  return { available: true, command: nodeBin, server, detail: `js-debug (${server})` };
}

// ---- delve ----
function detectDelve() {
  const dlv = process.env.AKRON_DLV || findOnPath('dlv');
  if (!dlv || !isFile(dlv)) {
    return { available: false, error: 'Delve (dlv) is not installed. Install it with: go install github.com/go-delve/delve/cmd/dlv@latest' };
  }
  return { available: true, command: dlv, detail: `delve (${dlv})` };
}

// ---- CodeLLDB ----
function detectCodelldb() {
  const c = [process.env.AKRON_CODELLDB, findOnPath('codelldb'), path.join(adaptersHome(), 'codelldb', 'adapter', IS_WIN ? 'codelldb.exe' : 'codelldb')];
  for (const ext of findExtensionDirs('vadimcn.vscode-lldb-')) c.push(path.join(ext, 'adapter', IS_WIN ? 'codelldb.exe' : 'codelldb'));
  const bin = c.find((p) => p && isFile(p));
  if (!bin) {
    return {
      available: false,
      error: `CodeLLDB is not installed. Install the CodeLLDB extension in VS Code, or download codelldb from https://github.com/vadimcn/codelldb/releases and extract it to ${path.join(adaptersHome(), 'codelldb')} (or set AKRON_CODELLDB).`,
    };
  }
  return { available: true, command: bin, detail: `codelldb (${bin})` };
}

// ---- Java (java-debug inside Eclipse JDT LS) ----
// java-debug is not a standalone adapter: it is an Eclipse plugin jar that
// jdtls loads from initializationOptions.bundles. The client then runs the
// LSP command `vscode.java.startDebugSession`, which returns a TCP port where
// the DAP server listens (https://github.com/microsoft/java-debug#usage-with-eclipsejdtls).
// So it needs all three: a Java runtime, jdtls, and the plugin jar.
const JAVA_DEBUG_JAR = /^com\.microsoft\.java\.debug\.plugin-.*\.jar$/i;

function findJarIn(dir, depth = 2) {
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return null; }
  const jars = entries.filter((e) => e.isFile() && JAVA_DEBUG_JAR.test(e.name)).map((e) => e.name).sort().reverse();
  if (jars.length) return path.join(dir, jars[0]);
  if (depth <= 0) return null;
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    const hit = findJarIn(path.join(dir, e.name), depth - 1);
    if (hit) return hit;
  }
  return null;
}

function findJavaDebugJar() {
  const env = process.env.AKRON_JAVA_DEBUG_JAR;
  if (env) {
    if (isFile(env)) return env;
    const hit = findJarIn(env);
    if (hit) return hit;
  }
  const own = findJarIn(path.join(adaptersHome(), 'java-debug'));
  if (own) return own;
  // The "Debugger for Java" extension ships the jar in server/ (package.json javaExtensions).
  for (const ext of findExtensionDirs('vscjava.vscode-java-debug-')) {
    const hit = findJarIn(path.join(ext, 'server'), 0);
    if (hit) return hit;
  }
  return null;
}

function findJdtls(cwd) {
  if (process.env.AKRON_JDTLS && isFile(process.env.AKRON_JDTLS)) return process.env.AKRON_JDTLS;
  try { return require('./lsp-registry').findBinary('jdtls', cwd) || findOnPath('jdtls'); } catch (_) { return findOnPath('jdtls'); }
}

function findJava() {
  const c = [process.env.AKRON_JAVA_BINARY];
  if (process.env.JAVA_HOME) c.push(path.join(process.env.JAVA_HOME, 'bin', IS_WIN ? 'java.exe' : 'java'));
  c.push(findOnPath('java'));
  for (const p of c) {
    if (!p || !isFile(p)) continue;
    // macOS ships a /usr/bin/java stub even without a JDK (running it can pop an
    // "install Java" dialog); /usr/libexec/java_home exits non-zero quietly instead.
    if (process.platform === 'darwin' && p === '/usr/bin/java') {
      if (runQuiet('/usr/libexec/java_home', []) !== null) return p;
      continue;
    }
    return p;
  }
  return null;
}

function detectJavaDebug({ cwd } = {}) {
  const java = findJava();
  const jdtls = findJdtls(cwd);
  const jar = findJavaDebugJar();
  const missing = [];
  if (!java) missing.push('a Java runtime (JDK 21+, https://adoptium.net) was not found');
  if (!jdtls) missing.push('Eclipse JDT LS (jdtls) is not installed: brew install jdtls, or download it from https://github.com/eclipse-jdtls/eclipse.jdt.ls and put `jdtls` on PATH (or set AKRON_JDTLS)');
  if (!jar) {
    missing.push(`the java-debug plugin jar is not installed: install the "Debugger for Java" extension (vscjava.vscode-java-debug) in VS Code, or build https://github.com/microsoft/java-debug (./mvnw clean install) and copy com.microsoft.java.debug.plugin-<version>.jar to ${path.join(adaptersHome(), 'java-debug')} (or set AKRON_JAVA_DEBUG_JAR)`);
  }
  if (missing.length) return { available: false, error: `Java debugging needs jdtls + java-debug: ${missing.join('; ')}.` };
  return { available: true, command: jdtls, java, bundle: jar, detail: `java-debug ${path.basename(jar)} via jdtls (${jdtls})` };
}

// A process handle without stdout: jdtls' stdout is the LSP channel, not debug console output.
function quietProcHandle(proc) {
  const { EventEmitter } = require('events');
  const h = new EventEmitter();
  Object.defineProperty(h, 'exitCode', { get: () => proc.exitCode });
  Object.defineProperty(h, 'killed', { get: () => proc.killed });
  h.kill = (sig) => proc.kill(sig);
  h.isAlive = () => proc.exitCode == null && !proc.killed;
  proc.once('exit', (code, sig) => h.emit('exit', code, sig));
  return h;
}

async function startJavaDebug(det, { cwd, config, onOutput } = {}) {
  const { LspClient } = require('./lsp');
  const ws = cwd || process.cwd();
  const dataDir = path.join(adaptersHome(), 'java-debug', 'workspaces', require('crypto').createHash('sha1').update(ws).digest('hex').slice(0, 12));
  const env = { ...process.env };
  if (det.java && !env.JAVA_HOME) env.JAVA_HOME = path.dirname(path.dirname(det.java));
  const lsp = new LspClient('java-debug', det.command, ['-data', dataDir], ws, null, { env, initOptions: { bundles: [det.bundle] } });
  await lsp.start();
  const proc = lsp.proc;
  const fail = (msg) => { try { proc && proc.kill(); } catch (_) {} return new Error(msg); };
  let port;
  try {
    port = await lsp._sendRequest('workspace/executeCommand', { command: 'vscode.java.startDebugSession', arguments: [] }, 60000);
  } catch (err) {
    throw fail(`jdtls did not start the java-debug server (${err.message}). Check that ${path.basename(det.bundle)} matches your jdtls version.`);
  }
  if (!(Number(port) > 0)) throw fail('jdtls did not return a java-debug port (is the java-debug bundle loaded?)');
  // vscode-java-debug resolves classPaths / modulePaths through jdtls before "launch"; do the same.
  let launchPatch = null;
  const c = config || {};
  if (c.request !== 'attach' && c.mainClass && !c.classPaths && !c.modulePaths) {
    try {
      const res = await lsp._sendRequest('workspace/executeCommand', { command: 'vscode.java.resolveClasspath', arguments: [c.mainClass, c.projectName || null] }, 60000);
      if (Array.isArray(res)) launchPatch = { modulePaths: res[0] || [], classPaths: res[1] || [] };
    } catch (err) {
      if (onOutput) onOutput(`java-debug: could not resolve the classpath for ${c.mainClass}: ${err.message}\n`, 'stderr');
    }
  }
  const handle = quietProcHandle(proc);
  const client = await connectTcp({ port: Number(port), timeoutMs: 10000, isAlive: handle.isAlive, name: 'java-debug' })
    .catch((err) => { throw fail(err.message); });
  return { client, proc: handle, detail: det.detail, launchPatch };
}

const ADAPTERS = {
  'js-debug': { id: 'js-debug', label: 'JavaScript / TypeScript (js-debug)', languages: ['javascript', 'typescript'], adapterID: 'pwa-node', detect: detectJsDebug },
  debugpy: { id: 'debugpy', label: 'Python (debugpy)', languages: ['python'], adapterID: 'debugpy', detect: detectDebugpy },
  delve: { id: 'delve', label: 'Go (delve)', languages: ['go'], adapterID: 'go', detect: detectDelve },
  codelldb: { id: 'codelldb', label: 'Rust / C / C++ (CodeLLDB)', languages: ['rust', 'c', 'cpp'], adapterID: 'lldb', detect: detectCodelldb },
  'java-debug': { id: 'java-debug', label: 'Java (java-debug via jdtls)', languages: ['java'], adapterID: 'java', detect: detectJavaDebug },
};

const detectCache = new Map();
function detectAdapter(id, opts = {}) {
  const a = ADAPTERS[id];
  if (!a) return { id, available: false, error: `Unknown debug adapter: ${id}` };
  const key = `${id}|${opts.cwd || ''}|${opts.config && (opts.config.python || opts.config.pythonPath) || ''}|${opts.listOnly ? 'list' : 'start'}`;
  const hit = detectCache.get(key);
  if (hit && Date.now() - hit.at < 30000 && !opts.fresh) return hit.value;
  let value;
  try { value = { id, label: a.label, languages: a.languages, ...a.detect(opts) }; } catch (err) {
    value = { id, label: a.label, languages: a.languages, available: false, error: err.message };
  }
  detectCache.set(key, { at: Date.now(), value });
  return value;
}

function listAdapters(opts = {}) {
  return Object.keys(ADAPTERS).map((id) => {
    const d = detectAdapter(id, { ...opts, listOnly: true }); // a listing never runs the folder's own interpreter (d1)
    return { id, label: d.label, languages: d.languages, available: !!d.available, detail: d.detail || '', error: d.error || '' };
  });
}

function spawnAdapterProcess(command, args, { cwd, env, onOutput } = {}) {
  const fullEnv = { ...process.env, ...(env || {}) };
  delete fullEnv.ELECTRON_RUN_AS_NODE;
  const proc = spawn(command, args, {
    cwd: cwd && fs.existsSync(cwd) ? cwd : undefined,
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: fullEnv,
  });
  let alive = true;
  proc.once('exit', () => { alive = false; });
  proc.once('error', () => { alive = false; });
  proc.isAlive = () => alive;
  if (proc.stderr && onOutput) proc.stderr.on('data', (d) => onOutput(String(d), 'stderr'));
  return proc;
}

// Wait until `proc` prints a line matching `re` on stdout or stderr.
function waitForOutput(proc, re, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (d) => {
      buf += String(d);
      const m = re.exec(buf);
      if (m) { cleanup(); resolve(m); }
    };
    const onExit = (code) => { cleanup(); reject(new Error(`Debug adapter exited (${code}) before it was ready. ${buf.trim().slice(-400)}`)); };
    const onErr = (err) => { cleanup(); reject(err); };
    const timer = setTimeout(() => { cleanup(); resolve(null); }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      proc.stdout && proc.stdout.removeListener('data', onData);
      proc.stderr && proc.stderr.removeListener('data', onData);
      proc.removeListener('exit', onExit);
      proc.removeListener('error', onErr);
    };
    proc.stdout && proc.stdout.on('data', onData);
    proc.stderr && proc.stderr.on('data', onData);
    proc.once('exit', onExit);
    proc.once('error', onErr);
  });
}

// Start the adapter and return { client, proc, connectChild?, detail }.
// connectChild() opens another connection for js-debug child sessions.
async function startAdapter(id, { cwd, config, onOutput } = {}) {
  const det = detectAdapter(id, { cwd, config });
  if (!det.available) {
    const err = new Error(det.error || `${id} is not available`);
    err.missingAdapter = id;
    throw err;
  }
  if (id === 'debugpy') {
    const proc = spawnAdapterProcess(det.command, det.args, { cwd, env: det.env, onOutput });
    await new Promise((resolve, reject) => {
      proc.once('spawn', resolve);
      proc.once('error', (e) => reject(new Error(`Could not start debugpy: ${e.message}`)));
    });
    const client = fromProcess(proc, { name: 'debugpy' });
    return { client, proc, detail: det.detail };
  }
  if (id === 'java-debug') return startJavaDebug(det, { cwd, config, onOutput });
  const port = await freePort();
  let proc;
  let ready = null;
  if (id === 'js-debug') {
    proc = spawnAdapterProcess(det.command, [det.server, String(port), '127.0.0.1'], { cwd, onOutput });
    ready = /listening at/i;
  } else if (id === 'delve') {
    proc = spawnAdapterProcess(det.command, ['dap', '--listen', `127.0.0.1:${port}`], { cwd, onOutput });
    ready = /listening at/i;
  } else if (id === 'codelldb') {
    proc = spawnAdapterProcess(det.command, ['--port', String(port)], { cwd, onOutput });
  }
  if (ready) await waitForOutput(proc, ready, 8000);
  const connect = (name) => connectTcp({ port, timeoutMs: 10000, isAlive: proc.isAlive, name });
  const client = await connect(id).catch((err) => { try { proc.kill(); } catch (_) {} throw err; });
  return {
    client,
    proc,
    detail: det.detail,
    connectChild: id === 'js-debug' ? () => connect(`${id}:child`) : null,
  };
}

module.exports = {
  ADAPTERS,
  detectAdapter,
  listAdapters,
  startAdapter,
  findOnPath,
};
