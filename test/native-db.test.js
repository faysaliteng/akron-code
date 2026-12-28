'use strict';
// The chat database with Rust's SQLite (electron/native/db.js, src-tauri/native/src/areas/db.rs) against sql.js, which
// ships today: the same answers, the same rows, files that both read in turn, and nothing lost when the process is
// killed, the disk is full, the file is damaged or newer, or a second process comes. Without the library only sql.js is
// tested.
// DB_OPS, DB_KILLS and DB_SEED make the runs longer (docs/RUST-PORT.md has the numbers of the long ones).
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const native = require('../electron/native');
const rustDb = require('../electron/native/db');

const there = fs.existsSync(native.FILE) && process.env.AKRON_NATIVE !== '0';
const skip = !there && 'the Rust library is not built';
const CHILD = path.join(__dirname, 'helpers/db-child.js');
const OPS = Number(process.env.DB_OPS || 500);
const KILLS = Number(process.env.DB_KILLS || 10);
const SEED = Number(process.env.DB_SEED || 26);
const ENGINES = there ? ['sql.js', 'rust'] : ['sql.js'];

const env = (engine) => ({ ...process.env, AKRON_NATIVE: engine === 'rust' ? '1' : '', AKRON_NATIVE_OFF: engine === 'rust' ? '' : 'db' });
// Without V8's Maglev: with it (Node 24 and 26) codePointAt reads on behind the end of a string that was cut out of a
// longer one, so sql.js stores half an emoji at the end of a snippet as a half or as a whole one, by chance.
const child = (engine, mode, o) => {
  const r = spawnSync(process.execPath, ['--no-maglev', CHILD, mode, JSON.stringify(o)], { encoding: 'utf8', env: env(engine), timeout: 100_000 });
  assert.strictEqual(r.status, 0, `${engine} ${mode}: ${r.signal || ''} ${r.stdout.slice(0, 2000)} ${r.stderr.slice(0, 2000)}`);
  return r.stdout.trim();
};
const opened = []; // what `open` below has started
/** Its name has a backslash on every system, as each path on Windows has, so what only breaks there breaks here too. */
function folder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), process.platform === 'win32' ? 'native-db-' : 'native\\db-'));
  // A test that failed has left its process waiting: it would keep this one, and the whole run, from ending.
  t.after(async () => { for (const x of opened.splice(0)) if (x.p.exitCode === null && !x.p.signalCode) { x.p.kill('SIGKILL'); await x.ended; } fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }); });
  return dir;
}
/** Everything in the file, read by a third SQLite: Node's own. */
function rows(file) {
  const d = new DatabaseSync(file, { readOnly: true });
  const all = (sql) => d.prepare(sql).all().map((r) => JSON.stringify(r));
  const x = { check: all('PRAGMA integrity_check'), schema: all('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY name') };
  for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()) x[name] = all(`SELECT rowid AS row, * FROM "${name}" ORDER BY rowid`);
  d.close();
  return x;
}

test('the same operations give the same answers and the same rows, also when the two take turns on one file', { skip }, (t) => {
  const dir = folder(t);
  const parts = 6;
  const out = {};
  for (const [name, engine] of [['js', () => 'sql.js'], ['rust', () => 'rust'], ['turns', (i) => (i % 2 ? 'rust' : 'sql.js')]]) {
    fs.mkdirSync(path.join(dir, name));
    out[name] = '';
    for (let i = 0; i < parts; i++) {
      const o = { dbPath: path.join(dir, name, 'akron.db'), seed: SEED, from: Math.floor((OPS * i) / parts), to: Math.floor((OPS * (i + 1)) / parts), out: path.join(dir, name, 'answers') };
      child(engine(i), 'operations', o);
      out[name] += fs.readFileSync(o.out, 'utf8');
    }
  }
  const js = out.js.trim().split('\n');
  assert.strictEqual(js.length, OPS);
  const want = rows(path.join(dir, 'js', 'akron.db'));
  assert.deepStrictEqual(want.check, ['{"integrity_check":"ok"}']);
  for (const name of ['rust', 'turns']) {
    out[name].trim().split('\n').forEach((line, i) => assert.strictEqual(line, js[i]));
    assert.deepStrictEqual(rows(path.join(dir, name, 'akron.db')), want);
  }
});

test('one call after the other, the library answers as sql.js does: values, odd text, errors', { skip }, async () => {
  const initSqlJs = require('sql.js');
  const JS = await initSqlJs({ locateFile: (f) => require.resolve(`sql.js/dist/${f}`) });
  const RS = rustDb.engine();
  const show = (v) => JSON.stringify(v, (k, x) => (typeof x === 'number' && (!Number.isFinite(x) || Object.is(x, -0)) ? `#${Object.is(x, -0) ? '-0' : x}` : x instanceof Uint8Array ? `bytes ${Buffer.from(x).toString('hex')}` : typeof x === 'bigint' ? `${x}n` : x === undefined ? '#undefined' : x));
  const failure = (e) => (typeof e === 'string' ? `text: ${e}` : `${e.name}: ${e.message} ${e.code} ${e.errcode}`);
  const a = new JS.Database(); const b = new RS.Database();
  const both = (what, f) => {
    const [x, y] = [a, b].map((d) => { try { return show(f(d)); } catch (e) { return failure(e); } });
    assert.strictEqual(y, x, what);
    return x;
  };
  both('schema', (d) => { d.exec('CREATE TABLE t(id INTEGER PRIMARY KEY, a, b TEXT, c INTEGER, d REAL); CREATE TABLE u(k TEXT UNIQUE NOT NULL, v); CREATE INDEX i ON t(b)'); return 1; });
  const values = [null, '', 'a', 'Größe', '漢字かな', '😀', '\ud83d', 'x\udc00y', '\ufeffx', '\ufeffa mark before a long text', 'nul\0inside', 'a long text with half \ud800 a character', 0, -0, 1.5, -1, 2147483647, 2147483648, -2147483648, -2147483649, 9007199254740991, 1e300, NaN, Infinity, -Infinity, true, false, new Uint8Array(0), Uint8Array.of(0, 255, 7), 5n, -9223372036854775808n, 9223372036854775808n, undefined, {}, [1, 2]];
  for (const v of values) {
    both(`insert ${show(v)}`, (d) => { d.run('INSERT INTO t(a, b, c, d) VALUES (?, ?, ?, ?)', [v, v, v, v]); return d.getRowsModified(); });
    both(`unique ${show(v)}`, (d) => { d.run('INSERT INTO u VALUES (?, 1)', [v]); return d.getRowsModified(); });
    both(`compare ${show(v)}`, (d) => { const s = d.prepare('SELECT id, a FROM t WHERE a = $v OR b > $v ORDER BY b, id', { $v: v }); const r = []; while (s.step()) r.push(s.getAsObject()); s.free(); return r; });
  }
  both('all', (d) => d.exec('SELECT *, typeof(a), typeof(b), typeof(c), typeof(d), hex(a), hex(b) FROM t'));
  both('sorted', (d) => d.exec('SELECT k FROM u ORDER BY k; SELECT k FROM u ORDER BY k COLLATE NOCASE DESC'));
  for (const sql of ['SELECT', 'SELECT * FROM nothing', 'SELECT 1; bad; SELECT 3', '', ' -- c', 'SELECT 1 WHERE 0; SELECT 2 AS a, 3 AS a', 'COMMIT', 'BEGIN; COMMIT', 'SELECT abs(-9223372036854775808)', "SELECT lower('ÄB'), length('😀')", 'INSERT INTO u VALUES (NULL, 1)', "INSERT INTO u VALUES ('a', 1)", 'PRAGMA foreign_keys', 'CREATE VIRTUAL TABLE f USING fts5(a)', 'PRAGMA user_version = 3; PRAGMA user_version', "SELECT 1 LIKE '1', 'A' LIKE 'a', x'00ff'"]) {
    both(`exec ${sql}`, (d) => d.exec(sql)); both(`run ${sql}`, (d) => { d.run(sql); return 1; }); both(`prepare ${sql}`, (d) => { d.prepare(sql).free(); return 1; });
  }
  both('a statement used on', (d) => { const s = d.prepare('SELECT id, b FROM t WHERE id > ? LIMIT 2'); const r = [s.step(), s.bind([3]), s.step(), s.get(), s.getAsObject(), s.step(), s.step(), s.step(), s.get(), s.getColumnNames()]; s.reset(); r.push(s.step(), s.free(), s.free()); return r; });
  both('a statement after its end', (d) => { const s = d.prepare('SELECT 1'); s.free(); return s.step(); });
  // each reads what the other wrote
  const fromJs = new RS.Database(a.export()); const fromRust = new JS.Database(b.export());
  for (const sql of ['SELECT * FROM t', 'SELECT * FROM u', 'SELECT * FROM sqlite_master', 'PRAGMA integrity_check', 'PRAGMA user_version']) assert.strictEqual(show(fromJs.exec(sql)), show(fromRust.exec(sql)));
  for (const d of [a, b, fromJs, fromRust]) d.close();
  both('after the end', (d) => d.exec('SELECT 1'));
  assert.deepStrictEqual(rustDb._held(), { databases: 0, locks: 0, snapshots: 0, statements: 0 });
});

test('killed while it writes, again and again: every confirmed change is there, whichever comes next', async (t) => {
  const dir = folder(t);
  const o = { dbPath: path.join(dir, 'akron.db'), journal: path.join(dir, 'journal') };
  let s = SEED;
  const chance = () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x7fffffff; };
  let killed = 0;
  for (let i = 0; i < KILLS; i++) {
    const engine = ENGINES[Math.floor(chance() * 4) ? ENGINES.length - 1 : 0]; // mostly the newer one
    const delay = Math.floor(chance() * 250);
    const p = spawn(process.execPath, [CHILD, 'untilKilled', JSON.stringify({ ...o, seed: SEED * 1000 + i })], { env: env(engine), stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stderr.on('data', (d) => { out += d; });
    const end = new Promise((done) => p.on('close', (code, signal) => done({ code, signal })));
    await new Promise((ready) => { p.stdout.on('data', (d) => { out += d; if (/\n/.test(out)) ready(); }); p.on('close', ready); });
    assert.match(out, /^right \d+/, `kill ${i}, ${engine}: ${out.slice(0, 3000)}`);
    await new Promise((done) => setTimeout(done, delay));
    p.kill('SIGKILL');
    const { signal } = await end;
    assert.strictEqual(signal, 'SIGKILL', `kill ${i}, ${engine}: ended by itself: ${out.slice(0, 3000)}`);
    killed++;
  }
  for (const engine of ENGINES) assert.match(child(engine, 'untilKilled', { ...o, seed: 1, last: true }), /^right \d+$/);
  assert.strictEqual(killed, KILLS);
});

test('a disk that gets full: the save says so, what was saved before stays, and later saves are not lost', { skip: process.platform === 'win32' && 'needs ulimit' }, (t) => {
  for (const engine of ENGINES) {
    const dir = folder(t);
    const dbPath = path.join(dir, 'akron.db');
    child(engine, 'hold', { dbPath, save: 'before' });
    // No file may get longer than 200 blocks. Linux stops the log, too, in the middle of a line; macOS only the database.
    const r = spawnSync('/bin/sh', ['-c', 'ulimit -f 200; exec "$0" "$@"', process.execPath, CHILD, 'fill', JSON.stringify({ dbPath, count: 80 })], { encoding: 'utf8', env: env(engine) });
    assert.strictEqual(r.status, 0, r.stderr);
    const { answers, end } = JSON.parse(r.stdout);
    assert.ok(answers.includes('ok'), `${engine}: ${JSON.stringify(answers)}`);
    assert.match(end, /^EFBIG: file too large|^ENOSPC/, engine);
    assert.deepStrictEqual(fs.readdirSync(dir).filter((f) => f.includes('.tmp')), [], 'no half file is left');
    const saved = child(engine, 'hold', { dbPath, save: 'after' });
    assert.strictEqual(Number(saved.match(/^open (\d+)/)[1]), 1 + answers.filter((a) => a === 'ok').length, engine);
    const now = rows(dbPath);
    assert.deepStrictEqual(now.check, ['{"integrity_check":"ok"}']);
    assert.strictEqual(now.conversations.length, 2 + answers.filter((a) => a === 'ok').length);
  }
});

test('a half line in the log is cut off before the next one is written', async (t) => {
  const dir = folder(t);
  const sdb = require('../electron/session-db');
  const dbPath = path.join(dir, 'akron.db');
  const save = (id) => sdb.upsertConversation({ id, title: id, updatedAt: 1766000000000, messages: [{ id: 'm', role: 'user', content: id }] }, { dbPath });
  await save('one');
  const append = fs.appendFileSync;
  fs.appendFileSync = (file, text, opts) => { append(file, String(text).slice(0, 40), opts); throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); };
  try { await assert.rejects(save('two'), /ENOSPC/); } finally { fs.appendFileSync = append; }
  await save('three');
  const lines = fs.readFileSync(`${dbPath}.wal.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l).conv.id);
  assert.deepStrictEqual(lines, ['one', 'three']);
  // and when it cannot be cut off, the next one has a line of its own
  fs.appendFileSync = (file, text, opts) => { append(file, String(text).slice(0, 40), opts); throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }); };
  const cut = fs.ftruncateSync;
  try { await assert.rejects(save('four'), /ENOSPC/); } finally { fs.appendFileSync = append; }
  fs.ftruncateSync = () => { throw new Error('EIO'); };
  try { await save('five'); } finally { fs.ftruncateSync = cut; }
  const left = fs.readFileSync(`${dbPath}.wal.jsonl`, 'utf8').trim().split('\n');
  assert.strictEqual(left.length, 4);
  assert.strictEqual(JSON.parse(left[3]).conv.id, 'five');
  sdb.closeSessionDb(dbPath);
});

test('a damaged file is refused and stays as it is; an empty one is a new database; the same on both sides', { skip }, (t) => {
  const dir = folder(t);
  const good = path.join(dir, 'good.db');
  child('sql.js', 'fill', { dbPath: good, count: 40 });
  const bytes = fs.readFileSync(good);
  const zeros = Buffer.from(bytes); zeros.fill(0, 4096, 12288);
  const cases = { 'no database': Buffer.from('this is not a database, but it is long enough to look like one '.repeat(200)), short: Buffer.from('SQLite'), 'cut in the middle': bytes.subarray(0, Math.floor(bytes.length / 2 / 4096) * 4096), 'cut in a page': bytes.subarray(0, 10_000), 'only its header': bytes.subarray(0, 100), 'pages of zeros': zeros, empty: Buffer.alloc(0) };
  for (const [name, data] of Object.entries(cases)) {
    const said = ENGINES.map((engine) => {
      const d = fs.mkdtempSync(path.join(dir, 'case-'));
      const dbPath = path.join(d, 'akron.db');
      fs.writeFileSync(dbPath, data);
      const r = spawnSync(process.execPath, [CHILD, 'hold', JSON.stringify({ dbPath })], { encoding: 'utf8', env: env(engine) });
      return { out: r.stdout.trim(), code: r.status, same: fs.readFileSync(dbPath).equals(data) };
    });
    assert.deepStrictEqual(said[1], said[0], name);
    if (/^WRONG|^refused/.test(said[1].out)) assert.ok(said[1].same, `${name}: the damaged file was changed`);
  }
});

test('a file of a newer version: what it has more stays, on both sides', { skip }, (t) => {
  const dir = folder(t);
  for (const engine of ENGINES) for (const wal of [false, true]) {
    const dbPath = path.join(dir, `${engine}-${wal}.db`);
    child('sql.js', 'hold', { dbPath, save: 'old' });
    const d = new DatabaseSync(dbPath);
    d.exec("ALTER TABLE conversations ADD COLUMN mood TEXT DEFAULT 'good'; CREATE TABLE later(id INTEGER PRIMARY KEY, x) STRICT".replace(', x) STRICT', ', x TEXT) STRICT'));
    d.exec("INSERT INTO later(x) VALUES ('kept'); CREATE INDEX later_x ON later(x); PRAGMA user_version = 99; UPDATE conversations SET mood = 'better'");
    if (wal) d.exec('PRAGMA journal_mode = WAL');
    d.close();
    assert.strictEqual(fs.readFileSync(dbPath)[18], wal ? 2 : 1);
    child(engine, 'hold', { dbPath, save: 'new' });
    const now = rows(dbPath);
    assert.deepStrictEqual(now.later, ['{"row":1,"id":1,"x":"kept"}']);
    assert.deepStrictEqual(now.conversations.map((c) => JSON.parse(c)).map((c) => [c.id, c.mood]), [['old', 'better'], ['new', 'good']]);
    assert.ok(now.schema.some((s) => s.includes('later_x')));
  }
});

const open = async (engine, o) => {
  const p = spawn(process.execPath, [CHILD, 'hold', JSON.stringify(o)], { env: env(engine), stdio: ['pipe', 'pipe', 'inherit'] });
  const x = { p, out: '', ended: new Promise((done) => p.on('close', done)) };
  opened.push(x); p.stdout.on('data', (d) => { x.out += d; });
  if (o.stay) while (!/\}\n/.test(x.out)) await new Promise((done) => setTimeout(done, 5));
  return x;
};

test('one writer in the Rust version: a second process is refused and changes nothing, and gets in when the first has ended', { skip }, async (t) => {
  const dir = folder(t);
  for (const end of ['closed', 'killed']) {
    const dbPath = path.join(dir, `${end}.db`);
    const first = await open('rust', { dbPath, save: 'mine', stay: true });
    const files = () => ['', '.wal.jsonl'].map((x) => (fs.existsSync(dbPath + x) ? fs.readFileSync(dbPath + x, 'hex') : null));
    const was = files();
    assert.match(child('rust', 'hold', { dbPath, save: 'yours' }), /^refused EDBINUSE Your chats are open in another copy of Akron Code \(process \d+\)/);
    assert.deepStrictEqual(files(), was);
    // the next one waits for a copy that is just quitting
    const second = await open('rust', { dbPath, wait: 20_000, save: 'yours' });
    await new Promise((done) => setTimeout(done, 300));
    if (end === 'killed') first.p.kill('SIGKILL'); else first.p.stdin.end();
    await first.ended; await second.ended;
    assert.match(second.out, /^open 1\n.*"ok":true/, end);
    assert.strictEqual(rows(dbPath).conversations.length, 2);
  }
});

test('the command line works beside the open app, on both sides, and its chat arrives there', async (t) => {
  for (const app of ENGINES) for (const cli of ENGINES) {
    const dbPath = path.join(folder(t), 'akron.db');
    const first = await open(app, { dbPath, save: 'mine', stay: true });
    assert.deepStrictEqual(JSON.parse(child(cli, 'commandLine', { dbPath, save: 'cli:1' })), { seen: 1, listed: 1, saved: true }, `${cli} beside ${app}`);
    first.p.stdin.end(); await first.ended;
    assert.match(child(app, 'hold', { dbPath }), /^open 2$/);
  }
});

test('a chat id that is no file name on Windows still names its file there, and comes back out of it', () => {
  const { idInName, idFromName } = require('../electron/session-db');
  for (const id of ['cli:1', 'a.b', '100%', '%3a', 'q?*<>|"x', 'żółw']) { const name = idInName(id, true); assert.doesNotMatch(name, /[<>:"|?*]/); assert.strictEqual(idFromName(name, true), id); }
  assert.strictEqual(idInName('cli:1', true), 'cli%3a1'); assert.strictEqual(idInName('cli_mf3k2', true), 'cli_mf3k2');
  assert.strictEqual(idInName('cli:1', false), 'cli:1'); assert.strictEqual(idFromName('cli%3a1', false), 'cli%3a1');
});

test('sql.js, on which the Electron version runs, knows nothing of the lock: no file for it, and nobody is refused', async (t) => {
  const dbPath = path.join(folder(t), 'akron.db');
  const first = await open('sql.js', { dbPath, save: 'mine', stay: true });
  assert.match(child('sql.js', 'hold', { dbPath }), /^open 1$/);
  assert.ok(!fs.existsSync(`${dbPath}.writer`));
  first.p.stdin.end(); await first.ended;
  if (!there) return;
  const rust = await open('rust', { dbPath, save: 'more', stay: true });
  assert.match(child('sql.js', 'hold', { dbPath }), /^open 2$/);
  rust.p.stdin.end(); await rust.ended;
});

test('without the library the database opens with sql.js, and the log says which one it is', () => {
  const code = "const l = require('./electron/debug-logger'); const seen = []; l.record = (...a) => seen.push(a.slice(0, 4)); require('./electron/sqljs').getSqlJs().then((S) => console.log(JSON.stringify([Boolean(S.rust), seen])))";
  const run = (engine) => JSON.parse(spawnSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), encoding: 'utf8', env: env(engine) }).stdout);
  const [isRust, seen] = run('sql.js');
  assert.strictEqual(isRust, false);
  assert.match(JSON.stringify(seen), /sql\.js \(the Rust library is not in this build, or switched off\)/);
  if (there) assert.deepStrictEqual(run('rust'), [true, [['info', 'db', 'engine', { engine: 'rust' }]]]);
});
