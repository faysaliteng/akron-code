'use strict';
// ---- Swarm worktree merge: real 3-way merges and one resolver turn -----------
//
// Workers in their own git worktrees often change the same file. The whole-patch
// `git apply` (swarm.js reconcileWorkerWorktrees) fails then, and the run used to
// end with "CONFLICTS NEED MANUAL RESOLUTION". This module brings such a worker's
// change in file by file instead:
//
//   1. For each changed file: the common base (merge-base of HEAD and the worker
//      branch), "ours" (what is on disk now, after the workers merged before it)
//      and "theirs" (the worker branch). If one side did not change the file the
//      other side wins; otherwise `git merge-file` does a real 3-way merge.
//   2. Files that still carry conflict markers go to ONE resolver turn (the
//      caller supplies it: swarm.js runs it on the Supervisor's model) with both
//      workers' intents in its prompt.
//   3. Every merged or resolved file is checked before it is accepted: no
//      conflict markers left, and it parses (syntax check by file type, through
//      ide/edit-guard.runShadowCheck for JS/TS/JSON, py_compile for Python).
//   4. If anything fails, every file of that worker is put back as it was and the
//      caller reports the conflict for manual resolution, as before.
//
// No model and no Electron here: the resolver is injected, so this is tested with
// real temp git repositories and a stub resolver.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');

// A conflict is a real block: a "<<<<<<< " line, later a line of exactly "=======", later a ">>>>>>> " line, in
// that order. One lone marker-looking line (a comment, a doc example, a Markdown "=======" underline) is not one.

function run(file, args, { cwd, timeout = 60000, input = null, encoding = 'buffer', env } = {}) {
  return new Promise((resolve) => {
    const child = execFile(file, args, { cwd, timeout, killSignal: 'SIGKILL', maxBuffer: 128 * 1024 * 1024, encoding, windowsHide: true, env: env || process.env },
      (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr: String(stderr || ''), error: err || null }));
    if (child && child.stdin) {
      // Hunt 57: git may exit before reading all of its input (EPIPE on stdin, asynchronous); the exit code and
      // stderr already describe the failure, and without a listener the error would crash the main process.
      child.stdin.on('error', () => {});
      try { if (input != null) child.stdin.end(input); else child.stdin.end(); } catch (_) {}
    }
  });
}

const git = (args, cwd, opts = {}) => run('git', args, { cwd, ...opts });

/** The bytes of `rel` at `rev`, or null when the file does not exist there. */
async function showAt(gitRoot, rev, rel) {
  if (!rev) return null;
  // cat-file, not show: `git show rev:[xy].txt` answers success with empty output for a name that is not there
  const r = await git(['cat-file', 'blob', `${rev}:${rel}`], gitRoot, { timeout: 30000 });
  return r.code === 0 ? Buffer.from(r.stdout) : null;
}

// What is on disk at `abs`: file bytes, or for a symlink its target (as git stores it). null when absent.
function readDisk(abs) {
  try {
    const l = fs.lstatSync(abs);
    if (l.isSymbolicLink()) return Buffer.from(fs.readlinkSync(abs), 'utf8');
    return l.isFile() ? fs.readFileSync(abs) : null;
  } catch (_) { return null; }
}

function diskMode(abs) {
  try {
    const l = fs.lstatSync(abs);
    if (l.isSymbolicLink()) return '120000';
    if (l.isFile()) return (l.mode & 0o111) ? '100755' : '100644';
  } catch (_) {}
  return null;
}

// ---- Containment: real paths, never lexical only ------------------------------------------------------------
// A worker can commit a symlink (`keys -> ~/.ssh`) and a later file `keys/authorized_keys`; a lexical
// "starts with the repo root" check passes both. So every write resolves what is really on disk.

const insideDir = (root, p) => p === root || p.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

/** realpath of the deepest existing ancestor of `p`, with the missing rest appended. */
function realResolve(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch (_) {}
    const up = path.dirname(cur);
    if (up === cur) return path.resolve(p);
    rest.push(path.basename(cur));
    cur = up;
  }
}

/**
 * Throws unless writing `abs` stays in the real repository root: no component between the root and `abs` may be a
 * symlink (the last one included unless `allowFinalLink`: renaming over a link replaces the link itself), and the
 * deepest existing parent must resolve inside the real root.
 */
function assertSafeWrite(root, abs, { allowFinalLink = false } = {}) {
  const realRoot = realResolve(root);
  const absR = path.resolve(abs);
  if (!insideDir(path.resolve(root), absR) || absR === path.resolve(root)) throw new Error(`${path.relative(root, abs)}: outside the repository`);
  const parts = path.relative(path.resolve(root), absR).split(path.sep);
  let cur = path.resolve(root);
  for (let i = 0; i < parts.length; i++) {
    cur = path.join(cur, parts[i]);
    let l;
    try { l = fs.lstatSync(cur); } catch (_) { break; } // the rest does not exist yet
    if (l.isSymbolicLink() && !(allowFinalLink && i === parts.length - 1)) throw new Error(`${parts.slice(0, i + 1).join('/')}: a symlink in the path; not written through`);
  }
  if (!insideDir(realRoot, realResolve(path.dirname(absR)))) throw new Error(`${path.relative(root, abs)}: resolves outside the repository`);
}

/** Does a symlink at `abs` pointing at `target` stay inside the repository root (absolute or relative target)? */
function symlinkTargetInside(root, abs, target) {
  const t = String(target);
  if (!t) return false;
  const full = path.isAbsolute(t) || /^[A-Za-z]:[\\/]/.test(t) ? path.resolve(t) : path.resolve(path.dirname(abs), t);
  return insideDir(realResolve(root), realResolve(full));
}

/** mkdir -p that records the directories it created (deepest last), so a failed merge can remove them. */
function mkdirTracked(dir, created) {
  const missing = [];
  let cur = path.resolve(dir);
  while (!fs.existsSync(cur)) { missing.push(cur); const up = path.dirname(cur); if (up === cur) break; cur = up; }
  fs.mkdirSync(dir, { recursive: true });
  if (created) for (const d of missing.reverse()) created.push(d);
}

/**
 * Write atomically (temp file in the same folder, then rename). `mode` is a git mode: '120000' makes a
 * symlink whose target is `buf`, '100755' adds the exec bits, '100644' clears them; a number is the exact
 * permission bits; omitted keeps the full mode bits the file has. With `root` the path is checked first.
 */
function writeDisk(abs, buf, mode, { root = null, created = null, trustTarget = false } = {}) {
  if (root) assertSafeWrite(root, abs, { allowFinalLink: true });
  if (buf == null) { try { fs.rmSync(abs, { force: true }); } catch (_) {} return; }
  if (root && mode === '120000' && !trustTarget && !symlinkTargetInside(root, abs, buf.toString('utf8'))) {
    throw new Error(`${path.relative(root, abs)}: a symlink to ${JSON.stringify(buf.toString('utf8').slice(0, 120))} points outside the repository; not created`);
  }
  mkdirTracked(path.dirname(abs), created);
  if (root) assertSafeWrite(root, abs, { allowFinalLink: true });
  const tmp = `${abs}.akron-${process.pid}-${Math.random().toString(36).slice(2, 8)}.tmp`;
  try {
    if (mode === '120000') {
      try { fs.symlinkSync(buf.toString('utf8'), tmp); fs.renameSync(tmp, abs); return; } catch (e) {
        try { fs.rmSync(tmp, { force: true }); } catch (_e) {}
        // Only "no symlink rights" (Windows) falls back to a plain file, as git does then. Any other failure
        // (name too long, disk full) is an error, never a link silently turned into a text file (round 16).
        if (!(process.platform === 'win32' && e && (e.code === 'EPERM' || e.code === 'EACCES'))) throw e;
      }
    }
    let cur = null;
    try { const st = fs.lstatSync(abs); if (st.isFile()) cur = st.mode & 0o7777; } catch (_) {}
    let fmode;
    if (typeof mode === 'number') fmode = mode & 0o7777;
    else if (mode === '100755') fmode = cur == null ? 0o755 : (cur | ((cur & 0o444) >> 2));
    else if (mode === '100644') fmode = cur == null ? 0o644 : (cur & ~0o111);
    else fmode = cur == null ? 0o644 : cur;
    fs.writeFileSync(tmp, buf, { mode: fmode });
    try { fs.chmodSync(tmp, fmode); } catch (_) {}
    fs.renameSync(tmp, abs);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    throw e;
  }
}

function diskBits(abs) {
  try { const l = fs.lstatSync(abs); return l.isFile() ? l.mode & 0o7777 : null; } catch (_) { return null; }
}

/** The git mode of `rel` at `rev` (100644, 100755, 120000), or null. */
async function modeAt(gitRoot, rev, rel) {
  if (!rev) return null;
  const r = await git(['--literal-pathspecs', 'ls-tree', rev, '--', rel], gitRoot, { encoding: 'utf8', timeout: 30000 });
  const m = r.code === 0 ? /^(\d{6}) \w+ [0-9a-f]+\t/.exec(String(r.stdout)) : null;
  return m ? m[1] : null;
}

const same = (a, b) => (a == null && b == null) || (a != null && b != null && Buffer.compare(a, b) === 0);
const hasCrlf = (buf) => buf != null && buf.includes('\r\n');
const toLf = (buf) => Buffer.from(buf.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
const toCrlf = (buf) => Buffer.from(buf.toString('latin1').replace(/\r?\n/g, '\r\n'), 'latin1');
const isBinary = (buf) => buf != null && buf.subarray(0, 8000).includes(0);

function hasMarkers(text) {
  let stage = 0; // 0: want <<<<<<<, 1: want =======, 2: want >>>>>>>
  for (const raw of String(text || '').split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
    if (stage === 0) { if (/^<{7}(?: |$)/.test(line)) stage = 1; }
    else if (stage === 1) { if (line === '=======') stage = 2; }
    else if (/^>{7}(?: |$)/.test(line)) return true;
  }
  return false;
}

/**
 * A real 3-way merge of one file's three versions with `git merge-file -p`.
 * Each side is a Buffer (or null for "absent", merged as empty).
 * → { clean, content: Buffer, conflicts: n } or { error } for binary / failures.
 */
async function mergeFile3({ base, ours, theirs, labels = ['ours', 'base', 'theirs'] } = {}) {
  if (isBinary(base) || isBinary(ours) || isBinary(theirs)) return { error: 'binary file' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-merge3-'));
  try {
    const f = (n, b) => { const p = path.join(dir, n); fs.writeFileSync(p, b || Buffer.alloc(0)); return p; };
    const po = f('ours', ours); const pb = f('base', base); const pt = f('theirs', theirs);
    const r = await git(['merge-file', '-p', '-L', labels[0], '-L', labels[1], '-L', labels[2], po, pb, pt], dir, { timeout: 30000 });
    // Exit status: 0 clean, >0 the number of conflicts, <0 (255 here) an error.
    if (r.code < 0 || r.code > 127) return { error: (r.stderr || 'git merge-file failed').trim().slice(0, 300) };
    return { clean: r.code === 0, content: Buffer.from(r.stdout), conflicts: r.code };
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {}
  }
}

let pythonBin;
async function findPython() {
  if (pythonBin !== undefined) return pythonBin;
  pythonBin = null;
  for (const cand of process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python']) {
    const r = await run(cand, ['--version'], { timeout: 5000 });
    if (r.code === 0) { pythonBin = cand; break; }
  }
  return pythonBin;
}

/**
 * Does this file parse? By file type: JS/TS/JSX/TSX/JSON through
 * ide/edit-guard.runShadowCheck (called, never changed), Python through
 * py_compile when a Python is installed. Any text file fails with conflict
 * markers left in it. → { ok, output, unverified? } (unverified: the checker could not run: not fully verified)
 */
async function syntaxCheckFile(abs, { shadowCheck = null } = {}) {
  const buf = readDisk(abs);
  if (buf == null) return { ok: true, output: 'deleted' };
  if (isBinary(buf)) return { ok: true, output: 'binary' };
  const text = buf.toString('utf8');
  if (hasMarkers(text)) return { ok: false, output: `${abs}: conflict markers are still in the file` };
  const ext = path.extname(abs).toLowerCase();
  if (['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.json'].includes(ext)) {
    const check = shadowCheck || require('./ide/edit-guard').runShadowCheck;
    try {
      const res = await check(path.dirname(abs), { files: [abs], timeoutMs: 20000 });
      return { ok: !!(res && res.ok), output: String((res && res.summary) || '').slice(0, 1500) };
    } catch (e) {
      return { ok: true, unverified: true, output: `syntax check not run: ${String((e && e.message) || e).slice(0, 200)}` };
    }
  }
  if (ext === '.py') {
    const py = await findPython();
    if (!py) return { ok: true, unverified: true, output: 'no Python to check with' };
    const code = 'import ast,sys\nast.parse(open(sys.argv[1],encoding="utf-8").read(),sys.argv[1])';
    const r = await run(py, ['-c', code, abs], { timeout: 15000, encoding: 'utf8' });
    return { ok: r.code === 0, output: r.code === 0 ? 'parses' : String(r.stderr || '').trim().split('\n').slice(-3).join(' ') };
  }
  return { ok: true, output: 'no checker for this file type' };
}

/**
 * Parse a resolver's reply into { relPath: content }. Accepts blocks
 *   === FILE: path ===\n…\n=== END FILE ===
 * or a JSON object {"files": {"path": "content"}}.
 */
function parseResolverReply(text, wanted = []) {
  const out = {};
  const s = String(text || '');
  const re = /^===\s*FILE:\s*(.+?)\s*===[ \t]*\r?\n([\s\S]*?)\r?\n===\s*END FILE\s*===/gm;
  let m;
  while ((m = re.exec(s))) out[m[1].replace(/^`|`$/g, '').trim()] = m[2] + '\n';
  if (!Object.keys(out).length) {
    try {
      const j = JSON.parse((/\{[\s\S]*\}/.exec(s) || [''])[0]);
      const files = j && typeof j.files === 'object' ? j.files : null;
      if (files) for (const [k, v] of Object.entries(files)) if (typeof v === 'string') out[k] = v;
    } catch (_) {}
  }
  if (wanted.length) for (const k of Object.keys(out)) if (!wanted.includes(k)) delete out[k];
  return out;
}

const RESOLVER_MAX = 60000;

/** The resolver's reply for one file, with the original file's line endings and final-newline state restored. */
function matchOriginalShape(content, original) {
  const orig = original ? original.toString('utf8') : '';
  const lf = String(content).replace(/\r\n/g, '\n').replace(/\n$/, '');
  const finalNl = orig === '' ? true : /\n$/.test(orig);
  const body = finalNl ? lf + '\n' : lf;
  return orig.includes('\r\n') ? body.replace(/\n/g, '\r\n') : body;
}

/** The prompt for the one resolver turn. */
function resolverPrompt({ files = [], ours = {}, theirs = {} } = {}) {
  const intent = (side) => {
    const list = Array.isArray(side) ? side : [side];
    return list.filter(Boolean).map((w) => `- @${w.worker || 'worker'}: ${String(w.title || '').slice(0, 200)}${w.summary ? `\n  ${String(w.summary).replace(/\s+/g, ' ').slice(0, 600)}` : ''}`).join('\n') || '- (no description)';
  };
  const blocks = files.map((f) => `### ${f.path}\n\`\`\`\n${String(f.merged).slice(0, RESOLVER_MAX)}\n\`\`\``).join('\n\n');
  return `Two workers of a team changed the same file(s) in separate git worktrees. A 3-way merge left conflict markers (<<<<<<< ours … ======= … >>>>>>> theirs). Resolve them so that BOTH workers' intended changes are kept and the file still works.

WHAT "OURS" WAS DOING (already in the project):
${intent(ours)}

WHAT "THEIRS" WAS DOING (the change being merged now):
${intent(theirs)}

Rules: keep every change from both sides unless they truly contradict; then prefer the version that keeps both features working. Remove every conflict marker. Do not add commentary inside the files. Reply with ONLY the complete resolved content of each file, in exactly this form:

=== FILE: <path> ===
<full file content>
=== END FILE ===

CONFLICTED FILES:
${blocks}`;
}

/**
 * Bring one worker branch into the working tree at gitRoot file by file.
 * opts: { branch, files: [rel], resolver?: async ({files, ours, theirs, prompt}) → string|{files},
 *         intents?: { ours: [{worker,title,summary}] | fn(rel) → [...], theirs: {worker,title,summary} },
 *         shadowCheck?, emit? }
 * → { ok, merged: [rel], clean: [rel], resolved: [rel], failed?: [{file, why}], error? }
 * On failure every file is restored to what was on disk before.
 */
async function mergeBranchFiles(gitRoot, opts = {}) {
  const { branch, files = [] } = opts;
  const emit = typeof opts.emit === 'function' ? opts.emit : () => {};
  const res = { ok: false, merged: [], clean: [], resolved: [], failed: [] };
  const mb = await git(['merge-base', 'HEAD', branch], gitRoot, { encoding: 'utf8', timeout: 30000 });
  const baseRev = mb.code === 0 ? String(mb.stdout).trim() : '';
  const before = new Map(); // rel -> { buf, bits, link } of the files this merge really wrote (to restore on failure)
  const created = []; // directories this merge made for new files, shallowest first
  res.unverified = [];
  const pending = []; // conflicted: { rel, merged, base, ours, theirs }
  // Remember a file as it was, once, just before the first write to it: only touched files are restored.
  const snap = (rel, abs) => {
    if (before.has(rel)) return;
    let link = false;
    try { link = fs.lstatSync(abs).isSymbolicLink(); } catch (_) {}
    before.set(rel, { buf: readDisk(abs), bits: diskBits(abs), link });
  };
  const put = (rel, abs, buf, mode) => { snap(rel, abs); writeDisk(abs, buf, mode, { root: gitRoot, created }); };
  // Put every touched file back exactly as it was. Never silent: a step that truly fails is returned.
  const restore = () => {
    const errors = [];
    for (const [rel, b] of before) {
      const abs = path.join(gitRoot, rel);
      try {
        if (b.buf == null) { fs.rmSync(abs, { force: true }); continue; }
        // The user's own link goes back as it was, even when it pointed outside the repo (still never through a symlinked parent).
        if (b.link) { writeDisk(abs, b.buf, '120000', { root: gitRoot, trustTarget: true }); continue; }
        let st = null;
        try { st = fs.lstatSync(abs); } catch (_) {}
        let done = false;
        if (st && st.isFile()) {
          assertSafeWrite(gitRoot, abs);
          try { fs.writeFileSync(abs, b.buf); done = true; } catch (_) {
            try { fs.chmodSync(abs, st.mode | 0o200); fs.writeFileSync(abs, b.buf); done = true; } catch (_e) {} // a read-only (0444) file
          }
          if (done && b.bits != null) fs.chmodSync(abs, b.bits);
        }
        if (!done) writeDisk(abs, b.buf, b.bits != null ? b.bits : undefined, { root: gitRoot });
        if (b.bits != null) fs.chmodSync(abs, b.bits);
      } catch (e) { errors.push({ file: rel, why: String((e && e.message) || e).slice(0, 200) }); }
    }
    for (const d of created.reverse()) { try { fs.rmdirSync(d); } catch (_) {} } // only when empty again
    return errors;
  };
  const intentsOurs = (rel) => {
    const o = opts.intents && opts.intents.ours;
    return typeof o === 'function' ? o(rel) : (o || []);
  };
  try {
    for (const rel of files) {
      const abs = path.join(gitRoot, rel);
      if (!path.resolve(abs).startsWith(path.resolve(gitRoot) + path.sep)) continue;
      try { assertSafeWrite(gitRoot, abs, { allowFinalLink: true }); } catch (e) { res.failed.push({ file: rel, why: String((e && e.message) || e).slice(0, 200) }); continue; }
      const oursDisk = readDisk(abs);
      const base = await showAt(gitRoot, baseRev, rel);
      const theirsGit = await showAt(gitRoot, branch, rel);
      const theirsMode = await modeAt(gitRoot, branch, rel);
      const baseMode = await modeAt(gitRoot, baseRev, rel);
      const oursMode = diskMode(abs);
      // 3-way merge of the mode: the worker's wins only when it changed it against the base; a mode only the
      // user changed (even an uncommitted chmod +x) stays; undefined keeps the bits the file has.
      const workerChangedMode = theirsMode != null && theirsMode !== baseMode;
      const userChangedMode = oursMode != null && baseMode != null && oursMode !== baseMode;
      // A symlink stays a symlink: a worker that retargeted one (mode 120000 on both sides) changed no mode, but
      // its content is a link target, never a regular file's text.
      const linkResult = theirsMode === '120000' && (oursMode === '120000' || !userChangedMode);
      const wMode = linkResult ? '120000' : (workerChangedMode && !userChangedMode ? theirsMode : undefined);
      const fileMode = (m) => m === '100644' || m === '100755';
      // A mode-only change by the worker (same content on both sides, or only the worker's mode differs).
      const modeOnly = () => { if (wMode && wMode !== oursMode && fileMode(wMode) && fileMode(oursMode) && oursDisk != null) put(rel, abs, oursDisk, wMode); };
      // Windows (core.autocrlf): the checkout has CRLF while git's copies have LF, so every line of "ours"
      // looked changed and each file came out as one big conflict (hunt, 12 Dec 2026). Compare and merge in
      // git's line endings, and write back in the checkout's.
      const crlf = oursDisk != null && !isBinary(oursDisk) && hasCrlf(oursDisk) && !(base && hasCrlf(base)) && !(theirsGit && hasCrlf(theirsGit));
      const ours = crlf ? toLf(oursDisk) : oursDisk;
      const theirs = crlf && theirsGit != null ? toCrlf(theirsGit) : theirsGit;
      const theirsCmp = theirsGit;
      try {
        if (same(ours, theirsCmp)) { modeOnly(); res.merged.push(rel); continue; }
        if (same(ours, base)) { put(rel, abs, theirs, wMode); res.merged.push(rel); continue; } // only the worker changed it
        if (same(theirsCmp, base)) { modeOnly(); res.merged.push(rel); continue; } // only earlier work changed it
      } catch (e) { res.failed.push({ file: rel, why: String((e && e.message) || e).slice(0, 200) }); continue; }
      if (theirs == null || ours == null) { res.failed.push({ file: rel, why: theirs == null ? 'deleted by the worker, changed by another' : 'deleted here, changed by the worker' }); continue; }
      if (wMode === '120000' || oursMode === '120000') { res.failed.push({ file: rel, why: 'a symlink changed on both sides; resolve it by hand' }); continue; }
      const m = await mergeFile3({ base, ours, theirs: theirsCmp, labels: ['ours', 'base', 'theirs'] });
      if (m.error) { res.failed.push({ file: rel, why: m.error }); continue; }
      if (crlf && m.content) m.content = toCrlf(m.content);
      if (m.clean) {
        try { put(rel, abs, m.content, wMode); } catch (e) { res.failed.push({ file: rel, why: String((e && e.message) || e).slice(0, 200) }); continue; }
        const chk = await syntaxCheckFile(abs, { shadowCheck: opts.shadowCheck });
        if (chk.unverified) res.unverified.push(rel);
        if (!chk.ok) { pending.push({ rel, merged: m.content.toString('utf8'), base, ours, theirs, why: chk.output, wMode, oursDisk }); continue; }
        res.merged.push(rel); res.clean.push(rel);
        continue;
      }
      pending.push({ rel, merged: m.content.toString('utf8'), base, ours, theirs, wMode, oursDisk });
    }
    if (res.failed.length) throw new Error(res.failed.map((f) => `${f.file}: ${f.why}`).join('; '));
    // The resolver sees at most RESOLVER_MAX characters of a file and its reply replaces the whole file, so a
    // longer one would come back cut short (and for CSS/Markdown/YAML no syntax check catches it). Those stay
    // for the person to merge (hunt, 12 Dec 2026).
    for (const p of pending) if (p.merged.length > RESOLVER_MAX) res.failed.push({ file: p.rel, why: 'too large for the automatic resolver; merge it by hand' });
    if (res.failed.length) throw new Error(res.failed.map((f) => `${f.file}: ${f.why}`).join('; '));
    if (pending.length) {
      if (typeof opts.resolver !== 'function') {
        res.failed.push(...pending.map((p) => ({ file: p.rel, why: p.why ? 'the merged file does not pass its syntax check (no resolver)' : 'conflict markers after the 3-way merge (no resolver)' })));
        throw new Error('unresolved conflicts');
      }
      const ours = [...new Map(pending.flatMap((p) => intentsOurs(p.rel)).map((w) => [w.worker, w])).values()];
      const theirs = (opts.intents && opts.intents.theirs) || { worker: branch };
      const payload = { files: pending.map((p) => ({ path: p.rel, merged: p.merged })), ours, theirs };
      emit({ type: 'swarm', phase: 'conflict-resolving', branch, files: pending.map((p) => p.rel) });
      let reply;
      try { reply = await opts.resolver({ ...payload, prompt: resolverPrompt(payload) }); } catch (e) {
        res.failed.push(...pending.map((p) => ({ file: p.rel, why: 'resolver failed: ' + String((e && e.message) || e).slice(0, 200) })));
        throw new Error('resolver failed');
      }
      const wanted = pending.map((p) => p.rel);
      const got = reply && typeof reply === 'object' && reply.files ? reply.files : parseResolverReply(String(reply || ''), wanted);
      for (const p of pending) {
        const content = got[p.rel];
        if (typeof content !== 'string') { res.failed.push({ file: p.rel, why: 'the resolver did not return this file' }); continue; }
        const abs = path.join(gitRoot, p.rel);
        try { put(p.rel, abs, Buffer.from(matchOriginalShape(content, p.oursDisk), 'utf8'), p.wMode); } catch (e) { res.failed.push({ file: p.rel, why: String((e && e.message) || e).slice(0, 200) }); continue; }
        const chk = await syntaxCheckFile(abs, { shadowCheck: opts.shadowCheck });
        if (chk.unverified) res.unverified.push(p.rel);
        if (!chk.ok) { res.failed.push({ file: p.rel, why: 'resolved file does not pass its check: ' + chk.output.slice(0, 300) }); continue; }
        res.merged.push(p.rel); res.resolved.push(p.rel);
      }
      if (res.failed.length) throw new Error(res.failed.map((f) => `${f.file}: ${f.why}`).join('; '));
    }
    res.ok = true;
    if (res.unverified.length) res.note = `not fully verified: the syntax check could not run for ${res.unverified.join(', ')}`;
    return res;
  } catch (e) {
    const restoreErrors = restore();
    res.ok = false;
    res.error = (res.failed.length ? res.failed.map((f) => `${f.file}: ${f.why}`).join('; ') : String((e && e.message) || e)).slice(0, 600);
    if (restoreErrors.length) {
      res.restoreErrors = restoreErrors;
      res.error = (res.error + '; COULD NOT RESTORE: ' + restoreErrors.map((f) => `${f.file}: ${f.why}`).join('; ')).slice(0, 900);
    }
    res.merged = []; res.clean = []; res.resolved = []; res.unverified = [];
    return res;
  }
}

module.exports = { assertSafeWrite, symlinkTargetInside, mkdirTracked, writeDisk, matchOriginalShape, mergeFile3, mergeBranchFiles, syntaxCheckFile, parseResolverReply, resolverPrompt, hasMarkers };
