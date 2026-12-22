'use strict';
// Lanes, part 2 (Gemini audit module 1): the server databases and the address.
//
//   Postgres  a local DATABASE_URL (localhost only) gets a private copy per lane:
//             CREATE DATABASE <db>_lane_<n> TEMPLATE <db>, the lane's .env points at
//             it, and it is dropped when the worker is done. When the main database
//             is in use (Postgres cannot copy it then), the lane gets an empty one
//             and the worker is told to run the migrations. A remote database is
//             never copied or touched: the worker is told to treat it as shared.
//   Redis     a local REDIS_URL gets its own database index per lane (1–15).
//   Address   http://lane-<n>.lane.localhost:<proxy port> reaches the lane's dev
//             server through one small local proxy (lane-proxy.js).
//   Impact    before a worker's changes are merged, new migrations and schema
//             changes in them are listed (the Database Impact Card).
const fs = require('fs');

const LOCAL_HOSTS = /^(localhost|127\.0\.0\.1|\[::1\]|::1|host\.docker\.internal)$/i;
const PG_KEYS = ['DATABASE_URL', 'POSTGRES_URL', 'POSTGRES_PRISMA_URL', 'PG_URL'];

function readEnvVars(file) {
  const vars = {};
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) { return { text: '', vars }; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (m) vars[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return { text, vars };
}

function setEnvVar(file, key, value) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch (_) {}
  const line = `${key}=${value}`;
  // Hunt 58: a function replacement, so `$$`, `$&` or `$1` in a password is written as is (a string replacement
  // read them as patterns: pa$$x became pa$x and the lane's database login failed).
  const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=.*$`, 'm');
  text = re.test(text) ? text.replace(re, () => line) : (text && !text.endsWith('\n') ? text + '\n' : text) + line + '\n';
  fs.writeFileSync(file, text);
}

const safeName = (s) => String(s).toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 63);
const quoteIdent = (s) => '"' + String(s).replace(/"/g, '""') + '"';
const hidePassword = (url) => { try { const u = new URL(url); if (u.password) u.password = '***'; return u.toString(); } catch (_) { return ''; } };

/** { key, url, local } for the first Postgres URL in the lane's env, or null. */
function postgresFromEnv(vars) {
  for (const key of PG_KEYS) {
    const v = vars[key];
    if (!v || !/^postgres(ql)?:\/\//i.test(v)) continue;
    let u; try { u = new URL(v); } catch (_) { continue; }
    return { key, url: v, local: LOCAL_HOSTS.test(u.hostname), db: decodeURIComponent(u.pathname.replace(/^\//, '')) || 'postgres' };
  }
  return null;
}

/** [key, url] for every other variable that points at the same local database as `pg`, moved to database `name`. */
function sameDatabaseVars(vars, pg, name) {
  const at = (u) => `${LOCAL_HOSTS.test(u.hostname) ? 'local' : u.hostname}:${u.port || 5432}${u.pathname}`;
  const own = at(new URL(pg.url));
  const out = [];
  for (const [key, v] of Object.entries(vars)) {
    if (key === pg.key || !/^postgres(ql)?:\/\//i.test(String(v))) continue;
    let u; try { u = new URL(v); } catch (_) { continue; }
    if (at(u) !== own) continue;
    u.pathname = '/' + name;
    out.push([key, u.toString()]);
  }
  return out;
}

const defaultClient = (url) => { const { Client } = require('pg'); return new Client({ connectionString: url, connectionTimeoutMillis: 4000, statement_timeout: 60000 }); };
const adminUrlFor = (url) => { const u = new URL(url); u.pathname = '/postgres'; u.search = ''; return u.toString(); };

/** A private copy of a local Postgres database for one lane. */
async function clonePostgres({ url, laneId, client = defaultClient }) {
  const src = decodeURIComponent(new URL(url).pathname.replace(/^\//, '')) || 'postgres';
  const name = safeName(`${src}_lane_${laneId}`);
  const c = client(adminUrlFor(url));
  await c.connect();
  let copied = true; let reason = '';
  try {
    await c.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)}`);
    try {
      await c.query(`CREATE DATABASE ${quoteIdent(name)} TEMPLATE ${quoteIdent(src)}`);
    } catch (e) {
      // 55006: the main database has other sessions (the user's dev server).
      // Never disconnect them; give the lane an empty database instead.
      if (e && e.code === '55006') { await c.query(`CREATE DATABASE ${quoteIdent(name)}`); copied = false; reason = 'the main database was in use, so the copy is empty'; } else throw e;
    }
  } finally { try { await c.end(); } catch (_) {} }
  const lu = new URL(url); lu.pathname = '/' + name;
  return { name, url: lu.toString(), adminUrl: adminUrlFor(url), copied, reason };
}

async function dropPostgres({ adminUrl, name, client = defaultClient }) {
  if (!adminUrl || !name || !/_lane_/.test(name)) return false; // only lane copies, never anything else
  const c = client(adminUrl);
  await c.connect();
  try {
    try { await c.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`); } catch (_) { await c.query(`DROP DATABASE IF EXISTS ${quoteIdent(name)}`); }
    return true;
  } finally { try { await c.end(); } catch (_) {} }
}

// Redis has 16 databases (0 stays the user's own), so at most 15 lanes can have a private one.
// A lane gets the lowest free number among the active lanes and gives it back with releaseRedisDb;
// the old `1 + index % 15` gave lanes 1 and 16 the same database.
const REDIS_LANES = 15;
const redisDbByLane = new Map(); // lane index -> db number
function releaseRedisDb(index) { redisDbByLane.delete(String(index)); }
function allocRedisDb(index) {
  const key = String(index);
  if (redisDbByLane.has(key)) return redisDbByLane.get(key);
  const used = new Set(redisDbByLane.values());
  for (let d = 1; d <= REDIS_LANES; d++) if (!used.has(d)) { redisDbByLane.set(key, d); return d; }
  return null;
}

/** A local REDIS_URL with this lane's own database index. A lane with no free database left shares
 *  the URL as it is ({ shared: true }), never another lane's database. Or null. */
function redisForLane(vars, index) {
  const v = vars.REDIS_URL;
  if (!v || !/^rediss?:\/\//i.test(v)) return null;
  let u; try { u = new URL(v); } catch (_) { return null; }
  if (!LOCAL_HOSTS.test(u.hostname)) return { url: v, db: null, local: false };
  const db = allocRedisDb(index);
  if (db == null) return { url: v, db: null, local: false, noFreeDb: true };
  u.pathname = '/' + db;
  return { url: u.toString(), db, local: true };
}

const MIGRATION_RE = /(^|\/)(migrations?|migrate|alembic\/versions|db\/migrate|prisma\/migrations|supabase\/migrations|drizzle)\/[^/]|\.sql$/i;
const SCHEMA_RE = /(^|\/)(schema\.prisma|schema\.sql|structure\.sql|schema\.rb|models\.py|[^/]+\.entity\.(ts|js)|db\/schema\.(ts|js)|drizzle\/schema\.(ts|js)|src\/db\/schema\.(ts|js))$|(^|\/)models\/[^/]+\.(py|rb)$/i;

/** New migrations and schema changes among a worker's changed files. */
function dbImpact(files) {
  const list = (files || []).map(String);
  return { migrations: list.filter((f) => MIGRATION_RE.test(f)), schema: list.filter((f) => SCHEMA_RE.test(f) && !MIGRATION_RE.test(f)) };
}
function impactText(worker, impact) {
  if (!impact || (!impact.migrations.length && !impact.schema.length)) return '';
  const parts = [];
  if (impact.migrations.length) parts.push(`new migration${impact.migrations.length === 1 ? '' : 's'}: ${impact.migrations.join(', ')}`);
  if (impact.schema.length) parts.push(`schema change${impact.schema.length === 1 ? '' : 's'}: ${impact.schema.join(', ')}`);
  const one = impact.migrations.length + impact.schema.length === 1;
  return `Database impact of ${String(worker).replace(/[-_]+$/, '')}'s changes: ${parts.join('; ')}. Read ${one ? 'it' : 'them'} before running ${one ? 'it' : 'them'} against your database.`;
}

module.exports = { readEnvVars, setEnvVar, postgresFromEnv, sameDatabaseVars, clonePostgres, dropPostgres, redisForLane, releaseRedisDb, dbImpact, impactText, hidePassword };
