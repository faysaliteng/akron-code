'use strict';
/**
 * Built-in Dependency & Optional LSP Manager.
 * Probes bundled packages (Monaco, xterm + addons, PTY host, ripgrep, @parcel/watcher,
 * Browser Bot, REA) and manages auto-install/repair for optional LSP servers in ~/.autobot/lsp-servers.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

const DEFAULT_LSP_ROOT = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'lsp-servers');

const OPTIONAL_LSPS = [
  {
    id: 'typescript',
    label: 'TypeScript / JavaScript LSP',
    pkg: 'typescript-language-server typescript',
    npmPkg: 'typescript-language-server',
    bin: 'typescript-language-server',
    languages: 'ts, tsx, js, jsx',
  },
  {
    id: 'python',
    label: 'Python LSP (Pyright)',
    pkg: 'pyright',
    npmPkg: 'pyright',
    bin: 'pyright-langserver',
    languages: 'py',
  },
  {
    id: 'web',
    label: 'HTML / CSS / JSON LSP',
    pkg: 'vscode-langservers-extracted',
    npmPkg: 'vscode-langservers-extracted',
    bin: 'vscode-html-language-server',
    languages: 'html, css, json',
  },
];

function checkModuleResolvable(modName) {
  try {
    require.resolve(modName);
    return true;
  } catch (_) {
    try {
      const p = path.join(__dirname, '..', 'node_modules', ...modName.split('/'));
      return fs.existsSync(p);
    } catch (__) {
      return false;
    }
  }
}

function findBin(binName, lspRoot = DEFAULT_LSP_ROOT) {
  const ext = process.platform === 'win32' ? '.cmd' : '';
  const dirs = [
    path.join(lspRoot, 'node_modules', '.bin'),
    ...(process.env.PATH ? process.env.PATH.split(path.delimiter) : []),
    ...(process.platform !== 'win32' ? ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin'] : []),
  ];
  for (const d of dirs) {
    if (!d) continue;
    for (const c of [path.join(d, binName), ext ? path.join(d, binName + ext) : null].filter(Boolean)) {
      try {
        if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
      } catch (_) {}
    }
  }
  return null;
}

function resolveRipgrepBinary() {
  try {
    const { rgPath } = require('@vscode/ripgrep');
    if (rgPath) {
      const unpacked = rgPath.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
      if (fs.existsSync(unpacked)) return unpacked;
      if (fs.existsSync(rgPath)) return rgPath;
    }
  } catch (_) {}
  return findBin('rg') || null;
}

function readInstalledLspVersion(npmPkg, lspRoot = DEFAULT_LSP_ROOT) {
  if (!npmPkg) return '';
  try {
    const pkgJsonPath = path.join(lspRoot, 'node_modules', ...String(npmPkg).split('/'), 'package.json');
    if (!fs.existsSync(pkgJsonPath)) return '';
    const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
    return String((parsed && parsed.version) || '').trim();
  } catch (_) {
    return '';
  }
}

function compareSemver(a, b) {
  const pa = String(a || '').replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '').replace(/^v/i, '').split('-')[0].split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da !== db) return da - db;
  }
  return 0;
}

/** The names of the page's own files. The Rust version carries the page inside its program and only a list of them beside it (scripts/tauri/prep.js). */
function pageFiles(root) {
  try { return fs.readdirSync(path.join(root, 'dist', 'assets')); } catch (_) {}
  try { return fs.readFileSync(path.join(root, 'dist', 'files.txt'), 'utf8').split('\n'); } catch (_) { return []; }
}

function getDependenciesStatus({ lspRoot = DEFAULT_LSP_ROOT } = {}) {
  const rgBin = resolveRipgrepBinary();
  // The backend the workspace watcher really uses (macOS uses the system's FSEvents through fs.watch by design).
  let watcherBackend = 'fs.watch';
  try { watcherBackend = require('./ide/fs-watcher').watcherBackend(); } catch (_) {}
  const parcelWatcherOk = watcherBackend === 'parcel';
  const nativeByDesign = !parcelWatcherOk && process.platform === 'darwin';

  const rootDir = path.join(__dirname, '..');
  const bundled = [
    // Monaco and xterm ship compiled into dist/ (vendor-monaco + inline workers); the
    // packaged app no longer carries their node_modules copies.
    { id: 'monaco', label: 'Monaco Editor (Offline Workers)', ok: checkModuleResolvable('monaco-editor') || pageFiles(rootDir).some((f) => /(^|\/)vendor-monaco-[^/]*\.js$/.test(f)), detail: 'Built-in ES workers & IntelliSense' },
    { id: 'xterm', label: 'xterm.js + Search/WebLinks/Serialize', ok: checkModuleResolvable('@xterm/xterm') || fs.existsSync(path.join(rootDir, 'dist', 'index.html')), detail: 'Interactive terminal + addons' },
    { id: 'ripgrep', label: 'Ripgrep Search (@vscode/ripgrep)', ok: !!rgBin, detail: rgBin ? rgBin.replace(require('os').homedir(), '~') : 'JS fallback active' },
    { id: 'watcher', label: 'File Watcher', ok: parcelWatcherOk || nativeByDesign, detail: parcelWatcherOk ? 'Native @parcel/watcher active' : nativeByDesign ? 'macOS FSEvents (fs.watch) active' : 'fs.watch fallback active' },
    { id: 'pty', label: 'PTY Terminal Host', ok: fs.existsSync(path.join(rootDir, 'electron', 'ide', 'pty-worker.js')), detail: process.platform === 'win32' ? 'ConPTY worker' : 'Kernel PTY + worker' },
    { id: 'ssh2', label: 'SSH Host Client (ssh2)', ok: checkModuleResolvable('ssh2'), detail: 'Built-in SSH + PTY transport' },
    { id: 'browser-bot', label: 'Akron Browser Bot Extension', ok: fs.existsSync(path.join(require('./browser-ext-installer').getBundledSourceExtensionDir(), 'manifest.json')), detail: 'Bundled extension + 8766 bridge' },
  ];

  const lspServers = OPTIONAL_LSPS.map((item) => {
    const binPath = findBin(item.bin, lspRoot);
    return {
      ...item,
      installed: !!binPath,
      installedVersion: binPath ? readInstalledLspVersion(item.npmPkg, lspRoot) : '',
      path: binPath || '',
    };
  }).concat(registryLspStatus(lspRoot));

  return {
    ok: true,
    bundled,
    lspServers,
    lspRoot,
    healthyCount: bundled.filter((b) => b.ok).length,
    totalBundled: bundled.length,
  };
}

// Hunt 58: the registry lookup has a deadline, and the install takes exactly the version it read (pkg@x.y.z), then
// checks that the lock file recorded the same tarball integrity. Before, the install ran unpinned (`npm install
// typescript-language-server`), so whatever was newest at that moment ran as a language server, unchecked.
const REGISTRY_TIMEOUT_MS = 15000;
const NPM_NAME_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const EXACT_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
async function verifyNpmIntegrity(npmPkg, { fetchImpl = globalThis.fetch, timeoutMs = REGISTRY_TIMEOUT_MS } = {}) {
  try {
    if (!NPM_NAME_RE.test(String(npmPkg || ''))) return { ok: false, error: `Not an npm package name: ${npmPkg}` };
    const name = String(npmPkg).replace('/', '%2f');
    const init = { headers: { Accept: 'application/json' } };
    if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) init.signal = AbortSignal.timeout(timeoutMs);
    const res = await fetchImpl(`https://registry.npmjs.org/${name}/latest`, init);
    if (!res.ok) return { ok: false, error: `npm registry HTTP ${res.status}` };
    const meta = await res.json();
    const version = String((meta && meta.version) || '');
    const integrity = String((meta && meta.dist && meta.dist.integrity) || '');
    if (!EXACT_VERSION_RE.test(version)) return { ok: false, error: `npm registry gave no exact version for ${npmPkg}` };
    if (!/^sha512-[A-Za-z0-9+/=]{20,}$/.test(integrity)) return { ok: false, error: `npm registry gave no sha512 integrity for ${npmPkg}` };
    return { ok: true, version, integrity };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

/** What npm recorded for an installed package: { version, integrity } from the lock file (or package.json). */
function installedRecord(pkg, lspRoot) {
  const out = { version: '', integrity: '' };
  try {
    const lock = JSON.parse(fs.readFileSync(path.join(lspRoot, 'package-lock.json'), 'utf8'));
    const e = lock && lock.packages && lock.packages[`node_modules/${pkg}`];
    if (e) { out.version = String(e.version || ''); out.integrity = String(e.integrity || ''); }
  } catch (_) {}
  if (!out.version) out.version = readInstalledLspVersion(pkg, lspRoot);
  return out;
}

// Windows: no shell:true (unquoted args broke on spaces and & ^ %). Run npm-cli.js with node when it
// can be found, else cmd.exe /d /s /c with one fully quoted line and verbatim arguments.
function quoteWinArg(a) {
  const s = String(a);
  if (/[\r\n\0]/.test(s)) throw new Error('Unsafe character in an install argument.');
  // Inside double quotes cmd.exe treats & ^ ( ) and spaces literally; a quote is doubled.
  return '"' + s.replace(/"/g, '""') + '"';
}
function buildSpawn(cmd, args, { platform = process.platform, env = process.env, nodeExe, resolveNpmCli } = {}) {
  if (platform !== 'win32') return { cmd, args, verbatim: false };
  if (cmd === 'npm.cmd' || cmd === 'npm') {
    let cli = ''; let node = nodeExe || '';
    try {
      const r = typeof resolveNpmCli === 'function' ? resolveNpmCli() : '';
      if (r && typeof r === 'object') { cli = r.cli || ''; node = node || r.node || ''; } else cli = r || '';
    } catch (_) {}
    // process.execPath is Akron itself in the packaged app (RunAsNode fuse off): only use a real node.
    if (!node && !(process.versions.electron && !env.ELECTRON_RUN_AS_NODE)) node = process.execPath;
    if (cli && node) return { cmd: node, args: [cli, ...args], verbatim: false };
  }
  if ((cmd === 'npm.cmd' || cmd === 'npm' || /\.(cmd|bat)$/i.test(cmd))) {
    const line = [cmd, ...args].map(quoteWinArg).join(' ');
    return { cmd: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', '"' + line + '"'], verbatim: true };
  }
  return { cmd, args, verbatim: false };
}
function findNpmCli(env = process.env) {
  const dirs = String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean);
  if (!process.versions.electron || env.ELECTRON_RUN_AS_NODE) dirs.unshift(path.dirname(process.execPath));
  const exeName = process.platform === 'win32' ? 'node.exe' : 'node';
  for (const d of dirs) {
    const f = path.join(d, 'node_modules', 'npm', 'bin', 'npm-cli.js');
    try {
      if (!fs.existsSync(f)) continue;
      const n = path.join(d, exeName);
      if (fs.existsSync(n)) return { cli: f, node: n };
    } catch (_) {}
  }
  return '';
}

async function runNpmInstall(args, cwd) {
  const got = await require('./parts').needAll(['node']);
  if (!got.ok) return { ok: false, stdout: '', stderr: got.error };
  const npmBin = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  return new Promise((resolve) => {
    // On a computer without Node, npm comes from the app's own Node (last on PATH).
    let env = { ...process.env };
    try { env = require('./paths').appendBundledNode(env); } catch (_) {}
    const sp = buildSpawn(npmBin, args, { env, resolveNpmCli: () => findNpmCli(env) });
    const child = execFile(sp.cmd, sp.args, {
      cwd,
      env,
      timeout: 180000,
      maxBuffer: 8 * 1024 * 1024,
      windowsVerbatimArguments: sp.verbatim,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      resolve({
        ok: !err,
        stdout: String(stdout || ''),
        stderr: String(stderr || '') || (err ? err.message : ''),
      });
    });
    try { require('./runtimes').lowerPriority(child); } catch (_) {} // upkeep: below the window's priority (9 Dec)
  });
}

async function installLspServer(id, { lspRoot = DEFAULT_LSP_ROOT, onProgress, fetchMeta = verifyNpmIntegrity, runInstall = runNpmInstall } = {}) {
  const spec = OPTIONAL_LSPS.find((x) => x.id === id);
  if (!spec) {
    if (lspRegistry().findServerById(id)) return installRegistryServer(id, { lspRoot, onProgress });
    return { ok: false, error: 'Unknown LSP package: ' + id };
  }

  fs.mkdirSync(lspRoot, { recursive: true });
  const pkgJson = path.join(lspRoot, 'package.json');
  if (!fs.existsSync(pkgJson)) {
    fs.writeFileSync(pkgJson, JSON.stringify({ name: 'akron-code-lsp', private: true, version: '1.0.0' }, null, 2));
  }

  if (onProgress) onProgress({ id, phase: 'metadata', message: `Checking ${spec.npmPkg} integrity…` });
  const pkgs = spec.pkg.split(/\s+/).filter(Boolean);
  const metas = {};
  for (const p of pkgs) {
    const m = await fetchMeta(p);
    if (!m || !m.ok || !m.version || !m.integrity) return { ok: false, id, error: `Could not verify ${p} on the npm registry (${(m && m.error) || 'no version or integrity'}); nothing was installed.` };
    metas[p] = m;
  }
  const meta = metas[spec.npmPkg] || metas[pkgs[0]];

  if (onProgress) onProgress({ id, phase: 'install', message: `Installing ${spec.pkg}${meta.version ? ' v' + meta.version : ''}…` });
  const res = await runInstall(['install', '--no-audit', '--no-fund', '--save-exact', '--prefix', lspRoot, ...pkgs.map((p) => `${p}@${metas[p].version}`)], lspRoot);
  if (!res.ok) {
    return { ok: false, id, error: (res.stderr || res.stdout || 'npm install failed').slice(-320) };
  }
  for (const p of pkgs) {
    const got = installedRecord(p, lspRoot);
    const bad = got.version !== metas[p].version ? `version ${got.version || 'missing'} instead of ${metas[p].version}`
      : (got.integrity && got.integrity !== metas[p].integrity ? 'a tarball whose integrity differs from the registry\'s' : '');
    if (bad) {
      try { fs.rmSync(path.join(lspRoot, 'node_modules', ...p.split('/')), { recursive: true, force: true }); } catch (_) {}
      return { ok: false, id, error: `${p}: npm installed ${bad}; it was removed again.` };
    }
  }
  const binPath = findBin(spec.bin, lspRoot);
  if (onProgress) onProgress({ id, phase: 'done', message: binPath ? `Installed at ${binPath}` : 'Installed' });
  return {
    ok: !!binPath,
    id,
    version: meta.version || '',
    integrity: meta.integrity || '',
    path: binPath || '',
    status: getDependenciesStatus({ lspRoot }),
  };
}

// ---- Registry language servers (electron/ide/lsp-registry.js) ----
// Listed next to OPTIONAL_LSPS in Settings → Runtimes. Installed only by installRegistryServer,
// which runs only from an explicit user click; never on startup or on update checks.

function lspRegistry() { return require('./ide/lsp-registry'); }

function registryNpmPkgs(server) {
  const cmd = lspRegistry().pickInstallCmd(server.installCmd);
  return cmd && cmd.kind === 'npm' ? cmd.packages.map((p) => p.replace(/(.)@[^/]*$/, '$1')) : [];
}

/** Registry servers not already covered by OPTIONAL_LSPS (same bin or same npm package). */
function registryLspStatus(lspRoot = DEFAULT_LSP_ROOT) {
  const reg = lspRegistry();
  const coveredBins = new Set(OPTIONAL_LSPS.map((x) => x.bin));
  const coveredPkgs = new Set(OPTIONAL_LSPS.map((x) => x.npmPkg));
  const out = [];
  for (const s of reg.listServers()) {
    if (coveredBins.has(s.bin) || registryNpmPkgs(s).some((p) => coveredPkgs.has(p))) continue;
    const binPath = reg.findBinary(s.bin, null, { lspRoot });
    const plan = reg.buildInstallPlan(s.installCmd, { lspRoot });
    const npmPkg = registryNpmPkgs(s)[0] || '';
    out.push({
      id: s.id,
      label: s.name,
      bin: s.bin,
      languages: s.languages.map((l) => (reg.LANGUAGES[l] && reg.LANGUAGES[l].name) || l).join(', '),
      registry: true,
      installable: !!plan.ok,
      installHint: plan.display || plan.error || '',
      installUrl: plan.url || '',
      installed: !!binPath,
      installedVersion: binPath && npmPkg ? readInstalledLspVersion(npmPkg, lspRoot) : '',
      path: binPath || '',
    });
  }
  return out;
}

async function runInstallStep(cmd, args, { cwd, env } = {}) {
  const parts = require('./parts');
  const got = await parts.needAll(parts.idsIn(path.basename(cmd).replace(/\.cmd$/i, '')));
  if (!got.ok) return { ok: false, stdout: '', stderr: got.error };
  return new Promise((resolve) => {
    const sp = buildSpawn(cmd, args, { env: env || process.env, resolveNpmCli: () => findNpmCli(env || process.env) });
    execFile(sp.cmd, sp.args, {
      cwd,
      env,
      timeout: 600000,
      maxBuffer: 16 * 1024 * 1024,
      windowsVerbatimArguments: sp.verbatim,
      windowsHide: true,
    }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') || (err ? err.message : '') });
    });
  });
}

/**
 * Install one registry server (user clicked Install). `runner` is injectable for tests.
 * Only fixed argv from the registry runs; nothing comes from the renderer but the server id.
 */
async function installRegistryServer(serverId, { lspRoot = DEFAULT_LSP_ROOT, onProgress, runner = runInstallStep } = {}) {
  const reg = lspRegistry();
  const server = reg.findServerById(serverId);
  if (!server) return { ok: false, error: 'Unknown language server: ' + serverId };
  const plan = reg.buildInstallPlan(server.installCmd, { lspRoot });
  if (!plan.ok) {
    return { ok: false, id: serverId, manual: !!plan.manual, error: plan.manual ? `Install manually: ${plan.hint}${plan.url ? ' (' + plan.url + ')' : ''}` : plan.error };
  }
  fs.mkdirSync(path.join(lspRoot, 'bin'), { recursive: true });
  if (plan.kind === 'npm') {
    const pkgJson = path.join(lspRoot, 'package.json');
    if (!fs.existsSync(pkgJson)) fs.writeFileSync(pkgJson, JSON.stringify({ name: 'akron-code-lsp', private: true, version: '1.0.0' }, null, 2));
  }
  const baseEnv = reg.serverEnv(null, { lspRoot });
  for (const step of plan.steps) {
    if (step.skipIf && fs.existsSync(step.skipIf)) continue;
    const cmd = path.isAbsolute(step.cmd) ? step.cmd : (reg.findBinary(step.cmd, null, { lspRoot }) || step.cmd);
    if (onProgress) onProgress({ id: serverId, phase: 'install', message: `Running ${path.basename(step.cmd)} ${step.args.join(' ')}` });
    const res = await runner(cmd, step.args, { cwd: lspRoot, env: { ...baseEnv, ...(step.env || {}) } });
    if (!res || !res.ok) {
      const err = String((res && (res.stderr || res.stdout)) || 'install failed');
      const notFound = /ENOENT|not found|is not recognized/i.test(err);
      return { ok: false, id: serverId, error: notFound ? `${path.basename(step.cmd)} is not installed (needed to run: ${plan.display})` : err.slice(-320) };
    }
  }
  const binPath = reg.findBinary(server.bin, null, { lspRoot });
  if (onProgress) onProgress({ id: serverId, phase: 'done', message: binPath ? `Installed at ${binPath}` : 'Installed' });
  return {
    ok: !!binPath,
    id: serverId,
    path: binPath || '',
    ...(binPath ? {} : { error: `${server.bin} still not found after install` }),
    status: getDependenciesStatus({ lspRoot }),
  };
}

async function checkAndUpdateInstalledLsps({
  lspRoot = DEFAULT_LSP_ROOT,
  apply = true,
  unattended = false,
  onProgress,
  fetchRegistry = verifyNpmIntegrity,
  installer = installLspServer,
} = {}) {
  const results = [];
  let checkedCount = 0;
  let updatedCount = 0;
  let updatesAvailable = 0;

  // An update nobody asked for is no reason to fetch Node (parts.js): it waits until Node is here.
  if (unattended && require('./parts').missing('node')) return { ok: true, checkedCount, updatedCount, updatesAvailable, results, status: getDependenciesStatus({ lspRoot }) };

  for (const spec of OPTIONAL_LSPS) {
    const binPath = findBin(spec.bin, lspRoot);
    if (!binPath) continue;
    checkedCount++;
    const currentVersion = readInstalledLspVersion(spec.npmPkg, lspRoot);
    if (onProgress) onProgress({ id: spec.id, phase: 'check', message: `Checking ${spec.label} updates…` });
    const meta = await fetchRegistry(spec.npmPkg);
    if (!meta || !meta.ok || !meta.version) {
      results.push({ id: spec.id, label: spec.label, ok: false, currentVersion, error: (meta && meta.error) || 'Registry lookup failed' });
      continue;
    }
    const updateAvailable = !currentVersion || compareSemver(meta.version, currentVersion) > 0;
    if (updateAvailable) updatesAvailable++;
    if (updateAvailable && apply) {
      const ins = await installer(spec.id, { lspRoot, onProgress });
      if (ins && ins.ok) updatedCount++;
      results.push({
        id: spec.id,
        label: spec.label,
        ok: !!(ins && ins.ok),
        updated: !!(ins && ins.ok),
        updateAvailable,
        previousVersion: currentVersion,
        version: (ins && ins.version) || meta.version,
        error: (ins && !ins.ok && ins.error) || '',
      });
    } else {
      results.push({
        id: spec.id,
        label: spec.label,
        ok: true,
        updated: false,
        updateAvailable,
        currentVersion,
        latestVersion: meta.version,
      });
    }
  }

  return {
    ok: true,
    checkedCount,
    updatedCount,
    updatesAvailable,
    results,
    status: getDependenciesStatus({ lspRoot }),
  };
}

module.exports = {
  DEFAULT_LSP_ROOT,
  OPTIONAL_LSPS,
  getDependenciesStatus,
  installLspServer,
  installRegistryServer,
  registryLspStatus,
  findBin,
  resolveRipgrepBinary,
  readInstalledLspVersion,
  compareSemver,
  checkAndUpdateInstalledLsps,
  verifyNpmIntegrity,
  buildSpawn,
  findNpmCli,
  quoteWinArg,
};
