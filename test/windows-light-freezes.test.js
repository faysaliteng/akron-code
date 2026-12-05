'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 70 (b)/(c): main-process work that blocked every window, worst on
// Windows (slow process start, Defender scanning each file). Each piece now runs
// without blocking or is cached; platform and processes are faked by injected
// values. Temp folders only; nothing reads or writes ~/.autobot.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-winfreeze-')));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;
const tmp = (name) => { const d = path.join(base, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };

function repo() {
  const dir = tmp('repo');
  const g = (...a) => execFileSync('git', a, { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
  g('init', '-q'); g('config', 'user.email', 'test@example.com'); g('config', 'user.name', 'Test');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\n');
  g('add', '.'); g('commit', '-q', '-m', 'init');
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\nTWO\n');
  fs.writeFileSync(path.join(dir, 'new.txt'), 'hello\n');
  return dir;
}

test('Review diffs run off the main thread and give the same answer as before', async () => {
  const git = require('../electron/git');
  const dir = repo();
  const r = await git.reviewDiffs(dir);
  assert.deepStrictEqual(r.files, git.gitDiffFiles(dir));
  assert.deepStrictEqual(r.repo, git.gitChangedPaths(dir));
  assert.strictEqual(await git.gitChangedPathsAsync(os.tmpdir()), null, 'not a repository');
  assert.deepStrictEqual(await git.gitDiffFilesAsync(os.tmpdir()), []);
  const ipc = read('electron', 'ipc', 'ipc-features.js');
  assert.match(ipc, /ipcMain\.handle\('autobot:gitDiffFiles', async \(e, cwd\) => \{/);
  assert.doesNotMatch(ipc, /g\.gitDiffFiles\(dir\)/, 'the sync version is no longer on the IPC path');
});

test('overlapping Review requests for one folder share one git run', async () => {
  const git = require('../electron/git');
  const calls = [];
  let release;
  const gate = new Promise((res) => { release = res; });
  const exec = async (args) => {
    calls.push(args[0]);
    await gate;
    if (args[0] === 'rev-parse') return '/repo\n';
    return '';
  };
  const a = git.reviewDiffs('/repo-x', { exec });
  const b = git.reviewDiffs('/repo-x', { exec });
  assert.strictEqual(a, b, 'the same promise');
  release();
  await a;
  assert.strictEqual(calls.filter((c) => c === 'rev-parse').length, 2, 'one rev-parse for diffs, one for changed paths, not four');
});

test('Bash snapshots: the async capture matches the sync one and records a new file', async () => {
  const ck = require('../electron/checkpoints');
  const dir = repo();
  fs.mkdirSync(path.join(dir, 'node_modules', 'x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'skip.js'), 'x');
  const sync = ck.captureWorkspaceState(dir);
  const asyncSnap = await ck.captureWorkspaceStateAsync(dir);
  assert.deepStrictEqual([...asyncSnap.stats.entries()].sort(), [...sync.stats.entries()].sort());
  assert.deepStrictEqual([...asyncSnap.preBytes.keys()].sort(), [...sync.preBytes.keys()].sort());
  assert.ok(![...asyncSnap.stats.keys()].some((k) => k.includes('node_modules')));
  const limited = await ck.listWorkspaceFilesQuickAsync(dir, 1);
  assert.strictEqual(limited.size, 1, 'the file limit holds');

  fs.writeFileSync(path.join(dir, 'made-by-bash.txt'), 'x\n');
  const recs = await ck.snapshotWorkspaceChangesAsync('conv-70', 'turn-70', dir, asyncSnap);
  assert.ok(recs.some((r) => r.path === path.join(dir, 'made-by-bash.txt') && r.existed === false));
  const loop = read('electron', 'agent-loop.js');
  assert.match(loop, /await require\('\.\/checkpoints'\)\.captureWorkspaceStateAsync\(/);
  assert.match(loop, /await ck\.snapshotWorkspaceChangesAsync\(/);
});

test('Doctor: process calls are async; the Windows long-paths check no longer re-runs every check (it called the Doctor\'s own run)', async () => {
  const selfHeal = require('../electron/self-heal');
  const p = selfHeal.runProcess('definitely-not-a-command-akron', []);
  assert.ok(p && typeof p.then === 'function', 'returns a promise');
  assert.strictEqual((await p).ok, false);

  const netstat = '  TCP    127.0.0.1:8766    0.0.0.0:0    LISTENING    4321\r\n';
  const exec = async (file) => ({ ok: true, stdout: file === 'netstat' ? netstat : '"python.exe","4321","Console","1","10,000 K"\r\n' });
  assert.deepStrictEqual(await selfHeal.portOwner(8766, 'win32', exec), { pid: 4321, name: 'python.exe' });
  const ps = async () => ({ ok: true, stdout: JSON.stringify([{ ProcessId: 7, ParentProcessId: 1, CommandLine: 'x' }]) });
  assert.deepStrictEqual(await selfHeal.listProcesses('win32', ps), [{ pid: 7, ppid: 1, command: 'x' }]);

  // Default exec on a faked Windows: `reg` is not on this computer, so the check
  // reports and stops. Before, `deps.exec || run` was the Doctor's run → endless.
  const home = tmp('doc');
  const doc = selfHeal.createDoctor({ home, userData: home, platform: 'win32', deps: {} });
  const started = Date.now();
  let timer;
  const res = await Promise.race([
    doc.run({ ids: ['windows-paths'] }),
    new Promise((_, rej) => { timer = setTimeout(() => rej(new Error('the check did not finish')), 8000); }),
  ]).finally(() => clearTimeout(timer));
  assert.strictEqual(res.results.length, 1);
  assert.strictEqual(res.results[0].id, 'windows-paths');
  assert.ok(Date.now() - started < 8000);
  assert.doesNotMatch(read('electron', 'self-heal.js'), /spawnSync/);
});

test('GPU check at start-up reads the adapter list from a small file, not the registry, after the first start', async () => {
  const gpu = require('../electron/gpu-safe');
  const file = path.join(tmp('gpu'), 'gpu-adapters.json');
  let reads = 0;
  const reg = () => { reads += 1; return ['NVIDIA GeForce RTX 4090']; };
  const first = gpu.cachedWindowsAdapters({ file, now: 1000, read: reg });
  assert.deepStrictEqual(first, { adapters: ['NVIDIA GeForce RTX 4090'], fromCache: false });
  const second = gpu.cachedWindowsAdapters({ file, now: 2000, read: reg });
  assert.deepStrictEqual(second, { adapters: ['NVIDIA GeForce RTX 4090'], fromCache: true });
  assert.strictEqual(reads, 1, 'the registry was asked once');
  gpu.cachedWindowsAdapters({ file, now: 1000 + 8 * 24 * 3600 * 1000, read: reg });
  assert.strictEqual(reads, 2, 'a week-old file is refreshed');
  await gpu.refreshAdapterCache(file, { readAsync: async () => ['Microsoft Basic Display Adapter'], now: () => 5 });
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { at: 5, adapters: ['Microsoft Basic Display Adapter'] });
  assert.deepStrictEqual(gpu.parseAdapters('    DriverDesc    REG_SZ    Intel(R) UHD Graphics\r\n'), ['Intel(R) UHD Graphics']);
});

test('ffmpeg/ffprobe lookup: `where` is time-limited and asked once per session, not on every PATH refresh', () => {
  const media = require('../electron/media-gen');
  const calls = [];
  const fake = (cmd, args, opts) => { calls.push({ cmd, args, timeout: opts.timeout }); throw new Error('not found'); };
  const name = 'akron-no-such-tool-' + Date.now();
  assert.strictEqual(media.resolveBinary('__nonexistent__', [name], { execFileSync: fake }), '');
  assert.strictEqual(media.resolveBinary('__nonexistent__', [name], { execFileSync: fake }), '');
  assert.strictEqual(calls.length, 1, 'the miss is remembered');
  assert.strictEqual(calls[0].timeout, 3000);
});

test('Computer Use status on Windows checks for PowerShell by its file, without starting it', () => {
  const cu = require('../electron/computer-win-linux');
  const seen = [];
  const exists = (p) => { seen.push(p); return true; };
  const st = cu.probeWinLinuxCapabilities('win32', { env: { SystemRoot: 'C:\\Windows' }, exists });
  assert.strictEqual(st.ready, true);
  assert.deepStrictEqual(seen, ['C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe']);
  assert.strictEqual(cu.windowsPowerShellPresent({ env: {}, exists: () => false }), false);
});

test('the plugin badge (every 60 s) reuses the merged catalog instead of rebuilding it', (t) => {
  const registry = require('../electron/mcpregistry');
  const realAll = registry.all;
  t.after(() => { registry.all = realAll; });
  let reg = [{ id: 'reg-x', name: 'Registry X', type: 'connector', category: 'Dev', description: '' }];
  registry.all = () => reg; // no network in tests
  const plugins = require('../electron/plugins');
  const a = plugins.pool();
  assert.strictEqual(plugins.pool(), a, 'same list until the registry changes');
  assert.ok(a.some((e) => e.id === 'reg-x'));
  reg = [...reg, { id: 'reg-y', name: 'Registry Y', type: 'connector', category: 'Dev', description: '' }];
  const c = plugins.pool();
  assert.notStrictEqual(c, a, 'rebuilt when the registry list is replaced');
  assert.ok(c.some((e) => e.id === 'reg-y'));
});

test('the temp folder is scanned for worktrees without blocking (housekeeping froze 1.0-1.5 s after every start)', async () => {
  // Round on the installed 1.7.51 (5 Dec): debug.jsonl showed "slow-timer 1041 ms ipc-self-heal.js:205" a minute
  // after every start (12 starts, 0.8-1.5 s); worktree-limits.list(os.tmpdir()) read 38,305 entries synchronously.
  const wl = require('../electron/worktree-limits');
  const base = tmp('tmpdir');
  const repoDir = path.join(base, 'repo');
  fs.mkdirSync(path.join(repoDir, '.git', 'worktrees', 'akron-swm-1'), { recursive: true });
  fs.mkdirSync(path.join(base, 'akron-swm-1'));
  fs.writeFileSync(path.join(base, 'akron-swm-1', '.git'), `gitdir: ${path.join(repoDir, '.git', 'worktrees', 'akron-swm-1')}\n`);
  fs.mkdirSync(path.join(base, 'akron-spare-2'));
  fs.writeFileSync(path.join(base, 'akron-spare-2', '.git'), `gitdir: ${path.join(repoDir, '.git', 'worktrees', 'gone')}\n`); // orphan
  fs.mkdirSync(path.join(base, 'akron-verify-ui-x')); // not a worktree
  fs.mkdirSync(path.join(base, 'other'));
  for (let i = 0; i < 300; i++) fs.writeFileSync(path.join(base, `junk-${i}.tmp`), '');
  const p = wl.listAsync(base);
  assert.ok(p && typeof p.then === 'function');
  const got = await p;
  const strip = (l) => l.map((x) => ({ ...x, lastUsed: x.lastUsed > 0 })).sort((a, b) => a.name.localeCompare(b.name));
  assert.deepStrictEqual(strip(got), strip(wl.list(base)));
  assert.deepStrictEqual(got.map((x) => [x.name, x.orphan]), [['akron-spare-2', true], ['akron-swm-1', false]]);
  assert.deepStrictEqual(await wl.listAsync(path.join(base, 'missing')), []);
  // reclaim and beforeCreate (both on the main thread) use the async scan, never the synchronous one
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'worktree-limits.js'), 'utf8');
  const body = (name) => src.slice(src.indexOf(`function ${name}(`), src.indexOf('\n}\n', src.indexOf(`function ${name}(`)));
  for (const fn of ['reclaim', 'beforeCreate']) {
    assert.match(body(fn), /listAsync\(baseDir\)/, `${fn} uses listAsync`);
    assert.doesNotMatch(body(fn), /[^c]list\(baseDir\)/, `${fn} never calls the blocking list()`);
  }
});

test('worker-worktree sizes are measured without blocking', async () => {
  const wl = require('../electron/worktree-limits');
  const dir = tmp('wt');
  fs.mkdirSync(path.join(dir, 'a', 'b'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'a', 'b', 'f1'), '12345');
  fs.writeFileSync(path.join(dir, 'f2'), '123');
  const p = wl.sizeOf(dir);
  assert.ok(p && typeof p.then === 'function');
  assert.strictEqual(await p, 8);
  assert.strictEqual(await wl.sizeOf(path.join(dir, 'missing')), 0);
});
