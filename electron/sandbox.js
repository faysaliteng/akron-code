'use strict';
/**
 * Sandbox & network policy engine — Claude Desktop parity.
 *
 * Desktop 7.x ships an enterprise-managed filesystem/network/credential policy
 * (`sandbox.*`, `network.*` in managed-settings). We honour the same key names
 * so a managed profile written for Example applies here unchanged.
 *
 * Resolution order (highest first):
 *   1. /Library/Application Support/ClaudeDesktop/managed-settings.json  (MDM, macOS)
 *   2. /etc/claude-desktop/managed-settings.json                        (MDM, unix)
 *   3. ~/.autobot/managed-settings.json                                 (local admin)
 *   4. ~/.autobot/settings.json  `sandbox` / `network`                  (user)
 *
 * Enforcement points:
 *   - file tools (Read/Write/Edit/Glob/Grep/NotebookEdit)  → isReadAllowed / isWriteAllowed
 *   - Bash / background shell                              → wrapShell (sandbox-exec on macOS)
 *   - WebFetch                                             → isHostAllowed
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const store = require('./store');
const { expandPath } = require('./paths');

const MANAGED_FILES = [
  '/Library/Application Support/ClaudeDesktop/managed-settings.json',
  '/etc/claude-desktop/managed-settings.json',
  path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'managed-settings.json'),
];

const SANDBOX_EXEC = '/usr/bin/sandbox-exec';

const DEFAULTS = {
  sandbox: {
    enabled: false,
    failIfUnavailable: false,
    filesystem: {
      allowRead: [],
      denyRead: [],
      denyWrite: [],
      allowManagedReadPathsOnly: false,
    },
    network: {
      allowedDomains: [],
      deniedDomains: [],
      allowManagedDomainsOnly: false,
    },
    credentials: {
      allowPlaintextInject: false,
      awsPairs: [],
      sigv4: false,
    },
  },
  network: {
    allowedDomains: [],
    deniedDomains: [],
    allowUnixSockets: [],
    allowAllUnixSockets: false,
    allowMachLookup: [],
    httpProxyPort: null,
    socksProxyPort: null,
    tlsTerminate: false,
  },
};

function readJSON(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return null; }
}

function managed() {
  for (const f of MANAGED_FILES) {
    const j = readJSON(f);
    if (j && (j.sandbox || j.network)) return { source: f, sandbox: j.sandbox || {}, network: j.network || {}, raw: j };
  }
  return { source: null, sandbox: {}, network: {}, raw: null };
}

function mergeDeep(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
      out[k] = mergeDeep(out[k], v);
    } else if (v !== undefined) {
      out[k] = Array.isArray(v) ? v.slice() : v;
    }
  }
  return out;
}

/** Effective policy: managed wins over user settings. */
function load() {
  const s = store.getSettings() || {};
  const user = { sandbox: s.sandbox || {}, network: s.network || {} };
  const man = managed();
  const sandbox = mergeDeep(mergeDeep({}, DEFAULTS.sandbox), user.sandbox);
  const net = mergeDeep(mergeDeep({}, DEFAULTS.network), user.network);
  // Managed values take precedence.
  const eff = {
    managedSource: man.source,
    sandbox: mergeDeep(sandbox, man.sandbox),
    network: mergeDeep(net, man.network),
    managedNetwork: man.network,
    managedSandbox: man.sandbox,
  };
  return eff;
}

// ---- glob matching -------------------------------------------------------
function globToRegex(g) {
  const s = String(g).replace(/\\/g, '/');
  let re = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '*') {
      if (s[i + 1] === '*') { re += '.*'; i++; if (s[i + 1] === '/') i++; }
      else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if ('\\^$+{}()|[]'.includes(c)) re += '\\' + c;
    else re += c;
  }
  return new RegExp('^' + re + '$');
}
const _cache = new Map(); // glob -> RegExp; capped so per-folder patterns cannot grow it forever
const MAX_GLOB_CACHE = 512;
// macOS (APFS) and Windows are case-insensitive: `.GIT/Hooks/x` is the real `.git/hooks/x`, so every path
// comparison there ignores case. Read at call time. Linux stays exact.
function caseInsensitiveFs() { return process.platform !== 'linux'; }
// macOS hands back NFD names (HFS+/APFS normalisation-insensitive), so fold to NFC as well as lower case.
function fold(s) { return caseInsensitiveFs() ? String(s).normalize('NFC').toLowerCase() : String(s); }

// Win32 reaches the same file through forms the plain comparison misses: `\\?\` prefixes, trailing dots or
// spaces on any segment, and `:stream` suffixes. Reduce a path string to the form Win32 resolves it to.
function normalizeWinPath(input) {
  let s = String(input);
  let unc = false;
  const m = /^[\\/]{2}[?.][\\/]/.exec(s);
  if (m) {
    s = s.slice(m[0].length);
    const u = /^UNC[\\/]/i.exec(s);
    if (u) { s = s.slice(u[0].length); unc = true; }
  } else if (/^[\\/]{2}[^\\/]/.test(s)) unc = true;
  let drive = '';
  const d = /^[a-zA-Z]:/.exec(s);
  if (d) { drive = d[0]; s = s.slice(2); }
  const lead = /^[\\/]+/.exec(s);
  const rooted = !!lead;
  const parts = s.split(/[\\/]+/).filter((x) => x !== '').map((seg) => {
    const c = seg.indexOf(':');
    if (c >= 0) seg = seg.slice(0, c);
    if (seg === '.' || seg === '..') return seg;
    return seg.replace(/[. ]+$/, '');
  }).filter((x) => x !== '');
  return (unc ? '\\\\' : '') + drive + (rooted && !unc ? '\\' : '') + parts.join('\\');
}
function winPrep(p) { return process.platform === 'win32' && path.sep === '\\' ? normalizeWinPath(p) : p; }
// Link resolution: Win32 also expands 8.3 short names through the native realpath.
function realpathSyncAny(x) {
  if (process.platform === 'win32' && fs.realpathSync.native) return fs.realpathSync.native(x);
  return fs.realpathSync(x);
}

function matches(pattern, target) {
  const ci = caseInsensitiveFs();
  const p = String(pattern).replace(/\/+$/, '');
  const t = fold(String(target).replace(/\\/g, '/').replace(/\/+$/, ''));
  const exp = fold(expandPath(p).replace(/\\/g, '/'));
  // Direct directory prefix — denyRead `~/secret` covers `~/secret/x`.
  if (!/[*?]/.test(exp)) {
    if (t === exp || t.startsWith(exp + '/')) return true;
  }
  const key = (ci ? 'i:' : 'c:') + p;
  let rx = _cache.get(key);
  if (!rx) {
    rx = globToRegex(exp);
    if (_cache.size >= MAX_GLOB_CACHE) _cache.delete(_cache.keys().next().value);
    _cache.set(key, rx);
  }
  return rx.test(t) || rx.test(t + '/');
}

function anyMatch(list, target) {
  return (list || []).some((pat) => matches(pat, target));
}

// realpath that also follows dangling links (a link whose target does not exist yet) and links in missing
// tails, so `proj/x -> ~/.autobot/project-trust.json` is seen as the protected file it would create.
// `budget` caps the number of links followed (loops).
function realpathLinks(abs, budget) {
  try { return realpathSyncAny(abs); } catch (_) {}
  let st = null;
  try { st = fs.lstatSync(abs); } catch (_) {}
  if (st && st.isSymbolicLink()) {
    if (budget.n-- <= 0) return abs;
    let t;
    try { t = fs.readlinkSync(abs); } catch (_) { return abs; }
    const base = realpathLinks(path.dirname(abs), budget);
    return realpathLinks(path.resolve(base, t), budget);
  }
  const parent = path.dirname(abs);
  if (parent === abs) return abs;
  return path.join(realpathLinks(parent, budget), path.basename(abs));
}

function realpathOrResolved(targetPath) {
  const expanded = path.resolve(winPrep(expandPath(targetPath)));
  try { return realpathLinks(expanded, { n: 40 }); } catch (_) { return expanded; }
}

// Secrets no agent tool and no in-app preview may read or change (46v). Worked out on every call, because
// AUTOBOT_HOME can be set after this module loads, and compared both as written and with links resolved, so a
// symlink, a `..` or a linked home folder does not get around it.
const AKRON_SECRET_FILES = [
  'secrets.json', 'master.key', 'oauth.json', // the encrypted key store and its key
  'provider-oauth.json', // provider sign-ins
  'account.json', // the signed licence and device
  'phone-link.json', // the phone pairing secret
  'freellm.json', // the local router's token
  'environments.json', // SSH and remote-machine profiles
  'browser-ext-key.pem', // the browser extension's signing key
];
// Files in ~/.ssh that hold no secret. Every other file there (any private key, whatever its name) is protected.
const SSH_PUBLIC_FILES = new Set(['known_hosts', 'known_hosts.old', 'config', 'authorized_keys', 'authorized_keys2']);

function credentialTargets() {
  const home = os.homedir();
  const autobot = path.resolve(process.env.AUTOBOT_HOME || path.join(home, '.autobot'));
  return {
    files: [
      ...AKRON_SECRET_FILES.map((f) => path.join(autobot, f)),
      path.join(home, '.aws', 'credentials'),
      path.join(home, '.netrc'),
      path.join(home, '.config', 'gh', 'hosts.yml'),
      path.join(home, '.docker', 'config.json'),
    ],
    dirs: [
      path.join(autobot, 'updates'), // downloaded updates wait here until Install; main re-checks them too
      path.join(home, '.config', 'akron-release'), // the release signing key
      path.join(home, '.config', 'akron-backup'), // the key that opens the server backups
      path.join(home, '.gnupg', 'private-keys-v1.d'),
    ],
    ssh: path.join(home, '.ssh'),
  };
}

// realpath of the deepest existing ancestor plus the remaining tail, so a link inside an allowed folder is seen
// even when the file itself does not exist yet.
function realpathDeep(targetPath) {
  return realpathOrResolved(targetPath);
}

// Allow-list match that also accepts the link-resolved form of each (non-glob) pattern, so /var vs /private/var
// does not lock out legitimate paths while a link pointing outside the folder still fails.
function withReal(list) {
  const pats = [];
  for (const pat of list || []) {
    pats.push(pat);
    try { if (typeof pat === 'string' && !/[*?\[{]/.test(pat)) pats.push(realpathDeep(pat)); } catch (_) {}
  }
  return pats;
}
function anyMatchReal(list, target) { return anyMatch(withReal(list), target); }

// Both the path as written and with links resolved.
function policyTargets(p, real = '') {
  const a = path.resolve(winPrep(expandPath(p)));
  let b = a;
  try { b = real || realpathDeep(p); } catch (_) {}
  return b === a ? [a] : [a, b];
}

function credentialRules() {
  const { files, dirs, ssh } = credentialTargets();
  const both = (x) => [...new Set([path.resolve(x), realpathOrResolved(x)])];
  return { fileSet: new Set(files.flatMap(both).map(fold)), dirList: dirs.flatMap(both).map(fold), sshDirs: both(ssh).map(fold) };
}
function isProtectedCredentialPath(p) { return protectedBy(p, credentialRules); }
function protectedBy(p, rules, real = '') {
  try {
    if (!p) return false;
    const candidates = [...new Set([path.resolve(winPrep(expandPath(p))), real || realpathOrResolved(p)])];
    const { fileSet, dirList, sshDirs } = rules();
    for (const target0 of candidates) {
      const target = fold(target0);
      if (fileSet.has(target)) return true;
      if (dirList.some((d) => target === d || target.startsWith(d + path.sep))) return true;
      for (const d of sshDirs) {
        if (!target.startsWith(d + path.sep)) continue;
        const rel = target.slice(d.length + 1);
        const isPublic = !rel.includes(path.sep) && (rel.endsWith('.pub') || SSH_PUBLIC_FILES.has(rel));
        if (!isPublic) return true;
      }
    }
    return false;
  } catch (_) {
    return true; // when in doubt, refuse
  }
}

// Hunt 43: files whose contents RUN later, outside any prompt: Akron's and Claude's own config (hooks, tool
// servers, settings and permission rules, plugins, skills, agents, commands: os-sandbox configWriteDenies, the set
// the Bash OS sandbox already refuses), the Codex/Gemini CLI config, shell start-up files, login items, and a
// repo's Git hooks and config. The agent's Write/Edit/ApplyPatch tools could otherwise plant a hook in
// ~/.autobot/hooks.json or a line in ~/.zshrc. Akron writes these itself (settings save, hooks and servers UI)
// with its own fs calls, never through isWriteAllowed.
// Hunt 44: such a write is no longer a hard refusal ("add an alias to my .zshrc" just failed). permissions.decide
// forces an 'ask' for it that no mode, rule, review or "always allow" can skip, perm-gate shows a native box the
// page cannot click (none without a window: fails closed), and only that yes grants a short, single-call pass
// here (grantConfigWrite). Akron's OWN safety files (settings, permissions, features, folder trust, and Claude's
// user settings.json, which Akron merges into its permission rules) stay a hard refusal: they govern this gate. Credential files stay hard-denied by isProtectedCredentialPath.
const SHELL_STARTUP_FILES = ['.zshrc', '.zshenv', '.zprofile', '.zlogin', '.zlogout', '.bashrc', '.bash_profile',
  '.bash_login', '.bash_logout', '.profile', '.kshrc', '.cshrc', '.tcshrc', '.inputrc'];
const AKRON_SAFETY_FILES = ['settings.json', 'permissions.json', 'features.json', 'project-trust.json'];
function configWriteTargets() {
  const home = os.homedir();
  let list = [];
  try { list = require('./os-sandbox').configWriteDenies(); } catch (_) {}
  const codex = path.resolve(process.env.CODEX_HOME || path.join(home, '.codex'));
  return list.concat(
    SHELL_STARTUP_FILES.map((f) => path.join(home, f)),
    path.join(home, '.config', 'fish', 'config.fish'), path.join(home, '.config', 'fish', 'conf.d'),
    path.join(home, 'Library', 'LaunchAgents'), path.join(home, '.config', 'autostart'),
    path.join(codex, 'config.toml'), path.join(codex, 'hooks.json'),
    path.join(home, '.gemini', 'settings.json'),
  );
}
function akronSafetyTargets() {
  const home = os.homedir();
  const homes = new Set([path.resolve(process.env.AUTOBOT_HOME || path.join(home, '.autobot')), path.join(home, '.autobot')]);
  const out = [];
  for (const a of homes) out.push(...AKRON_SAFETY_FILES.map((f) => path.join(a, f)));
  // Claude's user settings.json is merged into Akron's permission rules too (claudeconfig.settingsFiles).
  out.push(path.join(path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude')), 'settings.json'));
  return out;
}
// Hunt 44: the resolved target lists are cached (each one needs a realpath: about 60 per call before), keyed by the
// folders they depend on and kept for a few seconds so a link created later is still seen soon.
const TARGET_CACHE_MS = 5000;
let targetCache = null;
function cachedConfigTargets() {
  const key = [os.homedir(), process.env.AUTOBOT_HOME || '', process.env.CLAUDE_CONFIG_DIR || '', process.env.CODEX_HOME || '', caseInsensitiveFs()].join('\0');
  const now = Date.now();
  if (targetCache && targetCache.key === key && now - targetCache.at < TARGET_CACHE_MS) return targetCache;
  const both = (x) => [...new Set([path.resolve(x), realpathOrResolved(x)])];
  targetCache = {
    key, at: now,
    ask: configWriteTargets().flatMap(both).map(fold),
    hard: new Set(akronSafetyTargets().flatMap(both).map(fold)),
  };
  return targetCache;
}
function writeCandidates(p) { return [...new Set([path.resolve(winPrep(expandPath(p))), realpathOrResolved(p)])].map(fold); }
/** '' (ordinary file) or { kind: 'ask' | 'deny', reason } for a write the agent's tools must not make on their own. */
function configWriteVerdict(p) {
  try {
    const candidates = writeCandidates(p);
    const { ask, hard } = cachedConfigTargets();
    for (const t of candidates) {
      if (hard.has(t)) return { kind: 'deny', reason: `writing ${path.basename(String(p))} is blocked: it is one of Akron's own safety settings (change it in Settings)` };
    }
    for (const t of candidates) {
      if (ask.some((d) => t === d || t.startsWith(d + path.sep))) {
        return { kind: 'ask', reason: `writing ${path.basename(String(p))} needs your approval each time: it holds settings, hooks, tool servers or shell start-up code that run later without a prompt` };
      }
      const u = t.replace(/\\/g, '/');
      if (/\/\.git\/(?:.*\/)?hooks(?:\/|$)/i.test(u)) return { kind: 'ask', reason: 'Git hooks run commands, so writing one needs your approval each time' };
      if (/\/\.git\/(?:modules\/.+\/|worktrees\/[^/]+\/)?config(?:\.worktree)?$/i.test(u)) return { kind: 'ask', reason: 'the Git config can run programs, so writing it needs your approval each time' };
    }
  } catch (_) {
    return { kind: 'deny', reason: 'this path could not be checked' };
  }
  return '';
}
function protectedConfigWriteReason(p) {
  const v = configWriteVerdict(p);
  return v ? v.reason : '';
}

// One-call passes for an approved config write (perm-gate grants them right after the user's yes in the native
// box). Each pass covers the path as written and with links resolved, for a short time, then it is gone; nothing
// else ever creates one. Hunt 45: one check per approved path (tools.js checks the path, and its real target only
// when that differs, so a path behind a link gets two checks of the SAME pass), never a spare second write; and
// the caller revokes the pass as soon as the tool call returns (revokeConfigWrite).
const CONFIG_GRANT_MS = 30000;
const configGrants = new Map(); // folded path -> { until, left }
function grantConfigWrite(paths, { ttlMs = CONFIG_GRANT_MS } = {}) {
  const until = Date.now() + Math.max(0, Math.min(Number(ttlMs) || 0, CONFIG_GRANT_MS));
  let n = 0;
  for (const p of Array.isArray(paths) ? paths : [paths]) {
    if (!p) continue;
    let forms;
    try { forms = writeCandidates(p); } catch (_) { continue; }
    // writeCandidates = [as written, real target] (one entry when no link is involved): one use per form.
    const g = { until, left: Math.max(1, Math.min(forms.length, 2)) };
    for (const f of forms) configGrants.set(f, g);
    n++;
  }
  return n;
}
function takeConfigGrant(p) {
  const now = Date.now();
  for (const [k, g] of configGrants) if (g.until < now || g.left <= 0) configGrants.delete(k);
  let forms;
  try { forms = writeCandidates(p); } catch (_) { return false; }
  // Every form of the path must be covered by a live pass: a link swapped in after the yes points elsewhere.
  const gs = forms.map((f) => configGrants.get(f));
  if (!gs.length || gs.some((g) => !g)) return false;
  for (const g of new Set(gs)) g.left -= 1;
  return true;
}
/** Drop the passes for these paths (every form), used or not: the tool call they were granted for has returned. */
function revokeConfigWrite(paths) {
  let n = 0;
  for (const p of Array.isArray(paths) ? paths : [paths]) {
    if (!p) continue;
    let forms;
    try { forms = writeCandidates(p); } catch (_) { continue; }
    for (const f of forms) if (configGrants.delete(f)) n++;
  }
  return n;
}
function revokeConfigWrites() { configGrants.clear(); }

// ---- filesystem ----------------------------------------------------------
function isReadAllowed(p) { return readChecker()(p); }

/**
 * The read check for the many paths of one search: what does not depend on the path (the credential files, the policy)
 * is worked out once and not again for every file, which took a Glob over 50,000 files twelve seconds. Make a new one
 * for every search. check(p, real): `real` is the path with links resolved, for a caller that knows it.
 */
function readChecker() {
  const once = (fn) => { let v; let done = false; return () => { if (!done) { v = fn(); done = true; } return v; }; };
  const secrets = once(credentialRules);
  const policy = once(load);
  const denied = once(() => withReal((policy().sandbox.filesystem || {}).denyRead));
  const allowed = once(() => withReal((policy().sandbox.filesystem || {}).allowRead));
  const managed = once(() => withReal((policy().managedSandbox.filesystem || {}).allowRead));
  // Spill files (tool output the app itself wrote) stay readable under an allow-list, but only when the path AND
  // its real target are inside the spills folder, and after the denyRead check below: a link planted under
  // spills used to pass on path.resolve alone and read any denied file through it (hunt 53).
  const spills = once(() => {
    const spillRoot = path.resolve(path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'spills'));
    return [...new Set([spillRoot, realpathOrResolved(spillRoot)].map((r) => fold(r.replace(/\\/g, '/'))))];
  });
  return (p, real = '') => {
    if (!p) return true;
    if (protectedBy(p, secrets, real)) {
      return { allowed: false, reason: `access to Akron credential store is blocked: ${path.basename(String(p))}` };
    }
    const pol = policy().sandbox;
    if (!pol.enabled) return true;
    const fsPol = pol.filesystem || {};
    const targets = policyTargets(p, real); // as written and with links resolved
    if (targets.some((t) => anyMatch(denied(), t))) return { allowed: false, reason: `read denied by policy: ${p}` };
    try {
      const underSpills = (t) => { const f = fold(String(t).replace(/\\/g, '/')); return spills().some((r) => f === r || f.startsWith(r + '/')); };
      if (targets.every(underSpills)) return true;
    } catch (_) {}
    if (fsPol.allowManagedReadPathsOnly) {
      if (!targets.every((t) => anyMatch(managed(), t))) return { allowed: false, reason: `read outside managed allow-list: ${p}` };
    } else if ((fsPol.allowRead || []).length) {
      if (!targets.every((t) => anyMatch(allowed(), t))) return { allowed: false, reason: `read outside allow-list: ${p}` };
    }
    return true;
  };
}

function isWriteAllowed(p) {
  if (!p) return true;
  if (isProtectedCredentialPath(p)) {
    return { allowed: false, reason: `modification of Akron credential store is blocked: ${path.basename(String(p))}` };
  }
  // The folder-trust record is written only by the "Allow for this folder" card, never by the agent's own
  // tools: a prompt-injected Write could otherwise pre-approve a project's hooks and servers (re-hunt 3).
  try {
    const trust = path.resolve(path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'project-trust.json'));
    const trusts = new Set([trust, realpathOrResolved(trust)].map(fold));
    if ([path.resolve(winPrep(expandPath(p))), realpathOrResolved(p)].some((t) => trusts.has(fold(t)))) {
      return { allowed: false, reason: 'the folder-trust record can only be changed with "Allow for this folder"' };
    }
  } catch (_) {}
  const cfg = configWriteVerdict(p);
  if (cfg && !(cfg.kind === 'ask' && takeConfigGrant(p))) {
    return { allowed: false, reason: cfg.kind === 'ask' ? `${cfg.reason}; ask for it in the chat and the user is asked in an Akron dialog (it cannot be written without that yes)` : cfg.reason, needsApproval: cfg.kind === 'ask' };
  }
  const pol = load().sandbox;
  if (!pol.enabled) return true;
  const fsPol = pol.filesystem || {};
  const targets = policyTargets(p);
  if (targets.some((t) => anyMatchReal(fsPol.denyWrite, t))) return { allowed: false, reason: `write denied by policy: ${p}` };
  if ((fsPol.allowWrite || []).length && !targets.every((t) => anyMatchReal(fsPol.allowWrite, t))) {
    return { allowed: false, reason: `write outside allow-list: ${p}` };
  }
  return true;
}

// ---- network -------------------------------------------------------------
function hostMatches(pattern, host) {
  const p = String(pattern).toLowerCase().replace(/^\*\.?/, '.');
  const h = String(host).toLowerCase();
  if (p.startsWith('.')) return h === p.slice(1) || h.endsWith(p);
  return h === p;
}

function isHostAllowed(urlOrHost) {
  let host = urlOrHost;
  try { host = new URL(urlOrHost).hostname; } catch (_) {}
  if (!host) return true;
  const pol = load();
  const denied = (pol.network.deniedDomains || []).concat(pol.sandbox.network.deniedDomains || []);
  if (denied.some((d) => hostMatches(d, host))) return { allowed: false, reason: `domain denied: ${host}` };
  if (pol.sandbox.enabled && pol.sandbox.network.allowManagedDomainsOnly) {
    const manAllow = pol.managedNetwork.allowedDomains || [];
    if (!manAllow.some((d) => hostMatches(d, host))) return { allowed: false, reason: `domain outside managed allow-list: ${host}` };
  }
  const allow = (pol.network.allowedDomains || []).concat(pol.sandbox.network.allowedDomains || []);
  if (allow.length && !allow.some((d) => hostMatches(d, host))) {
    return { allowed: false, reason: `domain outside allow-list: ${host}` };
  }
  return true;
}

// ---- shell wrapping ------------------------------------------------------
function profileFor(pol) {
  const fsPol = pol.filesystem || {};
  const lines = ['(version 1)', '(allow default)'];
  for (const d of fsPol.denyRead || []) {
    const p = expandPath(d);
    lines.push(`(deny file-read* (subpath ${JSON.stringify(p)}))`);
  }
  for (const d of fsPol.denyWrite || []) {
    const p = expandPath(d);
    lines.push(`(deny file-write* (subpath ${JSON.stringify(p)}))`);
  }
  // Unix sockets
  if (!(pol.network || {}).allowAllUnixSockets) {
    const socks = (pol.network || {}).allowUnixSockets || [];
    if (!socks.length && pol.sandbox && pol.sandbox.enabled) {
      // Only lock sockets down when the sandbox is on and no sockets whitelisted.
      lines.push('(deny network* (local unix-socket))');
    }
  }
  return lines.join('\n');
}

// May a command opt out of an enabled sandbox (Claude Code's sandbox.allowUnsandboxedCommands)? Off by default.
function unsandboxedAllowed(pol) {
  const p = pol || load().sandbox;
  return !!(p && p.allowUnsandboxedCommands === true);
}

// Would this call run outside an enabled sandbox at the model's request? (permissions.decide asks first.)
function wantsUnsandboxed(args) {
  if (!args || args.dangerouslyDisableSandbox !== true) return false;
  const pol = load().sandbox;
  return !!(pol && pol.enabled && unsandboxedAllowed(pol));
}

/**
 * Wrap a shell command for execution. Returns { file, args, sandboxed, note }.
 * Only macOS has sandbox-exec; elsewhere we honour `failIfUnavailable`.
 */
function wrapShell(command, opts = {}) {
  const pol = load().sandbox;
  const platform = opts._platform || process.platform; // tests: the Linux path on a Mac
  const posixSh = require('./paths').defaultPosixShell();
  const given = command;
  if (platform !== 'win32') command = require('./paths').shellCommand(command);
  const shellCmd = platform === 'win32'
    ? { file: 'powershell.exe', args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', require('./win-sandbox').psUtf8(command)] }
    : { file: posixSh, args: ['-l', '-c', String(command)] };
  // Re-hunt 41: `dangerouslyDisableSandbox` comes from the model's tool call. It escapes an enabled sandbox
  // only when the user's settings allow it (sandbox.allowUnsandboxedCommands), and then permissions.decide
  // asks the user first; otherwise it is ignored.
  if (!pol.enabled || (opts.dangerouslyDisableSandbox && unsandboxedAllowed(pol))) {
    return { ...shellCmd, sandboxed: false };
  }
  const canonical = osSandbox.checkCanonicalCommand(given, {
    profile: opts.profile || pol.profile || 'workspace-write',
    protectCredentials: true,
  });
  if (!canonical.ok) {
    const err = new Error(canonical.reason || 'Sandbox blocked command chain');
    err.code = 'SANDBOX_POLICY_DENIED';
    throw err;
  }
  // Hunt 53: on Linux an enabled sandbox with no saved profile went straight to "unavailable" and ran the
  // command unsandboxed although bubblewrap was installed, so denyRead/denyWrite were not enforced for Bash.
  // With bwrap usable, the default (workspace-write) profile applies exactly as a saved profile would.
  const linuxBwrap = platform === 'linux' && osSandbox.detectCapabilities('linux', opts._probe || null).available;
  let osWrap = linuxBwrap || platform === 'win32';
  if (opts.profile || pol.profile || pol.osEnforce || process.platform === 'win32') osWrap = true;
  if (osWrap) {
    const osWrapped = osSandbox.wrapWithProfile(command, {
      cwd: opts.cwd || process.cwd(),
      profile: opts.profile || pol.profile || 'workspace-write',
      denyRead: (pol.filesystem && pol.filesystem.denyRead) || [],
      denyWrite: (pol.filesystem && pol.filesystem.denyWrite) || [],
      allowNetwork: !(opts.profile === 'strict-isolated' || pol.profile === 'strict-isolated'),
      platform,
      _probe: opts._probe || null,
    });
    if (osWrapped.sandboxed || !pol.failIfUnavailable) {
      return osWrapped;
    }
  }
  if (platform !== 'darwin' || !fs.existsSync(SANDBOX_EXEC)) {
    if (pol.failIfUnavailable) {
      const err = new Error('sandbox required but unavailable on this platform');
      err.code = 'SANDBOX_UNAVAILABLE';
      throw err;
    }
    return { ...shellCmd, sandboxed: false, note: 'sandbox unavailable — ran unsandboxed' };
  }
  const profile = profileFor(pol);
  return {
    file: SANDBOX_EXEC,
    args: ['-p', profile, posixSh, '-l', '-c', String(command)],
    sandboxed: true,
  };
}

const osSandbox = require('./os-sandbox');

/** Human-readable summary for the settings pane. */
function describe() {
  const pol = load();
  return {
    enabled: !!pol.sandbox.enabled,
    profile: pol.sandbox.profile || 'workspace-write',
    failIfUnavailable: !!pol.sandbox.failIfUnavailable,
    managedSource: pol.managedSource,
    filesystem: pol.sandbox.filesystem,
    network: {
      allowedDomains: (pol.network.allowedDomains || []).concat(pol.sandbox.network.allowedDomains || []),
      deniedDomains: (pol.network.deniedDomains || []).concat(pol.sandbox.network.deniedDomains || []),
      allowManagedDomainsOnly: !!pol.sandbox.network.allowManagedDomainsOnly,
    },
    credentials: pol.sandbox.credentials,
    sandboxAvailable: process.platform === 'darwin' && fs.existsSync(SANDBOX_EXEC),
    backend: process.platform === 'darwin' && fs.existsSync(SANDBOX_EXEC) ? 'sandbox-exec' : 'none',
    osCapabilities: osSandbox.detectCapabilities(),
    managed: !!pol.managedSource,
  };
}

module.exports = {
  DEFAULTS,
  load,
  matches,
  isReadAllowed,
  readChecker,
  isWriteAllowed,
  protectedConfigWriteReason,
  configWriteVerdict,
  grantConfigWrite,
  revokeConfigWrite,
  revokeConfigWrites,
  isProtectedCredentialPath,
  normalizeWinPath,
  fold,
  realpathOrResolved,
  credentialTargets,
  isHostAllowed,
  wrapShell,
  unsandboxedAllowed,
  wantsUnsandboxed,
  describe,
  managed,
  osSandbox,
  MAX_GLOB_CACHE,
  _globCacheSize: () => _cache.size,
};
