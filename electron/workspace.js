'use strict';
// Session project folders — the "auto create a project folder for every build"
// behaviour Claude Desktop has. Each conversation gets its own working directory
// under ~/Akron Bot/<slug>, created lazily on first run and shown in the composer.
//
// Persistence: ~/.autobot/workspaces.json  ->  { [convId]: { dir, title, at } }

const os = require('os');
const path = require('path');
const fs = require('fs');
const store = require('./store');
const { expandPath } = require('./paths');
const mindmap = require('./mindmap');

const ROOT = path.join(os.homedir(), 'Akron Bot');
// Rebrand: projects used to live under `~/Helio Bot`. The tree is moved once
// (only when the new root does not exist yet) and every stored dir is rewritten
// so conversations keep pointing at the folder their files actually live in.
const LEGACY_ROOT = path.join(os.homedir(), 'Helio Bot');
const FILE = path.join(store.DATA_DIR, 'workspaces.json');

// Hunt 51: a workspaces.json that cannot be parsed reads as {} — and the next write() would replace
// every conversation's folder link with a near-empty map. Before that can happen the unreadable file
// is copied once to workspaces.json.bad-<timestamp> (the same bytes are never copied twice).
function keepBadCopy(target, text) {
  try {
    const dir = path.dirname(target);
    const prefix = `${path.basename(target)}.bad-`;
    for (const n of fs.readdirSync(dir)) {
      if (!n.startsWith(prefix)) continue;
      try { if (fs.readFileSync(path.join(dir, n), 'utf8') === text) return; } catch (_) {}
    }
    const base = path.join(dir, `${prefix}${new Date().toISOString().replace(/[:.]/g, '-')}`);
    let out = base;
    for (let i = 2; fs.existsSync(out); i += 1) out = `${base}-${i}`;
    fs.writeFileSync(out, text, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  } catch (_) {}
}
function read(file) {
  const target = file || FILE;
  let text;
  try { text = fs.readFileSync(target, 'utf8'); } catch (_) { return {}; }
  try { return JSON.parse(text) || {}; } catch (_) {
    if (text.trim()) keepBadCopy(target, text);
    return {};
  }
}
/** Temp file + rename: a crash or full disk mid-write never leaves a half-written workspaces.json. */
function write(map, file) {
  let target = file || FILE;
  try { target = fs.realpathSync(target); } catch (_) {}
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2), 'utf8');
    fs.renameSync(tmp, target);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (_) {}
    throw e;
  }
}

function slugify(title, fallback) {
  const s = String(title || '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return s || (fallback || 'project');
}

// A folder name that carries no information about the project. Conversations
// used to mint `project` from an empty title on the very first run, then mint a
// SECOND folder once the real title existed — the file landed in the abandoned
// one and the site "was never made". Untitled conversations now get a
// `untitled-<id6>` stub, so that shape is generic too.
const GENERIC = /^(project|untitled|scratch|user|default)(-[a-z0-9]{1,10})?$/i;
function isGenericDirName(p) {
  return !p || GENERIC.test(path.basename(String(p)));
}

/** Move `from` → `to` (same filesystem rename), preserving everything inside. */
function migrateDir(from, to) {
  try {
    if (!from || !to || from === to) return false;
    if (!fs.existsSync(from)) return false;
    if (fs.existsSync(to)) return false;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    try {
      fs.renameSync(from, to);
    } catch (_) {
      // Cross-device fallback: copy then remove.
      fs.cpSync(from, to, { recursive: true });
      fs.rmSync(from, { recursive: true, force: true });
    }
    return true;
  } catch (_) { return false; }
}

// Where project folders go when the normal root cannot be used: the drive it
// lives on is unplugged (a symlink to an external disk), it is read-only, or
// full. Always on the local disk, next to Akron's own data. A turn must never
// hang or fail because a folder could not be created.
const FALLBACK_ROOT = path.join(store.DATA_DIR, 'workspaces');

/** mkdir -p that reports instead of throwing. */
function tryMkdir(dir) {
  try { fs.mkdirSync(dir, { recursive: true }); return fs.statSync(dir).isDirectory() ? null : new Error('not a directory'); } catch (e) { return e; }
}

/** Why a folder cannot be used, in words a person can act on. */
function explain(dir, err) {
  const code = err && err.code;
  const where = String(dir || '').replace(os.homedir(), '~');
  if (code === 'ENOENT' || code === 'ENOTDIR') return `${where} is not available (is its drive unplugged?)`;
  if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') return `${where} is not writable`;
  if (code === 'ENOSPC') return `the disk holding ${where} is full`;
  return `${where} could not be created (${code || (err && err.message) || 'unknown error'})`;
}

/** A folder for `slug` under the local fallback root (the temp dir as a last resort). */
/** True for a folder Akron made in a backup location (its own data dir or the temp dir). */
function isFallbackDir(dir, opts) {
  const d = path.resolve(String(dir || ''));
  const roots = [(opts && opts.fallbackRoot) || FALLBACK_ROOT, path.join(os.tmpdir(), 'akron-workspaces')];
  return roots.some((r) => d.startsWith(path.resolve(r) + path.sep));
}

function fallbackDir(slug, fallbackRoot) {
  const root = fallbackRoot || FALLBACK_ROOT;
  const dir = path.join(root, slug);
  if (!tryMkdir(dir)) return dir;
  const tmp = path.join(os.tmpdir(), 'akron-workspaces', slug);
  tryMkdir(tmp);
  return tmp;
}

/**
 * The folder a run will really use. `wanted` is used when it exists or can be
 * created; otherwise a local fallback folder, with the reason. Never throws.
 */
// Akron Doctor listens here, so a folder on a vanished drive is reported at once.
const fallbackListeners = [];
function onFallback(fn) { if (typeof fn === 'function') fallbackListeners.push(fn); }
function tellFallback(info) { for (const fn of fallbackListeners) { try { fn(info); } catch (_) {} } }

function usable(wanted, slug, opts) {
  const options = opts || {};
  // `~/…` is the home folder: `/cwd ~/…` was taken literally and replaced by a fallback folder
  // (3 Dec, item 40 hand test).
  const raw = String(wanted || '').trim();
  const w = raw ? expandPath(raw) : '';
  if (w) {
    const err = tryMkdir(w);
    if (!err) return { dir: w, fallback: false };
    const out = { dir: fallbackDir(slug || path.basename(w) || 'project', options.fallbackRoot), fallback: true, wanted: w, reason: explain(w, err) };
    tellFallback(out);
    return out;
  }
  return { dir: fallbackDir(slug || 'project', options.fallbackRoot), fallback: true, wanted: '', reason: 'no folder was given' };
}

// Find a free directory name under `root` for the given slug.
function freshDir(slug, root) {
  const base = path.join(root || ROOT, slug);
  if (!fs.existsSync(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const cand = path.join(root || ROOT, `${slug}-${i}`);
    if (!fs.existsSync(cand)) return cand;
  }
  return path.join(root || ROOT, `${slug}-${Date.now()}`);
}

/** Ensure a conversation has a project folder; returns { dir, created }. */
function ensure(convId, title, opts) {
  const options = opts || {};
  const map = read(options.file);
  const id = convId || '__default';
  const wantTitle = String(title || '').trim();
  const existing = map[id];
  // The stored folder's parent is gone (drive unplugged): keep the pointer so the
  // conversation returns to its real folder when the drive is back, and work in
  // a local folder meanwhile.
  if (existing && existing.dir && !fs.existsSync(existing.dir) && !fs.existsSync(path.dirname(existing.dir))) {
    const u = usable(existing.offlineDir || '', path.basename(existing.dir), options);
    const dir = existing.offlineDir && !u.fallback ? existing.offlineDir : u.dir;
    if (existing.offlineDir !== dir) { map[id] = { ...existing, offlineDir: dir }; try { write(map, options.file); } catch (_) {} }
    const res = { dir, created: false, title: wantTitle || existing.title, fallback: true, wanted: existing.dir, reason: explain(existing.dir, { code: 'ENOENT' }) };
    tellFallback(res);
    return res;
  }
  // A folder made while the drive was away moves home once the normal root works again
  // (every conversation that shared it follows), so nothing stays in the backup spot.
  if (existing && existing.dir && fs.existsSync(existing.dir) && isFallbackDir(existing.dir, options) && !tryMkdir(options.root || ROOT)) {
    const target = freshDir(path.basename(existing.dir), options.root);
    if (migrateDir(existing.dir, target)) {
      for (const k of Object.keys(map)) if (map[k] && map[k].dir === existing.dir) map[k] = { ...map[k], dir: target, rehomedFrom: existing.dir };
      try { write(map, options.file); } catch (_) {}
      return { dir: target, created: false, title: wantTitle || existing.title, rehomed: true };
    }
  }
  if (existing && existing.dir && fs.existsSync(existing.dir)) {
    // Heal the old split: a folder minted from an empty title (slug `project`,
    // `untitled`) gets renamed once the real conversation title is known, so the
    // site the agent wrote is always in the folder the conversation points at.
    const staleTitle = !String(existing.title || '').trim();
    if (wantTitle && staleTitle && isGenericDirName(existing.dir)) {
      const target = freshDir(slugify(wantTitle, 'untitled-' + String(id).replace(/[^a-z0-9]/gi, '').slice(0, 6)), options.root);
      if (migrateDir(existing.dir, target)) {
        map[id] = { dir: target, title: wantTitle, at: Date.now(), auto: true, migratedFrom: existing.dir };
        write(map, options.file);
        try { mindmap.ensureStub(target, wantTitle); } catch (_) {}
        return { dir: target, created: false, title: wantTitle, migrated: true };
      }
    }
    // Keep the stored title fresh so a later switch sees the real project name.
    if (wantTitle && wantTitle !== existing.title) {
      map[id] = { ...existing, title: wantTitle };
      write(map, options.file);
    }
    return { dir: existing.dir, created: false, title: wantTitle || existing.title };
  }
  // Never mint an uninformative `project` folder: an untitled conversation gets
  // a stable unique stub name, then is renamed when the title arrives.
  const stub = 'untitled-' + String(id).replace(/[^a-z0-9]/gi, '').slice(0, 6);
  const slug = slugify(wantTitle, stub);
  const wanted = freshDir(slug, options.root);
  const u = usable(wanted, slug, options);
  const dir = u.dir;
  map[id] = { dir, title: wantTitle, at: Date.now(), auto: true };
  try { write(map, options.file); } catch (_) {}
  // Every project auto-creates a mindmap so any model that takes over the
  // conversation on a switch knows the goal, progress and files.
  try { mindmap.ensureStub(dir, wantTitle); } catch (_) {}
  return { dir, created: true, title: wantTitle, fallback: u.fallback, wanted: u.wanted, reason: u.reason };
}

// Folders that only ever contain the generated mindmap stub carry no project.
function projectFiles(dir) {
  try {
    return fs.readdirSync(dir).filter((f) => !['MINDMAP.md', '.DS_Store', 'node_modules', '.git'].includes(f));
  } catch (_) { return []; }
}

/** The user's original ask, as recorded in the project mindmap. */
function goalOf(dir) {
  try {
    const raw = fs.readFileSync(path.join(dir, 'MINDMAP.md'), 'utf8');
    const m = /##\s*Goal\s*\n+\s*([^\n]+)/i.exec(raw);
    return m ? m[1].trim() : '';
  } catch (_) { return ''; }
}

/**
 * One-off repair for workspaces.json entries created before the migration fix:
 * files written into a generic folder (`project`, `project-2`) are moved into the
 * titled conversation folder that is still empty. Startup-safe and deliberately
 * conservative: it only acts when there is EXACTLY ONE generic folder holding
 * project files and EXACTLY ONE empty titled folder, so it can never shuffle a
 * deliverable into an unrelated conversation (which is the bug it exists to fix).
 */
function reconcile(opts) {
  const options = opts || {};
  const root = options.root || ROOT;
  const map = read(options.file);
  let changed = false;
  // Only folders under the projects root: this repair is about Akron's own project folders, and a
  // chat folder elsewhere may sit in a macOS-protected place (~/Documents): even existsSync there
  // made macOS ask for access and held the app at startup with no window (6 Dec).
  const inRoot = (d) => { const r = path.resolve(root) + path.sep; return path.resolve(String(d)).startsWith(r); };
  const entries = Object.keys(map)
    .map((id) => ({ id, ...map[id] }))
    .filter((e) => e.dir && inRoot(e.dir) && fs.existsSync(e.dir));
  const uniq = (list) => {
    const seen = new Set();
    return list.filter((e) => {
      const key = path.resolve(e.dir);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  };
  const generic = uniq(entries.filter((e) => isGenericDirName(e.dir) && projectFiles(e.dir).length > 0));
  const titledEmpty = uniq(entries.filter((e) => !isGenericDirName(e.dir) && projectFiles(e.dir).length === 0));
  // Also consider on-disk generic folders that lost their map entry (e.g. the old
  // `__default` pointer was overwritten by a later ensure()).
  let orphan = [];
  try {
    orphan = fs.readdirSync(root)
      .filter((name) => GENERIC.test(name))
      .map((name) => path.join(root, name))
      .filter((dir) => fs.statSync(dir).isDirectory()
        && !entries.some((e) => path.resolve(e.dir) === path.resolve(dir))
        && projectFiles(dir).length > 0)
      .map((dir) => ({ id: null, dir }));
  } catch (_) {}
  const sources = uniq([...generic, ...orphan]);
  if (sources.length !== 1) return false;
  const g = sources[0];

  // Pick the destination. One empty titled folder is the obvious answer; when
  // several are empty, match the source's own MINDMAP goal to the folder slug so
  // a deliverable is only ever moved into the conversation it belongs to.
  let target = titledEmpty.length === 1 ? titledEmpty[0] : null;
  if (!target && titledEmpty.length > 1) {
    const wantSlug = slugify(goalOf(g.dir) || g.title || '');
    if (wantSlug) {
      const hits = titledEmpty.filter((t) => {
        const b = path.basename(t.dir);
        return b === wantSlug || b.startsWith(wantSlug) || wantSlug.startsWith(b);
      });
      if (hits.length === 1) target = hits[0];
    }
  }
  if (!target) return false;
  try {
    for (const f of fs.readdirSync(g.dir)) {
      if (f === 'MINDMAP.md' || f === '.DS_Store') continue;
      const dest = path.join(target.dir, f);
      if (fs.existsSync(dest)) continue;
      fs.renameSync(path.join(g.dir, f), dest);
    }
    if (g.id) delete map[g.id];
    changed = true;
    try { console.log(`[workspace] moved files ${g.dir} → ${target.dir}`); } catch (_) {}
  } catch (_) { return false; }
  if (changed) write(map, options.file);
  return changed;
}

/** Return the workspace for a conversation, or null. */
/** The folder that holds every project is never one conversation's folder. */
function isShelf(dir) {
  if (!dir) return false;
  const d = path.resolve(String(dir));
  return d === path.resolve(ROOT) || d === path.resolve(FALLBACK_ROOT);
}

function get(convId) {
  const id = convId || '__default';
  const e = read()[id];
  // A conversation pointed at the shelf has no folder of its own yet: the
  // caller then gives it one, so its IDE shows one project, not all of them.
  if (e && e.dir && fs.existsSync(e.dir) && !isShelf(e.dir)) return e;
  return null;
}

// Hunt 58 (d15): setDir takes a path from the renderer (autobot:setWorkspace) and used to create it and write
// .autobot/MINDMAP.md into it, whatever it was: ~/.ssh, ~/Library/LaunchAgents, the home folder itself (whose
// .autobot is Akron's own data folder), a system folder. Those are refused now (nothing is created or written,
// the conversation keeps its folder), and the stub is written only into a folder created here or one that
// already holds a project.
const PROJECT_MARKERS = ['.git', 'package.json', 'pyproject.toml', 'requirements.txt', 'go.mod', 'Cargo.toml', 'pom.xml',
  'build.gradle', 'Gemfile', 'composer.json', 'Makefile', 'CMakeLists.txt', 'README.md', '.autobot', 'MINDMAP.md'];

function isInsideOrSame(child, dir) {
  const rel = path.relative(dir, child);
  return rel === '' || (!!rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}

/** Why `dir` can never be a conversation's folder ('' when it can). */
function refusedWorkspaceDir(dir) {
  const sameFile = require('./same-file');
  const fold = (p) => (process.platform === 'darwin' ? sameFile.foldLetters(p) : process.platform === 'win32' ? p.toLowerCase() : p);
  let real = dir;
  try { real = fs.realpathSync(dir); } catch (_) { real = dir; }
  const home = os.homedir();
  const dataDir = process.env.AUTOBOT_HOME || path.join(home, '.autobot');
  const keyDirs = ['.ssh', '.gnupg', '.aws', '.kube', '.docker', '.config/gh', '.config/akron-release', '.config/akron-backup',
    'Library/LaunchAgents', 'Library/Keychains', '.config/autostart', 'AppData/Roaming/Microsoft/Windows/Start Menu/Programs/Startup'].map((d) => path.join(home, d));
  const sys = process.platform === 'win32'
    ? [process.env.SystemRoot || 'C:\\Windows', process.env.ProgramFiles || 'C:\\Program Files', process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', process.env.ProgramData || 'C:\\ProgramData']
    : ['/System', '/bin', '/sbin', '/etc', '/private/etc', '/usr/bin', '/usr/sbin', '/usr/lib', '/Library/LaunchAgents', '/Library/LaunchDaemons', '/Library/StartupItems', '/boot', '/proc', '/sys', '/dev'];
  let forms = [path.resolve(dir), path.resolve(real)];
  try { // the other names the disk has for it (same-file.js)
    if (sameFile.hidesName(forms[0])) return 'a folder that does not say where it is';
    const byId = sameFile.known([home, dataDir, path.join(home, '.autobot'), FALLBACK_ROOT, ...keyDirs, ...sys].map((d) => path.resolve(d)));
    forms.push(sameFile.spelled(forms[1]));
    forms.push(...forms.flatMap((f) => sameFile.otherNames(f, byId)));
  } catch (_) { return 'a folder that could not be checked'; }
  forms = [...new Set(forms.map(fold))];
  const same = (a) => forms.includes(fold(path.resolve(a)));
  const under = (a) => forms.some((f) => isInsideOrSame(f, fold(path.resolve(a))));
  if (forms.some((f) => f === fold(path.parse(f).root))) return 'the top of the disk';
  if (same(home)) return 'the home folder itself';
  // Conversation folders made in the fallback root (<data>/workspaces/…) are fine; the rest of the data folder is not.
  if ((under(dataDir) || under(path.join(home, '.autobot'))) && !forms.some((f) => isInsideOrSame(f, fold(path.resolve(FALLBACK_ROOT))) && f !== fold(path.resolve(FALLBACK_ROOT)))) return "Akron Code's own data folder";
  if (keyDirs.some(under)) return 'a folder that holds keys or start-up programs';
  try { if (require('./sandbox').isProtectedCredentialPath(dir)) return 'a credential store'; } catch (_) { return 'a folder that could not be checked'; }
  if (sys.some((s) => under(s))) return 'a system folder';
  return '';
}

/** Point a conversation at an explicit directory (user-chosen). */
function setDir(convId, dir) {
  const map = read();
  const id = convId || '__default';
  const resolved = path.resolve(expandPath(dir));
  const why = refusedWorkspaceDir(resolved);
  if (why) {
    try { console.warn(`[workspace] refused ${resolved}: ${why}`); } catch (_) {}
    const cur = map[id] && map[id].dir && fs.existsSync(map[id].dir) ? map[id] : null;
    return { ...(cur || { dir: '', title: '' }), refused: true, error: `A conversation cannot work in ${why}.` };
  }
  const existed = fs.existsSync(resolved);
  fs.mkdirSync(resolved, { recursive: true });
  map[id] = { dir: resolved, title: path.basename(resolved), at: Date.now() };
  write(map);
  const isProject = !existed || isInsideOrSame(resolved, path.resolve(ROOT)) || PROJECT_MARKERS.some((m) => { try { return fs.existsSync(path.join(resolved, m)); } catch (_) { return false; } });
  if (isProject) { try { mindmap.ensureStub(resolved, path.basename(resolved)); } catch (_) {} }
  return map[id];
}

/** Scratch folder for scheduled / headless runs. */
function scratch() {
  return usable(path.join(ROOT, 'scratch'), 'scratch').dir;
}

// One-time rebrand migration: projects used to live under `~/Helio Bot`. Move the
// tree when the new root is absent, then rewrite stored absolute dirs that still
// point into the legacy root so no conversation loses its folder.
(function migrateLegacyRoot() {
  try {
    if (!fs.existsSync(ROOT) && fs.existsSync(LEGACY_ROOT)) migrateDir(LEGACY_ROOT, ROOT);
  } catch (_) {}
  try {
    const map = read();
    let dirty = false;
    for (const id of Object.keys(map)) {
      const d = map[id] && map[id].dir;
      if (typeof d !== 'string' || !d.startsWith(LEGACY_ROOT + path.sep)) continue;
      map[id] = { ...map[id], dir: path.join(ROOT, d.slice(LEGACY_ROOT.length + 1)) };
      dirty = true;
    }
    if (dirty) write(map);
  } catch (_) {}
})();

// "Work in the folder /Users/me/Projects/shop" — the folder a prompt names as
// the place to work. Paths may contain spaces, so the candidate is shortened
// word by word until it is an existing directory. Only absolute paths and ~/
// count, and only when the prompt says to work there (a path merely mentioned
// is not a workspace). Returns '' when nothing qualifies.
function folderNamedIn(text, opts) {
  const isDir = (opts && opts.isDir) || ((d) => { try { return fs.statSync(d).isDirectory(); } catch (_) { return false; } });
  const head = String(text || '').slice(0, 600);
  const m = /\b(?:work(?:ing)?|build(?:ing)?|continue|create (?:everything|it|the project)|the project is|project lives?)\s+(?:only\s+)?(?:in|inside|under|at)\s+(?:the\s+)?(?:folder|directory|dir|project|repo(?:sitory)?|workspace)?\s*:?\s*[`"']?((?:~|\/)[^\n`"'()<>]*)/i.exec(head);
  if (!m) {
    // The everyday form: "In ~/shop, fix …", "In the folder ~/shop the tests fail …".
    // Only an existing folder inside the home folder counts here, so a path that is
    // merely mentioned ("the logs in /var/log") never becomes the workspace. Found on
    // 2 Dec 2026: every such prompt ran in the chat's previous folder, so a team's
    // worktrees and lanes never started and the IDE showed the wrong project.
    const g = /(?:^|[\s(])(?:in|inside)\s+(?:the\s+)?(?:folder|directory|dir|project|repo(?:sitory)?)?\s*:?\s*[`"']?((?:~|\/)[^\n`"'()<>,]*)/i.exec(head);
    if (!g) return '';
    const homeDir = (opts && opts.home) || os.homedir();
    const words = g[1].trim().split(/\s+/).slice(0, 10);
    for (let k = words.length; k >= 1; k--) {
      const abs = path.resolve(expandPath(words.slice(0, k).join(' ').replace(/[.,;:!?]+$/, '')));
      if (abs === homeDir || !abs.startsWith(homeDir + path.sep) || !isDir(abs) || isShelf(abs)) continue;
      // Not the standard folders ("put it in ~/Downloads"); a folder right under home
      // only when it is a project, deeper folders always.
      const rel = path.relative(homeDir, abs).split(path.sep);
      if (/^(Desktop|Documents|Downloads|Pictures|Movies|Music|Public|Videos|Library|Applications|AppData|OneDrive|Dropbox|iCloud Drive)$/i.test(rel[0]) && rel.length === 1) continue;
      if (/^(Library|Applications|AppData)$/i.test(rel[0])) continue;
      const looksLikeProject = ['.git', 'package.json', 'pyproject.toml', 'requirements.txt', 'go.mod', 'Cargo.toml', 'pom.xml', 'composer.json', 'Gemfile', 'AGENTS.md', 'CLAUDE.md'].some((f) => { try { fs.statSync(path.join(abs, f)); return true; } catch (_) { return false; } });
      if (rel.length >= 2 || looksLikeProject) return abs;
    }
    return '';
  }
  // Longest existing folder first: the path may contain spaces, and the rest of
  // the sentence follows it, so try the first 10 words, then 9, … then 1.
  const words = m[1].trim().split(/\s+/).slice(0, 10);
  const home = (opts && opts.home) || os.homedir();
  const exists = (opts && opts.exists) || ((d) => { try { fs.statSync(d); return true; } catch (_) { return false; } });
  const cands = [];
  for (let k = words.length; k >= 1; k--) {
    const cand = words.slice(0, k).join(' ').replace(/[.,;:!?]+$/, '');
    if (cand.length < 2) continue;
    cands.push(path.resolve(expandPath(cand)));
  }
  // Never the home folder, a drive root or a top-level system folder.
  const allowed = (abs) => abs !== home && abs.split(path.sep).filter(Boolean).length >= 2;
  for (const abs of cands) if (allowed(abs) && isDir(abs)) return abs;
  // A folder that does not exist yet ("Work in the folder ~/akron-clinic. Build…"):
  // the run creates it, so it is the workspace from the start. Before, the run
  // stayed in the conversation's previous folder and the IDE never showed the
  // project. Only inside the home folder, only when its parent exists, and only
  // a last part without spaces (so the rest of the sentence is never a name).
  for (const abs of cands) {
    const parent = path.dirname(abs);
    const name = path.basename(abs);
    if (!allowed(abs) || /\s/.test(name) || exists(abs)) continue;
    if (!(abs.startsWith(home + path.sep)) || !isDir(parent)) continue;
    if (isShelf(abs)) continue;
    return abs;
  }
  return '';
}

/**
 * The project folder that holds these files: the nearest folder at or above
 * their common directory that looks like a project root. '' when the files do
 * not point at one folder worth showing (the home folder, a drive root).
 */
function projectRootOf(paths, { home = os.homedir(), roots = [ROOT, FALLBACK_ROOT] } = {}) {
  const list = (Array.isArray(paths) ? paths : []).map((p) => path.resolve(expandPath(String(p || '')))).filter((p) => path.isAbsolute(p));
  if (!list.length) return '';
  let parts = path.dirname(list[0]).split(path.sep);
  for (const p of list.slice(1)) {
    const q = path.dirname(p).split(path.sep);
    let i = 0;
    while (i < parts.length && i < q.length && parts[i] === q[i]) i += 1;
    parts = parts.slice(0, i);
  }
  const common = parts.join(path.sep) || path.sep;
  // Never the home folder, a drive root, or the folder that holds every
  // project (or anything above it): none of those is one project.
  const shelves = (roots || []).filter(Boolean).map((r) => path.resolve(String(r)));
  const ok = (d) => d && d !== path.sep && path.resolve(d) !== path.resolve(home)
    && d.split(path.sep).filter(Boolean).length >= 2
    && !shelves.some((r) => r === path.resolve(d) || r.startsWith(path.resolve(d) + path.sep))
    && fs.existsSync(d);
  const MARKERS = ['package.json', '.git', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'pom.xml', 'Gemfile', 'composer.json'];
  // Files inside the shelf belong to its first-level folder: that is the project.
  for (const r of shelves) {
    if (path.resolve(common).startsWith(r + path.sep)) {
      const child = path.join(r, path.resolve(common).slice(r.length + 1).split(path.sep)[0]);
      return fs.existsSync(child) ? child : '';
    }
  }
  // Only a folder that is visibly a project counts. A bare "common folder" of
  // some files is a guess, and a wrong guess moves a conversation to the wrong
  // place (it once moved one to the folder holding all projects).
  let dir = common;
  for (let i = 0; i < 5 && ok(dir); i++) {
    if (MARKERS.some((m) => fs.existsSync(path.join(dir, m)))) return dir;
    dir = path.dirname(dir);
  }
  return '';
}

module.exports = { refusedWorkspaceDir, isShelf, projectRootOf, folderNamedIn, ROOT, FALLBACK_ROOT, ensure, usable, isFallbackDir, onFallback, get, setDir, scratch, read, write, slugify, reconcile, isGenericDirName, migrateDir };
