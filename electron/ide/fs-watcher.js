'use strict';
const fs = require('fs');
const path = require('path');

// Tree ignore rules, the same as the watcher's below: tooling folders (.git, node_modules, __pycache__, .venv, .turbo) at
// any depth; the build output names (dist, release, build, .next) only at the project root, so scripts/release/ or
// src/build/ (source folders the code index also keeps) still show in the tree.
const DEFAULT_IGNORE_DIRS = new Set(['.git', 'node_modules', '__pycache__', '.venv', '.turbo']);
const DEFAULT_IGNORE_ROOT_DIRS = new Set(['dist', 'release', 'build', '.next']);
const DEFAULT_IGNORE_FILES = new Set(['.DS_Store', 'Thumbs.db']);

// Watcher noise filter. node_modules, .git and __pycache__ are ignored at any depth; the build output
// folders (dist, release, build, .next) only at the project root, so a source folder such as src/build/
// still reports its changes. Akron's own save temp files are never reported.
const WATCH_IGNORE_ANYWHERE = new Set(['.git', 'node_modules', '__pycache__']);
const WATCH_IGNORE_ROOT = new Set(['dist', 'release', 'build', '.next']);
function isIgnoredWatchPath(rel) {
  const segs = String(rel || '').replace(/\\/g, '/').split('/').filter(Boolean);
  for (let i = 0; i < segs.length; i++) {
    if (WATCH_IGNORE_ANYWHERE.has(segs[i])) return true;
    if (i === 0 && WATCH_IGNORE_ROOT.has(segs[i])) return true;
  }
  return !!segs.length && segs[segs.length - 1].includes('.akron-tmp-');
}

const EXT_LANG = {
  '.js': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript', '.jsx': 'javascript',
  '.ts': 'typescript', '.mts': 'typescript', '.cts': 'typescript', '.tsx': 'typescript',
  '.json': 'json', '.jsonc': 'json',
  '.css': 'css', '.scss': 'scss', '.less': 'less',
  '.html': 'html', '.htm': 'html', '.svg': 'xml', '.xml': 'xml',
  '.md': 'markdown', '.mdx': 'markdown',
  '.py': 'python', '.pyw': 'python',
  '.go': 'go', '.rs': 'rust', '.rb': 'ruby', '.php': 'php',
  '.java': 'java', '.kt': 'kotlin', '.swift': 'swift',
  '.c': 'c', '.h': 'c', '.cpp': 'cpp', '.hpp': 'cpp', '.cc': 'cpp',
  '.cs': 'csharp', '.sh': 'shell', '.zsh': 'shell', '.bash': 'shell',
  '.ps1': 'powershell', '.sql': 'sql', '.yaml': 'yaml', '.yml': 'yaml',
  '.toml': 'ini', '.ini': 'ini', '.env': 'ini', '.dockerfile': 'dockerfile',
  // Monaco highlighting for languages the LSP registry serves (electron/ide/lsp-registry.js)
  '.kts': 'kotlin', '.cxx': 'cpp', '.hh': 'cpp', '.hxx': 'cpp', '.m': 'objective-c', '.mm': 'objective-c',
  '.tf': 'hcl', '.tfvars': 'hcl', '.hcl': 'hcl', '.ex': 'elixir', '.exs': 'elixir', '.dart': 'dart',
  '.scala': 'scala', '.sc': 'scala', '.sbt': 'scala', '.lua': 'lua', '.graphql': 'graphql', '.gql': 'graphql',
  '.clj': 'clojure', '.cljs': 'clojure', '.cljc': 'clojure', '.edn': 'clojure', '.rake': 'ruby', '.pyi': 'python',
};

function detectLanguage(filePath) {
  const normalized = String(filePath || '').replace(/\\/g, '/');
  const base = path.posix.basename(normalized).toLowerCase();
  if (base === 'dockerfile') return 'dockerfile';
  if (base === 'makefile') return 'makefile';
  const ext = path.posix.extname(base);
  return EXT_LANG[ext] || 'plaintext';
}

// The same .gitignore reading as the code index: "/build" is the root folder only, "logs/" a folder only, and
// "!.env.example" shows a file again.
function parseGitignore(cwd) {
  const { compileIgnoreLine } = require('./codebase-index');
  try {
    return fs.readFileSync(path.join(cwd, '.gitignore'), 'utf8').split('\n').map((line) => compileIgnoreLine(line)).filter(Boolean);
  } catch (_) { return []; }
}

function isIgnored(name, relPath, rules, isDir) {
  if (DEFAULT_IGNORE_FILES.has(name) || DEFAULT_IGNORE_DIRS.has(name)) return true;
  const relSlash = relPath.replace(/\\/g, '/');
  if (DEFAULT_IGNORE_ROOT_DIRS.has(name) && !relSlash.includes('/')) return true;
  let ignored = false;
  for (const r of rules) if ((isDir || !r.dirOnly) && r.re.test(relSlash)) ignored = !r.negate;
  return ignored;
}

// One collator for every name: localeCompare with options sets the comparison up again on each call (3,000 names: 51 ms, now 1 ms).
const byName = new Intl.Collator(undefined, { sensitivity: 'base' });

/** The folder a tree starts at: the workspace, or (opts.under) one folder of it. null when that is not really inside it. */
function treeStart(root, under) {
  const rel = String(under || '').trim();
  if (!rel) return root;
  const start = path.resolve(root, rel);
  const inside = (base, p) => p === base || p.startsWith(base.endsWith(path.sep) ? base : base + path.sep);
  if (!inside(root, start)) return null;
  try { return inside(fs.realpathSync(root), fs.realpathSync(start)) ? start : null; } catch (_) { return null; }
}

/** The walk itself: yields the place in `queue` of each folder it wants listed (readTree and readTreeAsync list it) and returns the tree.
 *  One level after another: in a project with more than maxEntries files the deep folders wait, never the ones at the
 *  top (folder by folder, 20,000 files in ten folders showed two of them). A folder it did not read says `unread`;
 *  the page reads it with `under` when it is opened. `cut` is how many the first folder has beyond maxEntries. */
function* walkTree(cwd, opts, queue) {
  const root = path.resolve(require('../paths').expandPath(cwd || process.cwd()));
  if (!fs.existsSync(root)) return { ok: false, error: 'Workspace path does not exist', nodes: [] };
  const start = treeStart(root, opts.under);
  if (!start) return { ok: false, error: 'That folder is not in the workspace', nodes: [] };
  const maxDepth = Number(opts.maxDepth) > 0 ? Number(opts.maxDepth) : 7;
  const maxEntries = Number(opts.maxEntries) > 0 ? Number(opts.maxEntries) : 3500;
  const includeIgnored = !!opts.includeIgnored;
  const rules = includeIgnored ? [] : parseGitignore(root);
  // files.exclude (Settings, VS Code import): hidden entries are not walked and do not use up maxEntries,
  // so a large excluded folder (generated code, caches) cannot cut the visible tree short.
  const excludeGlobs = Array.isArray(opts.exclude) ? opts.exclude.map((g) => String(g || '').trim()).filter((g) => g && g.length <= 200 && !/[\r\n]/.test(g)).slice(0, 100) : [];
  const excluded = excludeGlobs.length ? require('./search').excludedBy(excludeGlobs) : null;

  let count = 0;
  let truncated = false;
  let deeper = false;
  const top = { children: [] };
  queue.push({ dir: start, rel: path.relative(root, start).replace(/\\/g, '/'), depth: 0, owner: top });
  for (let i = 0; i < queue.length; i++) {
    const { dir, rel: dirRel, depth, owner } = queue[i];
    if (count >= maxEntries) { truncated = true; owner.unread = true; continue; }
    const dirents = yield i;
    const before = dir.endsWith(path.sep) ? dir : dir + path.sep; // put together by hand: path.join and path.relative took most of the time
    let shown = [];
    for (const d of dirents) {
      const full = before + d.name;
      const name = d.name.includes('\\') ? d.name.replace(/\\/g, '/') : d.name;
      const rel = dirRel ? dirRel + '/' + name : name;
      const isDir = d.isDirectory();
      if (!includeIgnored && isIgnored(d.name, rel, rules, isDir)) continue;
      if (excluded && excluded(rel)) continue;
      shown.push({ name: d.name, path: full, relPath: rel, isDir, language: isDir ? null : detectLanguage(full) });
    }
    shown.sort((a, b) => (a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : byName.compare(a.name, b.name)));
    const room = maxEntries - count;
    if (shown.length > room) {
      truncated = true;
      if (owner !== top) { owner.unread = true; continue; } // read whole or not at all; a small folder after it may still fit
      top.cut = shown.length - room;
      shown = shown.slice(0, room);
    }
    count += shown.length;
    for (const node of shown) {
      if (!node.isDir) continue;
      node.children = [];
      if (depth < maxDepth) queue.push({ dir: node.path, rel: node.relPath, depth: depth + 1, owner: node });
      else { node.unread = true; deeper = true; }
    }
    owner.children = shown;
  }

  return {
    ok: true,
    root,
    ...(opts.under ? { under: String(opts.under) } : {}),
    nodes: top.children,
    count,
    truncated,
    deeper,
    ...(top.cut ? { cut: top.cut } : {}),
  };
}

function readTree(cwd, opts = {}) {
  const queue = [];
  const it = walkTree(cwd, opts, queue);
  let step = it.next();
  while (!step.done) {
    let dirents = [];
    try { dirents = fs.readdirSync(queue[step.value].dir, { withFileTypes: true }); } catch (_) {}
    step = it.next(dirents);
  }
  return step.value;
}

/** The same tree without holding the main thread (hunt 65): one folder after another, so maxEntries cuts at the same place.
 *  Rust reads the folders that wait in the queue ahead, many at a time; the walk still takes them in their order. */
async function readTreeAsync(cwd, opts = {}) {
  const queue = [];
  const it = walkTree(cwd, opts, queue);
  let step = it.next();
  let ahead = [];
  let first = 0; // the place in the queue of ahead[0]
  let many = 8;
  while (!step.done) {
    const i = step.value;
    if (ahead && i >= first + ahead.length) {
      first = i;
      ahead = await require('../native/files').list(queue.slice(i, i + many).map((q) => q.dir));
      many = Math.min(many * 4, 256);
    }
    const dirents = ahead ? ahead[i - first] : await fs.promises.readdir(queue[i].dir, { withFileTypes: true }).catch(() => []);
    step = it.next(dirents);
  }
  return step.value;
}

const sha1 = (buf) => require('crypto').createHash('sha1').update(buf).digest('hex');

let latin1Table = null; // char -> byte for windows-1252 (the WHATWG table, every byte maps to a char)
function getLatin1() {
  if (latin1Table) return latin1Table;
  const bytes = Buffer.alloc(256);
  for (let i = 0; i < 256; i++) bytes[i] = i;
  let dec;
  try { dec = new TextDecoder('windows-1252'); } catch (_) { dec = new TextDecoder('latin1'); }
  const map = new Map();
  const text = dec.decode(bytes);
  for (let i = 0; i < 256; i++) map.set(text[i], i);
  latin1Table = { decoder: dec, map };
  return latin1Table;
}

// Decode file bytes. UTF-8 (BOM kept in the text, so saving keeps it), UTF-16 with BOM, else
// Windows-1252 so Latin-1 files are not turned into U+FFFD. { binary } when it is not text.
function decodeText(buf) {
  if (buf.length >= 2 && buf[0] === 0xFF && buf[1] === 0xFE && !(buf.length >= 4 && buf[2] === 0 && buf[3] === 0)) {
    return { content: buf.subarray(2, buf.length - (buf.length % 2)).toString('utf16le'), encoding: 'utf16le' };
  }
  if (buf.length >= 2 && buf[0] === 0xFE && buf[1] === 0xFF) {
    const body = Buffer.from(buf.subarray(2, buf.length - (buf.length % 2)));
    return { content: body.swap16().toString('utf16le'), encoding: 'utf16be' };
  }
  if (buf.subarray(0, Math.min(buf.length, 64 * 1024)).includes(0)) return { binary: true };
  try {
    return { content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf), encoding: 'utf8' };
  } catch (_) {
    return { content: getLatin1().decoder.decode(buf), encoding: 'latin1' };
  }
}

function encodeText(content, encoding) {
  const text = String(content == null ? '' : content);
  switch (encoding || 'utf8') {
    case 'utf8': return { buf: Buffer.from(text, 'utf8') };
    case 'utf16le': return { buf: Buffer.concat([Buffer.from([0xFF, 0xFE]), Buffer.from(text, 'utf16le')]) };
    case 'utf16be': return { buf: Buffer.concat([Buffer.from([0xFE, 0xFF]), Buffer.from(text, 'utf16le').swap16()]) };
    case 'latin1': {
      const { map } = getLatin1();
      const out = Buffer.alloc(text.length);
      for (let i = 0; i < text.length; i++) {
        const b = map.get(text[i]);
        if (b === undefined) {
          return { error: `This file is saved as Latin-1 and cannot hold the character "${text[i]}" (position ${i + 1}). Remove it, or it would be lost.` };
        }
        out[i] = b;
      }
      return { buf: out };
    }
    default: return { error: `Unsupported file encoding: ${encoding}` };
  }
}

function readFile(filePath, opts = {}) {
  try {
    const abs = path.resolve(String(filePath || ''));
    const st = fs.statSync(abs);
    if (!st.isFile()) return { ok: false, error: 'Not a file' };
    const maxBytes = Number(opts.maxBytes) > 0 ? Number(opts.maxBytes) : 2 * 1024 * 1024;
    if (st.size > maxBytes) {
      return { ok: true, path: abs, content: '', mtimeMs: st.mtimeMs, size: st.size, binary: false, tooLarge: true, language: detectLanguage(abs) };
    }
    const buf = fs.readFileSync(abs);
    const dec = decodeText(buf);
    if (dec.binary) {
      return { ok: true, path: abs, content: '', mtimeMs: st.mtimeMs, size: st.size, binary: true, language: detectLanguage(abs) };
    }
    return {
      ok: true,
      path: abs,
      content: dec.content,
      encoding: dec.encoding,
      mtimeMs: st.mtimeMs,
      size: buf.length,
      hash: sha1(buf),
      binary: false,
      language: detectLanguage(abs),
    };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

// The real file behind a path: a symlink is written through, never replaced by a plain file.
function resolveWriteTarget(abs) {
  try { return fs.realpathSync(abs); } catch (_) {}
  try {
    if (fs.lstatSync(abs).isSymbolicLink()) return path.resolve(path.dirname(abs), fs.readlinkSync(abs));
  } catch (_) {}
  return abs;
}

// Atomic save: write a temp file next to the target, fsync, then rename over it, so a crash or a full
// disk leaves the old file whole instead of a 0-byte one.
// opts: { expectedMtimeMs, expectedSize, expectedHash } refuse with { conflict: true } when the file on
// disk is not the one the editor loaded (unless the bytes are identical); { force } skips only that conflict check (never the read-only refusal); { allowReadOnly } is the
// separate, explicitly confirmed "save over a read-only file";
// { encoding } re-encodes the way the file was read ('utf8' | 'utf16le' | 'utf16be' | 'latin1').
const IN_PLACE_BACKUP_MAX = 256 * 1024 * 1024;
const READONLY_MSG = 'This file is read-only (no write permission). Make it writable first, or save it elsewhere.';
function writeFile(filePath, content, opts = {}) {
  let tmp = null;
  try {
    opts = opts && typeof opts === 'object' ? opts : {};
    const abs = path.resolve(String(filePath || ''));
    const real = resolveWriteTarget(abs);
    const enc = encodeText(content, opts.encoding);
    if (enc.error) return { ok: false, error: enc.error };
    const buf = enc.buf;
    let st = null;
    try { st = fs.statSync(real); } catch (_) {}
    if (st && !st.isFile()) return { ok: false, error: 'Not a file' };
    const hasExpect = Number.isFinite(Number(opts.expectedMtimeMs)) || Number.isFinite(Number(opts.expectedSize)) || !!opts.expectedHash;
    if (st && hasExpect && !opts.force) {
      const sameStat = (!Number.isFinite(Number(opts.expectedMtimeMs)) || st.mtimeMs === Number(opts.expectedMtimeMs))
        && (!Number.isFinite(Number(opts.expectedSize)) || st.size === Number(opts.expectedSize));
      if (!sameStat) {
        let sameBytes = false;
        if (opts.expectedHash) {
          try { sameBytes = st.size <= 64 * 1024 * 1024 && sha1(fs.readFileSync(real)) === opts.expectedHash; } catch (_) {}
        }
        if (!sameBytes) return { ok: false, conflict: true, error: 'The file changed on disk', mtimeMs: st.mtimeMs, size: st.size };
      }
    }
    if (st && !opts.allowReadOnly && process.platform !== 'win32' && (st.mode & 0o200) === 0) {
      return { ok: false, readOnlyFile: true, error: READONLY_MSG };
    }
    // Windows mode bits are not trustworthy: the read-only attribute shows up as EPERM/EACCES (see the catch below).
    if (st && opts.allowReadOnly && process.platform === 'win32') { try { fs.chmodSync(real, 0o666); } catch (_) {} }
    fs.mkdirSync(path.dirname(real), { recursive: true });
    // In place: keeps hard links together and works when the folder cannot take a new file.
    // Grow first, write, fsync, then cut to the new length; the old bytes are kept in memory and put back
    // when anything fails, so a failed save never leaves a truncated or half-written file.
    const writeInPlace = () => {
      const fd = fs.openSync(real, st ? 'r+' : 'w', 0o666);
      let oldBuf = null;
      let oldLen = 0;
      let touched = false;
      try {
        if (st) {
          oldLen = fs.fstatSync(fd).size;
          if (oldLen > IN_PLACE_BACKUP_MAX) throw Object.assign(new Error('The file is too large to rewrite in place safely'), { code: 'EFBIG' });
          oldBuf = Buffer.alloc(oldLen);
          let r = 0;
          while (r < oldLen) { const n = fs.readSync(fd, oldBuf, r, oldLen - r, r); if (!n) break; r += n; }
          if (r < oldLen) oldBuf = oldBuf.subarray(0, r);
        }
        touched = true;
        if (buf.length > oldLen) fs.ftruncateSync(fd, buf.length);
        let off = 0;
        while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off, off);
        fs.fsyncSync(fd);
        if (buf.length < oldLen) { fs.ftruncateSync(fd, buf.length); fs.fsyncSync(fd); }
      } catch (e) {
        if (touched && oldBuf) {
          try {
            let off = 0;
            while (off < oldBuf.length) off += fs.writeSync(fd, oldBuf, off, oldBuf.length - off, off);
            fs.ftruncateSync(fd, oldBuf.length);
            fs.fsyncSync(fd);
          } catch (_) {}
        }
        throw e;
      } finally {
        fs.closeSync(fd);
      }
    };
    let inPlace = !!(st && st.nlink > 1);
    if (!inPlace) {
      tmp = `${real}.akron-tmp-${process.pid}-${require('crypto').randomBytes(4).toString('hex')}`;
      let fd = null;
      try {
        fd = fs.openSync(tmp, 'wx', st ? (st.mode & 0o7777) : 0o666);
      } catch (e) {
        tmp = null;
        if (st && e && ['EACCES', 'EPERM', 'EROFS'].includes(e.code)) inPlace = true; // never ENOSPC/EDQUOT: a full disk keeps the original whole
        else throw e;
      }
      if (fd !== null) {
        try {
          let off = 0;
          while (off < buf.length) off += fs.writeSync(fd, buf, off, buf.length - off);
          fs.fsyncSync(fd);
        } finally {
          fs.closeSync(fd);
        }
        if (st) {
          try { fs.chmodSync(tmp, st.mode & 0o7777); } catch (_) {}
          if (process.platform !== 'win32' && typeof process.getuid === 'function' && process.getuid() === 0) {
            try { fs.chownSync(tmp, st.uid, st.gid); } catch (_) {}
          }
        }
        fs.renameSync(tmp, real);
        tmp = null;
      }
    }
    if (inPlace) writeInPlace();
    const out = fs.statSync(real);
    return { ok: true, path: abs, mtimeMs: out.mtimeMs, size: out.size, hash: sha1(buf), encoding: opts.encoding || 'utf8' };
  } catch (e) {
    if (tmp) { try { fs.rmSync(tmp, { force: true }); } catch (_) {} }
    if (e && (e.code === 'EPERM' || e.code === 'EACCES') && process.platform === 'win32' && !(opts && opts.allowReadOnly)) {
      let exists = false;
      try { exists = fs.statSync(resolveWriteTarget(path.resolve(String(filePath || '')))).isFile(); } catch (_) {}
      if (exists) return { ok: false, readOnlyFile: true, error: READONLY_MSG };
    }
    return { ok: false, error: e.message || String(e) };
  }
}

function createEntry(targetPath, kind = 'file') {
  try {
    const abs = path.resolve(String(targetPath || ''));
    // lstat, not existsSync: a dangling symlink "does not exist" but writing through it escapes the workspace.
    let present = false;
    try { fs.lstatSync(abs); present = true; } catch (_) {}
    if (present) return { ok: false, error: 'Target already exists' };
    if (kind === 'dir' || kind === 'folder') {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.mkdirSync(abs); // not recursive: never follows/accepts an existing entry
    } else {
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, '', { encoding: 'utf8', flag: 'wx' }); // O_EXCL: fails on any entry, incl. a symlink
    }
    return { ok: true, path: abs, kind };
  } catch (e) {
    if (e && e.code === 'EEXIST') return { ok: false, error: 'Target already exists' };
    return { ok: false, error: e.message || String(e) };
  }
}

function renameEntry(oldPath, newPath) {
  try {
    const src = path.resolve(String(oldPath || ''));
    const dst = path.resolve(String(newPath || ''));
    if (!fs.existsSync(src)) return { ok: false, error: 'Source path not found' };
    if (fs.existsSync(dst)) {
      // foo.js -> Foo.js on a case-insensitive disk: the destination "exists" because it is the source.
      let same = false;
      if (src !== dst && src.toLowerCase() === dst.toLowerCase()) {
        try {
          const a = fs.statSync(src); const b = fs.statSync(dst);
          same = (a.ino === b.ino && a.dev === b.dev && a.ino !== 0) || (process.platform === 'win32' && !a.ino);
        } catch (_) {}
      }
      if (!same) return { ok: false, error: 'Destination already exists' };
      const hop = `${src}.akron-rename-${process.pid}-${require('crypto').randomBytes(3).toString('hex')}`;
      fs.renameSync(src, hop);
      try { fs.renameSync(hop, dst); } catch (err) { try { fs.renameSync(hop, src); } catch (_) {} throw err; }
      return { ok: true, oldPath: src, newPath: dst };
    }
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(src, dst);
    return { ok: true, oldPath: src, newPath: dst };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

function duplicateEntry(srcPath) {
  try {
    const src = path.resolve(String(srcPath || ''));
    if (!fs.existsSync(src)) return { ok: false, error: 'Source not found' };
    const dir = path.dirname(src);
    const ext = path.extname(src);
    const base = path.basename(src, ext);
    let idx = 1;
    let dst = path.join(dir, `${base} copy${ext}`);
    while (fs.existsSync(dst)) {
      idx++;
      dst = path.join(dir, `${base} copy ${idx}${ext}`);
    }
    fs.cpSync(src, dst, { recursive: true, force: false, errorOnExist: true });
    return { ok: true, path: dst };
  } catch (e) {
    if (e && (e.code === 'ERR_FS_CP_EEXIST' || e.code === 'EEXIST')) return { ok: false, error: 'Copy target already exists' };
    return { ok: false, error: e.message || String(e) };
  }
}

function electronShell() {
  try {
    const electron = require('electron');
    if (electron && typeof electron === 'object' && electron.shell && typeof electron.shell.trashItem === 'function') {
      return electron.shell;
    }
  } catch (_) {}
  return null;
}

// Delete moves the entry to the OS trash (recoverable) instead of a recursive
// force delete. Inside Electron this returns a Promise (shell.trashItem is
// async); under plain Node (tests, headless host) Electron's shell does not
// exist, so it falls back to a permanent delete and returns synchronously.
// Callers should `await` the result either way.
function deleteEntry(targetPath) {
  let abs;
  try {
    abs = path.resolve(String(targetPath || ''));
    if (!targetPath || !fs.existsSync(abs)) return { ok: false, error: 'Path not found' };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
  const shell = electronShell();
  if (shell) {
    return Promise.resolve()
      .then(() => shell.trashItem(abs))
      .then(() => ({ ok: true, path: abs, trashed: true }))
      .catch((e) => ({ ok: false, error: (e && e.message) || String(e) }));
  }
  try {
    fs.rmSync(abs, { recursive: true, force: true });
    return { ok: true, path: abs, trashed: false };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

function revealInOS(targetPath) {
  try {
    const abs = path.resolve(String(targetPath || ''));
    const { shell } = require('electron');
    if (shell && typeof shell.showItemInFolder === 'function') {
      shell.showItemInFolder(abs);
      return { ok: true };
    }
    return { ok: false, error: 'Electron shell unavailable' };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

// Hunt 58: on macOS, @parcel/watcher's FSEvents stream and Node's own fs.watch (libuv, also FSEvents) running in one
// process corrupt the heap: the process later dies with SIGTRAP in malloc (reproduced 4 of 48 runs with both, 0 of 48
// with the native watcher alone). Akron uses fs.watch elsewhere (scheduler file triggers, this file's bootstrap), so
// on macOS the one FSEvents client is Node's recursive fs.watch. Linux (no native recursive watch) and Windows keep
// the native watcher. AKRON_PARCEL_WATCHER=1 forces it on for diagnosis.
function parcelAllowed(platform = process.platform, env = process.env) {
  if (env.AKRON_PARCEL_WATCHER === '1') return true;
  if (env.AKRON_PARCEL_WATCHER === '0') return false;
  return platform !== 'darwin';
}

function loadParcelWatcher() {
  if (!parcelAllowed()) return null;
  try {
    return require('@parcel/watcher');
  } catch (_) {
    try {
      const resolved = require.resolve('@parcel/watcher').replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1');
      if (fs.existsSync(resolved)) return require(resolved);
    } catch (__) {}
    return null;
  }
}

const parcelWatcher = loadParcelWatcher();

function watcherBackend() {
  return parcelWatcher ? 'parcel' : 'fs.watch';
}

const watchers = new Map(); // cwd -> { watcher, bootstrapWatchers, sub, timer, pending, backend }

function unwatchWorkspace(cwd, ownerId) {
  if (!cwd) return;
  const key = path.resolve(cwd);
  const rec = watchers.get(key);
  if (!rec) return;
  // Other subscribers (the live code index) keep the watcher; only this caller's callback goes.
  const owner = ownerId === undefined || ownerId === null ? 'default' : ownerId;
  rec.callbacks.delete(owner);
  if (rec.callbacks.size || (rec.listeners && rec.listeners.size)) return;
  closeWatcher(key, rec);
}

// Native (@parcel/watcher) subscribes and unsubscribes still running. The process must not exit while one
// is in flight: the native thread is torn down under it and the process dies with SIGTRAP (hunt 58).
const inflight = new Set();
function track(p) {
  const t = Promise.resolve(p).catch(() => {}).finally(() => inflight.delete(t));
  inflight.add(t);
  return t;
}
/** Resolves once no native subscribe/unsubscribe is in flight. */
async function settled() {
  while (inflight.size) await Promise.all([...inflight]);
}

function closeWatcher(key, rec) {
  if (rec.timer) clearTimeout(rec.timer);
  try { if (rec.watcher) rec.watcher.close(); } catch (_) {}
  for (const bw of rec.bootstrapWatchers || []) {
    try { bw.close(); } catch (_) {}
  }
  rec.bootstrapWatchers = [];
  try { if (rec.sub && typeof rec.sub.unsubscribe === 'function') track(rec.sub.unsubscribe()); } catch (_) {}
  rec.sub = null;
  watchers.delete(key);
}

function unwatchAll() {
  for (const [k, rec] of [...watchers.entries()]) closeWatcher(k, rec);
  return settled();
}

function watchWorkspace(cwd, onChange, ownerId) {
  const ownerKey = ownerId === undefined || ownerId === null ? 'default' : ownerId;
  if (!cwd) return { ok: false, error: 'cwd required' };
  const root = path.resolve(cwd);
  if (!fs.existsSync(root)) return { ok: false, error: 'Workspace missing' };
  if (watchers.has(root)) {
    const existing = watchers.get(root);
    if (typeof onChange === 'function') existing.callbacks.set(ownerKey, onChange);
    return { ok: true, cwd: root, alreadyWatching: true, backend: existing.backend };
  }

  const pending = new Map(); // relPath -> eventType
  const flush = () => {
    rec.timer = null;
    const events = [...pending.entries()].map(([relPath, eventType]) => ({
      cwd: root,
      relPath,
      path: relPath ? path.join(root, relPath) : root,
      eventType,
    }));
    pending.clear();
    if (!events.length) return;
    for (const [k, cb] of [...rec.callbacks]) {
      let r; try { r = cb(events); } catch (_) {}
      if (r === false) rec.callbacks.delete(k); // window gone
    }
    for (const fn of rec.listeners) { try { fn(events); } catch (_) {} }
  };
  const scheduleEvent = (rel, eventType) => {
    if (rel && isIgnoredWatchPath(rel)) return;
    pending.set(rel, eventType || 'change');
    if (rec.timer) clearTimeout(rec.timer);
    rec.timer = setTimeout(flush, 120);
    if (rec.timer && typeof rec.timer.unref === 'function') rec.timer.unref();
  };
  const rec = { watcher: null, bootstrapWatchers: [], sub: null, timer: null, pending, backend: 'fs.watch', callbacks: new Map(), listeners: new Set() };

  if (typeof onChange === 'function') rec.callbacks.set(ownerKey, onChange);

  if (!parcelWatcher) {
    // macOS: one stream of the system for all folders, in Rust. Ignored paths and the joining stay there too, so an
    // install of packages does not wake this thread.
    rec.watcher = require('../native/files').watch({ root, any: [...WATCH_IGNORE_ANYWHERE], top: [...WATCH_IGNORE_ROOT], temp: '.akron-tmp-', ms: 120, quiet: true }, (changes) => {
      for (const [rel, eventType] of changes) pending.set(rel, eventType);
      flush();
    });
    if (rec.watcher) {
      rec.watcher.on('error', () => closeWatcher(root, rec));
      watchers.set(root, rec);
      return { ok: true, cwd: root, backend: 'fs.watch' };
    }
  }

  if (parcelWatcher && typeof parcelWatcher.subscribe === 'function') {
    rec.backend = 'parcel';
    watchers.set(root, rec);
    // Synchronous bootstrap fs.watch (plus 1-level child dirs on Linux where fs.watch is non-recursive)
    // covers the async gap before @parcel/watcher's native inotify/FSEvents subscription resolves.
    const attachBootstrap = (dir, prefix = '') => {
      try {
        const w = fs.watch(dir, { recursive: process.platform !== 'linux' }, (eventType, filename) => {
          const raw = filename ? String(filename).replace(/\\/g, '/') : '';
          const rel = prefix ? (raw ? `${prefix}/${raw}` : prefix) : raw;
          scheduleEvent(rel, eventType || 'change');
        });
        w.on('error', () => {
          try { w.close(); } catch (_) {}
          const i = rec.bootstrapWatchers.indexOf(w);
          if (i >= 0) rec.bootstrapWatchers.splice(i, 1);
        });
        rec.bootstrapWatchers.push(w);
      } catch (_) {}
    };
    attachBootstrap(root);
    if (process.platform === 'linux') {
      try {
        for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
          if (ent.isDirectory() && !DEFAULT_IGNORE_DIRS.has(ent.name) && !DEFAULT_IGNORE_ROOT_DIRS.has(ent.name)) {
            attachBootstrap(path.join(root, ent.name), ent.name);
          }
        }
      } catch (_) {}
    }
    track(parcelWatcher.subscribe(root, (err, events) => {
      if (err || !Array.isArray(events)) return;
      for (const ev of events) {
        const rel = ev && ev.path ? path.relative(root, ev.path).replace(/\\/g, '/') : '';
        scheduleEvent(rel, ev && ev.type ? ev.type : 'change');
      }
    }, {
      // Plain names are root-relative for @parcel/watcher; globs reach nested folders.
      ignore: ['**/.git', '**/node_modules', '**/__pycache__', 'dist', 'release', 'build', '.next', '**/*.akron-tmp-*'],
    }).then((sub) => {
      for (const bw of rec.bootstrapWatchers) { try { bw.close(); } catch (_) {} }
      rec.bootstrapWatchers = [];
      if (watchers.get(root) === rec) rec.sub = sub;
      else track(sub.unsubscribe());
    }).catch(() => {}));
    return { ok: true, cwd: root, backend: 'parcel' };
  }

  try {
    rec.watcher = fs.watch(root, { recursive: process.platform !== 'linux' }, (eventType, filename) => {
      const rel = filename ? String(filename).replace(/\\/g, '/') : '';
      scheduleEvent(rel, eventType || 'change');
    });
    rec.watcher.on('error', () => {
      // EPERM (workspace deleted on Windows), ENOSPC (inotify limit): no live updates, but no crash.
      closeWatcher(root, rec);
    });
    watchers.set(root, rec);
    return { ok: true, cwd: root, backend: 'fs.watch' };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

/**
 * Another listener on the workspace watcher (the live code index), next to the IDE's own callback:
 * starts the watcher when nobody watches yet. Returns the unsubscribe function; the watcher closes
 * when its last listener and the IDE callback are gone.
 */
function subscribeWorkspace(cwd, fn) {
  if (!cwd || typeof fn !== 'function') return () => {};
  const root = path.resolve(cwd);
  if (!watchers.has(root)) {
    const r = watchWorkspace(root, null);
    if (!r || !r.ok) return () => {};
  }
  const rec = watchers.get(root);
  if (!rec) return () => {};
  rec.listeners.add(fn);
  return () => {
    const cur = watchers.get(root);
    if (!cur) return;
    cur.listeners.delete(fn);
    if (!cur.listeners.size && !cur.callbacks.size) closeWatcher(root, cur);
  };
}

module.exports = {
  isIgnoredWatchPath,
  subscribeWorkspace,
  readTree,
  readTreeAsync,
  readFile,
  writeFile,
  createEntry,
  renameEntry,
  duplicateEntry,
  deleteEntry,
  revealInOS,
  watchWorkspace,
  unwatchWorkspace,
  unwatchAll,
  settled,
  parcelAllowed,
  detectLanguage,
  watcherBackend,
};
