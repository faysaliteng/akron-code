'use strict';
// Lanes: a Swarm worker's worktree that can actually run the project.
//
// A bare `git worktree add` gives a worker the tracked files only: no
// node_modules, no .env, no local database, and every worker's dev server
// fights for the same port. Workers then either could not run anything or
// wrote into the user's real database. A lane fixes that:
//   - dependencies: ignored dependency folders (node_modules, .venv, vendor)
//     are linked from the main checkout, read-only by convention, instant;
//   - secrets/config: ignored .env files are copied (a private copy);
//   - database: ignored SQLite files are copied, so each worker writes its own;
//   - port: each lane gets a free port, written into its private .env and told
//     to the worker;
//   - the project's own setup hooks (.akron/worktree.json "setup") run.
// Only files git already ignores are linked or copied, so a worker's
// `git add -A` can never commit them.
//
// All git calls here are asynchronous: a git that never returns must not
// freeze Electron's main process (a live 14-agent run once hung 21 minutes).

const fs = require('fs');
const path = require('path');
const net = require('net');
const { execFile } = require('child_process');

const DEP_DIRS = ['node_modules', '.venv', 'venv', 'vendor', '.pnpm-store'];
const DB_RE = /\.(db|sqlite|sqlite3)$/i;
const ENV_RE = /^\.env(\.[\w.-]+)?$/;
const MAX_DB_BYTES = 200 * 1024 * 1024;

/** git, asynchronously, with a hard time limit. Resolves stdout (string with encoding, else Buffer). */
function gitRun(args, opts = {}) { return require('./git-turns').inTurn(args, opts.cwd, (a) => gitOnce(a, opts)); }
function gitOnce(args, opts) {
  return new Promise((resolve, reject) => {
    execFile('git', require('./git-safe').gitArgsFor(args, opts.cwd), {
      cwd: opts.cwd,
      timeout: opts.timeout || 60000,
      killSignal: 'SIGKILL',
      maxBuffer: opts.maxBuffer || 64 * 1024 * 1024,
      encoding: opts.encoding || 'buffer',
      windowsHide: true,
      env: opts.env || process.env,
    }, (err, stdout, stderr) => {
      if (err) { err.stderr = stderr; reject(err); return; }
      resolve(stdout);
    });
  });
}

async function isIgnored(gitRoot, rel) {
  try { await gitRun(['check-ignore', '-q', '--', rel], { cwd: gitRoot, timeout: 15000 }); return true; } catch (_) { return false; }
}

// The exclude rule for one dependency link: rooted at the worktree top, forward slashes, glob characters escaped.
function localExcludeRule(rel) {
  const parts = String(rel || '').split(/[\\/]+/).filter(Boolean).map((seg) => seg.replace(/[\\*?[\]!# ]/g, (c) => '\\' + c));
  return '/' + parts.join('/');
}

// A pattern in the repository's own, untracked exclude file (.git/info/exclude),
// shared by its worktrees. Written once, in a marked block; never in .gitignore.
async function addLocalExclude(gitRoot, name) {
  try {
    let common = String(await gitRun(['rev-parse', '--git-common-dir'], { cwd: gitRoot, encoding: 'utf8', timeout: 15000 })).trim();
    if (!path.isAbsolute(common)) common = path.resolve(gitRoot, common);
    const file = path.join(common, 'info', 'exclude');
    let text = '';
    try { text = fs.readFileSync(file, 'utf8'); } catch (_) {}
    // Hunt 58: the rule is anchored to the link's own place (`/node_modules`, `/web/vendor`). A bare name
    // matched at any depth in the MAIN repository too (the exclude file is shared), hiding every nested
    // vendor/ folder, including deliberately tracked Go or PHP vendor trees, from `git status` for good.
    // That place is already ignored in the main checkout (prepareLane checks it first), so the anchored
    // rule changes nothing there.
    const rule = localExcludeRule(name);
    const marker = '# Akron lanes: dependency links in worker worktrees';
    let lines = text.split(/\r?\n/);
    // Older versions wrote bare names in the block right under the marker: take those out.
    const at = lines.indexOf(marker);
    let migrated = false;
    if (at >= 0) {
      for (let i = at + 1; i < lines.length && lines[i] && !lines[i].startsWith('#');) {
        if (DEP_DIRS.includes(lines[i])) { lines.splice(i, 1); migrated = true; } else i++;
      }
    }
    if (lines.includes(rule) && !migrated) return;
    if (!lines.includes(rule)) {
      if (at >= 0) {
        let end = at + 1;
        while (end < lines.length && lines[end] && !lines[end].startsWith('#')) end++;
        lines.splice(end, 0, rule);
      } else {
        while (lines.length && lines[lines.length - 1] === '') lines.pop();
        lines.push(marker, rule);
      }
    }
    while (lines.length && lines[lines.length - 1] === '') lines.pop();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`;
    fs.writeFileSync(tmp, lines.join('\n') + '\n');
    fs.renameSync(tmp, file);
  } catch (_) {}
}

// A port is free only if both the wildcard address (what `listen(PORT)` in a dev server uses) and
// 127.0.0.1 can be bound: on macOS a 127.0.0.1 probe succeeds while another server holds *:PORT, so
// the port was handed out and the server started on it died with EADDRINUSE (5 Dec, item 47a).
function canBind(port, host) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', () => resolve(false));
    srv.listen(host ? { port, host } : { port }, () => srv.close(() => resolve(true)));
  });
}
async function freePort(start = 4100, tries = 200) {
  for (let port = start; port < start + tries; port++) {
    if (await canBind(port, '') && await canBind(port, '127.0.0.1')) return port;
  }
  return 0;
}

// Ports handed out in this app run, so two lanes started together differ.
const handedOut = new Set();
async function lanePort(index = 0) {
  let base = 4100 + (index % 50) * 10;
  for (let i = 0; i < 60; i++) {
    const p = await freePort(base, 10);
    if (p && !handedOut.has(p)) { handedOut.add(p); return p; }
    base += 10;
  }
  return 0;
}
function releasePort(p) { handedOut.delete(p); }

// One process-wide lane id: the key of the lane's Redis database, Postgres copy (<db>_lane_<id>), proxy
// address and port range. Per-run counters made two concurrent runs both lane 0, sharing a Redis db and
// letting one run's `DROP DATABASE IF EXISTS` drop the other's live copy (re-hunt 4). Never reused while live.
let laneIdSeq = 0;
const liveLaneIds = new Set();
function nextLaneId() {
  let id;
  do { id = ++laneIdSeq; } while (liveLaneIds.has(id));
  liveLaneIds.add(id);
  return id;
}

/** Folders (main checkout first, then up to two levels down) that hold a package manifest. */
function projectDirs(gitRoot) {
  const out = [''];
  const skip = new Set(['.git', ...DEP_DIRS, 'dist', 'build', '.next', 'coverage']);
  const walk = (rel, depth) => {
    if (depth > 2) return;
    let entries = [];
    try { entries = fs.readdirSync(path.join(gitRoot, rel), { withFileTypes: true }); } catch (_) { return; }
    for (const e of entries) {
      if (!e.isDirectory() || skip.has(e.name) || e.name.startsWith('.')) continue;
      const r = rel ? path.join(rel, e.name) : e.name;
      if (['package.json', 'pyproject.toml', 'requirements.txt', 'composer.json', 'Gemfile'].some((m) => fs.existsSync(path.join(gitRoot, r, m)))) out.push(r);
      walk(r, depth + 1);
    }
  };
  walk('', 1);
  return out;
}

function setEnvPort(file, port) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) {}
  const line = `PORT=${port}`;
  text = /^PORT=.*$/m.test(text) ? text.replace(/^PORT=.*$/m, line) : (text && !text.endsWith('\n') ? text + '\n' : text) + line + '\n';
  fs.writeFileSync(file, text);
}

/**
 * Make a fresh worktree runnable. Never throws: a lane that could not be fully
 * prepared is still a worktree, and the worker is told what it has.
 */
async function prepareLane({ gitRoot, wtDir, index = null, runHooks = null, pgClient = undefined }) {
  // The caller's number is a hint only; a number another live lane holds is replaced by a fresh one.
  if (index == null || liveLaneIds.has(index)) index = nextLaneId(); else { liveLaneIds.add(index); if (Number.isInteger(index) && index > laneIdSeq) laneIdSeq = index; }
  const lane = { index, port: 0, linked: [], copied: [], databases: [], hooks: [], postgres: null, redis: null, url: '' };
  if (!gitRoot || !wtDir) { liveLaneIds.delete(index); return lane; }
  try {
    return await prepareLaneInner({ gitRoot, wtDir, index, runHooks, pgClient, lane });
  } catch (e) {
    // Anything allocated before the throw (port, Redis db, proxy route, Postgres copy) goes back.
    try { await releaseLane(lane, { pgClient }); } catch (_) {}
    throw e;
  }
}

async function prepareLaneInner({ gitRoot, wtDir, index, runHooks, pgClient, lane }) {
  for (const rel of projectDirs(gitRoot)) {
    for (const dep of DEP_DIRS) {
      const src = path.join(gitRoot, rel, dep);
      const dst = path.join(wtDir, rel, dep);
      if (!fs.existsSync(src) || fs.existsSync(dst)) continue;
      if (!(await isIgnored(gitRoot, path.join(rel, dep)))) continue;
      try {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.symlinkSync(src, dst, process.platform === 'win32' ? 'junction' : 'dir');
        // "node_modules/" in .gitignore matches folders only, and git sees a link
        // as a file: the worker's `git add -A` would commit it. Keep the link only
        // if git ignores it in the worktree, adding a local exclude rule if needed.
        const r = path.join(rel, dep);
        if (!(await isIgnored(wtDir, r))) await addLocalExclude(gitRoot, r);
        if (await isIgnored(wtDir, r)) lane.linked.push(r);
        else fs.unlinkSync(dst);
      } catch (_) { try { if (fs.lstatSync(dst).isSymbolicLink()) fs.unlinkSync(dst); } catch (__) {} }
    }
    let entries = [];
    try { entries = fs.readdirSync(path.join(gitRoot, rel), { withFileTypes: true }); } catch (_) {}
    for (const e of entries) {
      if (!e.isFile() || !ENV_RE.test(e.name) || /\.example$|\.sample$|\.template$/.test(e.name)) continue;
      const r = path.join(rel, e.name);
      if (fs.existsSync(path.join(wtDir, r)) || !(await isIgnored(gitRoot, r))) continue;
      try { fs.copyFileSync(path.join(gitRoot, r), path.join(wtDir, r)); lane.copied.push(r); } catch (_) {}
    }
  }
  // SQLite files the project keeps out of git (data/app.db, dev.sqlite, …).
  let dbBytes = 0;
  const findDbs = (rel, depth) => {
    if (depth > 3) return [];
    let found = [];
    let entries = [];
    try { entries = fs.readdirSync(path.join(gitRoot, rel), { withFileTypes: true }); } catch (_) { return found; }
    for (const e of entries) {
      if (e.name === '.git' || DEP_DIRS.includes(e.name)) continue;
      const r = rel ? path.join(rel, e.name) : e.name;
      if (e.isDirectory()) found = found.concat(findDbs(r, depth + 1));
      else if (e.isFile() && DB_RE.test(e.name)) found.push(r);
    }
    return found;
  };
  for (const r of findDbs('', 1)) {
    const src = path.join(gitRoot, r);
    let size = 0;
    try { size = fs.statSync(src).size; } catch (_) { continue; }
    if (dbBytes + size > MAX_DB_BYTES || fs.existsSync(path.join(wtDir, r)) || !(await isIgnored(gitRoot, r))) continue;
    try {
      fs.mkdirSync(path.dirname(path.join(wtDir, r)), { recursive: true });
      fs.copyFileSync(src, path.join(wtDir, r));
      for (const side of ['-wal', '-shm']) if (fs.existsSync(src + side)) fs.copyFileSync(src + side, path.join(wtDir, r) + side);
      dbBytes += size;
      lane.databases.push(r);
    } catch (_) {}
  }
  lane.port = await lanePort(index);
  if (lane.port) {
    // The port goes into the lane's private .env only when that file is ignored
    // (copied above, or a new one git would ignore): never into tracked files.
    const hasEnv = lane.copied.includes('.env');
    const envFile = path.join(wtDir, '.env');
    if (hasEnv || (!fs.existsSync(envFile) && (await isIgnored(gitRoot, '.env')))) {
      try { setEnvPort(envFile, lane.port); if (!hasEnv) lane.copied.push('.env (new, PORT only)'); } catch (_) {}
    }
  }
  // Server databases and the lane's own address (lanes-db.js, lane-proxy.js). Only the
  // lane's private .env copy is changed, never the user's own.
  if (lane.copied.includes('.env')) {
    const ldb = require('./lanes-db');
    const envFile = path.join(wtDir, '.env');
    const { vars } = ldb.readEnvVars(envFile);
    const pg = ldb.postgresFromEnv(vars);
    if (pg && pg.local) {
      try {
        const c = await ldb.clonePostgres({ url: pg.url, laneId: index, ...(pgClient ? { client: pgClient } : {}) });
        lane.postgres = { name: c.name, adminUrl: c.adminUrl, copied: c.copied, reason: c.reason, key: pg.key };
        ldb.setEnvVar(envFile, pg.key, c.url);
        // Hunt 61: other variables that name the same database (POSTGRES_URL, Prisma's DIRECT_URL) follow, or a
        // worker's migration went to the user's own database through them.
        for (const [k, u] of ldb.sameDatabaseVars(vars, pg, c.name)) ldb.setEnvVar(envFile, k, u);
      } catch (e) { lane.postgres = { error: String((e && e.message) || e).slice(0, 160), shared: true }; }
    } else if (pg) lane.postgres = { shared: true, remote: true };
    const rd = ldb.redisForLane(vars, index);
    if (rd && rd.local) { lane.redis = { db: rd.db }; ldb.setEnvVar(envFile, 'REDIS_URL', rd.url); } else if (rd) lane.redis = { shared: true };
  }
  if (lane.port) { try { lane.url = await require('./lane-proxy').register(index, lane.port); } catch (_) {} }
  if (typeof runHooks === 'function') {
    try { const h = await runHooks('setup', wtDir, gitRoot); lane.hooks = (h && h.ran) || []; } catch (_) {}
  }
  return lane;
}

/** When the worker is done: its port, its address and its database copy go away. */
async function releaseLane(lane, { pgClient } = {}) {
  if (!lane) return;
  liveLaneIds.delete(lane.index);
  if (lane.port) releasePort(lane.port);
  try { require('./lane-proxy').unregister(lane.index); } catch (_) {}
  // Give the lane's Redis database number back (re-hunt 3, 12 Dec 2026): kept, a long run with more than 15
  // lanes ended up sharing the user's Redis.
  try { require('./lanes-db').releaseRedisDb(lane.index); } catch (_) {}
  if (lane.postgres && lane.postgres.name && lane.postgres.adminUrl) {
    try { await require('./lanes-db').dropPostgres({ adminUrl: lane.postgres.adminUrl, name: lane.postgres.name, ...(pgClient ? { client: pgClient } : {}) }); } catch (_) {}
  }
}

/** One line for the worker's brief, so it uses its lane instead of the shared resources. */
function laneNote(lane) {
  if (!lane) return '';
  const parts = [];
  if (lane.port) parts.push(`start any server you run on port ${lane.port} (PORT=${lane.port}); other workers use other ports${lane.url ? `; open it in a browser at ${lane.url}` : ''}`);
  if (lane.postgres && lane.postgres.name) parts.push(`your Postgres database is ${lane.postgres.name}, a private ${lane.postgres.copied ? 'copy of the main one' : 'database'} (${lane.postgres.key} in your .env)${lane.postgres.copied ? '' : `: ${lane.postgres.reason}; run the migrations first`}`);
  else if (lane.postgres && lane.postgres.shared) parts.push(lane.postgres.remote ? 'the Postgres database is remote and shared with the user: read from it, never write test data or run migrations against it' : `the Postgres database could not be copied (${lane.postgres.error || 'unknown error'}) and is shared with the user: do not write test data or run migrations against it`);
  if (lane.redis && lane.redis.db) parts.push(`Redis database ${lane.redis.db} is yours (REDIS_URL in your .env)`);
  else if (lane.redis && lane.redis.shared) parts.push('Redis is remote and shared: do not flush it');
  if (lane.databases.length) parts.push(`the database file(s) ${lane.databases.join(', ')} are your private copy`);
  if (lane.linked.length) parts.push(`dependencies are linked from the main checkout (${lane.linked.join(', ')}); do not reinstall or delete them`);
  if (lane.hooks.some((h) => h && h.ok === false)) parts.push('the project setup hook failed; check before relying on it');
  return parts.length ? `YOUR LANE: ${parts.join('; ')}.` : '';
}

module.exports = { gitRun, prepareLane, releaseLane, laneNote, lanePort, releasePort, nextLaneId, freePort, isIgnored, projectDirs, addLocalExclude, localExcludeRule };
