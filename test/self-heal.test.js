'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Akron Doctor (electron/self-heal.js): every check's detect + fix on a
// throw-away Akron home, the startup / turn-error auto passes, and the promise
// that secrets, chats and projects are never touched.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');

const ROOT_TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-doctor-'));
process.env.AUTOBOT_HOME = path.join(ROOT_TMP, 'default-home');
fs.mkdirSync(process.env.AUTOBOT_HOME, { recursive: true });

const selfHeal = require('../electron/self-heal');
const { createDoctor, classifyEnvError } = selfHeal;
const { createRuntimes, DESCRIPTORS } = require('../electron/runtimes');

let seq = 0;
function freshHome() {
  const home = path.join(ROOT_TMP, 'home-' + (seq += 1));
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
}
// The doctor ignores a file written in the last 5 s (it may be mid-save), so
// tests run it with a clock one minute ahead.
const later = () => Date.now() + 60000;
function doctorFor(home, deps = {}, platform) {
  return createDoctor({ home, userData: home, platform, deps: { now: later, ...deps } });
}
const byId = (res, id) => res.results.find((r) => r.id === id);
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
function backupsOf(doc) {
  const out = [];
  try {
    for (const run of fs.readdirSync(doc.paths.backupsDir)) {
      for (const f of fs.readdirSync(path.join(doc.paths.backupsDir, run))) out.push(path.join(doc.paths.backupsDir, run, f));
    }
  } catch (_) {}
  return out;
}

test.after(() => { try { fs.rmSync(ROOT_TMP, { recursive: true, force: true }); } catch (_) {} });

test('uses AUTOBOT_HOME by default and offers checks for every OS', () => {
  const d = createDoctor({});
  assert.strictEqual(d.paths.home, path.resolve(process.env.AUTOBOT_HOME));
  const ids = (p) => createDoctor({ home: freshHome(), platform: p }).list().map((c) => c.id);
  const common = ['data-dir', 'state-files', 'stale-locks', 'runtimes', 'ports', 'mcp', 'browser-extension', 'orphan-processes', 'chat-archive', 'system-tools', 'disk-space', 'chat-storage'];
  for (const p of ['darwin', 'win32', 'linux']) for (const id of common) assert.ok(ids(p).includes(id), p + ' has ' + id);
  assert.ok(ids('darwin').includes('mac-permissions') && !ids('linux').includes('mac-permissions'));
  assert.ok(ids('linux').includes('linux-fuse') && !ids('win32').includes('linux-fuse'));
  assert.ok(ids('win32').includes('windows-paths') && !ids('darwin').includes('windows-paths'));
  for (const c of createDoctor({ home: freshHome() }).checks) {
    assert.strictEqual(typeof c.check, 'function');
    assert.strictEqual(typeof c.fix, 'function');
    assert.strictEqual(typeof c.auto, 'boolean');
    assert.ok(Array.isArray(c.os) && c.os.length);
  }
});

test('data-dir: a world-readable data folder is made private', { skip: process.platform === 'win32' }, async () => {
  const home = freshHome();
  fs.chmodSync(home, 0o755);
  const doc = doctorFor(home);
  assert.strictEqual(byId(await doc.run({ ids: ['data-dir'] }), 'data-dir').status, 'fail');
  const fixed = byId(await doc.run({ ids: ['data-dir'], fix: 'data-dir' }), 'data-dir');
  assert.strictEqual(fixed.status, 'ok');
  assert.strictEqual(fixed.fixed, true);
  assert.strictEqual(fs.statSync(home).mode & 0o077, 0);
});

test('state-files: corrupt JSON is backed up, then restored from the last good copy or reset to defaults', async () => {
  const home = freshHome();
  const features = path.join(home, 'features.json');
  const plugins = path.join(home, 'plugins.json');
  const registry = path.join(home, 'ide-extensions', 'registry.json');
  fs.mkdirSync(path.dirname(registry), { recursive: true });
  const goodFeatures = JSON.stringify({ computerUse: false, chromePort: 9333 });
  fs.writeFileSync(features, goodFeatures);
  fs.writeFileSync(registry, JSON.stringify({ extensions: [{ id: 'a.b' }] }));
  const doc = doctorFor(home);

  // A clean pass records the last good copies.
  assert.strictEqual(byId(await doc.run({ ids: ['state-files'] }), 'state-files').status, 'ok');

  fs.writeFileSync(features, '{"computerUse": fal');      // torn write
  fs.writeFileSync(plugins, 'not json at all');           // never had a good copy
  fs.writeFileSync(registry, '');                         // empty file
  const found = byId(await doc.run({ ids: ['state-files'] }), 'state-files');
  assert.strictEqual(found.status, 'fail');
  assert.match(found.detail, /features\.json/);
  assert.match(found.detail, /plugins\.json/);
  assert.match(found.detail, /registry\.json/);

  const fixed = byId(await doc.run({ ids: ['state-files'], fix: 'state-files' }), 'state-files');
  assert.strictEqual(fixed.status, 'ok');
  assert.strictEqual(fixed.fixed, true);
  assert.strictEqual(fs.readFileSync(features, 'utf8'), goodFeatures, 'restored from last good copy');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(registry, 'utf8')), { extensions: [{ id: 'a.b' }] });
  assert.strictEqual(fs.existsSync(plugins), false, 'no good copy: removed so the app falls back to defaults');
  const backups = backupsOf(doc);
  const kept = backups.find((f) => path.basename(f) === 'features.json');
  assert.ok(kept, 'damaged file was copied aside first');
  assert.strictEqual(fs.readFileSync(kept, 'utf8'), '{"computerUse": fal');
  assert.ok(backups.some((f) => path.basename(f) === 'plugins.json'));

  // Idempotent: a second fix changes nothing.
  const again = byId(await doc.run({ ids: ['state-files'], fix: 'state-files' }), 'state-files');
  assert.strictEqual(again.status, 'ok');
  assert.strictEqual(again.fixTried, undefined);
});

test('state-files: a file written a moment ago is left alone (it may be mid-save)', async () => {
  const home = freshHome();
  fs.writeFileSync(path.join(home, 'features.json'), '{"half":');
  const doc = createDoctor({ home, userData: home }); // real clock
  const r = byId(await doc.run({ ids: ['state-files'], fix: 'state-files' }), 'state-files');
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(fs.readFileSync(path.join(home, 'features.json'), 'utf8'), '{"half":');
});

test('state-files: unreadable secrets / sign-in / memory files are reported and never modified', async () => {
  const home = freshHome();
  const files = { 'secrets.json': 'ENCRYPTED-BLOB-NOT-JSON', 'provider-oauth.json': '{"broken', 'memory.json': '{{{', 'github.json': 'x' };
  for (const [n, body] of Object.entries(files)) fs.writeFileSync(path.join(home, n), body);
  const doc = doctorFor(home);
  const r = byId(await doc.run({ ids: ['state-files'], fix: 'all' }), 'state-files');
  assert.notStrictEqual(r.status, 'ok');
  assert.strictEqual(r.manual, true);
  assert.match(r.detail, /leaves it untouched/);
  for (const [n, body] of Object.entries(files)) assert.strictEqual(fs.readFileSync(path.join(home, n), 'utf8'), body, n + ' untouched');
  assert.deepStrictEqual(backupsOf(doc), [], 'nothing was copied or moved');
  assert.strictEqual(fs.existsSync(doc.paths.lastGoodDir), false, 'protected files are never snapshotted');
});

test('chat-archive: torn lines are dropped only on request, every readable message is kept', async () => {
  const home = freshHome();
  const dir = path.join(home, 'chat-archive');
  fs.mkdirSync(dir);
  const good = [{ id: 'm1', content: 'hello' }, { id: 'm2', content: 'world' }];
  const original = JSON.stringify(good[0]) + '\n{"id":"torn","conte\n' + JSON.stringify(good[1]) + '\n';
  fs.writeFileSync(path.join(dir, 'conv1.jsonl'), original);
  const doc = doctorFor(home);

  const auto = await doc.autoRun({ force: true });
  assert.ok(!auto.results.some((r) => r.id === 'chat-archive'), 'never part of the automatic pass');
  assert.strictEqual(fs.readFileSync(path.join(dir, 'conv1.jsonl'), 'utf8'), original);

  const found = byId(await doc.run({ ids: ['chat-archive'] }), 'chat-archive');
  assert.strictEqual(found.status, 'warn');
  const fixed = byId(await doc.run({ ids: ['chat-archive'], fix: 'chat-archive' }), 'chat-archive');
  assert.strictEqual(fixed.status, 'ok');
  const { load } = require('../electron/chat-archive');
  assert.deepStrictEqual(load(dir, 'conv1'), good);
  const kept = backupsOf(doc).find((f) => f.endsWith('conv1.jsonl'));
  assert.strictEqual(fs.readFileSync(kept, 'utf8'), original, 'byte-exact original kept');
});

test('stale-locks: a lock whose owner is gone is released, a live one is kept', async () => {
  const home = freshHome();
  const dead = path.join(home, 'computer.lock');
  const live = path.join(home, 'other.lock');
  const lease = path.join(home, 'scheduler.lock.json');
  const pidFile = path.join(home, 'daemon.pid');
  fs.writeFileSync(dead, JSON.stringify({ ownerId: 'old', pid: 999991, updatedAt: Date.now() }));
  fs.writeFileSync(live, JSON.stringify({ ownerId: 'peer', pid: 4242, updatedAt: Date.now() }));
  fs.writeFileSync(lease, JSON.stringify({ owner: 'desktop', pid: 999992, heartbeatAt: Date.now() }));
  fs.writeFileSync(pidFile, '999993\n');
  fs.writeFileSync(path.join(home, 'mine.lock'), JSON.stringify({ pid: process.pid }));
  const doc = doctorFor(home, { isPidAlive: (pid) => pid === 4242 || pid === process.pid });

  const found = byId(await doc.run({ ids: ['stale-locks'] }), 'stale-locks');
  assert.strictEqual(found.status, 'fail');
  assert.match(found.detail, /computer\.lock/);
  assert.doesNotMatch(found.detail, /other\.lock|mine\.lock/);

  const fixed = byId(await doc.run({ ids: ['stale-locks'], fix: 'stale-locks' }), 'stale-locks');
  assert.strictEqual(fixed.status, 'ok');
  assert.strictEqual(fs.existsSync(dead), false);
  assert.strictEqual(fs.existsSync(lease), false);
  assert.strictEqual(fs.existsSync(pidFile), false);
  assert.ok(fs.existsSync(live), 'lock held by a running process stays');
  assert.ok(fs.existsSync(path.join(home, 'mine.lock')), 'our own lock stays');
  assert.ok(backupsOf(doc).some((f) => f.endsWith('computer.lock')), 'released lock is kept in the backups');
});

test('orphan-processes: only leftover Akron helpers are stopped, and only on request', async () => {
  const home = freshHome();
  const rt = path.join(home, 'runtimes') + path.sep;
  const killed = [];
  const procs = [
    { pid: 500, ppid: 1, command: rt + 'claude/current/claude --serve' },            // orphan
    { pid: 501, ppid: process.pid, command: rt + 'codex/current/codex' },             // our child
    { pid: 502, ppid: 501, command: rt + 'codex/current/helper' },                    // our grandchild
    { pid: 503, ppid: 1, command: '/usr/bin/some-daemon' },                           // not Akron's
    { pid: 504, ppid: 777, command: rt + 'gemini/current/gemini' },                   // run from a user's shell
  ];
  const doc = doctorFor(home, { listProcesses: () => procs.filter((p) => !killed.includes(p.pid)), kill: (pid) => { killed.push(pid); return true; } }, 'linux');
  const found = byId(await doc.run({ ids: ['orphan-processes'] }), 'orphan-processes');
  assert.strictEqual(found.status, 'warn');
  assert.match(found.detail, /pid 500/);
  await doc.autoRun({ force: true });
  assert.deepStrictEqual(killed, [], 'never stopped automatically');
  const fixed = byId(await doc.run({ ids: ['orphan-processes'], fix: 'orphan-processes' }), 'orphan-processes');
  assert.strictEqual(fixed.status, 'ok');
  assert.deepStrictEqual(killed, [500]);
});

test('runtimes: missing, damaged and outdated bundled CLIs are re-hydrated from the bundle', async () => {
  const home = freshHome();
  const bundledDir = path.join(home, 'bundle');
  const desc = DESCRIPTORS[0];
  const bDir = path.join(bundledDir, desc.id);
  const bBin = desc.binPath(bDir, process.platform);
  fs.mkdirSync(path.dirname(bBin), { recursive: true });
  fs.writeFileSync(bBin, '#!/bin/sh\necho bundled-1\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bDir, 'VERSION'), '1.0.0\n');
  const rt = createRuntimes({ userDir: home, bundledDir, fetchImpl: async () => { throw new Error('offline'); } });
  const doc = doctorFor(home, { getRuntimes: () => rt });
  const installedBin = () => desc.binPath(path.join(home, 'runtimes', desc.id, 'current'), process.platform);

  // 1. Not unpacked yet.
  let r = byId(await doc.run({ ids: ['runtimes'] }), 'runtimes');
  assert.strictEqual(r.status, 'fail');
  assert.match(r.detail, /not unpacked/);
  r = byId(await doc.run({ ids: ['runtimes'], fix: 'runtimes' }), 'runtimes');
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(fs.readFileSync(installedBin(), 'utf8'), '#!/bin/sh\necho bundled-1\n');

  // 2. Damaged: the binary is truncated to nothing.
  fs.writeFileSync(installedBin(), '');
  r = byId(await doc.run({ ids: ['runtimes'] }), 'runtimes');
  assert.match(r.detail, /damaged/);
  r = byId(await doc.run({ ids: ['runtimes'], fix: 'runtimes' }), 'runtimes');
  assert.strictEqual(r.status, 'ok');
  assert.ok(fs.statSync(installedBin()).size > 0);
  assert.ok(fs.readdirSync(path.join(home, 'runtimes', desc.id)).some((n) => n.startsWith('.broken-')), 'damaged copy moved aside, not deleted');

  // 3. Older than the copy this build ships.
  fs.writeFileSync(bBin, '#!/bin/sh\necho bundled-2\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bDir, 'VERSION'), '1.1.0\n');
  r = byId(await doc.run({ ids: ['runtimes'] }), 'runtimes');
  assert.match(r.detail, /older than the bundled copy \(1\.0\.0 → 1\.1\.0\)/);
  const auto = await doc.autoRun({ force: true });
  assert.strictEqual(byId(auto, 'runtimes').fixed, true, 'safe to repair automatically');
  assert.strictEqual(fs.readFileSync(installedBin(), 'utf8'), '#!/bin/sh\necho bundled-2\n');

  // Without a runtime manager the check is skipped, not failed.
  const bare = byId(await doctorFor(freshHome()).run({ ids: ['runtimes'] }), 'runtimes');
  assert.strictEqual(bare.status, 'ok');
  assert.strictEqual(bare.skipped, true);
});

test('ports: a busy bridge port names its owner; the fix restarts the service', async () => {
  const home = freshHome();
  const ext = { running: false, shared: false, port: 8766 };
  let tool = null;
  let extBusy = true;
  const calls = [];
  const doc = doctorFor(home, {
    extBridgeState: () => ext,
    toolBridgeState: () => tool,
    portBusy: async (p) => (p === 8766 ? extBusy : p === 8767),
    portOwner: (p) => (p === 8766 ? { pid: 4321, name: 'python3' } : { pid: 99, name: 'node' }),
    restartExtBridge: async () => { calls.push('ext'); if (!extBusy) ext.running = true; },
    restartToolBridge: async () => { calls.push('tool'); tool = { port: 8768 }; },
  });
  let r = byId(await doc.run({ ids: ['ports'] }), 'ports');
  assert.strictEqual(r.status, 'fail');
  assert.match(r.detail, /Port 8766 is used by python3 \(pid 4321\)/);
  assert.match(r.detail, /tool bridge for CLI models is not running/);

  // Still blocked by the other app: the tool bridge falls back, the browser bridge reports who to quit.
  r = byId(await doc.run({ ids: ['ports'], fix: 'ports' }), 'ports');
  assert.deepStrictEqual(calls, ['ext', 'tool']);
  assert.strictEqual(r.status, 'fail');
  assert.match(r.fixDetail, /Still blocked by python3 \(pid 4321\)/);
  assert.match(r.fixDetail, /never stops other apps/);

  // The other app quit: the restart succeeds.
  extBusy = false;
  r = byId(await doc.run({ ids: ['ports'], fix: 'ports' }), 'ports');
  assert.strictEqual(r.status, 'ok');
  assert.match(r.detail, /Tool bridge fell back to 8768 \(8767 is used by node \(pid 99\)\)/);

  // The real probe sees a listening socket.
  const srv = net.createServer();
  await new Promise((res) => srv.listen(0, '127.0.0.1', res));
  assert.strictEqual(await selfHeal.portBusy(srv.address().port), true);
  const freePort = srv.address().port;
  await new Promise((res) => srv.close(res));
  assert.strictEqual(await selfHeal.portBusy(freePort), false);
});

test('browser-extension: not connected re-runs the launch / repair path on request', async () => {
  let connected = false;
  let repairs = 0;
  const doc = doctorFor(freshHome(), {
    extensionStatus: async () => ({ running: true, connected, version: '2.1.0' }),
    repairBrowserExtension: async () => { repairs += 1; connected = true; return { ok: true, detail: 'Reopened Chrome with the extension.' }; },
  });
  let r = byId(await doc.run({ ids: ['browser-extension'] }), 'browser-extension');
  assert.strictEqual(r.status, 'warn');
  await doc.autoRun({ force: true });
  assert.strictEqual(repairs, 0, 'a browser is never launched automatically');
  r = byId(await doc.run({ ids: ['browser-extension'], fix: 'browser-extension' }), 'browser-extension');
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(repairs, 1);
  assert.match(r.fixDetail, /Reopened Chrome/);
});

test('mcp: crashed and never-connected connectors are restarted', async () => {
  const servers = [{ id: 'srv1', name: 'filesystem', exited: true }, { id: 'srv2', name: 'github', exited: false }];
  const installed = [{ id: 'linear', name: 'Linear', serverId: 'plugin_linear' }];
  const doc = doctorFor(freshHome(), {
    mcpServers: () => servers,
    installedConnectors: () => installed,
    reconnectMcp: async (before) => {
      assert.deepStrictEqual(before.crashed.map((s) => s.id), ['srv1']);
      assert.deepStrictEqual(before.missing.map((c) => c.id), ['linear']);
      servers[0].exited = false;
      servers.push({ id: 'plugin_linear', name: 'Linear', exited: false });
      return {};
    },
  });
  let r = byId(await doc.run({ ids: ['mcp'] }), 'mcp');
  assert.strictEqual(r.status, 'fail');
  assert.match(r.detail, /Crashed: filesystem/);
  assert.match(r.detail, /Never connected: Linear/);
  const auto = await doc.autoRun({ force: true });
  r = byId(auto, 'mcp');
  assert.strictEqual(r.status, 'ok');
  assert.strictEqual(r.fixed, true);
});

test('system-tools: missing git / node / python are reported with per-OS hints and never installed', async () => {
  for (const platform of ['darwin', 'win32', 'linux']) {
    const opened = [];
    const execs = [];
    const doc = doctorFor(freshHome(), {
      which: (b) => (b === 'node' ? '/usr/bin/node' : ''),
      openExternal: async (u) => { opened.push(u); },
      exec: (...a) => { execs.push(a); return { ok: true, stdout: '' }; },
    }, platform);
    let r = byId(await doc.run({ ids: ['system-tools'] }), 'system-tools');
    assert.strictEqual(r.status, 'fail', 'git missing is a failure');
    assert.strictEqual(r.manual, true);
    assert.match(r.detail, /git, python/);
    assert.match(r.hint, platform === 'win32' ? /winget install --id Git\.Git/ : platform === 'darwin' ? /xcode-select --install/ : /sudo apt install git/);
    await doc.autoRun({ force: true });
    await doc.run({ fix: 'all' });
    assert.deepStrictEqual(opened, [], 'nothing happens without a click');
    r = byId(await doc.run({ ids: ['system-tools'], fix: 'system-tools' }), 'system-tools');
    assert.deepStrictEqual(opened, ['https://git-scm.com/downloads'], 'the click opens the official install page');
    assert.strictEqual(execs.filter((a) => /apt|brew|winget|sudo/.test(String(a))).length, 0, 'no package manager is run');
    assert.notStrictEqual(r.status, 'ok');
  }
  const ok = byId(await doctorFor(freshHome(), { which: () => '/usr/bin/x' }).run({ ids: ['system-tools'] }), 'system-tools');
  assert.strictEqual(ok.status, 'ok');
});

test('disk-space and chat-storage: low space warns and offers the archive', async () => {
  const opened = [];
  let free = 500 * 1024 * 1024;
  const doc = doctorFor(freshHome(), { freeBytes: () => free, openPath: async (p) => { opened.push(p); } });
  let r = byId(await doc.run({ ids: ['disk-space'] }), 'disk-space');
  assert.strictEqual(r.status, 'warn');
  assert.match(r.detail, /Only 500 MB free/);
  free = 50 * 1024 * 1024;
  assert.strictEqual(byId(await doc.run({ ids: ['disk-space'] }), 'disk-space').status, 'fail');
  await doc.run({ ids: ['disk-space'], fix: 'disk-space' });
  assert.strictEqual(opened.length, 1, 'the fix only opens the data folder');
  free = 50 * 1024 ** 3;
  assert.strictEqual(byId(await doc.run({ ids: ['disk-space'] }), 'disk-space').status, 'ok');

  const mb = 1024 * 1024;
  r = byId(await doc.run({ ids: ['chat-storage'] }), 'chat-storage');
  assert.strictEqual(r.skipped, true);
  r = byId(await doc.run({ ids: ['chat-storage'], context: { storage: { usage: 2 * mb, quota: 10 * mb, archivableChats: 3 } } }), 'chat-storage');
  assert.strictEqual(r.status, 'ok');
  r = byId(await doc.run({ ids: ['chat-storage'], context: { storage: { usage: 9 * mb, quota: 10 * mb, archivableChats: 3 } } }), 'chat-storage');
  assert.strictEqual(r.status, 'warn');
  assert.strictEqual(r.rendererFix, 'archive-chats');
  assert.match(r.detail, /on-disk archive/);
  r = byId(await doc.run({ ids: ['chat-storage'], context: { storage: { usage: 9.8 * mb, quota: 10 * mb, archivableChats: 0 } } }), 'chat-storage');
  assert.strictEqual(r.status, 'fail');
  assert.strictEqual(r.manual, true);
});

test('mac-permissions: missing Screen Recording / Accessibility deep-link to System Settings', async () => {
  const opened = [];
  const perms = { screen: 'denied', accessibility: false };
  let feats = { computerUse: true };
  const doc = doctorFor(freshHome(), { macPermissions: () => perms, features: () => feats, openExternal: async (u) => { opened.push(u); } }, 'darwin');
  let r = byId(await doc.run({ ids: ['mac-permissions'] }), 'mac-permissions');
  assert.strictEqual(r.status, 'warn');
  assert.match(r.detail, /Screen Recording and Accessibility not granted/);
  await doc.run({ ids: ['mac-permissions'], fix: 'mac-permissions' });
  assert.deepStrictEqual(opened, ['x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture']);
  perms.screen = 'granted';
  await doc.run({ ids: ['mac-permissions'], fix: 'mac-permissions' });
  assert.strictEqual(opened[1], 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility');
  perms.accessibility = true;
  assert.strictEqual(byId(await doc.run({ ids: ['mac-permissions'] }), 'mac-permissions').status, 'ok');
  perms.screen = 'denied';
  feats = { computerUse: false };
  assert.strictEqual(byId(await doc.run({ ids: ['mac-permissions'] }), 'mac-permissions').status, 'ok', 'not needed while Computer Use is off');
});

test('linux-fuse and windows-paths: hints only, nothing is changed', async () => {
  let has = false;
  const linux = doctorFor(freshHome(), { exists: (p) => has && /libfuse\.so\.2$/.test(p) }, 'linux');
  let r = byId(await linux.run({ ids: ['linux-fuse'] }), 'linux-fuse');
  assert.strictEqual(r.status, 'warn');
  assert.strictEqual(r.manual, true);
  assert.match(r.hint, /sudo apt install libfuse2/);
  assert.match(r.hint, /libfuse2t64/);
  has = true;
  assert.strictEqual(byId(await linux.run({ ids: ['linux-fuse'] }), 'linux-fuse').status, 'ok');

  const execs = [];
  let reg = '    LongPathsEnabled    REG_DWORD    0x0';
  const win = doctorFor(freshHome(), { exec: (file, args) => { execs.push([file, ...args]); return { ok: true, stdout: reg }; } }, 'win32');
  r = byId(await win.run({ ids: ['windows-paths'] }), 'windows-paths');
  assert.strictEqual(r.status, 'warn');
  assert.match(r.hint, /LongPathsEnabled -Value 1/);
  assert.match(r.detail, /do not turn SmartScreen off/);
  await win.run({ ids: ['windows-paths'], fix: 'windows-paths' });
  assert.ok(execs.every((e) => e[0] === 'reg' && e[1] === 'query'), 'the registry is only read');
  reg = '    LongPathsEnabled    REG_DWORD    0x1';
  assert.strictEqual(byId(await win.run({ ids: ['windows-paths'] }), 'windows-paths').status, 'ok');
});

test('autoRun: repairs only auto-safe checks, is rate-limited and writes a log', async () => {
  const home = freshHome();
  fs.writeFileSync(path.join(home, 'computer.lock'), JSON.stringify({ pid: 999991 }));
  let clock = Date.now() + 60000;
  const opened = [];
  const doc = createDoctor({ home, userData: home, deps: { now: () => clock, isPidAlive: () => false, which: () => '', openExternal: async (u) => opened.push(u) } });
  const first = await doc.autoRun();
  assert.strictEqual(first.fixed, 1);
  assert.ok(first.results.every((r) => r.auto), 'only auto checks ran');
  assert.deepStrictEqual(opened, []);
  assert.strictEqual(fs.existsSync(path.join(home, 'computer.lock')), false);

  fs.writeFileSync(path.join(home, 'computer.lock'), JSON.stringify({ pid: 999991 }));
  const second = await doc.autoRun();
  assert.strictEqual(second.skipped, true, 'second startup pass inside 10 minutes is skipped');
  assert.ok(fs.existsSync(path.join(home, 'computer.lock')));
  clock += selfHeal.AUTO_MIN_INTERVAL_MS + 1000;
  const third = await doc.autoRun();
  assert.strictEqual(third.fixed, 1);

  const log = fs.readFileSync(doc.paths.logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(log.length, 2);
  assert.strictEqual(log[0].trigger, 'startup');
  assert.strictEqual(log[0].id, 'stale-locks');
  assert.strictEqual(log[0].fixed, true);
  const st = doc.status();
  assert.strictEqual(st.lastFixed.items[0].id, 'stale-locks');
  assert.ok(st.log.length >= 2);
});

test('onError: a recognisable environment error runs only the matching checks, with a cooldown', async () => {
  assert.deepStrictEqual(classifyEnvError('Error: listen EADDRINUSE: address already in use 127.0.0.1:8766'), ['ports']);
  assert.ok(classifyEnvError('spawn claude ENOENT').includes('runtimes'));
  assert.ok(classifyEnvError('MCP server exited (code 1): boom').includes('mcp'));
  assert.ok(classifyEnvError('Unexpected token } in JSON at position 4').includes('state-files'));
  assert.ok(classifyEnvError('ENOSPC: no space left on device').includes('disk-space'));
  assert.ok(classifyEnvError('Another session (a, pid=3) currently holds the computer input lock.').includes('stale-locks'));
  assert.deepStrictEqual(classifyEnvError('The model returned an empty reply'), []);
  assert.deepStrictEqual(classifyEnvError('401 invalid api key'), []);

  const home = freshHome();
  fs.writeFileSync(path.join(home, 'computer.lock'), JSON.stringify({ pid: 999991 }));
  fs.writeFileSync(path.join(home, 'features.json'), '{bad');
  let clock = Date.now() + 60000;
  const doc = createDoctor({ home, userData: home, deps: { now: () => clock, isPidAlive: () => false } });
  const none = await doc.onError('rate limit exceeded');
  assert.deepStrictEqual(none.matched, []);
  assert.ok(fs.existsSync(path.join(home, 'computer.lock')));

  const res = await doc.onError('Another session (x, pid=999991) currently holds the computer input lock.');
  assert.deepStrictEqual(res.matched, ['stale-locks']);
  assert.strictEqual(res.fixed, 1);
  assert.strictEqual(fs.readFileSync(path.join(home, 'features.json'), 'utf8'), '{bad', 'unrelated checks did not run');

  fs.writeFileSync(path.join(home, 'computer.lock'), JSON.stringify({ pid: 999991 }));
  const again = await doc.onError('computer input lock');
  assert.strictEqual(again.skipped, true, 'same check inside the cooldown is skipped');
  clock += selfHeal.ERROR_COOLDOWN_MS + 1000;
  assert.strictEqual((await doc.onError('computer input lock')).fixed, 1);
});

test('a full "Fix all" never touches secrets, sign-ins, chats, memory or projects', async () => {
  const home = freshHome();
  const project = path.join(ROOT_TMP, 'my-project');
  fs.mkdirSync(path.join(project, '.git'), { recursive: true });
  fs.mkdirSync(path.join(home, 'chat-archive'));
  fs.mkdirSync(path.join(home, 'sessions'));
  fs.mkdirSync(path.join(home, 'skills'));
  const keep = {
    [path.join(home, 'secrets.json')]: JSON.stringify({ v: 1, data: 'ciphertext' }),
    [path.join(home, 'master.key')]: 'k'.repeat(32),
    [path.join(home, 'provider-oauth.json')]: JSON.stringify({ accounts: [{ id: 'a', refresh: 'r' }] }),
    [path.join(home, 'github.json')]: JSON.stringify({ token: 'ghx' }),
    [path.join(home, 'memory.json')]: JSON.stringify({ entries: [{ content: 'likes tea', ts: 1 }] }),
    [path.join(home, 'curated-memory.json')]: JSON.stringify({ facts: [] }),
    [path.join(home, 'chat-archive', 'c1.jsonl')]: JSON.stringify({ id: 'm1', content: 'hi' }) + '\n',
    [path.join(home, 'sessions', 's1.json')]: JSON.stringify({ messages: [] }),
    [path.join(home, 'skills', 'mine.md')]: '# skill',
    [path.join(home, 'settings.json')]: JSON.stringify({ provider: { apiKey: 'sk-test-not-real' }, uiSettings: { theme: 'light' } }),
    [path.join(project, 'index.js')]: 'console.log(1)\n',
    [path.join(project, '.git', 'HEAD')]: 'ref: refs/heads/main\n',
  };
  for (const [f, body] of Object.entries(keep)) fs.writeFileSync(f, body);
  // Real damage for Doctor to work on, next to the protected files.
  fs.writeFileSync(path.join(home, 'features.json'), '{oops');
  fs.writeFileSync(path.join(home, 'computer.lock'), JSON.stringify({ pid: 999991 }));
  const before = Object.fromEntries(Object.keys(keep).map((f) => [f, sha(f)]));

  const doc = doctorFor(home, { isPidAlive: () => false, which: () => '', freeBytes: () => 1, openExternal: async () => {}, openPath: async () => {} });
  await doc.autoRun({ force: true });
  const res = await doc.run({ fix: 'all' });
  for (const id of doc.list().map((c) => c.id)) await doc.run({ ids: [id], fix: id }); // every Fix button too

  assert.strictEqual(byId(res, 'state-files').status, 'ok');
  for (const f of Object.keys(keep)) {
    assert.ok(fs.existsSync(f), path.basename(f) + ' still exists');
    assert.strictEqual(sha(f), before[f], path.basename(f) + ' unchanged');
  }
  // No protected file was ever copied into Doctor's own folders either.
  const copied = [];
  const walk = (dir) => { for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); if (fs.statSync(p).isDirectory()) walk(p); else copied.push(n); } };
  walk(doc.paths.doctorDir);
  for (const n of copied) assert.doesNotMatch(n, /secret|oauth|github|memory|master\.key|sessions|chat-archive/i);
  assert.strictEqual(fs.statSync(home).mode & 0o077, process.platform === 'win32' ? fs.statSync(home).mode & 0o077 : 0, 'permissions are only ever tightened');
});

test('doctor is wired into the app: IPC, preload, settings, account menu, /doctor', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const ipc = read('electron', 'ipc', 'ipc-self-heal.js');
  const preload = read('electron', 'preload.js');
  for (const ch of ['doctorList', 'doctorStatus', 'doctorRun', 'doctorOnError', 'settingsDefaults', 'settingsBackupList', 'settingsBackupCreate', 'settingsBackupRestore', 'settingsResetFeatures']) {
    assert.ok(ipc.includes("ipcMain.handle('autobot:" + ch + "'"), 'handler ' + ch);
    assert.ok(preload.includes("ipcRenderer.invoke('autobot:" + ch + "'"), 'preload ' + ch);
  }
  assert.match(require('./helpers/split-src').readSplit('electron/ipc/ipc-features.js'), /require\('\.\/ipc-self-heal'\)\(ctx\)/);
  assert.match(ipc, /autoRun\(\{ trigger: 'startup' \}\)/);
  assert.match(read('src', 'hooks', 'useAutobotEventStream.js'), /doctorOnError/);
  assert.match(read('src', 'components', 'sidebar', 'AccountMenu.jsx'), /Diagnose & repair/);
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.strictEqual(body.split('<DoctorPanel').length - 1, 1, 'one entry point for diagnostics in Settings');
  assert.match(require('./helpers/split-src').readSplit('src/App.jsx'), /case 'doctor'[\s\S]{0,2500}doctorRun/);
  // Security: the doctor never disables the sandbox or permission checks.
  const src = read('electron', 'self-heal.js') + ipc;
  assert.doesNotMatch(src, /--no-sandbox|store\.setFeatures\(|setPermissions|permissions\s*=|bypassPermissions|chmodSync\([^)]*0o7[57]5/);
});
