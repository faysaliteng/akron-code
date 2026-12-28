'use strict';
// ---- Creator Mode: hot-swappable user/agent-authored runtime tools ----------
//
// Inspired by DeepSeek Harness "Creator Mode": an agent (or user) can define a
// new reusable tool on the fly (`CreateCustomTool`) and invoke it on the very
// next step without restarting Akron Bot. Tool definitions persist under
// ~/.autobot/custom-tools/<name>.json (mode 0o600).

const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn } = require('child_process');

let ROOT = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'custom-tools');
const NAME_RE = /^[a-z][a-z0-9_]{2,48}$/;
const MAX_OUT = 30000;

// Built-in core tools cannot be shadowed by a custom runtime tool.
const PROTECTED = new Set([
  'bash', 'read', 'write', 'edit', 'multiedit', 'glob', 'grep', 'ls',
  'task', 'agent', 'swarm', 'toolsearch', 'createcustomtool', 'deletecustomtool',
  'listcustomtools', 'askuserquestion', 'exitplanmode', 'kill_shell', 'killshell',
]);

// Hunt 58: a custom tool may never take the name of an MCP tool (`mcp__server__tool`), which the
// short PROTECTED list above did not cover, nor of any tool already registered (memory_add, web_fetch…):
// mounting it replaced that tool's definition and executor, and Auto-Review judged the script by the
// name it borrowed.
function reservedName(name) {
  const n = String(name || '').toLowerCase();
  return PROTECTED.has(n) || /^mcp_/.test(n);
}
function isCustomMount(name, executorsByTool) {
  return !!executorsByTool && executorsByTool[name] === 'custom_' + name;
}
function assertFreeName(name, registries) {
  if (!registries) return;
  const { toolDefinitions = [], executorsByTool = {} } = registries;
  const taken = toolDefinitions.some((t) => t && t.name === name) || Object.prototype.hasOwnProperty.call(executorsByTool, name);
  if (taken && !isCustomMount(name, executorsByTool)) throw new Error(`Cannot overwrite the existing tool "${name}".`);
}

function setRoot(dir) { ROOT = dir; }
function getRoot() { return ROOT; }

function ensureDir(dir) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

function writeAtomic(file, obj) {
  ensureDir(path.dirname(file));
  const tmp = file + '.tmp.' + process.pid + '.' + Math.random().toString(36).slice(2, 6);
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  try { fs.chmodSync(file, 0o600); } catch (_) {}
}

function clipOut(s) {
  const txt = String(s || '');
  if (txt.length <= MAX_OUT) return txt;
  const half = Math.floor(MAX_OUT / 2) - 40;
  return txt.slice(0, half) + `\n… [${txt.length - MAX_OUT} chars truncated] …\n` + txt.slice(-half);
}

// When the caller gives no runtime, read it from the script instead of
// assuming node: `echo $((a * b))` registered as node fails on its first call.
function inferRuntime(script) {
  const s = String(script || '').trim();
  if (s.startsWith('#!')) {
    const parts = s.slice(2).split('\n')[0].trim().split(/\s+/);
    const first = (parts[0] || '').split('/').pop();
    const b = String((first === 'env' ? parts.find((p, i) => i > 0 && !p.startsWith('-')) : first) || '').toLowerCase();
    if (/python/.test(b)) return 'python3';
    if (/node/.test(b)) return 'node';
    if (/(ba|z|da|k)?sh$/.test(b)) return 'bash';
  }
  if (/\b(require\(|console\.|process\.|const |let |=>|JSON\.parse)/.test(s)) return 'node';
  if (/^(import |from \S+ import |def )|\bprint\(|sys\.(stdin|argv)/m.test(s)) return 'python3';
  if (/\$\(\(|\$\{?[A-Za-z_]|^(echo|printf|cat|jq|curl|ls|grep|awk|sed|test|if \[|for \w+ in)\b/m.test(s)) return 'bash';
  return 'node';
}

function normalizeSpec(spec = {}) {
  const name = String(spec.name || '').trim();
  if (!NAME_RE.test(name)) {
    throw new Error('Tool name must match ^[a-z][a-z0-9_]{2,48}$ (lowercase letters, digits, underscores).');
  }
  if (reservedName(name)) {
    throw new Error(`Cannot overwrite built-in tool "${name}".`);
  }
  const description = String(spec.description || '').trim();
  if (!description) throw new Error('description is required.');
  const script = String(spec.script || '').trim();
  if (!script) throw new Error('script is required.');
  const runtime = ['node', 'bash', 'python3'].includes(String(spec.runtime || '').toLowerCase())
    ? String(spec.runtime).toLowerCase()
    : inferRuntime(script);
  const parameters = (spec.parameters && typeof spec.parameters === 'object' && !Array.isArray(spec.parameters))
    ? spec.parameters
    : { type: 'object', properties: {} };
  if (!parameters.type) parameters.type = 'object';
  if (!parameters.properties) parameters.properties = {};
  const timeoutMs = Math.max(1000, Math.min(Number(spec.timeoutMs) || 30000, 120000));
  return {
    name,
    description: `[custom:${runtime}] ${description.replace(/^\[custom:[^\]]+\]\s*/i, '')}`,
    parameters,
    runtime,
    script,
    timeoutMs,
    createdAt: Number(spec.createdAt) || Date.now(),
    updatedAt: Date.now(),
  };
}

// Simple top-level args also arrive as env vars (`$a` in bash, os.environ['a'],
// process.env.a), the way a script author naturally reaches for them. Only
// lowercase names, so an argument can never replace PATH, HOME or the like.
// Hunt 58: lowercase alone was not enough. Windows environment names ignore case (`path`, `comspec`,
// `systemroot`, `temp` replaced the real ones), and some lowercase names are meaningful everywhere
// (`http_proxy` reroutes curl). So a name that matches an existing variable in any case, or a known
// lowercase variable, is skipped; every argument is still in TOOL_ARGS_JSON (and on stdin).
const LOWERCASE_ENV = new Set(['http_proxy', 'https_proxy', 'ftp_proxy', 'all_proxy', 'no_proxy', 'rsync_proxy', 'socks_proxy', 'wss_proxy', 'ws_proxy']);
function argEnv(args, baseEnv = process.env) {
  const out = {};
  const taken = new Set(Object.keys(baseEnv || {}).map((k) => k.toLowerCase()));
  for (const [k, v] of Object.entries(args || {})) {
    if (!/^[a-z_][a-z0-9_]{0,40}$/.test(k)) continue;
    if (v == null || typeof v === 'object') continue;
    if (taken.has(k) || LOWERCASE_ENV.has(k)) continue;
    out[k] = String(v);
  }
  return out;
}

function makeExecutor(spec) {
  const run = executorOf(spec);
  return async (args = {}, execCtx = {}) => {
    const parts = require('./parts');
    await parts.needAll(spec.runtime === 'bash' ? parts.idsIn(spec.script) : spec.runtime === 'python3' ? ['python'] : parts.forScripts(), { signal: execCtx && execCtx.signal });
    return run(args, execCtx);
  };
}

function executorOf(spec) {
  return (args = {}, execCtx = {}) => new Promise((resolve) => {
    const cwd = (args && args.cwd) || (execCtx && execCtx.cwd) || process.cwd();
    const abortSignal = execCtx && execCtx.signal;
    if (abortSignal && abortSignal.aborted) return resolve({ content: '[aborted before start]', isError: true });

    const payload = JSON.stringify(args || {});
    let cmd, argv;
    let useInlineReplFallback = false;
    if (spec.runtime === 'bash') {
      if (process.platform === 'win32') {
        cmd = 'powershell.exe';
        argv = ['-NoLogo', '-NoProfile', '-Command', require('./win-sandbox').psUtf8(spec.script)];
      } else {
        cmd = require('./paths').defaultPosixShell();
        argv = ['-c', spec.script];
      }
    } else if (spec.runtime === 'python3') {
      cmd = process.platform === 'win32' ? 'python' : 'python3';
      argv = ['-c', spec.script];
    } else {
      const nodeBin = require('./paths').resolveNodeBinary();
      if (nodeBin) {
        cmd = nodeBin;
        argv = ['-e', spec.script];
      } else {
        useInlineReplFallback = true;
      }
    }

    if (useInlineReplFallback) {
      const wrappedCode = `const __akronPrevEnv = process.env.TOOL_ARGS_JSON;\nprocess.env.TOOL_ARGS_JSON = ${JSON.stringify(payload)};\ntry {\n${spec.script}\n} finally {\n  if (__akronPrevEnv === undefined) delete process.env.TOOL_ARGS_JSON;\n  else process.env.TOOL_ARGS_JSON = __akronPrevEnv;\n}`;
      require('./repl').evalJS({ code: wrappedCode, timeout: spec.timeoutMs, cwd, reset: true })
        .then((r) => resolve({ content: clipOut((r && r.output) || '(no output)'), isError: !(r && r.ok) }))
        .catch((e) => resolve({ content: `Custom tool "${spec.name}" error: ${e && e.message ? e.message : String(e)}`, isError: true }));
      return;
    }

    let child;
    try {
      child = spawn(cmd, argv, {
        cwd,
        detached: process.platform !== 'win32',
        windowsHide: true, // no console window flashing up from the app on Windows
        env: { ...process.env, ...argEnv(args), TOOL_ARGS_JSON: payload },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (e) {
      return resolve({ content: `Custom tool "${spec.name}" spawn error: ${e.message}`, isError: true });
    }

    let out = '';
    let err = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const killTree = () => {
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch (_) {
        try { child.kill('SIGKILL'); } catch (_) {}
      }
    };

    const done = (code, sig) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (abortSignal) abortSignal.removeEventListener('abort', onAbort);
      const outClean = out.trimEnd();
      const errClean = err.trimEnd();
      const combined = [outClean, errClean ? (outClean ? `[stderr]\n${errClean}` : errClean) : ''].filter(Boolean).join('\n');
      const tail = timedOut
        ? `\n[timed out after ${Math.round(spec.timeoutMs / 1000)}s — killed]`
        : aborted
          ? '\n[aborted — killed]'
          : (code && code !== 0 ? `\n[exit code ${code}]` : (sig ? `\n[killed by ${sig}]` : ''));
      const failed = Boolean(timedOut || aborted || (code && code !== 0) || sig);
      const fallbackMsg = failed && !combined ? `Error (exit ${code != null ? code : (sig || 'spawn')}): custom tool produced no output` : (combined || '(no output)');
      const text = clipOut(fallbackMsg + (combined || !failed ? tail : ''));
      resolve({ content: text, isError: failed });
    };

    const onAbort = () => { aborted = true; killTree(); setTimeout(() => done(1, 'SIGKILL'), 200); };
    if (abortSignal) abortSignal.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => { timedOut = true; killTree(); setTimeout(() => done(1, 'SIGKILL'), 200); }, spec.timeoutMs);
    if (timer.unref) timer.unref();

    child.stdout.setEncoding('utf8'); // a character split over two chunks stays whole (hunt 61)
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (d) => { if (out.length < MAX_OUT * 2) out += d.toString(); });
    child.stderr.on('data', (d) => { if (err.length < MAX_OUT * 2) err += d.toString(); });
    child.on('error', (e) => { err += '\n' + e.message; done(1, null); });
    child.on('close', (code, sig) => done(code, sig));

    if (child.stdin) child.stdin.on('error', () => {}); // EPIPE if the tool exits before reading
    try {
      child.stdin.write(payload);
      child.stdin.end();
    } catch (_) {}
  });
}

function listTools() {
  if (!fs.existsSync(ROOT)) return [];
  const out = [];
  for (const f of fs.readdirSync(ROOT).sort()) {
    if (!f.endsWith('.json')) continue;
    try {
      const s = JSON.parse(fs.readFileSync(path.join(ROOT, f), 'utf8'));
      if (s && s.name && s.script && NAME_RE.test(String(s.name)) && !reservedName(s.name)) out.push(s);
    } catch (_) {}
  }
  return out;
}

function mountInto(spec, toolDefinitions, executorsByTool, executors) {
  if (!spec || !NAME_RE.test(String(spec.name || '')) || reservedName(spec.name)) throw new Error('reserved tool name');
  assertFreeName(spec.name, { toolDefinitions, executorsByTool });
  const execKey = 'custom_' + spec.name;
  const def = { name: spec.name, description: spec.description, parameters: spec.parameters };
  const idx = toolDefinitions.findIndex((t) => t.name === spec.name);
  if (idx >= 0) toolDefinitions[idx] = def;
  else toolDefinitions.push(def);
  executorsByTool[spec.name] = execKey;
  executors[execKey] = makeExecutor(spec);
}

function registerAll(toolDefinitions, executorsByTool, executors) {
  const list = listTools();
  for (const spec of list) {
    try { mountInto(spec, toolDefinitions, executorsByTool, executors); } catch (_) {}
  }
  return list.length;
}

function saveTool(rawSpec, registries) {
  const spec = normalizeSpec(rawSpec);
  assertFreeName(spec.name, registries); // before the file is written, so a refused name never persists
  writeAtomic(path.join(ROOT, spec.name + '.json'), spec);
  if (registries) {
    mountInto(spec, registries.toolDefinitions, registries.executorsByTool, registries.executors);
  }
  return spec;
}

function deleteTool(name, registries) {
  const clean = String(name || '').trim();
  if (!NAME_RE.test(clean)) return { ok: false, error: 'invalid tool name' };
  const file = path.join(ROOT, clean + '.json');
  const existed = fs.existsSync(file);
  if (existed) try { fs.unlinkSync(file); } catch (_) {}
  if (registries && isCustomMount(clean, registries.executorsByTool)) { // never unmount a built-in or MCP tool of that name
    const { toolDefinitions, executorsByTool, executors } = registries;
    for (let i = toolDefinitions.length - 1; i >= 0; i--) {
      if (toolDefinitions[i].name === clean) toolDefinitions.splice(i, 1);
    }
    delete executorsByTool[clean];
    delete executors['custom_' + clean];
  }
  return { ok: true, deleted: existed, name: clean };
}

module.exports = {
  setRoot, getRoot, normalizeSpec, inferRuntime, argEnv, listTools, registerAll, saveTool, deleteTool, makeExecutor,
};
