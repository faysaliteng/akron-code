require('./helpers/seal-home');
// Persistent terminal sessions (electron/ide/pty-host.js + pty-host-client.js): a detached host
// keeps shells alive when the app's connection goes away, a new connection reattaches with the
// scrollback, detached sessions past their time to live are ended, and shutdown leaves no process.
// Runs a real host under this Node with plain /bin/sh shells (no pty needed) in a temp folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');

const host = require('../electron/ide/pty-host');
const { createClient, readHostInfo } = require('../electron/ide/pty-host-client');

const posix = process.platform !== 'win32';
const SH = posix ? '/bin/sh' : (process.env.COMSPEC || 'cmd.exe');
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (_) { return false; } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 4000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(40); } return false; }
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ptyhost-'));

test('socket path: Unix socket in the state folder, temp fallback for long paths, named pipe on Windows', () => {
  assert.equal(host.socketPathFor('/a/b', 'darwin'), path.join('/a/b', 'host.sock'));
  const long = '/x'.repeat(80);
  assert.match(host.socketPathFor(long, 'linux'), /akron-pty-[0-9a-f]{12}\.sock$/);
  assert.match(host.socketPathFor('C:\\Users\\me\\.autobot\\pty-host', 'win32'), /^\\\\\.\\pipe\\akron-pty-[0-9a-f]{12}$/);
  assert.deepEqual(host.parseArgv(['--dir', '/d', '--ttl-ms', '5', '--idle-exit-ms', '9']), { dir: '/d', ttlMs: 5, idleExitMs: 9 });
});

test('detached host: create, disconnect (shell keeps running), reattach with scrollback, kill, shutdown', { skip: !posix && 'POSIX shell test' }, async () => {
  const dir = tmpDir();
  const hc = createClient({ dir, nodeBin: process.execPath });
  let out = '';
  const r = await hc.create({ shellBin: SH, shellArgs: [], cwd: dir, env: { PATH: process.env.PATH, HOME: dir }, cols: 80, rows: 24, meta: { scope: 'ide', cwd: dir, title: 'build' } }, { onData: (_id, d) => { out += d; } });
  const info = readHostInfo(dir);
  assert.ok(info && info.pid && info.token, 'host.json written');
  assert.equal(fs.statSync(path.join(dir, 'host.json')).mode & 0o077, 0, 'host.json is private');
  const hostPid = info.pid;
  try {
    assert.ok(r.id && r.pid && alive(r.pid));
    hc.write(r.id, 'echo first-$((20+22))\n');
    assert.ok(await until(() => out.includes('first-42')), 'live output');

    // The app quits with "keep terminals" on: the connection closes, the shell stays.
    hc.disconnect();
    await sleep(150);
    assert.ok(alive(r.pid), 'shell still running after the app left');

    // Next start: a new client lists the detached session and reattaches.
    const hc2 = createClient({ dir, nodeBin: process.execPath });
    const list = await hc2.list();
    const s = list.find((x) => x.id === r.id);
    assert.ok(s && !s.attached && s.meta.title === 'build' && s.lastDetachAt > 0);
    let out2 = '';
    const att = await hc2.attach(r.id, { onData: (_id, d) => { out2 += d; } });
    assert.match(att.buffer, /first-42/, 'scrollback replayed');
    hc2.write(r.id, 'echo second-$((1+1))\n');
    assert.ok(await until(() => out2.includes('second-2')), 'live again after reattach');
    await hc2.setMeta(r.id, { color: '#f59e0b' });
    assert.equal((await hc2.list()).find((x) => x.id === r.id).meta.color, '#f59e0b');

    // An exit of the shell reaches the attached client.
    let exited = null;
    const r2 = await hc2.create({ shellBin: SH, shellArgs: [], cwd: dir, env: { PATH: process.env.PATH }, meta: {} }, { onExit: (_id, code) => { exited = code; } });
    hc2.write(r2.id, 'exit 3\n');
    assert.ok(await until(() => exited === 3), 'exit code passed on');

    await hc2.kill(r.id);
    assert.ok(await until(() => !alive(r.pid)), 'kill ends the shell');
    assert.equal((await hc2.list()).length, 0);

    assert.equal(await hc2.shutdown(), true);
    assert.ok(await until(() => !alive(hostPid)), 'host process gone after shutdown');
    assert.equal(readHostInfo(dir), null, 'host.json removed');
  } finally {
    try { process.kill(hostPid, 'SIGKILL'); } catch (_) {}
  }
});

test('wrong token is refused; a running host is reused, not doubled', { skip: !posix && 'POSIX shell test' }, async () => {
  const dir = tmpDir();
  const hc = createClient({ dir, nodeBin: process.execPath });
  await hc.connect();
  const info = readHostInfo(dir);
  try {
    const refused = await new Promise((resolve) => {
      const sock = net.connect(info.socket, () => sock.write(JSON.stringify({ type: 'hello', token: 'x'.repeat(info.token.length), rid: 1 }) + '\n'));
      let buf = '';
      sock.setEncoding('utf8');
      sock.on('data', (d) => { buf += d; });
      sock.on('close', () => resolve(buf));
    });
    assert.match(refused, /unauthorized/);
    const hc2 = createClient({ dir, nodeBin: process.execPath, spawnImpl: () => { throw new Error('must not start a second host'); } });
    await hc2.connect();
    assert.equal(hc2.hostPid(), info.pid);
    hc2.disconnect();
  } finally {
    await hc.shutdown();
    try { process.kill(info.pid, 'SIGKILL'); } catch (_) {}
  }
});

test('orphans: a detached session past its time to live is ended, then the idle host exits', { skip: !posix && 'POSIX shell test' }, async () => {
  const dir = tmpDir();
  const exits = [];
  const h = host.startHost({ dir, ttlMs: 50, sweepMs: 80, idleExitMs: 100, exit: (c) => exits.push(c) });
  await until(() => readHostInfo(dir));
  const hc = createClient({ dir, nodeBin: process.execPath, spawnImpl: () => { throw new Error('in-process host'); } });
  try {
    const r = await hc.create({ shellBin: SH, shellArgs: [], cwd: dir, env: { PATH: process.env.PATH }, meta: {} }, {});
    assert.ok(alive(r.pid));
    hc.disconnect();
    assert.ok(await until(() => !alive(r.pid), 3000), 'orphan ended after its time to live');
    assert.ok(await until(() => exits.length > 0, 3000), 'host left once empty and idle');
    assert.equal(h.sessions.size, 0);
  } finally {
    h.stop(0);
  }
});

test('killDetached ends only the sessions nobody shows (persistence turned off)', { skip: !posix && 'POSIX shell test' }, async () => {
  const dir = tmpDir();
  const h = host.startHost({ dir, exit: () => {} });
  await until(() => readHostInfo(dir));
  const a = createClient({ dir, spawnImpl: () => { throw new Error('in-process host'); } });
  const r1 = await a.create({ shellBin: SH, shellArgs: [], cwd: dir, env: { PATH: process.env.PATH }, meta: {} }, {});
  const r2 = await a.create({ shellBin: SH, shellArgs: [], cwd: dir, env: { PATH: process.env.PATH }, meta: {} }, {});
  await a.detach(r1.id);
  const b = createClient({ dir, spawnImpl: () => { throw new Error('in-process host'); } });
  assert.equal(await b.killDetached(), 1);
  assert.ok(await until(() => !alive(r1.pid)));
  assert.ok(alive(r2.pid), 'the attached one keeps running');
  h.stop(0);
  assert.ok(await until(() => !alive(r2.pid)), 'stop ends everything');
  a.disconnect(); b.disconnect();
});

test('pty.js: persistence off by default (tests, CLI); a released persistent tab detaches, an ordinary one ends', async () => {
  const pty = require('../electron/ide/pty');
  assert.equal(pty.persistenceEnabled(), false, 'off until ipc.js turns it on from the setting');
  const calls = [];
  const fake = {
    create: async (opts, h) => { calls.push(['create', opts.meta]); return { id: 'ph-1', pid: 4242, backend: 'python-pty', shell: 'zsh', meta: opts.meta }; },
    write: (id, d) => calls.push(['write', id, d]),
    resize: () => {},
    kill: async (id) => { calls.push(['kill', id]); },
    detach: async (id) => { calls.push(['detach', id]); },
    setMeta: async (id, m) => { calls.push(['setMeta', id, m]); },
    list: async () => [{ id: 'ph-9', attached: false, meta: { scope: 'ide', cwd: '/w', order: 0 }, createdAt: 1 }, { id: 'ph-8', attached: false, meta: { scope: 'agent', cwd: '/w' }, createdAt: 1 }],
    attach: async (id) => ({ id, pid: 77, shell: 'zsh', backend: 'python-pty', cwd: '/w', meta: { title: 'server', color: '#10b981' }, buffer: 'old output' }),
    disconnect: () => calls.push(['disconnect']),
    shutdown: async () => { calls.push(['shutdown']); return true; },
  };
  let on = true;
  pty.configurePersistence({ enabled: () => on, client: fake });
  try {
    const r = await pty.createPtyAsync({ cwd: os.tmpdir(), persist: true, meta: { scope: 'ide' } }, {});
    assert.equal(r.persistent, true);
    assert.equal(r.id, 'ph-1');
    assert.equal(calls[0][1].scope, 'ide');
    assert.equal(calls[0][1].cwd, os.tmpdir(), 'the workspace is remembered for the reattach');
    assert.deepEqual(pty.listPtys().find((s) => s.id === 'ph-1'), { id: 'ph-1', backend: 'persistent:python-pty', cwd: os.tmpdir(), shell: 'zsh', pid: 4242, persistent: true });
    pty.writePty('ph-1', 'ls\r');
    assert.deepEqual(calls[1], ['write', 'ph-1', 'ls\r']);
    assert.deepEqual(pty.setPtyMeta('ph-1', { color: '#ef4444' }), { ok: true });
    pty.releasePty('ph-1');
    assert.deepEqual(calls.filter((c) => c[0] === 'detach'), [['detach', 'ph-1']]);

    const restored = await pty.restorePersistent({ cwd: '/w', scope: 'ide' }, () => ({}));
    assert.deepEqual(restored.map((s) => [s.id, s.title, s.color, s.buffer]), [['ph-9', 'server', '#10b981', 'old output']], 'only this panel\'s, this workspace\'s detached sessions');

    // Quit with the setting on: detach (disconnect); off: kill everything via the host.
    await pty.shutdown();
    assert.ok(calls.some((c) => c[0] === 'disconnect'));
    on = false;
    await pty.createPtyAsync({ cwd: os.tmpdir(), persist: true, localOnly: true, forcePipe: true }, {}).then((x) => pty.killPty(x.id));
    await pty.shutdown();
    assert.ok(calls.some((c) => c[0] === 'shutdown'), 'setting off: the host is shut down at quit');
  } finally {
    pty.configurePersistence({ enabled: () => false, client: null });
  }
});

test('wiring: IPC, preload and the IDE panel use persistent terminals; host files are unpacked from the asar', () => {
  const root = path.join(__dirname, '..');
  const ipc = fs.readFileSync(path.join(root, 'electron', 'ide', 'ipc.js'), 'utf8');
  for (const ch of ['ide:ptyRestore', 'ide:ptySetMeta', 'ide:ptyRelease', 'ide:ptyPersistConfig']) assert.ok(ipc.includes(`'${ch}'`), ch);
  assert.match(ipc, /ptyMod\.releasePty\(pid\)/, 'a closed window detaches its persistent terminals');
  const preload = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8');
  for (const m of ['idePtyRestore', 'idePtySetMeta', 'idePtyRelease', 'idePtyPersistConfig']) assert.ok(preload.includes(m + ':'), m);
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  for (const f of ['pty-host.js', 'pty-python-helper.js']) assert.ok(pkg.build.asarUnpack.includes(`**/electron/ide/${f}`), f);
  const wb = fs.readFileSync(path.join(root, 'src', 'ide', 'IdeWorkbench.jsx'), 'utf8');
  assert.match(wb, /persistScope="ide"/);
});
