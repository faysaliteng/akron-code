'use strict';
const { exec, execFile, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

// Repo-aware git introspection — the "Claude Code" surface. Runs git commands in a
// given cwd and returns a structured snapshot: root, branch, status, ahead/behind,
// recent commits, and a short file tree. All failures degrade to `{ isRepo: false }`
// rather than throwing, so a non-repo directory is a clean no-op.

// argv-array runner, no shell, hardened through safeArgs (git-safe.js). Resolves null on failure.
function run(argv, cwd, timeoutMs = 8000) {
  return new Promise((resolve) => {
    let child;
    try {
      child = execFile('git', safeArgs(argv, cwd), { cwd, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
        resolve(err ? null : String(stdout || '').replace(/\r?\n+$/, ''));
      });
      if (child && child.stdin) child.stdin.on('error', () => {});
    } catch { resolve(null); }
  });
}

// Remote URLs reach the renderer: drop http(s) userinfo (user:token@ or token@) and scrub known secrets.
function scrubRemote(u) {
  let out = String(u || '').replace(/^(https?:\/\/)[^/?#\s]*@/i, '$1');
  try { const sc = require('./git-accounts').scrub; if (typeof sc === 'function') out = sc(out); } catch {}
  return out;
}

// ---- Async git runner for the IDE surface -------------------------------
// Every IDE git call goes through execFile (never execFileSync): a slow
// pre-commit hook or a huge repo must not freeze the Electron main process
// and every window with it. Each call has a timeout and a 16 MB buffer.
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const GIT_TIMEOUTS = {
  status: 20 * 1000,
  commit: 10 * 60 * 1000, // hooks (lint, tests) may run
  checkout: 60 * 1000,
  default: 30 * 1000,
};

// Every git call in a project folder runs with the repository's own fsmonitor, diff drivers, textconv and pager off
// (git-safe.js): a copied folder's .git/config could otherwise run a program on the first status refresh. Hooks
// stay on only for what the user asked for by name (commit, push, pull, merge).
const USER_HOOK_COMMANDS = new Set(['commit', 'push', 'pull', 'merge']);
const safeArgs = (args, cwd) => require('./git-safe').safeGitArgs(args, { hooks: USER_HOOK_COMMANDS.has(String((args || [])[0])), cwd })

function gitExec(args, opts = {}) { return require('./git-turns').inTurn(args, opts.cwd, (a) => gitOnce(a, opts)); }
function gitOnce(args, { cwd, timeout = GIT_TIMEOUTS.default, input } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = execFile('git', safeArgs(args, cwd), {
        cwd,
        encoding: 'utf8',
        windowsHide: true,
        timeout,
        maxBuffer: GIT_MAX_BUFFER,
      }, (err, stdout, stderr) => {
        if (err) {
          err.stdout = String(stdout || '');
          err.stderr = String(stderr || '');
          if (err.killed && !err.stderr) {
            err.message = `git ${args[0]} timed out after ${Math.round(timeout / 1000)}s`;
          }
          return reject(err);
        }
        resolve(String(stdout || ''));
      });
    } catch (e) {
      return reject(e);
    }
    try {
      if (child.stdin) {
        child.stdin.on('error', () => {});
        if (input != null) child.stdin.end(String(input));
        else child.stdin.end();
      }
    } catch (_) {}
  });
}

function gitErr(e) {
  return String((e && e.stderr) || (e && e.message) || e).trim();
}

// Resolve a symlinked path (macOS /var -> /private/var) so it compares with
// `git rev-parse --show-toplevel`, which always prints the real path.
// Native first: Git for Windows prints the final path (8.3 short names expanded, a `subst` drive resolved to its
// target), which only the native realpath matches; with the JS one every file there was "outside the repository".
function realish(p) {
  const rp = (x) => { try { return (fs.realpathSync.native || fs.realpathSync)(x); } catch (_) { return fs.realpathSync(x); } };
  try { return rp(p); } catch (_) {}
  try { return path.join(rp(path.dirname(p)), path.basename(p)); } catch (_) {}
  return p;
}

function relInside(root, abs) {
  const r = path.relative(root, abs);
  if (!r || r.startsWith('..') || path.isAbsolute(r)) return null;
  return r.split(path.sep).join('/');
}

function parsePorcelainZ(raw) {
  const out = [];
  const tokens = raw ? String(raw).split('\0').filter(Boolean) : [];
  for (let i = 0; i < tokens.length; i++) {
    const entry = tokens[i];
    if (entry.length < 4) continue;
    const xy = entry.slice(0, 2);
    let rel = entry.slice(3);
    const dest = rel;
    let orig = '';
    // With -z a rename/copy is "XY new\0old\0": `dest` is the new path, `orig` the old one. `rel` keeps its
    // long-standing meaning (the old path for a rename); checkpoints back up both ends.
    if ((xy[0] === 'R' || xy[0] === 'C' || xy[1] === 'R' || xy[1] === 'C') && tokens[i + 1]) { rel = tokens[i + 1]; orig = rel; i++; }
    out.push({ xy, rel, dest, orig });
  }
  return out;
}

/**
 * `git status --porcelain=v2 --branch -z` -> { entries (the shape parsePorcelainZ gives), branch, ahead, behind }.
 * v2 writes "." where v1 writes " "; a rename's old path is the next NUL field; "u" records are unmerged files.
 */
function parseStatusV2(raw) {
  const st = { entries: [], branch: '', ahead: 0, behind: 0 };
  const tokens = String(raw || '').split('\0');
  let oid = '';
  let unmerged = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.startsWith('# ')) {
      const [, key, val] = /^# (\S+) (.*)$/.exec(t) || [];
      if (key === 'branch.oid') oid = val;
      else if (key === 'branch.head') st.branch = val;
      else if (key === 'branch.ab') { const m = /^\+(\d+) -(\d+)$/.exec(val); if (m) { st.ahead = Number(m[1]); st.behind = Number(m[2]); } } // "+? -?": not counted
    } else if (t.startsWith('? ')) st.entries.push({ xy: '??', rel: t.slice(2), dest: t.slice(2), orig: '' });
    else {
      const m = /^(?:1(?: \S+){7}|2(?: \S+){8}|u(?: \S+){9}) ([\s\S]+)$/.exec(t);
      if (!m) continue;
      const orig = t[0] === '2' ? tokens[++i] || '' : '';
      if (t[0] === 'u') unmerged = true;
      st.entries.push({ xy: t.slice(2, 4).replace(/\./g, ' '), rel: orig || m[1], dest: m[1], orig });
    }
  }
  // v2 lists unmerged files after the others; the list stays in path order, untracked files last.
  const last = (e) => (e.xy === '??' ? 1 : 0);
  if (unmerged) st.entries.sort((a, b) => last(a) - last(b) || (a.dest < b.dest ? -1 : 1));
  if (st.branch === '(detached)' && /^[0-9a-f]{7}/.test(oid)) st.branch = `(detached at ${oid.slice(0, 7)})`;
  return st;
}

async function pathStatus(root, rel, extra = []) {
  try {
    const raw = await gitExec(['--literal-pathspecs', 'status', '--porcelain=v1', '-z', ...extra, '--', rel], { cwd: root, timeout: GIT_TIMEOUTS.status });
    return parsePorcelainZ(raw);
  } catch (_) {
    return [];
  }
}

/**
 * Turn a caller path into a repo-root-relative, forward-slash path.
 * Accepts absolute paths, repo-root-relative paths, and paths relative to the
 * caller's `cwd` (the renderer's workspace folder may be a subfolder of the
 * repo). When `cwd` is a subfolder, the cwd-relative reading wins if git sees
 * a change there or it exists on disk; otherwise the root-relative reading is
 * used. Returns null for paths outside the repository.
 */
async function resolveRepoPath(root, cwd, p) {
  const raw = String(p == null ? '' : p).trim();
  if (!raw) return null;
  if (path.isAbsolute(raw)) return relInside(root, realish(path.resolve(raw)));
  const base = cwd ? realish(path.resolve(cwd)) : root;
  const cands = [];
  if (base !== root) cands.push(relInside(root, path.resolve(base, raw)));
  cands.push(relInside(root, path.resolve(root, raw)));
  const valid = [...new Set(cands.filter(Boolean))];
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  for (const c of valid) if ((await pathStatus(root, c)).length) return c;
  for (const c of valid) if (fs.existsSync(path.join(root, c))) return c;
  return valid[valid.length - 1];
}

// Move a path to the OS trash (recoverable). Electron is required lazily so
// this module still loads under plain Node (tests, headless remote host); the
// permanent-delete fallback only runs where Electron's shell is unavailable.
async function moveToTrash(abs) {
  let shell = null;
  try {
    const electron = require('electron');
    if (electron && typeof electron === 'object' && electron.shell) shell = electron.shell;
  } catch (_) {}
  if (shell && typeof shell.trashItem === 'function') {
    await shell.trashItem(abs);
    return { trashed: true };
  }
  fs.rmSync(abs, { recursive: true, force: true });
  return { trashed: false };
}

// Locate the repo root via `git rev-parse --show-toplevel`.
async function findRoot(cwd) {
  const root = await run(['rev-parse', '--show-toplevel'], cwd);
  return root || null;
}

async function gitInfo(cwd) {
  cwd = cwd || process.cwd();
  const root = await findRoot(cwd);
  if (!root) return { isRepo: false, cwd };

  // Hunt 53: `rev-parse --abbrev-ref HEAD` prints "HEAD" when detached (so the old "(detached)" fallback never
  // ran) and fails on a repository with no commits (which then showed "(detached)"). symbolic-ref names the
  // branch, unborn or not; when it fails HEAD is detached and the short sha says where.
  const [symBranch, headSha, status, log, remote, aheadBehind] = await Promise.all([
    run(['symbolic-ref', '-q', '--short', 'HEAD'], root),
    run(['rev-parse', '--short', 'HEAD'], root),
    run(['status', '--porcelain=v1'], root),
    run(['log', '--oneline', '-8', '--decorate'], root),
    run(['remote', 'get-url', 'origin'], root),
    run(['rev-list', '--left-right', '--count', '@{u}...HEAD'], root),
  ]);

  // Parse porcelain status into counts.
  const lines = (status || '').split('\n').filter(Boolean);
  let modified = 0, added = 0, deleted = 0, untracked = 0;
  for (const ln of lines) {
    const xy = ln.slice(0, 2);
    const x = xy[0], y = xy[1];
    if (x === '?' && y === '?') untracked++;
    else {
      if (x === 'M' || x === 'A' || x === 'D' || x === 'R') { if (x === 'A') added++; else if (x === 'D') deleted++; else modified++; }
      if (y === 'M' || y === 'A' || y === 'D' || y === 'R') { if (y === 'A') added++; else if (y === 'D') deleted++; else modified++; }
    }
  }

  // Parse ahead/behind ("<behind>\t<ahead>").
  let behind = 0, ahead = 0;
  const ab = (aheadBehind || '').trim();
  if (ab && ab.includes('\t')) {
    const [b, a] = ab.split('\t').map((n) => parseInt(n, 10) || 0);
    behind = b; ahead = a;
  }

  const commits = (log || '').split('\n').filter(Boolean).map((l) => {
    const m = /^(\S+)\s+(.*)$/.exec(l);
    return m ? { hash: m[1], message: m[2] } : { hash: '', message: l };
  });

  const detached = !symBranch;
  const unborn = !!symBranch && !headSha;
  const branch = symBranch || (headSha ? `(detached at ${headSha})` : '(detached)');

  return {
    isRepo: true,
    cwd,
    root,
    branch,
    detached,
    unborn,
    remote: scrubRemote(remote),
    statusLines: lines.slice(0, 200),
    counts: { modified, added, deleted, untracked },
    behind,
    ahead,
    commits,
  };
}

// Minimal unified diff (old → new) for the Code-mode diff viewer.
function unifiedDiff(oldText, newText, label = 'file', context = 3) {
  const a = String(oldText || '').split('\n');
  const b = String(newText || '').split('\n');
  if (oldText === newText) return null;

  // Simple LCS-based line diff (O(n*m) — fine for typical edit hunks).
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const ops = []; // {type:'='|'-'|'+', text}
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) { ops.push({ type: '=', text: a[i] }); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) { ops.push({ type: '-', text: a[i] }); i++; }
    else { ops.push({ type: '+', text: b[j] }); j++; }
  }
  while (i < n) { ops.push({ type: '-', text: a[i++] }); }
  while (j < m) { ops.push({ type: '+', text: b[j++] }); }

  // Build hunks with context.
  const out = [];
  let lineNo = 0;
  const equalRuns = [];
  let cur = { type: '=', items: [] };
  const push = (op) => {
    if (cur.type === op.type) cur.items.push(op.text);
    else { if (cur.items.length) equalRuns.push(cur); cur = { type: op.type, items: [op.text] }; }
  };
  for (const op of ops) push(op);
  if (cur.items.length) equalRuns.push(cur);

  // Mark change indices.
  const changeIdx = new Set();
  let idx = 0;
  for (const op of ops) { if (op.type !== '=') changeIdx.add(idx); idx++; }

  const rendered = [];
  for (let k = 0; k < ops.length; k++) {
    const op = ops[k];
    const inChange = changeIdx.has(k);
    // include '=' lines only if within context of a change
    let include = op.type !== '=';
    if (op.type === '=' && !include) {
      for (let d = 1; d <= context; d++) {
        if (changeIdx.has(k - d) || changeIdx.has(k + d)) { include = true; break; }
      }
    }
    if (include) {
      if (op.type === '=' && rendered.length && rendered[rendered.length - 1].type === 'context') {
        rendered.push({ type: 'context', text: ' ' + op.text });
      } else if (op.type === '=') {
        rendered.push({ type: 'context', text: ' ' + op.text });
      } else {
        rendered.push({ type: op.type === '-' ? 'del' : 'add', text: (op.type === '-' ? '-' : '+') + op.text });
      }
    }
  }

  return {
    label,
    hunks: rendered.length ? rendered : [{ type: 'context', text: '(no textual change)' }],
    added: ops.filter((o) => o.type === '+').length,
    removed: ops.filter((o) => o.type === '-').length,
  };
}

function parseGitDiffOutput(diffText, root) {
  const files = [];
  if (!diffText) return files;
  const rawLines = String(diffText).split('\n');
  let cur = null;
  let oldLn = 1;
  let newLn = 1;
  let inHunk = false;

  const flush = () => {
    if (cur) {
      files.push(cur);
      cur = null;
    }
    inHunk = false;
  };

  for (let i = 0; i < rawLines.length; i++) {
    const line = rawLines[i];
    if (line.startsWith('diff --git ')) {
      flush();
      const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(line);
      const rel = m ? m[2] : line.slice(11).trim();
      cur = {
        path: path.join(root, rel),
        relPath: rel,
        status: 'modified',
        added: 0,
        removed: 0,
        lines: [],
        binary: false,
      };
      continue;
    }
    if (!cur) continue;
    if (!inHunk) {
      if (line.startsWith('new file mode')) { cur.status = 'added'; continue; }
      if (line.startsWith('deleted file mode')) { cur.status = 'deleted'; continue; }
      if (line.startsWith('rename to ')) {
        const rel = line.slice(10).trim();
        cur.relPath = rel;
        cur.path = path.join(root, rel);
        continue;
      }
      if (line.startsWith('Binary files ')) { cur.binary = true; continue; }
      if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ') || line.startsWith('similarity ') || line.startsWith('rename from ')) continue;
    }
    const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hm) {
      oldLn = parseInt(hm[1], 10) || 1;
      newLn = parseInt(hm[2], 10) || 1;
      inHunk = true;
      continue;
    }
    if (!inHunk || cur.binary) continue;
    if (line === '\\ No newline at end of file') continue;
    const ch = line[0];
    const body = line.slice(1);
    if (ch === '+') {
      cur.lines.push({ type: 'add', oldLine: null, newLine: newLn++, text: body });
      cur.added++;
    } else if (ch === '-') {
      cur.lines.push({ type: 'del', oldLine: oldLn++, newLine: null, text: body });
      cur.removed++;
    } else if (ch === ' ') {
      cur.lines.push({ type: 'ctx', oldLine: oldLn++, newLine: newLn++, text: body });
    }
  }
  flush();
  return files.filter((f) => !f.binary && (f.added > 0 || f.removed > 0 || f.lines.length > 0));
}

// Hunt 53: both gitChangedPaths twins read `-z` status through parsePorcelainZ. They used to test only the index
// column for R/C, so a rename in the worktree column left its old-path token unconsumed and read as a record
// (`slice(3)` of a path: a bogus "changed" file). A rename lists the new path and the old one (now gone).
function changedFromPorcelainZ(root, raw) {
  const changed = [];
  for (const { dest, orig } of parsePorcelainZ(raw)) {
    changed.push(path.join(root, dest));
    if (orig && orig !== dest) changed.push(path.join(root, orig));
  }
  return changed;
}

// Item 96 F3: every path git sees as changed (tracked or untracked, any size or kind), so Review never shows a
// file git calls unchanged from the tools' guess (an edit and its undo cancel out). Null outside a repository.
function gitChangedPaths(cwd) {
  let root = '';
  try {
    root = String(execFileSync('git', safeArgs(['rev-parse', '--show-toplevel'], cwd || process.cwd()), { cwd: cwd || process.cwd(), encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }) || '').trim();
  } catch {
    return null;
  }
  if (!root) return null;
  try {
    const raw = String(execFileSync('git', safeArgs(['status', '--porcelain', '-z', '--untracked-files=all'], root), { cwd: root, encoding: 'utf8', timeout: 6000, maxBuffer: 8 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] }));
    return { root, changed: changedFromPorcelainZ(root, raw) };
  } catch {
    return null;
  }
}

// Structured working-tree diff (modified + untracked files) with full context
// so CodeReviewPane can collapse/expand unchanged regions and search inside them.
function gitDiffFiles(cwd) {
  cwd = cwd || process.cwd();
  let root = '';
  try {
    root = String(execFileSync('git', safeArgs(['rev-parse', '--show-toplevel'], cwd), { cwd, encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] }) || '').trim();
  } catch {
    return [];
  }
  if (!root) return [];

  let diffOut = '';
  try {
    diffOut = execFileSync('git', safeArgs(['-c', 'core.quotepath=false', 'diff', 'HEAD', '--no-color', '--unified=99999'], root), {
      cwd: root,
      encoding: 'utf8',
      timeout: 6000,
      maxBuffer: 8 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
  } catch {
    try {
      diffOut = execFileSync('git', safeArgs(['-c', 'core.quotepath=false', 'diff', '--cached', '--no-color', '--unified=99999'], root), {
        cwd: root,
        encoding: 'utf8',
        timeout: 6000,
        maxBuffer: 8 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'ignore'],
      });
    } catch {
      diffOut = '';
    }
  }

  const files = parseGitDiffOutput(diffOut, root);
  const seen = new Set(files.map((f) => f.relPath));

  // Include untracked non-binary text files up to a safe cap.
  try {
    const untracked = execFileSync('git', safeArgs(['-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard'], root), {
      cwd: root,
      encoding: 'utf8',
      timeout: 4000,
      maxBuffer: 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const rels = String(untracked || '').split('\n').filter(Boolean).slice(0, 30);
    for (const rel of rels) {
      if (seen.has(rel)) continue;
      if (/^(?:node_modules|dist|release|\.git)\//.test(rel)) continue;
      const full = path.join(root, rel);
      try {
        const st = fs.statSync(full);
        if (!st.isFile() || st.size > 200 * 1024) continue;
        const buf = fs.readFileSync(full);
        const probe = buf.subarray(0, Math.min(buf.length, 4096));
        if (probe.includes(0)) continue; // binary
        const txt = buf.toString('utf8'); // item 96: an empty file has no lines, and a final newline does not start one
        const textLines = txt ? txt.split('\n') : [];
        if (txt.endsWith('\n')) textLines.pop();
        files.push({
          path: full,
          relPath: rel,
          status: 'added',
          added: textLines.length,
          removed: 0,
          lines: textLines.map((txt, idx) => ({ type: 'add', oldLine: null, newLine: idx + 1, text: txt })),
        });
      } catch (_) {}
    }
  } catch (_) {}

  return files;
}

// ---- Async Review diffs (item 70) ---------------------------------------
// The Review pane asks for these on every change of the turn's tool list. The
// sync versions above ran up to five git processes back to back on the main
// thread (each up to 4-6 s); on Windows, where every process start is slow and
// Defender scans each one, that froze every window. These run off the main
// thread, and calls for the same folder that overlap share one run.
function gitOut(args, { cwd, timeout = 6000, maxBuffer = 8 * 1024 * 1024 } = {}) {
  return new Promise((resolve, reject) => {
    try {
      execFile('git', safeArgs(args, cwd), { cwd, encoding: 'utf8', timeout, maxBuffer, windowsHide: true }, (err, stdout) => {
        if (err) reject(err); else resolve(String(stdout || ''));
      });
    } catch (e) { reject(e); }
  });
}

async function gitChangedPathsAsync(cwd, { exec = gitOut } = {}) {
  let root = '';
  try { root = String(await exec(['rev-parse', '--show-toplevel'], { cwd: cwd || process.cwd(), timeout: 4000 }) || '').trim(); } catch { return null; }
  if (!root) return null;
  try {
    const raw = String(await exec(['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: root, timeout: 6000 }));
    return { root, changed: changedFromPorcelainZ(root, raw) };
  } catch { return null; }
}

async function gitDiffFilesAsync(cwd, { exec = gitOut, fsp = fs.promises } = {}) {
  cwd = cwd || process.cwd();
  let root = '';
  try { root = String(await exec(['rev-parse', '--show-toplevel'], { cwd, timeout: 4000 }) || '').trim(); } catch { return []; }
  if (!root) return [];
  let diffOut = '';
  try {
    diffOut = await exec(['-c', 'core.quotepath=false', 'diff', 'HEAD', '--no-color', '--unified=99999'], { cwd: root, timeout: 6000 });
  } catch {
    try { diffOut = await exec(['-c', 'core.quotepath=false', 'diff', '--cached', '--no-color', '--unified=99999'], { cwd: root, timeout: 6000 }); } catch { diffOut = ''; }
  }
  const files = parseGitDiffOutput(diffOut, root);
  const seen = new Set(files.map((f) => f.relPath));
  try {
    const untracked = await exec(['-c', 'core.quotepath=false', 'ls-files', '--others', '--exclude-standard'], { cwd: root, timeout: 4000, maxBuffer: 1024 * 1024 });
    const rels = String(untracked || '').split(/\r?\n/).filter(Boolean).slice(0, 30);
    for (const rel of rels) {
      if (seen.has(rel)) continue;
      if (/^(?:node_modules|dist|release|\.git)\//.test(rel)) continue;
      const full = path.join(root, rel);
      try {
        const st = await fsp.stat(full);
        if (!st.isFile() || st.size > 200 * 1024) continue;
        const buf = await fsp.readFile(full);
        const probe = buf.subarray(0, Math.min(buf.length, 4096));
        if (probe.includes(0)) continue;
        const txt = buf.toString('utf8');
        const textLines = txt ? txt.split('\n') : [];
        if (txt.endsWith('\n')) textLines.pop();
        files.push({
          path: full,
          relPath: rel,
          status: 'added',
          added: textLines.length,
          removed: 0,
          lines: textLines.map((t, idx) => ({ type: 'add', oldLine: null, newLine: idx + 1, text: t })),
        });
      } catch (_) {}
    }
  } catch (_) {}
  return files;
}

// One run per folder at a time: the Review pane can ask several times while a turn adds tools.
const _reviewInflight = new Map();
function reviewDiffs(cwd, opts = {}) {
  const key = path.resolve(String(cwd || process.cwd()));
  if (_reviewInflight.has(key)) return _reviewInflight.get(key);
  const p = (async () => {
    const [files, repo] = await Promise.all([gitDiffFilesAsync(key, opts), gitChangedPathsAsync(key, opts)]);
    return repo ? { files, repo } : files;
  })().finally(() => { _reviewInflight.delete(key); });
  _reviewInflight.set(key, p);
  return p;
}

// Git Worktrees (OpenCode-style parallel branch isolation).
async function listWorktrees(cwd) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { isRepo: false, root: null, worktrees: [] };
  const raw = await run(['worktree', 'list', '--porcelain'], root);
  if (!raw) return { isRepo: true, root, worktrees: [{ path: root, branch: await run(['rev-parse', '--abbrev-ref', 'HEAD'], root) || '', main: true }] };
  const blocks = raw.split(/\r?\n\r?\n/).filter(Boolean);
  const worktrees = [];
  for (let i = 0; i < blocks.length; i++) {
    const lines = blocks[i].split(/\r?\n/).filter(Boolean);
    const entry = { path: '', head: '', branch: '', bare: false, detached: false, main: i === 0 };
    for (const ln of lines) {
      if (ln.startsWith('worktree ')) entry.path = ln.slice(9).trim();
      else if (ln.startsWith('HEAD ')) entry.head = ln.slice(5).trim().slice(0, 8);
      else if (ln.startsWith('branch ')) entry.branch = ln.slice(7).trim().replace(/^refs\/heads\//, '');
      else if (ln === 'bare') entry.bare = true;
      else if (ln === 'detached') entry.detached = true;
    }
    if (entry.path) worktrees.push(entry);
  }
  return { isRepo: true, root, worktrees };
}

// Cursor's .cursor/worktrees.json (plan item 29): "setup-worktree-unix" / "-windows" win over
// "setup-worktree"; each is a command, a list of commands, or a script file in .cursor/ or the repo.
function cursorSetupCommands(parsed, cursorDir, rootDir, platform = process.platform) {
  const key = platform === 'win32' ? 'setup-worktree-windows' : 'setup-worktree-unix';
  const v = parsed[key] != null ? parsed[key] : parsed['setup-worktree'];
  const list = Array.isArray(v) ? v : (v != null ? [v] : []);
  return list.map((c) => String(c || '').trim()).filter(Boolean).map((c) => {
    if (/\s/.test(c)) return c;
    for (const base of [cursorDir, rootDir]) {
      const f = path.resolve(base, c);
      try { if (fs.statSync(f).isFile()) return platform === 'win32' ? `"${f}"` : `sh "${f}"`; } catch (_) {}
    }
    return c;
  });
}

function readWorktreeHookConfig(rootDir, { platform = process.platform } = {}) {
  const candidates = [
    path.join(rootDir, '.akron', 'worktree.json'),
    path.join(rootDir, '.superset', 'config.json'),
    path.join(rootDir, '.cursor', 'worktrees.json'),
  ];
  for (const p of candidates) {
    try {
      if (!fs.existsSync(p)) continue;
      const parsed = JSON.parse(fs.readFileSync(p, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        if (path.basename(p) === 'worktrees.json') {
          return { path: p, setup: cursorSetupCommands(parsed, path.dirname(p), rootDir, platform), teardown: [], cursor: true };
        }
        const setup = Array.isArray(parsed.setup) ? parsed.setup.map(String).filter(Boolean) : [];
        const teardown = Array.isArray(parsed.teardown) ? parsed.teardown.map(String).filter(Boolean) : [];
        return { path: p, setup, teardown };
      }
    } catch (_) {}
  }
  return null;
}

async function runWorktreeHooks(phase, wtDir, rootDir) {
  const cfg = readWorktreeHookConfig(rootDir);
  if (!cfg) return { ran: [], source: '' };
  const cmds = phase === 'teardown' ? cfg.teardown : cfg.setup;
  if (!cmds.length) return { ran: [], source: cfg.path };
  // The repo's own scripts run commands here: they need "Allow for this folder" (project-trust kind 'worktree').
  let allowed = false;
  try { allowed = require('./project-trust').areWorktreeScriptsApproved(rootDir); } catch (_) {}
  if (!allowed) return { ran: [], source: cfg.path, skipped: true, note: 'worktree setup scripts skipped: not allowed for this folder' };
  const sh = process.platform === 'win32' ? true : require('./paths').defaultPosixShell();
  const hookEnv = {
    ...require('./mcp-env').minimalEnv(process.env), // never Akron's API keys or tokens
    AKRON_ROOT_PATH: rootDir,
    AKRON_WORKSPACE_PATH: wtDir,
    SUPERSET_ROOT_PATH: rootDir,
    SUPERSET_WORKSPACE_PATH: wtDir,
    ROOT_WORKTREE_PATH: rootDir, // Cursor's name for the main checkout
  };
  const ran = [];
  for (const cmd of cmds) {
    const out = await new Promise((resolve) => {
      exec(cmd, { cwd: wtDir, timeout: 60000, maxBuffer: 2 * 1024 * 1024, shell: sh, env: hookEnv, windowsHide: true }, (err, stdout, stderr) => {
        resolve({
          cmd,
          ok: !err,
          output: String(stdout || stderr || (err ? err.message : '')).trim().slice(0, 600),
        });
      });
    });
    ran.push(out);
    if (!out.ok) break;
  }
  return { ran, source: cfg.path };
}

async function addWorktree(cwd, branch, targetDir, opts = {}) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, error: 'Not inside a git repository.' };
  const safeBranch = String(branch || '').trim().replace(/[^\w./-]+/g, '-');
  if (!safeBranch) return { ok: false, error: 'Branch name is required.' };
  const dest = targetDir && String(targetDir).trim()
    ? path.resolve(root, String(targetDir).trim())
    : path.join(path.dirname(root), `${path.basename(root)}-${safeBranch.replace(/[\\/]+/g, '-')}`);
  const finishAdd = async () => {
    const hooks = opts && opts.skipScripts ? { ran: [], source: '' } : await runWorktreeHooks('setup', dest, root);
    return { ok: true, path: dest, branch: safeBranch, hooks, ...(await listWorktrees(root)) };
  };
  if (opts && opts.resetExisting) {
    // A worktree for a scheduled task must start from the intended code, not from whatever an earlier (pruned)
    // worktree of the same branch left behind.
    const rev = async (ref) => { try { return String(await gitExec(['rev-parse', '--verify', '--quiet', ref + '^{commit}'], { cwd: root, timeout: GIT_TIMEOUTS.default })).trim(); } catch (_) { return ''; } };
    let start = opts.startPoint ? await rev(String(opts.startPoint)) : '';
    if (!start) start = await rev('HEAD');
    if (!start) return { ok: false, error: 'Cannot resolve the commit to start the worktree from.' };
    const existing = await rev('refs/heads/' + safeBranch);
    if (existing) {
      const wl = await listWorktrees(root);
      if ((wl.worktrees || []).some((w) => w.branch === safeBranch)) return { ok: false, error: `Branch ${safeBranch} is already checked out in another worktree.` };
      if (existing !== start) {
        let behind = false; // every commit of the old branch is already in the source: safe to move it
        try { await gitExec(['merge-base', '--is-ancestor', existing, start], { cwd: root, timeout: GIT_TIMEOUTS.default }); behind = true; } catch (_) {}
        if (!behind) return { ok: false, diverged: true, error: `Branch ${safeBranch} has commits that are not in the source; left untouched.` };
        try { await gitExec(['branch', '-f', safeBranch, start], { cwd: root, timeout: GIT_TIMEOUTS.default }); } catch (e) { return { ok: false, error: String((e && e.stderr) || (e && e.message) || e) }; }
      }
      try {
        await gitExec(['worktree', 'add', dest, safeBranch], { cwd: root, timeout: GIT_TIMEOUTS.checkout });
        return await finishAdd();
      } catch (e) { return { ok: false, error: String((e && e.stderr) || (e && e.message) || e) }; }
    }
    try {
      await gitExec(['worktree', 'add', '-b', safeBranch, dest, start], { cwd: root, timeout: GIT_TIMEOUTS.checkout });
      return await finishAdd();
    } catch (e) { return { ok: false, error: String((e && e.stderr) || (e && e.message) || e) }; }
  }
  try {
    await gitExec(['worktree', 'add', '-b', safeBranch, dest], { cwd: root, timeout: GIT_TIMEOUTS.checkout });
    return await finishAdd();
  } catch (e) {
    // Branch might already exist — try attaching existing branch without -b
    try {
      await gitExec(['worktree', 'add', dest, safeBranch], { cwd: root, timeout: GIT_TIMEOUTS.checkout });
      return await finishAdd();
    } catch (e2) {
      return { ok: false, error: String((e2 && e2.stderr) || (e && e.stderr) || (e2 && e2.message) || e) };
    }
  }
}

async function removeWorktree(cwd, targetDir, opts = {}) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, error: 'Not inside a git repository.' };
  if (!targetDir) return { ok: false, error: 'Worktree path required.' };
  try {
    // Hunt 53: one resolution for hooks and git. A relative path was resolved against process.cwd() for the
    // teardown hooks but against the repository root by git (its cwd), so the two could name different folders.
    const absTarget = path.resolve(root, String(targetDir));
    const hooks = (!opts || !opts.skipScripts) && fs.existsSync(absTarget)
      ? await runWorktreeHooks('teardown', absTarget, root)
      : { ran: [], source: '' };
    await gitExec(['worktree', 'remove', '--force', absTarget], { cwd: root, timeout: GIT_TIMEOUTS.checkout });
    return { ok: true, hooks, ...(await listWorktrees(root)) };
  } catch (e) {
    return { ok: false, error: String((e && e.stderr) || (e && e.message) || e) };
  }
}

async function gitStatusDetailed(cwd) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { isRepo: false, root: null, branch: '', ahead: 0, behind: 0, staged: [], unstaged: [], untracked: [] };
  // Hunt 65: one git process gives the files, the branch and ahead/behind. It was a status plus the whole of gitInfo:
  // nine starts per refresh, six in one tick, and on Windows each start blocks the main thread.
  let info;
  try {
    info = parseStatusV2(await gitExec(['status', '--porcelain=v2', '--branch', '-z'], { cwd: root, timeout: GIT_TIMEOUTS.status }));
  } catch (e) {
    // A git from before 2.11 does not know v2; a status that timed out still shows the branch.
    let raw = '';
    if (!(e && e.killed)) { try { raw = await gitExec(['status', '--porcelain=v1', '-z'], { cwd: root, timeout: GIT_TIMEOUTS.status }); } catch (_) {} }
    info = { ...(await gitInfo(root)), entries: parsePorcelainZ(raw) };
  }
  const staged = [];
  const unstaged = [];
  const untracked = [];
  // Hunt 53: a rename is listed under its NEW path (`dest`); `rel` is the old name, which no longer exists, so
  // Source Control showed a ghost file and unstage reset the old path, leaving the new one staged as an add.
  // The old path travels as `from` so the UI can say "old -> new".
  for (const { xy, dest: relPath, orig } of info.entries) {
    const x = xy[0];
    const y = xy[1];
    const full = path.join(root, relPath);
    const from = orig && orig !== relPath ? orig : undefined;
    if (x === '?' && y === '?') {
      untracked.push({ relPath, path: full, status: 'U' });
      continue;
    }
    if (x !== ' ') staged.push(from ? { relPath, path: full, status: x, from } : { relPath, path: full, status: x });
    if (y !== ' ') unstaged.push(from ? { relPath, path: full, status: y, from } : { relPath, path: full, status: y });
  }
  return {
    isRepo: true,
    root,
    branch: info.branch || 'HEAD',
    ahead: info.ahead || 0,
    behind: info.behind || 0,
    staged,
    unstaged,
    untracked,
  };
}

async function stageFiles(cwd, relPaths) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, error: 'Not a git repository' };
  const files = Array.isArray(relPaths) && relPaths.length ? relPaths.map(String) : ['.'];
  try {
    await gitExec(files.length === 1 && files[0] === '.' ? ['add', '--', '.'] : ['--literal-pathspecs', 'add', '--', ...files], { cwd: root }); // literal: `app/[id]/page.tsx` is a name, not a pattern (hunt, 12 Dec 2026)
    return { ok: true, status: await gitStatusDetailed(root) };
  } catch (e) {
    return { ok: false, error: gitErr(e) };
  }
}

async function unstageFiles(cwd, relPaths) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, error: 'Not a git repository' };
  let files = Array.isArray(relPaths) && relPaths.length ? relPaths.map(String) : ['.'];
  // Hunt 53: a staged rename is listed under its new path; resetting that path alone leaves the old one staged
  // as a delete. Reset both ends so the rename is unstaged as a whole.
  if (!(files.length === 1 && files[0] === '.')) {
    try {
      const raw = await gitExec(['status', '--porcelain=v1', '-z'], { cwd: root, timeout: GIT_TIMEOUTS.status });
      const extra = [];
      for (const { xy, dest, orig } of parsePorcelainZ(raw)) {
        if ((xy[0] === 'R' || xy[0] === 'C') && orig && orig !== dest && files.includes(dest) && !files.includes(orig)) extra.push(orig);
      }
      if (extra.length) files = [...files, ...extra];
    } catch (_) {}
  }
  try {
    await gitExec(['--literal-pathspecs', 'reset', 'HEAD', '--', ...files], { cwd: root });
    return { ok: true, status: await gitStatusDetailed(root) };
  } catch (e) {
    try {
      await gitExec(['--literal-pathspecs', 'rm', '-r', '--cached', '--', ...files], { cwd: root });
      return { ok: true, status: await gitStatusDetailed(root) };
    } catch (e2) {
      return { ok: false, error: gitErr(e2 && e2.stderr ? e2 : e) };
    }
  }
}

// Rewrite the file paths in a patch's headers to repo-root-relative ones.
// The renderer builds patches from the editor tab's workspace-relative path,
// which is wrong when the workspace is a subfolder of the repo; absolute
// paths are accepted too. `/dev/null` is left alone.
async function normalizePatchPaths(root, cwd, patchText) {
  const lines = String(patchText || '').split('\n');
  const map = new Map();
  const fix = async (p) => {
    if (!p || p === '/dev/null') return p;
    if (map.has(p)) return map.get(p);
    const r = (await resolveRepoPath(root, cwd, p)) || p;
    map.set(p, r);
    return r;
  };
  for (let i = 0; i < lines.length; i++) {
    const m = /^(---|\+\+\+) (?:([ab])\/)?([^\t\r]+)(.*)$/.exec(lines[i]);
    if (!m) continue;
    const [, marker, prefix, p, rest] = m;
    if (p === '/dev/null') continue;
    if (!prefix && !path.isAbsolute(p)) continue;
    const fixed = await fix(p);
    lines[i] = `${marker} ${marker === '---' ? 'a' : 'b'}/${fixed}${rest}`;
  }
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('diff --git ')) continue;
    let ln = lines[i];
    for (const [from, to] of map) {
      if (from === to) continue;
      ln = ln.split(` a/${from}`).join(` a/${to}`).split(` b/${from}`).join(` b/${to}`);
      if (path.isAbsolute(from)) ln = ln.split(` ${from}`).join(` a/${to}`);
    }
    lines[i] = ln;
  }
  return lines.join('\n');
}

async function stagePatch(cwd, patchText, reverse = false) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, error: 'Not a git repository' };
  if (!String(patchText || '').trim()) return { ok: false, error: 'Empty patch' };
  try {
    let patch = await normalizePatchPaths(root, cwd || root, patchText);
    if (!patch.endsWith('\n')) patch += '\n';
    // --unidiff-zero: editor hunks are built with zero context lines, which
    // plain `git apply` rejects ("patch with only garbage" / corrupt patch).
    const args = ['apply', '--cached', '--unidiff-zero', '--whitespace=nowarn'];
    if (reverse) args.push('--reverse');
    args.push('-');
    await gitExec(args, { cwd: root, input: patch });
    return { ok: true, status: await gitStatusDetailed(root) };
  } catch (e) {
    return { ok: false, error: gitErr(e) || 'git apply failed' };
  }
}

/**
 * Discard working-tree changes. Tracked paths are restored with
 * `git checkout --`. A path is only removed when git itself reports it as
 * untracked (`??`), and removal goes to the OS trash. Ignored files are never
 * touched: an untracked folder that contains ignored files has only its
 * untracked files trashed. Paths may be absolute, repo-root-relative, or
 * relative to `cwd`.
 */
async function discardFiles(cwd, relPaths) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, error: 'Not a git repository' };
  const files = Array.isArray(relPaths) ? relPaths.map(String).filter(Boolean) : [];
  if (!files.length) return { ok: false, error: 'No files specified' };
  const errors = [];
  const trashed = [];
  const restored = [];
  for (const input of files) {
    const rel = await resolveRepoPath(root, cwd || root, input);
    if (!rel) { errors.push(`${input}: outside the repository`); continue; }
    const entries = await pathStatus(root, rel);
    if (!entries.length) {
      errors.push(`${input}: no changes to discard (unchanged, ignored or unknown to git); nothing deleted`);
      continue;
    }
    const tracked = entries.filter((en) => en.xy !== '??');
    const untracked = entries.filter((en) => en.xy === '??');
    if (tracked.length) {
      try {
        await gitExec(['--literal-pathspecs', 'checkout', '--', rel], { cwd: root });
        restored.push(rel);
      } catch (e) {
        errors.push(`${input}: ${gitErr(e)}`);
      }
      continue; // never delete anything under a path that has tracked changes
    }
    if (!untracked.length) continue;
    try {
      const withIgnored = await pathStatus(root, rel, ['--ignored']);
      const hasIgnored = withIgnored.some((en) => en.xy === '!!');
      const targets = hasIgnored
        ? (await pathStatus(root, rel, ['--untracked-files=all'])).filter((en) => en.xy === '??').map((en) => en.rel)
        : [rel.replace(/\/+$/, '')];
      for (const t of targets) {
        const abs = path.join(root, t);
        if (!relInside(root, abs) || !fs.existsSync(abs)) continue;
        await moveToTrash(abs);
        trashed.push(t);
      }
    } catch (e) {
      errors.push(`${input}: ${e.message || e}`);
    }
  }
  return { ok: errors.length === 0, errors, restored, trashed, status: await gitStatusDetailed(root) };
}

async function commitChanges(cwd, message) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, error: 'Not a git repository' };
  const msg = String(message || '').trim();
  if (!msg) return { ok: false, error: 'Commit message required' };
  try {
    await gitExec(['commit', '-m', msg], { cwd: root, timeout: GIT_TIMEOUTS.commit });
    return { ok: true, status: await gitStatusDetailed(root) };
  } catch (e) {
    return { ok: false, error: gitErr(e) };
  }
}

async function listBranches(cwd) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, branches: [], current: '' };
  try {
    // Hunt 53: `git branch --format` adds a "(HEAD detached at …)" pseudo-entry on a detached HEAD, which was
    // offered as a branch (checkout failed), and "|" cut a branch name containing "|". for-each-ref over
    // refs/heads lists real branches only; a tab can never be part of a ref name.
    const out = await gitExec(['for-each-ref', '--format=%(HEAD)%09%(refname:short)', 'refs/heads'], { cwd: root });
    const branches = [];
    let current = '';
    for (const ln of out.split(/\r?\n/)) {
      if (!ln.trim()) continue;
      const tab = ln.indexOf('\t');
      if (tab < 0) continue;
      const head = ln.slice(0, tab).trim();
      const name = ln.slice(tab + 1);
      if (!name) continue;
      if (head === '*') current = name;
      branches.push({ name, current: head === '*' });
    }
    let detached = false;
    let sha = '';
    if (!current) {
      const sym = await run(['symbolic-ref', '-q', '--short', 'HEAD'], root);
      if (!sym) { detached = true; sha = (await run(['rev-parse', '--short', 'HEAD'], root)) || ''; }
    }
    return detached ? { ok: true, branches, current, detached: true, sha } : { ok: true, branches, current };
  } catch (e) {
    return { ok: false, error: e.message || String(e), branches: [], current: '' };
  }
}

async function checkoutBranch(cwd, branch, createNew = false) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, error: 'Not a git repository' };
  const name = String(branch || '').trim();
  if (!name) return { ok: false, error: 'Branch name required' };
  // A name starting with "-" was read as an option: "-f" threw away every unsaved change (hunt, 12 Dec 2026).
  if (name.startsWith('-')) return { ok: false, error: 'A branch name cannot start with "-".' };
  try {
    if (createNew) {
      await gitExec(['checkout', '-b', name], { cwd: root, timeout: GIT_TIMEOUTS.checkout });
    } else {
      // `git checkout a.txt` reverts a tracked file named a.txt (hunt, 12 Dec 2026). Only ever treat the name as a
      // ref: the trailing `--` makes it one, so a file name that is not a branch fails instead of discarding edits.
      const refOk = async (ref) => {
        try { await gitExec(['rev-parse', '--verify', '--quiet', ref], { cwd: root, timeout: GIT_TIMEOUTS.default }); return true; } catch (_) { return false; }
      };
      if (await refOk(`refs/heads/${name}`) || await refOk(`refs/tags/${name}`) || await refOk(`${name}^{commit}`)) {
        await gitExec(['checkout', name, '--'], { cwd: root, timeout: GIT_TIMEOUTS.checkout });
      } else {
        // A branch that exists only on one remote: create the tracking branch (what plain checkout guessed).
        const refs = String(await gitExec(['for-each-ref', '--format=%(refname:short)', `refs/remotes/*/${name}`], { cwd: root, timeout: GIT_TIMEOUTS.default }) || '')
          .split(/\r?\n/).map((x) => x.trim()).filter((x) => x && !x.endsWith('/HEAD'));
        if (refs.length !== 1) return { ok: false, error: `No branch named "${name}".` };
        await gitExec(['checkout', '-b', name, '--track', refs[0]], { cwd: root, timeout: GIT_TIMEOUTS.checkout });
      }
    }
    return { ok: true, ...(await listBranches(root)), status: await gitStatusDetailed(root) };
  } catch (e) {
    return { ok: false, error: gitErr(e) };
  }
}

async function fileAtHead(cwd, filePath) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, content: '' };
  try {
    const abs = path.isAbsolute(filePath) ? realish(filePath) : path.resolve(root, filePath);
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    const content = await gitExec(['show', `HEAD:${rel}`], { cwd: root });
    return { ok: true, content, existsAtHead: true, relPath: rel };
  } catch (_) {
    return { ok: true, content: '', existsAtHead: false };
  }
}

// Staged (index) version of a file: `git show :path`. Missing from the index -> existsInIndex false.
async function fileAtIndex(cwd, filePath) {
  const root = await findRoot(cwd || process.cwd());
  if (!root) return { ok: false, content: '' };
  try {
    const abs = path.isAbsolute(filePath) ? realish(filePath) : path.resolve(root, filePath);
    const rel = path.relative(root, abs).replace(/\\/g, '/');
    const content = await gitExec(['show', `:${rel}`], { cwd: root });
    return { ok: true, content, existsInIndex: true, relPath: rel };
  } catch (_) {
    return { ok: true, content: '', existsInIndex: false };
  }
}

module.exports = {
  fileAtIndex,
  gitInfo,
  findRoot,
  unifiedDiff,
  gitDiffFiles,
  gitChangedPaths,
  gitDiffFilesAsync,
  gitChangedPathsAsync,
  reviewDiffs,
  parseGitDiffOutput,
  listWorktrees,
  addWorktree,
  removeWorktree,
  runWorktreeHooks,
  readWorktreeHookConfig,
  gitStatusDetailed,
  stageFiles,
  unstageFiles,
  stagePatch,
  discardFiles,
  commitChanges,
  listBranches,
  checkoutBranch,
  fileAtHead,
  parsePorcelainZ,
  parseStatusV2,
};
