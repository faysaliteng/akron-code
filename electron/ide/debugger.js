'use strict';

const fs = require('fs');
const path = require('path');
const cp = require('child_process');
const wsLib = require('ws');

const sessions = new Map();

const { resolvePythonBin } = require('../python-bin');
const lifecycle = require('../lifecycle');

// End the debuggee and everything it started (a Stop must not leave grandchildren running).
// A test fake without a pid falls back to a plain kill.
function killDebuggee(proc, signal = 'SIGKILL') {
  if (!proc) return;
  if (Number(proc.pid) > 0) {
    try { lifecycle.killTree(proc, { signal }); return; } catch (_) {}
  }
  try { proc.kill(signal); } catch (_) {}
}

// Find a real Node.js executable for `--inspect-brk`. Packaged builds turn
// off Electron's RunAsNode fuse, so spawning process.execPath with
// ELECTRON_RUN_AS_NODE no longer gives a Node. Order: Akron's shared resolver
// (AKRON_NODE_BINARY, a bundled resources/runtimes/node, Homebrew,
// /usr/local, Volta, nvm, PATH), then newest nvm by semver, then
// `where`/`command -v node`, then %ProgramFiles%\nodejs\node.exe.
function semverKey(v) {
  return String(v).replace(/^v/, '').split('.').map((n) => Number.parseInt(n, 10) || 0);
}
function cmpSemverDesc(a, b) {
  const x = semverKey(a);
  const y = semverKey(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (y[i] || 0) - (x[i] || 0);
  return 0;
}
function isFile(p) {
  try { return !!p && fs.statSync(p).isFile(); } catch (_) { return false; }
}
function resolveNodeForDebug() {
  const os = require('os');
  const cands = [];
  // nvm: newest version by semver (a plain sort puts v9 above v20).
  if (process.platform !== 'win32') {
    try {
      const nvmDir = path.join(process.env.NVM_DIR || path.join(os.homedir(), '.nvm'), 'versions', 'node');
      for (const v of fs.readdirSync(nvmDir).sort(cmpSemverDesc)) cands.push(path.join(nvmDir, v, 'bin', 'node'));
    } catch (_) {}
  }
  let shared = null;
  try { shared = require('../paths').resolveNodeBinary(); } catch (_) {}
  if (shared) {
    // Prefer the shared resolver unless it only found an older nvm build.
    const inNvm = /[\\/]\.nvm[\\/]versions[\\/]node[\\/]/.test(shared);
    if (!inNvm || !cands.length) return shared;
  }
  for (const c of cands) if (isFile(c)) return c;
  if (shared) return shared;
  try {
    const { execFileSync } = require('child_process');
    const out = process.platform === 'win32'
      ? execFileSync('where', ['node'], { encoding: 'utf8', windowsHide: true, timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] })
      : execFileSync('/bin/sh', ['-lc', 'command -v node'], { encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'] });
    const first = String(out || '').split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (first && isFile(first) && !/\.app[\\/]Contents[\\/]MacOS[\\/]/i.test(first)) return first;
  } catch (_) {}
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs')]) {
      if (!base) continue;
      const c = path.join(base, 'nodejs', 'node.exe');
      if (isFile(c)) return c;
    }
  }
  return null;
}

// Breakpoints arrive as numbers or { file, line }. Return the 1-based line
// numbers that belong to `filePath` (entries for other files are dropped).
function breakpointLinesFor(filePath, list) {
  let realTarget = path.resolve(filePath);
  try { realTarget = fs.realpathSync(realTarget); } catch (_) {}
  const targetNorm = realTarget.replace(/\\/g, '/');
  return (Array.isArray(list) ? list : [])
    .map((bp) => {
      if (typeof bp === 'number') return bp;
      if (bp && typeof bp === 'object') {
        if (bp.file) {
          let bpReal = path.resolve(String(bp.file));
          try { bpReal = fs.realpathSync(bpReal); } catch (_) {}
          if (bpReal.replace(/\\/g, '/') !== targetNorm) return null;
        }
        return Number(bp.line);
      }
      return Number(bp);
    })
    .filter((n) => Number.isFinite(n) && n > 0);
}

function emitSafe(cb, evt) {
  if (typeof cb === 'function') {
    try { cb(evt); } catch (_) {}
  }
}

async function startNodeDebugger({ sessionId, cwd, filePath, args = [], breakpoints = [], watchExpressions = [], onEvent, nodeBin }) {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  const WebSocket = wsLib.WebSocket;
  const proc = cp.spawn(nodeBin, ['--inspect-brk=127.0.0.1:0', filePath, ...(Array.isArray(args) ? args : [])], {
    cwd: cwd && fs.existsSync(cwd) ? cwd : path.dirname(filePath),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env,
  });
  lifecycle.track(proc, 'debug:node');

  let ws = null;
  let rpcId = 0;
  const pending = new Map();
  let stopped = false;
  let currentCallFrames = [];
  let handledEntryPause = false;
  let activeWatches = [...(Array.isArray(watchExpressions) ? watchExpressions : [])];
  // Always line numbers for this file (never raw { file, line } objects), so
  // the entry-pause check below compares numbers with numbers.
  let activeBreakpoints = breakpointLinesFor(filePath, breakpoints);
  // V8 breakpoint ids set by setBreakpoints(), removed before the next set: without this a cleared
  // breakpoint kept stopping the program (11 Dec test round: cleared line 4, continue paused on 4 again).
  let v8BreakpointIds = [];
  // scriptId -> url (Debugger.scriptParsed): a call frame's own `url` is often empty, and the frame then
  // showed the debugged file with a Node internal line number (app.js:1965).
  const scriptUrls = new Map();

  // Reject every in-flight CDP request (socket closed or process gone) instead of letting each wait out its 6 s timer.
  const rejectAllPending = (reason) => {
    for (const [id, entry] of [...pending]) {
      pending.delete(id);
      clearTimeout(entry.timer);
      try { entry.reject(new Error(reason)); } catch (_) {}
    }
  };

  const cdp = (method, params = {}) => {
    if (!ws || ws.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Debugger WebSocket not connected'));
    const id = ++rpcId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP timeout: ${method}`));
      }, 6000);
      if (timer.unref) timer.unref();
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  };

  const inspectPausedState = async (callFrames, reason = 'breakpoint') => {
    currentCallFrames = Array.isArray(callFrames) ? callFrames : [];
    const frames = currentCallFrames.map((f) => ({
      callFrameId: f.callFrameId,
      functionName: f.functionName || '(anonymous)',
      url: f.url || (f.location && scriptUrls.get(f.location.scriptId)) || '',
      line: ((f.location && f.location.lineNumber) || 0) + 1,
      column: ((f.location && f.location.columnNumber) || 0) + 1,
    }));

    const locals = [];
    const top = currentCallFrames[0];
    if (top && Array.isArray(top.scopeChain)) {
      // Every block scope up to and including the function's local scope (a `for (const it …)` body
      // is a block scope: reading only the first one hid the function's own locals).
      const inner = [];
      for (const sc of top.scopeChain) { if (sc.type !== 'block' && sc.type !== 'local') break; inner.push(sc); if (sc.type === 'local') break; }
      if (!inner.length && top.scopeChain[0]) inner.push(top.scopeChain[0]);
      const seenNames = new Set();
      for (const localScope of inner) {
        if (!localScope || !localScope.object || !localScope.object.objectId) continue;
        try {
          const props = await cdp('Runtime.getProperties', { objectId: localScope.object.objectId, ownProperties: true });
          for (const p of (props.result || []).slice(0, 40)) {
            if (!p || !p.value || seenNames.has(p.name) || locals.length >= 60) continue;
            seenNames.add(p.name);
            const val = p.value.value !== undefined
              ? JSON.stringify(p.value.value)
              : (p.value.description || p.value.type || 'undefined');
            locals.push({ name: p.name, type: p.value.type, value: String(val).slice(0, 160) });
          }
        } catch (_) {}
      }
    }

    const watches = [];
    if (top && activeWatches.length) {
      for (const expr of activeWatches) {
        try {
          const ev = await cdp('Debugger.evaluateOnCallFrame', {
            callFrameId: top.callFrameId,
            expression: String(expr),
            returnByValue: false,
          });
          const res = ev && ev.result;
          watches.push({
            expression: expr,
            value: res ? (res.value !== undefined ? JSON.stringify(res.value) : (res.description || res.type)) : 'undefined',
          });
        } catch (err) {
          watches.push({ expression: expr, value: `Error: ${err.message}` });
        }
      }
    }

    emitSafe(onEvent, {
      type: 'paused',
      sessionId,
      reason,
      language: 'javascript',
      line: frames[0] ? frames[0].line : 1,
      file: filePath,
      frames,
      locals,
      watches,
    });
  };

  proc.stdout.on('data', (chunk) => {
    emitSafe(onEvent, { type: 'output', sessionId, stream: 'stdout', text: chunk.toString('utf8') });
  });

  proc.on('exit', (code) => {
    stopped = true;
    rejectAllPending('Debugger process exited');
    try { ws && ws.close(); } catch (_) {}
    sessions.delete(sessionId);
    emitSafe(onEvent, { type: 'terminated', sessionId, exitCode: code });
  });

  const killOnFail = (err) => { killDebuggee(proc); throw err; };
  const wsUrl = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for Node inspector WebSocket')), 8000);
    let errBuf = '';
    proc.stderr.on('data', (chunk) => {
      const txt = chunk.toString('utf8');
      errBuf += txt;
      emitSafe(onEvent, { type: 'output', sessionId, stream: 'stderr', text: txt });
      const m = /Debugger listening on (ws:\/\/[^\s]+)/.exec(errBuf);
      if (m) {
        clearTimeout(timer);
        resolve(m[1].trim());
      }
    });
    proc.once('exit', (code) => {
      clearTimeout(timer);
      if (!ws) reject(new Error(`Node exited (${code}) before debugger attached`));
    });
    proc.once('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`Could not start Node (${nodeBin}): ${err.message}`));
    });
  }).catch(killOnFail);

  ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  }).catch(killOnFail);
  ws.on('close', () => rejectAllPending('Debugger WebSocket closed'));
  ws.on('error', () => {});

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw || '')); } catch (_) { return; }
    if (msg.id && pending.has(msg.id)) {
      const entry = pending.get(msg.id);
      pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error) entry.reject(new Error(msg.error.message || 'CDP error'));
      else entry.resolve(msg.result || {});
      return;
    }
    if (msg.method === 'Debugger.paused') {
      const cfs = (msg.params && msg.params.callFrames) || [];
      const topLine = cfs[0] && cfs[0].location ? (cfs[0].location.lineNumber + 1) : 1;
      if (!handledEntryPause && activeBreakpoints.length > 0) {
        handledEntryPause = true;
        if (!activeBreakpoints.includes(topLine)) {
          cdp('Debugger.resume').catch(() => {});
          return;
        }
      }
      handledEntryPause = true;
      const hit = msg.params && Array.isArray(msg.params.hitBreakpoints) && msg.params.hitBreakpoints.length;
      const why = msg.params && msg.params.reason;
      inspectPausedState(cfs, hit ? 'breakpoint' : (why === 'exception' || why === 'promiseRejection' ? 'exception' : (why === 'Break on start' ? 'entry' : 'step'))).catch(() => {});
    } else if (msg.method === 'Debugger.scriptParsed') {
      const p = msg.params || {};
      if (p.scriptId && p.url) scriptUrls.set(p.scriptId, p.url);
    } else if (msg.method === 'Debugger.resumed') {
      emitSafe(onEvent, { type: 'resumed', sessionId });
    }
  });

  const setBreakpoints = async (lines = []) => {
    let realTarget = path.resolve(filePath);
    try { realTarget = fs.realpathSync(realTarget); } catch (_) {}
    const targetNorm = realTarget.replace(/\\/g, '/');
    const rawNorm = path.resolve(filePath).replace(/\\/g, '/');
    activeBreakpoints = breakpointLinesFor(filePath, lines);
    // V8 reports script URLs percent-encoded (file:///Users/me/Akron%20Bot/x.js), so a
    // path with a space never matched the raw form: encode it, and keep the raw form too.
    const { pathToFileURL } = require('url');
    const urls = [...new Set([
      pathToFileURL(realTarget).href,
      pathToFileURL(path.resolve(filePath)).href,
      targetNorm.startsWith('/') ? `file://${targetNorm}` : `file:///${targetNorm}`,
      rawNorm.startsWith('/') ? `file://${rawNorm}` : `file:///${rawNorm}`,
    ])];
    for (const id of v8BreakpointIds.splice(0)) await cdp('Debugger.removeBreakpoint', { breakpointId: id }).catch(() => {});
    for (const ln of activeBreakpoints) {
      const lineNum = Math.max(0, Number(ln) - 1);
      for (const u of urls) {
        const r = await cdp('Debugger.setBreakpointByUrl', { lineNumber: lineNum, url: u }).catch(() => null);
        if (r && r.breakpointId) v8BreakpointIds.push(r.breakpointId);
      }
    }
    return { ok: true, count: activeBreakpoints.length };
  };

  try {
    await cdp('Runtime.enable');
    await cdp('Debugger.enable');
    await setBreakpoints(activeBreakpoints);
    await cdp('Runtime.runIfWaitingForDebugger');
  } catch (err) {
    // Never leave the `node --inspect-brk` child stopped at line 1 with nobody driving it.
    stopped = true;
    killDebuggee(proc);
    try { ws.close(); } catch (_) {}
    rejectAllPending('Debugger start failed');
    sessions.delete(sessionId);
    throw err;
  }

  const session = {
    sessionId,
    language: 'javascript',
    filePath,
    async command(action, payload = {}) {
      if (stopped) return { ok: false, error: 'Session terminated' };
      if (action === 'continue') { await cdp('Debugger.resume'); return { ok: true }; }
      if (action === 'stepOver') { await cdp('Debugger.stepOver'); return { ok: true }; }
      if (action === 'stepInto') { await cdp('Debugger.stepInto'); return { ok: true }; }
      if (action === 'stepOut') { await cdp('Debugger.stepOut'); return { ok: true }; }
      if (action === 'setBreakpoints') return await setBreakpoints(payload.breakpoints || []);
      if (action === 'setWatches') {
        activeWatches = Array.isArray(payload.watchExpressions) ? payload.watchExpressions : [];
        return { ok: true, watches: activeWatches };
      }
      if (action === 'evaluate') {
        const top = currentCallFrames[0];
        if (!top) return { ok: false, error: 'Not paused' };
        const ev = await cdp('Debugger.evaluateOnCallFrame', {
          callFrameId: top.callFrameId,
          expression: String(payload.expression || ''),
        });
        const r = ev && ev.result;
        return { ok: true, value: r ? (r.value !== undefined ? JSON.stringify(r.value) : (r.description || r.type)) : 'undefined' };
      }
      if (action === 'stop') {
        killDebuggee(proc);
        try { ws.close(); } catch (_) {}
        sessions.delete(sessionId);
        return { ok: true };
      }
      return { ok: false, error: `Unknown debugger action: ${action}` };
    },
    stop() {
      killDebuggee(proc);
      try { ws && ws.close(); } catch (_) {}
      sessions.delete(sessionId);
    },
  };
  sessions.set(sessionId, session);
  return session;
}

async function startPythonDebugger({ sessionId, cwd, filePath, args = [], breakpoints = [], watchExpressions = [], onEvent }) {
  const pyBin = resolvePythonBin();
  const proc = cp.spawn(pyBin, ['-u', '-m', 'pdb', filePath, ...(Array.isArray(args) ? args : [])], {
    cwd: cwd && fs.existsSync(cwd) ? cwd : path.dirname(filePath),
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
  lifecycle.track(proc, 'debug:python');

  let outBuf = '';
  let stopped = false;
  let waitResolver = null;
  let activeWatches = [...(Array.isArray(watchExpressions) ? watchExpressions : [])];

  // pdb has one shared output buffer and one pending resolver, so commands must not overlap:
  // a hover evaluate during a step would reset outBuf and steal the step's resolver.
  let pdbChain = Promise.resolve();
  const sendPdb = (cmd, waitMs = 3000) => {
    const run = pdbChain.then(() => sendPdbNow(cmd, waitMs));
    pdbChain = run.catch(() => {});
    return run;
  };
  const sendPdbNow = (cmd, waitMs = 3000) => {
    if (stopped) return Promise.resolve('');
    return new Promise((resolve) => {
      outBuf = '';
      const timer = setTimeout(() => {
        waitResolver = null;
        resolve(outBuf);
      }, waitMs);
      if (timer.unref) timer.unref();
      waitResolver = (full) => {
        clearTimeout(timer);
        waitResolver = null;
        resolve(full);
      };
      try {
        proc.stdin.write(String(cmd) + '\n');
      } catch (_) {
        clearTimeout(timer);
        waitResolver = null;
        resolve('');
      }
    });
  };

  proc.stdout.on('data', (chunk) => {
    const txt = chunk.toString('utf8');
    outBuf += txt;
    const clean = txt.replace(/__AKRON_LOCALS__[^\n]*\n?/g, '').replace(/\(Pdb\)\s*/g, '');
    if (clean.trim()) emitSafe(onEvent, { type: 'output', sessionId, stream: 'stdout', text: clean });
    if (waitResolver && outBuf.includes('(Pdb)')) {
      waitResolver(outBuf);
    }
  });
  proc.stderr.on('data', (chunk) => {
    emitSafe(onEvent, { type: 'output', sessionId, stream: 'stderr', text: chunk.toString('utf8') });
  });
  proc.on('exit', (code) => {
    stopped = true;
    if (waitResolver) waitResolver(outBuf);
    sessions.delete(sessionId);
    emitSafe(onEvent, { type: 'terminated', sessionId, exitCode: code });
  });

  // Wait for initial (Pdb) prompt
  await new Promise((resolve) => {
    const timer = setTimeout(resolve, 4000);
    const poll = setInterval(() => {
      if (outBuf.includes('(Pdb)') || stopped) {
        clearInterval(poll);
        clearTimeout(timer);
        resolve();
      }
    }, 30);
  });

  const emitPausedFromPdb = async (rawBlock = '') => {
    if (stopped) return;
    let line = 1;
    const lm = /\((\d+)\):/.exec(rawBlock);
    if (lm) line = Number(lm[1]) || 1;
    else {
      const wOut = await sendPdb('w', 1500);
      const wm = /\((\d+)\)/.exec(wOut.split('\n').pop() || wOut);
      if (wm) line = Number(wm[1]) || 1;
    }

    const locOut = await sendPdb('import json as _ak_j; print("__AKRON_LOCALS__" + _ak_j.dumps({k: repr(v)[:120] for k, v in locals().items() if not k.startswith("_")}))', 1500);
    const locals = [];
    const jm = /__AKRON_LOCALS__(\{.*\})/.exec(locOut);
    if (jm) {
      try {
        const parsed = JSON.parse(jm[1]);
        for (const [name, value] of Object.entries(parsed)) {
          locals.push({ name, type: 'python', value: String(value) });
        }
      } catch (_) {}
    }

    const watches = [];
    for (const expr of activeWatches) {
      const wres = await sendPdb(`p ${expr}`, 1200);
      const val = wres.replace(/\(Pdb\)/g, '').trim();
      watches.push({ expression: expr, value: val || 'None' });
    }

    emitSafe(onEvent, {
      type: 'paused',
      sessionId,
      language: 'python',
      file: filePath,
      line,
      frames: [{ callFrameId: '0', functionName: path.basename(filePath), url: filePath, line, column: 1 }],
      locals,
      watches,
    });
  };

  const normPyLines = (Array.isArray(breakpoints) ? breakpoints : [])
    .map((bp) => (typeof bp === 'number' ? bp : Number(bp?.line)))
    .filter((n) => Number.isFinite(n) && n > 0);
  for (const ln of normPyLines) {
    await sendPdb(`b ${ln}`, 1200);
  }
  if (normPyLines.length > 0) {
    const r = await sendPdb('c', 5000);
    await emitPausedFromPdb(r);
  } else {
    await emitPausedFromPdb(outBuf);
  }

  const session = {
    sessionId,
    language: 'python',
    filePath,
    async command(action, payload = {}) {
      if (stopped) return { ok: false, error: 'Session terminated' };
      if (action === 'continue') { const r = await sendPdb('c', 5000); await emitPausedFromPdb(r); return { ok: true }; }
      if (action === 'stepOver') { const r = await sendPdb('n', 3000); await emitPausedFromPdb(r); return { ok: true }; }
      if (action === 'stepInto') { const r = await sendPdb('s', 3000); await emitPausedFromPdb(r); return { ok: true }; }
      if (action === 'stepOut') { const r = await sendPdb('r', 3000); await emitPausedFromPdb(r); return { ok: true }; }
      if (action === 'setWatches') {
        activeWatches = Array.isArray(payload.watchExpressions) ? payload.watchExpressions : [];
        return { ok: true, watches: activeWatches };
      }
      if (action === 'evaluate') {
        const r = await sendPdb(`p ${String(payload.expression || '')}`, 1500);
        return { ok: true, value: r.replace(/\(Pdb\)/g, '').trim() };
      }
      if (action === 'stop') {
        try { proc.stdin.write('q\n'); } catch (_) {}
        killDebuggee(proc);
        sessions.delete(sessionId);
        return { ok: true };
      }
      return { ok: false, error: `Unknown pdb action: ${action}` };
    },
    stop() {
      try { proc.stdin.write('q\n'); } catch (_) {}
      killDebuggee(proc);
      sessions.delete(sessionId);
    },
  };
  sessions.set(sessionId, session);
  return session;
}

async function startDebug({ cwd = process.cwd(), filePath, args = [], breakpoints = [], watchExpressions = [], onEvent } = {}) {
  const abs = path.resolve(String(filePath || ''));
  if (!abs || !fs.existsSync(abs)) {
    return { ok: false, error: `File not found: ${filePath}` };
  }
  const sessionId = `dbg_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`;
  const ext = path.extname(abs).toLowerCase();
  if (ext === '.py') {
    const s = await startPythonDebugger({ sessionId, cwd, filePath: abs, args, breakpoints, watchExpressions, onEvent });
    return { ok: true, sessionId: s.sessionId, language: 'python', adapter: 'pdb', filePath: abs };
  }
  if (/^\.(js|mjs|cjs)$/.test(ext)) {
    const nodeBin = resolveNodeForDebug();
    if (!nodeBin) {
      return {
        ok: false,
        error: 'Node.js was not found. Install Node.js (https://nodejs.org) or set AKRON_NODE_BINARY to a node executable, then start the debugger again.',
      };
    }
    try {
      const s = await startNodeDebugger({ sessionId, cwd, filePath: abs, args, breakpoints, watchExpressions, onEvent, nodeBin });
      return { ok: true, sessionId: s.sessionId, language: 'javascript', adapter: `node-inspector (${nodeBin})`, filePath: abs };
    } catch (e) {
      return { ok: false, error: e.message || String(e) };
    }
  }
  return { ok: false, error: `Debugger supports Node (.js/.mjs/.cjs) and Python (.py); got "${ext}"` };
}

async function debugCommand({ sessionId, action, breakpoints, watchExpressions, expression } = {}) {
  const s = sessions.get(sessionId);
  if (!s) return { ok: false, error: `Debug session not running: ${sessionId}` };
  return await s.command(action, { breakpoints, watchExpressions, expression });
}

function stopAllDebuggers() {
  for (const s of [...sessions.values()]) {
    try { s.stop(); } catch (_) {}
  }
  sessions.clear();
}

module.exports = {
  _internal: { startNodeDebugger },
  resolveNodeForDebug,
  breakpointLinesFor,
  startDebug,
  debugCommand,
  stopAllDebuggers,
};
