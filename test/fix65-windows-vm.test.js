'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Version 1.8.65, found on a real Windows 11 PC: the window stood still for 5 to 9 seconds while the virus scanner read a
// CLI that was just downloaded; Grep said "(no matches)" where neither rg nor grep is installed; the sandbox could not open
// a project outside the user folder and did not say so; and commands came back with the wrong exit code or with errors as XML.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const runtimes = require('../electron/runtimes');
const ws = require('../electron/win-sandbox');
const WIN = process.platform === 'win32';
const tmp = (name = 'fix65vm-') => fs.mkdtempSync(path.join(os.tmpdir(), name));
const gone = (dir) => fs.rmSync(dir, { recursive: true, force: true });

// ---- 1. the first start of a program never holds the main thread ----

const offThread = (args, opts = {}) => new Promise((resolve) => {
  runtimes.execFileOffThread(process.execPath, args, { encoding: 'utf8', timeout: 20000, ...opts }, (err, stdout, stderr) => resolve({ err, stdout, stderr }), { worker: true, low: true });
});

test('a program started off the main thread answers like execFile: output, exit code, a missing file, a time limit', async () => {
  const ok = await offThread(['-e', 'console.log("out ü €"); console.error("err")']);
  assert.equal(ok.err, null);
  assert.equal(ok.stdout.trim(), 'out ü €');
  assert.equal(ok.stderr.trim(), 'err');
  const bad = await offThread(['-e', 'console.log("half"); process.exit(3)']);
  assert.equal(bad.err.code, 3);
  assert.equal(bad.stdout.trim(), 'half');
  const none = await new Promise((resolve) => runtimes.execFileOffThread(path.join(os.tmpdir(), 'no-such-program-65'), [], {}, (err) => resolve(err), { worker: true }));
  assert.equal(none.code, 'ENOENT');
  const slow = await offThread(['-e', 'setTimeout(() => {}, 30000)'], { timeout: 300 });
  assert.equal(slow.err.killed, true);
  // Nothing goes through a shell: an argument stays one argument.
  const arg = '"a b" & echo $HOME %PATH% ^';
  assert.equal((await offThread(['-p', 'process.argv[1]', arg])).stdout.trim(), arg);
});

test('the first start happens once per file, also for two callers at once, and again after an update', async () => {
  const dir = tmp();
  try {
    const file = path.join(dir, 'cli.exe');
    fs.writeFileSync(file, 'one');
    const seen = [];
    const start = (d) => { seen.push(d); return new Promise((r) => setTimeout(r, 30)); };
    await Promise.all([runtimes.firstStart(file, ['--version'], { start }), runtimes.firstStart(file, ['--version'], { start })]);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].file, file);
    assert.deepEqual(seen[0].args, ['--version']);
    assert.equal(seen[0].startOnly, true);
    const moved = path.join(dir, 'moved.exe');
    fs.renameSync(file, moved);
    await runtimes.firstStart(moved, [], { start });
    assert.equal(seen.length, 1, 'the scanner knows a renamed file');
    fs.writeFileSync(moved, 'version two');
    await runtimes.firstStart(moved, [], { start });
    assert.equal(seen.length, 2, 'an updated file is a new one');
    await runtimes.firstStart(moved, [], { start, now: Date.now() + 31 * 60 * 1000 });
    assert.equal(seen.length, 3, 'checked again now and then');
    // It never throws and never waits for ever.
    await runtimes.firstStart(path.join(dir, 'nothing.exe'), [], { start });
    assert.equal(seen.length, 3);
    fs.writeFileSync(moved, 'version three!');
    await runtimes.firstStart(moved, [], { start: () => Promise.reject(new Error('no worker')) });
    fs.writeFileSync(moved, 'version four!!');
    const t = Date.now();
    await runtimes.firstStart(moved, [], { start: () => new Promise(() => {}), maxMs: 50 });
    assert.ok(Date.now() - t < 5000);
  } finally { gone(dir); }
});

test('a CLI is handed out after its first start; the round for PATH at the start of the app starts nothing', async () => {
  const user = tmp(); const bundled = path.join(user, 'bundled');
  try {
    const order = [];
    const mgr = runtimes.createRuntimes({ userDir: path.join(user, 'ud'), bundledDir: bundled, onEvent: () => {}, firstStart: async (bin, args) => { await new Promise((r) => setTimeout(r, 20)); order.push([bin, args]); } });
    await mgr.hydrateBundled();
    const d = mgr.DESCRIPTORS.find((x) => x.id === 'grok');
    const bin = d.binPath(path.join(bundled, d.id), process.platform);
    fs.mkdirSync(path.dirname(bin), { recursive: true });
    fs.writeFileSync(bin, 'x');
    assert.equal((await mgr.resolve(d.id)).bin, bin);
    assert.equal(order.length, 0, 'the round for PATH');
    assert.equal((await mgr.resolve(d.id)).bin, bin);
    assert.deepEqual(order, [[bin, d.versionArgs]], 'its first start is over when the path is handed out');
  } finally { gone(user); }
});

// ---- 2. Grep where neither rg nor grep is there ----

const grepIn = async (dir, input, { own = null } = {}) => {
  const search = require('../electron/ide/search');
  const { runTool } = require('../electron/tools');
  const before = { rg: search.resolveRipgrep, PATH: process.env.PATH };
  const empty = tmp();
  search.resolveRipgrep = () => own;
  process.env.PATH = empty;
  try {
    const r = await runTool('Grep', { path: dir, ...input }, { cwd: dir, permissionMode: 'bypassPermissions', interactive: false, nonInteractive: true, emit() {} });
    return String(r && r.content).split(dir + path.sep).join('').split(path.sep).join('/').replace(/\r/g, '');
  } finally { search.resolveRipgrep = before.rg; process.env.PATH = before.PATH; gone(empty); }
};
const lines = (s) => s.split('\n').filter(Boolean).sort();

test('Grep without rg and grep searches by itself; a missing program never reads as "(no matches)"', async () => {
  const dir = fs.realpathSync(tmp('fix65vm ü-'));
  const put = (f, t) => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, t); };
  try {
    put('.git/HEAD', 'ref: x needle\n');
    put('.gitignore', 'ignored/\n*.log\n!keep.log\n');
    put('ignored/a.txt', 'needle\n');
    put('x.log', 'needle\n');
    put('keep.log', 'needle kept\n');
    put('node_modules/m/i.js', 'needle in a module\n');
    put('.hidden/h.txt', 'needle\n');
    put('src/one.js', 'first\r\nneedle one\r\nlast\r\n');
    put('src/zwei ü.ts', 'const grüße = "needle €";\nNeedle\n');
    put('utf16.txt', Buffer.concat([Buffer.from([255, 254]), Buffer.from('needle in utf16 ü\r\n', 'utf16le')]));
    put('bin.dat', Buffer.concat([Buffer.from('needle\0\0'), Buffer.alloc(50)]));
    const found = ['keep.log:1:needle kept', 'src/one.js:2:needle one', 'src/zwei ü.ts:1:const grüße = "needle €";', 'utf16.txt:1:needle in utf16 ü'];
    assert.deepEqual(lines(await grepIn(dir, { pattern: 'needle', output_mode: 'content' })), found);
    assert.deepEqual(lines(await grepIn(dir, { pattern: 'needle', output_mode: 'files_with_matches' })), ['keep.log', 'src/one.js', 'src/zwei ü.ts', 'utf16.txt']);
    assert.deepEqual(lines(await grepIn(dir, { pattern: 'needle', output_mode: 'count', '-i': true })), ['keep.log:1', 'src/one.js:1', 'src/zwei ü.ts:2', 'utf16.txt:1']);
    assert.deepEqual(lines(await grepIn(dir, { pattern: 'needle', output_mode: 'content', glob: '*.ts' })), [found[2]]);
    assert.deepEqual(lines(await grepIn(dir, { pattern: 'needle', output_mode: 'content', type: 'js' })), [found[1]]);
    assert.equal(await grepIn(dir, { pattern: 'not in any file' }), '(no matches)');
    assert.match(await grepIn(dir, { pattern: 'a(' }), /^Error: regex parse error/);
    assert.match(await grepIn(path.join(dir, 'src', 'one.js'), { pattern: 'needle', output_mode: 'content' }), /2:needle one/);
  } finally { gone(dir); }
});

test('Grep: rg missing on PATH, the copy that comes with Akron is used, and the failed first try is no error', async (t) => {
  const own = require('../electron/ide/search').resolveRipgrep();
  if (!own) { t.skip('this package has no ripgrep for this platform'); return; }
  const dir = fs.realpathSync(tmp());
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'needle\n');
    assert.deepEqual(lines(await grepIn(dir, { pattern: 'needle', output_mode: 'content' }, { own })), ['a.txt:1:needle']);
  } finally { gone(dir); }
});

test('Akron\'s own search stops at its time limit and when it is cancelled', async () => {
  const { searchWithoutRipgrep } = require('../electron/tools/file-search');
  const dir = tmp();
  try {
    fs.writeFileSync(path.join(dir, 'a.txt'), 'a'.repeat(60) + '!\n');
    const spec = { pattern: '^(a+)+$', target: dir, cwd: dir, mode: 'content' }; // a pattern that takes years on this line
    const t = Date.now();
    assert.match((await searchWithoutRipgrep(spec, { timeoutMs: 400 })).error, /timed out/i);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 200);
    assert.match((await searchWithoutRipgrep(spec, { signal: ac.signal, timeoutMs: 60000 })).error, /cancelled/i);
    assert.ok(Date.now() - t < 15000);
  } finally { gone(dir); }
});

// ---- 3. a project folder outside the user folder, sandbox on ----

const denied = () => Object.assign(new Error('Command failed: icacls'), { status: 5 });
const withUser = (fn) => {
  const before = { USERNAME: process.env.USERNAME, USERDOMAIN: process.env.USERDOMAIN };
  Object.assign(process.env, { USERNAME: 'someone', USERDOMAIN: 'PC' });
  try { return fn(); } finally { for (const [k, v] of Object.entries(before)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
};

test('the user\'s own folder outside the user folder: one right for this account, then the label', () => withUser(() => {
  const dir = tmp(); const calls = []; const later = [];
  try {
    let open = false;
    const exec = (_f, a) => { calls.push(a.slice(1)); if (a[1] === '/grant') open = true; else if (!open) throw denied(); };
    const execAsync = (_f, a, _o, done) => { later.push(a.slice(1)); done(null); return null; };
    assert.equal(ws.labelWorkspace(dir, { exec, execAsync }), true);
    assert.deepEqual(calls, [['/setintegritylevel', '(OI)(CI)L'], ['/grant', 'PC\\someone:(WO)'], ['/setintegritylevel', '(OI)(CI)L']]);
    assert.deepEqual(later.map((a) => a[0]), ['/grant', '/setintegritylevel'], 'the files in it: first the right, then the label');
    assert.ok(later[1].includes('/T') && later[1].includes('/L'));
    assert.ok(!JSON.stringify([calls, later]).includes(')F'), 'never full control');
  } finally { gone(dir); }
}));

test('a folder Windows does not open stays as it is, and the user reads why and what to do', () => withUser(() => {
  const dir = tmp(); let n = 0;
  try {
    const refuse = { exec: () => { n++; throw denied(); }, execAsync: () => { throw new Error('nothing more is tried'); } };
    const w = () => ws.wrap('dir', { cwd: dir, helper: 'C:/x/h.exe', exists: () => true, ...refuse });
    const first = w();
    assert.equal(first.sandboxed, true, 'the command stays in the sandbox');
    assert.equal(first.file, 'C:/x/h.exe');
    assert.match(first.note, /cannot change files in this folder while the sandbox is on, because it belongs to another account.*move the project into your user folder/);
    assert.equal(n, 2, 'the label, the one right');
    assert.match(w().note, /belongs to another account/);
    assert.equal(n, 2, 'not asked again for every command');
    // Another failure than "access denied" gets no right at all.
    const share = tmp(); const calls = [];
    try {
      assert.equal(ws.labelWorkspace(share, { exec: (_f, a) => { calls.push(a[1]); throw Object.assign(new Error('x'), { status: 50 }); } }), false);
      assert.deepEqual(calls, ['/setintegritylevel']);
      assert.match(ws.notWritableNote(share), /Windows error 50.*network drive.*folder on this PC/);
    } finally { gone(share); }
    assert.match(ws.notWritableNote(path.parse(process.cwd()).root), /whole drive.*project folder of its own/);
  } finally { gone(dir); }
}));

// ---- 4. exit codes and error text of commands ----

const scriptOf = (line) => Buffer.from(/FromBase64String\('([^']+)'\)/.exec(line)[1], 'base64').toString('utf16le');

test('every way to run a command ends with the line that passes the exit code on', () => {
  const cmd = 'npm test 2>&1';
  const off = require('../electron/sandbox').wrapShell(cmd, { _platform: 'win32' });
  const full = require('../electron/os-sandbox').wrapWithProfile(cmd, { platform: 'win32', profile: 'full-access', cwd: os.tmpdir() });
  for (const text of [off.args.at(-1), full.args.at(-1), scriptOf(ws.encodedPowerShell(cmd))]) assert.ok(text.endsWith(cmd + ws.PS_END), text);
  assert.ok(ws.PS_END.startsWith('\n;'), 'after a comment, a here-string or a backtick at the end of the command');
  assert.ok(!/ErrorActionPreference/.test(ws.PS_END));
});

test('in the sandbox no -EncodedCommand: with it PowerShell writes errors as XML', () => {
  const dir = tmp();
  try {
    const short = ws.encodedPowerShell('Get-Item "a b"', { tmpDir: dir });
    assert.ok(!/-EncodedCommand/.test(short));
    assert.equal((short.match(/"/g) || []).length, 2, 'nothing of the command is on the command line as text');
    const long = ws.encodedPowerShell('Write-Output ' + 'x'.repeat(20000), { tmpDir: dir });
    assert.ok(long.length < ws.MAX_INLINE_COMMAND && !/-EncodedCommand/.test(long));
    const [file] = fs.readdirSync(dir);
    assert.ok(fs.readFileSync(path.join(dir, file), 'utf8').endsWith(ws.PS_END));
  } finally { gone(dir); }
});

test('Windows: the real exit codes and the real text, sandbox off and on', { skip: !WIN && 'needs Windows PowerShell' }, () => {
  const dir = tmp('fix65vm ü-');
  try {
    fs.writeFileSync(path.join(dir, 'p.js'), 'console.error("to stderr"); console.log("ü €"); process.exit(Number(process.argv[2] || 0));');
    const node = `& '${process.execPath}' p.js`;
    const long = `# ${'x'.repeat(12000)}\n`;
    const want = [[`${node} 3`, 3], [`${node} 3 2>&1`, 3], [`${node} 2>&1`, 0], [`${long}${node} 3`, 3], [`${long}${node}`, 0], ['Get-Item nothing', 1], ['Get-Item nothing; "ok"', 0], ['exit 7', 7], ['throw "x"', 1], ['"x" # done', 0], ['$a = @"\nü\n"@\n$a', 0]];
    ws.ensureHelper();
    const ways = [(c) => require('../electron/sandbox').wrapShell(c, { cwd: dir }), (c) => require('../electron/os-sandbox').wrapWithProfile(c, { cwd: dir })];
    for (const way of ways) for (const [cmd, code] of want) {
      const w = way(cmd);
      const r = spawnSync(w.file, w.args, { cwd: dir, env: { ...process.env, ...(w.env || {}) }, encoding: 'utf8', windowsHide: true });
      assert.equal(r.status, code, `${w.sandboxed ? 'on' : 'off'}: ${cmd.slice(-60)}\n${r.stdout}${r.stderr}`);
      assert.ok(!/CLIXML/.test(r.stdout + r.stderr), cmd.slice(-60));
      if (cmd.endsWith('p.js')) assert.match(r.stdout, /ü €/);
    }
  } finally { gone(dir); }
});

// The first start on Windows 11 stood still for 5.2 s; 2.2 s of that built, signed and copied the Browser Bot's folder on the main thread.
const besideWork = async (fn) => { let last = Date.now(); let longest = 0; const t = setInterval(() => { const n = Date.now(); longest = Math.max(longest, n - last); last = n; }, 5); try { const value = await fn(); return { value, longest }; } finally { clearInterval(t); } };

test('the Browser Bot folder is built beside the main thread, with the same answer and the same files', async () => {
  const installer = require('../electron/browser-ext-installer'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beside-'));
  try {
    const keyPath = path.join(dir, 'key.pem'); const a = path.join(dir, 'a'); const b = path.join(dir, 'b');
    const { value } = await besideWork(() => installer.syncStandaloneExtensionBeside({ targetDir: a, keyPath }, { worker: true }));
    const direct = installer.syncStandaloneExtension({ targetDir: b, keyPath });
    assert.equal(value.ok, true); assert.equal(value.extensionId, direct.extensionId, 'one key'); assert.equal(value.version, direct.version); assert.equal(value.extensionDir, a);
    const names = (d) => fs.readdirSync(d, { recursive: true }).map(String).sort(); assert.deepEqual(names(a), names(b)); assert.ok(names(a).includes('akron-browser-bot.crx'));
    assert.equal(installer.verifyCrx3Package(path.join(a, 'akron-browser-bot.crx')).ok, true);
    // Two at once (the bridge's key and the installer both ask at the start): one after the other, both right.
    const c = path.join(dir, 'c'); const two = await Promise.all([1, 2].map(() => installer.syncStandaloneExtensionBeside({ targetDir: c, keyPath }, { worker: true }))); assert.deepEqual(two[0], two[1]); assert.deepEqual(names(c), names(b));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('beside: the main thread goes on meanwhile, an error arrives as one, and without a worker it is done here', async () => {
  const { beside } = require('../electron/beside'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beside-'));
  try {
    const mod = path.join(dir, 'mod.js');
    fs.writeFileSync(mod, `exports.slow = (ms, x) => { const t = Date.now(); while (Date.now() - t < ms); return { x, main: require('worker_threads').isMainThread }; };
      exports.bad = () => { throw Object.assign(new Error('no room'), { code: 'ENOSPC' }); }; exports.only = () => ({ main: require('worker_threads').isMainThread });`);
    const r = await besideWork(() => beside(mod, 'slow', [600, 7], { worker: true })); assert.deepEqual(r.value, { x: 7, main: false }); assert.ok(r.longest < 400, `the main thread stood still for ${r.longest} ms`);
    await assert.rejects(beside(mod, 'bad', [], { worker: true }), (e) => e.message === 'no room' && e.code === 'ENOSPC');
    assert.deepEqual(await beside(mod, 'only', [], { worker: true }), { main: false }, 'an error does not hold up the next one'); assert.deepEqual(await beside(mod, 'only', [], { worker: false }), { main: true });
    assert.deepEqual(await beside(mod, 'slow', [1, () => 1], { worker: true }).then((v) => v.main), true, 'what cannot be handed to a worker is done here');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the shipped IDE extensions are put in place beside the main thread, and who asks for them waits', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'beside-')); const saved = process.env.AUTOBOT_HOME; process.env.AUTOBOT_HOME = home;
  try {
    const ide = require('../electron/ide-extensions'); const handlers = new Map(); const resourcesDir = path.join(__dirname, '..', 'resources', 'ide-extensions'); const ipcMain = { handle: (n, f) => handlers.set(n, f) };
    const shipped = fs.readdirSync(resourcesDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); const t = Date.now(); ide.register(ipcMain, { resourcesDir, worker: true }); assert.equal(fs.existsSync(path.join(home, 'ide-extensions', 'registry.json')), false, `not on this thread (${Date.now() - t} ms)`);
    const got = await handlers.get('ideext:load')({}, {}); assert.equal(got.ok, true); assert.ok(got.themes.length > 0, 'the first question has its answer'); assert.deepEqual((ide.readReg().__seeded || []).sort(), shipped.sort());
    let asked = false; const before = fs.statSync(path.join(home, 'ide-extensions', 'registry.json')).mtimeMs; ide.register({ handle: () => { asked = true; } }, { resourcesDir, worker: true }); await new Promise((r) => setTimeout(r, 150)); assert.ok(asked); assert.equal(fs.statSync(path.join(home, 'ide-extensions', 'registry.json')).mtimeMs, before, 'the second start has nothing to do');
  } finally { if (saved === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = saved; fs.rmSync(home, { recursive: true, force: true }); }
});

test('no AI program is started from the main thread for a short question', () => {
  for (const [f, from, to] of [['plan-usage-more.js', 'function runCli(', '\n}'], ['plan-usage.js', 'function runAgyUsage(', '\n}'], ['provider-oauth.js', 'function execCli(', '\n}'], ['tool-bridge.js', 'function ensureRegistered(', '\n}'], ['tool-bridge.js', 'async function unregisterCodex(', '\n}']]) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8'); const i = src.indexOf(from); assert.ok(i > 0, `${f} ${from}`); const part = src.slice(i, src.indexOf(to, i)); assert.match(part, /execFileOffThread/, `${f} ${from}`); assert.doesNotMatch(part, /child_process/, `${f} ${from}`);
  }
});

test('Windows: ffmpeg on PATH is found without starting a program; the REA status does not ask Node on the main thread', async () => {
  const media = require('../electron/media-gen'); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'beside-')); const name = `tool-${process.pid}.exe`;
  try {
    const a = path.join(dir, 'a'); const b = path.join(dir, 'b c'); fs.mkdirSync(path.join(a, name), { recursive: true }); fs.mkdirSync(b); fs.writeFileSync(path.join(b, name), 'x');
    assert.equal(media.resolveBinary('__none__', [name], { platform: 'win32', path: `;${a};"${b}";relative`, fresh: true }), path.join(b, name), 'a folder of that name is not it, quotes are taken off');
    assert.equal(media.resolveBinary('__none__', [name], { platform: 'win32', path: a, fresh: true }), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', 'electron', f), 'utf8'); const ipc = src('ipc/ipc-features.js'); const i = ipc.indexOf("ipcMain.handle('autobot:reaStatus'"); assert.match(ipc.slice(i, i + 200), /await rea\.resolveNodeRuntimeAsync\(\)/);
  const r = src('rea.js'); const k = r.indexOf('function probeNodeBinaryAsync'); assert.match(r.slice(k, k + 500), /execFileOffThread/);
  const hit = await require('../electron/rea').resolveNodeRuntimeAsync({ force: true }); assert.ok(hit === null || hit.version, 'the search still answers');
});
