'use strict';
/**
 * Sandbox & network policy engine.
 *
 * Companies manage what Claude Desktop may read, write and reach with a file of
 * settings (`sandbox.*`, `network.*` in managed-settings). The same file format
 * is read here, so that a policy a company has already rolled out holds for this
 * app too.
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
const same = require('./same-file');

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
// The same for what is protected or denied, with every letter that the Mac's disk takes for the same. Never for what is
// allowed: there a name must be the very one.
function foldAll(s) { return process.platform === 'darwin' ? same.foldLetters(s) : fold(s); }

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

function matches(pattern, target, letters = fold) {
  const ci = caseInsensitiveFs();
  const p = String(pattern).replace(/\/+$/, '');
  const t = letters(String(target).replace(/\\/g, '/').replace(/\/+$/, ''));
  const exp = letters(expandPath(p).replace(/\\/g, '/'));
  // Direct directory prefix — denyRead `~/secret` covers `~/secret/x`.
  if (!/[*?]/.test(exp)) {
    if (t === exp || t.startsWith(exp + '/')) return true;
  }
  const key = (letters !== fold ? 'a:' : ci ? 'i:' : 'c:') + p;
  let rx = _cache.get(key);
  if (!rx) {
    rx = globToRegex(exp);
    if (_cache.size >= MAX_GLOB_CACHE) _cache.delete(_cache.keys().next().value);
    _cache.set(key, rx);
  }
  return rx.test(t) || rx.test(t + '/');
}

function anyMatch(list, target, letters) {
  return (list || []).some((pat) => matches(pat, target, letters));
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
function anyMatchReal(list, target, letters) {
  const pats = [];
  for (const pat of list || []) {
    pats.push(pat);
    try { if (typeof pat === 'string' && !/[*?\[{]/.test(pat)) pats.push(realpathDeep(pat)); } catch (_) {}
  }
  return anyMatch(pats, target, letters);
}

// The asked path as written and with links resolved (`forms`, one when they are equal), and what the disk says of it
// (same-file.js). Throws when that cannot be told: then the path is refused.
function askedPath(p) {
  const memo = new Map();
  const raw = expandPath(p);
  const written = path.resolve(winPrep(raw));
  const real = realpathOrResolved(p);
  if (process.platform === 'win32' && winPrep(raw) !== raw) { // the file tools open the path as it was given
    const given = same.look(String(raw), memo); const checked = same.look(written, memo);
    if (given && (!checked || given.id !== checked.id)) throw new Error('this path does not mean the file it seems to name');
  }
  if (same.hidesName(written, memo)) throw Object.assign(new Error('it does not say which file it is'), { nameless: true });
  return { written, real, forms: real === written ? [written] : [written, real], here: same.look(written, memo), memo };
}
const withLinks = (x) => [...new Set([path.resolve(x), realpathOrResolved(x)])];

// For the user's lists: each form with its other names, one list a form. What is denied is denied under any of them; what is
// allowed must be allowed in each form, under one of its names. A link does not lend the name of the place it leads to.
function policyForms(asked, lists) {
  const { written, real, forms, here, memo } = asked;
  const leads = lists.flat().filter((x) => typeof x === 'string' && x).map((x) => { // a pattern counts up to its first folder with a sign
    const parts = expandPath(x).split(/[\\/]/); const n = parts.findIndex((s) => /[*?]/.test(s));
    return n < 0 ? expandPath(x) : parts.slice(0, n).join('/') || '/';
  });
  const byId = same.known([...leads, spillRoot()].flatMap(withLinks), memo);
  let beforeLinks = written;
  if (real !== written) for (beforeLinks of same.upwards(written)) { try { if (realpathSyncAny(beforeLinks) === beforeLinks) break; } catch (_) {} }
  const ownName = here ? same.spelled(real) : real;
  const allowed = [[written, ...same.otherNames(written, byId, memo, beforeLinks)]];
  if (real !== written) allowed.push([real, ...same.otherNames(real, byId, memo)]);
  const denied = [...new Set([...allowed.flat(), ...[...forms, ownName].flatMap((f) => [f, ...same.otherNames(f, byId, memo)])])];
  return {
    denies: (list) => denied.some((t) => anyMatchReal(list, t) || (process.platform === 'darwin' && anyMatchReal(list, t, foldAll))),
    allows: (list) => allowed.every((names) => names.some((t) => anyMatchReal(list, t))),
    allUnder: (test) => allowed.every((names) => names.some(test)),
  };
}

const isPublicSshName = (rel) => !rel.includes(path.sep) && (rel.endsWith('.pub') || SSH_PUBLIC_FILES.has(rel));
/**
 * What ~/.ssh only links to. `keys`: private keys, wherever they lie; told by how a key file begins, so that settings kept
 * in a project and linked into ~/.ssh stay ordinary files. `folders`: whole folders; which of their files are keys is
 * looked at when one is asked, so a large folder needs no list. Links inside those folders count too: `ids` are all folders
 * walked for them, and `whole` is false when there was more to walk than LINKED_MOST entries.
 */
const LINKED_MOST = 2000;
function linkedFromSsh(ssh) {
  const out = { keys: [], folders: [], ids: new Set(), whole: true };
  const seen = new Set(); let left = LINKED_MOST; // `seen`: links in circles
  const walk = (dir, inLinked) => {
    let entries; let id;
    try { id = (same.look(dir) || {}).id || realpathOrResolved(dir); entries = seen.has(id) ? [] : fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; } // not there, or closed to us
    seen.add(id); if (inLinked) out.ids.add(id);
    for (const e of entries) {
      if (inLinked && --left < 0) { out.whole = false; return; }
      const f = path.join(dir, e.name);
      if (e.isDirectory()) { walk(f, inLinked); continue; }
      if (!e.isSymbolicLink()) continue;
      let to = null;
      try { to = same.look(f); } catch (_) {}
      const real = to && realpathOrResolved(f); // by its real name only: the name through ~/.ssh would make its neighbours look like files of ~/.ssh
      if (to && to.st.isDirectory()) { out.folders.push(real); walk(real, true); } else if (to && (inLinked || !isPublicSshName(foldAll(path.relative(ssh, f)))) && isKeyFile(f)) out.keys.push(real);
    }
  };
  walk(ssh, false);
  return out;
}
/** Is the asked file a key in a folder that ~/.ssh links to? */
function linkedFolderVerdict({ here, written, real, memo }, links) {
  if (!links.folders.length || !here || !here.st.isFile()) return '';
  const inside = [written, real].some((p) => [...same.upwards(p)].some((c) => { const l = same.look(c, memo); return l && links.ids.has(l.id || realpathOrResolved(c)); }));
  if (!inside && links.whole && !same.hasSecondName(here)) return '';
  if (!isKeyFile(real)) return '';
  if (inside) return 'secret';
  if (!links.whole) return 'maybe'; // it may be one that a link beyond those entries leads to
  return same.linkedFiles(links.folders).has(here.id) ? 'secret' : '';
}
function isKeyFile(f) {
  let fd = null;
  try {
    const st = fs.statSync(f);
    if (!st.isFile() || !st.size) return false;
    if (process.platform === 'darwin' && !st.blocks) return true; // it lies in iCloud only: not fetched for this, taken for a key
    fd = fs.openSync(f, 'r');
    const head = Buffer.alloc(1024); // some have lines before the key itself
    return /BEGIN [A-Z0-9 ]*PRIVATE KEY|PuTTY-User-Key-File|SSH PRIVATE KEY FILE/.test(head.toString('latin1', 0, fs.readSync(fd, head, 0, 1024, 0)));
  } catch (e) { return !['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(e.code); } finally { if (fd !== null) fs.closeSync(fd); }
}
// Everything the check compares with: names as written and with links resolved, and the folders by their file number.
function credentialForms({ files, dirs, ssh } = credentialTargets()) {
  const links = linkedFromSsh(ssh);
  const names = { files: [...files, ...links.keys].flatMap(withLinks), dirs: dirs.flatMap(withLinks), ssh: withLinks(ssh) };
  let linked = null;
  return {
    fileSet: new Set(names.files.map(foldAll)), dirList: names.dirs.map(foldAll), sshDirs: names.ssh.map(foldAll),
    byId: same.known([...names.files, ...names.dirs, ...names.ssh]), links,
    linked: () => linked || (linked = new Set([...same.linkedFiles(dirs), ...same.linkedFiles([ssh], (f) => isPublicSshName(foldAll(path.relative(ssh, f))))])),
  };
}

/** Does a credential file lie in this folder, at any depth? (A folder that is read whole.) Throws when it cannot be told. */
function holdsCredentials(dir) {
  const { here, real } = askedPath(dir);
  if (!here) return false;
  const { byId, links } = credentialForms();
  if (byId.has(here.id)) return true;
  // A folder that ~/.ssh links to: all of it, or the part that is asked, is looked through for keys.
  const inside = [...same.upwards(real)].some((c) => { const l = same.look(c); return l && links.ids.has(l.id); });
  const parts = inside ? [real] : links.folders.filter((f) => same.known([f]).has(here.id));
  let left = LINKED_MOST;
  const holds = (d) => fs.readdirSync(d, { withFileTypes: true }).some((e) => {
    if (--left < 0) throw new Error('the folder is too large to look for keys in it');
    return e.isDirectory() ? holds(path.join(d, e.name)) : e.isFile() && isKeyFile(path.join(d, e.name));
  });
  return parts.some(holds);
}

function isProtectedCredentialPath(p) { return !!credentialVerdict(p); }
/** '' (no credential file), 'secret', or 'unsure' and 'maybe': the path could not be checked, so it is refused too. */
function credentialVerdict(p, forms0 = credentialForms) {
  try {
    if (!p) return '';
    const asked = askedPath(p); const { forms, here, memo } = asked;
    const { fileSet, dirList, sshDirs, byId, links, linked } = forms0();
    if (same.hasSecondName(here) && linked().has(here.id)) return 'secret';
    for (const target0 of new Set([...forms, ...forms.flatMap((f) => same.otherNames(f, byId, memo))])) {
      const target = foldAll(target0);
      if (fileSet.has(target)) return 'secret';
      if (dirList.some((d) => target === d || target.startsWith(d + path.sep))) return 'secret';
      for (const d of sshDirs) {
        if (!target.startsWith(d + path.sep)) continue;
        if (!isPublicSshName(target.slice(d.length + 1))) return 'secret';
      }
    }
    return linkedFolderVerdict(asked, links);
  } catch (_) {
    return 'unsure';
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
const AKRON_SAFETY_FILES = ['settings.json', 'permissions.json', 'features.json', 'project-trust.json', 'extra-folders.json'];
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
  const ask = configWriteTargets().flatMap(withLinks); const hard = akronSafetyTargets().flatMap(withLinks);
  targetCache = { key, at: now, names: [...new Set([...ask, ...hard])], ask: ask.map(foldAll), hard: new Set(hard.map(foldAll)) };
  return targetCache;
}
// The asked path as written and with links resolved, each as the list of its names. The file numbers are never kept: a
// settings file that is saved gets a new one.
function writeForms(p) {
  const asked = askedPath(p);
  const { names } = cachedConfigTargets();
  const byId = same.known(names, asked.memo);
  return { ...asked, forms: asked.forms.map((f) => [f, ...same.otherNames(f, byId, asked.memo)].map(foldAll)) };
}
// A second name of a file that asks: in one of those folders, or in the .git folder of a repository around the asked path.
function isLinkedConfig({ here, written, real }) {
  return same.hasSecondName(here) && same.isLinkedTo(here, cachedConfigTargets().names, same.gitsAround(written, real));
}
/** '' (ordinary file) or { kind: 'ask' | 'deny', reason } for a write the agent's tools must not make on their own.
 *  `unsure`: the disk could not be asked; `nameless`: the path does not say which file it is. */
function configWriteVerdict(p) {
  try {
    let asked = null; let unsure = null;
    try { asked = writeForms(p); } catch (e) { unsure = e; } // then its name alone is judged, and what is left is refused
    const candidates = [...new Set(asked ? asked.forms.flat() : withLinks(winPrep(expandPath(p))).map(foldAll))];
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
    if (unsure) return { kind: 'deny', reason: `this path could not be checked (${unsure.code || unsure.message})`, unsure: !unsure.nameless, nameless: !!unsure.nameless };
    if (isLinkedConfig(asked)) return { kind: 'ask', reason: `writing ${path.basename(String(p))} needs your approval each time: the same file has a second name among the settings, hooks or start-up code that run later without a prompt` };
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
    try { forms = writeForms(p).forms; } catch (_) { continue; }
    // forms = [as written, real target] (one entry when no link is involved), each with its names: one use per form.
    const g = { until, left: Math.max(1, Math.min(forms.length, 2)) };
    for (const f of forms.flat()) configGrants.set(f, g);
    n++;
  }
  return n;
}
function takeConfigGrant(p) {
  const now = Date.now();
  for (const [k, g] of configGrants) if (g.until < now || g.left <= 0) configGrants.delete(k);
  let forms;
  try { forms = writeForms(p).forms; } catch (_) { return false; }
  // Every form of the path must be covered by a live pass, under one of its names: a link swapped in after the yes
  // points elsewhere.
  const gs = forms.map((names) => configGrants.get(names.find((n) => configGrants.has(n))));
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
    try { forms = writeForms(p).forms; } catch (_) { continue; }
    for (const f of forms.flat()) {
      const g = configGrants.get(f);
      if (g) { g.left = 0; configGrants.delete(f); n++; } // the pass is gone under each of its names
    }
  }
  return n;
}
function revokeConfigWrites() { configGrants.clear(); }

// ---- filesystem ----------------------------------------------------------
function notChecked(p, secret = '') {
  let why = secret === 'maybe' ? ' (it begins like a private key, and ~/.ssh links to a folder with too much in it to tell)' : '';
  try { askedPath(p); } catch (e) { why = ` (${e.code || e.message})`; }
  return { allowed: false, reason: `this path could not be checked${why}: ${p}` };
}
function spillRoot() { return path.resolve(path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'spills')); }

function isReadAllowed(p) { return readVerdict(p); }

/**
 * The same check for the many paths of ONE search: make one, ask it, drop it with the search.
 * Between two questions it keeps one thing: the credential files, that is their names with links resolved, their file
 * numbers and those of their folders, and which of them have a second name (most of the time of a question; a Glob over
 * 50,000 files took 7 seconds). It keeps them for at most CHECKER_MS and looks again at once when the home folder,
 * AUTOBOT_HOME or the system's rule for capital letters is another one. So all it can miss, for that long, is a
 * credential file that was just moved, linked or made anew, and only under its other name: the plain names hold always.
 * The policy, and the asked path with its links, are looked up for every question. No verdict is kept.
 */
const CHECKER_MS = 50;
function readChecker() {
  let kept = null; // { key, at, forms }
  const forms = () => {
    const targets = credentialTargets();
    const key = JSON.stringify([targets, caseInsensitiveFs()]);
    const now = performance.now(); // a clock that nobody can set back
    if (!kept || kept.key !== key || now - kept.at >= CHECKER_MS) kept = { key, at: now, forms: credentialForms(targets) };
    return kept.forms;
  };
  const check = (p) => readVerdict(p, forms);
  /** The same question for files of one folder: their verdicts in the order of `names`, all as things are at this moment. The
   *  folder and what is above it are looked up once for them; nothing of it is kept for the next call. */
  check.folder = (dir, names) => {
    const out = [];
    for (let i = 0; i < names.length; i += 500) { // a large folder in parts, so that nothing gets older than CHECKER_MS says
      let plain = null;
      try { plain = plainFiles(dir, forms()); } catch (_) {}
      for (const n of names.slice(i, i + 500)) out.push((plain && plain(n)) || check(path.join(dir, n)));
    }
    return out;
  };
  return check;
}

/**
 * For the files of a folder: (name) => true when the full check would allow it for the same reasons as every plain file
 * there; false: ask the full check. It never refuses by itself. null: this folder has no plain files, because the user's
 * lists name paths, or the folder is protected, linked into ~/.ssh, or opened by an unusual path.
 */
function plainFiles(dir, { fileSet, dirList, sshDirs, byId, links }) {
  const pol = load().sandbox; const lists = pol.filesystem || {};
  if (pol.enabled && (lists.allowManagedReadPathsOnly || (lists.denyRead || []).length || (lists.allowRead || []).length)) return null;
  if (typeof dir !== 'string' || expandPath(dir) !== dir) return null;
  const { written, real, forms, here, memo } = askedPath(dir);
  if (written !== dir || !here || !here.id || !here.st.isDirectory()) return null;
  if (process.platform === 'darwin' && here.st.dev === same.look('/dev', memo).st.dev) return null;
  if (!links.whole || (links.folders.length && [written, real].some((p) => [...same.upwards(p)].some((c) => { const l = same.look(c, memo); return l && links.ids.has(l.id || realpathOrResolved(c)); })))) return null;
  const names = [...new Set([...forms, ...forms.flatMap((f) => same.otherNames(f, byId, memo))])];
  const closed = [...dirList, ...sshDirs];
  if (names.map(foldAll).some((t) => closed.some((d) => t === d || t.startsWith(d + path.sep)))) return null;
  return (name) => {
    if (!name || name === '.' || name === '..' || /[\\/\0]/.test(name) || (process.platform === 'win32' && /[~:]|[. ]$/.test(name))) return false;
    const p = path.join(dir, name);
    if (expandPath(p) !== p) return false;
    let st = null;
    try { st = fs.lstatSync(p, { bigint: true, throwIfNoEntry: false }); } catch (_) {}
    if (!st || !st.isFile() || st.nlink !== 1n || !st.ino || st.dev !== here.st.dev || byId.has(`${st.dev}:${st.ino}`)) return false; // a link, a second name, a file that a rule names
    return !names.some((d) => { const t = foldAll(path.join(d, name)); return fileSet.has(t) || closed.includes(t); });
  };
}

function readVerdict(p, forms0) {
  if (!p) return true;
  const secret = credentialVerdict(p, forms0);
  if (secret === 'unsure' || secret === 'maybe') return notChecked(p, secret);
  if (secret) {
    return { allowed: false, reason: `access to Akron credential store is blocked: ${path.basename(String(p))}` };
  }
  const pol = load().sandbox;
  if (!pol.enabled) return true;
  const fsPol = pol.filesystem || {};
  const manAllow = fsPol.allowManagedReadPathsOnly ? (load().managedSandbox.filesystem || {}).allowRead || [] : [];
  let forms;
  try { forms = policyForms(askedPath(p), [fsPol.denyRead || [], fsPol.allowRead || [], manAllow]); } catch (_) { return notChecked(p); }
  if (forms.denies(fsPol.denyRead)) return { allowed: false, reason: `read denied by policy: ${p}` };
  // Spill files (tool output the app itself wrote) stay readable under an allow-list, but only when the path AND
  // its real target are inside the spills folder, and after the denyRead check above: a link planted under
  // spills used to pass on path.resolve alone and read any denied file through it (hunt 53).
  try {
    const roots = withLinks(spillRoot()).map((r) => fold(r.replace(/\\/g, '/')));
    const underSpills = (t) => { const f = fold(String(t).replace(/\\/g, '/')); return roots.some((r) => f === r || f.startsWith(r + '/')); };
    if (forms.allUnder(underSpills)) return true;
  } catch (_) {}
  if (fsPol.allowManagedReadPathsOnly) {
    if (!forms.allows(manAllow)) return { allowed: false, reason: `read outside managed allow-list: ${p}` };
  } else if ((fsPol.allowRead || []).length) {
    if (!forms.allows(fsPol.allowRead)) return { allowed: false, reason: `read outside allow-list: ${p}` };
  }
  return true;
}

function isWriteAllowed(p) {
  if (!p) return true;
  const secret = credentialVerdict(p);
  if (secret === 'unsure' || secret === 'maybe') return notChecked(p, secret);
  if (secret) {
    return { allowed: false, reason: `modification of Akron credential store is blocked: ${path.basename(String(p))}` };
  }
  // The folder-trust record is written only by the "Allow for this folder" card, never by the agent's own
  // tools: a prompt-injected Write could otherwise pre-approve a project's hooks and servers (re-hunt 3).
  try {
    const trust = path.resolve(path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'project-trust.json'));
    const trusts = new Set(withLinks(trust).map(foldAll));
    if (writeForms(p).forms.flat().some((t) => trusts.has(t))) {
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
  let forms;
  try { forms = policyForms(askedPath(p), [fsPol.denyWrite || [], fsPol.allowWrite || []]); } catch (_) { return notChecked(p); }
  if (forms.denies(fsPol.denyWrite)) return { allowed: false, reason: `write denied by policy: ${p}` };
  if ((fsPol.allowWrite || []).length && !forms.allows(fsPol.allowWrite)) {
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
  holdsCredentials,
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
