'use strict';

// Debug sessions for the IDE. A session drives one debug adapter over DAP
// (see dap-client.js / dap-adapters.js), or, when js-debug / debugpy is not
// installed, falls back to the built-in Node inspector / pdb runner in
// debugger.js. Both kinds emit the same normalized events to the renderer:
//
//   { type: 'paused', sessionId, reason, threadId, frameId, file, line, frames, scopes }
//   { type: 'continued', sessionId, threadId }
//   { type: 'output', sessionId, category, text }
//   { type: 'breakpoints', sessionId, file, breakpoints: [{ line, verified, message }] }
//   { type: 'exited', sessionId, exitCode }
//   { type: 'terminated', sessionId }

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');
const adapters = require('./dap-adapters');
const launchConfig = require('./dap-launch-config');
const lifecycle = require('../lifecycle');

const sessions = new Map();

// What the agent's IdeDebug tool reads back after a step: the last pause of a
// session and a counter that moves on every pause (so it can wait for the next one).
function trackState(session, evt) {
  if (!evt) return;
  if (evt.type === 'paused') {
    session.pauseSeq = (session.pauseSeq || 0) + 1;
    session.lastPaused = { reason: evt.reason || '', description: evt.description || '', file: evt.file || '', line: evt.line || 0, frameId: evt.frameId, threadId: evt.threadId, frames: evt.frames || [], at: Date.now() };
  } else if (evt.type === 'continued') {
    session.lastPaused = null;
  }
}

function emitSafe(cb, evt) {
  if (typeof cb === 'function') {
    try { cb(evt); } catch (_) {}
  }
}

function normalizeVariable(v) {
  return {
    name: String(v.name),
    value: v.value == null ? '' : String(v.value),
    type: v.type || '',
    variablesReference: Number(v.variablesReference) || 0,
    evaluateName: v.evaluateName || '',
    namedVariables: v.namedVariables,
    indexedVariables: v.indexedVariables,
  };
}

function normalizeFrame(f) {
  const src = f.source || {};
  return {
    id: f.id,
    name: f.name || '(anonymous)',
    file: src.path || '',
    sourceName: src.name || (src.path ? path.basename(src.path) : ''),
    line: Number(f.line) || 0,
    column: Number(f.column) || 0,
    presentationHint: f.presentationHint || src.presentationHint || '',
  };
}

// Scopes of a frame, with the variables of the first cheap scope loaded.
async function loadScopes(client, frameId) {
  if (frameId == null) return [];
  const sc = await client.scopes(frameId);
  const scopes = (sc.scopes || []).map((s) => ({
    name: s.name,
    variablesReference: Number(s.variablesReference) || 0,
    expensive: !!s.expensive,
  }));
  const first = scopes.find((s) => !s.expensive && s.variablesReference > 0);
  if (first) {
    try {
      const vr = await client.variables(first.variablesReference);
      first.variables = (vr.variables || []).map(normalizeVariable);
    } catch (_) { first.variables = []; }
  }
  return scopes;
}

// The stopped -> stackTrace -> scopes -> variables round trip.
async function fetchPausedState(client, { threadId } = {}) {
  let tid = threadId;
  if (tid == null) {
    const th = await client.threads();
    tid = th.threads && th.threads[0] ? th.threads[0].id : 1;
  }
  const st = await client.stackTrace(tid, { startFrame: 0, levels: 60 });
  const frames = (st.stackFrames || []).map(normalizeFrame);
  // Top user frame: the first frame with a source on disk.
  const top = frames.find((f) => f.file && f.presentationHint !== 'subtle' && f.presentationHint !== 'deemphasize') || frames.find((f) => f.file) || frames[0] || null;
  let scopes = [];
  if (top) {
    try { scopes = await loadScopes(client, top.id); } catch (_) { scopes = []; }
  }
  return {
    threadId: tid,
    frames,
    frameId: top ? top.id : null,
    file: top ? top.file : '',
    line: top ? top.line : 0,
    scopes,
  };
}

// initialize -> launch/attach -> (initialized) -> setBreakpoints* ->
// setExceptionBreakpoints -> configurationDone -> launch response.
// launch is sent before configurationDone and answered after it on most
// adapters (debugpy), so it is not awaited until the end.
async function runLaunchSequence(client, {
  request = 'launch', config = {}, adapterID = 'akron', breakpointsByFile = {}, initTimeoutMs = 20000,
} = {}) {
  const initialized = client.waitForEvent('initialized', { timeout: 0 });
  initialized.catch(() => {});
  const capabilities = await client.initialize({ adapterID });
  const launchP = request === 'attach' ? client.attach(config) : client.launch(config);
  launchP.catch(() => {});
  await new Promise((resolve, reject) => {
    let done = false;
    const finish = (fn, v) => { if (!done) { done = true; clearTimeout(timer); fn(v); } };
    const timer = setTimeout(() => finish(reject, new Error('The debug adapter never sent "initialized"')), initTimeoutMs);
    if (timer.unref) timer.unref();
    initialized.then(() => finish(resolve), (err) => finish(reject, err));
    launchP.then(() => {}, (err) => finish(reject, err));
  });
  const breakpoints = {};
  for (const [file, bps] of Object.entries(breakpointsByFile || {})) {
    if (!bps || !bps.length) continue;
    try {
      const r = await client.setBreakpoints({ path: file, name: path.basename(file) }, bps);
      breakpoints[file] = (r.breakpoints || []).map((b, i) => ({ line: b.line || bps[i].line, verified: b.verified !== false, message: b.message || '' }));
    } catch (err) {
      breakpoints[file] = bps.map((b) => ({ line: b.line, verified: false, message: err.message }));
    }
  }
  if (Array.isArray(capabilities.exceptionBreakpointFilters)) {
    const filters = capabilities.exceptionBreakpointFilters.filter((f) => f && f.default).map((f) => f.filter);
    await client.setExceptionBreakpoints(filters).catch(() => {});
  }
  if (capabilities.supportsConfigurationDoneRequest) await client.configurationDone();
  await launchP;
  return { capabilities, breakpoints };
}

// [{ file, line, condition? }] -> { [absFile]: [{ line, condition? }] }
function groupBreakpoints(list) {
  const out = {};
  for (const bp of Array.isArray(list) ? list : []) {
    if (!bp || !bp.file) continue;
    const line = Number(bp.line);
    if (!Number.isFinite(line) || line < 1) continue;
    const file = path.resolve(String(bp.file));
    if (!out[file]) out[file] = [];
    if (out[file].some((b) => b.line === line)) continue;
    out[file].push({ line, ...(bp.condition ? { condition: String(bp.condition) } : {}), ...(bp.logMessage ? { logMessage: String(bp.logMessage) } : {}) });
  }
  return out;
}

function newSessionId() {
  return `dap_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

const STEP_ALIASES = { stepOver: 'next', stepInto: 'stepIn', resume: 'continue' };

class DapSession {
  constructor({ id, adapterId, adapterID, conn, onEvent, config, breakpointsByFile }) {
    this.id = id;
    this.kind = 'dap';
    this.adapterId = adapterId;
    this.adapterID = adapterID;
    this.conn = conn;
    if (conn && conn.proc && Number(conn.proc.pid) > 0) { try { lifecycle.track(conn.proc, 'dap:adapter'); } catch (_) {} }
    this.root = conn.client;
    this.children = [];
    this.active = conn.client;
    this.onEvent = onEvent;
    this.config = config;
    this.breakpointsByFile = breakpointsByFile || {};
    this.threadId = null;
    this.frameId = null;
    this.ended = false;
    this.wire(this.root, false);
    if (conn.proc) {
      if (conn.proc.stdout && conn.proc.stdout !== this.root.reader) {
        // A streaming decoder: a multibyte character split across two chunks must not become U+FFFD.
        const dec = new StringDecoder('utf8');
        conn.proc.stdout.on('data', (d) => { const text = Buffer.isBuffer(d) ? dec.write(d) : String(d); if (text) this.emit({ type: 'output', category: 'adapter', text }); });
      }
      conn.proc.once('exit', () => this.end());
    }
  }

  emit(evt) { trackState(this, evt); emitSafe(this.onEvent, { ...evt, sessionId: this.id }); }

  wire(client, isChild) {
    client.on('stopped', (body) => {
      this.active = client;
      this.handleStopped(client, body).catch((err) => this.emit({ type: 'output', category: 'stderr', text: `Could not read the paused state: ${err.message}\n` }));
    });
    client.on('continued', (body) => {
      if (body && body.threadId != null) this.threadId = body.threadId;
      this.emit({ type: 'continued', threadId: body && body.threadId });
    });
    client.on('output', (body) => {
      if (!body || body.category === 'telemetry' || body.output == null) return;
      this.emit({ type: 'output', category: body.category || 'console', text: String(body.output) });
    });
    client.on('breakpoint', (body) => {
      const bp = body && body.breakpoint;
      if (!bp) return;
      this.emit({ type: 'breakpointChanged', reason: body.reason, breakpoint: { line: bp.line, verified: bp.verified !== false, file: bp.source && bp.source.path, message: bp.message || '' } });
    });
    client.on('exited', (body) => this.emit({ type: 'exited', exitCode: body && body.exitCode }));
    client.on('terminated', () => {
      if (isChild) {
        this.children = this.children.filter((c) => c !== client);
        if (this.active === client) this.active = this.children[this.children.length - 1] || this.root;
        try { client.close('child terminated'); } catch (_) {}
        return;
      }
      this.end();
    });
    client.on('close', () => { if (!isChild) this.end(); });
    client.on('reverseRequest', (req, respond) => {
      if (req.command === 'startDebugging' && this.conn.connectChild) {
        respond({});
        this.startChild(req.arguments || {}).catch((err) => this.emit({ type: 'output', category: 'stderr', text: `Child debug session failed: ${err.message}\n` }));
        return;
      }
      respond(undefined, `Akron Code does not support "${req.command}"`);
    });
  }

  // js-debug: the root session asks for a child session per debuggee target.
  async startChild(args) {
    if (this.ended) return;
    const child = await this.conn.connectChild();
    if (this.ended) { try { child.close('session ended'); } catch (_) {} return; }
    const previousActive = this.active;
    this.children.push(child);
    this.active = child;
    this.wire(child, true);
    let res;
    try {
      res = await runLaunchSequence(child, {
        request: args.request === 'attach' ? 'attach' : 'launch',
        config: args.configuration || {},
        adapterID: this.adapterID,
        breakpointsByFile: this.breakpointsByFile,
      });
    } catch (err) {
      // A child that never launched must not stay the active target for continue/step/evaluate.
      this.children = this.children.filter((c) => c !== child);
      if (this.active === child) this.active = this.children.includes(previousActive) || previousActive === this.root ? previousActive : (this.children[this.children.length - 1] || this.root);
      try { child.close('child launch failed'); } catch (_) {}
      throw err;
    }
    if (this.ended) { try { child.close('session ended'); } catch (_) {} return; }
    for (const [file, bps] of Object.entries(res.breakpoints)) this.emit({ type: 'breakpoints', file, breakpoints: bps });
  }

  async handleStopped(client, body) {
    const state = await fetchPausedState(client, { threadId: body && body.threadId });
    this.threadId = state.threadId;
    this.frameId = state.frameId;
    this.emit({
      type: 'paused',
      reason: (body && body.reason) || 'pause',
      description: (body && (body.description || body.text)) || '',
      ...state,
    });
  }

  async threadIdFor(args) {
    if (args && args.threadId != null) return args.threadId;
    if (this.threadId != null) return this.threadId;
    const th = await this.active.threads();
    return th.threads && th.threads[0] ? th.threads[0].id : 1;
  }

  async command(commandRaw, args = {}) {
    const command = STEP_ALIASES[commandRaw] || commandRaw;
    if (this.ended) return { ok: false, error: 'Debug session has ended' };
    const c = this.active;
    switch (command) {
      case 'continue':
      case 'next':
      case 'stepIn':
      case 'stepOut': {
        const tid = await this.threadIdFor(args);
        const body = await c[command](tid);
        this.emit({ type: 'continued', threadId: tid });
        return { ok: true, body };
      }
      case 'pause': {
        const tid = await this.threadIdFor(args);
        return { ok: true, body: await c.pause(tid) };
      }
      case 'setBreakpoints': {
        const file = path.resolve(String(args.file || ''));
        const bps = groupBreakpoints((args.breakpoints || []).map((b) => ({ ...b, file })))[file] || [];
        this.breakpointsByFile[file] = bps;
        let result = bps.map((b) => ({ line: b.line, verified: false, message: '' }));
        for (const cl of [this.root, ...this.children]) {
          try {
            const r = await cl.setBreakpoints({ path: file, name: path.basename(file) }, bps);
            if (cl === this.active || this.children.length === 0) {
              result = (r.breakpoints || []).map((b, i) => ({ line: b.line || (bps[i] && bps[i].line), verified: b.verified !== false, message: b.message || '' }));
            }
          } catch (_) {}
        }
        this.emit({ type: 'breakpoints', file, breakpoints: result });
        return { ok: true, body: { breakpoints: result } };
      }
      case 'evaluate': {
        const frameId = args.frameId != null ? args.frameId : this.frameId;
        const body = await c.evaluate(String(args.expression || ''), frameId, args.context || 'repl');
        return { ok: true, body: { result: body.result, type: body.type || '', variablesReference: Number(body.variablesReference) || 0 } };
      }
      case 'variables': {
        const body = await c.variables(Number(args.variablesReference) || 0);
        return { ok: true, body: { variables: (body.variables || []).map(normalizeVariable) } };
      }
      case 'scopes': {
        const frameId = args.frameId != null ? args.frameId : this.frameId;
        this.frameId = frameId;
        return { ok: true, body: { scopes: await loadScopes(c, frameId) } };
      }
      case 'stackTrace': {
        const tid = await this.threadIdFor(args);
        const st = await c.stackTrace(tid, { levels: 60 });
        return { ok: true, body: { stackFrames: (st.stackFrames || []).map(normalizeFrame) } };
      }
      case 'threads':
        return { ok: true, body: await c.threads() };
      case 'disconnect':
      case 'stop':
        await this.stop();
        return { ok: true };
      default:
        return { ok: false, error: `Unknown debug command: ${commandRaw}` };
    }
  }

  /** Only a session that launched the program may end it: Stop on an attach session detaches and leaves the user's process running. */
  terminatesDebuggee() {
    return !(this.config && this.config.request === 'attach');
  }

  async stop() {
    if (this.ended) return;
    const terminateDebuggee = this.terminatesDebuggee();
    for (const cl of [...this.children].reverse()) {
      try { await cl.disconnect({ terminateDebuggee }); } catch (_) {}
    }
    try { await this.root.disconnect({ terminateDebuggee }); } catch (_) {}
    this.end();
  }

  end() {
    if (this.ended) return;
    this.ended = true;
    sessions.delete(this.id);
    for (const cl of [...this.children, this.root]) { try { cl.close('session ended'); } catch (_) {} }
    const proc = this.conn.proc;
    if (proc && proc.exitCode == null && !proc.killed) {
      if (Number(proc.pid) > 0) {
        // The adapter's debuggee (and anything it spawned) are its descendants: end the whole
        // tree so a Stop never leaves the program running. killTree escalates to SIGKILL.
        try { lifecycle.killTree(proc, { graceMs: 1500 }); } catch (_) { try { proc.kill('SIGKILL'); } catch (__) {} }
      } else {
        try { proc.kill(); } catch (_) {}
        const t = setTimeout(() => { try { if (proc.exitCode == null) proc.kill('SIGKILL'); } catch (_) {} }, 1500);
        if (t.unref) t.unref();
      }
    }
    this.emit({ type: 'terminated' });
  }
}

// ---- Legacy fallback: built-in Node inspector / pdb (debugger.js) ----
function fileFromUrl(u) {
  const s = String(u || '');
  if (!s.startsWith('file://')) return s;
  try { return require('url').fileURLToPath(s); } catch (_) { return s.replace(/^file:\/\//, ''); }
}

class LegacySession {
  constructor({ id, legacyId, onEvent, legacy }) {
    this.id = id;
    this.legacyId = legacyId;
    this.kind = 'legacy';
    this.onEvent = onEvent;
    this.legacy = legacy;
    this.breakpointsByFile = {};
    this.ended = false;
  }

  emit(evt) { trackState(this, evt); emitSafe(this.onEvent, { ...evt, sessionId: this.id }); }

  // Convert a debugger.js event into the normalized shape.
  translate(evt) {
    if (!evt) return;
    if (evt.type === 'paused') {
      // Only the top frame may fall back to the debugged file: a Node internal frame without a url
      // read as "app.js:1965" (11 Dec test round).
      const frames = (evt.frames || []).map((f, i) => ({
        id: i,
        name: f.functionName || '(anonymous)',
        file: fileFromUrl(f.url) || (i === 0 ? evt.file || '' : ''),
        sourceName: path.basename(fileFromUrl(f.url) || (i === 0 ? evt.file || '' : '')),
        line: Number(f.line) || 0,
        column: Number(f.column) || 0,
      }));
      const top = frames.find((f) => f.file) || frames[0];
      this.lastScopes = [{ name: 'Locals', variablesReference: 0, expensive: false, variables: (evt.locals || []).map((v) => ({ name: String(v.name), value: String(v.value), type: v.type || '', variablesReference: 0, evaluateName: String(v.name) })) }];
      this.emit({
        type: 'paused',
        reason: evt.reason || 'breakpoint',
        threadId: 1,
        frameId: top ? top.id : 0,
        file: evt.file || (top && top.file) || '',
        line: evt.line || (top && top.line) || 0,
        frames,
        scopes: [{
          name: 'Locals',
          variablesReference: 0,
          expensive: false,
          variables: (evt.locals || []).map((v) => ({ name: String(v.name), value: String(v.value), type: v.type || '', variablesReference: 0, evaluateName: String(v.name) })),
        }],
      });
      return;
    }
    if (evt.type === 'resumed') { this.emit({ type: 'continued', threadId: 1 }); return; }
    if (evt.type === 'output') {
      const text = String(evt.text || '');
      this.emit({ type: 'output', category: evt.stream || 'stdout', text });
      // node --inspect-brk keeps the process alive after the script ends.
      if (/Waiting for the debugger to disconnect/i.test(text)) this.command('stop').catch(() => {});
      return;
    }
    if (evt.type === 'terminated') {
      if (evt.exitCode != null) this.emit({ type: 'exited', exitCode: evt.exitCode });
      this.end();
    }
  }

  async command(commandRaw, args = {}) {
    if (this.ended) return { ok: false, error: 'Debug session has ended' };
    const run = (action, payload = {}) => this.legacy.debugCommand({ sessionId: this.legacyId, action, ...payload });
    const command = STEP_ALIASES[commandRaw] || commandRaw;
    const steps = { continue: 'continue', next: 'stepOver', stepIn: 'stepInto', stepOut: 'stepOut' };
    if (steps[command]) {
      this.emit({ type: 'continued', threadId: 1 });
      const r = await run(steps[command]);
      return r && r.ok === false ? r : { ok: true };
    }
    if (command === 'pause') return { ok: false, error: 'Pause needs a DAP adapter (js-debug or debugpy).' };
    if (command === 'setBreakpoints') {
      const file = path.resolve(String(args.file || ''));
      this.breakpointsByFile[file] = groupBreakpoints((args.breakpoints || []).map((b) => ({ ...b, file })))[file] || [];
      const all = [];
      for (const [f, bps] of Object.entries(this.breakpointsByFile)) for (const b of bps) all.push({ file: f, line: b.line });
      // The built-in debugger answers per breakpoint (pdb: "Breakpoint N at" or a refusal such as
      // "*** Blank or comment"). Its answer is what the renderer sees; nothing is reported verified
      // unless the debugger said so.
      let r;
      try { r = await run('setBreakpoints', { breakpoints: all }); } catch (err) { r = { ok: false, error: err && err.message ? err.message : String(err) }; }
      const refused = !r || r.ok === false;
      const reported = !refused && Array.isArray(r.breakpoints) ? r.breakpoints : null;
      const bps = this.breakpointsByFile[file].map((b) => {
        if (refused) return { line: b.line, verified: false, message: (r && r.error) || 'The built-in debugger could not set this breakpoint' };
        if (!reported) return { line: b.line, verified: false, message: 'The built-in debugger did not confirm this breakpoint' };
        const hit = reported.find((x) => Number(x.line) === b.line && (!x.file || path.resolve(String(x.file)) === file));
        if (!hit) return { line: b.line, verified: false, message: 'The built-in debugger did not confirm this breakpoint' };
        return { line: b.line, verified: hit.verified === true, message: hit.message ? String(hit.message) : '' };
      });
      this.emit({ type: 'breakpoints', file, breakpoints: bps });
      return { ok: true, body: { breakpoints: bps } };
    }
    if (command === 'evaluate') {
      const r = await run('evaluate', { expression: String(args.expression || '') });
      if (!r || r.ok === false) return { ok: false, error: (r && r.error) || 'Evaluate failed' };
      return { ok: true, body: { result: String(r.value), type: '', variablesReference: 0 } };
    }
    if (command === 'variables') return { ok: true, body: { variables: [] } };
    // The built-in debugger sends the paused frame's locals with the pause: give them to IdeDebug too.
    if (command === 'scopes') return { ok: true, body: { scopes: (this.lastScopes || []).map((sc) => ({ ...sc, variables: (sc.variables || []).map((v) => ({ ...v })) })) } };
    if (command === 'threads') return { ok: true, body: { threads: [{ id: 1, name: 'main' }] } };
    if (command === 'disconnect' || command === 'stop') {
      await run('stop').catch(() => {});
      this.end();
      return { ok: true };
    }
    return { ok: false, error: `"${commandRaw}" needs a DAP adapter` };
  }

  async stop() { return this.command('stop'); }

  end() {
    if (this.ended) return;
    this.ended = true;
    sessions.delete(this.id);
    this.emit({ type: 'terminated' });
  }
}

function canUseLegacy(adapterId, config) {
  if (config.request !== 'launch' || !config.program) return false;
  if (adapterId === 'js-debug') return /\.(js|mjs|cjs)$/i.test(String(config.program));
  if (adapterId === 'debugpy') return /\.py$/i.test(String(config.program));
  return false;
}

async function startLegacy({ cwd, config, breakpoints, onEvent, reason }) {
  const legacy = require('./debugger');
  const id = newSessionId();
  let session = null;
  const early = [];
  const res = await legacy.startDebug({
    cwd: config.cwd || cwd,
    filePath: config.program,
    args: Array.isArray(config.args) ? config.args.map(String) : [],
    breakpoints: Array.isArray(breakpoints) ? breakpoints : [],
    watchExpressions: [],
    onEvent: (evt) => { if (session) session.translate(evt); else early.push(evt); },
  });
  if (!res || !res.ok) return { ok: false, error: (res && res.error) || 'Could not start the built-in debugger' };
  session = new LegacySession({ id, legacyId: res.sessionId, onEvent, legacy });
  sessions.set(id, session);
  for (const [f, bps] of Object.entries(groupBreakpoints(breakpoints))) session.breakpointsByFile[f] = bps;
  emitSafe(onEvent, { type: 'output', sessionId: id, category: 'console', text: `${reason}\nUsing the built-in ${res.adapter} debugger instead.\n` });
  // Flush events (e.g. the first pdb pause) that fired before we had the session.
  setTimeout(() => { for (const e of early.splice(0)) session.translate(e); }, 0);
  return { ok: true, sessionId: id, adapter: res.language === 'python' ? 'pdb' : 'node-inspector', adapterDetail: res.adapter, legacy: true, notes: [reason] };
}

function runPreLaunch(pre, { cwd, onEvent, sessionId }) {
  return new Promise((resolve) => {
    if (!pre || !pre.command) { resolve({ ok: true }); return; }
    const args = Array.isArray(pre.args) ? pre.args.map(String) : [];
    emitSafe(onEvent, { type: 'output', sessionId, category: 'console', text: `> ${pre.command} ${args.join(' ')}\n` });
    let proc;
    try {
      proc = spawn(pre.command, args, { cwd: pre.cwd || cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env: process.env });
    } catch (err) { resolve({ ok: false, error: `Build step failed to start: ${err.message}` }); return; }
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const out = (d, cat) => { const text = Buffer.isBuffer(d) ? decoders[cat].write(d) : String(d); if (text) emitSafe(onEvent, { type: 'output', sessionId, category: cat, text }); };
    proc.stdout.on('data', (d) => out(d, 'stdout'));
    proc.stderr.on('data', (d) => out(d, 'stderr'));
    if (Number(proc.pid) > 0) { try { lifecycle.track(proc, 'dap:prelaunch'); } catch (_) {} }
    const timer = setTimeout(() => {
      if (Number(proc.pid) > 0) { try { lifecycle.killTree(proc, { graceMs: 1500 }); return; } catch (_) {} }
      try { proc.kill(); } catch (_) {}
    }, 5 * 60 * 1000);
    if (timer.unref) timer.unref();
    proc.once('error', (err) => { clearTimeout(timer); resolve({ ok: false, error: `Build step "${pre.command}" could not run: ${err.message}` }); });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? { ok: true } : { ok: false, error: `Build step "${pre.command} ${args.join(' ')}" exited with code ${code}` });
    });
  });
}

// Start debugging. payload: { cwd, filePath, configId?, config?, breakpoints: [{ file, line, condition? }] }
async function startDap({ cwd, filePath, configId, config: inlineConfig, breakpoints = [], onEvent, _startAdapter, confirmPreLaunch } = {}) {
  const resolved = launchConfig.resolveLaunch({ cwd, filePath: filePath ? path.resolve(filePath) : '', configId, config: inlineConfig });
  if (!resolved.ok) return resolved;
  const { config, adapter: adapterId } = resolved;
  const notes = [...(resolved.notes || [])];
  const meta = { name: config.name || '', type: config.type, request: config.request, program: config.program || '' };
  const id = newSessionId();

  // launch.json / inline configs are project-controlled. Every field that picks a program or injects environment is shown in ONE native
  // confirm with its exact value BEFORE anything runs (adapter detection executes python). Built-in defaults stay unprompted.
  if (resolved.preLaunchNeedsConfirm) {
    const fields = resolved.riskyFields || [];
    const line = fields.map((f) => `${f.field}: ${f.value}`).join('; ');
    const pl = config.akronPreLaunch;
    let ok = false;
    if (typeof confirmPreLaunch === 'function') {
      try {
        ok = (await confirmPreLaunch({
          command: pl ? String(pl.command || '') : '', args: pl && Array.isArray(pl.args) ? pl.args.map(String) : [],
          cwd: (pl && pl.cwd) || config.cwd || cwd, line, fields,
        })) === true;
      } catch (_) { ok = false; }
    }
    if (!ok) return { ok: false, error: `This launch configuration sets ${line.slice(0, 500)}. It was not approved, so nothing was started.` };
  }

  const det = _startAdapter ? { available: true } : adapters.detectAdapter(adapterId, { cwd, config });
  if (!det.available) {
    if (canUseLegacy(adapterId, config)) {
      const r = await startLegacy({ cwd, config, breakpoints, onEvent, reason: det.error });
      return r.ok ? { ...r, config: meta } : r;
    }
    return { ok: false, missingAdapter: adapterId, error: det.error };
  }

  if (config.akronPreLaunch) {
    const pre = await runPreLaunch(config.akronPreLaunch, { cwd: config.cwd || cwd, onEvent, sessionId: id });
    if (!pre.ok) return { ok: false, error: pre.error };
  }
  const launchArgs = { ...config };
  delete launchArgs.akronPreLaunch;
  if (adapterId === 'codelldb' && launchArgs.program && !fs.existsSync(launchArgs.program)) {
    return { ok: false, error: `Program not found: ${launchArgs.program}. Build it first (or set "program" in .vscode/launch.json).` };
  }

  let conn;
  try {
    conn = await (_startAdapter || adapters.startAdapter)(adapterId, {
      cwd: config.cwd || cwd,
      config,
      onOutput: (text, stream) => emitSafe(onEvent, { type: 'output', sessionId: id, category: stream === 'stderr' ? 'adapter' : 'console', text }),
    });
  } catch (err) {
    return { ok: false, missingAdapter: err.missingAdapter, error: err.message };
  }
  // Adapter-resolved launch fields (java-debug: classPaths / modulePaths from jdtls).
  if (conn.launchPatch && typeof conn.launchPatch === 'object') Object.assign(launchArgs, conn.launchPatch);
  const breakpointsByFile = groupBreakpoints(breakpoints);
  const adapterID = (adapters.ADAPTERS[adapterId] && adapters.ADAPTERS[adapterId].adapterID) || adapterId;
  const session = new DapSession({ id, adapterId, adapterID, conn, onEvent, config: launchArgs, breakpointsByFile });
  sessions.set(id, session);
  try {
    const res = await runLaunchSequence(conn.client, { request: config.request, config: launchArgs, adapterID, breakpointsByFile });
    for (const [file, bps] of Object.entries(res.breakpoints)) session.emit({ type: 'breakpoints', file, breakpoints: bps });
    return {
      ok: true,
      sessionId: id,
      adapter: adapterId,
      adapterDetail: conn.detail || '',
      legacy: false,
      config: meta,
      notes,
      capabilities: {
        supportsConditionalBreakpoints: !!res.capabilities.supportsConditionalBreakpoints,
        supportsEvaluateForHovers: !!res.capabilities.supportsEvaluateForHovers,
        supportsConfigurationDoneRequest: !!res.capabilities.supportsConfigurationDoneRequest,
      },
      breakpoints: res.breakpoints,
    };
  } catch (err) {
    try { await session.stop(); } catch (_) { session.end(); }
    return { ok: false, error: `Debug launch failed: ${err.message}` };
  }
}

async function dapCommand({ sessionId, command, args } = {}) {
  const s = sessions.get(sessionId);
  if (!s) return { ok: false, error: `Debug session not running: ${sessionId}` };
  try {
    return await s.command(String(command || ''), args || {});
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

function stopAll() {
  for (const s of [...sessions.values()]) {
    try { s.stop(); } catch (_) {}
  }
}

/** The newest debug session that is still running (the one the agent's IdeDebug tool drives), or null. */
function currentSession() {
  const all = [...sessions.values()].filter((s) => !s.ended);
  return all.length ? all[all.length - 1] : null;
}

function listSessions() {
  return [...sessions.values()].map((s) => ({ sessionId: s.id, kind: s.kind, adapter: s.adapterId || 'legacy' }));
}

module.exports = {
  startDap,
  dapCommand,
  stopAll,
  listSessions,
  currentSession,
  runLaunchSequence,
  fetchPausedState,
  loadScopes,
  groupBreakpoints,
  normalizeVariable,
  DapSession,
  LegacySession,
};
