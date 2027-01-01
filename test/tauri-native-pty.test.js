'use strict';
// Terminals from Rust (electron/native/pty.js, src-tauri/native/src/areas/pty.rs) and who uses them: electron/ide/pty.js,
// the host that keeps terminals (electron/ide/pty-host.js) and the window's flow control. The parts that need the
// library are skipped without it (scripts/tauri/native.js makes it; AKRON_NATIVE=1 insists on it).
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');

const ROOT = path.join(__dirname, '..');
const nativePty = require('../electron/native/pty');
const ide = require('../electron/ide/pty');
const { createClient, readHostInfo } = require('../electron/ide/pty-host-client');

const posix = process.platform !== 'win32';
const there = nativePty.rust();
const rust = { skip: !there || !posix ? 'no Rust terminals here' : false };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (is, ms = 8000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (await is()) return true; return false; };
// A process that has ended but was not yet taken by its parent (Z) does not count as running.
const running = (pids) => { try { return execFileSync('ps', ['-o', 'pid=,stat=', '-p', pids.join(',')], { encoding: 'utf8' }).split('\n').filter((l) => l.trim() && !/Z/.test(l)).map((l) => Number(l.trim().split(/\s+/)[0])); } catch (_) { return []; } };
const env = { PATH: process.env.PATH, HOME: os.tmpdir(), LANG: 'en_US.UTF-8', TERM: 'xterm-256color' };
/** A terminal with /bin/sh -c, its text so far and its end. */
function sh(script, o = {}) {
  const t = nativePty.spawn('/bin/sh', ['-c', script], { cols: 80, rows: 24, cwd: ROOT, env, ...o });
  t.text = '';
  t.onData((d) => { t.text += d; });
  t.ended = new Promise((r) => { t.onExit((e) => r(e)); });
  t.says = async (what) => { assert.ok(await until(() => t.text.includes(what)), `${what} in ${JSON.stringify(t.text.slice(-300))}`); return t; };
  return t;
}
test.after(() => nativePty.endAll().catch(() => {}));
const numbers = (text, name) => [...text.matchAll(new RegExp(`${name}=(\\d+)`, 'g'))].map((m) => Number(m[1]));

test('without the library, or switched off, node-pty does it, and the log says so once', () => {
  const code = `
    const Module = require('module'); const load = Module._load; const calls = [];
    Module._load = function (name, ...a) { return name === 'node-pty' ? { spawn: (...s) => { calls.push(s); return { pid: 1 }; } } : load.call(this, name, ...a); };
    const pty = require('./electron/native/pty');
    pty.spawn('/bin/sh', ['-i'], { cols: 90 }); pty.spawn('/bin/sh', ['-i'], { cols: 91 });
    console.log(JSON.stringify([calls.length, calls[0], pty.rust(), pty.count()]));`;
  for (const off of [{ AKRON_NATIVE: '0' }, ...(there ? [{ AKRON_NATIVE: '', AKRON_NATIVE_OFF: 'pty' }] : [])]) {
    const out = execFileSync(process.execPath, ['-e', code], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, ...off } }).trim().split('\n');
    assert.strictEqual(out.filter((l) => /^\[terminal\] .*node-pty is used$/.test(l)).length, 1, out.join('\n'));
    assert.deepStrictEqual(JSON.parse(out.at(-1)), [2, ['/bin/sh', ['-i'], { cols: 90 }], false, 0]);
  }
});

test('typing, size, exit code, signal; an error for what cannot be started', rust, async () => {
  const t = sh('read a; echo "got $a"; stty size; read b; stty size; exit 3', { cols: 101, rows: 33 });
  t.write('আমি 😀\n');
  await t.says('33 101');
  assert.match(t.text, /got আমি 😀/);
  t.resize(140, 50); t.write('\n');
  assert.deepStrictEqual(await t.ended, { exitCode: 3, signal: 0 });
  assert.match(t.text, /50 140/);
  assert.strictEqual(t.kill(), false, 'it had ended by itself');
  t.write('late'); t.resize(80, 24); t.pause(); t.resume(); // nothing happens, nothing breaks
  assert.deepStrictEqual(await sh('kill -9 $$').ended, { exitCode: 0, signal: 9 });
  assert.throws(() => nativePty.spawn('/nowhere/zsh', [], { env, cwd: ROOT }), /could not be started/);
  const i = sh('trap "echo INT; exit 0" INT; echo up; while :; do sleep 0.05; done');
  await i.says('up');
  assert.strictEqual(i.kill('SIGINT'), true);
  assert.deepStrictEqual(await i.ended, { exitCode: 0, signal: 0 });
  assert.match(i.text, /INT/);
});

test('fifty terminals opened and closed: nothing stays, no descriptor either', rust, async () => {
  const fds = () => fs.readdirSync('/dev/fd').length;
  await sh('true').ended;
  await until(() => nativePty.count() === 0);
  const before = fds();
  const all = Array.from({ length: 50 }, (_, i) => sh(`echo up-${i}; exec sleep 300`));
  await Promise.all(all.map((t, i) => t.says(`up-${i}`)));
  assert.strictEqual(running(all.map((t) => t.pid)).length, 50);
  for (const t of all) assert.strictEqual(t.kill(), true);
  await Promise.all(all.map((t) => t.gone));
  assert.deepStrictEqual(running(all.map((t) => t.pid)), []);
  assert.strictEqual(nativePty.count(), 0);
  assert.strictEqual(fds(), before);
});

test('200 MB of output: whole, the memory stays small, the main thread stays free', { ...rust, timeout: 300000 }, () => {
  const code = `
    const { monitorEventLoopDelay } = require('perf_hooks');
    const h = monitorEventLoopDelay({ resolution: 5 }); h.enable();
    const before = process.memoryUsage().rss; let peak = 0; let n = 0; let bad = 0;
    const iv = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 20);
    const t = require('./electron/native/pty').spawn('/bin/sh', ['-c', 'stty -onlcr; yes 0123456789abcdef0123456789abcde | head -c 200000000 | cat'], { env: process.env });
    t.onData((d) => { if (d.length % 32 === 0 && d.slice(0, 33) !== d.slice(32, 65) && n % 32 === 0) bad++; n += d.length; });
    t.onExit((e) => { clearInterval(iv); console.log(JSON.stringify({ n, code: e.exitCode, grew: (peak - before) / 1048576, p99: h.percentile(99) / 1e6 })); });`;
  const r = JSON.parse(execFileSync(process.execPath, ['-e', code], { cwd: ROOT, encoding: 'utf8', timeout: 290000 }).trim().split('\n').at(-1));
  assert.strictEqual(r.n, 200000000);
  assert.strictEqual(r.code, 0);
  assert.ok(r.grew < 120, `memory grew by ${r.grew} MB`);
  assert.ok(r.p99 < 100, `the main thread was held up for ${r.p99} ms`);
});

test('a terminal that nobody reads stands still and loses nothing', rust, async () => {
  const t = sh('i=0; while [ $i -lt 100000 ]; do echo $i; i=$((i+1)); done; echo the-end');
  t.pause();
  // It fills the 256 KB that may be on their way, then the shell waits.
  let at = -1; assert.ok(await until(async () => { const was = t.text.length; await sleep(300); at = t.text.length; return at > 0 && at === was; }));
  assert.ok(at < 400000, `${at}`);
  await sleep(200);
  assert.strictEqual(t.text.length, at);
  t.resume();
  await t.ended;
  // The Mac itself writes the \r of a line twice when its buffer is just full (the same with node-pty).
  assert.ok(t.text.replace(/\r+\n/g, '\n') === Array.from({ length: 100000 }, (_, i) => `${i}\n`).join('') + 'the-end\n', `${t.text.length} characters, not the expected ones`);
});

test('the size changes while output runs', rust, async () => {
  const t = sh('yes "row of text" & y=$!; read a; kill $y; wait 2>/dev/null; stty size; echo done');
  await until(() => t.text.length > 200000);
  for (let i = 0; i < 60; i++) { t.resize(60 + i, 20 + (i % 30)); await sleep(3); }
  t.write('\n');
  await t.ended;
  assert.match(t.text.slice(-200), /49 119\r\n(.*\r\n)*done/);
});

test('one that ignores its end, a child of a child, a session of its own, a stopped job: all are ended', rust, async () => {
  const own = `${JSON.stringify(process.execPath)} -e 'require("child_process").spawn("sleep", ["300"], { detached: true, stdio: "ignore" }).on("spawn", function () { console.log("d=" + this.pid) }); setInterval(() => {}, 1000)'`;
  const t = sh(`trap '' HUP TERM INT; (sh -c 'trap "" HUP TERM; sleep 300 & echo a=$!; wait' &); sleep 300 & echo b=$!; sleep 300 & echo c=$!; kill -STOP $!; ${own} & while :; do sleep 0.1; done`);
  assert.ok(await until(() => ['a', 'b', 'c', 'd'].every((n) => numbers(t.text, n).length)), t.text);
  const pids = [t.pid, ...['a', 'b', 'c', 'd'].flatMap((n) => numbers(t.text, n))];
  assert.strictEqual(running(pids).length, 5);
  const t0 = Date.now();
  assert.strictEqual(t.kill(), true);
  assert.strictEqual((await t.ended).signal, 9);
  await t.gone;
  assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`);
  assert.deepStrictEqual(running(pids), []);
});

test('emoji and Bengali, cut anywhere: no character is broken', rust, async () => {
  const text = 'আমার সোনার বাংলা 😀👩‍👩‍👧 ক্ষ é ß 𝔘 '.repeat(40);
  const script = `
    const b = Buffer.from(${JSON.stringify(text)}); let at = 0;
    const next = () => { if (at >= b.length) return; const n = 1 + (at * 7919 % 13); require('fs').writeSync(1, b.subarray(at, at + n)); at += n; setTimeout(next, at % 3); };
    next();`;
  const t = nativePty.spawn(process.execPath, ['-e', script], { env, cwd: ROOT });
  const parts = [];
  t.onData((d) => parts.push(d));
  await new Promise((r) => { t.onExit(r); });
  assert.strictEqual(parts.join(''), text);
  assert.ok(parts.length > 20 && !parts.some((p) => p.includes('\uFFFD')), `${parts.length} parts`);
  // Bytes that are no text come out as Node's own decoder gives them.
  const junk = Buffer.from(Array.from({ length: 6000 }, (_, i) => { const n = (i * 2654435761 >>> 7) % 256; return n < 32 || n === 127 ? 0xC3 : n; }));
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pty-')), 'junk');
  fs.writeFileSync(file, junk);
  const j = sh(`cat ${file}`);
  await j.ended;
  const d = new StringDecoder('utf8');
  assert.strictEqual(j.text, d.write(junk) + d.end());
});

test('the shell finds the same surroundings as with the Python helper', { skip: rust.skip || (fs.existsSync('/bin/zsh') && (fs.existsSync('/usr/bin/python3') || fs.existsSync('/opt/homebrew/bin/python3')) ? false : 'needs zsh and python3') }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pty-'));
  fs.writeFileSync(path.join(home, '.zprofile'), 'export FROM_PROFILE=yes\n');
  fs.writeFileSync(path.join(home, '.zshrc'), 'PS1="> "; unsetopt zle prompt_sp\n');
  // (Whether the shell is on a processor or waits at the moment ps looks is chance: both are "alive"; stopped (T) or
  // ended (Z) would still show.)
  // (Apple's Python adds __CF_USER_TEXT_ENCODING to the surroundings by itself; iutf8 is set on purpose, see pty.rs.)
  const ask = `echo "$-" | tr -d '\\n'; [[ -o login ]] && echo login; echo $FROM_PROFILE $0 $PWD; stty -a | tr -d - | sed 's/iutf8//'; stty size; env | sort | grep -Ev '^(_|__CF_USER_TEXT_ENCODING)='; ulimit -n; umask; ps -o sess=,stat= -p $$ | awk '{ s = substr($2, 1, 1); print $1, (s ~ /[RSIDU]/ ? "alive" : s) }'; jobs; : >/dev/tty && echo own; ls /dev/fd | wc -l; exit 5`;
  const o = { cwd: home, cols: 91, rows: 31, shellBin: '/bin/zsh', shellArgs: ['-l', '-i', '-c', ask], env: { PATH: '/usr/bin:/bin', HOME: home, TERM: 'xterm-256color', LANG: 'en_US.UTF-8', SHELL: '/bin/zsh' } };
  // (What test/helpers/no-ai.js gives every program that Node starts is not the app's: the Python helper is one, the Rust part is not.)
  const own = (text) => text.replace(/^AKRON_NO_AI=.*\r\n/m, '').replaceAll(`:${process.env.AKRON_NO_AI}`, '');
  const run = (start) => new Promise((resolve) => { let text = ''; start({ ...o, onData: (_i, d) => { text += d; }, onExit: (_i, code) => resolve({ code, text: own(text) }) }); });
  const { startRustSession, startPipeOrPythonSession } = ide._internal;
  const a = await run((x) => assert.strictEqual(startRustSession('same-a', x).backend, 'rust-pty'));
  let backend; const b = await run((x) => { backend = startPipeOrPythonSession('same-b', {}, x).backend; });
  assert.strictEqual(backend, 'python-pty');
  assert.strictEqual(a.code, 5);
  assert.match(a.text, /login[\s\S]*yes[\s\S]*31 91[\s\S]*own/);
  assert.deepStrictEqual(a, b);
});

test('the terminals of the IDE come from Rust; an end by the app is 0, a signal 128 and its number', rust, async () => {
  const open = (script) => new Promise((resolve) => {
    const s = { text: '' };
    s.ended = new Promise((r) => { s.exit = r; });
    s.r = ide.createPty({ cwd: ROOT, shell: '/bin/sh', localOnly: true }, { onData: (_i, d) => { s.text += d; }, onExit: (_i, code) => s.exit(code) });
    ide.writePty(s.r.id, `${script}\r`);
    resolve(s);
  });
  const a = await open('kill -9 $$');
  assert.strictEqual(a.r.backend, 'rust-pty');
  assert.strictEqual(await a.ended, 137);
  assert.strictEqual(await (await open('exit 4')).ended, 4);
  const c = await open('echo up-$((40+2)); sleep 300');
  assert.ok(await until(() => c.text.includes('up-42')));
  assert.strictEqual(ide.hasActiveSessions(), true);
  assert.deepStrictEqual(ide.flowPty(c.r.id, false), { ok: true, waits: true });
  ide.killPty(c.r.id);
  assert.strictEqual(await c.ended, 0);
  await ide.shutdown();
  assert.strictEqual(ide.hasActiveSessions(), false);
  assert.strictEqual(ide.flowPty(c.r.id, true).ok, false);
  const p = ide.createPty({ cwd: ROOT, shell: '/bin/sh', localOnly: true, forcePipe: true }, {});
  assert.notStrictEqual(p.backend, 'rust-pty', 'what asks for another way still gets it');
  ide.killPty(p.id);
});

test('quit while programs run: nothing stays behind, whatever way the app ends', rust, async () => {
  const program = `trap "" HUP TERM; (sh -c 'trap "" HUP TERM; sleep 300 & echo k=$!; wait' &); echo r=$$; while :; do sleep 0.1; done`;
  const code = (end) => `
    const ide = require('./electron/ide/pty'); let text = '';
    for (let i = 0; i < 4; i++) { const r = ide.createPty({ cwd: '/', shell: '/bin/sh', localOnly: true }, { onData: (_i, d) => { text += d; } }); ide.writePty(r.id, ${JSON.stringify(program)} + '\\r'); }
    const iv = setInterval(() => { const m = text.match(/[kr]=\\d+\\r/g) || []; if (m.length < 8) return; clearInterval(iv); require('fs').writeSync(1, m.join(' ') + '\\n'); ${end} }, 20);`;
  for (const [how, end] of [['shutdown, as at quit', 'ide.shutdown().then(() => { console.log("left", ide.hasActiveSessions()); process.exit(0); });'], ['process.exit', 'process.exit(0);'], ['an error nobody caught', 'throw new Error("on purpose");']]) {
    const child = spawn(process.execPath, ['-e', code(end)], { cwd: ROOT, env: process.env, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = ''; child.stdout.on('data', (d) => { out += d; });
    await new Promise((r) => { child.on('close', r); });
    const pids = [...numbers(out, 'k'), ...numbers(out, 'r')];
    assert.strictEqual(pids.length, 8, `${how}: ${out}`);
    assert.deepStrictEqual(running(pids), [], how);
    if (how.startsWith('shutdown')) assert.match(out, /left false/);
  }
});

test('kept terminals come from Rust too: scroll-back, a client that does not read, and one that is gone', rust, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ptyhost-'));
  const hc = createClient({ dir, nodeBin: process.execPath });
  let out = '';
  const r = await hc.create({ shellBin: '/bin/sh', shellArgs: ['-i'], cwd: dir, env, cols: 80, rows: 24, meta: {} }, { onData: (_id, d) => { out += d; } });
  try {
    assert.strictEqual(r.backend, 'rust-pty');
    hc.pause(r.id);
    hc.write(r.id, 'i=0; while [ $i -lt 90000 ]; do echo n$i; i=$((i+1)); done; echo all-$((1+1))\n');
    let at = -1; assert.ok(await until(async () => { const was = out.length; await sleep(300); at = out.length; return at > 0 && at === was; }));
    assert.ok(at < 400000, `${at} characters came although the window did not keep up`);
    await sleep(200);
    assert.strictEqual(out.length, at);
    // The window goes away (the app quits): the program goes on to its end and the last 256 K characters are kept.
    hc.disconnect();
    const hc2 = createClient({ dir, nodeBin: process.execPath });
    let back; assert.ok(await until(async () => { back = await hc2.attach(r.id, { onData() {} }); return back.buffer.includes('all-2'); }, 20000));
    assert.ok(back.buffer.length <= 262144 && back.buffer.length > 200000, `${back.buffer.length}`);
    assert.match(back.buffer, /n89998\r+\nn89999\r+\nall-2/);
    assert.match(back.buffer, /^n\d+\r+\n/, 'begins on a fresh line');
    hc2.write(r.id, 'trap "" HUP TERM; echo k=$$; sleep 300\n');
    assert.ok(await until(async () => (await hc2.attach(r.id, { onData() {} })).buffer.match(/k=\d+/)));
    assert.strictEqual(await hc2.shutdown(), true);
    assert.ok(await until(() => running([r.pid]).length === 0));
  } finally {
    const info = readHostInfo(dir);
    for (const pid of [info && info.pid, r.pid]) if (pid) try { process.kill(pid, 'SIGKILL'); } catch (_) {}
  }
});

test('the window decides how fast: flow control by what it has drawn', async () => {
  const seen = [];
  const f = ide.createOutputFlow({ set: (id, on) => seen.push([id, on]), high: 100, low: 50, stallMs: 60 });
  f.sent('old', 100000);
  assert.deepStrictEqual(seen, [], 'a page that never reports gets everything, as before');
  f.sent('a', 10); f.drawn('a', 10); f.sent('a', 100);
  assert.deepStrictEqual(seen, []);
  f.sent('a', 10);
  assert.deepStrictEqual(seen.splice(0), [['a', false]]);
  f.drawn('a', 40);
  assert.deepStrictEqual(seen, [], '70 are still ahead');
  f.drawn('a', 30);
  assert.deepStrictEqual(seen.splice(0), [['a', true]]);
  // A window that sleeps does not stop the program: after a while 50 more, then 100 more, ...
  f.sent('a', 61);
  assert.deepStrictEqual(seen.splice(0), [['a', false]]);
  await sleep(120);
  assert.deepStrictEqual(seen.splice(0), [['a', true]]);
  f.sent('a', 50);
  assert.deepStrictEqual(seen, []);
  f.sent('a', 1);
  assert.deepStrictEqual(seen.splice(0), [['a', false]]);
  await sleep(120);
  assert.deepStrictEqual(seen.splice(0), [['a', true]]);
  f.sent('a', 100);
  assert.deepStrictEqual(seen, []);
  // ... and once it has caught up it is watched as closely as at first.
  f.drawn('a', 252); f.sent('a', 101);
  assert.deepStrictEqual(seen.splice(0), [['a', false]]);
  f.drop('a'); f.drawn('a', 5); f.drop('a');
  assert.deepStrictEqual(seen.splice(0), [['a', true]], 'a terminal that is let go does not stay stopped');
  await sleep(80);
  assert.deepStrictEqual(seen, []);
  // the window reports what xterm has drawn, and the host side listens
  assert.match(fs.readFileSync(path.join(ROOT, 'src/ide/TerminalPanel.jsx'), 'utf8'), /term\.write\(chunk, \(\) => onDrawn\(chunk\.length\)\)/);
  assert.match(fs.readFileSync(path.join(ROOT, 'electron/preload.js'), 'utf8'), /idePtyAck: \(payload\) => ipcRenderer\.invoke\('ide:ptyAck', payload\)/);
});
