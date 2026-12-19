'use strict';
require('./helpers/seal-home');
// Hunt 53: runtimes.js and cli-runner.js. (1) a disk that fails mid-download rejects the install with the real
// cause instead of hanging `busy` or raising an unhandled 'error'; (2) probeCliModels spawns like a turn
// (Windows .cmd through the shell helper, the turn's env), kills the tree on timeout and keeps the reason;
// (3) a sha256 sidecar that does not answer is fetched again, and the final error names the checksum fetch;
// (4) compareVersions follows semver for prereleases. Sealed temp home, fake fetch (no network), test IPs only.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { EventEmitter } = require('node:events');
const { Readable, Writable } = require('node:stream');

const rt = require('../electron/runtimes');
const cliRunner = require('../electron/cli-runner');

const isWin = process.platform === 'win32';
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-h53-rt-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
let n = 0;
const tmp = (name) => { const d = path.join(base, `${name}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
const withTimeout = (p, ms, what) => Promise.race([p, new Promise((_, rej) => setTimeout(() => rej(new Error(what + ' still pending after ' + ms + ' ms (hung)')), ms).unref())]);

// ---------------------------------------------------------------- a fake x.ai registry for Grok

const HOST_IP = '203.0.113.10';
const HOST = 'https://' + HOST_IP;
const VERSION = '1.0.99';
const SUFFIX = process.platform === 'darwin'
  ? (process.arch === 'arm64' ? 'macos-aarch64' : 'macos-x86_64')
  : (process.platform === 'linux' ? (process.arch === 'arm64' ? 'linux-aarch64' : 'linux-x86_64') : 'windows-x86_64.exe');
const SCRIPT = Buffer.from('#!/bin/sh\necho "grok ' + VERSION + '"\n' + '#'.repeat(4000) + '\n', 'utf8');
const SCRIPT_SHA = crypto.createHash('sha256').update(SCRIPT).digest('hex');
const BIN_PATH = `/cli/grok-${VERSION}-${SUFFIX}`;

/** Response objects for the pointer, the binary and the sidecar; `sidecar(n)` decides the n-th sidecar answer. */
function grokFetch({ sidecar = () => ({ status: 200, body: SCRIPT_SHA + '  grok\n' }), bodyChunks = null } = {}) {
  const calls = { pointer: 0, binary: 0, sidecar: 0, other: [] };
  const fetchImpl = async (url) => {
    const u = new URL(String(url));
    if (u.pathname === '/cli/stable') { calls.pointer++; return new Response(VERSION + '\n', { status: 200 }); }
    if (u.pathname === BIN_PATH) {
      calls.binary++;
      const body = bodyChunks ? Readable.toWeb(Readable.from(bodyChunks())) : SCRIPT;
      return new Response(body, { status: 200, headers: { 'content-length': String(SCRIPT.length) } });
    }
    if (u.pathname === BIN_PATH + '.sha256') {
      calls.sidecar++;
      const a = sidecar(calls.sidecar);
      return new Response(a.body || '', { status: a.status });
    }
    calls.other.push(u.pathname);
    return new Response('not found', { status: 404 });
  };
  return { fetchImpl, calls };
}

/** The smoke test answers like Grok; every other process (codesign, powershell) fails, so nothing real runs. */
const fakeRun = async (file, args) => (/grok(\.exe)?$/.test(String(file)) && args[0] === '--version')
  ? { ok: true, code: 0, signal: '', msg: '', out: 'grok ' + VERSION + '\n', err: '' }
  : { ok: false, code: 1, signal: '', msg: '', out: '', err: '' };

function manager(extra) {
  const events = [];
  const mgr = rt.createRuntimes({
    userDir: tmp('user'),
    platform: process.platform,
    arch: process.arch,
    allowHosts: new Set([HOST_IP]),
    grokPointers: [HOST + '/cli/stable'],
    minArtifact: 0,
    run: fakeRun,
    checksumRetryDelaysMs: [1, 1],
    onEvent: (e) => events.push(e),
    ...extra,
  });
  return { mgr, events };
}

// ---------------------------------------------------------------- 1. a disk that fails mid-download

test('1. a write stream that fails mid-download: install rejects with the real cause, nothing is unhandled, and the next install(id) starts a new attempt', { skip: isWin }, async () => {
  const unhandled = [];
  const onUncaught = (e) => unhandled.push('uncaught: ' + (e && e.message));
  const onRejection = (e) => unhandled.push('rejection: ' + (e && e.message));
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onRejection);
  try {
    let failDisk = true;
    const streams = [];
    const createWriteStream = (file, wo) => {
      if (!failDisk) return fs.createWriteStream(file, wo);
      let writes = 0;
      const w = new Writable({
        highWaterMark: 1, // every write() returns false, so the loop waits on 'drain'
        write(chunk, enc, cb) {
          writes++;
          if (writes === 2) return cb(Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }));
          cb();
        },
      });
      fs.writeFileSync(file, ''); // the partial file the real stream would have left behind
      streams.push(w);
      return w;
    };
    // Three chunks, so the failure lands in the middle of the loop, not at end().
    const { fetchImpl, calls } = grokFetch({ bodyChunks: () => [SCRIPT.subarray(0, 100), SCRIPT.subarray(100, 2000), SCRIPT.subarray(2000)] });
    const { mgr, events } = manager({ fetchImpl, createWriteStream });

    await withTimeout(assert.rejects(mgr.install('grok'), (e) => {
      assert.match(String(e.message), /could not write the download to disk/);
      assert.match(String(e.message), /ENOSPC/, 'the real cause is in the message');
      assert.strictEqual(e.code, 'ENOSPC');
      return true;
    }), 5000, 'the first install');
    assert.strictEqual(streams.length, 1);
    assert.ok(streams[0].destroyed, 'the failed stream is destroyed');
    const tmpRoot = path.join(mgr._paths.root, '.tmp');
    assert.deepStrictEqual(fs.existsSync(tmpRoot) ? fs.readdirSync(tmpRoot) : [], [], 'no partial download is left behind');
    assert.ok(events.some((e) => e.phase === 'error' && /ENOSPC/.test(e.message)), 'the error event names the cause');
    assert.strictEqual((await mgr.status('grok')).busy, false, 'busy is cleared');

    // The second install is a new attempt (a fresh download), not the hung promise of the first.
    failDisk = false;
    const r = await withTimeout(mgr.install('grok'), 10000, 'the second install');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.version, VERSION);
    assert.strictEqual(calls.binary, 2, 'the binary was downloaded again');
    await new Promise((r2) => setImmediate(r2));
    assert.deepStrictEqual(unhandled, []);
  } finally {
    process.off('uncaughtException', onUncaught);
    process.off('unhandledRejection', onRejection);
  }
});

// ---------------------------------------------------------------- 2. probeCliModels spawns like a turn

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.pid = 4242;
  child.killed = false;
  child.kill = (sig) => { child.killed = sig || 'SIGTERM'; setImmediate(() => child.emit('close', null, 'SIGTERM')); return true; };
  return child;
}

test('2a. on Windows a .cmd launcher goes through the shell-safe spawn with the turn\'s env, and its output is parsed', async () => {
  const spawned = [];
  const spawnImpl = (cmd, args, opts) => {
    spawned.push({ cmd, args, opts });
    const child = fakeChild();
    setImmediate(() => {
      child.stdout.emit('data', Buffer.from(JSON.stringify({ models: [{ id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro' }, { id: 'kimi-k3.1', name: 'Kimi K3.1' }] })));
      child.emit('close', 0, null);
    });
    return child;
  };
  const bin = 'C:\\Users\\dev\\AppData\\Roaming\\npm\\kimi.cmd';
  const got = await cliRunner.probeCliModels('kimi', bin, { spawnImpl, platform: 'win32' });
  assert.strictEqual(spawned.length, 1);
  const sp = spawned[0];
  assert.notStrictEqual(sp.cmd, bin, 'the .cmd is never handed to spawn directly (EINVAL)');
  assert.strictEqual(sp.cmd, process.env.ComSpec || 'cmd.exe');
  assert.deepStrictEqual(sp.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.ok(sp.args[3].includes('kimi.cmd') && sp.args[3].includes('provider') && sp.args[3].includes('--json'), sp.args[3]);
  assert.strictEqual(sp.opts.windowsVerbatimArguments, true);
  // The env is the turn's: the same builder, with its markers.
  const want = cliRunner.buildCliRuntimeEnv('kimi', 'kimi.cmd', {});
  assert.strictEqual(sp.opts.env.DISABLE_AUTOUPDATER, '1');
  assert.strictEqual(sp.opts.env.MCP_TOOL_TIMEOUT, want.MCP_TOOL_TIMEOUT);
  assert.strictEqual(sp.opts.env.PATH || sp.opts.env.Path, want.PATH || want.Path, 'the bundled Node is on PATH as in a turn');
  assert.strictEqual(sp.opts.windowsHide, true);
  assert.deepStrictEqual(got.map((m) => m.id), ['kimi-k3.1-pro', 'kimi-k3.1']);
  assert.strictEqual(got.error, undefined);
});

test('2b. a probe that never answers is killed (whole tree) at the timeout and the empty result carries the reason', async () => {
  let child = null;
  const spawnImpl = (cmd, args, opts) => { child = fakeChild(); child.spawnedWith = { cmd, args, opts }; return child; };
  const t0 = Date.now();
  const got = await cliRunner.probeCliModels('cursor', '/opt/cursor/cursor-agent', { spawnImpl, timeoutMs: 40 });
  assert.ok(Date.now() - t0 < 3000, 'the timeout is the probe\'s own, not a later one');
  assert.ok(child, 'spawned');
  assert.strictEqual(child.killed, 'SIGTERM', 'the child (tree) was killed');
  assert.deepStrictEqual(got, []);
  assert.match(String(got.error), /cursor-agent models did not answer within 40 ms/);
  assert.strictEqual(child.spawnedWith.opts.env.NO_OPEN_BROWSER, '1', 'a headless probe never pops a browser (turn env)');
  assert.strictEqual(child.spawnedWith.cmd, '/opt/cursor/cursor-agent', 'no .cmd rewrite off Windows');
});

test('2c. a CLI that exits non-zero without a model list is not a silent []: the reason is kept and logged once', async () => {
  const warned = [];
  const origWarn = console.warn;
  console.warn = (...a) => warned.push(a.join(' '));
  try {
    const spawnImpl = () => {
      const child = fakeChild();
      setImmediate(() => { child.stderr.emit('data', Buffer.from("Error: Authentication required. Run 'grok login'\n")); child.emit('close', 1, null); });
      return child;
    };
    const got = await cliRunner.probeCliModels('grok', '/opt/grok/bin/grok', { spawnImpl });
    assert.deepStrictEqual(got, []);
    assert.match(String(got.error), /grok models failed \(exit 1: Error: Authentication required/);
    await cliRunner.probeCliModels('grok', '/opt/grok/bin/grok', { spawnImpl });
    assert.strictEqual(warned.filter((w) => /model probe for grok/.test(w)).length, 1, 'logged once per reason');

    const failing = () => { throw Object.assign(new Error('spawn EINVAL'), { code: 'EINVAL' }); };
    const got2 = await cliRunner.probeCliModels('grok', '/opt/grok/bin/grok', { spawnImpl: failing });
    assert.deepStrictEqual(got2, []);
    assert.match(String(got2.error), /could not start grok: spawn EINVAL/);
  } finally { console.warn = origWarn; }
});

test('2d. the real spawn path still works: a shell script answering `models` is parsed', { skip: isWin }, async () => {
  const dir = tmp('bin');
  const bin = path.join(dir, 'cursor-agent');
  fs.writeFileSync(bin, '#!/bin/sh\n[ "$1" = models ] || exit 3\nprintf "Available models\\n\\nauto - Auto (default)\\ngpt-5 - GPT-5\\n"\n', { mode: 0o755 });
  const got = await cliRunner.probeCliModels('cursor', bin);
  assert.deepStrictEqual(got.map((x) => x.id), ['cursor-auto', 'cursor-gpt-5']);
});

// ---------------------------------------------------------------- 3. the sha256 sidecar that does not answer

test('3a. the checksum file fails twice, then answers: the install completes and is verified by the sidecar', { skip: isWin }, async () => {
  const { fetchImpl, calls } = grokFetch({ sidecar: (k) => (k <= 2 ? { status: 503, body: 'busy' } : { status: 200, body: SCRIPT_SHA + '  grok\n' }) });
  const { mgr, events } = manager({ fetchImpl });
  const r = await withTimeout(mgr.install('grok'), 10000, 'install');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.integrity, true, 'verified by the sidecar, not waved through');
  assert.strictEqual(calls.sidecar, 3, 'two retries');
  assert.strictEqual(calls.binary, 1, 'the download was kept across the checksum retries');
  assert.strictEqual(events.filter((e) => /checksum file did not answer .*503.*trying again/.test(e.message)).length, 2);
  assert.ok(events.some((e) => e.phase === 'verify' && /sha256 sidecar verified/.test(e.message)));
});

test('3b. the checksum file never answers: the error names the checksum fetch and its cause, never "no pinned checksum"', { skip: isWin }, async () => {
  const { fetchImpl, calls } = grokFetch({ sidecar: () => ({ status: 404, body: 'gone' }) });
  const { mgr, events } = manager({ fetchImpl });
  await withTimeout(assert.rejects(mgr.install('grok'), (e) => {
    assert.match(String(e.message), /could not fetch the checksum file: 203\.0\.113\.10 answered 404/);
    assert.doesNotMatch(String(e.message), /no pinned checksum/);
    return true;
  }), 10000, 'install');
  assert.strictEqual(calls.sidecar, 3, 'retried before giving up');
  assert.ok(events.some((e) => e.phase === 'verify' && /could not fetch the checksum file/.test(e.message)));
  assert.strictEqual((await mgr.status('grok')).busy, false);
});

// ---------------------------------------------------------------- 4. compareVersions and prereleases

test('4. compareVersions: a prerelease is older than its release, two prereleases compare by identifier, numeric parts stay numeric', () => {
  const c = rt.compareVersions;
  assert.strictEqual(c('1.2.3-rc.1', '1.2.3'), -1);
  assert.strictEqual(c('1.2.3', '1.2.3-rc.1'), 1);
  assert.strictEqual(c('1.2.3', '1.2.3-beta.1'), 1);
  assert.strictEqual(c('1.2.4-rc.1', '1.2.3'), 1);
  assert.strictEqual(c('1.10.0', '1.9.9'), 1);
  assert.strictEqual(c('1.2.3-rc.2', '1.2.3-rc.1'), 1);
  assert.strictEqual(c('1.2.3-rc.10', '1.2.3-rc.9'), 1, 'numeric identifiers compare numerically');
  assert.strictEqual(c('1.2.3-beta.1', '1.2.3-alpha.9'), 1);
  assert.strictEqual(c('1.2.3-rc.1', '1.2.3-rc'), 1, 'the longer identifier list wins when the prefix is equal');
  assert.strictEqual(c('1.2.3-rc.1', '1.2.3-rc.1'), 0);
  assert.strictEqual(c('1.2.3+build.7', '1.2.3'), 0, 'build metadata is ignored');
  // The old behaviour that still holds.
  assert.strictEqual(c('2.1.332', '2.1.154'), 1);
  assert.strictEqual(c('', '1.0.0'), -1);
  assert.strictEqual(c('2.1.154 (Claude Code)', '2.1.154'), 0);
  assert.strictEqual(c('codex-cli 0.135.0', '0.134.9'), 1);
  assert.strictEqual(c('v1.2.3', '1.2.3'), 0);
  // The install path: an installed prerelease updates to its stable, and a stable never "updates" to a prerelease.
  assert.ok(c('1.2.3', '1.2.3-rc.1') > 0 && !(c('1.2.3-rc.1', '1.2.3') > 0));
});
