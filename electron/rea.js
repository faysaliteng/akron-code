'use strict';
/**
 * Built-in REA (`https://github.com/morluto/rea`, `rea-agents`) integration.
 *
 * Locates a supported Node.js runtime (^22.23.4 || ^24.22.1 || >=26.12.1 —
 * needed because Electron embeds Node 20 while REA targets Node 22/24/26+),
 * discovers the installed `rea-agents` package (userData, app resources, Volta,
 * Homebrew, global npm, or PATH/npx), connects its 263-tool MCP server on stdio
 * under serverId "rea", and provides one-shot CLI / doctor / install helpers.
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawn, execFileSync } = require('child_process');
const mcpSchema = require('./mcp-schema');

const MAX_CLI_BYTES = 200 * 1024;

/** Windows-safe spawn plan for a command that may be a .cmd/.bat shim (see dep-manager.buildSpawn). */
function winSpawn(cmd, args, env, opts = {}) {
  try {
    const dm = require('./dep-manager');
    return dm.buildSpawn(cmd, args, { env: env || process.env, resolveNpmCli: () => dm.findNpmCli(env || process.env), ...opts });
  } catch (_) { return { cmd, args, verbatim: false }; }
}

// The prompts of REA ("Reverse Engineer Anything") by morluto, https://github.com/morluto/rea. MIT licence, Copyright (c) 2026
// morluto; its text is in resources/skills/reverse-engineer-anything/LICENSE and in the app's licenses/prompts.txt.
const REA_BUILTIN_PROMPTS = [
  {
    serverId: 'rea',
    serverName: 'rea',
    name: 'investigate_feature',
    title: 'Investigate a feature',
    description: 'Trace a feature through relevant artifact, symbol, and function evidence while distinguishing observations, inferences, and residual unknowns.',
    arguments: [
      { name: 'feature', description: 'Feature, behavior, string, or symbol to investigate', required: true },
      { name: 'target_path', description: 'Absolute target path; omit when the intended target is already open', required: false },
    ],
  },
  {
    serverId: 'rea',
    serverName: 'rea',
    name: 'compare_application_versions',
    title: 'Compare application versions',
    description: 'Compare two shipped application artifacts through complete inventory and optional static or runtime evidence without equating missing data with unchanged behavior.',
    arguments: [
      { name: 'left_target_path', description: 'Absolute path to the earlier or baseline target', required: true },
      { name: 'right_target_path', description: 'Absolute path to the later or candidate target', required: true },
    ],
  },
  {
    serverId: 'rea',
    serverName: 'rea',
    name: 'verify_reconstruction',
    title: 'Verify a reconstruction',
    description: 'Evaluate a finite reconstruction specification against retained Evidence comparisons without broadening pass results into global equivalence claims.',
    arguments: [
      { name: 'reconstruction_goal', description: 'Finite behavior or structure the reconstruction is expected to satisfy', required: true },
    ],
  },
  {
    serverId: 'rea',
    serverName: 'rea',
    name: 'trace_crash',
    title: 'Trace a crash',
    description: 'Correlate a crash symptom with static call and reference evidence plus optional process capture observations.',
    arguments: [
      { name: 'crash_signal', description: 'Crash message, exception, signal, address, or reproducible symptom', required: true },
      { name: 'target_path', description: 'Absolute target path; omit when the intended target is already open', required: false },
    ],
  },
  {
    serverId: 'rea',
    serverName: 'rea',
    name: 'audit_residual_unknowns',
    title: 'Audit residual unknowns',
    description: 'Review current residual-unknown heads against retained evidence, revision integrity, and declared authority without silently closing unanswered questions.',
    arguments: [
      { name: 'audit_scope', description: 'Decision, risk, or investigation scope the unknown audit must support', required: true },
    ],
  },
  {
    serverId: 'rea',
    serverName: 'rea',
    name: 'prepare_bounded_process_capture',
    title: 'Prepare a bounded process capture',
    description: 'Choose a command, inputs, observations, and stopping conditions for a process capture that answers the behavioral question.',
    arguments: [
      { name: 'behavior_question', description: 'Behavioral question the capture must answer and stopping condition', required: true },
      { name: 'executable', description: 'Command name or executable path requested for the scenario', required: true },
      { name: 'working_directory', description: 'Working directory requested for the scenario', required: true },
    ],
  },
];

async function expandReaPrompt(mcpClient, promptName, argText, cwd) {
  const cleanName = String(promptName || '').trim();
  const promptMeta = REA_BUILTIN_PROMPTS.find((p) => p.name === cleanName);
  const rawArgs = String(argText || '').trim();
  const parsedArgs = {};
  // Parse key=value pairs if supplied, otherwise bind rawArgs to the first required argument.
  if (rawArgs) {
    const kvPairs = [...rawArgs.matchAll(/(\w+)=(?:"([^"]*)"|'([^']*)'|(\S+))/g)];
    if (kvPairs.length) {
      for (const m of kvPairs) parsedArgs[m[1]] = m[2] != null ? m[2] : (m[3] != null ? m[3] : m[4]);
    } else if (promptMeta && promptMeta.arguments && promptMeta.arguments.length) {
      parsedArgs[promptMeta.arguments[0].name] = rawArgs;
      if (promptMeta.arguments.some((a) => a.name === 'working_directory') && cwd) parsedArgs.working_directory = cwd;
    }
  }
  const hasAllRequired = promptMeta
    ? (promptMeta.arguments || []).filter((a) => a.required).every((a) => Boolean(parsedArgs[a.name]))
    : false;

  if (mcpClient && hasAllRequired) {
    try {
      await ensureConnected(mcpClient);
      const res = await mcpClient.getPrompt('rea', cleanName, parsedArgs);
      if (res && res.text) return res.text;
    } catch (_) {}
  }

  const desc = (promptMeta && promptMeta.description) || `Run REA guided workflow ${cleanName}.`;
  return [
    `[REA Guided Workflow: mcp:rea:${cleanName}]`,
    desc,
    rawArgs ? `Target / Input: ${rawArgs}` : `Working folder: ${cwd || process.cwd()}`,
    `Use the built-in \`rea\` tool (action="search", action="call" on relevant REA tools such as guided_workflows, trace_feature, trace_application_feature, compare_application_versions, inspect_recorded_crash, verify_reconstruction, audit_residual_unknowns, capture_process_scenario, and evidence-bundle tools) to carry out this workflow systematically. Explicitly separate direct observations from inferences and list any residual unknowns.`,
  ].join('\n\n');
}
let cachedNode = null;
// The rea-agents release Akron installs and runs through npx (one pin for both).
const REA_VERSION = '6.10.1';
let cachedInstall = null;
let inflightConnect = null;

function isSupportedNodeVersion(ver) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(String(ver || '').trim());
  if (!m) return false;
  const major = Number(m[1]);
  const minor = Number(m[2]);
  const patch = Number(m[3]);
  if (major === 22) return minor > 23 || (minor === 23 && patch >= 4);
  if (major === 24) return minor > 22 || (minor === 22 && patch >= 1);
  if (major >= 26) return major > 26 || minor > 12 || (minor === 12 && patch >= 1);
  return false;
}

function defaultExtraPathDirs() {
  const home = os.homedir();
  const dirs = [];
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    const localApp = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
    dirs.push(
      path.join(localApp, 'Volta', 'bin'),
      path.join(appData, 'npm'),
      'C:\\Program Files\\nodejs',
    );
  } else {
    dirs.push(
      path.join(home, '.volta', 'bin'),
      '/opt/homebrew/bin',
      '/opt/homebrew/sbin',
      '/usr/local/bin',
      path.join(home, '.local', 'bin'),
      path.join(home, '.bun', 'bin'),
      path.join(home, '.cargo', 'bin'),
      path.join(home, '.asdf', 'shims'),
      path.join(home, '.mise', 'shims'),
      path.join(home, '.local', 'share', 'mise', 'shims'),
      path.join(home, '.fnm', 'aliases', 'default', 'bin'),
      '/Applications/Hopper Disassembler v4.app/Contents/MacOS',
      '/Applications/Wireshark.app/Contents/MacOS',
    );
    try {
      const nvmDir = path.join(home, '.nvm', 'versions', 'node');
      if (fs.existsSync(nvmDir)) {
        const vers = fs.readdirSync(nvmDir).sort().reverse();
        if (vers.length) dirs.push(path.join(nvmDir, vers[0], 'bin'));
      }
    } catch (_) {}
  }
  return dirs;
}

function enrichProcessPath() {
  const cur = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const curSet = new Set(cur);
  const add = [];
  for (const d of defaultExtraPathDirs()) {
    try {
      if (d && !curSet.has(d) && fs.existsSync(d)) {
        curSet.add(d);
        add.push(d);
      }
    } catch (_) {}
  }
  if (add.length) {
    // Hunt 58 (d19): appended, not prepended. This runs at app start for the WHOLE app, and putting ~/.local/bin,
    // ~/.bun/bin, ~/.cargo/bin … first let any program there shadow the system's git, python3 or node for every
    // later spawn. The PATH the app started with keeps priority; these folders only fill gaps.
    process.env.PATH = cur.concat(add).join(path.delimiter);
  }
  return process.env.PATH || '';
}

function compareSemverDesc(a, b) {
  const pa = String(a || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pb[i] || 0) !== (pa[i] || 0)) return (pb[i] || 0) - (pa[i] || 0);
  }
  return 0;
}

function probeNodeBinary(binPath) {
  try {
    if (!binPath) return null;
    if (path.isAbsolute(binPath) && !fs.existsSync(binPath)) return null;
    const out = execFileSync(binPath, ['-v'], { encoding: 'utf8', timeout: 2500, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    if (!isSupportedNodeVersion(out)) return null;
    return { nodePath: binPath, version: out };
  } catch (_) {
    return null;
  }
}

function freshCachedNode(opts) {
  if (!cachedNode || opts.force) return null;
  return fs.existsSync(cachedNode.nodePath) || !path.isAbsolute(cachedNode.nodePath) ? cachedNode : null;
}

// Hunt 58 (d19): a failed search was not remembered, so with no supported Node every status() poll ran
// `node -v` (up to 2.5 s each) for every candidate on the main thread. A miss is now kept for NODE_MISS_MS.
const NODE_MISS_MS = 30000;
let nodeMissAt = 0;
const nodeSearch = { candidates: () => nodeCandidates(), probe: (c) => probeNodeBinary(c), probeAsync: (c) => probeNodeBinaryAsync(c) };
function recentNodeMiss(opts) { return !opts.force && nodeMissAt && Date.now() - nodeMissAt < NODE_MISS_MS; }

function resolveNodeRuntime(opts = {}) {
  const hit0 = freshCachedNode(opts);
  if (hit0) return hit0;
  if (recentNodeMiss(opts)) return null;
  for (const cand of nodeSearch.candidates()) {
    const hit = nodeSearch.probe(cand);
    if (hit) { cachedNode = hit; nodeMissAt = 0; return hit; }
  }
  nodeMissAt = Date.now();
  return null;
}

/**
 * The same search without blocking the main thread. `node -v` through execFileSync froze the
 * window 1.2 s at every launch on the Windows 11 VM (debug log, 9 Dec: slow-timer main.js:1540,
 * the REA warm-up), and up to 2.5 s per candidate that hangs. ensureConnected() runs this first,
 * so buildSpawnSpec() finds the answer cached.
 */
async function resolveNodeRuntimeAsync(opts = {}) {
  const hit0 = freshCachedNode(opts);
  if (hit0) return hit0;
  if (recentNodeMiss(opts)) return null;
  for (const cand of nodeSearch.candidates()) {
    const hit = await nodeSearch.probeAsync(cand);
    if (hit) { cachedNode = hit; nodeMissAt = 0; return hit; }
  }
  nodeMissAt = Date.now();
  return null;
}

/** A computer without Node gets it here (parts.js). */
async function fetchNodeIfNone() {
  if (!(await resolveNodeRuntimeAsync()) && (await require('./parts').needAll(['node'])).ok) await resolveNodeRuntimeAsync({ force: true });
}

/**
 * A Node with npm and npx beside it, for putting REA in and for running it through npx. The Node that the Rust version's
 * back end runs on (paths.appNode) has neither and is found first, so REA could not be put in at all there (1 Jan 2027).
 * fetch: with no such Node on this computer, the app's own part (parts.js) is fetched; work in the background never does that.
 */
let cachedNpmNode = null;
const beside = (nodePath, name) => path.join(path.dirname(nodePath), process.platform === 'win32' ? `${name}.cmd` : name);
const hasNpm = (rt) => Boolean(rt) && (!path.isAbsolute(rt.nodePath) || fs.existsSync(beside(rt.nodePath, 'npm')));
async function nodeWithNpm({ fetch = true } = {}) {
  if (cachedNpmNode && path.isAbsolute(cachedNpmNode.nodePath) && hasNpm(cachedNpmNode)) return cachedNpmNode;
  const parts = require('./parts');
  const look = async () => {
    const first = await resolveNodeRuntimeAsync();
    if (hasNpm(first)) return first;
    const exe = process.platform === 'win32' ? 'node.exe' : 'node'; const own = require('./paths').bundledNodeDir();
    // The stand-ins on PATH (parts.js) are no Node: to ask one for its version would fetch it.
    const onPath = String(process.env.PATH || '').split(path.delimiter).filter((d) => d && !isStandInDir(d)).map((d) => path.join(d, exe));
    for (const c of new Set([...nodeSearch.candidates(), ...onPath, ...(own ? [path.join(own, exe)] : [])])) {
      if (!path.isAbsolute(c) || !hasNpm({ nodePath: c })) continue;
      const hit = await nodeSearch.probeAsync(c);
      if (hit) return hit;
    }
    return null;
  };
  cachedNpmNode = await look();
  if (!cachedNpmNode && fetch && parts.canFetch('node') && (await parts.need('node')).ok) cachedNpmNode = await look();
  return cachedNpmNode;
}
function isStandInDir(dir) { try { return path.resolve(dir).startsWith(path.join(require('./parts').root(), 'bin') + path.sep); } catch (_) { return false; } }

/** Before REA is started: a Node, and where REA itself is not on this computer one that can fetch it (npx). */
async function readyToStart(opts) {
  await resolveNodeRuntimeAsync(); // fills the cache, so buildSpawnSpec() never blocks on `node -v`
  await fetchNodeIfNone();
  const inst = resolveReaInstallation(opts);
  if (!inst || inst.mode === 'npx') await nodeWithNpm();
}

function probeNodeBinaryAsync(binPath) {
  return new Promise((resolve) => {
    try {
      if (!binPath || (path.isAbsolute(binPath) && !fs.existsSync(binPath))) return resolve(null);
      require('./runtimes').execFileOffThread(binPath, ['-v'], { encoding: 'utf8', timeout: 2500, windowsHide: true }, (err, out) => {
        const v = String(out || '').trim();
        resolve(!err && isSupportedNodeVersion(v) ? { nodePath: binPath, version: v } : null);
      });
    } catch (_) { resolve(null); }
  });
}

function nodeCandidates() {
  enrichProcessPath();
  const home = os.homedir();
  const candidates = [];
  if (process.env.AKRON_REA_NODE) candidates.push(process.env.AKRON_REA_NODE);

  const envNode = require('./paths').resolveNodeBinary();
  if (envNode && !candidates.includes(envNode)) candidates.push(envNode);

  // Volta exact node image binaries (bypasses Volta's shim pinning to older project node if any)
  try {
    const voltaNodes = path.join(home, '.volta', 'tools', 'image', 'node');
    if (fs.existsSync(voltaNodes)) {
      const vers = fs.readdirSync(voltaNodes).sort(compareSemverDesc);
      for (const v of vers) {
        candidates.push(path.join(voltaNodes, v, process.platform === 'win32' ? 'node.exe' : 'bin', process.platform === 'win32' ? '' : 'node'));
      }
    }
  } catch (_) {}

  if (process.platform === 'win32') {
    candidates.push(
      path.join(process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'Volta', 'bin', 'node.exe'),
      'C:\\Program Files\\nodejs\\node.exe',
      'node.exe',
    );
  } else {
    candidates.push(
      path.join(home, '.volta', 'bin', 'node'),
      '/opt/homebrew/bin/node',
      '/usr/local/bin/node',
    );
    try {
      const nvmDir = path.join(home, '.nvm', 'versions', 'node');
      if (fs.existsSync(nvmDir)) {
        for (const v of fs.readdirSync(nvmDir).sort(compareSemverDesc)) {
          candidates.push(path.join(nvmDir, v, 'bin', 'node'));
        }
      }
    } catch (_) {}
    candidates.push('node');
  }
  return candidates.map((c) => path.normalize(c));
}

function inspectPkgDir(dir) {
  try {
    const pkgFile = path.join(dir, 'package.json');
    const reaMjs = path.join(dir, 'scripts', 'rea.mjs');
    if (!fs.existsSync(pkgFile) || !fs.existsSync(reaMjs)) return null;
    const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
    if (pkg.name !== 'rea-agents') return null;
    return {
      mode: 'package',
      dir,
      reaMjsPath: reaMjs,
      version: String(pkg.version || ''),
      skillDir: fs.existsSync(path.join(dir, 'skills', 'reverse-engineer-anything'))
        ? path.join(dir, 'skills', 'reverse-engineer-anything')
        : null,
    };
  } catch (_) {
    return null;
  }
}

function resolveReaInstallation(opts = {}) {
  if (cachedInstall && !opts.force) {
    if (cachedInstall.mode === 'npx' || (cachedInstall.reaMjsPath && fs.existsSync(cachedInstall.reaMjsPath))) {
      return cachedInstall;
    }
  }
  enrichProcessPath();
  const home = os.homedir();
  const userDataDir = opts.userDataDir || path.join(home, '.autobot');
  const candidates = [
    path.join(userDataDir, 'rea', 'node_modules', 'rea-agents'),
  ];
  try {
    if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'rea', 'node_modules', 'rea-agents'));
  } catch (_) {}
  candidates.push(
    path.join(__dirname, '..', 'resources', 'rea', 'node_modules', 'rea-agents'),
    path.join(home, '.volta', 'tools', 'image', 'packages', 'rea-agents', 'lib', 'node_modules', 'rea-agents'),
    path.join(home, '.volta', 'tools', 'image', 'packages', 'rea-agents', 'node_modules', 'rea-agents'),
    '/opt/homebrew/lib/node_modules/rea-agents',
    '/usr/local/lib/node_modules/rea-agents',
    path.join(home, '.npm-global', 'lib', 'node_modules', 'rea-agents'),
  );
  if (process.platform === 'win32') {
    const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
    candidates.push(path.join(appData, 'npm', 'node_modules', 'rea-agents'));
  }

  for (const dir of candidates) {
    const hit = inspectPkgDir(dir);
    if (hit) {
      cachedInstall = hit;
      return hit;
    }
  }

  // Try resolving `rea` binary from PATH
  for (const pDir of String(process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const bin = path.join(pDir, process.platform === 'win32' ? 'rea.cmd' : 'rea');
    try {
      if (!fs.existsSync(bin)) continue;
      const real = fs.realpathSync(bin);
      // Case: .../node_modules/rea-agents/scripts/rea.mjs
      const up2 = path.resolve(path.dirname(real), '..');
      const hit = inspectPkgDir(up2);
      if (hit) {
        cachedInstall = hit;
        return hit;
      }
      // Volta shim or shell wrapper: fall back cleanly if non-shim binary
      if (!real.endsWith('volta-shim')) {
        const hitBin = { mode: 'bin', binPath: real, reaMjsPath: real, version: '' };
        cachedInstall = hitBin;
        return hitBin;
      }
    } catch (_) {}
  }

  // Fallback: npx
  const nodeRt = cachedNpmNode || resolveNodeRuntime();
  const npxPath = nodeRt && path.isAbsolute(nodeRt.nodePath) ? beside(nodeRt.nodePath, 'npx') : (process.platform === 'win32' ? 'npx.cmd' : 'npx');
  if (fs.existsSync(npxPath) || !path.isAbsolute(npxPath)) {
    const npxInstall = { mode: 'npx', command: npxPath, argsPrefix: ['-y', `rea-agents@${REA_VERSION}`], version: REA_VERSION };
    cachedInstall = npxInstall;
    return npxInstall;
  }

  return null;
}

function buildSpawnSpec(opts = {}) {
  const inst = resolveReaInstallation(opts);
  const nodeRt = (inst && inst.mode === 'npx' && cachedNpmNode) || resolveNodeRuntime(); // npx is a script for the Node beside it
  if (!inst) return { error: 'rea-agents is not installed and npx is unavailable.' };
  const env = { ...process.env };
  if (nodeRt && path.isAbsolute(nodeRt.nodePath)) {
    const binDir = path.dirname(nodeRt.nodePath);
    env.PATH = binDir + path.delimiter + (env.PATH || '');
  }
  if (inst.mode === 'package') {
    if (!nodeRt) {
      return { error: 'REA requires Node.js ^22.23.4 || ^24.22.1 || >=26.12.1, which was not found on this system.' };
    }
    return { command: nodeRt.nodePath, argsPrefix: [inst.reaMjsPath], env, inst, nodeRt };
  }
  if (inst.mode === 'bin') {
    return { command: inst.binPath, argsPrefix: [], env, inst, nodeRt };
  }
  return { command: inst.command, argsPrefix: inst.argsPrefix || ['-y', 'rea-agents@6.10.1'], env, inst, nodeRt };
}

async function ensureConnected(mcpClient, opts = {}) {
  if (!mcpClient) throw new Error('MCP client required');
  const existing = mcpClient.servers && mcpClient.servers.get('rea');
  if (existing && !existing.exited && Array.isArray(existing.fullTools) && existing.fullTools.length > 0 && !opts.force) {
    return {
      serverId: 'rea',
      name: existing.name || 'rea',
      toolCount: existing.fullTools.length,
      tools: existing.fullTools,
      cached: true,
    };
  }
  if (inflightConnect && !opts.force) return inflightConnect;

  inflightConnect = (async () => {
    await readyToStart(opts);
    const spec = buildSpawnSpec(opts);
    if (spec.error) throw new Error(spec.error);
    if (existing) {
      try { mcpClient.disconnect('rea'); } catch (_) {}
    }
    const info = await mcpClient.connect({
      serverId: 'rea',
      name: 'rea',
      transport: 'stdio',
      command: spec.command,
      args: [...spec.argsPrefix, 'mcp'],
      env: spec.env,
      initTimeoutMs: Number(opts.initTimeoutMs) || 30000,
    });
    const entry = mcpClient.servers.get(info.serverId);
    if (entry && (!entry.fullTools || !entry.fullTools.length)) entry.fullTools = info.tools || [];
    return {
      serverId: info.serverId,
      name: info.name || 'rea',
      toolCount: (info.tools || []).length,
      tools: info.tools || [],
      cached: false,
    };
  })().finally(() => {
    inflightConnect = null;
  });

  return inflightConnect;
}

async function searchReaTools(mcpClient, query, limit = 10, opts = {}) {
  await ensureConnected(mcpClient, opts);
  const entry = mcpClient.servers.get('rea');
  const fullTools = (entry && entry.fullTools ? entry.fullTools : []).map((t) => ({
    name: `mcp__rea__${t.name}`,
    description: `[REA] ${t.description || ''}`,
    inputSchema: t.inputSchema,
  }));
  const hits = mcpSchema.searchMcpTools(fullTools, query || '', 'rea').slice(0, Math.max(1, Math.min(Number(limit) || 10, 25)));
  return { total: fullTools.length, hits };
}

async function callReaTool(mcpClient, toolName, toolArgs, opts = {}) {
  const cleanName = String(toolName || '').trim().replace(/^mcp__rea__/, '');
  if (!cleanName) throw new Error('REA tool name is required');
  await ensureConnected(mcpClient, opts);
  return await mcpClient.callTool('rea', cleanName, toolArgs || {});
}

async function runCli(cliArgs, opts = {}) {
  await readyToStart(opts);
  const spec = buildSpawnSpec(opts);
  if (spec.error) {
    return Promise.resolve({ ok: false, exitCode: 1, stdout: '', stderr: spec.error });
  }
  const argv = Array.isArray(cliArgs)
    ? cliArgs.map(String)
    : String(cliArgs || '').trim().split(/\s+/).filter(Boolean);
  const timeoutMs = Math.max(2000, Math.min(Number(opts.timeoutMs) || 120000, 600000));
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer = null;
    let onAbort = null;
    const finish = (res) => {
      if (settled) return;
      settled = true;
      if (opts.signal && onAbort) opts.signal.removeEventListener('abort', onAbort);
      if (timer) clearTimeout(timer);
      resolve(res);
    };
    let child;
    try {
      // Windows: Node refuses to spawn .cmd/.bat without a shell (EINVAL); buildSpawn quotes them for cmd.exe.
      const sp = winSpawn(spec.command, [...spec.argsPrefix, ...argv], spec.env);
      child = spawn(sp.cmd, sp.args, {
        cwd: opts.cwd || process.cwd(),
        env: spec.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsVerbatimArguments: sp.verbatim,
      });
    } catch (e) {
      return finish({ ok: false, exitCode: 1, stdout: '', stderr: e.message || String(e) });
    }
    onAbort = () => {
      require('./lifecycle').killTree(child, { graceMs: 1000 });
      finish({ ok: false, exitCode: 130, stdout, stderr: stderr + '\n[aborted]' });
    };
    if (opts.signal) {
      if (opts.signal.aborted) return onAbort();
      opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    timer = setTimeout(() => {
      require('./lifecycle').killTree(child, { signal: 'SIGKILL' });
      finish({ ok: false, exitCode: 124, stdout, stderr: stderr + `\n[timed out after ${timeoutMs}ms]` });
    }, timeoutMs);
    child.stdout.on('data', (d) => {
      if (stdout.length < MAX_CLI_BYTES) stdout += d.toString().slice(0, MAX_CLI_BYTES - stdout.length);
    });
    child.stderr.on('data', (d) => {
      if (stderr.length < MAX_CLI_BYTES) stderr += d.toString().slice(0, MAX_CLI_BYTES - stderr.length);
    });
    child.on('error', (e) => finish({ ok: false, exitCode: 1, stdout, stderr: stderr || e.message || String(e) }));
    child.on('close', (code) => finish({ ok: code === 0, exitCode: code == null ? 1 : code, stdout, stderr }));
  });
}

function skillIsBundled() {
  try {
    if (process.resourcesPath && fs.existsSync(path.join(process.resourcesPath, 'skills', 'reverse-engineer-anything', 'SKILL.md'))) return true;
  } catch (_) {}
  return fs.existsSync(path.join(__dirname, '..', 'resources', 'skills', 'reverse-engineer-anything', 'SKILL.md'));
}

function status(mcpClient, opts = {}) {
  const nodeRt = resolveNodeRuntime();
  const inst = resolveReaInstallation(opts);
  const entry = mcpClient && mcpClient.servers ? mcpClient.servers.get('rea') : null;
  const connected = Boolean(entry && !entry.exited && Array.isArray(entry.fullTools) && entry.fullTools.length > 0);
  const available = Boolean(inst && (inst.mode !== 'package' || nodeRt));
  return {
    ok: available,
    available,
    connected,
    serverId: 'rea',
    version: (inst && inst.version) || '',
    mode: (inst && inst.mode) || 'missing',
    nodePath: (nodeRt && nodeRt.nodePath) || '',
    nodeVersion: (nodeRt && nodeRt.version) || '',
    reaPath: (inst && (inst.dir || inst.reaMjsPath || inst.command)) || '',
    toolCount: entry && Array.isArray(entry.fullTools) ? entry.fullTools.length : 0,
    skillBundled: skillIsBundled(),
  };
}

const ENGINES = { hopper: 'Hopper', ghidra: 'Ghidra', 'ida-registration': 'IDA', jadx: 'JADX', 'kuna-installation': 'Kuna' };
/**
 * REA's report about itself in sentences, or null when it is none. REA calls itself "not healthy" as long as one of the
 * big analysis programs is missing, and nobody has all of them; its own tools work without them.
 */
function doctorWords(text) {
  let report = null;
  try { report = JSON.parse(text); } catch (_) { return null; }
  const all = report && Array.isArray(report.scope_checks) ? report.scope_checks.filter((c) => c && c.name) : [];
  if (!all.length) return null;
  // Whether REA is also entered in Claude Code, Codex, Cursor and so on is their matter: Akron starts it itself and brings its
  // skill. And what only Hopper needs (Linux) says nothing as long as there is no Hopper.
  const hopper = all.some((c) => c.name === 'hopper' && c.ok);
  const checks = all.filter((c) => !/^registration(_\w+)?:/.test(c.name) && !(c.name === 'skill:identity' && skillIsBundled()) && (hopper || c.name !== 'hopper-demo-runtime'));
  const line = (c) => `- ${ENGINES[c.name] || c.name}: ${c.remediation || c.detail || c.classification || 'no details'}`;
  const missed = checks.filter((c) => !c.ok);
  const engines = missed.filter((c) => c.classification === 'missing_analysis_engine');
  const wrong = missed.filter((c) => !engines.includes(c));
  const good = checks.filter((c) => c.ok).map((c) => (c.name === 'node' ? `Node ${c.detail}` : c.name === 'host' ? `this computer (${c.detail})` : ENGINES[c.name] || c.name));
  const out = [wrong.length ? 'REA runs, but something needs a look:' : 'REA works.', ...wrong.map(line)];
  if (good.length) out.push(`Checked and fine: ${good.join(', ')}.`);
  if (engines.length) out.push('', 'Not on this computer. REA works without them; add one only if you want its deeper analysis:', ...engines.map(line));
  return { ok: !wrong.length, output: out.join('\n') };
}

async function doctor(mcpClient, opts = {}) {
  const cli = await runCli(['doctor', '--json'], { ...opts, timeoutMs: 240000 }); // the first time npx fetches REA: over a minute on a slow Windows machine
  const words = doctorWords(cli.stdout);
  return {
    ok: words ? words.ok : cli.ok,
    exitCode: cli.exitCode,
    output: words ? words.output : [cli.stdout, cli.stderr].filter(Boolean).join('\n').trim(),
    status: status(mcpClient, opts),
  };
}

/** unattended: the daily upkeep. It fetches no Node for that. */
async function installOrUpdate({ userDataDir, mcpClient, unattended = false } = {}) {
  await resolveNodeRuntimeAsync({ force: true });
  const nodeRt = await nodeWithNpm({ fetch: !unattended });
  if (!nodeRt) throw new Error('Node.js ^22.23.4 || ^24.22.1 || >=26.12.1 with npm is required to install REA.');
  const targetDir = path.join(userDataDir || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'))), 'rea');
  fs.mkdirSync(targetDir, { recursive: true });
  const npmBin = path.isAbsolute(nodeRt.nodePath)
    ? beside(nodeRt.nodePath, 'npm')
    : (process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const env = { ...process.env };
  if (path.isAbsolute(nodeRt.nodePath)) {
    env.PATH = path.dirname(nodeRt.nodePath) + path.delimiter + (env.PATH || '');
  }
  const out = await new Promise((resolve) => {
    let buf = '';
    // d19: the version Akron is tested with (the npx fallback runs the same one), never whatever `latest` is today.
    const sp = winSpawn(npmBin, ['install', '--no-audit', '--no-fund', '--prefix', targetDir, `rea-agents@${REA_VERSION}`], env);
    const proc = spawn(sp.cmd, sp.args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsVerbatimArguments: sp.verbatim,
    });
    require('./runtimes').lowerPriority(proc); // upkeep: below the window's priority (9 Dec)
    const timer = setTimeout(() => { try { proc.kill('SIGKILL'); } catch (_) {} resolve({ ok: false, out: buf + '\n[install timed out]' }); }, 180000);
    proc.stdout.on('data', (d) => { buf += d.toString(); });
    proc.stderr.on('data', (d) => { buf += d.toString(); });
    proc.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, out: e.message }); });
    proc.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out: buf }); });
  });
  if (!out.ok) throw new Error('REA install failed: ' + out.out.slice(-400));
  cachedInstall = null;
  if (mcpClient) {
    try { await ensureConnected(mcpClient, { userDataDir, force: true }); } catch (_) {}
  }
  return { ok: true, output: out.out.slice(-1000), status: status(mcpClient, { userDataDir }) };
}

function resetCaches() {
  cachedNode = null;
  cachedNpmNode = null;
  nodeMissAt = 0;
  cachedInstall = null;
}

function isReaServerConfig(name, def = {}) {
  const n = String(name || '').trim().toLowerCase();
  if (n === 'rea' || n === 'rea-agents') return true;
  const cmdLine = [def && def.command, ...((def && Array.isArray(def.args) ? def.args : []))].join(' ');
  return /(?:^|[/\\\s"'])(?:rea-agents|rea\.mjs|rea\s+mcp\b)/i.test(cmdLine);
}

module.exports = {
  resolveNodeRuntimeAsync,
  nodeWithNpm,
  REA_BUILTIN_PROMPTS,
  expandReaPrompt,
  enrichProcessPath,
  isSupportedNodeVersion,
  isReaServerConfig,
  resolveNodeRuntime,
  resolveReaInstallation,
  ensureConnected,
  searchReaTools,
  callReaTool,
  runCli,
  status,
  doctor,
  doctorWords,
  installOrUpdate,
  resetCaches,
  REA_VERSION,
  _nodeSearch: nodeSearch,
};
