'use strict';
/**
 * Dev containers (Cursor parity, 11 Dec 2026): a project's `.devcontainer/devcontainer.json`
 * (or `.devcontainer.json`) is built and started with the user's own Docker or Podman CLI, and
 * then becomes an execution environment (environments.js kind `container`): the agent's shell
 * tool and the IDE terminals run inside it through `docker exec`, while files stay on this
 * computer (the workspace folder is bind-mounted into the container).
 *
 * Everything that builds a command is a pure function returning an argv array, and every
 * process goes through an injectable `run(cmd, args, opts)`, so tests use fakes and never start
 * a real container.
 *
 * Supported devcontainer.json fields: name, image, build {dockerfile, context, args, target}
 * (or the older top-level dockerFile/context), dockerComposeFile + service + runServices,
 * workspaceFolder, workspaceMount, forwardPorts, appPort, remoteUser, containerUser, containerEnv,
 * remoteEnv (with ${containerEnv:VAR} read from the running container), mounts, runArgs,
 * overrideCommand, init, privileged, capAdd, securityOpt, features (devcontainer-features.js:
 * OCI and local features built into a derived image, cached by hash) with
 * overrideFeatureInstallOrder, and every lifecycle command, each a string (shell), an array
 * (argv) or an object of named commands (run one after another, in the order written):
 *   initializeCommand    on this computer, in the project folder, before anything is created or
 *                        started (every time the container is brought up);
 *   onCreateCommand, updateContentCommand, postCreateCommand
 *                        in the container, once per container (when it was just created);
 *   postStartCommand     in the container, whenever it was started;
 *   postAttachCommand    in the container, every time Akron attaches (brings it up).
 * Not supported: customizations, hostRequirements, and features on Docker Compose dev containers.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const CONFIG_CANDIDATES = [['.devcontainer', 'devcontainer.json'], ['.devcontainer.json']];
const LABEL = 'akron.devcontainer';
const UNSUPPORTED = ['hostRequirements'];

const ERR = {
  NO_CLI: 'Docker or Podman was not found on this computer. Install Docker Desktop (or Podman), then try again.',
  DAEMON_DOWN: (cli) => `${cli === 'podman' ? 'Podman' : 'Docker'} is installed but not running. Start ${cli === 'podman' ? 'the Podman machine (podman machine start)' : 'Docker Desktop (or the Docker service)'}, then try again.`,
};

class DevcontainerError extends Error {
  constructor(code, message, extra) { super(message); this.code = code; Object.assign(this, extra || {}); }
}

/** The devcontainer.json path for a folder, or '' when it has none. */
function findConfig(folder, { exists = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } } } = {}) {
  if (!folder) return '';
  for (const parts of CONFIG_CANDIDATES) {
    const p = path.join(folder, ...parts);
    if (exists(p)) return p;
  }
  return '';
}

/** sha256 of the folder path (12 hex): the label value and image / project names. */
function folderHash(folder) {
  return crypto.createHash('sha256').update(path.resolve(String(folder || ''))).digest('hex').slice(0, 12);
}

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const strMap = (v) => {
  const out = {};
  if (isObj(v)) for (const [k, val] of Object.entries(v)) if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && val != null && typeof val !== 'object') out[k] = String(val);
  return out;
};

/**
 * A lifecycle command (string, array or object of named commands) as a list of steps:
 *   string → [{ shell: 'cmd' }], array → [{ argv: [...] }], object → one step per value, in order.
 */
function commandSteps(v) {
  if (typeof v === 'string') return v.trim() ? [{ shell: v }] : [];
  if (Array.isArray(v)) { const argv = v.filter((x) => typeof x === 'string'); return argv.length ? [{ argv }] : []; }
  if (isObj(v)) return Object.values(v).flatMap((x) => commandSteps(x));
  return [];
}

/** forwardPorts / appPort entries as `-p` values (published on 127.0.0.1 only). */
function portSpecs(forwardPorts, appPort) {
  const out = [];
  const add = (s) => { if (s && !out.includes(s)) out.push(s); };
  for (const p of Array.isArray(forwardPorts) ? forwardPorts : []) {
    const n = Number(p);
    if (Number.isInteger(n) && n > 0 && n < 65536) add(`127.0.0.1:${n}:${n}`);
    // "db:5432" (another compose service) needs no publishing from here.
  }
  for (const p of Array.isArray(appPort) ? appPort : (appPort == null ? [] : [appPort])) {
    const n = Number(p);
    if (Number.isInteger(n) && n > 0 && n < 65536) add(`127.0.0.1:${n}:${n}`);
    else if (typeof p === 'string' && /^(\d{1,3}(\.\d{1,3}){3}:)?\d{1,5}:\d{1,5}(\/(tcp|udp))?$/.test(p.trim())) add(p.trim());
  }
  return out;
}

/** ${localWorkspaceFolder}, ${localWorkspaceFolderBasename}, ${containerWorkspaceFolder}, ${localEnv:X[:default]}. */
function substitute(value, vars, env = process.env) {
  if (typeof value !== 'string') return value;
  return value.replace(/\$\{([^}]+)\}/g, (m, expr) => {
    if (expr === 'localWorkspaceFolder') return vars.localWorkspaceFolder;
    if (expr === 'localWorkspaceFolderBasename') return vars.localWorkspaceFolderBasename;
    if (expr === 'containerWorkspaceFolder') return vars.containerWorkspaceFolder;
    if (expr === 'containerWorkspaceFolderBasename') return path.posix.basename(vars.containerWorkspaceFolder || '');
    const le = /^localEnv:([A-Za-z_][A-Za-z0-9_]*)(?::(.*))?$/.exec(expr);
    if (le) return env[le[1]] != null ? String(env[le[1]]) : (le[2] || '');
    return m; // ${containerEnv:…} and unknown ones stay as written
  });
}

/** A mounts entry (string or {source, target, type}) as a `--mount` value. */
function mountSpec(m) {
  if (typeof m === 'string') return m.trim();
  if (isObj(m) && m.target) {
    const parts = [`type=${m.type || 'bind'}`];
    if (m.source) parts.push(`source=${m.source}`);
    parts.push(`target=${m.target}`);
    return parts.join(',');
  }
  return '';
}


// ---------- what a dev container config reads from disk (trust hash inputs) ----------

const MAX_TRUST_FILE = 4 * 1024 * 1024;

/** sha256 of a file's bytes, or 'missing' when it cannot be read (so a file that appears later changes the hash). */
function fileSha(file) {
  try {
    const st = fs.statSync(file);
    if (!st.isFile()) return 'missing';
    if (st.size > MAX_TRUST_FILE) return `large:${st.size}:${Math.floor(st.mtimeMs)}`;
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch (_) { return 'missing'; }
}

const realOrResolved = (p) => { try { return fs.realpathSync(p); } catch (_) { return path.resolve(p); } };

/** True when `p` is `dir` or inside it (compared after symlinks are resolved, for the part that exists). */
function insideFolder(p, dir) {
  const norm = (x) => {
    let cur = path.resolve(x);
    const tail = [];
    for (let i = 0; i < 64; i++) {
      try { return path.join(fs.realpathSync(cur), ...tail.reverse()); } catch (_) {}
      const up = path.dirname(cur);
      if (up === cur) break;
      tail.push(path.basename(cur));
      cur = up;
    }
    return path.resolve(x);
  };
  const rel = path.relative(norm(dir), norm(p));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** A path as shown on the card: relative to the project folder when inside it. */
function displayPath(p, folder) {
  const rel = path.relative(path.resolve(String(folder || '')), path.resolve(String(p)));
  if (rel === '') return '.';
  return !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : path.resolve(String(p));
}

const unq = (v) => String(v || '').trim().replace(/^["']|["']$/g, '');

/**
 * Files a compose file pulls in, found by a simple line scan (no YAML parser): `env_file:` entries, `include:` entries
 * (a string, or `path:`), `extends: { file: }`. Returns [{ file, recurse }] with absolute paths.
 */
function composeRefs(text, baseDir) {
  const out = [];
  const add = (v, recurse) => {
    const value = unq(v.replace(/\s+#.*$/, ''));
    if (!value) return;
    out.push({ file: /\$\{/.test(value) ? value : path.resolve(baseDir, value), recurse, raw: value });
  };
  let mode = null; // 'env_file' | 'include' | 'extends'
  let keyIndent = 0;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const indent = line.length - line.trimStart().length;
    if (mode && !(indent > keyIndent || (indent === keyIndent && /^\s*-/.test(line)))) mode = null;
    const key = /^\s*(env_file|include|extends)\s*:\s*(.*)$/.exec(line);
    if (key && !mode) {
      mode = key[1]; keyIndent = indent;
      const inline = key[2].replace(/\s+#.*$/, '').trim();
      if (inline) {
        const items = /^\[(.*)\]$/.exec(inline);
        if (items) for (const it of items[1].split(',')) add(it, mode === 'include');
        else if (mode !== 'extends' && !/^\{/.test(inline)) add(inline, mode === 'include');
      }
      continue;
    }
    if (!mode) continue;
    const item = /^\s*-\s*(.*)$/.exec(line);
    const map = /^\s*(?:-\s*)?(path|file)\s*:\s*(.+)$/.exec(line);
    if (map) add(map[2], mode !== 'env_file' || false);
    else if (item && mode !== 'extends' && !/^\w[\w-]*\s*:/.test(item[1])) add(item[1], mode === 'include');
  }
  return out;
}

/**
 * Every file the compose files rely on, with its content hash: the compose files themselves, the compose project's
 * `.env` (next to the first file), and what they name through include / extends / env_file (a file that is missing
 * hashes as 'missing'). [{ file (shown), sha256, kind: 'compose' | 'env' | 'included' }]
 */
function composeInputs(composeFiles, folder) {
  const list = Array.isArray(composeFiles) ? composeFiles.filter(Boolean).map(String) : [];
  const out = [];
  const seen = new Set();
  const push = (file, kind) => {
    const key = path.resolve(file);
    if (seen.has(key) || out.length >= 60) return false;
    seen.add(key);
    out.push({ file: displayPath(file, folder), sha256: fileSha(file), kind });
    return true;
  };
  const walk = (file, depth) => {
    let text = '';
    try { const st = fs.statSync(file); if (st.isFile() && st.size <= MAX_TRUST_FILE) text = fs.readFileSync(file, 'utf8'); } catch (_) {}
    for (const r of composeRefs(text, path.dirname(file))) {
      if (/\$\{/.test(r.file)) { const k = 'unresolved:' + r.raw; if (!seen.has(k)) { seen.add(k); out.push({ file: r.raw, sha256: 'unresolved', kind: 'included' }); } continue; }
      if (push(r.file, 'included') && r.recurse && depth < 5) walk(r.file, depth + 1);
    }
  };
  for (const f of list) { if (push(f, 'compose')) walk(f, 0); }
  if (list.length) push(path.join(path.dirname(list[0]), '.env'), 'env');
  return out;
}

/** { file (shown), sha256 } of one file the config builds from (the Dockerfile). */
function fileEntry(file, folder) { return { file: displayPath(file, folder), sha256: fileSha(file) }; }

const hostVarNames = (raw) => {
  const names = new Set();
  let text = '';
  try { text = JSON.stringify(raw); } catch (_) {}
  const re = /\$\{localEnv:([A-Za-z_][A-Za-z0-9_]*)/g;
  let m;
  while ((m = re.exec(text))) names.add(m[1]);
  return [...names].sort();
};

/**
 * devcontainer.json (already parsed) → the settings Akron uses. Paths are made absolute against
 * the config's folder, as the spec says. Throws DevcontainerError('BAD_CONFIG') when it cannot run.
 */
function normalizeConfig(raw, { folder, configPath, env = process.env } = {}) {
  if (!isObj(raw)) throw new DevcontainerError('BAD_CONFIG', 'devcontainer.json is not a JSON object.');
  const hostFolder = path.resolve(String(folder || ''));
  const cfgDir = path.dirname(configPath || path.join(hostFolder, '.devcontainer.json'));
  const base = path.basename(hostFolder);
  const build = isObj(raw.build) ? raw.build : {};
  const dockerfile = build.dockerfile || build.dockerFile || raw.dockerFile || raw.dockerfile || '';
  const composeFiles = (Array.isArray(raw.dockerComposeFile) ? raw.dockerComposeFile : (raw.dockerComposeFile ? [raw.dockerComposeFile] : []))
    .filter((f) => typeof f === 'string' && f.trim()).map((f) => path.resolve(cfgDir, f));
  let source = '';
  if (composeFiles.length) source = 'compose';
  else if (dockerfile) source = 'dockerfile';
  else if (typeof raw.image === 'string' && raw.image.trim()) source = 'image';
  if (!source) throw new DevcontainerError('BAD_CONFIG', 'devcontainer.json needs an "image", a "build.dockerfile" or a "dockerComposeFile".');
  if (source === 'compose' && !(typeof raw.service === 'string' && raw.service.trim())) {
    throw new DevcontainerError('BAD_CONFIG', 'devcontainer.json uses dockerComposeFile but names no "service".');
  }
  const workspaceFolder = typeof raw.workspaceFolder === 'string' && raw.workspaceFolder.trim()
    ? substitute(raw.workspaceFolder.trim(), { localWorkspaceFolder: hostFolder, localWorkspaceFolderBasename: base, containerWorkspaceFolder: '' }, env)
    : (source === 'compose' ? '/' : `/workspaces/${base}`);
  const vars = { localWorkspaceFolder: hostFolder, localWorkspaceFolderBasename: base, containerWorkspaceFolder: workspaceFolder };
  const sub = (v) => substitute(v, vars, env);
  const keep = (v) => v; // the same fields as written (no ${localEnv:…} expanded): what the approval card shows
  // Lifecycle commands may use the same ${…} variables as the rest of the file.
  const steps = (v) => commandSteps(v).map((st) => (st.argv ? { argv: st.argv.map(sub) } : { shell: sub(st.shell) }));
  const strList = (v, re) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && re.test(x)) : []);
  const workspaceMount = typeof raw.workspaceMount === 'string' && raw.workspaceMount.trim()
    ? sub(raw.workspaceMount.trim())
    : `type=bind,source=${hostFolder},target=${workspaceFolder}`;
  const dockerfilePath = source === 'dockerfile' ? path.resolve(cfgDir, sub(dockerfile)) : '';
  const contextPath = source === 'dockerfile' ? path.resolve(cfgDir, sub(build.context || raw.context || '.')) : '';
  // A Dockerfile or build context outside the project folder would hand the build someone else's files (a parent
  // folder with ~/.ssh next to it): refused outright, not offered for approval.
  if (dockerfilePath && !insideFolder(dockerfilePath, hostFolder)) {
    throw new DevcontainerError('BAD_CONFIG', `The dev container's Dockerfile (${displayPath(dockerfilePath, hostFolder)}) is outside this project folder. Akron only builds a Dockerfile inside the project; move it into the folder.`);
  }
  if (contextPath && !insideFolder(contextPath, hostFolder)) {
    throw new DevcontainerError('BAD_CONFIG', `The dev container's build context (${displayPath(contextPath, hostFolder)}) is outside this project folder. Akron only builds with a context inside the project; use a folder inside it.`);
  }
  const unexpanded = {
    image: source === 'image' ? String(raw.image).trim() : '',
    initialize: commandSteps(raw.initializeCommand).map((st) => (st.argv ? { argv: st.argv.map(keep) } : { shell: keep(st.shell) })),
    mounts: (Array.isArray(raw.mounts) ? raw.mounts : []).map((m) => mountSpec(m)).filter(Boolean),
    runArgs: (Array.isArray(raw.runArgs) ? raw.runArgs : []).filter((a) => typeof a === 'string'),
    workspaceMount: typeof raw.workspaceMount === 'string' ? raw.workspaceMount.trim() : '',
  };
  return {
    rawConfig: raw,
    unexpanded,
    hostVars: hostVarNames(raw),
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 80) : base,
    source,
    folder: hostFolder,
    configPath: configPath || '',
    image: source === 'image' ? sub(raw.image.trim()) : '',
    dockerfile: dockerfilePath,
    context: contextPath,
    buildArgs: Object.fromEntries(Object.entries(strMap(build.args)).map(([k, v]) => [k, sub(v)])),
    target: typeof build.target === 'string' ? build.target : '',
    composeFiles,
    service: source === 'compose' ? raw.service.trim() : '',
    runServices: Array.isArray(raw.runServices) ? raw.runServices.filter((s) => typeof s === 'string' && s.trim()) : [],
    workspaceFolder,
    workspaceMount,
    ports: portSpecs(raw.forwardPorts, raw.appPort),
    forwardPorts: (Array.isArray(raw.forwardPorts) ? raw.forwardPorts : []).filter((p) => typeof p === 'number' || typeof p === 'string'),
    initialize: steps(raw.initializeCommand),
    onCreate: steps(raw.onCreateCommand),
    updateContent: steps(raw.updateContentCommand),
    postCreate: steps(raw.postCreateCommand),
    postStart: steps(raw.postStartCommand),
    postAttach: steps(raw.postAttachCommand),
    features: isObj(raw.features) ? raw.features : {},
    overrideFeatureInstallOrder: strList(raw.overrideFeatureInstallOrder, /\S/),
    init: raw.init === true,
    privileged: raw.privileged === true,
    capAdd: strList(raw.capAdd, /^[A-Z_]{2,40}$/),
    securityOpt: strList(raw.securityOpt, /^[\w.:=/-]{1,120}$/),
    remoteUser: typeof raw.remoteUser === 'string' ? sub(raw.remoteUser) : '',
    containerUser: typeof raw.containerUser === 'string' ? sub(raw.containerUser) : '',
    containerEnv: Object.fromEntries(Object.entries(strMap(raw.containerEnv)).map(([k, v]) => [k, sub(v)])),
    remoteEnv: Object.fromEntries(Object.entries(strMap(raw.remoteEnv)).map(([k, v]) => [k, sub(v)])),
    mounts: (Array.isArray(raw.mounts) ? raw.mounts : []).map((m) => mountSpec(isObj(m) ? { ...m, source: sub(m.source), target: sub(m.target) } : sub(m))).filter(Boolean),
    runArgs: (Array.isArray(raw.runArgs) ? raw.runArgs : []).filter((a) => typeof a === 'string').map(sub),
    overrideCommand: raw.overrideCommand !== false,
    unsupported: [...UNSUPPORTED.filter((k) => raw[k] != null), ...(source === 'compose' && isObj(raw.features) && Object.keys(raw.features).length ? ['features'] : [])],
  };
}

/** Read and normalise the config of a folder: { ok, config } or { ok: false, error, found }. */
function loadConfig(folder, { readFile = (p) => fs.readFileSync(p, 'utf8'), exists, env } = {}) {
  const configPath = findConfig(folder, exists ? { exists } : undefined);
  if (!configPath) return { ok: false, found: false, error: 'No .devcontainer/devcontainer.json or .devcontainer.json in this folder.' };
  let raw;
  try { raw = require('./import-sources').parseJsonc(readFile(configPath)); } catch (e) {
    return { ok: false, found: true, configPath, error: `devcontainer.json could not be read: ${(e && e.message) || e}` };
  }
  try { return { ok: true, found: true, configPath, config: normalizeConfig(raw, { folder, configPath, env }) }; } catch (e) {
    return { ok: false, found: true, configPath, error: e.message };
  }
}

// ---------- argv builders (pure) ----------

const imageTag = (folder) => `akron-devcontainer-${folderHash(folder)}`;
const composeProject = (folder) => `akron_${folderHash(folder)}`;
const labelFilter = (folder) => `label=${LABEL}=${folderHash(folder)}`;

function buildArgv(cfg) {
  const args = ['build', '-f', cfg.dockerfile, '-t', imageTag(cfg.folder)];
  for (const [k, v] of Object.entries(cfg.buildArgs || {})) args.push('--build-arg', `${k}=${v}`);
  if (cfg.target) args.push('--target', cfg.target);
  args.push(cfg.context);
  return args;
}

function pullArgv(cfg) { return ['pull', cfg.image]; }

/**
 * `docker run` argv. `image` overrides the image (the derived image with features); `extraArgs` are the
 * features' runtime arguments; `entrypoints` the features' entrypoints, run in order before the
 * keep-alive loop when overrideCommand is on (the spec's container start).
 */
function runArgv(cfg, { cli = 'docker', image: imageOverride = '', extraArgs = [], entrypoints = [], fingerprint = '' } = {}) {
  const image = imageOverride || (cfg.source === 'dockerfile' ? imageTag(cfg.folder) : cfg.image);
  const args = ['run', '-d',
    '--label', `${LABEL}=${folderHash(cfg.folder)}`,
    '--label', `${LABEL}.folder=${cfg.folder}`,
    ...(fingerprint ? ['--label', `${CONFIG_LABEL}=${fingerprint}`] : []),
    '--mount', cfg.workspaceMount,
    '-w', cfg.workspaceFolder];
  for (const p of cfg.ports || []) args.push('-p', p);
  for (const [k, v] of Object.entries(cfg.containerEnv || {})) args.push('-e', `${k}=${v}`);
  for (const m of cfg.mounts || []) args.push('--mount', m);
  if (cfg.containerUser) args.push('-u', cfg.containerUser);
  if (cli === 'podman') args.push('--userns=keep-id');
  if (cfg.init && !extraArgs.includes('--init')) args.push('--init');
  if (cfg.privileged && !extraArgs.includes('--privileged')) args.push('--privileged');
  for (const c of cfg.capAdd || []) if (!extraArgs.includes(`--cap-add=${c}`)) args.push(`--cap-add=${c}`);
  for (const o of cfg.securityOpt || []) if (!extraArgs.includes(`--security-opt=${o}`)) args.push(`--security-opt=${o}`);
  args.push(...extraArgs);
  args.push(...(cfg.runArgs || []));
  const eps = cfg.overrideCommand ? (entrypoints || []).filter(Boolean) : [];
  if (eps.length) {
    args.push('--entrypoint', '/bin/sh', image, '-c',
      ['echo Container started', 'trap "exit 0" 15', ...eps, 'exec "$@"', 'while sleep 1 & wait $!; do :; done'].join('\n'), '-');
    return args;
  }
  args.push(image);
  if (cfg.overrideCommand) args.push('sleep', 'infinity');
  return args;
}

function composeArgv(cfg, action = 'up') {
  const args = ['compose'];
  for (const f of cfg.composeFiles) args.push('-f', f);
  args.push('-p', composeProject(cfg.folder));
  if (action === 'up') {
    args.push('up', '-d', '--build');
    const services = [cfg.service, ...(cfg.runServices || []).filter((s) => s !== cfg.service)];
    // runServices empty = start every service (the spec's default).
    if ((cfg.runServices || []).length) args.push(...services);
  } else if (action === 'stop') args.push('stop');
  return args;
}

/** The command line for the log: `-e KEY=value` shows as `-e KEY=***`. containerEnv/remoteEnv often carry
 *  tokens, and the log is shown in Settings and returned with errors (hunt, 12 Dec 2026).
 *  Also masked (hunt 53: `--build-arg GITHUB_TOKEN=${localEnv:GITHUB_TOKEN}` reached the renderer expanded):
 *  the value after -e / --env / --build-arg / --secret, the `=`-joined forms (--env=K=v, -e=K=v, --build-arg=K=v,
 *  --secret=id=…), and any bare KEY=VALUE argument (runArgs) whose KEY looks like a secret. */
const VALUE_FLAGS = ['-e', '--env', '--build-arg', '--secret'];
const SECRET_KEY_RE = /(TOKEN|KEY|SECRET|PASSWORD|PASSWD|PASS|PWD|CREDENTIALS?|AUTH)/i;
const maskValue = (kv) => String(kv).replace(/=.*$/s, '=***');
function logArgs(args) {
  const list = (args || []).map((a) => String(a));
  return list.map((a, i) => {
    if (i > 0 && VALUE_FLAGS.includes(list[i - 1])) return maskValue(a);
    const joined = /^(-e|--env|--build-arg|--secret)=(.*)$/s.exec(a);
    if (joined) return `${joined[1]}=${maskValue(joined[2])}`;
    const kv = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(a);
    if (kv && SECRET_KEY_RE.test(kv[1])) return maskValue(a);
    return a;
  });
}

/**
 * A short hash of everything the container was created from: image / Dockerfile (its bytes) + build args + target,
 * workspace mount and folder, ports, containerEnv, mounts, runArgs, user, init / privileged / capAdd / securityOpt,
 * features and overrideCommand. Stored as the `akron.devcontainer.config` label at creation; a container whose
 * label differs is replaced on the next up() (hunt 53: a changed image / env / mounts never recreated it).
 */
const CONFIG_LABEL = `${LABEL}.config`;
function configFingerprint(cfg, { sha = fileSha } = {}) {
  const parts = {
    source: cfg.source, image: cfg.image || '',
    dockerfile: cfg.dockerfile ? { path: cfg.dockerfile, sha256: sha(cfg.dockerfile) } : null,
    context: cfg.context || '', buildArgs: cfg.buildArgs || {}, target: cfg.target || '',
    workspaceFolder: cfg.workspaceFolder || '', workspaceMount: cfg.workspaceMount || '',
    ports: cfg.ports || [], containerEnv: cfg.containerEnv || {}, mounts: cfg.mounts || [], runArgs: cfg.runArgs || [],
    containerUser: cfg.containerUser || '', init: Boolean(cfg.init), privileged: Boolean(cfg.privileged),
    capAdd: cfg.capAdd || [], securityOpt: cfg.securityOpt || [],
    features: cfg.features || {}, overrideFeatureInstallOrder: cfg.overrideFeatureInstallOrder || [],
    overrideCommand: cfg.overrideCommand !== false,
  };
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 16);
}

/** The same container, whether either id is the 12-character short form or the full one. */
function sameId(a, b) {
  const x = String(a || '').trim(); const y = String(b || '').trim();
  return Boolean(x && y) && (x.startsWith(y) || y.startsWith(x));
}

function findArgv(cfg) {
  if (cfg.source === 'compose') {
    return ['ps', '-a', '-q', '--no-trunc', '--filter', `label=com.docker.compose.project=${composeProject(cfg.folder)}`, '--filter', `label=com.docker.compose.service=${cfg.service}`];
  }
  // --no-trunc: the full id, as `docker run -d` prints it. The short one never equalled the saved
  // postCreateFor, so create-time commands ran again on the first reuse (hunt, 12 Dec 2026).
  return ['ps', '-a', '-q', '--no-trunc', '--filter', labelFilter(cfg.folder)];
}

function envArgs(env) {
  const out = [];
  for (const [k, v] of Object.entries(env || {})) out.push('-e', `${k}=${v}`);
  return out;
}

// A login shell reads /etc/profile, which on Debian, Ubuntu and Alpine images SETS PATH from scratch: the
// image's own ENV PATH (/usr/local/go/bin, /usr/local/cargo/bin, a remoteEnv PATH…) was lost, so `go` or
// `cargo` were "not found" in the agent's shell. The command therefore runs in a login shell (profile
// scripts such as nvm still load) whose PATH gets the container's PATH appended again; the command itself
// is passed as an argument (never pasted into the script), so its quoting is untouched.
const LOGIN_KEEP_PATH = 'AKRON_ENV_PATH="$PATH"; export AKRON_ENV_PATH; exec sh -lc \'PATH="${PATH:+$PATH:}$AKRON_ENV_PATH"; export PATH; unset AKRON_ENV_PATH; eval "$1"\' sh "$1"';

/** argv (after `sh`) that runs `command` in a login shell keeping the container's PATH. */
function loginShellArgv(command) {
  return ['-c', LOGIN_KEEP_PATH, 'akron', String(command)];
}

/** argv (after the CLI) to run one shell command in the container, non-interactive. */
function execArgv(profile, command, { workdir } = {}) {
  const args = ['exec', '-i'];
  if (profile.user) args.push('-u', profile.user);
  args.push(...envArgs(profile.remoteEnv));
  args.push('-w', workdir || profile.workspaceFolder || '/', profile.containerId, 'sh', ...loginShellArgv(command));
  return args;
}

/**
 * ${containerEnv:NAME} / ${containerEnv:NAME:default} in remoteEnv values, filled from the running
 * container's environment (`docker inspect` .Config.Env). Passed through unresolved, `-e PATH=${containerEnv:PATH}:/x`
 * set PATH to that literal text and no command could be found. (pure; tested)
 */
function resolveContainerEnv(remoteEnv, containerEnv = {}) {
  const out = {};
  for (const [k, v] of Object.entries(remoteEnv || {})) {
    out[k] = typeof v !== 'string' ? v : v.replace(/\$\{containerEnv:([A-Za-z_][A-Za-z0-9_]*)(?::([^}]*))?\}/g, (_m, name, def) => (
      containerEnv[name] != null ? String(containerEnv[name]) : (def || '')));
  }
  return out;
}

/** `docker inspect -f '{{json .Config.Env}}'` output → { NAME: value }. (pure; tested) */
function parseInspectEnv(stdout) {
  const out = {};
  let list = [];
  try { list = JSON.parse(String(stdout || '').trim() || '[]'); } catch (_) { list = []; }
  for (const e of Array.isArray(list) ? list : []) {
    const s = String(e);
    const i = s.indexOf('=');
    if (i > 0) out[s.slice(0, i)] = s.slice(i + 1);
  }
  return out;
}

/** argv for one lifecycle step ({ shell } or { argv }). */
function stepArgv(profile, step) {
  if (step.argv) {
    const args = ['exec', '-i'];
    if (profile.user) args.push('-u', profile.user);
    args.push(...envArgs(profile.remoteEnv), '-w', profile.workspaceFolder || '/', profile.containerId, ...step.argv);
    return args;
  }
  return execArgv(profile, step.shell);
}

/**
 * initializeCommand runs on this computer: a string through the system shell (/bin/sh -c, or
 * cmd.exe /d /s /c on Windows), an array as the program and its arguments. → { cmd, args }
 */
function hostCommand(step, { platform = process.platform, env = process.env } = {}) {
  if (step.argv) return { cmd: step.argv[0], args: step.argv.slice(1) };
  // Verbatim and wrapped in one pair of quotes, which `cmd /s` strips: Node's own quoting turned
  // `copy ".env.example" ".env"` into `copy \".env.example\" \".env\"` (hunt, 12 Dec 2026).
  if (platform === 'win32') return { cmd: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', '"' + step.shell + '"'], verbatim: true };
  return { cmd: '/bin/sh', args: ['-c', step.shell] };
}

/** `env` output (KEY=value lines) → { KEY: value }. */
function parseEnvOutput(text) {
  const out = {};
  for (const line of String(text || '').split('\n')) {
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line.replace(/\r$/, ''));
    if (m) out[m[1]] = m[2];
  }
  return out;
}

const CONTAINER_ENV_RE = /\$\{containerEnv:([A-Za-z_][A-Za-z0-9_]*)(?::([^}]*))?\}/g;

/** remoteEnv with ${containerEnv:VAR[:default]} filled from the container's environment. */
function resolveRemoteEnv(remoteEnv, containerEnv) {
  const out = {};
  for (const [k, v] of Object.entries(remoteEnv || {})) out[k] = String(v).replace(CONTAINER_ENV_RE, (m, name, def) => (containerEnv[name] != null ? containerEnv[name] : (def || '')));
  return out;
}

/** argv for an interactive terminal in the container (bash when it has one, else sh). */
function terminalArgv(profile, { workdir } = {}) {
  const args = ['exec', '-it'];
  if (profile.user) args.push('-u', profile.user);
  args.push('-e', 'TERM=xterm-256color', '-e', 'COLORTERM=truecolor', ...envArgs(profile.remoteEnv));
  args.push('-w', workdir || profile.workspaceFolder || '/', profile.containerId,
    'sh', '-c', 'if command -v bash >/dev/null 2>&1; then exec bash -l; else exec sh -l; fi');
  return args;
}

// ---------- path mapping ----------

const toPosix = (p) => String(p || '').replace(/\\/g, '/');

/** A host path inside the workspace → the container path; null when it is outside. */
function toContainerPath(hostPath, folder, workspaceFolder) {
  if (!hostPath) return workspaceFolder;
  const rel = path.relative(path.resolve(folder), path.resolve(hostPath));
  if (rel.startsWith('..') || path.isAbsolute(rel)) return null;
  return rel ? path.posix.join(workspaceFolder, toPosix(rel)) : workspaceFolder;
}

/** A container path inside workspaceFolder → the host path; null when it is outside. */
function toHostPath(containerPath, folder, workspaceFolder) {
  const c = path.posix.normalize(toPosix(containerPath));
  const w = path.posix.normalize(toPosix(workspaceFolder));
  if (c === w) return path.resolve(folder);
  const prefix = w.endsWith('/') ? w : w + '/';
  if (!c.startsWith(prefix)) return null;
  return path.join(path.resolve(folder), ...c.slice(prefix.length).split('/'));
}

// ---------- processes ----------

/** Default runner: spawn, collect output, never a shell. Resolves { code, stdout, stderr, error }. */
function defaultRun(cmd, args, { timeout = 0, onData, cwd, verbatim = false } = {}) {
  return new Promise((resolve) => {
    let child;
    try { child = spawn(cmd, args, { cwd: cwd || os.homedir(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...(verbatim ? { windowsVerbatimArguments: true } : {}) }); } catch (e) {
      resolve({ code: null, stdout: '', stderr: '', error: e }); return;
    }
    let stdout = '';
    let stderr = '';
    let timer = null;
    child.stdout.setEncoding('utf8'); // a character split over two chunks stays whole
    child.stderr.setEncoding('utf8');
    const cap = (s) => (s.length > 400000 ? s.slice(-400000) : s);
    child.stdout.on('data', (b) => { stdout = cap(stdout + b); if (onData) onData(b); });
    child.stderr.on('data', (b) => { stderr = cap(stderr + b); if (onData) onData(b); });
    child.on('error', (e) => { if (timer) clearTimeout(timer); resolve({ code: null, stdout, stderr, error: e }); });
    child.on('close', (code) => { if (timer) clearTimeout(timer); resolve({ code, stdout, stderr }); });
    if (timeout > 0) timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, timeout);
  });
}

/** Absolute path of docker / podman: PATH first, then the usual install folders (a Finder-started app has a short PATH). */
function resolveCliPath(name, { env = process.env, platform = process.platform, exists = (p) => { try { return fs.statSync(p).isFile(); } catch (_) { return false; } } } = {}) {
  const exe = platform === 'win32' ? `${name}.exe` : name;
  const sep = platform === 'win32' ? ';' : ':';
  const join = platform === 'win32' ? path.win32.join : path.posix.join;
  const dirs = String(env.PATH || env.Path || '').split(sep).filter(Boolean);
  if (platform === 'win32') {
    const pf = env.ProgramFiles || 'C:\\Program Files';
    dirs.push(join(pf, 'Docker', 'Docker', 'resources', 'bin'), join(pf, 'RedHat', 'Podman'));
  } else {
    dirs.push('/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/Applications/Docker.app/Contents/Resources/bin', '/opt/podman/bin');
    if (env.HOME) dirs.push(join(env.HOME, '.docker', 'bin'));
  }
  for (const d of dirs) { const p = join(d, exe); if (exists(p)) return p; }
  return '';
}

const tail = (s, n = 1500) => { const t = String(s || '').trim(); return t.length > n ? '…' + t.slice(-n) : t; };

/**
 * Find a working container CLI: docker first, then podman. Returns { cli, path }. Throws
 * DevcontainerError NO_CLI (neither installed) or DAEMON_DOWN (installed, `info` fails).
 */
async function detectCli({ run = defaultRun, resolve = resolveCliPath } = {}) {
  let installed = null;
  for (const cli of ['docker', 'podman']) {
    const p = resolve(cli);
    if (!p) continue;
    const v = await run(p, ['--version'], { timeout: 10000 });
    if (v.error || v.code !== 0) continue;
    installed = installed || { cli, path: p };
    const info = await run(p, ['info', '--format', '{{json .ServerVersion}}'], { timeout: 20000 });
    if (!info.error && info.code === 0) return { cli, path: p };
  }
  if (installed) throw new DevcontainerError('DAEMON_DOWN', ERR.DAEMON_DOWN(installed.cli), { cli: installed.cli });
  throw new DevcontainerError('NO_CLI', ERR.NO_CLI);
}

/**
 * The derived image with the config's features, built when its hash is new (devcontainer-features.js).
 * → { tag, runArgs, entrypoints, features }
 */
async function buildFeatures(cfg, baseImage, { exec, must, onLog, featureDeps = {} }) {
  const F = require('./devcontainer-features');
  const cacheDir = featureDeps.cacheDir || F.cacheRoot();
  let resolved;
  try {
    resolved = await F.resolveFeatures(cfg.features, {
      configDir: path.dirname(cfg.configPath || path.join(cfg.folder, '.devcontainer.json')),
      override: cfg.overrideFeatureInstallOrder, fetchImpl: featureDeps.fetch, cacheDir, onLog, fetchOne: featureDeps.fetchOne || null,
    });
  } catch (e) {
    throw new DevcontainerError('FEATURE', `A dev container feature could not be prepared: ${(e && e.message) || e}`);
  }
  onLog(`Features, in install order: ${resolved.map((f) => f.ref).join(', ')}\n`);
  const insp = await exec(['image', 'inspect', '-f', '{{.Id}}|{{.Config.User}}', baseImage], { timeout: 20000, onData: null });
  if (insp.error || insp.code !== 0) throw new DevcontainerError('CMD_FAILED', `The base image ${baseImage} is not available to add features to.`);
  const [baseImageId, imageUser = ''] = String(insp.stdout || '').trim().split('|');
  let hash;
  try { hash = F.featuresHash(resolved, { baseImageId, imageUser, containerUser: cfg.containerUser, remoteUser: cfg.remoteUser }); } catch (e) { throw new DevcontainerError('FEATURE', e.message); }
  const tag = F.derivedTag(folderHash(cfg.folder), hash);
  const have = await exec(['image', 'inspect', tag], { timeout: 20000, onData: null });
  if (!have.error && have.code === 0) onLog(`Reusing the image with these features (${tag})\n`);
  else {
    let ctx;
    try { ctx = F.writeBuildContext(resolved, { cacheDir, hash, containerUser: cfg.containerUser, remoteUser: cfg.remoteUser }); } catch (e) { throw new DevcontainerError('FEATURE', e.message); }
    await must(F.buildArgv({ dockerfile: ctx.dockerfile, contextDir: ctx.contextDir, tag, baseImage, imageUser }), 'Building the image with features', { timeout: 60 * 60000 });
  }
  return { tag, runArgs: F.runtimeArgs(resolved, { devcontainerId: folderHash(cfg.folder) }), entrypoints: F.entrypoints(resolved), features: resolved.map((f) => f.ref) };
}

/**
 * Build (or pull) and start the dev container of a folder, or reuse the one already made for it
 * (found by its label), running the lifecycle commands in the spec's order:
 *   initializeCommand (this computer, every time) → [create: features image, run] →
 *   onCreateCommand → updateContentCommand → postCreateCommand (once per container; `previous.postCreateFor`
 *   holds the container they last ran for) → postStartCommand (when it was started) → postAttachCommand.
 * Returns the profile environments.js keeps.
 */
async function up(folder, { run = defaultRun, cliInfo = null, previous = null, onLog = () => {}, load = loadConfig, platform = process.platform, env = process.env, featureDeps = {}, trust = null } = {}) {
  const loaded = load(folder);
  if (!loaded.ok) throw new DevcontainerError(loaded.found ? 'BAD_CONFIG' : 'NO_CONFIG', loaded.error);
  const cfg = loaded.config;
  const c = cliInfo || await detectCli({ run });
  const exec = (args, opts = {}) => run(c.path, args, { cwd: cfg.folder, onData: onLog, ...opts });
  const fail = (what, r) => new DevcontainerError('CMD_FAILED', `${what} failed:\n${tail(r.stderr || r.stdout || (r.error && r.error.message))}`, { log: tail((r.stdout || '') + (r.stderr || ''), 4000) });
  const must = async (args, what, opts) => {
    onLog(`$ ${c.cli} ${logArgs(args).join(' ')}\n`);
    const r = await exec(args, opts);
    if (r.error || r.code !== 0) throw fail(what, r);
    return r;
  };

  // initializeCommand runs on this computer: only after the user allowed exactly these commands for this folder
  // (a cloned repository must not run a command on "reopen in container"; a changed one asks again).
  // The same goes for settings that hand the container this computer (privileged, mounts, runArgs, compose files).
  {
    const T = trust || require('./project-trust');
    const block = T.devcontainerBlockOf(cfg);
    if (block && !T.isDevcontainerApproved(cfg.folder, block)) {
      const command = T.devcontainerSummary(block);
      throw new DevcontainerError('DEVCONTAINER_NEEDS_TRUST', `This dev container wants to run a command on your computer or reach it from the container:\n${command}\nReview it and choose "Allow for this folder", then open the dev container again.`, { command, folder: cfg.folder });
    }
  }
  // initializeCommand: on this computer, in the project folder, before anything is created or started.
  for (const step of cfg.initialize || []) {
    const h = hostCommand(step, { platform, env });
    onLog(`$ ${[h.cmd, ...h.args].join(' ')}   (initializeCommand, on this computer)\n`);
    const r = await run(h.cmd, h.args, { cwd: cfg.folder, onData: onLog, timeout: 30 * 60000, verbatim: Boolean(h.verbatim) });
    if (r.error || r.code !== 0) throw fail('initializeCommand', r);
  }

  let started = false;
  let containerId = '';
  let featuresUsed = [];
  const find = async () => {
    const r = await exec(findArgv(cfg), { timeout: 20000 });
    return r.code === 0 ? String(r.stdout || '').trim().split(/\s+/).filter(Boolean)[0] || '' : '';
  };
  if (cfg.source === 'compose') {
    if (Object.keys(cfg.features || {}).length) onLog('Note: features are not added to Docker Compose dev containers yet; add them to the service image.\n');
    // Was it already up? Then "compose up" starts nothing and postStartCommand must not run again (it
    // started a second dev server on every attach; hunt, 12 Dec 2026).
    const pre = await find();
    let wasRunning = false;
    if (pre) { const ri = await exec(['inspect', '-f', '{{.State.Running}}', pre], { timeout: 20000 }); wasRunning = ri.code === 0 && String(ri.stdout || '').trim() === 'true'; }
    await must(composeArgv(cfg, 'up'), 'docker compose up', { timeout: 30 * 60000 });
    containerId = await find();
    if (!containerId) throw new DevcontainerError('CMD_FAILED', `The compose service "${cfg.service}" has no container after "compose up".`);
    started = !wasRunning || !sameId(pre, containerId);
  } else {
    containerId = await find();
    const fingerprint = configFingerprint(cfg);
    if (containerId) {
      // Made from other settings? Replace it. The project folder is bind-mounted, so no user files live in the
      // container, and `rm` without -v keeps every named or anonymous volume the config declares.
      // Only a real fingerprint counts: a missing label prints '' (or '<no value>' on older Docker), and anything
      // else is not ours to judge, so the container is reused as before.
      const li = await exec(['inspect', '-f', `{{index .Config.Labels "${CONFIG_LABEL}"}}`, containerId], { timeout: 20000, onData: null });
      const had = li.code === 0 && /^[0-9a-f]{16}$/.test(String(li.stdout || '').trim()) ? String(li.stdout).trim() : '';
      if (had && had !== fingerprint) {
        onLog(`The dev container settings changed since container ${containerId.slice(0, 12)} was created (image, Dockerfile, build args, env, mounts, ports, runArgs or features): replacing it. Your files stay in the project folder; named volumes are kept.\n`);
        await must(['stop', containerId], 'Stopping the outdated container', { timeout: 120000 });
        await must(['rm', containerId], 'Removing the outdated container', { timeout: 120000 });
        containerId = '';
      } else if (!had) {
        onLog('Note: this container was created before Akron tracked its settings; a changed devcontainer.json will apply once it is removed and created again.\n');
      }
    }
    if (containerId) {
      const st = await exec(['inspect', '-f', '{{.State.Running}}', containerId], { timeout: 20000 });
      if (String(st.stdout || '').trim() !== 'true') { await must(['start', containerId], 'Starting the container', { timeout: 120000 }); started = true; }
      onLog(`Reusing container ${containerId.slice(0, 12)}\n`);
    } else {
      if (cfg.source === 'dockerfile') await must(buildArgv(cfg), 'Building the dev container image', { timeout: 60 * 60000 });
      else {
        const have = await exec(['image', 'inspect', cfg.image], { timeout: 20000 });
        if (have.code !== 0) await must(pullArgv(cfg), `Pulling ${cfg.image}`, { timeout: 30 * 60000 });
      }
      let runOpts = { cli: c.cli, fingerprint };
      if (Object.keys(cfg.features || {}).length) {
        const base = cfg.source === 'dockerfile' ? imageTag(cfg.folder) : cfg.image;
        const fb = await buildFeatures(cfg, base, { exec, must, onLog, featureDeps });
        runOpts = { cli: c.cli, fingerprint, image: fb.tag, extraArgs: fb.runArgs, entrypoints: fb.entrypoints };
        featuresUsed = fb.features;
        if (fb.entrypoints.length && !cfg.overrideCommand) onLog('Note: overrideCommand is false, so the features\' entrypoints are not run.\n');
      }
      const r = await must(runArgv(cfg, runOpts), 'Starting the container', { timeout: 120000 });
      containerId = String(r.stdout || '').trim().split(/\s+/).pop();
      started = true;
    }
  }

  // remoteEnv may read the container's own environment: ${containerEnv:PATH}.
  let remoteEnv = cfg.remoteEnv;
  if (Object.values(remoteEnv || {}).some((v) => /\$\{containerEnv:/.test(String(v)))) {
    // `env` inside the container sees what a process there sees; when exec is refused (a minimal image
    // without env, a rootless runtime) the image's configured Env is read instead.
    const r = await exec(['exec', containerId, 'env'], { timeout: 20000, onData: null });
    let found = r.code === 0 ? parseEnvOutput(r.stdout) : null;
    if (!found || !Object.keys(found).length) {
      const i = await exec(['inspect', '-f', '{{json .Config.Env}}', containerId], { timeout: 20000, onData: null });
      found = i.code === 0 ? parseInspectEnv(i.stdout) : {};
    }
    remoteEnv = resolveRemoteEnv(remoteEnv, found);
  }

  const profile = {
    id: 'dc_' + folderHash(cfg.folder),
    label: cfg.name,
    folder: cfg.folder,
    configPath: cfg.configPath,
    containerId: containerId.slice(0, 64),
    cli: c.cli,
    cliPath: c.path,
    source: cfg.source,
    workspaceFolder: cfg.workspaceFolder,
    user: cfg.remoteUser || cfg.containerUser || '',
    remoteEnv,
    ports: cfg.ports,
    composeFiles: cfg.composeFiles,
    service: cfg.service,
    postCreateFor: previous && previous.postCreateFor ? previous.postCreateFor : '',
  };
  const runSteps = async (list, what, timeout) => { for (const step of list || []) await must(stepArgv(profile, step), what, { timeout }); };
  if (!sameId(profile.postCreateFor, profile.containerId)) {
    await runSteps(cfg.onCreate, 'onCreateCommand', 60 * 60000);
    await runSteps(cfg.updateContent, 'updateContentCommand', 60 * 60000);
    await runSteps(cfg.postCreate, 'postCreateCommand', 60 * 60000);
    profile.postCreateFor = profile.containerId;
  }
  if (started) await runSteps(cfg.postStart, 'postStartCommand', 30 * 60000);
  await runSteps(cfg.postAttach, 'postAttachCommand', 30 * 60000);
  return { profile, config: cfg, started, features: featuresUsed };
}

/** Stop the container (compose: the whole project). */
async function stop(profile, { run = defaultRun } = {}) {
  if (!profile || !profile.cliPath) return { ok: false, error: 'No dev container to stop.' };
  const args = profile.source === 'compose' && Array.isArray(profile.composeFiles) && profile.composeFiles.length
    ? composeArgv({ composeFiles: profile.composeFiles, folder: profile.folder, service: profile.service }, 'stop')
    : ['stop', profile.containerId];
  const r = await run(profile.cliPath, args, { timeout: 120000, cwd: profile.folder });
  return r.code === 0 ? { ok: true } : { ok: false, error: tail(r.stderr || r.stdout || (r.error && r.error.message) || 'stop failed') };
}

/** Short summary for the Settings card (no secrets: env values left out). */
function summarize(cfg) {
  return {
    name: cfg.name, source: cfg.source, image: (cfg.unexpanded && cfg.unexpanded.image) || cfg.image, dockerfile: cfg.dockerfile, service: cfg.service,
    workspaceFolder: cfg.workspaceFolder, ports: cfg.ports, postCreate: cfg.postCreate.length > 0,
    lifecycle: ['initialize', 'onCreate', 'updateContent', 'postCreate', 'postStart', 'postAttach'].filter((k) => (cfg[k] || []).length),
    features: Object.keys(cfg.features || {}),
    user: cfg.remoteUser || cfg.containerUser || '', unsupported: cfg.unsupported, configPath: cfg.configPath,
  };
}

module.exports = {
  logArgs,
  sameId,
  configFingerprint, CONFIG_LABEL,
  LABEL, ERR, DevcontainerError,
  composeInputs, composeRefs, fileEntry, fileSha, insideFolder, hostVarNames,
  findConfig, folderHash, normalizeConfig, loadConfig, commandSteps, portSpecs, substitute, mountSpec,
  imageTag, composeProject, buildArgv, pullArgv, runArgv, composeArgv, findArgv, execArgv, stepArgv, terminalArgv,
  loginShellArgv, resolveContainerEnv, parseInspectEnv,
  hostCommand, parseEnvOutput, resolveRemoteEnv, buildFeatures,
  toContainerPath, toHostPath, defaultRun, resolveCliPath, detectCli, up, stop, summarize,
};
