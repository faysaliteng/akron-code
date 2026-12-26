'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const wt = require('worker_threads');
const astChunker = require('./ast-chunker');
const embedder = require('./embedder');
const { isSensitivePath } = require('./secret-paths');

const INDEX_DIR = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'indexes');
// Never source, at any depth (the same three the workspace watcher ignores everywhere).
const SKIP_DIRS_ANYWHERE = new Set(['.git', 'node_modules', '__pycache__']);
// Build output, caches and virtualenvs by convention: skipped at the project root only, so real
// source such as src/build/ or lib/vendor/ is indexed (re-hunt 41). Deeper copies are skipped
// when a .gitignore says so.
const SKIP_DIRS_AT_ROOT = new Set([
  'dist', 'build', 'release', 'out', '.next', '.nuxt', '.cache', 'coverage', 'venv', '.venv', 'target', 'vendor',
]);
function skipDir(name, atRoot) {
  return SKIP_DIRS_ANYWHERE.has(name) || (atRoot && SKIP_DIRS_AT_ROOT.has(name));
}
const TEXT_EXT = /\.(js|jsx|mjs|cjs|ts|tsx|py|go|rs|java|kt|swift|c|cpp|h|hpp|rb|php|css|scss|html|md|json|yaml|yml|toml|sql|sh)$/i;
const MAX_FILE_BYTES = 1024 * 1024; // 1 MB
const SCHEMA_VERSION = '2';

const { getSqlJs } = require('../sqljs');
// Node's own SQLite when the runtime has it (Electron 35+, Node 22.13+); sql.js otherwise.
const { nativeSqlite, openNative } = require('./native-sqlite');

function sha1(s) {
  return crypto.createHash('sha1').update(String(s || '')).digest('hex');
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Translate one .gitignore pattern to a rule { re, negate, dirOnly, base }, or null for a blank line or
 * comment. base is the folder (relative to the project root, '' for the root) whose ignore file holds it:
 * the pattern matches paths relative to that folder, as git does for a nested .gitignore.
 */
function compileIgnoreLine(raw, base = '') {
  const rule = compileIgnorePattern(raw);
  // base must be a string: rules.map(compileIgnoreLine) passes the array index as the 2nd argument.
  if (rule) rule.base = typeof base === 'string' ? base.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : '';
  return rule;
}

function compileIgnorePattern(raw) {
  let line = String(raw || '').replace(/\r$/, '');
  line = line.replace(/(?<!\\)\s+$/, '');
  if (!line || line.startsWith('#')) return null;
  let negate = false;
  if (line.startsWith('!')) { negate = true; line = line.slice(1); }
  else if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
  let dirOnly = false;
  if (line.endsWith('/')) { dirOnly = true; line = line.replace(/\/+$/, ''); }
  line = line.replace(/^\.\//, '');
  if (!line) return null;
  const anchored = line.includes('/');
  line = line.replace(/^\/+/, '');
  let re = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (c === '*') {
      if (line[i + 1] === '*') {
        const atStart = i === 0 || line[i - 1] === '/';
        if (atStart && line[i + 2] === '/') { re += '(?:.*/)?'; i += 2; continue; }
        if (atStart && i + 2 >= line.length) { re += '.*'; i += 1; continue; }
        re += '[^/]*'; i += 1; continue;
      }
      re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const close = line.indexOf(']', i + 2);
      if (close < 0) { re += '\\['; continue; }
      let cls = line.slice(i + 1, close);
      if (cls[0] === '!') cls = '^' + cls.slice(1);
      re += '[' + cls.replace(/\\/g, '\\\\') + ']';
      i = close;
    } else if (c === '\\' && i + 1 < line.length) {
      i++;
      re += line[i].replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    } else re += c.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  }
  try {
    return { negate, dirOnly, re: new RegExp((anchored ? '^' : '^(?:.*/)?') + re + '$') };
  } catch (_) { return null; }
}

function readIgnoreFile(fp, base = '') {
  const rules = [];
  try {
    const st = fs.lstatSync(fp);
    if (!st.isFile() || st.size > 1024 * 1024) return rules;
    for (const raw of fs.readFileSync(fp, 'utf8').split('\n')) {
      const rule = compileIgnoreLine(raw, base);
      if (rule) rules.push(rule);
    }
  } catch (_) {}
  return rules;
}

/** The repository's own exclude file (.git/info/exclude; for a worktree, the one in the common git dir). */
function gitExcludePath(root) {
  const dotGit = path.join(root, '.git');
  try {
    const st = fs.lstatSync(dotGit);
    let gitDir = null;
    if (st.isDirectory()) gitDir = dotGit;
    else if (st.isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(dotGit, 'utf8'));
      if (m) gitDir = path.resolve(root, m[1].trim());
    }
    if (!gitDir) return null;
    try {
      const common = fs.readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
      if (common) gitDir = path.resolve(gitDir, common);
    } catch (_) {}
    return path.join(gitDir, 'info', 'exclude');
  } catch (_) { return null; }
}

/** The root's rules, lowest priority first: .git/info/exclude, .gitignore, .akronignore. */
function loadIgnorePatterns(cwd) {
  const ex = gitExcludePath(cwd);
  return [
    ...(ex ? readIgnoreFile(ex, '') : []),
    ...readIgnoreFile(path.join(cwd, '.gitignore'), ''),
    ...readIgnoreFile(path.join(cwd, '.akronignore'), ''),
  ];
}

/** Rules from the ignore files of one folder below the root (relDir), matched relative to it. */
function loadDirIgnorePatterns(absDir, relDir) {
  return [...readIgnoreFile(path.join(absDir, '.gitignore'), relDir), ...readIgnoreFile(path.join(absDir, '.akronignore'), relDir)];
}

/** Does the last matching rule ignore exactly this path (its parents are not looked at)? */
function ignoredAt(sub, patterns, dir) {
  let ignored = false;
  for (const r of patterns) {
    if (!r || !r.re) continue;
    if (r.dirOnly && !dir) continue;
    let target = sub;
    if (r.base) {
      if (!sub.startsWith(`${r.base}/`)) continue;
      target = sub.slice(r.base.length + 1);
    }
    if (r.re.test(target)) ignored = !r.negate;
  }
  return ignored;
}

/**
 * gitignore semantics: the last matching rule wins, `!` re-includes, a trailing `/` matches directories only,
 * a pattern with a slash is anchored to its ignore file's folder, a nested ignore file's rules apply below
 * its folder only, and nothing inside an ignored directory can be re-included.
 * relPath is a file unless isDir is true.
 */
function isIgnored(relPath, patterns, isDir = false) {
  const parts = String(relPath || '').replace(/\\/g, '/').split('/').filter(Boolean);
  if (!parts.length || !patterns || !patterns.length) return false;
  for (let n = 1; n <= parts.length; n++) {
    if (ignoredAt(parts.slice(0, n).join('/'), patterns, n < parts.length || isDir)) return true;
  }
  return false;
}

/** All rules that apply to one file: the root's, then each parent folder's ignore files (cached per dir). */
function rulesForFile(root, rel, cache) {
  if (!cache.has('')) cache.set('', loadIgnorePatterns(root));
  let rules = cache.get('');
  const parts = rel.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const d = parts.slice(0, i).join('/');
    if (!cache.has(d)) cache.set(d, loadDirIgnorePatterns(path.join(root, d), d));
    const extra = cache.get(d);
    if (extra.length) rules = rules.concat(extra);
  }
  return rules;
}

/** Chunks for a file the AST chunker returned none for: the whole text, split by size (the tail is never dropped). */
function fallbackChunks(content, parsed) {
  const endLine = Math.max(1, (parsed.lines || []).length);
  return astChunker.splitChunkText(content, 1, endLine).map((p) => ({
    startLine: p.startLine,
    endLine: p.endLine,
    symbol: '',
    breadcrumb: '',
    calls: [],
    text: p.text,
    sha256: sha256(Buffer.from(p.text)),
  }));
}

function extractSymbolsAndImports(content, filePathOrExt = '.js') {
  return astChunker.parseFile(content, filePathOrExt);
}

function tokenize(text) {
  return embedder.splitCodeTokens(text);
}

function dbPathFor(cwd, indexDir = INDEX_DIR) {
  return path.join(indexDir, `${sha1(path.resolve(cwd))}.db`);
}

function ensureSchema(db) {
  let ver = '';
  try {
    const m = db.prepare("SELECT value FROM meta WHERE key = 'schema_version' LIMIT 1");
    if (m.step()) ver = String(m.getAsObject().value || '');
    m.free();
  } catch (_) {}

  if (ver && ver !== SCHEMA_VERSION) {
    try {
      db.run('DROP TABLE IF EXISTS chunks; DROP TABLE IF EXISTS files;');
    } catch (_) {}
  }

  db.run(`
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE IF NOT EXISTS files (
      path TEXT PRIMARY KEY,
      sha256 TEXT NOT NULL,
      mtime_ms INTEGER NOT NULL,
      symbols_json TEXT NOT NULL,
      imports_json TEXT NOT NULL,
      exports_json TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      file_path TEXT NOT NULL,
      start_line INTEGER NOT NULL,
      end_line INTEGER NOT NULL,
      symbol TEXT NOT NULL DEFAULT '',
      breadcrumb TEXT NOT NULL DEFAULT '',
      calls_json TEXT NOT NULL DEFAULT '[]',
      chunk_sha256 TEXT NOT NULL DEFAULT '',
      text TEXT NOT NULL,
      vec_json TEXT NOT NULL,
      dense_vec_json TEXT DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_chunks_file ON chunks(file_path);
    CREATE INDEX IF NOT EXISTS idx_chunks_sha ON chunks(chunk_sha256);
    CREATE TABLE IF NOT EXISTS embedding_cache (
      chunk_sha256 TEXT NOT NULL,
      model TEXT NOT NULL,
      vec_json TEXT NOT NULL,
      PRIMARY KEY (chunk_sha256, model)
    );
  `);
  if (readMeta(db, 'schema_version') !== SCHEMA_VERSION) db.run("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)", [SCHEMA_VERSION]);
}

// Open indexes stay in memory between calls (Gemini audit, claim 9): every
// search used to read the whole database from disk, rebuild, write the whole
// database back even when nothing changed, then read it again to search.
// Now a project's index is read once, written only when its contents changed,
// and one index pass runs at a time per project.
//
// Re-hunt 41: the engine below (walk, chunking, SQLite, scoring) runs in a worker thread
// (codebase-index-worker.js), never in Electron's main process. Its operations are synchronous,
// so a database handle is never held across an await and the MAX_OPEN eviction can never close
// a handle that is in use. Embedding (network) stays on the calling side.
const _open = new Map(); // dbFile -> { db, mtimeMs, mem }
const _locks = new Map(); // dbFile -> Promise
const MAX_OPEN = 4;
const MAX_MEM = 2; // parsed search caches kept (the most recently used indexes)
let _SQL; // engine: undefined until engineReady(); null on native SQLite, else the sql.js module
let _memBuilds = 0;

function fileMtime(f) { try { return fs.statSync(f).mtimeMs; } catch (_) { return 0; } }

function openDb(dbFile) {
  const SQL = _SQL;
  const cached = _open.get(dbFile);
  const onDisk = fileMtime(dbFile);
  // Reuse the open copy unless another process (the CLI) wrote the file since.
  if (cached && (!onDisk || cached.mtimeMs === onDisk)) {
    _open.delete(dbFile); _open.set(dbFile, cached); // most recently used last
    return cached.db;
  }
  if (cached) { try { cached.db.close(); } catch (_) {} _open.delete(dbFile); }
  let db;
  if (!SQL) {
    // Native: the database stays in its file; only changed pages are written.
    db = openNative(dbFile);
  } else if (onDisk) {
    try { db = new SQL.Database(fs.readFileSync(dbFile)); } catch (_) { db = new SQL.Database(); }
  } else {
    db = new SQL.Database();
  }
  _open.set(dbFile, { db, mtimeMs: SQL ? onDisk : fileMtime(dbFile), mem: null });
  while (_open.size > MAX_OPEN) {
    const [oldest, entry] = _open.entries().next().value;
    try { entry.db.close(); } catch (_) {}
    _open.delete(oldest);
  }
  return db;
}

function withLock(key, fn) {
  const prev = _locks.get(key) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  _locks.set(key, run.catch(() => {}));
  return run;
}

function totalChanges(db) {
  try { const r = db.exec('SELECT total_changes()'); return Number(r && r[0] && r[0].values[0][0]) || 0; } catch (_) { return 0; }
}

function setMeta(db, key, value) {
  if (readMeta(db, key) === String(value)) return; // unchanged: no write, so no save
  db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key, String(value)]);
}

function engineCloseAll() {
  for (const { db } of _open.values()) { try { db.close(); } catch (_) {} }
  _open.clear();
  return { ok: true };
}

function saveDbAtomic(db, dbFile) {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true, mode: 0o700 });
  const data = Buffer.from(db.export());
  const tmp = `${dbFile}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  fs.renameSync(tmp, dbFile);
}

/**
 * What a pass does with the dense vectors (re-hunt 41 builds on round 40's "names no embedder" rule):
 *   keep  - embedConfig absent or null (live watcher, turn retrieval, readIndex), or 'auto' / a config
 *           that resolves to no embedder right now (Ollama down, no key): the recorded model and its
 *           vectors stay; changed chunks are refilled from that model's cache only. A failed probe
 *           never wipes anything.
 *   off   - an explicit choice of none: 'auto' with settings.mode 'off', false, 'off', or a config
 *           with enabled:false or mode:'off'. The vectors are dropped.
 *   model - an embedder was chosen: a different model than the recorded one rebuilds the vectors.
 */
async function resolveDenseIntent(embedConfig, embedSettings, fetchImpl) {
  if (embedConfig === undefined || embedConfig === null) return { kind: 'keep' };
  if (embedConfig === false || embedConfig === 'off') return { kind: 'off' };
  let cfg = null;
  if (embedConfig === 'auto') {
    const mode = String((embedSettings && embedSettings.mode) || 'auto').toLowerCase();
    if (mode === 'off') return { kind: 'off' };
    cfg = await embedder.resolveAutoEmbedConfig({ settings: embedSettings, fetchImpl });
  } else if (typeof embedConfig === 'object') {
    if (embedConfig.enabled === false || String(embedConfig.mode || '').toLowerCase() === 'off') return { kind: 'off' };
    cfg = embedder.resolveEmbedConfig(embedConfig);
  } else {
    return { kind: 'keep' };
  }
  const modelId = embedder.embedModelId(cfg);
  if (!modelId) return { kind: 'keep' };
  return { kind: 'model', cfg, modelId };
}

function readMeta(db, key) {
  try {
    const m = db.prepare('SELECT value FROM meta WHERE key = ? LIMIT 1');
    m.bind([key]);
    const v = m.step() ? String(m.getAsObject().value || '') : null;
    m.free();
    return v;
  } catch (_) { return null; }
}

// ---------------------------------------------------------------------------------------------
// Engine: runs in the index worker thread (or in-process when no worker can start). Every
// operation is synchronous and opens its database itself.

async function engineReady() {
  if (_SQL !== undefined) return;
  _SQL = nativeSqlite() ? null : await getSqlJs();
}

/** Run fn(db, isNew) in one write: one transaction on native SQLite, one atomic save on sql.js. */
function inWrite(dbFile, fn) {
  const isNew = !fileMtime(dbFile);
  const db = openDb(dbFile);
  const before = totalChanges(db);
  if (db.native) db.run('BEGIN');
  let result;
  try {
    result = fn(db, isNew);
    if (db.native) db.run('COMMIT');
  } catch (e) {
    if (db.native) { try { db.run('ROLLBACK'); } catch (_) {} }
    throw e;
  }
  const changed = isNew || totalChanges(db) > before;
  if (changed && !db.native) saveDbAtomic(db, dbFile);
  const entry = _open.get(dbFile);
  if (entry) {
    if (changed) entry.mem = null; // the parsed search cache is stale
    entry.mtimeMs = fileMtime(dbFile);
  }
  return { result, changed };
}

/** Store one file's rows: symbols, imports, exports and its chunks with sparse vectors (dense filled later). */
function storeFile(db, rel, buf, hash, mtime) {
  const content = buf.toString('utf8');
  const parsed = astChunker.parseFile(content, rel);
  const chunks = parsed.chunks && parsed.chunks.length ? parsed.chunks : fallbackChunks(content, parsed);
  db.run(
    'INSERT OR REPLACE INTO files (path, sha256, mtime_ms, symbols_json, imports_json, exports_json) VALUES (?, ?, ?, ?, ?, ?)',
    [rel, hash, mtime, JSON.stringify(parsed.symbols), JSON.stringify(parsed.imports), JSON.stringify(parsed.exports)]
  );
  db.run('DELETE FROM chunks WHERE file_path = ?', [rel]);
  for (const ch of chunks) {
    const embedText = ch.breadcrumb ? `${rel} ${ch.breadcrumb}\n${ch.text}` : `${rel}\n${ch.text}`;
    db.run(
      'INSERT INTO chunks (file_path, start_line, end_line, symbol, breadcrumb, calls_json, chunk_sha256, text, vec_json, dense_vec_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [rel, ch.startLine, ch.endLine, ch.symbol || '', ch.breadcrumb || '', JSON.stringify(ch.calls || []), ch.sha256 || '', ch.text, JSON.stringify(embedder.embedSparse384(embedText)), '']
    );
  }
}

function dropFile(db, rel) {
  db.run('DELETE FROM files WHERE path = ?', [rel]);
  db.run('DELETE FROM chunks WHERE file_path = ?', [rel]);
}

function countRows(db, sql) {
  const st = db.prepare(sql);
  const n = st.step() ? Number(st.getAsObject().n) || 0 : 0;
  st.free();
  return n;
}

/** The full walk: index new and changed files; drop the ones gone (only when the walk was complete). */
function walkPass(db, root, maxFiles, out) {
  const existing = new Map();
  const stmt = db.prepare('SELECT path, sha256, mtime_ms FROM files');
  while (stmt.step()) { const row = stmt.getAsObject(); existing.set(row.path, row); }
  stmt.free();

  const seenPaths = new Set();
  const hashes = [];
  const native = require('../native/files');
  const walk = (dir, relBase, rules, entries) => {
    if (!entries) { try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (_) { return; } }
    // A nested .gitignore / .akronignore applies below its own folder (the root's are already loaded).
    if (relBase && entries.some((e) => (e.name === '.gitignore' || e.name === '.akronignore') && e.isFile())) {
      const extra = loadDirIgnorePatterns(dir, relBase);
      if (extra.length) rules = rules.concat(extra);
    }
    const wanted = []; // what of this folder is looked at, so that Rust can read all of it at once
    for (const ent of entries) {
      if (ent.name === '.git' || ent.name === '.' || ent.name === '..') continue;
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name;
      const abs = path.join(dir, ent.name);
      // Dirents are not followed: a symlinked file or folder is neither a file nor a directory here.
      if (ent.isDirectory()) {
        if (!skipDir(ent.name, !relBase) && !ignoredAt(rel, rules, true)) wanted.push({ rel, abs, folder: true });
      } else if (ent.isFile()) {
        if (!TEXT_EXT.test(ent.name) || ignoredAt(rel, rules, false)) continue;
        if (isSensitivePath(rel)) continue; // credentials never reach the index or an embedder
        wanted.push({ rel, abs });
      }
    }
    const lists = native.listNow(wanted.filter((w) => w.folder).map((w) => w.abs));
    const stats = native.statsNow(wanted.filter((w) => !w.folder).map((w) => w.abs));
    let nthFolder = 0; let nthFile = 0;
    for (const { rel, abs, folder } of wanted) {
      if (out.truncated) return;
      if (folder) {
        const list = lists && lists[nthFolder++];
        if (list !== null || !lists) walk(abs, rel, rules, list || undefined);
      } else {
        if (seenPaths.size >= maxFiles) { out.truncated = true; return; }
        let mtime; let size;
        if (stats) { mtime = stats[2 * nthFile]; size = stats[2 * nthFile++ + 1]; } else {
          let st;
          try { st = fs.lstatSync(abs); } catch (_) { continue; }
          mtime = st.mtimeMs; size = st.isFile() ? st.size : -1;
        }
        if (size < 0 || size > MAX_FILE_BYTES) continue;
        seenPaths.add(rel);
        mtime = Math.floor(mtime);
        const prev = existing.get(rel);
        if (prev && prev.mtime_ms === mtime) {
          out.skippedUnchanged++;
          hashes.push(`${rel}:${prev.sha256}`);
          continue;
        }
        let buf;
        try { buf = fs.readFileSync(abs); } catch (_) { continue; }
        const hash = sha256(buf);
        hashes.push(`${rel}:${hash}`);
        if (prev && prev.sha256 === hash) {
          db.run('UPDATE files SET mtime_ms = ? WHERE path = ?', [mtime, rel]);
          out.skippedUnchanged++;
          continue;
        }
        storeFile(db, rel, buf, hash, mtime);
        out.indexed++;
      }
    }
  };
  walk(root, '', loadIgnorePatterns(root));

  // A walk cut off at maxFiles did not look at the rest: those files are not "removed".
  if (!out.truncated) {
    for (const oldPath of existing.keys()) {
      if (!seenPaths.has(oldPath)) { dropFile(db, oldPath); out.removed++; }
    }
  }
  hashes.sort();
  out.merkleRoot = sha1(hashes.join('\n'));
  setMeta(db, 'merkle_root', out.merkleRoot);
  out.totalFiles = out.truncated ? countRows(db, 'SELECT COUNT(*) AS n FROM files') : seenPaths.size;
}

function refillFromCache(db, model) {
  db.run(`UPDATE chunks SET dense_vec_json = (SELECT vec_json FROM embedding_cache ec WHERE ec.chunk_sha256 = chunks.chunk_sha256 AND ec.model = ?)
          WHERE COALESCE(dense_vec_json, '') = '' AND EXISTS (SELECT 1 FROM embedding_cache ec WHERE ec.chunk_sha256 = chunks.chunk_sha256 AND ec.model = ?)`, [model, model]);
}

/**
 * Hunt 53: embedding_cache was never pruned, so it grew with every edit (old chunk hashes) and every model change.
 * After a pass, drop the rows no indexed chunk references any more and, when a model is current, the rows of
 * other models (a vector of another model lives in another space and is never read again by this index).
 * Returns the number of rows removed.
 */
// The cache is per model on purpose (switching back to a recent model is served from it, no re-embedding), so the
// prune keeps the vectors of the few most recently used models and drops the rest, plus every chunk no longer indexed.
const EMBED_CACHE_MODELS_KEPT = 3;
function pruneEmbeddingCache(db, currentModel) {
  const before = countRows(db, 'SELECT COUNT(*) AS n FROM embedding_cache');
  if (!before) return 0;
  db.run('DELETE FROM embedding_cache WHERE chunk_sha256 NOT IN (SELECT DISTINCT chunk_sha256 FROM chunks)');
  let recent = [];
  try { recent = JSON.parse(readMeta(db, 'embed_models_recent') || '[]'); } catch (_) { recent = []; }
  if (!Array.isArray(recent)) recent = [];
  if (currentModel) recent = [currentModel, ...recent.filter((m) => m && m !== currentModel)];
  recent = recent.slice(0, EMBED_CACHE_MODELS_KEPT);
  setMeta(db, 'embed_models_recent', JSON.stringify(recent));
  if (recent.length) {
    const marks = recent.map(() => '?').join(', ');
    db.run(`DELETE FROM embedding_cache WHERE model NOT IN (${marks})`, recent);
  }
  return before - countRows(db, 'SELECT COUNT(*) AS n FROM embedding_cache');
}

/** Dense vectors for a pass (see resolveDenseIntent); returns the chunks still to embed for a model. */
function densePass(db, dense) {
  const prev = readMeta(db, 'embed_model'); // null: never recorded
  const countDense = () => countRows(db, "SELECT COUNT(*) AS n FROM chunks WHERE COALESCE(dense_vec_json, '') != ''");
  if (!dense || dense.kind === 'keep') {
    const kept = prev || '';
    if (kept) refillFromCache(db, kept);
    return { embedModel: kept, denseRebuilt: false, denseEmbeddedCount: kept ? countDense() : 0, toCompute: [] };
  }
  const modelId = dense.kind === 'model' ? String(dense.modelId || '') : '';
  let denseRebuilt = false;
  if ((prev || '') !== modelId) {
    // Vectors of another model live in another space: drop them, rebuild from the cache / the embedder.
    db.run("UPDATE chunks SET dense_vec_json = '' WHERE COALESCE(dense_vec_json, '') != ''");
    denseRebuilt = Boolean(prev !== null && (prev || modelId));
  }
  setMeta(db, 'embed_model', modelId);
  if (!modelId) return { embedModel: '', denseRebuilt, denseEmbeddedCount: 0, toCompute: [] };
  refillFromCache(db, modelId);
  const toCompute = [];
  const seen = new Set();
  const st = db.prepare("SELECT file_path, breadcrumb, chunk_sha256, text FROM chunks WHERE COALESCE(dense_vec_json, '') = '' AND chunk_sha256 != '' ORDER BY id");
  while (st.step()) {
    const r = st.getAsObject();
    if (seen.has(r.chunk_sha256)) continue;
    seen.add(r.chunk_sha256);
    toCompute.push([r.chunk_sha256, r.breadcrumb ? `${r.file_path} ${r.breadcrumb}\n${r.text}` : `${r.file_path}\n${r.text}`]);
  }
  st.free();
  return { embedModel: modelId, denseRebuilt, denseEmbeddedCount: countDense(), toCompute };
}

/**
 * One index pass. walk:false (the live watcher reports the index current) skips the walk and only
 * settles the dense vectors.
 */
function enginePass({ root, dbFile, maxFiles = 15000, dense = { kind: 'keep' }, walk = true }) {
  const { result, changed } = inWrite(dbFile, (db, isNew) => {
    if (isNew && db.native) { try { require('../debug-logger').record('info', 'index', 'native-sqlite', { dbFile: path.basename(dbFile) }); } catch (_) {} }
    ensureSchema(db);
    const out = { indexed: 0, skippedUnchanged: 0, removed: 0, truncated: false, walked: !!walk, merkleRoot: '', totalFiles: 0 };
    if (walk) walkPass(db, root, maxFiles, out);
    else {
      out.merkleRoot = readMeta(db, 'merkle_root') || '';
      out.totalFiles = countRows(db, 'SELECT COUNT(*) AS n FROM files');
    }
    const d = densePass(db, dense);
    const cachePruned = pruneEmbeddingCache(db, readMeta(db, 'embed_model') || '');
    setMeta(db, 'cwd', root);
    return { ...out, ...d, cachePruned };
  });
  return {
    ok: true,
    schemaVersion: Number(SCHEMA_VERSION),
    cwd: root,
    dbFile,
    merkleRoot: result.merkleRoot,
    totalFiles: result.totalFiles,
    indexed: result.indexed,
    skippedUnchanged: result.skippedUnchanged,
    removed: result.removed,
    truncated: result.truncated,
    walked: result.walked,
    denseEmbeddedCount: result.denseEmbeddedCount,
    embedModel: result.embedModel,
    denseRebuilt: result.denseRebuilt,
    cachePruned: result.cachePruned,
    toCompute: result.toCompute,
    saved: changed,
  };
}

/** Store dense vectors computed by the caller: entries [[chunkSha, vector], ...] for modelId. */
function engineStoreDense({ dbFile, modelId, entries }) {
  const { result, changed } = inWrite(dbFile, (db) => {
    ensureSchema(db);
    const current = readMeta(db, 'embed_model') || '';
    for (const [sha, vec] of entries || []) {
      if (!sha || !Array.isArray(vec) || !vec.length) continue;
      const vecStr = JSON.stringify(vec);
      db.run('INSERT OR REPLACE INTO embedding_cache (chunk_sha256, model, vec_json) VALUES (?, ?, ?)', [sha, modelId, vecStr]);
      // Another pass may have switched models meanwhile: then the vectors only go to the cache.
      if (current === modelId) db.run('UPDATE chunks SET dense_vec_json = ? WHERE chunk_sha256 = ?', [vecStr, sha]);
    }
    return countRows(db, "SELECT COUNT(*) AS n FROM chunks WHERE COALESCE(dense_vec_json, '') != ''");
  });
  return { denseEmbeddedCount: result, saved: changed };
}

// ---------------------------------------------------------------------------------------------
// Host side (the caller's thread): locks per project, the embedder, and the engine call.

function liveIndex() { try { return require('../code-index-live'); } catch (_) { return null; } }

async function indexWorkspace(cwd, opts = {}) {
  const root = path.resolve(cwd || process.cwd());
  const dbFile = dbPathFor(root, opts.indexDir || INDEX_DIR);
  // Probing the embedder (network) happens before the project's lock is taken.
  const intent = opts._intent || await resolveDenseIntent(opts.embedConfig, opts.embedSettings, opts.fetchImpl);
  return withLock(dbFile, () => indexWorkspaceLocked(root, dbFile, intent, opts));
}

async function indexWorkspaceLocked(root, dbFile, intent, { maxFiles = 15000, fetchImpl = null, allowSkipWalk = false } = {}) {
  const lv = allowSkipWalk ? liveIndex() : null;
  const walk = !(lv && lv.isClean && fileMtime(dbFile) && lv.isClean(root));
  const startedAt = Date.now();
  const stats = await runEngine('pass', { root, dbFile, maxFiles, dense: { kind: intent.kind, modelId: intent.modelId || '' }, walk });
  const toCompute = stats.toCompute || [];
  delete stats.toCompute;
  if (intent.kind === 'model' && toCompute.length) {
    const vecs = await embedder.embedDenseBatch(toCompute.map((e) => e[1]), { embedConfig: intent.cfg, fetchImpl, inputType: 'document' });
    const entries = [];
    for (let i = 0; i < toCompute.length; i++) if (vecs[i] && vecs[i].length) entries.push([toCompute[i][0], vecs[i]]);
    if (entries.length) {
      const s = await runEngine('storeDense', { dbFile, modelId: intent.modelId, entries });
      stats.denseEmbeddedCount = s.denseEmbeddedCount;
      stats.saved = stats.saved || s.saved;
    }
  }
  if (stats.walked && !stats.truncated) {
    const l = lv || liveIndex();
    try { if (l && l.noteFullPass) l.noteFullPass(root, startedAt); } catch (_) {}
  }
  return stats;
}

/**
 * The parsed search cache of one index: tokens as an inverted index (token -> [chunk, tf, ...]),
 * sparse vectors in one Float32Array, dense vectors per chunk. Built once per index version and
 * reused until a write changes the index (inWrite drops it) or the file is reopened.
 */
function buildMem(db) {
  _memBuilds++;
  const embedModel = readMeta(db, 'embed_model') || '';
  const files = new Map();
  const parse = (t, d) => { try { return JSON.parse(t || d); } catch (_) { return JSON.parse(d); } };
  const f = db.prepare('SELECT path, symbols_json, imports_json, exports_json FROM files');
  while (f.step()) {
    const r = f.getAsObject();
    const syms = parse(r.symbols_json, '[]');
    files.set(r.path, { syms, symNames: syms.map((s) => String((s && s.name) || '').toLowerCase()), imps: parse(r.imports_json, '[]'), exps: parse(r.exports_json, '[]') });
  }
  f.free();

  const n = countRows(db, 'SELECT COUNT(*) AS n FROM chunks');
  const DIM = embedder.VECTOR_DIM;
  const mem = {
    embedModel, files, n: 0, inv: new Map(), lens: [], sumLen: 0,
    vecs: new Float32Array(n * DIM), dense: [],
    file: [], start: [], end: [], symbol: [], breadcrumb: [], calls: [], callsLower: [], text: [],
  };
  const c = db.prepare('SELECT file_path, start_line, end_line, symbol, breadcrumb, calls_json, text, vec_json, dense_vec_json FROM chunks ORDER BY id');
  while (c.step() && mem.n < n) {
    const r = c.getAsObject();
    const i = mem.n++;
    const toks = tokenize(`${r.file_path} ${r.breadcrumb} ${r.text}`);
    mem.lens.push(toks.length);
    mem.sumLen += toks.length;
    const tf = new Map();
    for (const t of toks) tf.set(t, (tf.get(t) || 0) + 1);
    for (const [t, cnt] of tf) {
      let p = mem.inv.get(t);
      if (!p) { p = []; mem.inv.set(t, p); }
      p.push(i, cnt);
    }
    try { const v = JSON.parse(r.vec_json); if (Array.isArray(v) && v.length === DIM) mem.vecs.set(v, i * DIM); } catch (_) {}
    let dv = null;
    try { if (r.dense_vec_json) { const v = JSON.parse(r.dense_vec_json); if (Array.isArray(v) && v.length) dv = Float32Array.from(v); } } catch (_) {}
    mem.dense.push(dv);
    const calls = parse(r.calls_json, '[]');
    mem.file.push(r.file_path);
    mem.start.push(r.start_line);
    mem.end.push(r.end_line);
    mem.symbol.push(r.symbol || '');
    mem.breadcrumb.push(r.breadcrumb || '');
    mem.calls.push(calls);
    mem.callsLower.push(calls.map((x) => String(x).toLowerCase()));
    mem.text.push(String(r.text || ''));
  }
  c.free();
  return mem;
}

function memFor(dbFile, db) {
  const entry = _open.get(dbFile);
  if (!entry) return buildMem(db);
  if (!entry.mem) {
    entry.mem = buildMem(db);
    // Keep the parsed caches of the most recently used indexes only (_open is in LRU order).
    const withMem = [..._open.values()].filter((e) => e.mem);
    for (let k = 0; k < withMem.length - MAX_MEM; k++) if (withMem[k] !== entry) withMem[k].mem = null;
  }
  return entry.mem;
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/** Rank the index's chunks for a query (BM25 + sparse + dense through RRF, plus symbol boosts). */
function engineSearch({ dbFile, q, qDense = null, qModel = '', limit = 12 }) {
  const db = openDb(dbFile);
  const mem = memFor(dbFile, db);
  const qTokens = tokenize(q);
  const qVec = embedder.embedSparse384(q);
  const qLower = q.toLowerCase();
  const phrase = new RegExp(escapeRe(q), 'i');
  const N = mem.n;
  if (!N) return { hits: [] };
  const DIM = embedder.VECTOR_DIM;

  // Symbol hits per file
  const symbolHitsByFile = new Map();
  for (const [p, meta] of mem.files) {
    const matched = meta.syms.filter((s, k) => {
      const nl = meta.symNames[k];
      return nl.includes(qLower) || qTokens.some((t) => nl.includes(t));
    });
    if (matched.length) symbolHitsByFile.set(p, matched);
  }

  // BM25 over the inverted index
  const avgLen = mem.sumLen / N || 1;
  const k1 = 1.5;
  const b = 0.75;
  const bm25 = new Float64Array(N);
  for (const qt of qTokens) {
    const p = mem.inv.get(qt);
    if (!p) continue;
    const df = p.length / 2;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (let j = 0; j < p.length; j += 2) {
      const i = p[j];
      const tf = p[j + 1];
      bm25[i] += idf * ((tf * (k1 + 1)) / (tf + k1 * (1 - b + b * (mem.lens[i] / avgLen))));
    }
  }

  const useDense = !!(qDense && qDense.length && qModel && qModel === mem.embedModel);
  const sparse = new Float64Array(N);
  const denseCos = new Float64Array(N);
  const boost = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let dot = 0;
    const off = i * DIM;
    for (let k = 0; k < DIM; k++) dot += qVec[k] * mem.vecs[off + k];
    sparse[i] = Math.max(0, dot);
    const dv = useDense ? mem.dense[i] : null;
    if (dv && dv.length === qDense.length) {
      let d = 0;
      for (let k = 0; k < dv.length; k++) d += qDense[k] * dv[k];
      denseCos[i] = Math.max(0, d);
    }
    const symLower = mem.symbol[i].toLowerCase();
    const breadLower = mem.breadcrumb[i].toLowerCase();
    const syms = symbolHitsByFile.get(mem.file[i]) || [];
    const exactSymbol = symLower && (symLower === qLower || breadLower.endsWith(`> ${qLower}`));
    const symInRange = syms.some((s) => s.line >= mem.start[i] && s.line <= mem.end[i]);
    const callHit = mem.callsLower[i].some((c) => c === qLower || qTokens.includes(c));
    let bst = 0;
    if (exactSymbol) bst += 4.0;
    else if (symInRange) bst += 2.6;
    else if (syms.length) bst += 0.8;
    if (callHit) bst += 0.9;
    if (phrase.test(mem.text[i])) bst += 2.2;
    boost[i] = bst;
  }

  // Reciprocal Rank Fusion (k = 60)
  const rrfK = 60;
  const rrf = new Float64Array(N);
  const addRankList = (scores, min, weight) => {
    const order = [];
    for (let i = 0; i < N; i++) if (scores[i] > min) order.push(i);
    order.sort((a, z) => scores[z] - scores[a]);
    for (let r = 0; r < order.length; r++) rrf[order[r]] += weight / (rrfK + r + 1);
  };
  addRankList(bm25, 0, 1.0);
  addRankList(sparse, 0.04, 0.9);
  if (useDense) addRankList(denseCos, 0.05, 1.35);

  const picked = [];
  const score = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const total = rrf[i] * 100 + bm25[i] * 0.45 + sparse[i] * 1.5 + denseCos[i] * 3.0 + boost[i];
    if (total <= 0.35 && bm25[i] === 0 && boost[i] === 0 && denseCos[i] < 0.25 && sparse[i] < 0.2) continue;
    score[i] = Number(total.toFixed(3));
    picked.push(i);
  }
  picked.sort((a, z) => score[z] - score[a]);
  const hits = picked.slice(0, Math.max(0, Number(limit) || 0)).map((i) => {
    const meta = mem.files.get(mem.file[i]) || { syms: [], imps: [], exps: [] };
    const syms = symbolHitsByFile.get(mem.file[i]) || meta.syms || [];
    return {
      file: mem.file[i],
      startLine: mem.start[i],
      endLine: mem.end[i],
      score: score[i],
      symbol: mem.symbol[i],
      breadcrumb: mem.breadcrumb[i],
      symbols: syms.slice(0, 6),
      imports: (meta.imps || []).slice(0, 8),
      exports: (meta.exps || []).slice(0, 8),
      calls: mem.calls[i].slice(0, 8),
      snippet: mem.text[i].split('\n').slice(0, 12).join('\n'),
    };
  });
  return { hits };
}

async function searchCodebase(cwd, query, { indexDir = INDEX_DIR, limit = 12, embedConfig, embedSettings = null, fetchImpl = null, maxFiles } = {}) {
  const root = path.resolve(cwd || process.cwd());
  const q = String(query || '').trim();
  if (!q) return { ok: true, schemaVersion: Number(SCHEMA_VERSION), hits: [] };

  const intent = await resolveDenseIntent(embedConfig, embedSettings, fetchImpl);
  // The query is embedded before the index is touched: no handle is held across a network call.
  let qDense = null;
  if (intent.kind === 'model') {
    try {
      const dv = await embedder.embedDenseBatch([q], { embedConfig: intent.cfg, fetchImpl, inputType: 'query' });
      if (dv && dv[0]) qDense = dv[0];
    } catch (_) {}
  }
  // Changes the live watcher already saw are applied first, so the walk can be skipped.
  const lv = liveIndex();
  try { if (lv && lv.flushNow) await lv.flushNow(root); } catch (_) {}
  const stats = await indexWorkspace(root, { indexDir, _intent: intent, fetchImpl, allowSkipWalk: true, ...(maxFiles ? { maxFiles } : {}) });
  const found = await withLock(stats.dbFile, () => runEngine('search', {
    dbFile: stats.dbFile, q, qDense, qModel: intent.kind === 'model' ? intent.modelId : '', limit,
  }));
  return {
    ok: true,
    schemaVersion: Number(SCHEMA_VERSION),
    merkleRoot: stats.merkleRoot,
    totalFiles: stats.totalFiles,
    truncated: !!stats.truncated,
    walked: !!stats.walked,
    denseEmbeddedCount: stats.denseEmbeddedCount || 0,
    embedModel: stats.embedModel || '',
    hits: found.hits,
  };
}

// ---------------------------------------------------------------------------------------------
// Live index (roadmap Phase 4): the fs watcher (electron/code-index-live.js) re-indexes only the
// files that changed, and code-relations.js reads callers / callees / references from the tables.

/** Is rel (inside root) a real file there, reached without following any symlink? */
function realFileInside(root, realRoot, rel) {
  const abs = path.join(root, rel);
  let st;
  try { st = fs.lstatSync(abs); } catch (_) { return null; }
  if (!st.isFile()) return null; // a symlink (to ~/.aws/credentials, say) is never indexed
  try { if (fs.realpathSync(abs) !== path.join(realRoot, rel)) return null; } catch (_) { return null; } // a symlinked parent folder
  return st;
}

function engineIndexFiles({ root, dbFile, rels }) {
  if (!fileMtime(dbFile)) return { ok: false, error: 'no index yet', indexed: 0, removed: 0 };
  let realRoot = root;
  try { realRoot = fs.realpathSync(root); } catch (_) {}
  const { result } = inWrite(dbFile, (db) => {
    ensureSchema(db);
    let indexed = 0;
    let removed = 0;
    const rulesCache = new Map();
    for (const rel of rels || []) {
      const parts = rel.split('/');
      const dirSkipped = parts.slice(0, -1).some((d, i) => skipDir(d, i === 0));
      const skipped = dirSkipped || !TEXT_EXT.test(rel) || isSensitivePath(rel) || isIgnored(rel, rulesForFile(root, rel, rulesCache));
      const st = skipped ? null : realFileInside(root, realRoot, rel);
      if (!st || st.size > MAX_FILE_BYTES) {
        const had = db.prepare('SELECT 1 FROM files WHERE path = ?');
        had.bind([rel]);
        const exists = had.step();
        had.free();
        if (exists) { dropFile(db, rel); removed++; }
        continue;
      }
      const mtime = Math.floor(st.mtimeMs);
      const q = db.prepare('SELECT sha256, mtime_ms FROM files WHERE path = ?');
      q.bind([rel]);
      const prev = q.step() ? q.getAsObject() : null;
      q.free();
      if (prev && prev.mtime_ms === mtime) continue;
      let buf;
      try { buf = fs.readFileSync(path.join(root, rel)); } catch (_) { continue; }
      const hash = sha256(buf);
      if (prev && prev.sha256 === hash) { db.run('UPDATE files SET mtime_ms = ? WHERE path = ?', [mtime, rel]); continue; }
      storeFile(db, rel, buf, hash, mtime);
      indexed++;
    }
    return { indexed, removed };
  });
  return { ok: true, dbFile, indexed: result.indexed, removed: result.removed };
}

/**
 * Re-index just these files (paths relative to cwd or absolute inside it). A removed file is dropped;
 * an unchanged one (same mtime / hash) is skipped. Dense vectors for new chunks are filled by the next
 * full pass (searchCodebase), from the per-model cache. Only an index that already exists is updated.
 */
async function indexFiles(cwd, files, { indexDir = INDEX_DIR } = {}) {
  const root = path.resolve(cwd || process.cwd());
  const dbFile = dbPathFor(root, indexDir);
  if (!fileMtime(dbFile)) return { ok: false, error: 'no index yet', indexed: 0, removed: 0 };
  const rels = [...new Set((files || []).map((f) => path.relative(root, path.resolve(root, String(f))).replace(/\\/g, '/')))]
    .filter((r) => r && !r.startsWith('..') && !path.isAbsolute(r));
  return withLock(dbFile, () => runEngine('indexFiles', { root, dbFile, rels }));
}

/** Does a project already have an index? (the live watcher and turn retrieval never build one from scratch) */
function hasIndex(cwd, indexDir = INDEX_DIR) { return Boolean(fileMtime(dbPathFor(path.resolve(cwd || process.cwd()), indexDir))); }

function engineReadIndex({ dbFile }) {
  const db = openDb(dbFile);
  ensureSchema(db);
  const files = [];
  const f = db.prepare('SELECT path, symbols_json, imports_json, exports_json FROM files');
  const parse = (t, d) => { try { return JSON.parse(t || d); } catch (_) { return JSON.parse(d); } };
  while (f.step()) { const r = f.getAsObject(); files.push({ path: r.path, symbols: parse(r.symbols_json, '[]'), imports: parse(r.imports_json, '[]'), exports: parse(r.exports_json, '[]') }); }
  f.free();
  const chunks = [];
  const c = db.prepare('SELECT file_path, start_line, end_line, symbol, breadcrumb, calls_json, text FROM chunks');
  while (c.step()) { const r = c.getAsObject(); chunks.push({ file: r.file_path, startLine: r.start_line, endLine: r.end_line, symbol: r.symbol || '', breadcrumb: r.breadcrumb || '', calls: parse(r.calls_json, '[]'), text: r.text || '' }); }
  c.free();
  return { files, chunks };
}

/**
 * Read the index tables (files + chunks, without vectors) after an incremental refresh:
 * fn({ files: [{ path, symbols, imports, exports }], chunks: [{ file, startLine, endLine, symbol, breadcrumb, calls, text }] }).
 */
async function readIndex(cwd, { indexDir = INDEX_DIR, refresh = true } = {}) {
  const root = path.resolve(cwd || process.cwd());
  const dbFile = dbPathFor(root, indexDir);
  if (refresh) {
    const lv = liveIndex();
    try { if (lv && lv.flushNow) await lv.flushNow(root); } catch (_) {}
    await indexWorkspace(root, { indexDir, allowSkipWalk: true });
  }
  if (!fileMtime(dbFile)) return { files: [], chunks: [] };
  return withLock(dbFile, () => runEngine('readIndex', { dbFile }));
}

// ---------------------------------------------------------------------------------------------
// The engine call: in the index worker thread when possible, in-process otherwise.

const ENGINE_OPS = {
  pass: enginePass,
  storeDense: engineStoreDense,
  search: engineSearch,
  indexFiles: engineIndexFiles,
  readIndex: engineReadIndex,
  closeAll: engineCloseAll,
  info: () => ({ isMainThread: wt.isMainThread, threadId: wt.threadId, open: _open.size, memBuilds: _memBuilds, native: _SQL === null }),
};

function engineRun(op, args) {
  const fn = ENGINE_OPS[op];
  if (!fn) throw new Error(`unknown code index operation: ${op}`);
  return fn(args || {});
}

const WORKER_FILE = path.join(__dirname, 'codebase-index-worker.js');
const MAX_WORKER_CRASHES = 3;
let _worker = null; // { w, ready, pending, seq, dead, starting }
let _workerCrashes = 0;
let _workerUnavailable = false;

function workerWanted() {
  return wt.isMainThread && !_workerUnavailable && _workerCrashes < MAX_WORKER_CRASHES && process.env.AKRON_INDEX_WORKER !== '0';
}

function startWorker() {
  const rec = { w: null, ready: null, pending: new Map(), seq: 0, dead: false, starting: true };
  let readyResolve;
  let readyReject;
  rec.ready = new Promise((res, rej) => { readyResolve = res; readyReject = rej; });
  rec.ready.catch(() => {});
  const startFailed = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { startFailed: true });
  const syncRef = () => { try { if (rec.starting || rec.pending.size) rec.w.ref(); else rec.w.unref(); } catch (_) {} };
  const timer = setTimeout(() => { readyReject(startFailed(new Error('the code index worker did not start'))); try { rec.w.terminate(); } catch (_) {} }, 20000);
  if (timer.unref) timer.unref();
  const die = (err) => {
    if (rec.dead) return;
    rec.dead = true;
    clearTimeout(timer);
    if (_worker === rec) _worker = null;
    if (rec.starting) readyReject(startFailed(err));
    else _workerCrashes++; // after 3 crashes the engine runs in-process
    for (const p of rec.pending.values()) p.reject(err);
    rec.pending.clear();
  };
  try {
    rec.w = new wt.Worker(WORKER_FILE, { env: process.env });
  } catch (e) {
    rec.dead = true;
    readyReject(startFailed(e));
    return rec;
  }
  rec.w.on('message', (m) => {
    if (!m || typeof m !== 'object') return;
    if (m.ready) {
      clearTimeout(timer);
      rec.starting = false;
      if (m.ok) readyResolve(); else readyReject(startFailed(new Error(m.error || 'the code index worker failed to start')));
      syncRef();
      return;
    }
    const p = rec.pending.get(m.id);
    if (!p) return;
    rec.pending.delete(m.id);
    syncRef();
    if (m.ok) p.resolve(m.value);
    else p.reject(Object.assign(new Error(m.error || 'code index error'), m.code ? { code: m.code } : {}));
  });
  rec.w.on('error', (e) => die(e));
  rec.w.on('exit', (code) => die(new Error(`the code index worker stopped (exit ${code})`)));
  syncRef();
  return rec;
}

function callWorker(rec, op, args) {
  if (rec.dead) return Promise.reject(new Error('the code index worker stopped'));
  return new Promise((resolve, reject) => {
    const id = ++rec.seq;
    rec.pending.set(id, { resolve, reject });
    try { rec.w.ref(); rec.w.postMessage({ id, op, args }); } catch (e) { rec.pending.delete(id); reject(e); }
  });
}

async function runEngine(op, args) {
  if (workerWanted()) {
    if (!_worker || _worker.dead) _worker = startWorker();
    const rec = _worker;
    let ok = true;
    try { await rec.ready; } catch (e) {
      ok = false;
      // The worker cannot start here (no worker_threads, unreadable file): index in-process from now on.
      _workerUnavailable = true;
      if (_worker === rec) _worker = null;
      try { require('../debug-logger').record('warn', 'index', 'worker-unavailable', { error: String((e && e.message) || e).slice(0, 200) }); } catch (_) {}
    }
    if (ok) return callWorker(rec, op, args);
  }
  await engineReady();
  return engineRun(op, args);
}

/** Close every open index (in the worker and in-process). Resolves once the worker has closed them. */
function closeAll() {
  _locks.clear();
  try { engineCloseAll(); } catch (_) {}
  const rec = _worker;
  if (!rec || rec.dead) return Promise.resolve();
  return rec.ready.then(() => callWorker(rec, 'closeAll', {})).then(() => undefined, () => undefined);
}

/** Tests and diagnostics: where the engine runs and how often it parsed an index for search. */
function _engineInfo() { return runEngine('info', {}); }

module.exports = {
  INDEX_DIR,
  MAX_FILE_BYTES,
  VECTOR_DIM: embedder.VECTOR_DIM,
  dbPathFor,
  indexWorkspace,
  indexFiles,
  hasIndex,
  readIndex,
  searchCodebase,
  closeAll,
  extractSymbolsAndImports,
  isIgnored,
  loadIgnorePatterns,
  compileIgnoreLine,
  _engineInfo,
  // The index worker (codebase-index-worker.js) drives the engine through these two.
  _engineReady: engineReady,
  _engineRun: engineRun,
};
