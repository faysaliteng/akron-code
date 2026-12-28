'use strict';
require('./helpers/seal');
const { test } = require('node:test'); const assert = require('node:assert'); const fs = require('fs'); const os = require('os'); const path = require('path'); const { EventEmitter } = require('events');
const { readShot, folder, fileFor, said, createShots, told, brief } = require('../src/shots'); const { createBadge, createSign } = require('../src/badge'); const { createManagers } = require('../src/managers'); const { computer } = require('./helpers/computer');
const { readLine } = require('../src/hand-lines'); const wait = (ms) => new Promise((r) => { setTimeout(r, ms); });

test('the line says which part, how long and by which name; talk about a picture is no such line', () => {
  assert.deepEqual(readShot('picture', '300 200 > 900 600 | "Sales: by month"'), { film: false, title: 'Sales: by month', path: [[300, 200], [900, 600]] }); assert.deepEqual(readShot('picture', ''), { film: false }); assert.deepEqual(readShot('picture', 'of the whole screen'), { film: false, screen: true });
  assert.deepEqual(readShot('film', 'for 1.5 seconds 10 20 to 300 400'), { film: true, ms: 1500, path: [[10, 20], [300, 400]] }); assert.deepEqual(readShot('film', '10 min'), { film: true, ms: 120000 }); assert.deepEqual(readShot('film', 'start of Player | Boat'), { film: true, on: 'start', name: 'Player', title: 'Boat' }); assert.deepEqual(readShot('film', 'stop'), { film: true, on: 'stop' });
  assert.deepEqual(readLine('picture of Sales chart | Chart').steps, [{ action: 'picture', name: 'Sales chart', title: 'Chart' }]); assert.deepEqual(readLine('film 3 s 1 2 > 30 40').steps, [{ action: 'film', ms: 3000, path: [[1, 2], [30, 40]] }]);
  for (const l of ['picture Sales chart', 'picture "Sales chart"', 'picture of Sales chart']) assert.equal(readLine(l).steps[0].name, 'Sales chart', l); assert.equal(readLine('film 3 s Boat').steps[0].name, 'Boat');
  for (const t of ['Picture 5 is on the screen.', 'picture 5 is there', 'film it', 'film', 'film 0 s', 'picture of 5 boats', 'Film stop', 'picture is in the mail now', 'picture taken', 'film it 3 s', 'picture 80 102 > here']) { const x = readLine(t); assert.ok(!x || !x.steps || !x.steps.length, t); }
});

test('the file: the user\'s own folder for pictures, the name they gave, and never over another file', () => {
  assert.equal(folder({ platform: 'darwin', home: '/Users/alice' }), '/Users/alice/Pictures/SwoopDive');
  assert.equal(folder({ platform: 'win32', home: 'C:\\Users\\alice', env: { OneDrive: 'C:\\Users\\alice\\OneDrive' }, exists: (p) => p.endsWith('OneDrive\\Pictures') }), 'C:\\Users\\alice\\OneDrive\\Pictures\\SwoopDive'); assert.equal(folder({ platform: 'win32', home: 'C:\\Users\\alice', env: { OneDrive: 'C:\\x' }, exists: () => false }), 'C:\\Users\\alice\\Pictures\\SwoopDive');
  assert.equal(folder({ platform: 'linux', home: '/home/alice', env: {}, read: () => 'XDG_MUSIC_DIR="$HOME/Musik"\nXDG_PICTURES_DIR="$HOME/Bilder"\n' }), '/home/alice/Bilder/SwoopDive'); assert.equal(folder({ platform: 'linux', home: '/home/alice', env: {}, read: () => { throw new Error('none'); } }), '/home/alice/Pictures/SwoopDive');
  const now = new Date(2026, 11, 28, 3, 4, 5); const f = (o) => fileFor({ dir: '/p', ending: 'png', now, exists: () => false, platform: 'darwin', ...o }); assert.equal(f({}), '/p/Picture 2026-12-28 03.04.05.png'); assert.equal(f({ title: '../../etc/pass:wd.png' }), '/p/etc pass wd.png'); assert.equal(f({ title: 'বিক্রি ২০২৬' }), '/p/বিক্রি ২০২৬.png'); assert.equal(f({ title: 'CON' }), '/p/CON 1.png');
  assert.equal(f({ title: 'Boat', exists: (p) => ['/p/Boat.png', '/p/Boat 2.png'].includes(p) }), '/p/Boat 3.png');
  assert.equal(said('/Users/alice/Pictures/SwoopDive/a.png', { platform: 'darwin', home: '/Users/alice' }), '~/Pictures/SwoopDive/a.png'); assert.equal(said('C:\\Users\\alice\\Pictures\\a.png', { platform: 'win32', home: 'C:\\Users\\alice' }), '%USERPROFILE%\\Pictures\\a.png'); assert.equal(said('/Volumes/x/a.png', { home: '/Users/alice' }), '/Volumes/x/a.png');
});

/** A helper that is made up: it keeps what it is told, and answers. */
function helper() {
  const all = []; const spawnFn = (bin, args) => { const c = new EventEmitter(); const io = () => Object.assign(new EventEmitter(), { unref() {} }); c.args = args; c.stdout = io(); c.stdin = Object.assign(io(), { write: (l) => { c.said.push(l === 'stop\n' ? 'stop' : JSON.parse(l)); return true; }, end() {} }); c.said = []; c.kill = () => { c.killed = true; }; c.unref = () => {}; c.tell = (o) => c.stdout.emit('data', `${JSON.stringify(o)}\n`); all.push(c); if (args[0] === '--badge') setImmediate(() => c.tell({ evt: 'ready', pid: 77, ui: 1 })); return c; };
  return { all, spawnFn };
}
test('on Linux a process of its own takes it, and ends the film when it is told to', async () => {
  const h = helper(); const b = createBadge({ binPath: '/h', spawnFn: h.spawnFn, platform: 'linux' }); b.show('x'); await b.ready(); let going = 0;
  const p = b.shoot({ film: true, seconds: 60, out: '/a.mp4' }, { onGoing: () => { going++; } }); await wait(5); const c = h.all[1]; assert.deepEqual([c.args, c.said], [['--shoot'], [{ film: true, seconds: 60, out: '/a.mp4' }]]);
  assert.match((await b.shoot({})).error, /still being taken/); c.tell({ evt: 'going' }); assert.equal(going, 1); b.cut(); assert.equal(c.said[1], 'stop'); c.tell({ ok: true, seconds: 1.2 }); assert.deepEqual(await p, { ok: true, seconds: 1.2 });
  const q = b.shoot({ out: '/b.png' }); await wait(5); h.all[2].emit('exit', 1); assert.deepEqual(await q, { ok: false, error: 'the helper has ended' }); const n = b.shoot({ out: '/c.png' }); await wait(5); h.all[3].tell({ ok: true }); assert.equal((await n).ok, true, 'the next one is taken'); b.hide();
});
test('on a Mac the helper that watches the screen takes it, beside what else it does, and no new one takes its place meanwhile', async () => {
  const { createHelperClient } = require('../src/helper-client'); const { createMacNative } = require('../src/native-mac'); const h = helper(); const native = createMacNative({ helper: createHelperClient({ platform: 'darwin', binPath: '/h', spawnFn: h.spawnFn }) }); let going = 0; const c = () => h.all[0]; const id = (cmd) => c().said.filter((x) => x.cmd === cmd).pop().id;
  const p = native.shoot({ film: true, seconds: 60, out: '/a.mp4' }, { onGoing: () => { going++; } }); await wait(5); assert.equal(c().said[0].cmd, 'shoot'); const k = native.key({ combo: 'cmd+v' }); await wait(5); assert.equal(c().said.length, 2, 'the key does not wait for it'); c().tell({ id: id('key'), ok: true }); await k;
  c().tell({ id: id('shoot'), ok: true, going: true }); await wait(5); assert.equal(going, 1); const s = native.watchStop(); await wait(5); c().tell({ id: id('watch_stop'), ok: true, stopped: true }); await s; assert.equal(h.all.length, 1, 'the film goes on'); const cut = native.shootCut(); await wait(5); c().tell({ id: id('shoot_cut'), ok: true }); await cut;
  c().tell({ id: id('shoot_end'), ok: true, seconds: 1.2 }); assert.equal((await p).seconds, 1.2); const q = native.shoot({ out: '/b.png' }); await wait(5); c().tell({ id: id('shoot'), ok: false, error: 'the screen is locked' }); assert.equal((await q).error, 'the screen is locked');
});
test('on Windows the sign\'s own process takes it, and what it draws stays as it is', async () => {
  const h = helper(); const b = createBadge({ binPath: 'h', spawnFn: h.spawnFn, platform: 'win32' }); b.show('x'); await b.ready(); const p = b.shoot({ film: true, seconds: 9 }); await wait(5); const c = h.all[0]; assert.equal(h.all.length, 1);
  assert.deepEqual(c.said.at(-1), { shoot: { film: true, seconds: 9 } }); b.cut(); assert.deepEqual(c.said.at(-1), { cut: true }); c.tell({ evt: 'shot', ok: true, clip: true }); assert.deepEqual(await p, { ok: true, clip: true }); const q = b.shoot({}); await wait(5); c.emit('exit', 1); assert.equal((await q).ok, false); b.hide();
});

test('a job takes the part between two corners, a thing by its name or the window in front, and leaves out what stays hidden', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-')); const took = []; const hud = { shoot: async (a) => { took.push(a); return { ok: true, clip: true, width: 10, height: 20, bytes: 2048 }; }, cut: () => {} };
  const pc = computer({ controls: [{ kind: 'button', label: 'Save', x: 100, y: 100, w: 80, h: 30 }], deps: { hud, shotsTo: { dir }, ownPid: 5, excludeBundle: 'com.example.host' }, native: { hidden: () => ['com.example.keeper'] } }); await pc.begin('Take a picture for me');
  const a = await pc.do('picture', { path: [[200, 150], [20, 30]], title: 'Part' }); assert.equal(a.ok, true, JSON.stringify(a)); assert.match(a.note, /The picture \(10 × 20, 2 KB\) lies in the clipboard: key (?:cmd|ctrl)\+v puts it where the text cursor stands\. Its file, .*Part\.png$/);
  const { x, y, w, h } = took[0].area; assert.ok(w > 0 && h > 0 && x < x + w && y < y + h); assert.deepEqual([took[0].film, took[0].hide, took[0].own, took[0].excludeBundle, path.basename(took[0].out)], [false, ['com.example.keeper'], [5], 'com.example.host', 'Part.png']);
  assert.equal((await pc.do('picture', { name: 'Save' })).ok, true); assert.deepEqual([took[1].area.w, took[1].area.h], [80, 30]); assert.equal((await pc.do('picture', {})).ok, true); assert.ok(took[2].area.w > 100);
  const out = await pc.do('picture', { path: [[-50, 0], [40, 40]] }); assert.equal(out.ok, false); assert.match(out.reason, /corner/); const no = await pc.do('picture', { name: 'Nothing of that name' }); assert.equal(no.ok, false); assert.match(no.reason, /corners/); assert.equal(took.length, 3); fs.rmSync(dir, { recursive: true });
});
test('a film: so long, or while the next steps are done; it says what went wrong, and there is only one at a time', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-')); let end = null; let cuts = 0; const took = []; const hud = { shoot: (a, o) => { took.push(a); return new Promise((res) => { o.onGoing(); end = res; if (a.seconds < 5) res({ ok: true, clip: true, seconds: a.seconds, bytes: 3e6 }); }); }, cut: () => { cuts++; end({ ok: true, clip: true, seconds: 1.5, bytes: 3e6 }); } };
  const pc = computer({ controls: [{ kind: 'button', label: 'Save', x: 100, y: 100, w: 80, h: 30 }], deps: { hud, shotsTo: { dir } } }); await pc.begin('Film it'); const path2 = [[10, 10], [200, 150]];
  const a = await pc.do('film', { ms: 3000, path: path2 }); assert.match(a.note, /The film \(3 s, 2\.9 MB\) lies in the clipboard as a file: .*attachment/); assert.equal(took[0].seconds, 3); assert.match((await pc.do('film', { on: 'stop' })).reason, /nothing is being filmed/);
  assert.match((await pc.do('film', { on: 'start', path: path2 })).note, /until film stop/); assert.equal((await pc.do('click', { name: 'Save' })).ok, true, 'the hands go on'); assert.match((await pc.do('picture', {})).reason, /film stop/); const b = await pc.do('film', { on: 'stop' }); assert.match(b.note, /1\.5 s/); assert.equal(cuts, 1);
  hud.shoot = async () => ({ ok: false, error: 'the screen is locked' }); assert.match((await pc.do('film', { ms: 1000 })).reason, /was not taken: the screen is locked/); assert.match((await pc.do('film', { on: 'start' })).reason, /locked/); fs.rmSync(dir, { recursive: true });
});
test('the sign hands it on, the hidden programs are told, and a host without it says so', async () => {
  const s = createSign({ show() {}, shoot: async (a) => a, cut() {}, hide() {}, pid: () => 0 }); assert.deepEqual(await s.hud.shoot({ x: 1 }), { x: 1 }); let on = true; const m = createManagers({ platform: 'darwin', on: () => on }); const n = m.wrap({ tree: async () => ({}) }); assert.ok(n.hidden().length > 5); on = false; assert.deepEqual(n.hidden(), []);
  const pc = computer({ controls: [] }); await pc.begin('x'); assert.match((await pc.do('picture', {})).reason, /cannot take pictures/); assert.equal(brief({ film: true, ms: 3000, title: 'Boat' }), 'film 3 s "Boat"'); assert.equal(brief({ film: false }), 'picture'); assert.match(told({ clip: false, bytes: 10, said: '~/a.png', width: 1, height: 1 }), /is saved, but the clipboard/);
  const r = await createShots({ shoot: async () => ({ ok: true, file: '/q/x.mp4', bytes: 1 }), dir: '/q', make: () => {}, exists: () => false, platform: 'linux' }).take({ film: true, ms: 1000 }); assert.equal(r.file, '/q/x.mp4', 'the helper may have chosen another kind of film');
});
