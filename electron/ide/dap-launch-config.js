'use strict';

// Launch configurations for the DAP debugger: read .vscode/launch.json
// (JSONC: comments and trailing commas allowed), substitute VS Code style
// ${variables}, and fall back to a sensible per-language default for the
// active file when there is no launch.json entry.

const fs = require('fs');
const os = require('os');
const path = require('path');

// Remove // and /* */ comments and trailing commas, leaving strings intact.
function stripJsonc(text) {
  const src = String(text || '').replace(/^﻿/, '');
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (inStr) {
      out += c;
      if (c === '\\') { out += n || ''; i += 2; continue; }
      if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') { inStr = true; out += c; i++; continue; }
    if (c === '/' && n === '/') {
      while (i < src.length && src[i] !== '\n') i++;
      continue;
    }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < src.length && !(src[i] === '*' && src[i + 1] === '/')) i++;
      i += 2;
      continue;
    }
    out += c;
    i++;
  }
  // Trailing commas before } or ] (outside strings: strings were copied
  // verbatim, so re-scan with string awareness).
  let res = '';
  inStr = false;
  for (let j = 0; j < out.length; j++) {
    const c = out[j];
    if (inStr) {
      res += c;
      if (c === '\\') { res += out[j + 1] || ''; j++; continue; }
      if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') { inStr = true; res += c; continue; }
    if (c === ',') {
      let k = j + 1;
      while (k < out.length && /\s/.test(out[k])) k++;
      if (out[k] === '}' || out[k] === ']') continue;
    }
    res += c;
  }
  return res;
}

function parseJsonc(text) {
  return JSON.parse(stripJsonc(text));
}

function readLaunchJson(cwd) {
  if (!cwd) return { ok: true, configurations: [], file: null };
  const file = path.join(cwd, '.vscode', 'launch.json');
  if (!fs.existsSync(file)) return { ok: true, configurations: [], file: null };
  try {
    const json = parseJsonc(fs.readFileSync(file, 'utf8'));
    const configurations = Array.isArray(json && json.configurations) ? json.configurations.filter((c) => c && typeof c === 'object') : [];
    return { ok: true, configurations, file };
  } catch (err) {
    return { ok: false, configurations: [], file, error: `.vscode/launch.json could not be parsed: ${err.message}` };
  }
}

// launch.json "type" -> Akron adapter id.
const TYPE_TO_ADAPTER = {
  node: 'js-debug',
  'pwa-node': 'js-debug',
  'node-terminal': 'js-debug',
  python: 'debugpy',
  debugpy: 'debugpy',
  go: 'delve',
  lldb: 'codelldb',
  codelldb: 'codelldb',
  java: 'java-debug',
};

function adapterForType(type) {
  return TYPE_TO_ADAPTER[String(type || '').toLowerCase()] || null;
}

function substituteVariables(value, ctx) {
  if (typeof value === 'string') {
    return value.replace(/\$\{([^}]+)\}/g, (whole, name) => {
      if (name.startsWith('env:')) return process.env[name.slice(4)] || '';
      if (name.startsWith('config:') || name.startsWith('command:') || name.startsWith('input:')) return whole;
      const v = ctx[name];
      return v === undefined ? whole : String(v);
    });
  }
  if (Array.isArray(value)) return value.map((v) => substituteVariables(v, ctx));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = substituteVariables(v, ctx);
    return out;
  }
  return value;
}

function variableContext(cwd, filePath) {
  const ws = cwd || (filePath ? path.dirname(filePath) : process.cwd());
  const file = filePath || '';
  const ext = path.extname(file);
  return {
    workspaceFolder: ws,
    workspaceRoot: ws,
    workspaceFolderBasename: path.basename(ws),
    cwd: ws,
    file,
    fileDirname: file ? path.dirname(file) : ws,
    fileBasename: file ? path.basename(file) : '',
    fileExtname: ext,
    fileBasenameNoExtension: file ? path.basename(file, ext) : '',
    relativeFile: file ? path.relative(ws, file) : '',
    relativeFileDirname: file ? path.relative(ws, path.dirname(file)) : '',
    userHome: os.homedir(),
    pathSeparator: path.sep,
    '/': path.sep,
  };
}

function findUp(startDir, name, stopDir) {
  let dir = startDir;
  for (let i = 0; i < 40 && dir; i++) {
    const cand = path.join(dir, name);
    if (fs.existsSync(cand)) return cand;
    if (stopDir && path.resolve(dir) === path.resolve(stopDir)) break;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

function cargoBinaryFor(filePath, cwd) {
  const manifest = findUp(path.dirname(filePath), 'Cargo.toml', null);
  if (!manifest) return null;
  const root = path.dirname(manifest);
  let name = path.basename(root);
  try {
    const toml = fs.readFileSync(manifest, 'utf8');
    const pkg = /\[package\][\s\S]*?\bname\s*=\s*"([^"]+)"/.exec(toml);
    if (pkg) name = pkg[1];
  } catch (_) {}
  const exe = process.platform === 'win32' ? `${name}.exe` : name;
  return { root, program: path.join(root, 'target', 'debug', exe), cwd: cwd || root };
}

const JS_EXT = /^\.(js|mjs|cjs|ts|mts|cts)$/i;
const C_EXT = /^\.(c)$/i;
const CPP_EXT = /^\.(cc|cpp|cxx|c\+\+)$/i;

// Default launch config for the active file, or null when the language has
// no debugger mapping.
function defaultConfigFor(filePath, cwd) {
  if (!filePath) return null;
  const ext = path.extname(filePath);
  const workDir = cwd || path.dirname(filePath);
  if (JS_EXT.test(ext)) {
    return {
      name: `Launch ${path.basename(filePath)} (Node)`,
      type: 'pwa-node',
      request: 'launch',
      program: filePath,
      cwd: workDir,
      console: 'internalConsole',
      skipFiles: ['<node_internals>/**'],
      sourceMaps: true,
    };
  }
  if (/^\.py$/i.test(ext)) {
    return {
      name: `Launch ${path.basename(filePath)} (Python)`,
      type: 'python',
      request: 'launch',
      program: filePath,
      cwd: workDir,
      console: 'internalConsole',
      justMyCode: true,
    };
  }
  if (/^\.go$/i.test(ext)) {
    return {
      name: `Launch package ${path.basename(path.dirname(filePath))} (Go)`,
      type: 'go',
      request: 'launch',
      mode: 'debug',
      program: path.dirname(filePath),
      cwd: workDir,
    };
  }
  if (/^\.rs$/i.test(ext)) {
    const cargo = cargoBinaryFor(filePath, cwd);
    if (!cargo) {
      return {
        name: `Launch ${path.basename(filePath)} (Rust, rustc)`,
        type: 'lldb',
        request: 'launch',
        program: path.join(path.dirname(filePath), path.basename(filePath, ext)),
        cwd: workDir,
        akronPreLaunch: { command: 'rustc', args: ['-g', filePath, '-o', path.join(path.dirname(filePath), path.basename(filePath, ext))], cwd: path.dirname(filePath) },
      };
    }
    return {
      name: `Launch ${path.basename(cargo.root)} (Rust, cargo)`,
      type: 'lldb',
      request: 'launch',
      program: cargo.program,
      cwd: cargo.cwd,
      akronPreLaunch: { command: 'cargo', args: ['build'], cwd: cargo.root },
    };
  }
  if (C_EXT.test(ext) || CPP_EXT.test(ext)) {
    const out = path.join(path.dirname(filePath), path.basename(filePath, ext) + (process.platform === 'win32' ? '.exe' : ''));
    const compiler = C_EXT.test(ext) ? 'cc' : 'c++';
    return {
      name: `Launch ${path.basename(filePath)} (${C_EXT.test(ext) ? 'C' : 'C++'})`,
      type: 'lldb',
      request: 'launch',
      program: out,
      cwd: workDir,
      akronPreLaunch: { command: compiler, args: ['-g', '-O0', filePath, '-o', out], cwd: path.dirname(filePath) },
    };
  }
  if (/^\.java$/i.test(ext)) {
    // java-debug resolves classPaths from jdtls (vscode.java.resolveClasspath) at launch.
    let pkg = '';
    try { const m = /^\s*package\s+([\w.]+)\s*;/m.exec(fs.readFileSync(filePath, 'utf8').slice(0, 20000)); if (m) pkg = m[1]; } catch (_) {}
    const cls = path.basename(filePath, ext);
    return {
      name: `Launch ${cls} (Java)`,
      type: 'java',
      request: 'launch',
      mainClass: pkg ? `${pkg}.${cls}` : cls,
      cwd: workDir,
      console: 'internalConsole',
    };
  }
  return null;
}

// Configurations offered in the Run & Debug picker: launch.json entries
// first, then the default for the active file.
function listConfigs({ cwd, filePath } = {}) {
  const lj = readLaunchJson(cwd);
  const items = lj.configurations.map((c, idx) => ({
    id: `launch:${idx}`,
    name: String(c.name || `Configuration ${idx + 1}`),
    type: c.type || '',
    request: c.request || 'launch',
    adapter: adapterForType(c.type),
    source: 'launch.json',
  }));
  const def = defaultConfigFor(filePath, cwd);
  if (def) {
    items.push({ id: 'default', name: def.name, type: def.type, request: def.request, adapter: adapterForType(def.type), source: 'default' });
  }
  return { ok: true, configurations: items, launchJson: lj.file, error: lj.ok ? undefined : lj.error };
}

const RISKY_FIELDS = ['akronPreLaunch', 'python', 'pythonPath', 'runtimeExecutable', 'runtimeArgs', 'env', 'envFile',
  'miDebuggerPath', 'debuggerPath', 'dlvToolPath', 'debugServer'];
// Hunt 58 (d2): a denylist missed fields that run commands too: node-terminal `command`, CodeLLDB `initCommands` /
// `preRunCommands` / `processCreateCommands` (`platform shell …`), delve `buildFlags` / `dlvFlags`, debugpy
// `pythonArgs` / `debugAdapterPath`, java `vmArgs` / `javaExec`, and whatever an adapter adds next. Now every key
// outside this allowlist (fields that only say WHAT to debug and how to show it) needs the user's yes as well.
const SAFE_FIELDS = new Set([
  'name', 'type', 'request', 'program', 'args', 'cwd', 'stopOnEntry', 'console', 'internalConsoleOptions',
  'skipFiles', 'sourceMaps', 'outFiles', 'resolveSourceMapLocations', 'sourceMapPathOverrides', 'smartStep',
  'showAsyncStacks', 'autoAttachChildProcesses', 'localRoot', 'remoteRoot', 'address', 'host', 'port', 'timeout',
  'restart', 'presentation', 'preLaunchTask', 'postDebugTask', 'justMyCode', 'module', 'pathMappings', 'subProcess',
  'redirectOutput', 'showReturnValue', 'django', 'jinja', 'mode', 'showGlobalVariables', 'substitutePath',
  'mainClass', 'projectName', 'classPaths', 'modulePaths', 'sourceLanguages', 'processId', 'pid', 'outputCapture', 'attachSimplePort', 'showLog', 'logOutput', 'dlvLoadConfig',
  'apiVersion', 'gevent', 'purpose', 'autoReload', 'logToFile', 'expressions', 'sourceFileMap', 'terminal', 'relativePathBase',
  'hostName',
]);
function riskyLaunchFields(cfg) {
  const out = [];
  if (!cfg || typeof cfg !== 'object') return out;
  const keys = [...RISKY_FIELDS, ...Object.keys(cfg).filter((k) => !SAFE_FIELDS.has(k) && !RISKY_FIELDS.includes(k))];
  for (const k of keys) {
    const v = cfg[k];
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) continue;
    if (k === 'debugServer' && !/[\\/]|\.\w+$/.test(String(v)) && /^\d+$/.test(String(v))) continue; // a plain port number runs nothing
    let text;
    if (k === 'akronPreLaunch' && v && typeof v === 'object') text = [v.command, ...(Array.isArray(v.args) ? v.args : [])].map(String).join(' ');
    else { try { text = typeof v === 'string' ? v : JSON.stringify(v); } catch (_) { text = String(v); } }
    out.push({ field: k, value: String(text).slice(0, 400) });
  }
  return out;
}

// Resolve the config to run. configId: 'launch:<n>' | 'default' | undefined
// (undefined picks the default for the file, else the first launch.json entry).
function resolveLaunch({ cwd, filePath, configId, config } = {}) {
  const ctx = variableContext(cwd, filePath);
  let raw = null;
  let source = 'default';
  if (config && typeof config === 'object') {
    raw = config;
    source = 'inline';
  } else if (configId && String(configId).startsWith('launch:')) {
    const lj = readLaunchJson(cwd);
    if (!lj.ok) return { ok: false, error: lj.error };
    raw = lj.configurations[Number(String(configId).slice(7))];
    source = 'launch.json';
    if (!raw) return { ok: false, error: `Launch configuration ${configId} no longer exists in .vscode/launch.json` };
  } else {
    raw = defaultConfigFor(filePath, cwd);
    if (!raw && !configId) {
      const lj = readLaunchJson(cwd);
      // Never auto-pick a launch.json entry that carries akronPreLaunch (a cloned repo could run a command): the user must choose it.
      const first = lj.configurations.find((c) => c && typeof c === 'object' && !c.akronPreLaunch);
      if (first && lj.configurations[0] === first) { raw = first; source = 'launch.json'; }
    }
  }
  if (!raw) {
    const ext = filePath ? path.extname(filePath) : '';
    return { ok: false, error: `No debugger for "${ext || 'this file'}". Add a configuration to .vscode/launch.json, or open a JavaScript/TypeScript, Python, Go, Rust, C/C++ or Java file.` };
  }
  const resolved = substituteVariables(raw, ctx);
  const adapter = adapterForType(resolved.type);
  if (!adapter) {
    const hint = /^cpp(dbg|vsdbg)$/i.test(String(resolved.type)) ? ' Use "type": "lldb" (CodeLLDB) for C/C++.' : '';
    return { ok: false, error: `Debug type "${resolved.type}" is not supported. Supported: node, pwa-node, python, go, lldb, java.${hint}` };
  }
  const notes = [];
  if (resolved.preLaunchTask) notes.push(`preLaunchTask "${resolved.preLaunchTask}" is a VS Code task and was skipped; build first or use "akronPreLaunch".`);
  if (resolved.type === 'node') resolved.type = 'pwa-node';
  if (resolved.request !== 'attach') resolved.request = 'launch';
  if (adapter === 'debugpy' && !resolved.console) resolved.console = 'internalConsole';
  if (adapter === 'js-debug' && (!resolved.console || resolved.console === 'integratedTerminal' || resolved.console === 'externalTerminal')) {
    resolved.console = 'internalConsole';
  }
  if (!resolved.cwd) resolved.cwd = ctx.workspaceFolder;
  // akronPreLaunch from launch.json / an inline config is project-controlled: the caller must confirm the exact command.
  // The same goes for every field that chooses which program runs the debugger / what it loads (python, runtime, env, ...).
  const riskyFields = source !== 'default' ? riskyLaunchFields(resolved) : [];
  const preLaunchNeedsConfirm = riskyFields.length > 0;
  return { ok: true, config: resolved, adapter, source, notes, preLaunchNeedsConfirm, riskyFields };
}

module.exports = {
  riskyLaunchFields,
  stripJsonc,
  parseJsonc,
  readLaunchJson,
  substituteVariables,
  variableContext,
  adapterForType,
  defaultConfigFor,
  listConfigs,
  resolveLaunch,
};
