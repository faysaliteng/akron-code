'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { defaultPosixShell, expandPath } = require('./paths');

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

// Commands that wipe a whole disk, computer or home folder. By themselves they are stopped here; the gate every tool call
// goes through (tools.js gateToolCall) asks the person three times (wipe-guard.js) and lets exactly that one call pass.
const DEV = String.raw`(?:\/dev\/(?:r?disk|sd|nvme|hd|vd|xvd|mmcblk)|\\\\\.\\PhysicalDrive)`;
const DANGEROUS_PATTERNS = [
  { kind: 'bomb', re: /:\(\)\s*\{\s*:\|\:\s*&\s*\}\s*;\s*:/, reason: 'Blocked fork-bomb shell pattern' },
  { kind: 'disk', re: /\bmkfs(?:\.\w+)?\s+(?:-\S+\s+(?:[^-/\s]\S*\s+)?)*\/dev\//i, reason: 'Blocked disk formatting command' },
  { kind: 'disk', re: new RegExp(String.raw`\bdd\b[^\n]*\bof=["']?${DEV}`, 'i'), reason: 'Blocked raw block device overwrite' },
  { kind: 'disk', re: new RegExp(String.raw`^(?:shred|wipefs|blkdiscard)\b[^\n]*\s["']?${DEV}`, 'i'), reason: 'Blocked raw block device overwrite' },
  { kind: 'disk', re: /^diskutil\s+(?:quiet\s+)?(?:eraseDisk|eraseVolume|reformat|zeroDisk|randomDisk|secureErase|partitionDisk|(?:apfs|ap)\s+(?:deleteContainer|deleteVolume|eraseVolume))\b/i, reason: 'Blocked disk formatting command' },
  { kind: 'disk', re: /^format(?:\.com|\.exe)?\s+(?:\/\S+\s+)*["']?[a-z]:/i, reason: 'Blocked disk formatting command' },
  { kind: 'disk', re: /^(?:Format-Volume|Clear-Disk|Reset-PhysicalDisk)\b/i, reason: 'Blocked disk formatting command' },
];

// The whole disk or a whole home folder, in the ways of the three systems; a folder inside it is not meant.
const EVERYTHING_RE = /^(?:\/+|\/\*+|~+|~\/+|~\/\*+|~\/\.\*|\$HOME[\\/]?\*?|\$\{HOME\}\/?\*?|\/(?:Users|home|root)(?:\/+\*?)?|\/(?:Users|home)\/[^/\s*]+(?:\/+\*?)?|[a-z]:[\\/]*\*?|[a-z]:[\\/]+Users(?:[\\/]+[^\\/*]+)?[\\/]*\*?|%(?:USERPROFILE|SYSTEMDRIVE|HOMEPATH|HOMEDRIVE)%[\\/]*\*?|\$\{?env:(?:USERPROFILE|SYSTEMDRIVE|HOMEPATH|HOMEDRIVE)\}?[\\/]*\*?)$/i;
const DELETES = { rm: 1, ri: 1, rd: 1, rmdir: 1, del: 1, erase: 1, 'remove-item': 1 };

function hasDestructiveRecursiveRm(sub) {
  const segs = String(sub || '').split(/\s*(?:&&|\|\||;|\||\n)\s*/);
  for (const seg of segs) {
    const tokens = (seg.trim().match(/(?:"[^"]*"|'[^']*'|[^\s"'])+/g) || []).filter(Boolean);
    if (!tokens.length) continue;
    const cmdName = path.basename(tokens[0]).toLowerCase();
    if (cmdName === 'find' && /\s(?:-delete\b|-exec(?:dir)?\s+(?:\/\S*\/)?rm\b)/.test(seg) && !/\s-(?:i?name|i?path|i?regex|newer\w*|[amc]time|[amc]min|size|user|empty)\b/.test(seg) && tokens.slice(1).some((x) => !x.startsWith('-') && EVERYTHING_RE.test(unquote(x)))) return true;
    if (!DELETES[cmdName]) continue;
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
        if (cmdName === 'rm' ? /[rR]/.test(tok.slice(1)) : /^-r(?:e(?:c(?:u(?:r(?:se?)?)?)?)?)?$/i.test(tok)) hasRecursive = true;
      } else if (cmdName !== 'rm' && /^\/[a-z]$/i.test(tok)) {
        if (/^\/s$/i.test(tok)) hasRecursive = true; // cmd.exe: rd /s, del /s
      } else {
        targets.push(tok);
      }
    }
    if (hasRecursive && targets.some((x) => EVERYTHING_RE.test(unquote(x)))) return true;
  }
  return false;
}

// Three times yes for one call: exactly this command text passes while that call runs (a count, because two chats could run the same line).
const passes = new Map();
const passKey = (command) => String(command || '').trim();
function allowWipe(command) { const k = passKey(command); passes.set(k, (passes.get(k) || 0) + 1); }
function endWipe(command) { const k = passKey(command); const n = (passes.get(k) || 0) - 1; if (n > 0) passes.set(k, n); else passes.delete(k); }
/** What a command would wipe: { kind: 'disk' | 'all' | 'bomb', reason, subcommand }, or null. */
function wipeOf(command) {
  for (const sub of canonicalizeShellCommand(command).subcommands) {
    if (hasDestructiveRecursiveRm(sub)) return { kind: 'all', reason: 'Blocked destructive recursive delete targeting root or home directory', subcommand: sub };
    for (const rule of DANGEROUS_PATTERNS) if (rule.re.test(sub)) return { kind: rule.kind, reason: rule.reason, subcommand: sub };
  }
  return null;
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
  const wipe = passes.has(passKey(cmd)) ? null : wipeOf(cmd);
  if (wipe) return { ok: false, reason: wipe.reason, subcommand: wipe.subcommand, wipe: wipe.kind };
  for (const sub of parsed.subcommands) {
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

// ---- user deny lists (sandbox.filesystem.denyRead / denyWrite) ----------
// Hunt 53: an entry is written the way the policy engine (sandbox.js) reads it: `~/secret`, `$HOME/x`, a
// relative path, or a glob (`~/keys/*.pem`, `~/.config/**`). Before, Seatbelt resolved `~/secret` against
// the project folder (<cwd>/~/secret) and emitted a glob as a literal subpath, so neither matched anything;
// denyWrite never got the link-resolved variant (/tmp vs /private/tmp) either.
function isGlobPattern(p) { return /[*?]/.test(String(p || '')); }
/** The longest glob-free parent of a pattern (`/a/b/*.pem` -> `/a/b`). */
function globParent(pattern) {
  const out = [];
  for (const seg of String(pattern).split('/')) { if (isGlobPattern(seg)) break; out.push(seg); }
  return out.join('/') || '/';
}
/** A glob as a regex source usable both by JavaScript and by Seatbelt's POSIX `regex` rule. */
function globToRegexSource(pattern) {
  const g = String(pattern);
  let re = '^';
  for (let i = 0; i < g.length; i++) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') {
        i++;
        if (g[i + 1] === '/') { i++; re += '(.*/)?'; } // `a/**/b` also matches `a/b`
        else if (i === g.length - 1 && g[i - 2] === '/') { re = re.slice(0, -1) + '(/.*)?'; } // `a/**` is `a` and everything under it
        else re += '.*';
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '"') re += '.'; // cannot appear inside Seatbelt's #"..." literal; any character is the safe (wider) deny
    else if ('\\^$+.{}()|[]'.includes(c)) re += '\\' + c;
    else re += c;
  }
  return re + '$';
}
/**
 * Expand a user deny list: `{ plain: [absolute paths, link-resolved variants included], globs: [{ pattern, parent }] }`.
 * Every entry goes through expandPath (`~`, `$VAR`) and path.resolve, so it means the same here as in sandbox.js.
 */
function denyEntries(list) {
  const plain = [];
  const globs = [];
  for (const raw of list || []) {
    const str = String(raw == null ? '' : raw).trim();
    if (!str) continue;
    const abs = path.resolve(expandPath(str));
    if (isGlobPattern(abs)) globs.push({ pattern: abs, parent: globParent(abs) });
    else plain.push(...pathVariants(abs));
  }
  return { plain: [...new Set(plain)], globs };
}
/** Seatbelt rules for one deny list: `subpath` for plain paths, `regex` for globs (with the link-resolved parent too). */
function seatbeltDenyRules(op, list) {
  const { plain, globs } = denyEntries(list);
  const lines = plain.map((v) => `(deny ${op} (subpath "${sbEscape(v)}"))`);
  for (const { pattern, parent } of globs) {
    const sources = new Set([globToRegexSource(pattern)]);
    for (const v of pathVariants(parent)) if (v !== parent) sources.add(globToRegexSource(v + pattern.slice(parent.length)));
    for (const src of sources) lines.push(`(deny ${op} (regex #"${src}"))`);
  }
  return lines;
}
const GLOB_WALK_LIMIT = 512;
const GLOB_WALK_DEPTH = 8;
function defaultReaddir(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).map((e) => ({ name: e.name, dir: e.isDirectory() })); // a link to a folder is not walked (cycles)
}
/** The existing paths a glob matches right now (bounded walk from its glob-free parent): bwrap can only mount what exists. */
function globMatches(pattern, parent, { readdir = defaultReaddir } = {}) {
  const re = new RegExp(globToRegexSource(pattern));
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= GLOB_WALK_LIMIT || depth > GLOB_WALK_DEPTH) return;
    let ents = [];
    try { ents = readdir(dir) || []; } catch (_) { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (re.test(full)) out.push(full);
      if (out.length >= GLOB_WALK_LIMIT) return;
      if (e.dir) walk(full, depth + 1);
    }
  };
  walk(parent, 0);
  return out;
}
/** A deny list as the concrete paths bwrap mounts over: plain entries with their variants, globs expanded to what exists. */
function bwrapDenyPaths(list, { readdir } = {}) {
  const { plain, globs } = denyEntries(list);
  const out = [...plain];
  for (const { pattern, parent } of globs) {
    const parents = pathVariants(parent);
    for (const par of parents) for (const m of globMatches(par + pattern.slice(parent.length), par, { readdir })) out.push(...pathVariants(m));
  }
  return [...new Set(out)];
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
const AKRON_CONFIG_FILES = ['project-trust.json', 'extra-folders.json', 'settings.json', 'hooks.json', 'mcp.json', 'imported-mcp.json', 'permissions.json', 'plugins.json', 'marketplaces.json', 'skills-state.json', 'features.json'];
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
  for (const r of secretReadDenies(profile)) {
    for (const v of pathVariants(r)) lines.push(`(deny file-read* (subpath "${sbEscape(v)}"))`);
  }
  lines.push(...seatbeltDenyRules('file-read*', denyRead));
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
  lines.push(...seatbeltDenyRules('file-write*', denyWrite));
  if (!allowNetwork || profile === 'strict-isolated') {
    lines.push('(deny network*)');
  }
  return lines.join('\n');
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
  readdir = defaultReaddir,
} = {}) {
  const absCwd = path.resolve(cwd || process.cwd());
  const args = [
    '--ro-bind', '/', '/',
    '--dev', '/dev',
    '--proc', '/proc',
    '--tmpfs', '/tmp',
    // Hunt 53: a private pid namespace, or the mounted /proc shows every process of the unsandboxed app and
    // /proc/<pid>/root walks straight out of the sandbox. The command dies with Akron (no orphan keeps
    // running after a stop), and it gets its own session: the Bash tool (tools.js, bg.js, parity.js) talks
    // to it over pipes, never a pty, so there is no terminal to keep.
    '--unshare-pid',
    '--die-with-parent',
    '--new-session',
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
      ...bwrapDenyPaths(denyWrite, { readdir }),
    ];
    for (const t of new Set(roTargets)) {
      if (exists(t)) args.push('--ro-bind', t, t);
    }
  }
  for (const t of new Set([...bwrapDenyPaths(denyRead, { readdir }), ...secretReadDenies(profile)])) {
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
      exec('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--unshare-pid', '--die-with-parent', 'true'], { stdio: 'ignore', timeout: 5000 });
      ok = true;
    }
  } catch (_) { ok = false; }
  if (!fresh) bwrapProbeCache = ok;
  return ok;
}

function detectCapabilities(platform = process.platform, probe = null) {
  if (platform === 'darwin') {
    const seatbelt = fs.existsSync('/usr/bin/sandbox-exec');
    return { platform, backend: seatbelt ? 'seatbelt' : 'policy-only', available: seatbelt };
  }
  if (platform === 'linux') {
    const bwrap = probe ? bwrapUsable(probe) : bwrapUsable();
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
  _probe = null, // tests: { exec, fresh } for the bwrap probe
} = {}) {
  const prof = PROFILES[profile] ? profile : 'workspace-write';
  const netAllowed = prof === 'strict-isolated' ? false : !!allowNetwork;

  if (prof === 'full-access') {
    return {
      file: platform === 'win32' ? 'powershell.exe' : defaultPosixShell(),
      args: platform === 'win32' ? ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', require('./win-sandbox').psUtf8(cmd)] : ['-c', String(cmd)],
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
    const caps = detectCapabilities('linux', _probe);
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
    // Hunt 53: a single-quoted PowerShell literal (with ' doubled): in a double-quoted string `$proj` or
    // `$(...)` in the folder name would be expanded, or run, by PowerShell.
    // Only the change of folder is strict: under a general 'Stop', a program's first stderr line ended `command 2>&1`.
    const wrapped = `$ProgressPreference='SilentlyContinue'; Set-Location -LiteralPath '${absCwd.replace(/'/g, "''")}' -ErrorAction Stop; ${require('./win-sandbox').psUtf8(cmd)}`;
    return unsandboxedFallback(prof, 'powershell-policy', 'powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', wrapped]);
  }

  return unsandboxedFallback(prof, 'policy-only', defaultPosixShell(), ['-c', String(cmd)]);
}

module.exports = {
  PROFILES,
  canonicalizeShellCommand,
  checkCanonicalCommand,
  wipeOf,
  allowWipe,
  endWipe,
  buildSeatbeltProfile,
  buildBwrapArgs,
  assertCwdWritable,
  secretReadDenies,
  secretWriteDenies,
  configWriteDenies,
  detectCapabilities,
  bwrapUsable,
  wrapWithProfile,
  denyEntries,
  globToRegexSource,
  seatbeltDenyRules,
  bwrapDenyPaths,
};
