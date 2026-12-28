'use strict';
/**
 * Pluggable LSP bridge. Server selection comes from the declarative registry in
 * ./lsp-registry.js (langId -> [{ bin, args, installCmd, rootPatterns }]).
 * One process per (project root, server id); documents are tracked here so versions stay
 * monotonic whoever sends didOpen / didChange, and requests can carry `syncText` to make
 * the server see the editor's current buffer before answering (completion on '.').
 *
 * Nothing here installs anything: a missing server is reported with its install hint and
 * dep-manager runs the installCmd only on an explicit user click (lspInstall).
 */
const { spawn } = require('child_process');
const path = require('path');
const { pathToFileURL, fileURLToPath } = require('url');
const registry = require('./lsp-registry');
const parts = require('../parts');
const lifecycle = require('../lifecycle');

const INIT_TIMEOUT_MS = 45000;
const REQUEST_TIMEOUT_MS = 10000;
const MISS_TTL_MS = 20000;
const MAX_CLIENTS = 12;
const SHUTDOWN_TIMEOUT_MS = 1500; // wait this long for the `shutdown` reply before sending `exit`
const EXIT_GRACE_MS = 500;        // then this long for the server to leave by itself before killTree

function writeFrameTo(proc, obj) {
  if (!proc || !proc.stdin || !proc.stdin.writable) return false;
  const json = JSON.stringify(obj);
  try { proc.stdin.write(`Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`, 'utf8'); } catch (_) { return false; }
  return true;
}

/** Split complete LSP frames off `buf`. Returns { msgs, rest }. */
function parseFrames(buf) {
  const msgs = [];
  for (;;) {
    const sep = buf.indexOf('\r\n\r\n');
    if (sep < 0) break;
    const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, sep).toString('ascii'));
    if (!m) { buf = buf.subarray(sep + 4); continue; }
    const len = parseInt(m[1], 10);
    if (buf.length < sep + 4 + len) break;
    try { msgs.push(JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString('utf8'))); } catch (_) {}
    buf = buf.subarray(sep + 4 + len);
  }
  return { msgs, rest: buf };
}

function procAlive(proc) {
  return !!proc && proc.exitCode == null && proc.signalCode == null;
}

/** End a server process and its whole tree (Windows `shell: true` .cmd servers run under cmd.exe). */
function killServerTree(proc) {
  if (!procAlive(proc)) return;
  if (Number(proc.pid) > 0) {
    try { lifecycle.killTree(proc, { graceMs: 1500 }); return; } catch (_) {}
  }
  try { proc.kill(); } catch (_) {}
}

/**
 * The LSP exit sequence: `shutdown` request (short timeout), `exit` notification, close stdin,
 * then kill the process tree if it is still there. Resolves once `exit` has been sent.
 */
function shutdownServer(proc, { graceful = true, timeoutMs = SHUTDOWN_TIMEOUT_MS, exitGraceMs = EXIT_GRACE_MS } = {}) {
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    let buf = Buffer.alloc(0);
    const id = `akron-shutdown-${Date.now().toString(36)}`;
    const onData = (chunk) => {
      buf = Buffer.concat([buf, Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))]);
      const r = parseFrames(buf);
      buf = r.rest;
      if (r.msgs.some((m) => m && m.id === id && !m.method)) finish();
    };
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      try { proc.stdout && proc.stdout.removeListener('data', onData); } catch (_) {}
      try { proc.removeListener('close', finish); } catch (_) {}
      writeFrameTo(proc, { jsonrpc: '2.0', method: 'exit' });
      try { proc.stdin && proc.stdin.end(); } catch (_) {}
      if (procAlive(proc)) {
        const t = setTimeout(() => killServerTree(proc), exitGraceMs);
        if (t && t.unref) t.unref();
      }
      resolve();
    };
    if (!graceful || !procAlive(proc) || !writeFrameTo(proc, { jsonrpc: '2.0', id, method: 'shutdown' })) { finish(); return; }
    try { proc.stdout && proc.stdout.on('data', onData); } catch (_) {}
    try { proc.once('close', finish); } catch (_) {}
    timer = setTimeout(finish, timeoutMs);
    if (timer && timer.unref) timer.unref();
  });
}

// Test hooks / overrides: { lspRoot, env, platform, wellKnown }
let resolveOpts = {};
function configure(opts) {
  resolveOpts = { ...(opts || {}) };
  missCache.clear();
  hitCache.clear();
}

const CAPABILITY_FOR_METHOD = {
  'textDocument/completion': 'completionProvider',
  'completionItem/resolve': ['completionProvider', 'resolveProvider'],
  'textDocument/hover': 'hoverProvider',
  'textDocument/signatureHelp': 'signatureHelpProvider',
  'textDocument/definition': 'definitionProvider',
  'textDocument/typeDefinition': 'typeDefinitionProvider',
  'textDocument/implementation': 'implementationProvider',
  'textDocument/references': 'referencesProvider',
  'textDocument/documentSymbol': 'documentSymbolProvider',
  'textDocument/formatting': 'documentFormattingProvider',
  'textDocument/rangeFormatting': 'documentRangeFormattingProvider',
  'textDocument/rename': 'renameProvider',
  'textDocument/prepareRename': ['renameProvider', 'prepareProvider'],
  'textDocument/codeAction': 'codeActionProvider',
};

const CLIENT_CAPABILITIES = {
  general: { positionEncodings: ['utf-16'] },
  window: { workDoneProgress: true, showMessage: {} },
  workspace: {
    configuration: true,
    workspaceFolders: true,
    didChangeConfiguration: { dynamicRegistration: false },
    applyEdit: false,
    symbol: {},
  },
  textDocument: {
    synchronization: { didSave: true, willSave: false, willSaveWaitUntil: false, dynamicRegistration: false },
    publishDiagnostics: { relatedInformation: true, tagSupport: { valueSet: [1, 2] }, versionSupport: false },
    completion: {
      contextSupport: true,
      completionItem: {
        snippetSupport: true,
        commitCharactersSupport: true,
        documentationFormat: ['markdown', 'plaintext'],
        deprecatedSupport: true,
        preselectSupport: true,
        insertReplaceSupport: true,
        labelDetailsSupport: true,
        tagSupport: { valueSet: [1] },
        resolveSupport: { properties: ['documentation', 'detail', 'additionalTextEdits'] },
      },
      completionItemKind: { valueSet: Array.from({ length: 25 }, (_, i) => i + 1) },
    },
    hover: { contentFormat: ['markdown', 'plaintext'] },
    signatureHelp: { signatureInformation: { documentationFormat: ['markdown', 'plaintext'], parameterInformation: { labelOffsetSupport: true } } },
    definition: { linkSupport: true },
    typeDefinition: { linkSupport: true },
    implementation: { linkSupport: true },
    references: {},
    documentSymbol: { hierarchicalDocumentSymbolSupport: true, symbolKind: { valueSet: Array.from({ length: 26 }, (_, i) => i + 1) } },
    formatting: {},
    rangeFormatting: {},
    rename: { prepareSupport: true },
    codeAction: {},
  },
};

function getSetting(settings, section) {
  if (!settings) return null;
  if (!section) return settings;
  let cur = settings;
  for (const k of String(section).split('.')) {
    if (cur && typeof cur === 'object' && k in cur) cur = cur[k];
    else return null;
  }
  return cur;
}

class LspClient {
  constructor(id, command, args, cwd, onDiagnostics, opts = {}) {
    this.id = id;
    this.command = command;
    this.args = args || [];
    this.cwd = cwd;
    this.onDiagnostics = onDiagnostics;
    this.env = opts.env || process.env;
    this.initOptions = opts.initOptions;
    this.settings = opts.settings;
    this.serverId = opts.serverId || 'custom';
    this.onExit = opts.onExit || null;
    // How long `initialize` may take (tests pass a short one).
    this.initTimeoutMs = Number(opts.initTimeoutMs) > 0 ? Number(opts.initTimeoutMs) : INIT_TIMEOUT_MS;
    this.proc = null;
    this.nextReqId = 1;
    this.pending = new Map();
    this.buf = Buffer.alloc(0);
    this.initialized = false;
    this.initPromise = null;
    this.capabilities = {};
    this.docs = new Map(); // uri -> { version, text, languageId }
    this.stderrTail = '';
    this.lastUsed = Date.now();
  }

  start() {
    if (this.initPromise) return this.initPromise;
    let spawnFailed = false;
    const initPromise = new Promise((resolve, reject) => {
      try {
        this.proc = spawn(this.command, this.args, {
          cwd: this.cwd,
          env: this.env,
          windowsHide: true,
          shell: process.platform === 'win32' && /\.(cmd|bat)$/i.test(this.command),
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (e) {
        // The executor runs before `initPromise` is stored, so flag it instead of clearing here
        // (clearing here was overwritten by the assignment and left a rejected promise cached).
        spawnFailed = true;
        this.proc = null;
        return reject(e);
      }
      const proc = this.proc;
      if (Number(proc.pid) > 0) { try { lifecycle.track(proc, 'lsp:' + this.serverId); } catch (_) {} }
      proc.stdout.on('data', (chunk) => { if (this.proc === proc) this._onStdout(chunk); });
      // Drain stderr: a full pipe blocks chatty servers (jdtls, rust-analyzer).
      if (proc.stderr) proc.stderr.on('data', (c) => { this.stderrTail = (this.stderrTail + c.toString('utf8')).slice(-4000); });
      if (proc.stdin) proc.stdin.on('error', () => {});
      proc.on('error', (err) => {
        // A stopped process's late error must not reject a newer process's requests.
        if (this.proc !== proc) return;
        for (const [, p] of this.pending) p.reject(err);
        this.pending.clear();
      });
      proc.on('close', () => {
        // Only the live process may tear down state. A process that stop() already detached
        // (this.proc is null, or a newer process after a fresh start()) closes as a no-op:
        // stop() rejected its pending requests and cleared state, and it must not run onExit
        // or wipe a newer process's initPromise/docs.
        if (this.proc !== proc) return;
        const tail = this.stderrTail.trim().split('\n').slice(-3).join(' ').slice(0, 300);
        for (const [, p] of this.pending) p.reject(new Error('LSP server closed' + (tail ? ': ' + tail : '')));
        this.pending.clear();
        this.initialized = false;
        this.initPromise = null;
        this.docs.clear();
        if (this.proc === proc) this.proc = null;
        if (typeof this.onExit === 'function') this.onExit(this);
      });
      const rootUri = pathToFileURL(this.cwd).toString();
      const params = {
        processId: process.pid,
        clientInfo: { name: 'Akron Code' },
        rootPath: this.cwd,
        rootUri,
        workspaceFolders: [{ uri: rootUri, name: path.basename(this.cwd) || this.cwd }],
        capabilities: CLIENT_CAPABILITIES,
      };
      if (this.initOptions !== undefined) params.initializationOptions = this.initOptions;
      this._sendRequest('initialize', params, this.initTimeoutMs).then((res) => {
        this.capabilities = (res && res.capabilities) || {};
        this.initialized = true;
        this._sendNotification('initialized', {});
        if (this.settings) this._sendNotification('workspace/didChangeConfiguration', { settings: this.settings });
        resolve(res);
      }).catch((e) => {
        // Only clear the cached promise if it is still ours: after stop() + a fresh start(),
        // the old initialize rejection settles late and must not wipe the NEW initPromise
        // (that let a second start() spawn a duplicate server).
        if (this.proc === proc) {
          // Hunt 53: a server that never answered (or refused) `initialize` but is still running
          // must not be left behind. stop() detaches it, clears initPromise and ends the process
          // (`exit`, stdin closed, then killTree); otherwise the next start() (notify/request
          // retry) spawned a second server and the first one lived on until the app quit.
          if (procAlive(proc)) this.stop();
          else this.initPromise = null;
        }
        reject(e);
      });
    });
    if (!spawnFailed) this.initPromise = initPromise;
    return initPromise;
  }

  supports(method) {
    const cap = CAPABILITY_FOR_METHOD[method];
    if (!cap) return true;
    const caps = this.capabilities || {};
    if (Array.isArray(cap)) {
      const outer = caps[cap[0]];
      return !!(outer && typeof outer === 'object' && outer[cap[1]]);
    }
    return !!caps[cap];
  }

  _onStdout(chunk) {
    this.buf = Buffer.concat([this.buf, chunk]);
    for (;;) {
      const sep = this.buf.indexOf('\r\n\r\n');
      if (sep < 0) break;
      const header = this.buf.subarray(0, sep).toString('ascii');
      const m = /Content-Length:\s*(\d+)/i.exec(header);
      if (!m) {
        this.buf = this.buf.subarray(sep + 4);
        continue;
      }
      const len = parseInt(m[1], 10);
      const bodyStart = sep + 4;
      if (this.buf.length < bodyStart + len) break;
      const bodyStr = this.buf.subarray(bodyStart, bodyStart + len).toString('utf8');
      this.buf = this.buf.subarray(bodyStart + len);
      let msg;
      try { msg = JSON.parse(bodyStr); } catch (_) { continue; }
      // `null`, numbers and strings are valid JSON but not JSON-RPC messages; one bad frame (or a throwing
      // diagnostics sink, e.g. a destroyed window) must not escape the stdout handler.
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) continue;
      try { this._dispatch(msg); } catch (_) {}
    }
  }

  _dispatch(msg) {
    if (msg.id != null && !msg.method) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message || 'LSP error'));
      else p.resolve(msg.result);
      return;
    }
    if (msg.id != null && msg.method) {
      this._answerServerRequest(msg);
      return;
    }
    if (msg.method === 'textDocument/publishDiagnostics' && msg.params && typeof this.onDiagnostics === 'function') {
      let filePath = msg.params.uri || '';
      try { if (filePath.startsWith('file://')) filePath = fileURLToPath(filePath); } catch (_) {}
      this.onDiagnostics({
        serverId: this.id,
        file: filePath,
        uri: msg.params.uri,
        diagnostics: Array.isArray(msg.params.diagnostics) ? msg.params.diagnostics : [],
      });
    }
  }

  // Servers block on some of their own requests (pyright waits for workspace/configuration).
  _answerServerRequest(msg) {
    const reply = (result) => this._writeFrame({ jsonrpc: '2.0', id: msg.id, result });
    const p = msg.params || {};
    switch (msg.method) {
      case 'workspace/configuration':
        return reply((Array.isArray(p.items) ? p.items : []).map((it) => getSetting(this.settings, it && it.section)));
      case 'workspace/workspaceFolders': {
        const uri = pathToFileURL(this.cwd).toString();
        return reply([{ uri, name: path.basename(this.cwd) || this.cwd }]);
      }
      case 'client/registerCapability':
      case 'client/unregisterCapability':
      case 'window/workDoneProgress/create':
      case 'window/showMessageRequest':
      case 'window/showDocument':
        return reply(null);
      case 'workspace/applyEdit':
        return reply({ applied: false, failureReason: 'Not supported by Akron Code' });
      default:
        return this._writeFrame({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Method not found: ' + msg.method } });
    }
  }

  _writeFrame(obj) {
    if (!this.proc || !this.proc.stdin || !this.proc.stdin.writable) return false;
    const json = JSON.stringify(obj);
    const frame = `Content-Length: ${Buffer.byteLength(json, 'utf8')}\r\n\r\n${json}`;
    try { this.proc.stdin.write(frame, 'utf8'); } catch (_) { return false; }
    return true;
  }

  _sendRequest(method, params, timeoutMs = REQUEST_TIMEOUT_MS) {
    const id = this.nextReqId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          this._sendNotification('$/cancelRequest', { id });
          reject(new Error(`LSP ${method} timeout`));
        }
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      if (!this._writeFrame({ jsonrpc: '2.0', id, method, params })) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('LSP stdin not writable'));
      }
    });
  }

  _sendNotification(method, params) {
    this._writeFrame({ jsonrpc: '2.0', method, params });
  }

  // ---- Document sync (full text; versions owned here) ----

  syncDocument(uri, languageId, text) {
    if (typeof text !== 'string') return;
    const doc = this.docs.get(uri);
    if (!doc) {
      this.docs.set(uri, { version: 1, text, languageId });
      this._sendNotification('textDocument/didOpen', { textDocument: { uri, languageId, version: 1, text } });
      return;
    }
    if (doc.text === text) return;
    doc.version += 1;
    doc.text = text;
    this._sendNotification('textDocument/didChange', { textDocument: { uri, version: doc.version }, contentChanges: [{ text }] });
  }

  closeDocument(uri) {
    if (!this.docs.has(uri)) return;
    this.docs.delete(uri);
    this._sendNotification('textDocument/didClose', { textDocument: { uri } });
  }

  async notify(method, params) {
    await this.start();
    this.lastUsed = Date.now();
    const td = (params && params.textDocument) || {};
    const uri = td.uri;
    if (uri && method === 'textDocument/didOpen') return this.syncDocument(uri, td.languageId, td.text);
    if (uri && method === 'textDocument/didChange') {
      const changes = Array.isArray(params.contentChanges) ? params.contentChanges : [];
      const full = changes.length ? changes[changes.length - 1] : null;
      if (full && typeof full.text === 'string' && !full.range) return this.syncDocument(uri, td.languageId, full.text);
    }
    if (uri && method === 'textDocument/didClose') return this.closeDocument(uri);
    if (uri && method === 'textDocument/didSave') {
      if (!this.docs.has(uri)) return undefined;
      if (typeof params.text === 'string') this.syncDocument(uri, td.languageId, params.text);
    }
    this._sendNotification(method, params);
    return undefined;
  }

  async request(method, params) {
    await this.start();
    this.lastUsed = Date.now();
    return this._sendRequest(method, params);
  }

  /** Polite LSP shutdown (`shutdown` → `exit` → close stdin), then kill the tree. Returns a promise. */
  stop() {
    const proc = this.proc;
    const wasInitialized = this.initialized;
    this.proc = null;
    this.initialized = false;
    this.initPromise = null;
    this.docs.clear();
    this.buf = Buffer.alloc(0);
    for (const [, p] of this.pending) { try { p.reject(new Error('LSP server stopped')); } catch (_) {} }
    this.pending.clear();
    if (!proc) return Promise.resolve();
    return shutdownServer(proc, { graceful: wasInitialized });
  }
}

const activeClients = new Map(); // `${root}|${serverId}` -> LspClient
const latestDiagnostics = new Map(); // resolved filePath -> diagnostics[]
const missCache = new Map(); // `${cwd}|${langId}` -> { until, info }
const hitCache = new Map(); // `${cwd}|${langId}|${dir}` -> { until, info } (skips binary + root lookups)
const diagListeners = new Map(); // client key -> latest renderer callback (the window that talked to it last)

function recordDiagnostics(filePath, diags) {
  if (!filePath) return;
  try {
    const abs = path.resolve(String(filePath));
    latestDiagnostics.set(abs, Array.isArray(diags) ? diags.slice(0, 50) : []);
  } catch (_) {}
}

function getDiagnosticsForFile(filePath) {
  if (!filePath) return [];
  try {
    return latestDiagnostics.get(path.resolve(String(filePath))) || [];
  } catch (_) {
    return [];
  }
}

function clearMissCache() { missCache.clear(); hitCache.clear(); }

/** What has to be fetched for this language: its server, and Node to run it (parts.js). [] when it is all here. */
function partsFor(resolved) {
  if (process.env.AKRON_BUNDLED_LSP_ROOT === '') return [];
  const id = resolved.server || resolved.needsApproval ? '' : resolved.candidates.map((c) => parts.idOfServer(c.id)).find((x) => x && parts.missing(x)) || '';
  const node = parts.forScripts().length > 0 && parts.missing('node') && (id || (resolved.binPath && parts.idOfScript(resolved.binPath) === 'node'));
  return [...(node ? ['node'] : []), ...(id ? [id] : [])];
}

function installInfo(server) {
  const plan = registry.buildInstallPlan(server.installCmd, resolveOpts);
  return {
    serverId: server.id,
    name: server.name,
    bin: server.bin,
    installable: !!plan.ok,
    install: plan.display || plan.error || '',
    url: plan.url || '',
  };
}

/** Per-language availability (cheap: one listing per search folder for all languages, never installs). */
function lspStatus(cwd) {
  const out = {};
  const opts = { ...resolveOpts, lookup: registry.createLookup(cwd, resolveOpts) };
  for (const langId of registry.listLanguages()) {
    const r = registry.resolveServer(langId, cwd, opts);
    const server = r.server || (r.candidates && r.candidates[0]);
    let running = false;
    if (server) {
      for (const c of activeClients.values()) if (c.serverId === server.id && c.initialized) running = true;
    }
    out[langId] = {
      available: !!r.binPath,
      binary: r.binPath,
      server: server ? server.id : null,
      running,
      ...(r.binPath || !server ? {} : { missing: installInfo(server) }),
    };
  }
  return out;
}

/** Every registry server with install state, for the 1-click install UI. */
function lspServers(cwd) {
  const opts = { ...resolveOpts, lookup: registry.createLookup(cwd, resolveOpts) };
  return registry.listServers().map((s) => {
    const binPath = registry.findBinary(s.bin, cwd, opts);
    let running = false;
    for (const c of activeClients.values()) if (c.serverId === s.id && c.initialized) running = true;
    return { ...installInfo(s), languages: s.languages, installed: !!binPath, path: binPath || '', running };
  });
}

function evictIfNeeded() {
  if (activeClients.size < MAX_CLIENTS) return;
  let oldestKey = null;
  let oldest = Infinity;
  for (const [k, c] of activeClients) if (c.lastUsed < oldest) { oldest = c.lastUsed; oldestKey = k; }
  if (oldestKey) {
    activeClients.get(oldestKey).stop();
    activeClients.delete(oldestKey);
  }
}

const startingClients = new Map();

function startClient(key, factory) {
  // Concurrent callers for one key share a single start, so a failed init cannot make two of them
  // each build a replacement client (one of which used to be orphaned outside the map).
  const inflight = startingClients.get(key);
  if (inflight) return inflight;
  const p = startClientOnce(key, factory).finally(() => {
    if (startingClients.get(key) === p) startingClients.delete(key);
  });
  startingClients.set(key, p);
  return p;
}

async function startClientOnce(key, factory) {
  if (activeClients.has(key)) {
    const existing = activeClients.get(key);
    try {
      await existing.start();
      return { ok: true, client: existing };
    } catch (_) {
      existing.stop();
      if (activeClients.get(key) === existing) activeClients.delete(key);
    }
  }
  evictIfNeeded();
  const client = factory();
  activeClients.set(key, client);
  try {
    await client.start();
    return { ok: true, client };
  } catch (e) {
    if (activeClients.get(key) === client) activeClients.delete(key);
    client.stop();
    return { ok: false, error: e.message || String(e) };
  }
}

/**
 * Make sure the server for `language` (and `file`, used for extension mapping and root
 * detection) is running. Returns { ok, available, running, key, langId, serverId, ... }.
 */
async function lspEnsure(cwd, language, onDiagnostics, customCommand, file) {
  const workspace = path.resolve(cwd || process.cwd());
  const sinkFor = (key) => (evt) => {
    if (evt && evt.file) recordDiagnostics(evt.file, evt.diagnostics);
    const cb = diagListeners.get(key);
    if (typeof cb === 'function') cb(evt);
  };
  if (customCommand && customCommand.command) {
    const key = `${workspace}|custom:${customCommand.command}`;
    if (typeof onDiagnostics === 'function') diagListeners.set(key, onDiagnostics);
    const res = await startClient(key, () => new LspClient(key, customCommand.command, customCommand.args || [], workspace, sinkFor(key), {
      serverId: 'custom',
      onExit: (c) => { if (activeClients.get(key) === c) activeClients.delete(key); },
    }));
    return res.ok ? { ok: true, available: true, running: true, key } : { ok: false, available: true, error: res.error };
  }

  const langId = registry.normalizeLanguage(language, file);
  if (!langId) {
    return { ok: true, available: false, language, reason: 'No LSP configured for this language (built-in Monaco intelligence active)' };
  }
  const missKey = `${workspace}|${langId}`;
  const miss = missCache.get(missKey);
  if (miss && miss.until > Date.now()) return miss.info;
  const hitKey = `${missKey}|${file ? path.dirname(path.resolve(String(file))) : ''}`;
  const hit = hitCache.get(hitKey);
  if (hit && hit.until > Date.now()) {
    const c = activeClients.get(hit.info.key);
    if (c && c.initialized) {
      if (typeof onDiagnostics === 'function') diagListeners.set(hit.info.key, onDiagnostics);
      return hit.info;
    }
  }

  const resolved = registry.resolveServer(langId, workspace, resolveOpts);
  const wish = partsFor(resolved);
  if (wish.length) {
    const no = parts.failed(wish[0]);
    if (!no) { parts.needAll(wish).finally(clearMissCache); return { ok: true, available: false, language, langId, fetching: true }; }
    if (!resolved.server && ['off', 'offline', 'ENOSPC'].includes(no.code)) return { ok: true, available: false, language, langId, reason: no.error };
  }
  if (!resolved.server) {
    const first = resolved.candidates[0];
    const info = {
      ok: true,
      available: false,
      language,
      langId,
      reason: `${first ? first.bin : langId} not found (workspace node_modules/.bin, PATH, ~/.autobot/lsp-servers)`,
      missing: first ? installInfo(first) : null,
      alternatives: resolved.candidates.slice(1).map(installInfo),
    };
    missCache.set(missKey, { until: Date.now() + MISS_TTL_MS, info });
    return info;
  }

  const { server, binPath } = resolved;
  let root = registry.detectRoot(file, workspace, server.rootPatterns);
  if (workspace && file) {
    // Outside the workspace: reuse a running server of this id (e.g. the monorepo package that opened the
    // file) instead of starting another one of hundreds of MB.
    const ws = path.resolve(workspace);
    const fdir = path.dirname(path.resolve(String(file)));
    if (!(fdir === ws || fdir.startsWith(ws + path.sep)) && registry.isDependencyPath(file)) {
      for (const [k, c] of activeClients) {
        if (!k.endsWith(`|${server.id}`)) continue;
        const r = k.slice(0, k.length - server.id.length - 1);
        if (r === ws || r.startsWith(ws + path.sep)) { root = r; break; }
      }
    }
  }
  const key = `${root}|${server.id}`;
  const lspRoot = resolveOpts.lspRoot || registry.defaultLspRoot();
  const launch = registry.launchSpec(server, { root, workspace, lspRoot });
  if (typeof onDiagnostics === 'function') diagListeners.set(key, onDiagnostics);
  const res = await startClient(key, () => new LspClient(key, binPath, launch.args, root, sinkFor(key), {
    serverId: server.id,
    env: registry.serverEnv(binPath, { ...resolveOpts, lspRoot }),
    initOptions: launch.initOptions,
    settings: launch.settings,
    onExit: (c) => { if (activeClients.get(key) === c) activeClients.delete(key); },
  }));
  if (!res.ok) return { ok: false, available: true, langId, serverId: server.id, error: res.error };
  const info = { ok: true, available: true, running: true, key, langId, serverId: server.id, root, binary: binPath };
  hitCache.set(hitKey, { until: Date.now() + 30000, info });
  return info;
}

function prepareParams(params, langId) {
  const fixed = { ...(params || {}) };
  const file = fixed.file;
  const uri = file ? pathToFileURL(path.resolve(file)).toString() : (fixed.textDocument && fixed.textDocument.uri) || fixed.uri;
  delete fixed.file;
  const syncText = fixed.syncText;
  delete fixed.syncText;
  if (fixed.textDocument) {
    fixed.textDocument = { ...fixed.textDocument, uri };
    if (fixed.textDocument.languageId !== undefined || 'text' in fixed.textDocument) {
      fixed.textDocument.languageId = registry.lspLanguageIdFor(langId, file) || fixed.textDocument.languageId;
    }
  }
  return { fixed, uri, file, syncText };
}

async function lspNotify(cwd, language, method, params, onDiagnostics) {
  const file = params && params.file;
  const ensured = await lspEnsure(cwd, language, onDiagnostics, null, file);
  if (!ensured.ok || !ensured.available || !ensured.key) return ensured;
  const client = activeClients.get(ensured.key);
  if (!client) return { ok: false, error: 'LSP client unavailable' };
  const { fixed, uri } = prepareParams(params, ensured.langId);
  // IdeWorkbench sends didSave / didClose as { file } only.
  if (uri && !fixed.textDocument && String(method).startsWith('textDocument/')) fixed.textDocument = { uri };
  if (fixed.textDocument && !fixed.textDocument.languageId) {
    fixed.textDocument.languageId = registry.lspLanguageIdFor(ensured.langId, file);
  }
  await client.notify(method, fixed);
  return { ok: true, uri };
}

async function lspRequest(cwd, language, method, params, onDiagnostics) {
  const file = params && params.file;
  const ensured = await lspEnsure(cwd, language, onDiagnostics, null, file);
  if (!ensured.ok || !ensured.available || !ensured.key) return ensured;
  const client = activeClients.get(ensured.key);
  if (!client) return { ok: false, error: 'LSP client unavailable' };
  if (!client.supports(method)) return { ok: true, available: true, unsupported: true, result: null };
  const { fixed, uri, syncText } = prepareParams(params, ensured.langId);
  if (uri && typeof syncText === 'string') {
    client.syncDocument(uri, registry.lspLanguageIdFor(ensured.langId, file), syncText);
  } else if (uri && fixed.textDocument && !client.docs.has(uri)) {
    // Server (re)started without this document: ask the renderer to resend with syncText.
    return { ok: true, available: true, needsSync: true, result: null };
  }
  const result = await client.request(method, fixed);
  return { ok: true, result, serverId: ensured.serverId, triggerCharacters: completionTriggers(client) };
}

function completionTriggers(client) {
  const cp = client.capabilities && client.capabilities.completionProvider;
  return cp && Array.isArray(cp.triggerCharacters) ? cp.triggerCharacters : undefined;
}

/** Stop servers (all, or one server id) so the next request starts them fresh. */
function lspRestart(serverId) {
  for (const [k, c] of [...activeClients]) {
    if (!serverId || c.serverId === serverId) { c.stop(); activeClients.delete(k); }
  }
  missCache.clear();
  hitCache.clear();
  return { ok: true };
}

/**
 * Explicit, user-initiated install of a registry server through the dependency manager.
 * Only reachable from a user click (Settings → Runtimes, IDE palette).
 */
async function lspInstall(serverId, { depManager, onProgress } = {}) {
  const server = registry.findServerById(serverId);
  if (!server) return { ok: false, error: 'Unknown language server: ' + serverId };
  const part = depManager ? '' : parts.idOfServer(serverId);
  if (part && parts.missing(part)) {
    const got = await parts.needAll([...parts.forScripts(), part], { onNote: (message) => { if (onProgress && message) onProgress({ id: serverId, phase: 'install', message }); } });
    clearMissCache();
    const binPath = got.ok ? registry.findBinary(server.bin, null, resolveOpts) : '';
    if (binPath) return { ok: true, id: serverId, path: binPath };
    if (['off', 'offline', 'ENOSPC'].includes(got.code)) return { ok: false, id: serverId, error: got.error };
  }
  const dm = depManager || require('../dep-manager');
  const res = await dm.installRegistryServer(serverId, { onProgress });
  clearMissCache();
  return res;
}

function lspStopAll() {
  for (const [, c] of activeClients) c.stop();
  activeClients.clear();
}

module.exports = {
  _internal: { startClient, activeClients, shutdownServer, parseFrames },
  LspClient,
  configure,
  lspStatus,
  lspServers,
  lspEnsure,
  lspNotify,
  lspRequest,
  lspRestart,
  lspInstall,
  lspStopAll,
  clearMissCache,
  recordDiagnostics,
  getDiagnosticsForFile,
};
