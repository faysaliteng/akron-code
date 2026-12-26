'use strict';
// Checkpoints / rewind — Example's file-state snapshots.
//
// Before any mutating tool (Write/Edit/MultiEdit/NotebookEdit) changes a file,
// the ORIGINAL is copied into ~/.autobot/checkpoints/<conv>/<turn>/<n>-<rel>.
// That lets the user rewind the working tree to how it looked at any earlier
// point, which is what Example's "rewind" affordance does.
//
// A checkpoint stores:
//   <snap>/meta.json     { id, conv, turn, at, cwd, files:[{path, backup, existed}] }
//   <snap>/<n>-<name>    the file's previous bytes (only when it existed)

const fs = require('fs');
const path = require('path');
const os = require('os');
const { noDotSegment, isDirectChild } = require('./safe-path');
const { parsePorcelainZ } = require('./git');

const ROOT = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'checkpoints');

function safeName(p) {
  return String(p).replace(/^[/\\]+/, '').replace(/[/\\:]+/g, '__');
}

// Hunt 53: a backup's file name was `<n>-<the whole absolute path>`, which passes the 255-byte name limit on a
// deep path; the copy then failed (record state 'unknown', rewind never restored) or threw out of the Bash
// snapshot. Past ~200 bytes the name is `<n>-<sha1 of the path, 16 hex>-<basename, cut to fit>`; the record
// keeps the full path, and restore reads the name from the record, never from the path.
const BACKUP_NAME_MAX_BYTES = 200;
function backupName(n, abs) {
  const plain = `${n}-${safeName(abs)}`;
  if (Buffer.byteLength(plain, 'utf8') <= BACKUP_NAME_MAX_BYTES) return plain;
  const hash = require('crypto').createHash('sha1').update(String(abs), 'utf8').digest('hex').slice(0, 16);
  const head = `${n}-${hash}-`;
  let base = safeName(path.basename(abs)) || 'file';
  const room = BACKUP_NAME_MAX_BYTES - Buffer.byteLength(head, 'utf8');
  while (base.length > 1 && Buffer.byteLength(base, 'utf8') > room) base = base.slice(0, -1); // whole characters only
  return head + base;
}

// One folder name (a chat or a turn): safeName plus `_` in front of `.`/`..`/a leading dot, so neither
// can name a folder above ~/.autobot/checkpoints (5 Dec 2026 path-traversal audit). Plain ids are unchanged.
function safeSeg(p, fallback) {
  return noDotSegment(safeName(p), fallback);
}

function convRoot(conv) {
  const dir = path.join(ROOT, safeSeg(conv || 'default', 'default'));
  if (!isDirectChild(ROOT, dir)) throw new Error('checkpoint folder outside ' + ROOT);
  return dir;
}

function snapDir(conv, turn) {
  const c = convRoot(conv);
  const dir = path.join(c, safeSeg(turn || 'turn-' + Date.now(), 'turn'));
  if (!isDirectChild(c, dir)) throw new Error('checkpoint folder outside ' + c);
  return dir;
}

// Limits: one file bigger than MAX_FILE_BYTES is not copied (state 'too-large', rewind reports it skipped); per
// conversation we keep at most MAX_TURNS turns and MAX_CONV_BYTES in total, dropping the OLDEST turns first and
// never the newest one (13 Dec 2026, round 35). A pruned turn folder is deleted, so listCheckpoints never offers it.
const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_TURNS = 200;
const MAX_CONV_BYTES = 2 * 1024 * 1024 * 1024;

function dirBytes(d) {
  let n = 0;
  let ents = [];
  try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return 0; }
  for (const e of ents) {
    const p = path.join(d, e.name);
    try { n += e.isDirectory() ? dirBytes(p) : fs.lstatSync(p).size; } catch (_) {}
  }
  return n;
}

function pruneConversation(conv, { maxTurns = MAX_TURNS, maxBytes = MAX_CONV_BYTES } = {}) {
  try {
    const all = listCheckpoints(conv); // oldest first
    if (all.length < 2) return 0;
    const sizes = all.map((c) => dirBytes(c.dir));
    let total = sizes.reduce((a, b) => a + b, 0);
    let count = all.length;
    let removed = 0;
    for (let i = 0; i < all.length - 1 && (count > maxTurns || total > maxBytes); i++) {
      try { fs.rmSync(all[i].dir, { recursive: true, force: true }); } catch (_) { continue; }
      total -= sizes[i]; count--; removed++;
    }
    return removed;
  } catch (_) { return 0; }
}

// ---- Post-write signatures (hunt 43) ------------------------------------------
// Rewind used to copy the old bytes back over whatever was on disk, so an edit the user (or another chat in the
// same folder) made AFTER the agent's write was silently lost. Each record now carries `post`, what the agent's
// own write left on disk: { sha256 } for a tool write, { sig } or { absent:true } for a Bash step. restore() skips
// a file that no longer matches (reason 'changed since'). A record without `post` (older checkpoints) keeps the
// old behaviour.
// Hunt 44: the post state of a tool write is taken AT WRITE TIME, never later from the agent's live read record
// (a user edit followed by an agent Read put the user's bytes there, became 'post', and rewind overwrote the edit):
//   - capturePostWrites(conv[, paths]) hashes the file right after the write (the run loop calls it once the tool
//     returns), and
//   - until then, the agent's read/write record is watched and only the FIRST entry it gets for that file after
//     the snapshot (the write's own) is used, within CAPTURE_WINDOW_MS. A later Read never counts.
const pendingPost = new Map(); // conv -> Map(absPath -> { turn, keys, at })
const CAPTURE_WINDOW_MS = 2 * 60 * 1000;
const mapWatch = new WeakMap(); // the agent's read/write record -> Set of pending entries waiting for their write

function writeMetaAtomic(metaFile, meta) {
  const tm = `${metaFile}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(tm, JSON.stringify(meta, null, 2));
  fs.renameSync(tm, metaFile);
}

/** Record what the agent left on disk for `absPath` in this turn's checkpoint. */
function notePostWrite(conv, turn, absPath, post) {
  try {
    const metaFile = path.join(snapDir(conv, turn), 'meta.json');
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
    const rec = (meta.files || []).find((f) => f.path === absPath);
    if (!rec || !post) return false;
    rec.post = post;
    writeMetaAtomic(metaFile, meta);
    return true;
  } catch (_) { return false; }
}

function isPending(convKey, abs, entry) {
  const pend = pendingPost.get(convKey);
  return Boolean(pend && pend.get(abs) === entry);
}
function dropPending(convKey, abs) {
  const pend = pendingPost.get(convKey);
  if (!pend) return;
  pend.delete(abs);
  if (!pend.size) pendingPost.delete(convKey);
}

// The first record entry for the file after the snapshot is the write's own (tools.js and apply-patch.js record the
// bytes they wrote right after writing them). It is taken then, so nothing later can replace it.
function onRecordSet(watchers, k, v) {
  for (const entry of [...watchers]) {
    if (!entry.keys.includes(k)) continue;
    watchers.delete(entry);
    if (!isPending(entry.conv, entry.abs, entry)) continue;
    if (Date.now() - entry.at > CAPTURE_WINDOW_MS || !v || !v.sha256) continue; // too late to be the write: leave it to capturePostWrites
    notePostWrite(entry.conv, entry.turn, entry.abs, { sha256: v.sha256 });
    dropPending(entry.conv, entry.abs);
  }
}
function watchRecord(map) {
  if (mapWatch.has(map)) return mapWatch.get(map);
  const watchers = new Set();
  const origSet = map.set;
  try {
    Object.defineProperty(map, 'set', {
      configurable: true, writable: true, enumerable: false,
      value: function setAndCapture(k, v) {
        const r = origSet.call(this, k, v);
        if (watchers.size) { try { onRecordSet(watchers, k, v); } catch (_) {} }
        return r;
      },
    });
  } catch (_) { return null; }
  mapWatch.set(map, watchers);
  return watchers;
}

/** Drop registrations nobody captured in time (a write that never happened): they keep the old behaviour. */
function flushPostWrites(conv) {
  const key = String(conv || 'default');
  const pend = pendingPost.get(key);
  if (!pend) return;
  const now = Date.now();
  for (const [abs, p] of [...pend]) if (now - p.at > CAPTURE_WINDOW_MS) pend.delete(abs);
  if (!pend.size) pendingPost.delete(key);
}

function registerPostWrite(conv, turn, abs, filePath, readMtimes) {
  const keys = [];
  try { keys.push(require('./ide/edit-guard').readKey(abs)); } catch (_) {}
  for (const k of [abs, filePath && path.resolve(String(filePath))]) if (k && !keys.includes(k)) keys.push(k);
  const key = String(conv || 'default');
  if (!pendingPost.has(key)) pendingPost.set(key, new Map());
  const entry = { conv: key, turn, abs, keys, at: Date.now() };
  pendingPost.get(key).set(abs, entry);
  if (readMtimes instanceof Map) {
    const watchers = watchRecord(readMtimes);
    if (watchers) watchers.add(entry);
  }
}

/**
 * Hunt 44: call right after a write tool returns. Hashes what is on disk NOW for each file this chat's snapshots
 * are waiting on (all of them, or only `paths`) and stores it as the post state. A file that is gone is
 * { absent:true } (something that brings it back later is "changed since").
 */
function capturePostWrites(conv, paths = null) {
  const key = String(conv || 'default');
  const pend = pendingPost.get(key);
  if (!pend) return 0;
  const only = Array.isArray(paths) && paths.length ? new Set(paths.map((p) => path.resolve(String(p)))) : null;
  let n = 0;
  for (const [abs, p] of [...pend]) {
    if (only && !only.has(abs) && !p.keys.some((k) => only.has(k))) continue;
    let post = null;
    try {
      const st = fs.lstatSync(abs);
      if (st.isFile()) post = { sha256: sha256File(abs) };
    } catch (e) {
      if (e && e.code === 'ENOENT') post = { absent: true };
    }
    if (post && notePostWrite(conv, p.turn, abs, post)) n++;
    pend.delete(abs);
  }
  if (!pend.size) pendingPost.delete(key);
  return n;
}

function sha256File(p) { return require('crypto').createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }

/** Is the file still what the agent left? A file that is gone now matches (restoring it loses nothing). */
function matchesPost(post, p) {
  let st;
  try { st = fs.lstatSync(p); } catch (e) { return !!(e && e.code === 'ENOENT'); }
  try {
    if (post.absent) return false; // the step deleted it and something put it back
    if (post.sha256) return st.isFile() && sha256File(p) === post.sha256;
    if (post.sig) return sigOf(st) === post.sig;
  } catch (_) { return false; }
  return true;
}

// Snapshot one file before it is mutated. Returns a record or null on failure.
// opts.readMtimes: the agent's read/write record (edit-guard), used to learn the post-write state.
function snapshotFile(conv, turn, filePath, opts = {}) {
  try {
    if (!filePath) return null;
    flushPostWrites(conv);
    const dir = snapDir(conv, turn);
    fs.mkdirSync(dir, { recursive: true });
    const metaFile = path.join(dir, 'meta.json');
    let meta = { id: path.basename(dir), conv: conv || 'default', turn, at: new Date().toISOString(), files: [] };
    const isNewTurn = !fs.existsSync(metaFile);
    try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (_) {}
    let abs = path.resolve(filePath);
    // A symlinked file: the tools write through it, so the bytes live at the link's target (rewind never writes through a link).
    try { if (fs.lstatSync(abs).isSymbolicLink()) abs = fs.realpathSync(abs); } catch (_) {}
    // Skip if this exact path was already snapshotted in this checkpoint (the
    // FIRST pre-change state is the one to restore).
    const prior = meta.files.find((f) => f.path === abs);
    registerPostWrite(conv, turn, abs, filePath, opts && opts.readMtimes);
    if (prior) return prior;
    // Hunt 43: `existed:false` (rewind DELETES the path) only when stat says ENOENT. A failed copy (ENOSPC, EACCES,
    // EBUSY, EMFILE), any other stat error, or a non-file is `state:'unknown'`, which rewind never deletes or overwrites.
    let st = null;
    let statErr = null;
    try { st = fs.statSync(abs); } catch (e) { statErr = e; }
    if (st && st.isFile() && st.size > MAX_FILE_BYTES) {
      const big = { path: abs, backup: null, existed: true, state: 'too-large', size: st.size, viaTool: true };
      meta.files.push(big);
      writeMetaAtomic(metaFile, meta);
      if (isNewTurn) pruneConversation(conv);
      return big;
    }
    let rec;
    if (statErr && statErr.code === 'ENOENT') {
      rec = { path: abs, backup: null, existed: false, viaTool: true };
    } else if (st && st.isFile()) {
      const backup = backupName(meta.files.length, abs);
      try {
        fs.copyFileSync(abs, path.join(dir, backup));
        rec = { path: abs, backup, existed: true, mode: st.mode & 0o7777, viaTool: true };
      } catch (_) {
        try { fs.rmSync(path.join(dir, backup), { force: true }); } catch (_e) {}
        rec = { path: abs, backup: null, existed: null, state: 'unknown', viaTool: true };
      }
    } else {
      rec = { path: abs, backup: null, existed: null, state: 'unknown', viaTool: true };
    }
    meta.files.push(rec);
    const tmpMeta = `${metaFile}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpMeta, JSON.stringify(meta, null, 2));
    fs.renameSync(tmpMeta, metaFile);
    if (isNewTurn) pruneConversation(conv);
    return rec;
  } catch (_) {
    return null;
  }
}

function listCheckpoints(conv) {
  let root;
  try { root = convRoot(conv); } catch (_) { return []; }
  let entries = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return []; }
  const out = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    try {
      const meta = JSON.parse(fs.readFileSync(path.join(root, e.name, 'meta.json'), 'utf8'));
      out.push({ id: meta.id || e.name, dir: path.join(root, e.name), at: meta.at, turn: meta.turn, cwd: meta.cwd || null, files: meta.files || [] });
    } catch (_) {}
  }
  out.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return out;
}

// A Bash step can swap a tracked file for a symlink (or a folder for one) pointing outside the workspace; rewind must
// never write or delete through it (Hunt 12 Dec 2026, round 5). A checkpoint that knows its workspace (cp.cwd) only
// touches paths whose deepest existing folder really lives inside that workspace.
function realOrSelf(p) { try { return fs.realpathSync(p); } catch (_) { return null; } }
function within(base, p) { const r = path.relative(base, p); return r === '' || (!r.startsWith('..') && !path.isAbsolute(r)); }
function pathInsideCwd(cp, target, mkParents, rec) {
  if (rec && rec.viaTool) return true; // a Write/Edit snapshot: the user's own tool touched this path, wherever it lives
  if (!cp.cwd) return true; // an old record, or a single-file tool snapshot: no workspace to hold it to
  const base = realOrSelf(cp.cwd) || path.resolve(cp.cwd);
  if (!within(path.resolve(cp.cwd), path.resolve(target)) && !within(base, path.resolve(target))) return false;
  let dir = path.dirname(path.resolve(target));
  while (true) {
    const real = realOrSelf(dir);
    if (real) { if (!within(base, real)) return false; break; }
    const up = path.dirname(dir);
    if (up === dir) return false;
    dir = up;
  }
  return true;
}
function safeWriteBackup(cp, f, backupPath) {
  if (!pathInsideCwd(cp, f.path, true, f)) return 'skipped';
  fs.mkdirSync(path.dirname(f.path), { recursive: true });
  if (!pathInsideCwd(cp, f.path, true, f)) return 'skipped';
  let st = null;
  try { st = fs.lstatSync(f.path); } catch (_) {}
  if (st && st.isSymbolicLink()) { fs.unlinkSync(f.path); st = null; }
  if (st) fs.copyFileSync(backupPath, f.path);
  else fs.copyFileSync(backupPath, f.path, fs.constants.COPYFILE_EXCL); // never lands on a link that appeared meanwhile
  return 'ok';
}

// Restore one checkpoint (or, if `before` is given, everything up to it).
// Returns { restored:[], removed:[], errors:[] }.
function restore(conv, id) {
  flushPostWrites(conv); // before reading the records, so a finished write's post state is in them
  const all = listCheckpoints(conv);
  const targetIdx = all.findIndex((c) => c.id === id || path.basename(c.dir) === id);
  if (targetIdx < 0) return { restored: [], removed: [], skipped: [], errors: [`checkpoint ${id} not found`] };
  const restoredSet = new Set();
  const removedSet = new Set();
  const skippedSet = new Set();
  const skippedReasons = {};
  const errors = [];
  // Hunt 43: a file edited after the agent's last write (by the user, or another chat in the same folder) is
  // left alone and reported, never overwritten. Judged on the NEWEST record of each path (the agent's last write).
  const changedSince = new Set();
  const newestSeen = new Set();
  const newestPost = new Map(); // path -> folder of the checkpoint whose post state is compared
  for (let i = all.length - 1; i >= targetIdx; i--) {
    for (const f of all[i].files || []) {
      if (!f || !f.path || newestSeen.has(f.path)) continue;
      newestSeen.add(f.path);
      if (f.post) newestPost.set(f.path, all[i].dir);
      if (f.post && !matchesPost(f.post, f.path)) changedSince.add(f.path);
    }
  }
  // Apply every checkpoint from newest back down to targetIdx so rewinding
  // also undoes edits and created files from all later turns.
  for (let i = all.length - 1; i >= targetIdx; i--) {
    const cp = all[i];
    for (const f of cp.files || []) {
      try {
        if (changedSince.has(f.path)) {
          skippedSet.add(f.path); skippedReasons[f.path] = 'changed since';
        } else if (f.state === 'too-large') {
          // Bigger than the per-file cap: its old bytes were never kept, so it cannot be restored.
          if (!restoredSet.has(f.path) && !removedSet.has(f.path)) { skippedSet.add(f.path); skippedReasons[f.path] = 'too-large'; }
        } else if (f.existed && f.backup) {
          const w = safeWriteBackup(cp, f, path.join(cp.dir, f.backup));
          if (w === 'skipped') { if (!restoredSet.has(f.path) && !removedSet.has(f.path)) skippedSet.add(f.path); continue; }
          // The file's permission bits as they were (a script a Bash step deleted comes back executable).
          if (typeof f.mode === 'number') { try { fs.chmodSync(f.path, f.mode & 0o7777); } catch (_) {} }
          restoredSet.add(f.path);
          removedSet.delete(f.path);
        } else if (f.existed === false) {
          // Only a path a complete before-walk PROVED absent is recorded existed:false (rewind used to delete files
          // the capped walk had merely not seen, 12 Dec 2026).
          if (!pathInsideCwd(cp, f.path, false, f)) { if (!restoredSet.has(f.path) && !removedSet.has(f.path)) skippedSet.add(f.path); continue; }
          try { fs.unlinkSync(f.path); removedSet.add(f.path); restoredSet.delete(f.path); } catch (_) {} // unlink removes a link itself, never its target
        } else if (f.state === 'unknown') {
          // Unknown whether it existed, or its old bytes could not be kept: never delete or overwrite it.
          if (!restoredSet.has(f.path) && !removedSet.has(f.path)) skippedSet.add(f.path);
        }
      } catch (e) {
        errors.push(`${f.path}: ${e.message}`);
      }
    }
  }
  // Hunt 61: what rewind itself wrote is not a user edit. Without this, rewinding one more turn back skipped every
  // file the first rewind had restored as 'changed since'.
  const rewritten = new Map();
  for (const p of restoredSet) if (newestPost.has(p)) rewritten.set(newestPost.get(p), [...(rewritten.get(newestPost.get(p)) || []), p]);
  for (const [dir, paths] of rewritten) {
    try {
      const metaFile = path.join(dir, 'meta.json');
      const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8'));
      for (const f of meta.files || []) if (f && paths.includes(f.path)) f.post = { sha256: sha256File(f.path) };
      writeMetaAtomic(metaFile, meta);
    } catch (_) {}
  }
  return { restored: [...restoredSet], removed: [...removedSet], skipped: [...skippedSet], skippedReasons, errors };
}

function removeCheckpoint(conv, id) {
  const all = listCheckpoints(conv);
  const target = all.find((c) => c.id === id || path.basename(c.dir) === id);
  if (!target || !isDirectChild(convRoot(conv), target.dir)) return false;
  try { fs.rmSync(target.dir, { recursive: true, force: true }); return true; } catch (_) { return false; }
}

/**
 * Hunt 43: a chat deleted for good takes its checkpoints (copies of the user's files) with it; moving it to
 * Recently deleted does not. Never in a test without its own AUTOBOT_HOME.
 */
function removeConversation(conv) {
  if (!conv) return false; // never the shared 'default' folder by accident
  if (process.env.NODE_TEST_CONTEXT && !process.env.AUTOBOT_HOME) return false;
  let dir;
  try { dir = convRoot(conv); } catch (_) { return false; }
  if (!isDirectChild(ROOT, dir)) return false;
  pendingPost.delete(String(conv));
  try {
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch (_) { return false; }
}

function computeLineDiff(beforeText, afterText) {
  // Item 96: a final newline ends the last line, it does not start another ("hello\n" is one line, as git counts it).
  const linesOf = (t) => { const s = String(t == null ? '' : t).replace(/\r\n/g, '\n'); if (!s) return []; const l = s.split('\n'); if (s.endsWith('\n')) l.pop(); return l; };
  const a = linesOf(beforeText);
  const b = linesOf(afterText);
  const m = a.length;
  const n = b.length;
  // LCS matrix for reasonably sized source files; prefix/suffix fallback for huge files.
  if (m * n > 400000) {
    let p = 0;
    while (p < m && p < n && a[p] === b[p]) p++;
    let s = 0;
    while (s < (m - p) && s < (n - p) && a[m - 1 - s] === b[n - 1 - s]) s++;
    const lines = [];
    for (let i = 0; i < p; i++) lines.push({ type: 'ctx', oldLine: i + 1, newLine: i + 1, text: a[i] });
    for (let i = p; i < m - s; i++) lines.push({ type: 'del', oldLine: i + 1, newLine: null, text: a[i] });
    for (let j = p; j < n - s; j++) lines.push({ type: 'add', oldLine: null, newLine: j + 1, text: b[j] });
    for (let k = 0; k < s; k++) lines.push({ type: 'ctx', oldLine: m - s + k + 1, newLine: n - s + k + 1, text: a[m - s + k] });
    return { lines, added: Math.max(0, (n - s) - p), removed: Math.max(0, (m - s) - p) };
  }
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (a[i] === b[j]) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
    }
  }
  const lines = [];
  let i = 0; let j = 0;
  let added = 0; let removed = 0;
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      lines.push({ type: 'ctx', oldLine: i + 1, newLine: j + 1, text: a[i] });
      i++; j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      lines.push({ type: 'del', oldLine: i + 1, newLine: null, text: a[i] });
      removed++; i++;
    } else {
      lines.push({ type: 'add', oldLine: null, newLine: j + 1, text: b[j] });
      added++; j++;
    }
  }
  while (i < m) { lines.push({ type: 'del', oldLine: i + 1, newLine: null, text: a[i++] }); removed++; }
  while (j < n) { lines.push({ type: 'add', oldLine: null, newLine: j + 1, text: b[j++] }); added++; }
  return { lines, added, removed };
}

// Compute per-file unified diffs from stored checkpoint pre-states to current disk contents.
function computeTurnDiffs(conv, checkpointId, cwd) {
  const all = listCheckpoints(conv);
  if (!all.length) return [];
  let list = all;
  if (checkpointId && checkpointId !== 'all' && checkpointId !== 'latest') {
    const exact = all.filter((c) => c.id === checkpointId || path.basename(c.dir) === checkpointId || String(c.turn) === String(checkpointId));
    if (exact.length) list = exact;
    else list = [all[all.length - 1]];
  } else if (checkpointId === 'latest') {
    list = [all[all.length - 1]];
  }
  const earliestByPath = new Map();
  for (const cp of list) {
    for (const f of cp.files || []) {
      if (!f || !f.path || earliestByPath.has(f.path)) continue;
      earliestByPath.set(f.path, { cp, f });
    }
  }
  const baseCwd = cwd ? path.resolve(cwd) : '';
  const diffs = [];
  for (const [absPath, { cp, f }] of earliestByPath) {
    let before = '';
    if (f.existed && f.backup) {
      try { before = fs.readFileSync(path.join(cp.dir, f.backup), 'utf8'); } catch (_) { before = ''; }
    }
    const existsNow = fs.existsSync(absPath);
    let after = '';
    if (existsNow) {
      try { after = fs.readFileSync(absPath, 'utf8'); } catch (_) { after = ''; }
    }
    const status = f.state === 'unknown' ? (existsNow ? 'modified' : 'deleted') : !f.existed ? (existsNow ? 'added' : 'deleted') : (existsNow ? 'modified' : 'deleted');
    const relPath = baseCwd && absPath.startsWith(baseCwd + path.sep) ? path.relative(baseCwd, absPath) : path.basename(absPath);
    const d = computeLineDiff(before, after);
    diffs.push({
      path: absPath,
      relPath,
      status,
      added: d.added,
      removed: d.removed,
      lines: d.lines,
    });
  }
  return diffs;
}

const { execFileSync, execFile } = require('child_process');

// ---- Bash / ApplyPatch workspace snapshots ----------------------------------
// Before a Bash step we remember the workspace (a capped walk), the bytes of every file git reports dirty, and the
// blob ids of tracked files. After it we record what changed so restore() can undo it. Hunt 12 Dec 2026: the walk
// caps (2 MB, 1,500 files, depth 6) made files look "new" (and rewind unlinked them), and a file the step deleted or
// moved was never backed up. Now `existed:false` is recorded only for a path the before-walk PROVED absent; anything
// else that cannot be rebuilt is recorded `state:'unknown'` and rewind leaves it alone.
const SNAP_LIMIT = 1500;
const SNAP_MAX_DEPTH = 6;
const SNAP_MAX_FILE = 2 * 1024 * 1024;
const PRE_MAX_FILE = 2 * 1024 * 1024;     // a dirty file up to this size is copied before the step
const PRE_MAX_TOTAL = 32 * 1024 * 1024;   // ...and at most this much in all
const BLOB_MAX_FILES = 2000;
const BLOB_MAX_TOTAL = 64 * 1024 * 1024;
const LS_MAX_ENTRIES = 200000;

function sigOf(st) { return `${st.size}:${Math.floor(st.mtimeMs)}`; }

function nameSet(ents) {
  const s = new Set();
  for (const e of ents) { s.add(e.name); s.add(e.name.toLowerCase()); }
  return s;
}

function listWorkspaceFilesQuick(cwd, limit = SNAP_LIMIT) {
  const out = new Map();
  out.listing = new Map(); // dir -> names, only for a directory listed COMPLETELY
  if (!cwd || !fs.existsSync(cwd)) return out;
  const walk = (dir, depth) => {
    if (depth > SNAP_MAX_DEPTH || out.size >= limit) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; }
    let complete = true;
    for (const e of ents) {
      if (out.size >= limit) { complete = false; break; }
      if (e.isDirectory()) {
        if (!SNAP_SKIP.has(e.name)) walk(path.join(dir, e.name), depth + 1);
      } else if (e.isFile()) {
        const full = path.join(dir, e.name);
        try {
          const st = fs.statSync(full);
          if (st.size <= SNAP_MAX_FILE) out.set(full, sigOf(st));
        } catch (_) {}
      }
    }
    if (complete) out.listing.set(dir, nameSet(ents));
  };
  walk(path.resolve(cwd), 0);
  return out;
}

const SNAP_SKIP = new Set(['node_modules', '.git', 'dist', 'build', 'release', '.next', '.cache', 'venv', '.venv', 'target']);

async function listWorkspaceFilesQuickAsync(cwd, limit = SNAP_LIMIT, { fsp = fs.promises } = {}) {
  const out = new Map();
  out.listing = new Map();
  if (!cwd) return out;
  try { await fsp.access(cwd); } catch (_) { return out; }
  const walk = async (dir, depth) => {
    if (depth > SNAP_MAX_DEPTH || out.size >= limit) return;
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { return; }
    const files = [];
    const dirs = [];
    for (const e of ents) {
      if (e.isDirectory()) { if (!SNAP_SKIP.has(e.name)) dirs.push(path.join(dir, e.name)); } else if (e.isFile()) files.push(path.join(dir, e.name));
    }
    const room = Math.max(0, limit - out.size);
    const sts = await Promise.all(files.slice(0, room).map((full) => fsp.stat(full).then((st) => [full, st], () => null)));
    for (const hit of sts) {
      if (!hit || out.size >= limit) continue;
      const [full, st] = hit;
      if (st.size <= SNAP_MAX_FILE) out.set(full, sigOf(st));
    }
    if (files.length <= room) out.listing.set(dir, nameSet(ents));
    for (const d of dirs) {
      if (out.size >= limit) break;
      await walk(d, depth + 1); // eslint-disable-line no-await-in-loop
    }
  };
  await walk(path.resolve(cwd), 0);
  return out;
}

/** Dirty paths (both ends of a rename) and tracked blob ids, from the raw `git status -z`, `rev-parse --show-toplevel` and `ls-files -s -z`. */
function parseGitCapture(dir, rawStatus, rawTop, rawLs, extra = {}) {
  const dirty = new Set();
  const top = String(rawTop || '').trim();
  let unmapped = false; // git named a top folder the caller's folder could not be placed in
  if (top) {
    // git prints the real path (macOS /var -> /private/var); map it back onto the caller's spelling of cwd.
    // Native first: on Windows git prints the final path (8.3 short names expanded, a `subst` drive resolved), which
    // the JS realpath does not match; the step then recorded no dirty file and a rewind put back HEAD's bytes over
    // the user's uncommitted edits.
    let real = dir;
    try { real = (fs.realpathSync.native || fs.realpathSync)(dir); } catch (_) { try { real = fs.realpathSync(dir); } catch (__) {} }
    const rel = path.relative(top, real);
    let logicalTop = null;
    if (rel === '') logicalTop = dir;
    else if (!rel.startsWith('..') && !path.isAbsolute(rel)) logicalTop = path.resolve(dir, ...rel.split(path.sep).map(() => '..'));
    if (!logicalTop) unmapped = true;
    if (logicalTop) {
      for (const e of parsePorcelainZ(rawStatus)) {
        for (const r of [e.dest, e.orig]) {
          if (!r) continue;
          const abs = path.join(logicalTop, r);
          if (abs === dir || abs.startsWith(dir + path.sep)) dirty.add(abs);
        }
      }
    }
  }
  const blobs = new Map();
  const execs = new Set(); // tracked files git records as executable (100755)
  let n = 0;
  for (const rec of String(rawLs || '').split('\0')) {
    if (!rec) continue;
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const [mode, oid, stage] = rec.slice(0, tab).split(' ');
    if (stage !== '0' || (mode !== '100644' && mode !== '100755')) continue;
    if (++n > LS_MAX_ENTRIES) { blobs.clear(); execs.clear(); break; }
    blobs.set(path.join(dir, rec.slice(tab + 1)), oid);
    if (mode === '100755') execs.add(path.join(dir, rec.slice(tab + 1)));
  }
  // `ls-files -v`: git reports an assume-unchanged (lowercase tag) or skip-worktree (S) file as clean whatever its bytes are,
  // so its blob cannot be trusted; treat it as dirty (copied before the step).
  for (const rec of String(extra.rawLsV || '').split('\0')) {
    if (rec.length < 3) continue;
    const tag = rec[0];
    if ((tag >= 'a' && tag <= 'z') || tag === 'S') dirty.add(path.join(dir, rec.slice(2)));
  }
  // Files whose checked-out bytes may differ from the blob (autocrlf, eol/text/ident/filter attributes): never trusted either.
  const conv = new Set();
  const convAll = extra.autocrlf === true;
  const attrPaths = extra.attrConv instanceof Set ? extra.attrConv : new Set();
  if (convAll || attrPaths.size) {
    for (const fp of blobs.keys()) {
      if (dirty.has(fp)) continue;
      if (convAll || attrPaths.has(path.relative(dir, fp))) conv.add(fp);
    }
  }
  // Unmapped: no dirty path could be read, so a clean-looking blob may be older than the file on disk.
  const gitFailed = !!extra.failed || unmapped;
  if (gitFailed) blobs.clear(); // git could not tell us what is dirty: no blob may be written back over a file
  return { dirty, blobs, conv, gitFailed, execs };
}

const ATTR_NAMES = ['filter', 'eol', 'text', 'ident', 'working-tree-encoding', 'crlf'];
const ATTR_MAX_PATHS = 3000;
/** Paths (relative to the repo folder) that `git check-attr -z` says have a conversion or filter. Never runs a filter program. */
function parseAttrConv(raw) {
  const out = new Set();
  const f = String(raw || '').split('\0');
  for (let i = 0; i + 2 < f.length; i += 3) {
    const v = f[i + 2];
    if (v !== 'unspecified' && v !== 'unset') out.add(f[i]);
  }
  return out;
}
function autocrlfOn(v) { return /^(true|input|yes|on|1)$/i.test(String(v || '').trim()); }
/** Tracked files in the walk, relative to dir, that the attribute check should look at. */
function attrCandidates(dir, stats, rawLs) {
  const out = [];
  for (const rec of String(rawLs || '').split('\0')) {
    const tab = rec.indexOf('\t');
    if (tab < 0) continue;
    const rel = rec.slice(tab + 1);
    if (stats && stats.has(path.join(dir, rel))) { out.push(rel); if (out.length >= ATTR_MAX_PATHS) break; }
  }
  return out;
}
/** A git error that only means "this folder is not a repository" (exit 128 on rev-parse), not a failure. */
function isNotRepo(err) { return !!err && err.status === 128 && !err.killed && !err.signal; }

function finishCapture(dir, stats, parsed, preBytes, preSigs, preModes) {
  return { cwd: dir, at: Date.now(), stats, preBytes, preSigs, preModes: preModes || new Map(), dirty: parsed.dirty, blobs: parsed.blobs, execs: parsed.execs || new Set(), conv: parsed.conv || new Set(), gitFailed: !!parsed.gitFailed };
}

// Copies the pre-step bytes of every dirty or conversion-risk file, within the caps. Sync.
function copyPreBytes(paths, preBytes, preSigs, preModes) {
  let total = 0;
  for (const fp of paths) {
    try {
      const st = fs.lstatSync(fp);
      if (st.isFile() && st.size <= PRE_MAX_FILE && total + st.size <= PRE_MAX_TOTAL) {
        preBytes.set(fp, fs.readFileSync(fp));
        preSigs.set(fp, sigOf(st));
        if (preModes) preModes.set(fp, st.mode & 0o7777);
        total += st.size;
      }
    } catch (_) {}
  }
}

/** Capture lightweight pre-execution snapshot of workspace file stats + small pre-edit contents for Bash/ApplyPatch rewind. */
function captureWorkspaceState(cwd) {
  const dir = cwd ? path.resolve(cwd) : '';
  const stats = listWorkspaceFilesQuick(dir);
  const errs = [];
  const run = (args, input) => {
    try {
      return execFileSync('git', require('./git-safe').safeGitArgs(args, { cwd: dir }), { cwd: dir, encoding: 'utf8', input, timeout: 2500, maxBuffer: 64 * 1024 * 1024, stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'ignore'], windowsHide: true });
    } catch (e) { errs.push({ args, err: e }); return ''; }
  };
  let parsed;
  if (!dir) parsed = parseGitCapture('', '', '', '');
  else {
    const por = run(['status', '--porcelain=v1', '-z', '-uall', '--', '.']);
    const top = run(['rev-parse', '--show-toplevel']);
    const ls = run(['ls-files', '-s', '-z', '--', '.']);
    const lsv = run(['ls-files', '-v', '-z', '--', '.']);
    const cfg = run(['config', '--get', 'core.autocrlf']);
    const cands = attrCandidates(dir, stats, ls);
    const attr = cands.length ? run(['check-attr', '-z', '--stdin', ...ATTR_NAMES], cands.join('\0') + '\0') : '';
    const notRepo = errs.some((x) => x.args[0] === 'rev-parse' && isNotRepo(x.err));
    // `git config --get` exits 1 when the key is unset: that is an answer, not a failure.
    const failed = !notRepo && errs.some((x) => !(x.args[0] === 'config' && x.err && x.err.status === 1 && !x.err.killed && !x.err.signal));
    parsed = parseGitCapture(dir, por, top, ls, { rawLsV: lsv, autocrlf: autocrlfOn(cfg), attrConv: parseAttrConv(attr), failed });
  }
  const preBytes = new Map();
  const preSigs = new Map();
  const preModes = new Map();
  copyPreBytes([...parsed.dirty, ...(parsed.conv || [])], preBytes, preSigs, preModes);
  return finishCapture(dir, stats, parsed, preBytes, preSigs, preModes);
}

// ---- Async snapshots (item 70) ----------------------------------------------
// Every Bash call took a snapshot before and after: up to 1,500 synchronous stat
// calls plus a synchronous `git status`, each time on the main thread. On
// Windows (slow process start, Defender scanning each file) that froze the
// window during busy turns. These do the same work without blocking.
function gitAsync(args, dir, timeout = 2500) {
  return new Promise((resolve, reject) => {
    try {
      execFile('git', require('./git-safe').safeGitArgs(args, { cwd: dir }), { cwd: dir, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(String(out || ''))));
    } catch (e) { reject(e); }
  });
}
function gitStatusAsync(dir, timeout = 2500) { return gitAsync(['status', '--porcelain=v1', '-z', '-uall', '--', '.'], dir, timeout); }
function gitTopAsync(dir, timeout = 2500) { return gitAsync(['rev-parse', '--show-toplevel'], dir, timeout); }
function gitLsAsync(dir, timeout = 2500) { return gitAsync(['ls-files', '-s', '-z', '--', '.'], dir, timeout); }
function gitLsVAsync(dir, timeout = 2500) { return gitAsync(['ls-files', '-v', '-z', '--', '.'], dir, timeout); }
function gitAutocrlfAsync(dir, timeout = 2500) { return gitAsync(['config', '--get', 'core.autocrlf'], dir, timeout); }
function gitAttrAsync(dir, rels, timeout = 2500) {
  return new Promise((resolve, reject) => {
    try {
      const c = execFile('git', require('./git-safe').safeGitArgs(['check-attr', '-z', '--stdin', ...ATTR_NAMES], { cwd: dir }), { cwd: dir, encoding: 'utf8', timeout, windowsHide: true, maxBuffer: 64 * 1024 * 1024 }, (err, out) => (err ? reject(err) : resolve(String(out || ''))));
      c.stdin.on('error', () => {});
      c.stdin.end(rels.join('\0') + '\0');
    } catch (e) { reject(e); }
  });
}

/** captureWorkspaceState without blocking: same result shape. */
async function captureWorkspaceStateAsync(cwd, { fsp = fs.promises, gitStatus = gitStatusAsync, gitTop = gitTopAsync, gitLs = gitLsAsync, gitLsV = gitLsVAsync, gitAutocrlf = gitAutocrlfAsync, gitAttr = gitAttrAsync } = {}) {
  const dir = cwd ? path.resolve(cwd) : '';
  const errs = [];
  const soft = (name, p) => p.catch((e) => { errs.push({ name, err: e }); return ''; });
  const [stats, por, top, ls, lsv, cfg] = await Promise.all([
    listWorkspaceFilesQuickAsync(dir, SNAP_LIMIT, { fsp }),
    dir ? soft('status', gitStatus(dir)) : Promise.resolve(''),
    dir ? soft('top', gitTop(dir)) : Promise.resolve(''),
    dir ? soft('ls', gitLs(dir)) : Promise.resolve(''),
    dir ? soft('lsv', gitLsV(dir)) : Promise.resolve(''),
    dir ? soft('config', gitAutocrlf(dir)) : Promise.resolve(''),
  ]);
  let parsed;
  if (!dir) parsed = parseGitCapture('', '', '', '');
  else {
    const cands = attrCandidates(dir, stats, ls);
    const attr = cands.length ? await soft('attr', gitAttr(dir, cands)) : '';
    const notRepo = errs.some((x) => x.name === 'top' && isNotRepo(x.err));
    const failed = !notRepo && errs.some((x) => !(x.name === 'config' && x.err && x.err.code === 1 && !x.err.killed && !x.err.signal));
    parsed = parseGitCapture(dir, por, top, ls, { rawLsV: lsv, autocrlf: autocrlfOn(cfg), attrConv: parseAttrConv(attr), failed });
  }
  const preBytes = new Map();
  const preSigs = new Map();
  const preModes = new Map();
  let total = 0;
  for (const fp of [...parsed.dirty, ...(parsed.conv || [])]) { // the budget is spent in order, before the awaits, so it is deterministic
    let st;
    try { st = await fsp.lstat(fp); } catch (_) { continue; } // eslint-disable-line no-await-in-loop
    if (!st.isFile() || st.size > PRE_MAX_FILE || total + st.size > PRE_MAX_TOTAL) continue;
    total += st.size;
    try { preBytes.set(fp, await fsp.readFile(fp)); preSigs.set(fp, sigOf(st)); preModes.set(fp, st.mode & 0o7777); } catch (_) {} // eslint-disable-line no-await-in-loop
  }
  return finishCapture(dir, stats, parsed, preBytes, preSigs, preModes);
}

/** snapshotWorkspaceChanges with the after-walk done without blocking. */
async function snapshotWorkspaceChangesAsync(conv, turn, cwd, beforeState, { fsp = fs.promises } = {}) {
  if (!beforeState || !cwd) return [];
  const afterStats = await listWorkspaceFilesQuickAsync(cwd, SNAP_LIMIT, { fsp });
  return snapshotWorkspaceChanges(conv, turn, cwd, beforeState, afterStats);
}

/** true: a complete before-walk shows the path was not there; false: it was; null: the walk cannot say. */
function wasAbsentBefore(before, fp) {
  const listing = before.stats && before.stats.listing;
  if (!listing) return null;
  const rel = path.relative(before.cwd, fp);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  const segs = rel.split(path.sep);
  let cur = before.cwd;
  for (let i = 0; i < segs.length; i++) {
    const names = listing.get(cur);
    if (!names) return null;
    if (!names.has(segs[i]) && !names.has(segs[i].toLowerCase())) return true;
    if (i === segs.length - 1) return false;
    cur = path.join(cur, segs[i]);
  }
  return null;
}

// Old bytes of tracked, clean files in one `git cat-file --batch` run. Returns Map(oid -> Buffer).
function readBlobs(cwd, oids) {
  const out = new Map();
  const ids = [...new Set(oids)].slice(0, BLOB_MAX_FILES);
  if (!ids.length) return out;
  let buf;
  try {
    buf = execFileSync('git', require('./git-safe').safeGitArgs(['cat-file', '--batch'], { cwd }), { cwd, input: ids.join('\n') + '\n', maxBuffer: 256 * 1024 * 1024, timeout: 20000, stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  } catch (_) { return out; }
  let pos = 0;
  let total = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(0x0a, pos);
    if (nl < 0) break;
    const parts = buf.slice(pos, nl).toString('utf8').split(' ');
    pos = nl + 1;
    if (parts[1] !== 'blob') continue;
    const size = Number(parts[2]);
    if (!Number.isFinite(size) || pos + size > buf.length) break;
    if (total + size <= BLOB_MAX_TOTAL) { out.set(parts[0], buf.slice(pos, pos + size)); total += size; }
    pos += size + 1;
  }
  return out;
}

/** Record any workspace files created, modified, deleted or moved by a Bash/ApplyPatch turn so restore() reverts them cleanly. */
function snapshotWorkspaceChanges(conv, turn, cwd, beforeState, afterStatsIn) {
  if (!beforeState || !cwd) return [];
  const afterStats = afterStatsIn instanceof Map ? afterStatsIn : listWorkspaceFilesQuick(cwd);
  const before = beforeState;
  const beforeStats = before.stats || new Map();
  const preBytes = before.preBytes || new Map();
  const preSigs = before.preSigs || new Map();
  const dirtySet = before.dirty || new Set(preBytes.keys());
  const blobs = before.gitFailed ? new Map() : (before.blobs || new Map());
  const convSet = before.conv || new Set();
  const blobOk = (fp) => !preBytes.has(fp) && !dirtySet.has(fp) && !convSet.has(fp) && blobs.has(fp);

  // 1. Which paths changed, and how.
  const cand = new Map(); // abs path -> 'appeared' | 'changed' | 'deleted'
  const nowSig = (fp) => { try { return sigOf(fs.lstatSync(fp)); } catch (e) { return e && e.code === 'ENOENT' ? null : undefined; } };
  for (const [fp, sig] of afterStats.entries()) {
    const prev = beforeStats.get(fp);
    if (!prev) cand.set(fp, 'appeared');
    else if (prev !== sig) cand.set(fp, 'changed');
  }
  // The after-walk is capped too: a path the before-walk saw but the after-walk did not may be deleted, moved or merely cut off.
  for (const [fp, prev] of beforeStats.entries()) {
    if (afterStats.has(fp) || cand.has(fp)) continue;
    const s = nowSig(fp);
    if (s === null) cand.set(fp, 'deleted'); else if (s && s !== prev) cand.set(fp, 'changed');
  }
  for (const [fp, prev] of preSigs.entries()) {
    if (cand.has(fp)) continue;
    const s = nowSig(fp);
    if (s === null) cand.set(fp, 'deleted'); else if (s && s !== prev) cand.set(fp, 'changed');
  }
  if (!cand.size) return [];

  // 2. Old bytes: a dirty file's copy, else the blob of a tracked file that was clean.
  const wantBlob = [];
  for (const fp of cand.keys()) {
    if (blobOk(fp)) wantBlob.push(blobs.get(fp));
  }
  const blobBytes = wantBlob.length ? readBlobs(cwd, wantBlob) : new Map();
  const oldBytes = (fp) => {
    if (preBytes.has(fp)) return preBytes.get(fp);
    if (blobOk(fp) && blobBytes.has(blobs.get(fp))) return blobBytes.get(blobs.get(fp));
    return null;
  };

  const dir = snapDir(conv, turn);
  fs.mkdirSync(dir, { recursive: true });
  const metaFile = path.join(dir, 'meta.json');
  let meta = { id: path.basename(dir), conv: conv || 'default', turn, at: new Date().toISOString(), cwd: path.resolve(cwd), files: [] };
  const isNewTurn = !fs.existsSync(metaFile);
  try { meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')); } catch (_) {}
  if (!meta.cwd) meta.cwd = path.resolve(cwd);
  const changed = [];
  let touched = false;
  const preModes = before.preModes || new Map();
  const execs = before.execs || new Set();
  // Hunt 43: what the step left on disk (rewind skips the file if it changes again later) and the old mode bits.
  const postOf = (fp) => { const s = nowSig(fp); return s === null ? { absent: true } : (s ? { sig: s } : null); };
  const modeOf = (fp) => (preBytes.has(fp) ? preModes.get(fp) : (blobOk(fp) ? (execs.has(fp) ? 0o755 : 0o644) : undefined));
  const pend = pendingPost.get(String(conv || 'default'));
  for (const [fp, kind] of cand.entries()) {
    const abs = path.resolve(fp);
    const post = postOf(fp);
    if (pend) pend.delete(abs); // this step's state is newer than a tool write still waiting for its post state
    const prior = meta.files.find((f) => f.path === abs);
    if (prior) { // the first pre-change state wins; the post state is now the step's
      if (post) { prior.post = post; touched = true; } else if (prior.post) { delete prior.post; touched = true; }
      continue;
    }
    const bytes = oldBytes(fp);
    let rec;
    if (bytes) {
      const backup = backupName(meta.files.length, abs);
      fs.writeFileSync(path.join(dir, backup), bytes);
      rec = { path: abs, backup, existed: true };
      const mode = modeOf(fp);
      if (typeof mode === 'number') rec.mode = mode;
    } else if (kind === 'appeared' && wasAbsentBefore(before, fp) === true && !dirtySet.has(fp) && !blobs.has(fp) && !(before.blobs && before.blobs.has(fp))) {
      rec = { path: abs, backup: null, existed: false };
    } else {
      rec = { path: abs, backup: null, existed: null, state: 'unknown' };
    }
    if (post) rec.post = post;
    meta.files.push(rec);
    changed.push(rec);
  }
  if (changed.length || touched) {
    const tmpMeta = `${metaFile}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmpMeta, JSON.stringify(meta, null, 2));
    fs.renameSync(tmpMeta, metaFile);
    if (isNewTurn) pruneConversation(conv);
  }
  return changed;
}

module.exports = { MAX_FILE_BYTES, backupName, pruneConversation, ROOT, safeSeg, snapshotFile, notePostWrite, capturePostWrites, removeConversation, listCheckpoints, restore, removeCheckpoint, computeTurnDiffs, computeLineDiff, snapDir, captureWorkspaceState, snapshotWorkspaceChanges, listWorkspaceFilesQuick, listWorkspaceFilesQuickAsync, captureWorkspaceStateAsync, snapshotWorkspaceChangesAsync };
