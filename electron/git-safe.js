'use strict';
// Git run against a folder we did not write. A cloned repository's own config and files can name programs git
// would run on our behalf: core.fsmonitor, core.hooksPath (and .git/hooks), diff.external, textconv drivers,
// core.pager. Every git call Akron makes in a project folder prefixes these settings so none of them run.
//
//   safeGitArgs(['diff', '--cached'], { cwd })  ->  ['-c', 'core.fsmonitor=false', ..., 'diff', '--no-ext-diff', '--no-textconv', '--cached']
//
// Pass { hooks: true } for a call whose hooks the user expects (their own `git commit` pre-commit hook); everything
// else (status, diff, log, show, checkout, stash, ...) never needs them.

const fs = require('fs');
const { execFile, execFileSync } = require('child_process');
const os = require('os');
const path = require('path');

const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null';

// Settings (as `key=value`) that are always forced.
const SAFE_GIT_SETTINGS = [
  'core.fsmonitor=false',
  'diff.external=',
  'core.pager=cat',
  'protocol.ext.allow=never',
  'gc.auto=0',
  'maintenance.auto=false',
  // Akron reads "a/… b/…" in every diff: with the user's own diff.noprefix or diff.mnemonicPrefix the paths came out
  // wrong in Review, and the credential-file filter no longer knew the file (hunt 61).
  'diff.noprefix=false',
  'diff.mnemonicPrefix=false',
  'core.alternateRefsCommand=', // runs a program when git looks at alternates (checked: empty means none)
];
const HOOKS_OFF = 'core.hooksPath=' + NULL_DEVICE;

// ---- filter and merge drivers named in the repository's own config ----
// `[filter "x"] clean = <program>` runs whenever git status/diff/add/checkout touches a file the repository's
// .gitattributes marks `filter=x`; `[merge "x"] driver = <program>` runs on a merge. A cloned repository ships both
// in .git/config (or an included file), so every call prefixes `-c filter.x.clean= ...` for each name it finds.
// Checked with git 2.54: an empty clean/smudge/process value means "no filter" and an empty merge driver falls
// back to the built-in merge (neither runs a program). A name containing '=' cannot be written as a -c key; such a
// name is skipped (git itself reads the key up to the first '=').

function readText(file) { try { return fs.readFileSync(file, 'utf8'); } catch (_) { return ''; } }

/** { gitDir, commonDir } for a folder (walks up to the repository; a `.git` file points at the real dir), or null. */
function findGitDirs(start) {
  let dir = path.resolve(String(start || ''));
  for (let i = 0; i < 64; i++) {
    const dotgit = path.join(dir, '.git');
    let st = null;
    try { st = fs.statSync(dotgit); } catch (_) {}
    let gitDir = '';
    if (st && st.isDirectory()) gitDir = dotgit;
    else if (st && st.isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotgit));
      if (m) gitDir = path.resolve(dir, m[1]);
    } else if (fs.existsSync(path.join(dir, 'HEAD')) && fs.existsSync(path.join(dir, 'objects')) && fs.existsSync(path.join(dir, 'config'))) gitDir = dir; // bare
    if (gitDir) {
      // A linked worktree's dir holds a `commondir` file (relative path to the main .git); parsed, not asked of git.
      const cd = readText(path.join(gitDir, 'commondir')).trim();
      return { gitDir, commonDir: cd ? path.resolve(gitDir, cd) : gitDir };
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

/** Value of `key = <value>` as git reads it: quotes, \" \\ \n \t \b escapes, # and ; comments outside quotes, trailing blanks trimmed. */
function parseValue(raw) {
  let out = '';
  let inQ = false;
  let trailing = 0; // unquoted trailing whitespace length
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (c === '\\' && i + 1 < raw.length) {
      const n = raw[++i];
      out += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'b' ? '\b' : n;
      trailing = 0;
      continue;
    }
    if (c === '"') { inQ = !inQ; trailing = 0; continue; }
    if (!inQ && (c === '#' || c === ';')) break;
    if (!inQ && (c === ' ' || c === '\t')) { if (!out.length) continue; trailing++; out += c; continue; }
    trailing = 0;
    out += c;
  }
  return trailing ? out.slice(0, -trailing) : out;
}

/** True when `line` ends inside a value (outside any comment) with an unpaired backslash, so git joins the next line. */
function endsInValueContinuation(line) {
  if (line[line.length - 1] !== '\\') return false;
  let p = 0;
  for (let guard = 0; guard < 64; guard++) {
    while (p < line.length && /\s/.test(line[p])) p++;
    if (p >= line.length) return false;
    const c = line[p];
    if (c === '#' || c === ';') return false;
    if (c === '[') {
      const h = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(line.slice(p));
      if (!h) return false;
      p += h[0].length;
      continue;
    }
    const k = /^[A-Za-z][A-Za-z0-9-]*/.exec(line.slice(p));
    if (!k) return false;
    p += k[0].length;
    while (p < line.length && /[ \t]/.test(line[p])) p++;
    if (line[p] !== '=') return false;
    let inQ = false;
    for (let q = p + 1; q < line.length; q++) {
      const d = line[q];
      if (d === '\\') { if (q === line.length - 1) return true; q++; continue; }
      if (d === '"') { inQ = !inQ; continue; }
      if (!inQ && (d === '#' || d === ';')) return false;
    }
    return false;
  }
  return false;
}

/**
 * Every header and `key = value` of a git config text. Git accepts several things on one line, so the remainder of
 * a header line is parsed too: `[include] path = x`, `[filter "x"] clean = cmd`, even `[a] [b] k = v`.
 * Returns { headers: [{section, sub}], entries: [{section, sub, key, value}] } (section and key lower-cased; the
 * subsection keeps its case for `[s "Sub"]` and is lower-cased for the old `[s.Sub]` form, as git does).
 */
function parseConfigText(text) {
  const headers = [];
  const entries = [];
  let section = '';
  let sub = null;
  const phys = String(text || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  const lines = [];
  for (let i = 0; i < phys.length; i++) {
    let line = phys[i];
    // A backslash-newline continues a line only inside a value (never in a comment, a header or a key).
    while (i + 1 < phys.length && endsInValueContinuation(line)) line = line.slice(0, -1) + phys[++i];
    lines.push(line);
  }
  for (const line of lines) {
    let rest = line;
    for (let guard = 0; guard < 64; guard++) {
      rest = rest.replace(/^\s+/, '');
      if (!rest || rest[0] === '#' || rest[0] === ';') break;
      if (rest[0] === '[') {
        const h = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"((?:[^"\\]|\\.)*)")?\s*\]/.exec(rest);
        if (!h) break;
        section = h[1].toLowerCase();
        sub = h[2] != null ? h[2].replace(/\\(.)/g, '$1') : null;
        if (sub == null && section.includes('.')) { const i = section.indexOf('.'); sub = section.slice(i + 1); section = section.slice(0, i); }
        headers.push({ section, sub });
        rest = rest.slice(h[0].length);
        continue;
      }
      const k = /^([A-Za-z][A-Za-z0-9-]*)\s*(?:=(.*))?$/.exec(rest);
      if (k && section) entries.push({ section, sub, key: k[1].toLowerCase(), value: k[2] == null ? '' : parseValue(k[2]) });
      break;
    }
  }
  return { headers, entries };
}

/** Settings whose value is a program git runs; when the repository's own config sets one it is replaced (see programArgs). */
const PROGRAM_KEYS = [
  { name: 'core.sshcommand', key: 'core.sshCommand', safe: 'ssh' }, // an empty value makes git fail to start ssh, so the default program is named
  { name: 'core.askpass', key: 'core.askPass', safe: '' },
  { name: 'gpg.program', key: 'gpg.program', safe: 'gpg' },
  { name: 'gpg.openpgp.program', key: 'gpg.openpgp.program', safe: 'gpg' },
  { name: 'gpg.ssh.program', key: 'gpg.ssh.program', safe: 'ssh-keygen' },
  { name: 'gpg.x509.program', key: 'gpg.x509.program', safe: 'gpgsm' },
  { name: 'core.editor', key: 'core.editor', safe: 'true', editor: true },
  { name: 'sequence.editor', key: 'sequence.editor', safe: 'true', editor: true },
];
// core.gitProxy cannot be overridden from the command line (the first value git reads wins, and the repository's comes
// before -c), so a repository that sets it gets the git:// transport switched off for the call instead.
const SUB_PROGRAM_KEYS = { 'remote.uploadpack': 'git-upload-pack', 'remote.receivepack': 'git-receive-pack', 'submodule.update': 'checkout', 'trailer.command': '', 'trailer.cmd': '' };
const EDITOR_COMMANDS = new Set(['commit', 'rebase', 'merge', 'tag', 'notes', 'revert', 'cherry-pick', 'am']);

const dotKey = (e) => e.section + (e.sub != null ? '.' + e.sub : '') + '.' + e.key;

/** Add what one config file (and the files it includes) defines to `into`. */
function scanConfigFile(file, into, seen, depth) {
  if (depth > 5 || seen.has(file)) return;
  seen.add(file);
  const text = readText(file);
  if (!text) return;
  const { headers, entries } = parseConfigText(text);
  for (const h of headers) {
    if (h.section === 'filter' && h.sub) { into.filters.add(h.sub); if (h.sub.includes('=')) into.badDrivers = true; }
    else if (h.section === 'merge' && h.sub) { into.merges.add(h.sub); if (h.sub.includes('=')) into.badDrivers = true; }
  }
  for (const e of entries) {
    if ((e.section === 'include' || e.section === 'includeif') && e.key === 'path' && e.value) {
      let p = e.value;
      if (p === '~' || p.startsWith('~/') || p.startsWith('~\\')) p = path.join(os.homedir(), p.slice(1));
      scanConfigFile(path.resolve(path.dirname(file), p), into, seen, depth + 1);
      continue;
    }
    if (e.section === 'credential' && e.key === 'helper') into.credential = true;
    const dk = dotKey(e);
    const dkl = e.sub != null ? dotKey({ ...e, sub: e.sub.toLowerCase() }) : dk;
    if (dk === 'core.gitproxy') into.gitProxy = true;
    for (const pk of PROGRAM_KEYS) if (dkl === pk.name) into.programs.add(pk.name);
    if (dk === 'core.alternaterefscommand') into.alternate = true;
    // Per-remote/submodule/trailer settings that name a program (round 6): replaced with git's own program or nothing.
    if (e.sub != null) {
      const safe = SUB_PROGRAM_KEYS[e.section + '.' + e.key];
      if (safe !== undefined && !(e.section === 'submodule' && !String(e.value || '').trim().startsWith('!'))) {
        // `-c key=value` splits at the first "=", so a name containing one cannot be overridden: fail closed (see unsafeNameError).
        if (e.sub.includes('=')) into.badPrograms = true;
        into.subPrograms.set(`${e.section}.${e.sub}.${e.key}`, safe);
      }
    }
  }
}

/** What the repository at `cwd` defines in its own config files (filter and merge driver names, program settings). */
function scanRepoConfig(cwd) {
  const into = { filters: new Set(), merges: new Set(), programs: new Set(), subPrograms: new Map(), badDrivers: false, badPrograms: false, credential: false, gitProxy: false, alternate: false };
  const dirs = cwd ? findGitDirs(cwd) : null;
  if (!dirs) return into;
  const seen = new Set();
  for (const f of [path.join(dirs.commonDir, 'config'), path.join(dirs.commonDir, 'config.worktree'), path.join(dirs.gitDir, 'config.worktree')]) scanConfigFile(f, into, seen, 0);
  return into;
}

/** Names of the filter drivers and merge drivers the repository at `cwd` defines in its own config files. */
function repoDriverNames(cwd, into = scanRepoConfig(cwd)) {
  const ok = (n) => n && !/[=\0\r\n]/.test(n);
  return { filters: [...into.filters].filter(ok), merges: [...into.merges].filter(ok) };
}

function unsafeNameError() {
  return new Error('This repository\'s git config uses a setting name Akron can\'t make safe (contains "="); open it in a terminal instead.');
}

function driverArgs(cwd, repo = scanRepoConfig(cwd)) {
  if (repo.badDrivers) throw unsafeNameError();
  const { filters, merges } = repoDriverNames(cwd, repo);
  const out = [];
  for (const n of filters) for (const k of ['clean', 'smudge', 'process']) out.push('-c', `filter.${n}.${k}=`);
  for (const n of filters) out.push('-c', `filter.${n}.required=false`);
  for (const n of merges) out.push('-c', `merge.${n}.driver=`);
  return out;
}

// ---- the user's own (system and global) program settings ----
// A repository that sets credential.helper / core.sshCommand / gpg.program ... gets them replaced, but the user's own
// values from their system and global config are kept, so a fetch or push still uses osxkeychain, `gh auth
// git-credential` or their ssh wrapper. Read with `git config --system|--global` from the home folder (outside any
// repository). Hunt 65: these are two git starts that block the main thread, and every status refresh ran them again
// 5 s later. Now a value older than a minute is used once more and read anew in the background; only the first look, and
// a call that really uses these programs (the user's own push, pull, commit ...), waits for git.
const GLOBAL_KEYS_RE = '^(credential\\..*helper|core\\.(sshcommand|askpass|editor)|sequence\\.editor|gpg\\..*program)$';
const GLOBAL_TTL_MS = 60000;
const FRESH_TTL_MS = 5000;
const RUNS_PROGRAMS = new Set(['push', 'pull', 'fetch', 'clone', 'ls-remote', 'submodule', ...EDITOR_COMMANDS]);
const GLOBAL_SCOPES = ['--system', '--global']; // config order: a global value wins
const globalArgs = (scope) => ['config', scope, '--includes', '--get-regexp', GLOBAL_KEYS_RE];
const globalOpts = () => ({ cwd: os.homedir(), encoding: 'utf8', timeout: 4000, windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
let globalCache = null;

/** `git config --get-regexp` lines as [key, value]. */
function settingLines(out) {
  const list = [];
  for (const l of String(out || '').split(/\r?\n/)) {
    const i = l.search(/\s/);
    if (i > 0) list.push([l.slice(0, i), l.slice(i + 1)]);
  }
  return list;
}

function refreshUserSettings(entry) {
  if (entry.refreshing) return;
  entry.refreshing = true;
  const read = (scope) => new Promise((resolve, reject) => {
    // Exit code 1 only says that nothing matched; a git that hung or did not start says nothing about the settings.
    execFile('git', globalArgs(scope), globalOpts(), (err, stdout) => (err && typeof err.code !== 'number' ? reject(err) : resolve(settingLines(stdout))));
  });
  Promise.all(GLOBAL_SCOPES.map(read)).then((lists) => { entry.value = lists.flat(); }, () => {}).finally(() => { entry.at = Date.now(); entry.refreshing = false; });
}

function userProgramSettings(sub) {
  const envKey = [process.env.GIT_CONFIG_GLOBAL, process.env.GIT_CONFIG_SYSTEM, process.env.GIT_CONFIG_NOSYSTEM, process.env.HOME, process.env.XDG_CONFIG_HOME, process.env.USERPROFILE].join('|');
  if (globalCache && globalCache.envKey === envKey) {
    const age = Date.now() - globalCache.at;
    if (age < (RUNS_PROGRAMS.has(sub) ? FRESH_TTL_MS : GLOBAL_TTL_MS)) return globalCache.value;
    if (!RUNS_PROGRAMS.has(sub)) { refreshUserSettings(globalCache); return globalCache.value; }
  }
  const list = [];
  for (const scope of GLOBAL_SCOPES) {
    let out = '';
    try { out = execFileSync('git', globalArgs(scope), { ...globalOpts(), stdio: ['ignore', 'pipe', 'ignore'] }); } catch (e) { out = e && e.stdout ? String(e.stdout) : ''; }
    list.push(...settingLines(out));
  }
  globalCache = { envKey, at: Date.now(), value: list };
  return list;
}
function resetUserSettingsCache() { globalCache = null; }

const isCredHelperKey = (k) => /^credential\..*helper$/i.test(k);

/** `-c` settings that stop a program named by the repository's own config from running. `sub` is the git subcommand. */
function programArgs(cwd, sub, repo = scanRepoConfig(cwd)) {
  if (repo.badPrograms) throw unsafeNameError();
  const out = [];
  const user = repo.credential || repo.programs.size || repo.gitProxy ? userProgramSettings(sub) : [];
  if (repo.credential) {
    out.push('-c', 'credential.helper=');
    for (const [k, v] of user) if (isCredHelperKey(k) && v) out.push('-c', `${k}=${v}`);
  }
  for (const pk of PROGRAM_KEYS) {
    if (!repo.programs.has(pk.name)) continue;
    if (pk.editor && !EDITOR_COMMANDS.has(sub)) continue;
    let val = pk.safe;
    for (const [k, v] of user) if (k.toLowerCase() === pk.name && v) val = v;
    out.push('-c', `${pk.key}=${val}`);
  }
  for (const [k, v] of repo.subPrograms) out.push('-c', `${k}=${v}`);
  if (repo.gitProxy) out.push('-c', 'protocol.git.allow=never');
  return out;
}

// A folder the user approved something in may keep its filters (Git LFS) for the calls the user asked for by name.
function folderApproved(cwd) {
  try { return require('./project-trust').isFolderTrusted(cwd); } catch (_) { return false; }
}

/** `-C <dir>` in the caller's git options, resolved against cwd, else cwd. */
function effectiveCwd(list, cwd) {
  let dir = cwd || '';
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === '-C' && list[i + 1] != null) { dir = path.resolve(dir || process.cwd(), list[i + 1]); i++; continue; }
    if (a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace' || a === '--exec-path') { i++; continue; }
    if (!a.startsWith('-')) break;
  }
  return dir;
}

function configArgs({ hooks = false, cwd = '', keepFilters = false, sub = '' } = {}) {
  const list = hooks ? SAFE_GIT_SETTINGS : [...SAFE_GIT_SETTINGS, HOOKS_OFF];
  const out = [];
  for (const s of list) out.push('-c', s);
  const repo = cwd ? scanRepoConfig(cwd) : null; // the config files are read once per call
  // The repository's own filter and merge drivers never run, except for a call the user asked for (hooks: true)
  // in a folder they approved (then Git LFS keeps working for commit/pull/push/merge).
  if (cwd && !(keepFilters || (hooks && folderApproved(cwd)))) out.push(...driverArgs(cwd, repo));
  // Programs the repository's config names (credential helper, ssh command, gpg, editor) never run, whatever the folder's trust.
  if (cwd) out.push(...programArgs(cwd, sub, repo));
  return out;
}

// `-c core.fsmonitor=false -c diff.external= -c core.pager=cat -c core.hooksPath=<null device> ...`
const SAFE_GIT_CONFIG = configArgs();

const DIFFING = new Set(['diff', 'show', 'log', 'whatchanged', 'format-patch', 'stash', 'blame', 'range-diff', 'diff-tree', 'diff-index', 'diff-files']);
const NO_TEXTCONV_NEEDED = new Set(['format-patch', 'stash', 'blame', 'range-diff']);

// Index of the subcommand: skips git's own leading options (-C <dir>, -c k=v, --git-dir=..., --no-pager ...).
function subcommandIndex(args) {
  for (let i = 0; i < args.length; i++) {
    const a = String(args[i]);
    if (a === '-C' || a === '-c' || a === '--git-dir' || a === '--work-tree' || a === '--namespace' || a === '--exec-path') { i++; continue; }
    if (a.startsWith('-')) continue;
    return i;
  }
  return -1;
}

/**
 * Arguments for a git call in a project folder: the safe settings first, then the caller's arguments, with
 * --no-ext-diff and --no-textconv added right after diff / show / log (so a repository's diff driver or
 * textconv program never runs). The caller's list is not modified.
 */
function safeGitArgs(args, opts = {}) {
  const list = (Array.isArray(args) ? args : []).map(String);
  const i = subcommandIndex(list);
  const out = configArgs({ ...opts, cwd: effectiveCwd(list, opts.cwd || ''), sub: i >= 0 ? list[i] : '' });
  if (i < 0) return [...out, ...list];
  const sub = list[i];
  out.push(...list.slice(0, i + 1));
  if (DIFFING.has(sub) && !NO_TEXTCONV_NEEDED.has(sub)) {
    for (const f of ['--no-ext-diff', '--no-textconv']) if (!list.includes(f)) out.push(f);
  }
  out.push(...list.slice(i + 1));
  return out;
}

// Subcommands the user asks for by name: their own hooks (pre-commit, pre-push, post-merge) run. Everything else has them off.
const USER_HOOK_COMMANDS = new Set(['commit', 'push', 'pull', 'merge']);

/** safeGitArgs for a call made in `cwd`: hooks stay on only for commit / push / pull / merge. */
function gitArgsFor(args, cwd) {
  const list = (Array.isArray(args) ? args : []).map(String);
  const i = subcommandIndex(list);
  return safeGitArgs(list, { cwd, hooks: i >= 0 && USER_HOOK_COMMANDS.has(list[i]) });
}

module.exports = { gitArgsFor, USER_HOOK_COMMANDS, repoDriverNames, scanRepoConfig, parseConfigText, resetUserSettingsCache, findGitDirs, SAFE_GIT_CONFIG, SAFE_GIT_SETTINGS, safeGitArgs, configArgs, NULL_DEVICE };
