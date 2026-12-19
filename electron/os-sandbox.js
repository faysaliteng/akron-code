'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { defaultPosixShell } = require('./paths');

const PROFILES = {
  'workspace-write': {
    id: 'workspace-write',
    label: 'Workspace Write',
    readScope: 'policy',
    writeScope: 'workspace',
    allowNetwork: true,
    description: 'Allows reading allowed paths and writing inside the active workspace + temp dirs.',
  },
  'read-only': {
    id: 'read-only',
    label: 'Read Only',
    readScope: 'policy',
    writeScope: 'none',
    allowNetwork: true,
    description: 'Blocks all filesystem writes outside /dev/null and temp scratch.',
  },
  'strict-isolated': {
    id: 'strict-isolated',
    label: 'Strict OS Isolated',
    readScope: 'workspace',
    writeScope: 'workspace',
    allowNetwork: false,
    description: 'Enforces OS-level sandbox (Seatbelt / bwrap / PowerShell policy) with network disabled.',
  },
  'full-access': {
    id: 'full-access',
    label: 'Full Access (Unsandboxed)',
    readScope: 'all',
    writeScope: 'all',
    allowNetwork: true,
    description: 'Disables OS filesystem/network containment.',
  },
};

const DANGEROUS_PATTERNS = [
  { re: /:\(\)\s*\{\s*:\|\:\s*&\s*\}\s*;\s*:/, reason: 'Blocked fork-bomb shell pattern' },
  { re: /\bmkfs(?:\.\w+)?\s+\/dev\//i, reason: 'Blocked disk formatting command' },
  { re: /\bdd\b[^\n]*\bof=\/dev\/(?:disk|sd|nvme|hd)/i, reason: 'Blocked raw block device overwrite' },
];

function hasDestructiveRecursiveRm(sub) {
  const segs = String(sub || '').split(/\s*(?:&&|\|\||;|\||\n)\s*/);
  for (const seg of segs) {
    const tokens = seg.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;
    const cmdName = path.basename(tokens[0]).toLowerCase();
    if (cmdName !== 'rm') continue;
    let hasRecursive = false;
    const targets = [];
    for (let i = 1; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok === '--') {
        targets.push(...tokens.slice(i + 1));
        break;
      }
      if (tok.startsWith('--')) {
        if (/^--recursive$/i.test(tok)) hasRecursive = true;
      } else if (tok.startsWith('-') && tok.length > 1) {
        if (/[rR]/.test(tok.slice(1))) hasRecursive = true;
      } else {
        targets.push(tok);
      }
    }
    if (!hasRecursive) continue;
    for (const rawTarget of targets) {
      const target = unquote(rawTarget);
      if (/^(?:\/+|\/\*+|~+|~\/+|~\/\*+|\$HOME\/?|\$\{HOME\}\/?)$/i.test(target)) {
        return true;
      }
    }
  }
  return false;
}

// Home folders on macOS, Linux and Windows (cmd %USERPROFILE%, PowerShell
// $env:USERPROFILE, C:\Users\name\), with either slash.
const HOME_PREFIX = String.raw`(?:~[\\/]|\$HOME[\\/]|"\$HOME"[\\/]|\/Users\/[^/\s]+\/|\/home\/[^/\s]+\/|\/root\/|%USERPROFILE%[\\/]|\$env:USERPROFILE[\\/]|\$\{env:USERPROFILE\}[\\/]|[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"']+[\\/]+)`;
const SECRET_IN_HOME = String.raw`(?:\.ssh[\\/]id_|\.aws[\\/]credentials|\.gnupg[\\/]|\.autobot[\\/](?:secrets\.json|master\.key|oauth\.json))`;
const CREDENTIAL_PATH_RE = new RegExp(`(?:${HOME_PREFIX}${SECRET_IN_HOME})|\\.autobot[\\s\\S]*\\b(?:secrets\\.json|master\\.key|oauth\\.json)\\b`, 'i');
// Saved browser passwords and cookies (Chrome, Edge, Brave, Firefox) on Windows
// (%APPDATA%, $env:LOCALAPPDATA, AppData\Local|Roaming) and macOS (Application Support).
const BROWSER_SECRET_RE = /(?:%(?:LOCAL)?APPDATA%|\$env:(?:LOCAL)?APPDATA|AppData[\\/]+(?:Local|Roaming)|Library[\\/]+Application\\?\s?Support)[\\/]+[^\n]*?(?:Login Data|Cookies|Local State|logins\.json|key4\.db)\b/i;

function unquote(s) {
  const t = String(s || '').trim();
  if ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) {
    return t.slice(1, -1);
  }
  return t;
}

/**
 * Unwrap chained shell operators and wrapper invocations (`sh -c`, `bash -c`, `env`, `sudo`, `nohup`, `powershell -Command`)
 * so sandbox checks inspect every real subcommand instead of just the outer prefix.
 */
function canonicalizeShellCommand(cmd) {
  const queue = [String(cmd || '').trim()];
  const subcommands = [];
  const seen = new Set();

  while (queue.length && subcommands.length < 32) {
    const cur = queue.shift();
    if (!cur || seen.has(cur)) continue;
    seen.add(cur);
    subcommands.push(cur);

    // Extract $(...) and backtick substitutions
    for (const m of cur.matchAll(/\$\(([^()]{2,500})\)/g)) {
      if (m[1]) queue.push(m[1].trim());
    }
    for (const m of cur.matchAll(/`([^`]{2,500})`/g)) {
      if (m[1]) queue.push(m[1].trim());
    }

    // Split top-level command separators
    const parts = cur.split(/\s*(?:&&|\|\||;|\||\n)\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) {
      for (const p of parts) queue.push(p);
    }

    // Unwrap shell wrappers: `sh -c "..."`, `bash -lc "..."`, `env VAR=1 ...`, `sudo ...`, `powershell -Command "..."`
    const shellWrap = /^(?:sudo\s+|nohup\s+|command\s+|time\s+|env\s+(?:[A-Za-z_]\w*=\S+\s+)*)*(?:(?:\/usr)?\/bin\/)?(?:sh|bash|zsh|dash)\s+(?:-[a-zA-Z]*c[a-zA-Z]*\s+)(.+)$/s.exec(cur);
    if (shellWrap && shellWrap[1]) {
      queue.push(unquote(shellWrap[1]));
    }
    const psWrap = /^(?:powershell(?:\.exe)?|pwsh(?:\.exe)?)\s+(?:[^\n]*?\s)?-(?:Command|EncodedCommand|c)\s+(.+)$/is.exec(cur);
    if (psWrap && psWrap[1]) {
      queue.push(unquote(psWrap[1]));
    }
    const envStrip = /^(?:env\s+(?:[A-Za-z_]\w*=\S+\s+)+|sudo\s+(?:-[A-Za-z]+\s+)*|nohup\s+)(.+)$/.exec(cur);
    if (envStrip && envStrip[1]) {
      queue.push(envStrip[1].trim());
    }
  }

  return {
    subcommands,
    normalized: subcommands.join(' ; '),
  };
}

function checkCanonicalCommand(cmd, { profile = 'workspace-write', protectCredentials = true } = {}) {
  const parsed = canonicalizeShellCommand(cmd);
  for (const sub of parsed.subcommands) {
    if (hasDestructiveRecursiveRm(sub)) {
      return { ok: false, reason: 'Blocked destructive recursive delete targeting root or home directory', subcommand: sub };
    }
    for (const rule of DANGEROUS_PATTERNS) {
      if (rule.re.test(sub)) {
        return { ok: false, reason: rule.reason, subcommand: sub };
      }
    }
    if (protectCredentials && profile !== 'full-access' && (CREDENTIAL_PATH_RE.test(sub) || BROWSER_SECRET_RE.test(sub))) {
      return {
        ok: false,
        reason: 'Blocked shell access to sensitive credential store path inside command chain',
        subcommand: sub,
      };
    }
  }
  return { ok: true, subcommands: parsed.subcommands };
}

function sbEscape(p) {
  return String(p || '').replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function pathVariants(p) {
  const r = path.resolve(String(p || ''));
  const out = [r];
  try {
    const rp = fs.realpathSync(r);
    if (rp !== r) out.push(rp);
  } catch (_) {}
  return out;
}

function credTargets() {
  // Lazy: sandbox.js requires this module, so a top-level require would be circular.
  return require('./sandbox').credentialTargets();
}

// Akron's own secrets are unreadable from a sandboxed command in EVERY profile; third-party credential
// stores and browser profiles are added for the strict (readScope 'workspace') profile only, so `git push`
// over SSH keeps working in the default profiles.
function secretReadDenies(profile) {
  const home = os.homedir();
  const c = credTargets();
  const list = [...c.files.filter((f) => f.startsWith(path.resolve(process.env.AUTOBOT_HOME || path.join(home, '.autobot')))), ...c.dirs];
  if (profile === 'strict-isolated') {
    list.push(
      ...c.files, c.ssh,
      path.join(home, '.aws'), path.join(home, '.gnupg'), path.join(home, '.config', 'gcloud'),
      path.join(home, '.kube'), path.join(home, '.docker', 'config.json'), path.join(home, '.netrc'),
      path.join(home, '.npmrc'), path.join(home, '.pypirc'),
      path.join(home, 'Library', 'Application Support', 'Google', 'Chrome'),
      path.join(home, 'Library', 'Application Support', 'BraveSoftware'),
      path.join(home, 'Library', 'Application Support', 'Firefox'),
      path.join(home, 'Library', 'Application Support', 'Microsoft Edge'),
      path.join(home, 'Library', 'Keychains'),
      path.join(home, '.mozilla'),
      path.join(home, '.config', 'google-chrome'), path.join(home, '.config', 'chromium'),
      path.join(home, '.config', 'BraveSoftware'),
    );
  }
  return [...new Set(list.map((x) => path.resolve(x)))];
}

// Akron and Claude config that changes what RUNS or what is ALLOWED, and that the app reads unsandboxed (trust
// approvals, hooks, tool servers, settings and permission rules, plugins, skills, agents, commands). A sandboxed
// command could otherwise write itself an approval or a hook and have it run outside the sandbox. Caches, temp
// files and sessions (written by the app) stay writable.
const AKRON_CONFIG_FILES = ['project-trust.json', 'settings.json', 'hooks.json', 'mcp.json', 'imported-mcp.json', 'permissions.json', 'plugins.json', 'marketplaces.json', 'skills-state.json', 'features.json'];
const AKRON_CONFIG_DIRS = ['plugins', 'plugins-git', 'marketplaces', 'skills', 'agents', 'commands', 'hooks', 'custom-tools', 'pack-agents', 'pack-commands', 'packs', 'bin'];
const CLAUDE_CONFIG_FILES = ['settings.json', 'settings.local.json'];
const CLAUDE_CONFIG_DIRS = ['hooks', 'agents', 'commands', 'skills', 'plugins'];
function configWriteDenies() {
  const home = os.homedir();
  const autobots = new Set([path.resolve(process.env.AUTOBOT_HOME || path.join(home, '.autobot')), path.join(home, '.autobot')]);
  const claude = path.resolve(process.env.CLAUDE_CONFIG_DIR || path.join(home, '.claude'));
  const list = [path.join(home, '.claude.json')];
  for (const a of autobots) list.push(...AKRON_CONFIG_FILES.map((f) => path.join(a, f)), ...AKRON_CONFIG_DIRS.map((d) => path.join(a, d)));
  list.push(...CLAUDE_CONFIG_FILES.map((f) => path.join(claude, f)), ...CLAUDE_CONFIG_DIRS.map((d) => path.join(claude, d)));
  return [...new Set(list.map((x) => path.resolve(x)))];
}

// Never writable from a sandboxed command, even inside an allowed write root.
function secretWriteDenies() {
  const home = os.homedir();
  const c = credTargets();
  const list = [
    ...c.files, ...c.dirs, c.ssh,
    path.join(home, 'Library', 'LaunchAgents'),
    path.join(home, '.config', 'autostart'),
    ...['.zshrc', '.zshenv', '.zprofile', '.zlogin', '.bashrc', '.bash_profile', '.bash_login', '.profile'].map((f) => path.join(home, f)),
    ...configWriteDenies(),
  ];
  return [...new Set(list.map((x) => path.resolve(x)))];
}

// A write root of the home folder, one of its parents, or a filesystem root would hand the command the
// owner's whole account. Refuse instead of granting it.
function assertCwdWritable(cwd, platform = process.platform) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const abs = P.resolve(String(cwd || process.cwd()));
  const home = P.resolve(os.homedir());
  const rel = P.relative(abs, home);
  const homeInside = rel === '' || (!rel.startsWith('..') && !P.isAbsolute(rel));
  // A project folder that is a link to the home folder (or a parent) is the same grant.
  let realBroad = false;
  if (platform === process.platform) {
    try {
      const real = P.resolve(fs.realpathSync(abs));
      const rr = P.relative(real, P.resolve(fs.realpathSync(home)));
      realBroad = P.parse(real).root === real || rr === '' || (!rr.startsWith('..') && !P.isAbsolute(rr));
    } catch (_) {}
  }
  if (P.parse(abs).root === abs || homeInside || realBroad) {
    const err = new Error('Open a project folder, not your home folder, to run sandboxed commands');
    err.code = 'SANDBOX_CWD_TOO_BROAD';
    throw err;
  }
  return abs;
}

function writesWorkspace(profile) {
  return profile === 'workspace-write' || profile === 'strict-isolated';
}

function buildSeatbeltProfile({
  cwd = process.cwd(),
  profile = 'workspace-write',
  denyRead = [],
  denyWrite = [],
  allowNetwork = true,
} = {}) {
  const absCwd = path.resolve(cwd || process.cwd());
  const home = os.homedir();
  if (writesWorkspace(profile)) assertCwdWritable(absCwd);
  const lines = [
    '(version 1)',
    '(allow default)',
  ];
  for (const r of [...(denyRead || []), ...secretReadDenies(profile)]) {
    for (const v of pathVariants(r)) lines.push(`(deny file-read* (subpath "${sbEscape(v)}"))`);
  }
  if (profile === 'read-only') {
    lines.push('(deny file-write*)');
    lines.push('(allow file-write* (literal "/dev/null") (subpath "/tmp") (subpath "/private/tmp"))');
  } else if (writesWorkspace(profile)) {
    lines.push('(deny file-write*)');
    const cwdVariants = pathVariants(absCwd); // the path as given and with links resolved: ~/proj -> /Volumes/X/proj
    const writable = [
      ...cwdVariants,
      path.join(home, '.autobot'),
      '/tmp',
      '/private/tmp',
      '/var/folders',
      '/private/var/folders',
      os.tmpdir(),
    ];
    for (const w of writable) {
      lines.push(`(allow file-write* (subpath "${sbEscape(path.resolve(w))}"))`);
    }
    lines.push('(allow file-write* (literal "/dev/null") (literal "/dev/stdout") (literal "/dev/stderr"))');
    // Seatbelt evaluates rules in order (last-match-wins): keep critical config/credential guards after cwd/.autobot allows.
    // The .git entry itself is denied (literal) so `mv .git .git2` cannot be used to plant hooks.
    for (const base of cwdVariants) {
      lines.push(`(deny file-write* (literal "${sbEscape(path.join(base, '.git'))}"))`);
      lines.push(`(deny file-write* (subpath "${sbEscape(path.join(base, '.git', 'hooks'))}"))`);
      lines.push(`(deny file-write* (literal "${sbEscape(path.join(base, '.git', 'config'))}"))`);
      lines.push(`(deny file-write* (literal "${sbEscape(path.join(base, '.claude', 'settings.json'))}"))`);
      lines.push(`(deny file-write* (literal "${sbEscape(path.join(base, '.claude', 'settings.local.json'))}"))`);
    }
    for (const f of ['secrets.json', 'master.key', 'oauth.json']) {
      lines.push(`(deny file-write* (literal "${sbEscape(path.join(home, '.autobot', f))}"))`);
    }
    for (const w of secretWriteDenies()) {
      for (const v of pathVariants(w)) lines.push(`(deny file-write* (subpath "${sbEscape(v)}"))`);
    }
  }
  for (const w of denyWrite || []) {
    lines.push(`(deny file-write* (subpath "${sbEscape(w)}"))`);
  }
  if (!allowNetwork || profile === 'strict-isolated') {
    lines.push('(deny network*)');
  }
  return lines.join('\n');
}

function plainPaths(list) {
  return (list || []).map((p) => String(p || '')).filter((p) => p && !/[*?]/.test(p)).map((p) => path.resolve(require('./paths').expandPath(p)));
}

/** Pure bwrap argument builder (only existing paths are mounted over). */
function buildBwrapArgs(cmd, {
  cwd = process.cwd(),
  profile = 'workspace-write',
  denyRead = [],
  denyWrite = [],
  netAllowed = true,
  exists = fs.existsSync,
  isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } },
} = {}) {
  const absCwd = path.resolve(cwd || process.cwd());
  const args = [
    '--ro-bind', '/', '/',
    '--dev', '/dev',
    '--proc', '/proc',
    '--tmpfs', '/tmp',
  ];
  if (writesWorkspace(profile)) {
    assertCwdWritable(absCwd, 'linux');
    args.push('--bind', absCwd, absCwd);
    const cwdVariants = pathVariants(absCwd);
    for (const v of cwdVariants) if (v !== absCwd) args.push('--bind', v, v);
    const roTargets = [
      ...cwdVariants.flatMap((b) => [
        path.join(b, '.git'),
        path.join(b, '.git', 'hooks'),
        path.join(b, '.git', 'config'),
        path.join(b, '.claude', 'settings.json'),
        path.join(b, '.claude', 'settings.local.json'),
      ]),
      ...secretWriteDenies(),
      ...plainPaths(denyWrite),
    ];
    for (const t of new Set(roTargets)) {
      if (exists(t)) args.push('--ro-bind', t, t);
    }
  }
  for (const t of new Set([...plainPaths(denyRead), ...secretReadDenies(profile)])) {
    if (!exists(t)) continue;
    if (isDir(t)) args.push('--tmpfs', t);
    else args.push('--ro-bind', '/dev/null', t);
  }
  if (!netAllowed) args.push('--unshare-net');
  args.push(defaultPosixShell(), '-c', String(cmd));
  return args;
}

// `which bwrap` is not enough: on Ubuntu 24.04+ (AppArmor blocks unprivileged user namespaces) the
// binary exists but every run fails. Probe once with the same mounts the real wrapper starts with.
let bwrapProbeCache = null;
function bwrapUsable({ exec = execFileSync, fresh = false } = {}) {
  if (bwrapProbeCache !== null && !fresh) return bwrapProbeCache;
  let ok = false;
  try {
    const out = exec('which', ['bwrap'], { encoding: 'utf8', timeout: 1500 });
    if (String(out || '').trim()) {
      exec('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', 'true'], { stdio: 'ignore', timeout: 5000 });
      ok = true;
    }
  } catch (_) { ok = false; }
  if (!fresh) bwrapProbeCache = ok;
  return ok;
}

function detectCapabilities(platform = process.platform) {
  if (platform === 'darwin') {
    const seatbelt = fs.existsSync('/usr/bin/sandbox-exec');
    return { platform, backend: seatbelt ? 'seatbelt' : 'policy-only', available: seatbelt };
  }
  if (platform === 'linux') {
    const bwrap = bwrapUsable();
    return { platform, backend: bwrap ? 'bubblewrap' : 'policy-only', available: bwrap };
  }
  if (platform === 'win32') {
    // Low integrity (electron/win-sandbox.js) once its helper is compiled;
    // until then only Akron's own command checks apply.
    const helper = fs.existsSync(require('./win-sandbox').helperPath());
    return { platform, backend: helper ? 'windows-low-integrity' : 'powershell-policy', available: helper };
  }
  return { platform, backend: 'policy-only', available: false };
}

const UNSANDBOXED_NOTE = 'OS sandbox unavailable — ran unsandboxed';

function unsandboxedFallback(prof, backend, file, args) {
  if (prof === 'strict-isolated') {
    const err = new Error('Strict OS Isolated profile needs an OS sandbox (Seatbelt, bubblewrap or the Windows helper), but none is available on this machine. The command was not run.');
    err.code = 'SANDBOX_UNAVAILABLE';
    throw err;
  }
  return { file, args, sandboxed: false, backend, profile: prof, note: UNSANDBOXED_NOTE };
}

function wrapWithProfile(cmd, {
  cwd = process.cwd(),
  profile = 'workspace-write',
  denyRead = [],
  denyWrite = [],
  allowNetwork = true,
  platform = process.platform,
} = {}) {
  const prof = PROFILES[profile] ? profile : 'workspace-write';
  const netAllowed = prof === 'strict-isolated' ? false : !!allowNetwork;

  if (prof === 'full-access') {
    return {
      file: platform === 'win32' ? 'powershell.exe' : defaultPosixShell(),
      args: platform === 'win32' ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', String(cmd)] : ['-c', String(cmd)],
      sandboxed: false,
      backend: 'none',
      profile: prof,
    };
  }

  if (writesWorkspace(prof)) assertCwdWritable(cwd, platform);

  if (platform === 'darwin' && fs.existsSync('/usr/bin/sandbox-exec')) {
    const sbProfile = buildSeatbeltProfile({ cwd, profile: prof, denyRead, denyWrite, allowNetwork: netAllowed });
    const sh = defaultPosixShell();
    return {
      file: '/usr/bin/sandbox-exec',
      args: ['-p', sbProfile, sh, '-c', String(cmd)],
      sandboxed: true,
      backend: 'seatbelt',
      profile: prof,
      seatbeltProfile: sbProfile,
    };
  }

  if (platform === 'linux') {
    const caps = detectCapabilities('linux');
    if (caps.available) {
      return {
        file: 'bwrap',
        args: buildBwrapArgs(cmd, { cwd, profile: prof, denyRead, denyWrite, netAllowed }),
        sandboxed: true,
        backend: 'bubblewrap',
        profile: prof,
      };
    }
    return unsandboxedFallback(prof, 'policy-only', defaultPosixShell(), ['-c', String(cmd)]);
  }

  if (platform === 'win32') {
    const absCwd = path.resolve(cwd || process.cwd());
    const low = require('./win-sandbox').wrap(cmd, { cwd: absCwd, profile: prof });
    if (low) return low;
    const wrapped = `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; Set-Location -LiteralPath ${JSON.stringify(absCwd)}; ${String(cmd)}`;
    return unsandboxedFallback(prof, 'powershell-policy', 'powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', wrapped]);
  }

  return unsandboxedFallback(prof, 'policy-only', defaultPosixShell(), ['-c', String(cmd)]);
}

module.exports = {
  PROFILES,
  canonicalizeShellCommand,
  checkCanonicalCommand,
  buildSeatbeltProfile,
  buildBwrapArgs,
  assertCwdWritable,
  secretReadDenies,
  secretWriteDenies,
  configWriteDenies,
  detectCapabilities,
  bwrapUsable,
  wrapWithProfile,
};
