'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
process.env.AKRON_VENDOR_DIR = require('node:path').join(process.env.HOME, 'no-vendor'); // tools somebody fetched into this checkout do not count
// Git, Python, Node, the language servers and the video tools are no longer in the download (1.8.70 had 854 MB of
// them): electron/parts.js fetches one when something needs it and the computer has none. A small web server on
// 127.0.0.1 stands for the GitHub release here; nothing is loaded from the internet.
const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');

const ROOT = path.join(__dirname, '..');
const parts = require('../electron/parts');
const paths = require('../electron/paths');
const POSIX = process.platform !== 'win32';
const onlyPosix = { skip: POSIX ? false : 'the stand-ins here are shell scripts' };
const KEY = `${process.platform}-${process.arch}`;
const real = { ...cp };
const dirs = [];
const open = [];
const temp = (n) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `akron-${n}-`)); dirs.push(d); return d; };

/** A part's file: { 'bin/git': '#!/bin/sh…' } packed like scripts/parts/pack.js does it. */
function archive(files) {
  const d = temp('part-src');
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true }); fs.writeFileSync(path.join(d, f), text, { mode: 0o755 }); }
  return zlib.zstdCompressSync(real.execFileSync('tar', ['-cf', '-', '-C', d, '.'], { maxBuffer: 1 << 28, env: { ...process.env, COPYFILE_DISABLE: '1' } }));
}
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const noise = (n) => crypto.randomBytes(n).toString('base64');
const say = (text) => `#!/bin/sh\necho "${text}" "$@"\n`;
const FAKE = { git: { 'bin/git': say('part git') }, python: { 'bin/python3': say('part python'), 'bin/pip3': say('part pip') }, node: { 'bin/node': say('part node'), 'bin/npm': say('part npm'), 'bin/npx': say('part npx') } };

/** A fresh data folder, a server with these parts, and the list that names them. */
async function setup(what, { serve, version = '1', sums = {} } = {}) {
  const home = temp('parts');
  const files = {}; const list = { base: 'https://github.com/nobody/nothing/releases/download/none/', parts: {} };
  for (const [id, content] of Object.entries(what)) {
    const body = Buffer.isBuffer(content) ? content : archive(content);
    files[`/${id}.tar.zst`] = body;
    list.parts[id] = { [KEY]: { version, file: `${id}.tar.zst`, size: body.length, sha256: sums[id] || sha(body), unpacked: 1 } };
  }
  const asked = [];
  const server = http.createServer((req, res) => {
    asked.push({ url: req.url, range: req.headers.range || '' });
    const body = files[req.url];
    if (serve && serve(req, res, body, asked) !== undefined) return;
    if (!body) { res.writeHead(404).end(); return; }
    const from = Number((/^bytes=(\d+)-$/.exec(req.headers.range || '') || [])[1] || 0);
    res.writeHead(from ? 206 : 200, { 'content-length': body.length - from, ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}) });
    res.end(body.subarray(from));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  open.push(server);
  const listFile = path.join(home, 'list.json');
  fs.writeFileSync(listFile, JSON.stringify(list));
  Object.assign(process.env, { AKRON_PARTS_DIR: path.join(home, 'parts'), AKRON_PARTS_LIST: listFile, AKRON_PARTS_URL: `http://127.0.0.1:${server.address().port}/`, AKRON_PARTS_WAIT_MS: '5' });
  parts._reset();
  parts.configure({ netAllowed: () => '', fetch: null });
  const at = (...p) => path.join(home, 'parts', ...p);
  return { home, at, asked, server, list, listFile, files, save: () => { fs.writeFileSync(listFile, JSON.stringify(list)); parts._reset(); }, end: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

const oldPath = process.env.PATH;
test.afterEach(() => { for (const x of open.splice(0)) { x.closeAllConnections(); x.close(); } parts._reset(); process.env.PATH = oldPath; for (const k of ['AKRON_PARTS_DIR', 'AKRON_PARTS_LIST', 'AKRON_PARTS_URL', 'AKRON_PARTS_WAIT_MS', 'AKRON_PARTS_STALL_MS']) delete process.env[k]; });
test.after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

test('a part is fetched once for everyone who asks, checked, and there afterwards without a download', async () => {
  const s = await setup({ python: { ...FAKE.python, 'lib/big': noise(3e6) } });
  const notes = [];
  const [a, b] = await Promise.all([parts.need('python', { onNote: (n) => notes.push(n) }), parts.need('python')]);
  assert.deepEqual([a.ok, b.ok, a.dir], [true, true, s.at('python', 'current')]);
  assert.equal(s.asked.length, 1, 'two askers, one download');
  assert.ok(notes.some((n) => /^Fetching Python, \d+ of \d+ MB$/.test(n)), notes.join(' | '));
  assert.ok(notes.includes('Unpacking Python') && notes.at(-1) === '', 'and the line goes away at the end');
  assert.equal(fs.readFileSync(path.join(a.dir, 'bin', 'python3'), 'utf8'), FAKE.python['bin/python3']);
  if (POSIX) assert.ok(fs.statSync(path.join(a.dir, 'bin', 'python3')).mode & 0o100, 'can be started');
  await s.end();
  parts._reset();
  assert.deepEqual(await parts.need('python'), { ok: true, dir: a.dir }, 'the next start needs no internet');
  assert.deepEqual(fs.readdirSync(s.at('.downloads')), [], 'nothing of the download is left');
  assert.deepEqual(fs.readdirSync(s.at('python')).sort(), ['1', 'current']);
});

test('a broken connection goes on where it stopped', async () => {
  const s = await setup({ node: { ...FAKE.node, 'lib/big': noise(2e6) } }, {
    serve: (req, res, body, asked) => {
      if (asked.length > 1) return undefined;
      res.writeHead(200, { 'content-length': body.length });
      res.write(body.subarray(0, 700000), () => setTimeout(() => res.destroy(), 30));
      return true;
    },
  });
  const r = await parts.need('node');
  await s.end();
  assert.equal(r.ok, true, r.error);
  assert.equal(s.asked.length, 2);
  assert.match(s.asked[1].range, /^bytes=[1-9]\d*-$/, 'only the rest is asked for');
});

test('an unpacker that has read enough and stops listening is no failure; a broken file is one', async () => {
  const tar = zlib.zstdDecompressSync(archive(FAKE.git));
  const s = await setup({ git: zlib.zstdCompressSync(Buffer.concat([tar, Buffer.alloc(3e7)])), node: Buffer.concat([zlib.zstdCompressSync(zlib.zstdDecompressSync(archive({ ...FAKE.node, 'lib/big': noise(2e6) }))).subarray(0, 1e6), Buffer.from('not the rest')]) });
  assert.deepEqual(await parts.need('git'), { ok: true, dir: s.at('git', 'current') });
  assert.equal((await parts.need('node')).ok, false);
  assert.equal(parts.dirOf('node'), '');
});

test('a server that starts from the beginning again is no harm; one that stops sending is left', async () => {
  const s = await setup({ node: { ...FAKE.node, 'lib/big': noise(1e6) } }, {
    serve: (req, res, body, asked) => {
      res.writeHead(200, { 'content-length': body.length });
      if (asked.length === 1) { res.write(body.subarray(0, 300000)); return true; }
      res.end(body);
      return true;
    },
  });
  process.env.AKRON_PARTS_STALL_MS = '150';
  const r = await parts.need('node');
  await s.end();
  assert.equal(r.ok, true, r.error);
  assert.equal(s.asked.length, 2);
});

test('a file that is not the one named in the app is thrown away', async () => {
  const s = await setup({ git: FAKE.git }, { sums: { git: 'a'.repeat(64) } });
  const r = await parts.need('git');
  await s.end();
  assert.equal(r.ok, false);
  assert.equal(r.code, 'hash');
  assert.match(r.error, /^Git is not on this computer, and fetching it did not work \(the file was not the one Akron Code expects/);
  assert.equal(parts.dirOf('git'), '');
  assert.deepEqual([fs.existsSync(s.at('git')), fs.readdirSync(s.at('.downloads'))], [false, []]);
});

test('a file that goes on past its size is not read to the end', async () => {
  let sent = 0;
  const s = await setup({ git: FAKE.git }, { serve: (req, res) => { res.writeHead(200); const more = () => { if (res.destroyed || sent > 3e8) return; sent += 65536; if (res.write(Buffer.alloc(65536))) setImmediate(more); else res.once('drain', more); }; more(); return true; } });
  const r = await parts.need('git');
  await s.end();
  assert.equal(r.code, 'size');
  assert.ok(sent < 2e8, `${sent} bytes sent`);
});

test('a file that cannot be unpacked leaves no folder that counts', async () => {
  const s = await setup({ git: zlib.zstdCompressSync(Buffer.from(noise(5000))) });
  const r = await parts.need('git');
  await s.end();
  assert.equal(r.ok, false);
  assert.equal(parts.dirOf('git'), '');
  assert.deepEqual(fs.readdirSync(s.at('git')), [], 'the half folder is gone');
  fs.mkdirSync(s.at('git', '.new-1-x', 'bin'), { recursive: true });
  assert.equal(parts.dirOf('git'), '', 'one that a crash left does not count either');
});

test('a bad line that brings a little each time is enough, a server that brings nothing is asked three times', async () => {
  const big = { ...FAKE.git, 'share/noise': noise(600000) };
  const s = await setup({ git: big, node: FAKE.node }, { serve: (req, res, body, asked) => {
    if (req.url.startsWith('/node')) { res.writeHead(503).end(); return true; }
    const from = Number((/^bytes=(\d+)-$/.exec(req.headers.range || '') || [])[1] || 0);
    if (asked.length > 6) return undefined;
    res.writeHead(from ? 206 : 200, { 'content-length': body.length - from, ...(from ? { 'content-range': `bytes ${from}-${body.length - 1}/${body.length}` } : {}) });
    res.write(body.subarray(from, from + 60000), () => setTimeout(() => res.destroy(), 20));
    return true;
  } });
  assert.equal((await parts.need('git')).ok, true);
  assert.ok(s.asked.length > 4, `it went on ${s.asked.length} times`);
  s.asked.length = 0;
  const r = await parts.need('node');
  await s.end();
  assert.match(r.error, /^Node\.js is not on this computer, and fetching it did not work \(the server answered 503\)/);
  assert.equal(s.asked.length, 3);
});

test('without internet it says plainly what is missing, and tries again the next time', async () => {
  const s = await setup({ git: FAKE.git, 'lsp-web': { 'node_modules/.bin/x': 'x' } });
  await s.end();
  const r = await parts.need('git');
  assert.equal(r.code, 'offline');
  assert.equal(r.error, 'Git is not on this computer, and there is no internet connection to fetch it (1 MB). Akron Code tries again the next time it is needed.');
  assert.match((await parts.need('lsp-web')).error, /^The HTML, CSS and JSON language servers are not on this computer/);
  assert.equal(parts.failed('git').code, 'offline');
  assert.equal((await parts.need('git')).code, 'offline', 'asked again, tried again');
});

test('the switch in Network & Privacy is asked before anything is loaded', async () => {
  const s = await setup({ git: FAKE.git });
  const net = require('../electron/net-policy');
  net._setFeaturesSource(() => ({ net_parts: false }));
  parts.configure({ netAllowed: null });
  try {
    const r = await parts.need('git');
    assert.equal(r.code, 'off');
    assert.match(r.error, /^Git is not on this computer, and Akron Code may not fetch it: The "Fetch Git, Python/);
    net._setFeaturesSource(() => ({ localOnly: true }));
    assert.match((await parts.need('git')).error, /Local-only mode/);
    assert.equal(s.asked.length, 0);
  } finally { net._setFeaturesSource(null); await s.end(); }
});

test('only GitHub, over https, unless a test on this computer says otherwise', async () => {
  const s = await setup({ git: FAKE.git }, { serve: (req, res) => { res.writeHead(302, { location: 'http://localhost:9/x' }).end(); return true; } });
  assert.equal((await parts.need('git')).ok, false, 'a redirect to another place is not followed to the end');
  await s.end();
  delete process.env.AKRON_PARTS_URL;
  const seen = [];
  parts.configure({ fetch: async (u) => { seen.push(u); return { status: 200, url: 'https://evil.example/x', body: null, headers: new Headers() }; } });
  const r = await parts.need('git');
  assert.match(r.error, /refusing to load from evil\.example/);
  assert.deepEqual(seen, ['https://github.com/nobody/nothing/releases/download/none/git.tar.zst']);
  const list = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron', 'parts.json'), 'utf8'));
  assert.match(list.base, /^https:\/\/github\.com\/faysaliteng\/akron-code\/releases\/download\/[\w.-]+\/$/);
});

test('two programs that want the same part make one download', async () => {
  const s = await setup({ node: { ...FAKE.node, 'lib/big': noise(2e6) } }, { serve: (req, res, body) => { res.writeHead(200, { 'content-length': body.length }); setTimeout(() => res.end(body), 400); return true; } });
  const code = `const p=require(${JSON.stringify(path.join(ROOT, 'electron', 'parts'))});p.configure({netAllowed:()=>''});p.need('node').then((r)=>{console.log(JSON.stringify(r));process.exit(0)})`;
  const run = () => promisify(real.execFile)(process.execPath, ['-e', code], { env: process.env }).then((r) => JSON.parse(r.stdout));
  const all = await Promise.all([run(), run(), parts.need('node')]);
  await s.end();
  assert.deepEqual(all.map((r) => r.ok), [true, true, true], JSON.stringify(all));
  assert.equal(s.asked.length, 1);
});

test('after an update of the app the older part works on until the new one is there', async () => {
  const s = await setup({ git: FAKE.git });
  const old = await parts.need('git');
  const body = archive({ 'bin/git': say('newer git') });
  s.files['/git2.tar.zst'] = body;
  s.list.parts.git[KEY] = { version: '2', file: 'git2.tar.zst', size: body.length, sha256: sha(body) };
  s.save();
  assert.equal(parts.dirOf('git'), old.dir);
  const ready = new Promise((r) => parts.events.once('part', function on(ev) { if (ev.state === 'ready') r(ev); else parts.events.once('part', on); }));
  assert.deepEqual(await parts.need('git'), old, 'nobody waits for it');
  await ready;
  await s.end();
  assert.equal(parts.dirOf('git'), old.dir, 'what was made with it still has the right address');
  assert.match(fs.readFileSync(path.join(old.dir, 'bin', 'git'), 'utf8'), /newer git/);
  await parts.tidy();
  assert.deepEqual(fs.readdirSync(s.at('git')).sort(), ['2', 'current'], 'and the older one goes');
});

// ---- the programs themselves ----

/** The PATH of a computer without these programs: on a Mac Apple's stubs, elsewhere a folder without them. */
function bare() {
  if (process.platform === 'darwin') return { PATH: '/usr/bin:/bin', opts: { xcodeSelectOk: () => false, moreDirs: [] } };
  const d = temp('bare');
  for (const n of ['sh', 'bash', 'zsh', 'cat', 'rm', 'sleep', 'tar', 'dirname', 'realpath', 'env']) for (const b of ['/bin', '/usr/bin']) if (fs.existsSync(path.join(b, n)) && !fs.existsSync(path.join(d, n))) fs.symlinkSync(path.join(b, n), path.join(d, n));
  return { PATH: d, opts: { moreDirs: [] } };
}

test('a program Akron Code does not start itself finds a stand-in, and gets the real one', onlyPosix, async () => {
  const s = await setup({ git: FAKE.git, python: FAKE.python, node: FAKE.node });
  const { PATH, opts } = bare();
  const env = { HOME: s.home, PATH };
  const did = paths.ensureTools(env, opts);
  assert.deepEqual([did.git.using, did.python.using], ['part', 'part']);
  const order = env.PATH.split(':');
  assert.ok(order.indexOf(s.at('bin', 'git')) < order.indexOf(PATH.split(':')[0]) && order.indexOf(s.at('bin', 'python')) < order.indexOf(PATH.split(':')[0]), 'in front of the stubs');
  assert.equal(s.asked.length, 0, 'nothing is loaded before something needs it');
  const sh = (c, more = {}) => promisify(real.execFile)('/bin/sh', ['-c', c], { env: { ...env, ...more } });
  assert.equal((await sh('git status -s; python3 -c 1; pip3 list')).stdout, 'part git status -s\npart python -c 1\npart pip list\n');
  assert.equal(s.asked.length, 2);
  await s.end();
  assert.equal((await sh('git log')).stdout, 'part git log\n', 'and from then on without the internet');
  const after = paths.ensureTools(env, opts);
  assert.deepEqual([after.git.using, after.python.using], ['bundled', 'bundled']);
  assert.ok(!env.PATH.includes(s.at('bin', 'git')), 'the stand-in is off PATH again');
});

test('a stand-in says why there is nothing: no internet, no Akron Code, no time to wait', onlyPosix, async () => {
  const s = await setup({ git: FAKE.git });
  await s.end();
  const dir = parts.standInDir('git');
  const run = (more) => real.spawn(path.join(dir, 'git'), ['status'], { env: { PATH: '/usr/bin:/bin', ...more } });
  const heard = (c) => new Promise((r) => { let t = ''; c.stderr.on('data', (d) => { t += d; }); c.on('close', (code) => r({ code, t })); });
  assert.deepEqual(await heard(run({ AKRON_PARTS_NOREPO: '1' })), { code: 128, t: 'fatal: not a git repository (or any of the parent directories): .git\n' });
  fs.mkdirSync(s.at('ask'), { recursive: true });
  assert.deepEqual(await heard(run({ AKRON_PARTS_PATIENCE: '1' })), { code: 127, t: 'Git is not on this computer. Akron Code fetches it when it is running.\n' });
  assert.deepEqual(await heard(run({ AKRON_PARTS_NOWAIT: '1' })), { code: 127, t: 'Akron Code is fetching Git.\n' });
  parts.standIn('git', true);
  const r = await heard(run({}));
  assert.equal(r.code, 127);
  assert.match(r.t, /^Git is not on this computer, and there is no internet connection to fetch it \(1 MB\)\./);
  await new Promise((ok) => setTimeout(ok, 300));
  assert.deepEqual(fs.readdirSync(s.at('ask')).filter((n) => !/\.no$/.test(n)), []);
});

test('a question is no job: what the app looks up on its own fetches nothing', onlyPosix, async () => {
  const s = await setup({ git: FAKE.git, node: FAKE.node });
  parts.standIn('git', true); parts.standIn('node', true);
  const repo = temp('repo'); fs.mkdirSync(path.join(repo, '.git'));
  const PATH = `${s.at('bin', 'git')}:${s.at('bin', 'node')}:/usr/bin:/bin`;
  const cli = path.join(repo, 'codex'); fs.writeFileSync(cli, '#!/usr/bin/env node\n', { mode: 0o755 });
  const ask = (args, env) => new Promise((r) => require('../electron/runtimes').execFileOffThread(cli, args, { cwd: repo, env }, (err, out, text) => r([err && err.code, out + text])));
  assert.deepEqual(await ask(['login', 'status'], { PATH }), [127, 'Node.js is not on this computer.\n']);
  assert.equal(parts.lacks(cli), 'node');
  const target = { ...cp };
  parts.install(target);
  await assert.rejects(promisify(target.execFile)('git', ['status'], { cwd: repo, env: parts.quiet({ PATH }) }), { code: 'ENOENT' });
  const plugins = await require('../electron/plugins').updateAllGitPlugins({ unattended: true });
  assert.equal(plugins.checkedCount, 0);
  const lsps = await require('../electron/dep-manager').checkAndUpdateInstalledLsps({ unattended: true, fetchRegistry: () => { throw new Error('asked'); } });
  assert.deepEqual([lsps.ok, lsps.checkedCount], [true, 0]);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(s.asked.length, 0);
  assert.equal((await promisify(real.execFile)(cli, ['exec'], { env: { PATH } })).stdout, `part node ${cli} exec\n`, 'the same program in a job gets it');
  parts.standIn('node', false);
  assert.equal(parts.lacks(cli), '');
});

test('the Rust version brings a Node of its own: a script runs on it, only npm is fetched', onlyPosix, async (t) => {
  const s = await setup({ node: FAKE.node, 'lsp-bash': { 'node_modules/x/index.js': '' } });
  const dir = path.join(temp('rust-app'), 'Akron Code.app', 'Contents', 'MacOS'); fs.mkdirSync(dir, { recursive: true });
  const own = path.join(dir, 'akron-node'); fs.writeFileSync(own, say('own node'), { mode: 0o755 });
  const PATH = `${s.at('bin', 'node')}:/usr/bin:/bin`;
  const cli = path.join(s.home, 'server'); fs.writeFileSync(cli, '#!/usr/bin/env node\n', { mode: 0o755 });
  assert.equal(paths.appNode(), '', 'this Node is the computer\'s, not the app\'s');
  assert.deepEqual(parts.forScripts(), ['node']);
  const before = process.execPath; t.after(() => { process.execPath = before; paths.resolveNodeBinary({ force: true }); });
  process.execPath = own;
  parts.standIn('node', true);
  assert.equal(paths.resolveNodeBinary({ force: true }), own, 'though it lies inside the .app');
  assert.deepEqual([parts.forScripts(), parts.lacks(cli), parts.idsIn('node a.js && npm ci'), parts.idsIn('node a.js')], [[], '', ['node'], []]);
  const run = (file, args) => promisify(real.execFile)(file, args, { env: { PATH } }).then((r) => r.stdout);
  assert.equal(await run(cli, ['--stdio']), `own node ${cli} --stdio\n`);
  assert.equal(await run('node', ['a b.js']), 'own node a b.js\n');
  const target = { ...cp }; parts.install(target); process.env.PATH = PATH;
  assert.equal(target.execFileSync('node', ['--version'], { encoding: 'utf8' }), 'own node --version\n');
  assert.equal(s.asked.length, 0, 'nothing was fetched for that');
  assert.equal(await run('npm', ['ci']), 'part npm ci\n');
  assert.equal(s.asked.length, 1);
  assert.equal(await run('node', ['b.js']), 'part node b.js\n', 'from then on the whole one');
  parts._reset(); fs.rmSync(own);
  assert.deepEqual(parts.forScripts(), ['node'], 'an app that is not there any more counts for nothing');
});

test('an agent that asks Git about a folder without a repository gets the answer without Git', onlyPosix, async () => {
  const s = await setup({ git: FAKE.git });
  parts.standIn('git', true);
  const git = (cwd, ...args) => new Promise((r) => real.execFile(path.join(s.at('bin', 'git'), 'git'), args, { cwd, env: { PATH: '/usr/bin:/bin' } }, (err, out, text) => r([err ? err.code : 0, out + text])));
  const plain = temp('plain dir'); const repo = temp('repo');
  fs.mkdirSync(path.join(repo, '.git')); fs.mkdirSync(path.join(repo, 'a b'));
  assert.deepEqual(await git(plain, 'rev-parse', '--show-toplevel'), [128, 'fatal: not a git repository (or any of the parent directories): .git\n']);
  assert.equal(s.asked.length, 0);
  assert.deepEqual(await git(path.join(repo, 'a b'), 'rev-parse', '--show-toplevel'), [0, 'part git rev-parse --show-toplevel\n']);
  assert.equal(s.asked.length, 1);
});

test('in a repository on a computer without Git an answer in words does not wait for it, a shell command does', { ...onlyPosix, timeout: 60000 }, async (t) => {
  let hold; const held = new Promise((r) => { hold = r; });
  const s = await setup({ git: FAKE.git }, { serve: (req, res, body) => { held.then(() => res.writeHead(200, { 'content-length': body.length }).end(body)); return true; } });
  parts.standIn('git', true);
  const repo = temp('repo'); fs.mkdirSync(path.join(repo, '.git'));
  const shown = []; const see = (ev) => shown.push(parts.noteOf(ev)); parts.events.on('part', see); t.after(() => parts.events.off('part', see));
  let shell = false;
  const model = http.createServer(async (req, res) => {
    let text = ''; for await (const d of req) text += d;
    const { messages = [] } = text ? JSON.parse(text) : {};
    const call = shell && !messages.some((m) => m.role === 'tool');
    const delta = call ? { tool_calls: [{ index: 0, id: 'c1', type: 'function', function: { name: 'Bash', arguments: JSON.stringify({ command: 'echo done' }) } }] } : { content: 'Words.' };
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    res.end(`data: ${JSON.stringify({ choices: [{ index: 0, delta }] })}\n\ndata: ${JSON.stringify({ choices: [{ index: 0, delta: {}, finish_reason: call ? 'tool_calls' : 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
  await new Promise((r) => model.listen(0, '127.0.0.1', r)); open.push(model);
  const ran = [];
  const turn = (depth) => require('../electron/llm').runAgent({ depth, provider: { baseURL: `http://127.0.0.1:${model.address().port}/v1`, model: 'mock', apiKey: 'k', supportsTools: true }, messages: [{ role: 'user', content: 'Say something about it.' }], cwd: repo, convId: 'c', permissions: 'bypass', permissionMode: 'bypassPermissions', emit: (e) => { if (e.type === 'toolResult') ran.push(Boolean(parts.dirOf('git'))); } });
  const said = await turn();
  assert.match(said.map((m) => m.content).join(' '), /Words\./);
  assert.equal(parts.dirOf('git'), '', 'the answer was there before Git');
  assert.equal(shown[0], 'Fetching Git, 0 of 1 MB', 'and the window says from the first moment what comes and how big it is');
  shell = true;
  const both = [turn(), turn(1)];
  await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(ran, [], 'the undo point of a shell command needs Git, a helper\'s too');
  hold(); await Promise.all(both);
  assert.deepEqual(ran, [true, true]);
  assert.equal(s.asked.length, 1);
});

test('a stand-in does not wait for an Akron Code that was closed', onlyPosix, async () => {
  const s = await setup({ python: FAKE.python });
  const dir = parts.standInDir('python');
  fs.mkdirSync(s.at('ask'), { recursive: true });
  const child = real.spawn(path.join(dir, 'python3'), ['-c', '1'], { env: { PATH: '/usr/bin:/bin' } });
  let text = ''; child.stderr.on('data', (d) => { text += d; });
  const closed = new Promise((r) => child.on('close', r));
  const file = s.at('ask', `python.${child.pid}`);
  while (!fs.existsSync(file)) await new Promise((r) => setTimeout(r, 20));
  const gone = real.spawnSync('/bin/sh', ['-c', 'echo $$'], { encoding: 'utf8' }).stdout;
  fs.writeFileSync(`${file}.by`, gone); fs.unlinkSync(file);
  assert.equal(await closed, 127);
  assert.equal(text, 'Akron Code was closed before Python was here.\n');
  assert.deepEqual(fs.readdirSync(s.at('ask')), []);
});

test('the app\'s own calls: one that can wait waits, one that holds the app up never does', onlyPosix, async () => {
  const s = await setup({ git: FAKE.git, node: FAKE.node });
  const target = { ...cp };
  parts.install(target);
  const repo = temp('repo'); fs.mkdirSync(path.join(repo, '.git'));
  const plain = temp('plain');
  assert.equal(String(target.execFileSync('/bin/echo', ['hi'])), 'hi\n', 'other programs are left alone');
  parts.standIn('git', true); parts.standIn('node', true);
  assert.throws(() => target.execFileSync('git', ['-C', plain, 'status'], { encoding: 'utf8' }), (e) => e.status === 128 && /not a git repository/.test(e.stderr));
  await assert.rejects(promisify(target.execFile)('git', ['rev-parse', '--show-toplevel'], { cwd: plain }), (e) => e.code === 128 && /not a git repository/.test(e.stderr));
  assert.throws(() => target.execFileSync('git', ['--version']), { code: 'ENOENT' });
  assert.equal(target.spawnSync('node', ['-v']).error.code, 'ENOENT');
  await assert.rejects(promisify(target.execFile)('node', ['--version']), { code: 'ENOENT' });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(s.asked.length, 0, 'a folder without a repository and a question for the version load nothing');
  const t = Date.now();
  assert.throws(() => target.execFileSync('git', ['status'], { cwd: repo }), { code: 'ENOENT' });
  assert.ok(Date.now() - t < 1000, 'answered at once');
  assert.equal((await promisify(target.execFile)('git', ['status'], { cwd: repo })).stdout, 'part git status\n');
  const child = target.spawn('npx', ['-y', 'thing'], { env: { PATH: '/usr/bin:/bin' } });
  let out = ''; child.stdout.on('data', (d) => { out += d; });
  assert.equal(await new Promise((r) => child.on('close', r)), 0);
  assert.equal(out, 'part npx -y thing\n');
  await s.end();
  assert.deepEqual(s.asked.map((a) => a.url), ['/git.tar.zst', '/node.tar.zst']);
});

test('the Bash tool fetches what a command starts before the command\'s own time runs, and shows it', onlyPosix, async () => {
  const s = await setup({ python: FAKE.python }, { serve: (req, res, body) => { res.writeHead(200, { 'content-length': body.length }); setTimeout(() => res.end(body), 1500); return true; } });
  const { PATH, opts } = bare();
  process.env.PATH = PATH;
  assert.equal(paths.ensureTools(process.env, opts).python.using, 'part');
  const { runTool } = require('../electron/tools');
  const notes = [];
  const r = await runTool('Bash', { command: 'cd / && python3 -c "print(1)"', timeout: 1000 }, { cwd: s.home, currentToolId: 't1', emit: (e) => { if (e.phase === 'quiet') notes.push(e); } });
  await s.end();
  const text = typeof r === 'string' ? r : String(r && (r.content || r.output || r.result) || JSON.stringify(r));
  assert.match(text, /part python -c print\(1\)/);
  assert.ok(notes.some((n) => n.id === 't1' && /^Fetching Python, /.test(n.note)), JSON.stringify(notes));
});

test('a Python environment made with the Python inside the app of 1.8.71 works on after the update', onlyPosix, async () => {
  const s = await setup({ python: { ...FAKE.python, 'bin/python3.12': say('part python3.12') } });
  const home = path.join(temp('gone'), 'Akron Code.app/Contents/Resources/runtimes/python/bin');
  const project = temp('project');
  const make = (n, at) => {
    fs.mkdirSync(path.join(project, n, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(project, n, 'pyvenv.cfg'), `home = ${at}\ninclude-system-site-packages = false\nversion = 3.12.16\nexecutable = ${at}/python3.12\n`);
    fs.symlinkSync(`${at}/python3`, path.join(project, n, 'bin', 'python3'));
    fs.symlinkSync('python3', path.join(project, n, 'bin', 'python'));
  };
  make('.venv', home); make('tools/py', '/tmp/.mount_x/resources/runtimes/python/bin'); make('other', '/opt/none/bin');
  const { heal, broken } = require('../electron/venv-heal');
  assert.ok(broken(path.join(project, '.venv')));
  assert.equal(broken(path.join(project, 'other')), null, 'an environment of another Python is not ours to change');
  const { PATH, opts } = bare();
  process.env.PATH = PATH;
  paths.ensureTools(process.env, opts);
  const done = await heal('cd tools && tools/py/bin/python x.py', project);
  await s.end();
  assert.deepEqual(done, [path.join(project, '.venv'), path.join(project, 'tools', 'py')]);
  assert.equal(String(real.execFileSync(path.join(project, '.venv', 'bin', 'python'), ['x'])), 'part python x\n');
  assert.match(fs.readFileSync(path.join(project, '.venv', 'pyvenv.cfg'), 'utf8'), new RegExp(`^home = ${s.at('python', 'current', 'bin')}$`, 'm'));
  assert.deepEqual(await heal('ls', project), [], 'once');
});

test('a login shell of a Mac puts its stubs first again; the command gets the good ones back in front', { skip: process.platform !== 'darwin' }, async () => {
  const s = await setup({ git: FAKE.git });
  await s.end();
  const env = { HOME: s.home, PATH: '/usr/bin:/bin' };
  paths.ensureTools(env, { xcodeSelectOk: () => false, moreDirs: [] });
  assert.equal(paths.shellCommand('git x', env), `export PATH='${s.at('bin', 'git')}':"$PATH"\ngit x`);
  assert.equal(paths.shellCommand('git x', { PATH: '/opt/homebrew/bin:/usr/bin:/bin' }), 'git x', 'unchanged where the computer has its own');
});

test('Homebrew\'s own Git counts though an app opened from the Finder has a short PATH', { skip: process.platform !== 'darwin' }, async () => {
  const s = await setup({ git: FAKE.git, python: FAKE.python });
  await s.end();
  const brew = temp('brew');
  fs.writeFileSync(path.join(brew, 'git'), say('brew git'), { mode: 0o755 });
  const env = { HOME: s.home, PATH: '/usr/bin:/bin' };
  const r = paths.ensureTools(env, { xcodeSelectOk: () => false, moreDirs: [brew] });
  assert.deepEqual([r.git.using, r.python.using], ['system', 'part']);
  assert.equal(String(real.execFileSync('/bin/sh', ['-c', 'git x'], { env })), 'brew git x\n');
});

test('which programs a command line starts', () => {
  const t = (c) => parts.idsIn(c).sort().join(',');
  assert.equal(t('cd x && python3 a.py | node b.js'), 'node,python');
  assert.equal(t('FOO=1 npm run dev'), 'node');
  assert.equal(t('sudo pip install x; git status'), 'git,python');
  assert.equal(t('time npx -y y'), 'node');
  assert.equal(t('echo "python3 is nice"; cat git.txt'), '');
  assert.equal(t('ls node_modules'), '');
  assert.equal(t('/usr/bin/python3 x.py'), '');
  assert.equal(t('command -v python3 || echo no'), '');
  assert.equal(t('ffmpeg -i a.mov b.mp4'), 'ffmpeg');
});

test('a program that is there under its full path fetches nothing, whatever its name', onlyPosix, async () => {
  const s = await setup({ node: FAKE.node, python: FAKE.python });
  const on = (id) => parts.standIn(id, true); const own = [on('node'), on('python')];
  const d = temp('other-node');
  for (const n of ['node', 'python3']) fs.writeFileSync(path.join(d, n), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  const script = (dir) => { const p = path.join(dir, 'npx'); fs.writeFileSync(p, '#!/usr/bin/env node\n', { mode: 0o755 }); return p; };
  assert.deepEqual([parts.idsOf(path.join(d, 'node')), parts.idsOf(path.join(d, 'python3')), parts.idsOf(script(d))], [[], [], []], 'this computer has them');
  assert.deepEqual([parts.idsOf('node'), parts.idsOf('npx.cmd'), parts.idsOf(path.join(own[0], 'node')), parts.idsOf(path.join(d, 'gone', 'node')), parts.idsOf(script(temp('lone-npx')))], Array(5).fill(['node']), 'this computer has not');
  assert.deepEqual([parts.idsOf('uvx'), parts.idsOf(''), parts.idsOf(undefined)], [[], [], []]);
  // REA's daily upkeep starts it like this, with the Node it found.
  const { MCPClient } = require('../electron/mcp');
  const client = new MCPClient();
  await client.connect({ name: 'rea', transport: 'stdio', command: path.join(d, 'node'), args: ['mcp'], initTimeoutMs: 3000 }).catch(() => {});
  assert.deepEqual(s.asked.map((x) => x.url), [], 'the Node of this computer runs it');
  await client.connect({ name: 'two', transport: 'stdio', command: 'node', args: ['mcp'], initTimeoutMs: 3000 }).catch(() => {});
  assert.deepEqual(s.asked.map((x) => x.url), ['/node.tar.zst'], 'a connector that names only "node" still gets it');
});

test('which script needs Node', () => {
  const d = temp('scripts');
  const f = (text) => { const p = path.join(d, crypto.randomUUID()); fs.writeFileSync(p, text); return parts.idOfScript(p); };
  assert.equal(f('#!/usr/bin/env node\n'), 'node');
  assert.equal(f('#!/usr/bin/env -S node --no-warnings\n'), 'node');
  assert.equal(f('#!/usr/bin/env python3\n'), 'python');
  assert.equal(f('\x7fELF'), '');
  assert.equal(parts.idOfScript(path.join(d, 'none')), '');
});

test('a file type whose language server is missing: it is fetched, nothing waits, and then it answers', onlyPosix, async () => {
  const registry = require('../electron/ide/lsp-registry');
  const lsp = require('../electron/ide/lsp');
  const work = temp('work');
  const server = `#!${process.execPath}\nlet b='';process.stdin.on('data',(d)=>{b+=d;const m=/"id":(\\d+)/.exec(b);if(m&&/initialize/.test(b)){b='';const t=JSON.stringify({jsonrpc:'2.0',id:Number(m[1]),result:{capabilities:{hoverProvider:true}}});process.stdout.write('Content-Length: '+t.length+'\\r\\n\\r\\n'+t);}});`;
  const s = await setup({ 'lsp-yaml': { 'node_modules/.bin/yaml-language-server': server } });
  lsp.configure({ wellKnown: false, env: { PATH: '/usr/bin:/bin' }, lspRoot: path.join(work, 'none'), home: work });
  try {
    const file = path.join(work, 'a.yaml');
    fs.writeFileSync(file, 'a: 1\n');
    const first = await lsp.lspEnsure(work, 'yaml', null, null, file);
    assert.deepEqual([first.available, first.fetching, first.missing], [false, true, undefined]);
    await parts.need('lsp-yaml');
    const then = await lsp.lspEnsure(work, 'yaml', null, null, file);
    assert.deepEqual([then.ok, then.running, then.binary], [true, true, s.at('lsp-yaml', 'current', 'node_modules', '.bin', 'yaml-language-server')], JSON.stringify(then));
    assert.equal(registry.findBinary('yaml-language-server', work, { env: { PATH: '' }, wellKnown: false, bundled: false }), null, 'a server the user installed is still told apart from Akron Code\'s');
  } finally { lsp.lspStopAll(); lsp.configure({}); await s.end(); }
});

// ---- the package ----

test('only what can be fetched for this platform is left out of the package', async () => {
  const beforePack = require('../scripts/parts/before-pack');
  const ids = Object.keys(parts.KINDS);
  const list = { parts: Object.fromEntries(ids.map((id) => [id, { 'darwin-arm64': { file: 'x' }, ...(id === 'git' ? { 'win32-x64': { file: 'y' } } : {}) }])) };
  const pkg = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).build;
  const build = async (platform, arch, config, env = {}) => {
    const own = config[{ darwin: 'mac', win32: 'win', linux: 'linux' }[platform]];
    await beforePack({ electronPlatformName: platform, arch, packager: { config, platformSpecificBuildOptions: own } }, { list, env });
    return { rt: (own.extraResources.find((r) => r.from === 'vendor/runtimes') || {}).filter, servers: config.extraResources.some((r) => /lsp-servers/.test(r.from)) };
  };
  assert.deepEqual(await build('darwin', 3, pkg()), { rt: undefined, servers: false });
  assert.deepEqual(await build('linux', 1, pkg()), { rt: ['node/**/*', 'git/**/*', 'python/**/*', 'ffmpeg/**/*'], servers: true }, 'no parts made for it yet: everything as before');
  const both = pkg();
  assert.deepEqual((await build('win32', 1, both)).rt, ['node/**/*', 'python/**/*', 'ffmpeg/**/*']);
  assert.deepEqual((await build('win32', 3, both)).rt, ['node/**/*', 'git/**/*', 'python/**/*', 'ffmpeg/**/*'], 'the second processor of one build gets its own answer');
  assert.deepEqual(await build('darwin', 3, pkg(), { AKRON_PARTS_INSIDE: '1' }), { rt: ['node/**/*', 'git/**/*', 'python/**/*', 'ffmpeg/**/*'], servers: true }, 'a package for a computer without internet');
  // What the packager really gets: it has made sets out of the strings by then, and a set that only leaves out packs everything.
  const { getConfig } = require('app-builder-lib/out/util/config/config');
  const config = await getConfig(ROOT, path.join(ROOT, 'build', 'electron-builder.signed.cjs'), null);
  const whole = JSON.stringify(config.files);
  assert.deepEqual(await build('darwin', 3, config), { rt: undefined, servers: false });
  for (const f of config.files) assert.ok(typeof f === 'object' && f.filter.some((p) => !p.startsWith('!')), `packs the whole folder: ${JSON.stringify(f)}`);
  assert.ok(whole.length < JSON.stringify(config.files).length);
  const light = require('../build/light/electron-builder.light.cjs');
  const before = JSON.stringify(light.mac.extraResources) + JSON.stringify(light.files);
  await beforePack({ electronPlatformName: 'darwin', arch: 3, packager: { config: light, platformSpecificBuildOptions: light.mac } }, { list, env: {} });
  assert.equal(JSON.stringify(light.mac.extraResources) + JSON.stringify(light.files), before, 'the light build has its own way');
});

test('packing: a language server brings what it needs and nothing else', () => {
  const { closure, freeScripts, merge } = require('../scripts/parts/pack');
  assert.deepEqual(merge({ base: 'b', parts: { git: { x: 1, y: 1 } } }, [{ parts: { git: { y: 2 } } }, { parts: { node: { z: 3 } } }]), { base: 'b', parts: { git: { x: 1, y: 2 }, node: { z: 3 } } }, 'the lists of several computers become one');
  const lock = { 'node_modules/a': { dependencies: { b: '1', c: '1' } }, 'node_modules/a/node_modules/b': { dependencies: { c: '1' } }, 'node_modules/b': {}, 'node_modules/c': { optionalDependencies: { gone: '1' } }, 'node_modules/z': {} };
  assert.deepEqual(closure(lock, ['a']), ['node_modules/a', 'node_modules/a/node_modules/b', 'node_modules/c']);
  assert.throws(() => closure(lock, ['none']), /run scripts\/vendor-lsp\.js/);
  if (!POSIX) return;
  const bin = temp('bin');
  fs.writeFileSync(path.join(bin, 'tool'), '#!/Users/alice/build/python/bin/python3.12\nimport sys\nprint("ran", sys.argv[1])\n', { mode: 0o755 });
  freeScripts(bin);
  const text = fs.readFileSync(path.join(bin, 'tool'), 'utf8');
  assert.doesNotMatch(text, /alice/, 'the folder it was built in is not in it');
  fs.writeFileSync(path.join(bin, 'python3'), say('beside'), { mode: 0o755 });
  assert.equal(String(real.execFileSync(path.join(bin, 'tool'), ['x'])), `beside ${path.join(bin, 'tool')} x\n`);
});

test('what the window shows while a part comes', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'src', 'components', 'StatusBar.jsx'), 'utf8');
  assert.match(src, /data-testid="statusbar-part"/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'ipc', 'ipc-runtimes.js'), 'utf8'), /events\.on\('part', \(ev\) => broadcast\(ev\)\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8').split('\n')[0], /^'use strict'; require\('\.\/win-hide-console'\)\.install\(\); try \{ require\('\.\/env-hygiene'\)[^{}]*\} catch \(_\) \{\} require\('\.\/parts'\)\.install\(\);/, 'before anything takes child_process apart');
  const { partLine } = await import('../src/utils/partLine.js');
  const ev = { type: 'part', id: 'python', name: 'Python', size: 53e6 };
  assert.equal(partLine({ ...ev, state: 'fetching', received: 12.2e6 }), 'Python: fetching 12 of 53 MB');
  assert.equal(partLine({ ...ev, state: 'unpacking' }), 'Python: unpacking');
  assert.equal(partLine({ ...ev, state: 'ready' }), '');
  assert.equal(partLine({ type: 'part', id: 'lsp-yaml', lang: 'YAML', name: 'the YAML language server', size: 8.7e6, state: 'failed', code: 'offline' }), 'Language server (YAML) is missing, and there is no internet connection to fetch it (9 MB).');
});

test('the parts are the versions the vendor scripts name', () => {
  const made = JSON.parse(fs.readFileSync(path.join(ROOT, 'electron', 'parts.json'), 'utf8')).parts;
  const git = require('../scripts/vendor-git'); const python = require('../scripts/vendor-python');
  const { PKGS } = require('../scripts/vendor-lsp');
  const { SERVERS } = require('../scripts/parts/pack');
  const want = { speech: require('../scripts/speech-engine').VERSION, node: require('../scripts/vendor-node').VERSION.replace(/^v/, ''), git: git.TAG.replace(/^v/, '').split('-')[0], python: `${python.PY}+${python.RELEASE}`, ...Object.fromEntries(Object.entries(SERVERS).map(([id, x]) => [id, PKGS[x.from[0]]])) };
  for (const [id, v] of Object.entries(want)) for (const [key, e] of Object.entries(made[id] || {})) assert.ok(e.version.startsWith(`${v}-`), `${id} for ${key} is ${e.version}, scripts/vendor-*.js say ${v}: make the parts again (docs/SIGNING.md)`);
  for (const [id, k] of Object.entries(made)) for (const [key, e] of Object.entries(k)) {
    assert.ok(parts.KINDS[id], id);
    assert.match(e.sha256, /^[0-9a-f]{64}$/, `${id} ${key}`);
    assert.equal(e.file, encodeURIComponent(e.file), 'a name GitHub keeps as it is');
  }
});

// ---- packages a person added to the Python or Node of ours ----

const PY = 'lib/python3.12/site-packages';
/** A Python package as pip leaves it: its files, its RECORD and one command that names the Python it was made with. */
function wheel(prefix, name, version, address, extra = {}) {
  const info = `${name}-${version}.dist-info`;
  const files = { [`${name}/__init__.py`]: `V = '${version}'\n`, [`${info}/METADATA`]: `Name: ${name}\n`, [`../../../bin/${name}`]: `#!/bin/sh\n'''exec' "${address}/bin/python3" "$0" "$@"\n' '''\nprint('${name}')\n`, ...extra };
  for (const [f, text] of Object.entries(files)) { const p = path.join(prefix, PY, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text, { mode: f.includes('/bin/') ? 0o755 : 0o644 }); }
  fs.writeFileSync(path.join(prefix, PY, info, 'RECORD'), [...Object.keys(files), `${info}/RECORD`, '../../../../outside'].map((f) => `${f},,`).join('\n'));
}
const shippedPython = (v) => ({ ...FAKE.python, [`${PY}/pandas/__init__.py`]: `V = '${v}'\n`, [`${PY}/pandas/only-${v}.py`]: '', [`${PY}/pandas-${v}.dist-info/RECORD`]: `pandas/__init__.py,,\npandas/only-${v}.py,,\npandas-${v}.dist-info/RECORD,,\n` });

test('packages installed into the Python and Node inside the app are kept before an update and are in the fetched ones', { skip: process.platform !== 'darwin' && 'only the Mac app' }, async () => {
  const own = require('../electron/own-packages');
  const s = await setup({ python: shippedPython('3'), node: { ...FAKE.node, 'lib/node_modules/npm/package.json': '{}' } });
  const contents = path.join(temp('app'), 'Akron Code.app', 'Contents');
  const py = path.join(contents, 'Resources', 'runtimes', 'python'); const node = path.join(contents, 'Resources', 'runtimes', 'node');
  wheel(py, 'pandas', '2', py); wheel(py, 'mytool', '1.0', py); wheel(py, 'my_lib', '4', py);
  for (const [m, bin] of [['npm', 'npm'], ['@bob/say', 'say']]) {
    fs.mkdirSync(path.join(node, 'lib/node_modules', m), { recursive: true }); fs.mkdirSync(path.join(node, 'bin'), { recursive: true });
    fs.writeFileSync(path.join(node, 'lib/node_modules', m, 'package.json'), '{}'); fs.writeFileSync(path.join(node, 'lib/node_modules', m, 'x.js'), m, { mode: 0o755 });
    fs.symlinkSync(`../lib/node_modules/${m}/x.js`, path.join(node, 'bin', bin));
  }
  fs.mkdirSync(path.join(contents, '_CodeSignature'));
  fs.writeFileSync(path.join(contents, '_CodeSignature', 'CodeResources'), `<key>Resources/runtimes/python/${PY}/pandas-2.dist-info/RECORD</key>\n<key>Resources/runtimes/node/lib/node_modules/npm/package.json</key>`);
  assert.deepEqual(await own.keep(path.join(contents, 'Resources')), { python: ['my-lib', 'mytool'], node: ['@bob/say'] }, 'what was shipped stays where it is');
  fs.rmSync(path.dirname(contents), { recursive: true }); // the update
  await parts.needOwn();
  assert.equal(s.asked.length, 0, 'a computer that has its own by now keeps to that');
  const { PATH, opts } = bare();
  process.env.PATH = PATH;
  paths.ensureTools(process.env, opts);
  const shown = []; const see = (ev) => { if (ev.state === 'fetching' && !ev.received) shown.push(parts.noteOf(ev)); };
  parts.events.on('part', see);
  await parts.needOwn();
  parts.events.off('part', see);
  assert.deepEqual(shown.map((l) => l.replace(/\d+ MB$/, 'n MB')), ['Fetching Python, 0 of n MB', 'Fetching Node.js, 0 of n MB'], 'nobody asked for it just now, so the window says what comes');
  await s.end();
  const at = s.at('python', 'current');
  assert.match(fs.readFileSync(path.join(at, PY, 'mytool/__init__.py'), 'utf8'), /1\.0/);
  assert.match(fs.readFileSync(path.join(at, 'bin/mytool'), 'utf8'), new RegExp(`exec' "${at}/bin/python3"`), 'its command knows the new address');
  assert.match(fs.readFileSync(path.join(at, PY, 'pandas/__init__.py'), 'utf8'), /'3'/, 'and the shipped one is the new one');
  assert.equal(fs.readFileSync(s.at('node', 'current', 'bin', 'say'), 'utf8'), '@bob/say');
  assert.ok(!fs.existsSync(s.at('added', 'python')) && !fs.existsSync(s.at('added', 'node')));
  assert.ok(!fs.existsSync(s.at('added', 'outside')) && !fs.existsSync(s.at('python', 'outside')), 'a path out of the folder is left alone');
});

test('a newer Python takes along what the person added to the one before', onlyPosix, async () => {
  const s = await setup({ python: shippedPython('3') });
  const { dir } = await parts.need('python');
  wheel(dir, 'mytool', '1.0', fs.realpathSync(dir)); wheel(dir, 'pandas', '9', dir, { 'pandas/nine.py': '' });
  const body = archive(shippedPython('4'));
  s.files['/py2.tar.zst'] = body;
  s.list.parts.python[KEY] = { version: '2', file: 'py2.tar.zst', size: body.length, sha256: sha(body) };
  s.save();
  const ready = new Promise((r) => { const on = (ev) => { if (ev.state === 'ready') { parts.events.off('part', on); r(); } }; parts.events.on('part', on); });
  assert.equal((await parts.need('python')).ok, true);
  await ready; await s.end(); await parts.tidy();
  assert.deepEqual(fs.readdirSync(s.at('python')).sort(), ['2', 'current']);
  const site = s.at('python', '2', PY);
  assert.deepEqual(fs.readdirSync(site).filter((n) => /pandas|mytool/.test(n)).sort(), ['mytool', 'mytool-1.0.dist-info', 'pandas', 'pandas-9.dist-info'], 'one pandas, the one the person chose');
  assert.deepEqual(fs.readdirSync(path.join(site, 'pandas')).sort(), ['__init__.py', 'nine.py']);
  assert.match(fs.readFileSync(s.at('python', '2', 'bin', 'mytool'), 'utf8'), /python\/current\/bin\/python3/);
});

test('a program with a broken signature is not put in place', { skip: process.platform !== 'darwin' && 'only macOS' }, async () => {
  const program = fs.readFileSync('/bin/echo');
  const fine = await setup({ ffmpeg: { ffmpeg: program, ffprobe: say('x') } });
  assert.equal((await parts.need('ffmpeg')).ok, true);
  await fine.end();
  const cut = Buffer.from(program); cut[cut.lastIndexOf('usage') > 0 ? cut.lastIndexOf('usage') : cut.length >> 1] ^= 1;
  const s = await setup({ ffmpeg: { ffmpeg: cut, ffprobe: say('x') } });
  const r = await parts.need('ffmpeg');
  await s.end();
  assert.equal(r.ok, false);
  assert.match(r.error, /signature of ffmpeg is not valid/);
  assert.equal(parts.dirOf('ffmpeg'), '');
});

// ---- Settings: get everything now, and take it off again (electron/parts-store.js) ----

const store = require('../electron/parts-store');
const needy = () => { const { PATH, opts } = bare(); process.env.PATH = PATH; paths.ensureTools(process.env, opts); };

test('"Get everything now" fetches what this computer lacks, once, and says how much it is', onlyPosix, async () => {
  const s = await setup({ ...FAKE, 'lsp-yaml': { 'node_modules/.bin/yaml-language-server': say('yaml') } });
  const root = process.env.AKRON_BUNDLED_LSP_ROOT; process.env.AKRON_BUNDLED_LSP_ROOT = '';
  try {
    needy();
    const sum = Object.values(s.list.parts).reduce((n, p) => n + p[KEY].size, 0);
    assert.deepEqual(await store.status(), { ok: true, here: 0, missing: 4, toFetch: sum, taken: (await store.status()).taken, getting: false });
    const [a, b] = [store.getAll(), store.getAll()];
    assert.equal((await store.status()).getting, true, 'a settings page opened meanwhile knows');
    assert.deepEqual([await a, await b], [{ ok: true, error: '' }, { ok: true, error: '' }]);
    assert.deepEqual(s.asked.map((x) => x.url).sort(), ['/git.tar.zst', '/lsp-yaml.tar.zst', '/node.tar.zst', '/python.tar.zst']);
    const after = await store.status();
    assert.deepEqual([after.here, after.missing, after.toFetch, after.getting], [4, 0, 0, false]);
    await s.end();
    assert.deepEqual(await store.getAll(), { ok: true, error: '' }, 'and then no connection is needed any more');
  } finally { if (root === undefined) delete process.env.AKRON_BUNDLED_LSP_ROOT; else process.env.AKRON_BUNDLED_LSP_ROOT = root; }
});

test('without a connection it stops at the first part with one sentence', onlyPosix, async () => {
  const s = await setup(FAKE); await s.end(); needy();
  const r = await store.getAll();
  assert.equal(r.ok, false);
  assert.match(r.error, /^Git is not on this computer, and there is no internet connection to fetch it/);
  assert.equal((await store.status()).missing, 3);
});

test('taking the parts off frees the disk; a running one stays, and what leads there fetches it again', { ...onlyPosix, timeout: 60000 }, async (t) => {
  const s = await setup({ ...FAKE, python: { 'bin/python3': '#!/bin/sh\necho "$0 $*"\n', 'bin/pip3': say('part pip'), 'lib/big': noise(2e6) } });
  needy();
  for (const id of ['git', 'python', 'node']) await parts.need(id);
  fs.symlinkSync('python3', path.join(fs.realpathSync(s.at('python', 'current')), 'bin', 'python3.12'));
  const venv = path.join(temp('project'), '.venv', 'bin'); fs.mkdirSync(venv, { recursive: true });
  fs.symlinkSync(s.at('python', 'current', 'bin', 'python3'), path.join(venv, 'python'));
  // A program that runs: started by its name from PATH, so only the system knows from which file.
  fs.copyFileSync(require('../electron/dep-manager').resolveRipgrepBinary(), s.at('node', 'current', 'bin', 'busy')); fs.chmodSync(s.at('node', 'current', 'bin', 'busy'), 0o755);
  const run = real.spawn('busy', ['word', '-'], { env: { PATH: s.at('node', 'current', 'bin') }, stdio: ['pipe', 'ignore', 'ignore'] }); t.after(() => run.kill());
  await new Promise((r) => setTimeout(r, 300));
  const r = await store.empty();
  assert.deepEqual([r.ok, r.left, r.stuck], [true, [{ id: 'node', name: 'Node.js', lang: '' }], []]);
  assert.ok(r.freed > 2e6, String(r.freed));
  assert.deepEqual([parts.dirOf('git'), parts.dirOf('python'), Boolean(parts.dirOf('node'))], ['', '', true]);
  assert.deepEqual(fs.readdirSync(s.at('.downloads')), []);
  assert.deepEqual([parts.missing('git'), parts.missing('python')], [true, true], 'the next job fetches them');
  assert.equal(fs.realpathSync(s.at('python', 'current', 'bin', 'python3.12')), fs.realpathSync(s.at('bin', 'python', 'python3')), 'every name the program had leads to it');
  const before = s.asked.length;
  const out = await promisify(real.execFile)(path.join(venv, 'python'), ['a.py'], { env: { ...process.env } });
  assert.equal(out.stdout, `${path.join(venv, 'python')} a.py\n`, 'a Python environment works on, and is started as what it is');
  assert.equal(s.asked.length, before + 1);
  assert.equal((await promisify(real.execFile)(path.join(venv, 'python'), ['b.py'])).stdout, `${path.join(venv, 'python')} b.py\n`);
  run.kill(); await new Promise((ok) => run.on('exit', ok));
  assert.deepEqual((await store.empty()).left, []);
  assert.deepEqual((await store.empty()).freed, 0, 'twice does no harm');
  assert.ok(fs.existsSync(path.join(venv, 'python')), 'still a way back');
});

test('packages the person added are there again after the next fetch, which waits for a job', onlyPosix, async () => {
  const s = await setup({ python: shippedPython('3') });
  needy();
  const { dir } = await parts.need('python');
  wheel(dir, 'mytool', '1.0', fs.realpathSync(dir));
  assert.deepEqual((await store.empty()).stuck, []);
  assert.ok(fs.existsSync(s.at('added', 'python', PY, 'mytool', '__init__.py')));
  assert.equal((await store.empty()).ok, true, 'and a second time does not lose them');
  await parts.needOwn();
  assert.equal(s.asked.length, 1, 'taken off means taken off: nothing comes back by itself');
  await parts.need('python');
  assert.match(fs.readFileSync(path.join(parts.dirOf('python'), PY, 'mytool/__init__.py'), 'utf8'), /1\.0/);
  assert.match(fs.readFileSync(path.join(parts.dirOf('python'), 'bin/mytool'), 'utf8'), new RegExp(`exec' "${s.at('python', 'current')}/bin/python3"`));
  assert.ok(!fs.existsSync(s.at('added', 'python')));
});

test('when the running programs cannot be seen, nothing is taken off', onlyPosix, async (t) => {
  await setup({ git: FAKE.git }); needy(); await parts.need('git');
  t.mock.method(cp, 'execFile', (f, a, o, cb) => { cb(new Error('no'), ''); });
  const r = await store.empty();
  assert.deepEqual([r.ok, r.error], [false, 'Akron Code could not see which programs are running, so it removed nothing.']);
  assert.ok(parts.dirOf('git'));
});
