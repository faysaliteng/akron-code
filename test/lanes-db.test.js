'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 13a: lanes for server databases, the lane address and the Database Impact Card.
// The Postgres test runs against a real server in a throwaway Docker container when
// Docker and a postgres image are already there; it is skipped with a reason otherwise.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const crypto = require('node:crypto');
const { execFileSync, spawnSync } = require('node:child_process');
const ldb = require('../electron/lanes-db');
const lanes = require('../electron/lanes');
const proxy = require('../electron/lane-proxy');

test('env parsing, local-only rules and the Redis index', () => {
  assert.deepEqual(ldb.postgresFromEnv({ DATABASE_URL: 'postgresql://app:pw@localhost:5432/shop' }), { key: 'DATABASE_URL', url: 'postgresql://app:pw@localhost:5432/shop', local: true, db: 'shop' });
  assert.equal(ldb.postgresFromEnv({ DATABASE_URL: 'postgres://u:p@db.prod.example.com/shop' }).local, false, 'remote: never copied');
  assert.equal(ldb.postgresFromEnv({ DATABASE_URL: 'mysql://x' }), null);
  assert.deepEqual(ldb.redisForLane({ REDIS_URL: 'redis://127.0.0.1:6379/0' }, 3), { url: 'redis://127.0.0.1:6379/1', db: 1, local: true }); // lowest free database
  ldb.releaseRedisDb(3);
  assert.equal(ldb.redisForLane({ REDIS_URL: 'redis://cache.example.com:6379' }, 1).local, false);
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lane-env-')), '.env');
  fs.writeFileSync(f, 'A=1\nexport DATABASE_URL="postgres://a@localhost/x"\n');
  ldb.setEnvVar(f, 'DATABASE_URL', 'postgres://a@localhost/x_lane_2');
  assert.equal(fs.readFileSync(f, 'utf8'), 'A=1\nDATABASE_URL=postgres://a@localhost/x_lane_2\n');
  assert.equal(ldb.hidePassword('postgres://u:secret@h/db'), 'postgres://u:***@h/db');
});

test('the Database Impact Card names migrations and schema changes only', () => {
  const impact = ldb.dbImpact(['src/app.js', 'prisma/migrations/20261202_add_orders/migration.sql', 'prisma/schema.prisma', 'db/migrate/20261202_x.rb', 'app/models/order.rb', 'README.md', 'src/orders.entity.ts']);
  assert.deepEqual(impact.migrations, ['prisma/migrations/20261202_add_orders/migration.sql', 'db/migrate/20261202_x.rb']);
  assert.deepEqual(impact.schema, ['prisma/schema.prisma', 'app/models/order.rb', 'src/orders.entity.ts']);
  assert.match(ldb.impactText('backend', impact), /^Database impact of backend's changes: new migrations: .*; schema changes: .*\. Read them before running them against your database\.$/);
  assert.match(ldb.impactText('db-worker-', ldb.dbImpact(['migrations/003.sql'])), /^Database impact of db-worker's changes: new migration: migrations\/003\.sql\. Read it before running it against your database\.$/);
  assert.equal(ldb.impactText('ui', ldb.dbImpact(['src/App.jsx'])), '');
});

test('the lane address reaches the lane\'s own server, WebSockets too', async (t) => {
  const WebSocket = require('ws');
  const app = http.createServer((req, res) => { res.end(`lane server saw host ${req.headers.host} path ${req.url}`); });
  const wss = new WebSocket.Server({ server: app });
  wss.on('connection', (s) => s.on('message', (m) => s.send('echo:' + m)));
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  t.after(() => { wss.close(); app.close(); proxy.close(); });
  const url = await proxy.register(7, app.address().port, { ports: [0] });
  assert.match(url, /^http:\/\/lane-7\.lane\.localhost:\d+$/);
  const port = Number(new URL(url).port);
  const get = (host) => new Promise((resolve) => http.get({ host: '127.0.0.1', port, path: '/orders', headers: { host } }, (r) => { let b = ''; r.on('data', (c) => { b += c; }); r.on('end', () => resolve({ status: r.statusCode, body: b })); }));
  const ok = await get(`lane-7.lane.localhost:${port}`);
  assert.equal(ok.status, 200);
  assert.match(ok.body, /path \/orders/);
  assert.equal((await get(`lane-8.lane.localhost:${port}`)).status, 404, 'another lane name is not routed');
  const ws = new WebSocket(`ws://127.0.0.1:${port}/live`, { headers: { host: `lane-7.lane.localhost:${port}` } });
  const reply = await new Promise((resolve, reject) => { ws.on('open', () => ws.send('hi')); ws.on('message', (m) => resolve(String(m))); ws.on('error', reject); });
  ws.close();
  assert.equal(reply, 'echo:hi');
  proxy.unregister(7);
  assert.equal((await get(`lane-7.lane.localhost:${port}`)).status, 404);
});

// Any Postgres image already on this computer (none is downloaded by the test).
const PG_IMAGE = process.env.CI ? '' : ['postgres:16-alpine', 'postgres:17-alpine', 'postgres:18-alpine', 'postgres:latest']
  .find((img) => spawnSync('docker', ['image', 'inspect', img], { stdio: 'ignore', timeout: 10000 }).status === 0) || '';
const dockerReady = process.env.CI ? 'CI: no Docker database here' : (PG_IMAGE ? '' : 'Docker or a local postgres image is not available');

test('a lane gets its own copy of a local Postgres database, dropped when the worker is done', { skip: dockerReady || false, timeout: 120000 }, async (t) => {
  const pw = 'lane_' + crypto.randomBytes(8).toString('hex');
  const name = 'akron-lane-test-' + crypto.randomBytes(3).toString('hex');
  const id = execFileSync('docker', ['run', '-d', '--rm', '--name', name, '-e', `POSTGRES_PASSWORD=${pw}`, '-p', '127.0.0.1::5432', PG_IMAGE], { encoding: 'utf8' }).trim();
  // -v: the postgres image declares a VOLUME, and `rm -f` without -v left a 65 MB anonymous
  // volume behind on every run (324 of them, 21 GB, found 7 Dec 2026).
  t.after(() => { try { execFileSync('docker', ['rm', '-f', '-v', id], { stdio: 'ignore' }); } catch (_) {} });
  const hostPort = execFileSync('docker', ['port', id, '5432/tcp'], { encoding: 'utf8' }).trim().split(':').pop();
  const base = `postgresql://postgres:${pw}@127.0.0.1:${hostPort}`;
  const { Client } = require('pg');
  const q = async (db, sql) => { for (let i = 0; i < 60; i += 1) { const c = new Client({ connectionString: `${base}/${db}` }); try { await c.connect(); const r = await c.query(sql); await c.end(); return r; } catch (e) { try { await c.end(); } catch (_) {} if (!/starting up|ECONNREFUSED|ECONNRESET|terminat|Connection terminated/i.test(e.message) || i === 59) throw e; await new Promise((r) => setTimeout(r, 500)); } } return null; };
  await q('postgres', 'CREATE DATABASE shop');
  await q('shop', "CREATE TABLE orders (id serial primary key, item text); INSERT INTO orders (item) VALUES ('tea')");

  // A project whose ignored .env points at the local database.
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'lane-pg-'));
  execFileSync('git', ['init', '-q'], { cwd: repo });
  fs.writeFileSync(path.join(repo, '.gitignore'), '.env\n');
  fs.writeFileSync(path.join(repo, '.env'), `DATABASE_URL=${base}/shop\nREDIS_URL=redis://127.0.0.1:6379/0\n`);
  fs.writeFileSync(path.join(repo, 'app.js'), '1\n');
  execFileSync('git', ['add', '-A'], { cwd: repo });
  execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init'], { cwd: repo });
  const wt = path.join(repo, '..', path.basename(repo) + '-wt');
  execFileSync('git', ['worktree', 'add', '-q', wt], { cwd: repo });
  t.after(() => { fs.rmSync(repo, { recursive: true, force: true }); fs.rmSync(wt, { recursive: true, force: true }); proxy.close(); });

  const lane = await lanes.prepareLane({ gitRoot: repo, wtDir: wt, index: 3 });
  assert.equal(lane.postgres.name, 'shop_lane_3');
  assert.equal(lane.postgres.copied, true);
  const laneEnv = fs.readFileSync(path.join(wt, '.env'), 'utf8');
  assert.match(laneEnv, /DATABASE_URL=postgresql:\/\/postgres:.+@127\.0\.0\.1:\d+\/shop_lane_3/);
  // Redis databases come from a pool (lanes-db allocRedisDb, 1.8.16): the lane's own index, never another lane's.
  assert.ok(lane.redis && Number.isInteger(lane.redis.db) && lane.redis.db >= 1 && lane.redis.db <= 15, 'a free Redis database');
  assert.ok(laneEnv.includes(`REDIS_URL=redis://127.0.0.1:6379/${lane.redis.db}`), 'the lane .env points at its own Redis database');
  assert.equal(fs.readFileSync(path.join(repo, '.env'), 'utf8'), `DATABASE_URL=${base}/shop\nREDIS_URL=redis://127.0.0.1:6379/0\n`, "the user's .env is untouched");
  assert.equal((await q('shop_lane_3', 'SELECT item FROM orders')).rows[0].item, 'tea', 'the copy has the data');
  await q('shop_lane_3', "INSERT INTO orders (item) VALUES ('worker test row')");
  assert.equal((await q('shop', 'SELECT count(*)::int AS n FROM orders')).rows[0].n, 1, 'the main database never sees the worker\'s writes');
  assert.match(lanes.laneNote(lane), /your Postgres database is shop_lane_3, a private copy of the main one/);
  assert.ok(lanes.laneNote(lane).includes(`Redis database ${lane.redis.db} is yours`));

  // While the main database is in use, Postgres cannot copy it: the lane gets an empty one.
  const wt2 = path.join(repo, '..', path.basename(repo) + '-wt2');
  execFileSync('git', ['worktree', 'add', '-q', wt2], { cwd: repo });
  t.after(() => fs.rmSync(wt2, { recursive: true, force: true }));
  const busy = new Client({ connectionString: `${base}/shop` }); await busy.connect();
  const lane2 = await lanes.prepareLane({ gitRoot: repo, wtDir: wt2, index: 5 });
  await busy.end();
  assert.equal(lane2.postgres.name, 'shop_lane_5');
  assert.equal(lane2.postgres.copied, false);
  assert.match(lanes.laneNote(lane2), /in use, so the copy is empty; run the migrations first/);
  assert.equal((await q('shop_lane_5', "SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name = 'orders'")).rows[0].n, 0);
  await lanes.releaseLane(lane2);

  await lanes.releaseLane(lane);
  const left = (await q('postgres', "SELECT datname FROM pg_database WHERE datname LIKE 'shop_lane_%' ORDER BY 1")).rows.map((r) => r.datname);
  assert.deepEqual(left, [], 'both lane copies dropped when their workers are done');
});
