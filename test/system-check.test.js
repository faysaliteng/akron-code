'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46s: the startup system check, with injected fake values (no real machine reads).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const sc = require('../electron/system-check');

const GiB = sc.GiB;
const good = { platform: 'darwin', release: '27.2.0', osVersion: '27.2.1', totalMemBytes: 24 * GiB, freeDiskBytes: 200 * GiB, cpuCount: 10 };

test('a computer at or above every minimum gets no notice', () => {
  assert.deepEqual(sc.checkSystem(good), []);
  assert.equal(sc.formatNotice(sc.checkSystem(good)), '');
  // An "8 GB" machine that reports a little under 8 GiB still passes.
  assert.deepEqual(sc.checkSystem({ ...good, totalMemBytes: 7.7 * GiB, cpuCount: 4, freeDiskBytes: 2 * GiB }), []);
});

test('each value below the minimum is named once, with what is needed', () => {
  const p = sc.checkSystem({ ...good, totalMemBytes: 4 * GiB, freeDiskBytes: 1.2 * GiB, cpuCount: 2, osVersion: '11.7.10' });
  assert.deepEqual(p.map((x) => x.key), ['ram', 'disk', 'cpu', 'os']);
  assert.match(p[0].text, /^4 GB of memory \(8 GB is the minimum, 16 GB recommended\)$/);
  assert.match(p[1].text, /^1\.2 GB free disk space .*at least 2 GB/);
  assert.match(p[2].text, /^2 processor cores \(4 is the minimum\)$/);
  assert.match(p[3].text, /^macOS 11 \(macOS 13 or later is needed\)$/);
  const text = sc.formatNotice(p);
  assert.match(text, /^This computer is below Akron Code's minimum: 4 GB of memory/);
  assert.match(text, /will still run/);
});

test('unknown values never raise a notice', () => {
  assert.deepEqual(sc.checkSystem({ platform: 'linux', release: '', totalMemBytes: null, freeDiskBytes: null, cpuCount: 0 }), []);
  assert.deepEqual(sc.checkSystem({}), []);
});

test('macOS version comes from Electron, or from the Darwin kernel when Electron is missing', () => {
  assert.equal(sc.macVersionFromDarwin('21.6.0'), 12);
  assert.equal(sc.macVersionFromDarwin('24.1.0'), 15);
  assert.equal(sc.macVersionFromDarwin('25.0.0'), 26);
  assert.equal(sc.macVersionFromDarwin('20.6.0'), 11);
  assert.equal(sc.macVersionFromDarwin('x'), null);
  assert.deepEqual(sc.checkSystem({ ...good, osVersion: null, release: '20.6.0' }).map((x) => x.key), ['os']);
  assert.deepEqual(sc.checkSystem({ ...good, osVersion: null, release: '21.6.0' }).map((x) => x.key), ['os'], 'macOS 12: 1.9.0 needs 13.3');
  assert.deepEqual(sc.checkSystem({ ...good, osVersion: null, release: '22.4.0' }), []);
});

test('Windows: 10 and 11 pass, 8.1 does not', () => {
  const win = { ...good, platform: 'win32', osVersion: null };
  assert.deepEqual(sc.checkSystem({ ...win, release: '10.0.19045' }), []);
  assert.deepEqual(sc.checkSystem({ ...win, release: '10.0.26100' }), []);
  assert.deepEqual(sc.checkSystem({ ...win, release: '6.3.9600' }).map((x) => x.key), ['os']);
});

test('free disk is read from the nearest existing folder with an injected statfs', () => {
  const seen = [];
  const statfs = (d) => { seen.push(d); if (d !== path.resolve('/fake')) throw new Error('ENOENT'); return { bavail: 1000, bsize: 4096 }; };
  assert.equal(sc.freeDiskBytes('/fake/a/b', statfs), 4096000);
  assert.deepEqual(seen, [path.resolve('/fake/a/b'), path.resolve('/fake/a'), path.resolve('/fake')]);
  assert.equal(sc.freeDiskBytes('/x', () => { throw new Error('no'); }), null);
  assert.equal(sc.freeDiskBytes('', statfs), null);
  assert.equal(sc.freeDiskBytes('/fake', null), null);
});

test('runStartupCheck sends one notice when something is low, none when all is fine, and never throws', () => {
  const sent = [];
  const low = sc.runStartupCheck({ dataDir: '/d', read: () => ({ ...good, totalMemBytes: 4 * GiB }), send: (t) => sent.push(t) });
  assert.equal(low.length, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /4 GB of memory/);
  sc.runStartupCheck({ read: () => good, send: (t) => sent.push(t) });
  assert.equal(sent.length, 1, 'no notice for a computer that meets the minimum');
  assert.deepEqual(sc.runStartupCheck({ read: () => { throw new Error('boom'); }, send: () => { throw new Error('x'); } }), []);
  assert.deepEqual(sc.runStartupCheck({ read: () => ({ ...good, cpuCount: 1 }), send: () => { throw new Error('send failed'); } }), []);
});

test('readSystem returns real shapes on this machine (no notice is sent)', () => {
  const info = sc.readSystem({ dataDir: require('os').tmpdir() });
  assert.equal(info.platform, process.platform);
  assert.ok(info.totalMemBytes > 0);
  assert.ok(info.cpuCount > 0);
  assert.ok(info.freeDiskBytes === null || info.freeDiskBytes >= 0);
});

test('scheduleOnce: only the first window, after it loads and the delay, sends the notice; skipped in the cold-boot check', async () => {
  sc._resetForTests();
  const fakeWin = () => {
    const w = { sent: [], destroyed: false, handlers: {} };
    w.isDestroyed = () => w.destroyed;
    w.webContents = { once: (ev, fn) => { w.handlers[ev] = fn; }, send: (ch, text) => w.sent.push([ch, text]) };
    return w;
  };
  assert.equal(sc.scheduleOnce(fakeWin(), { env: { AKRON_COLD_BOOT_CHECK: '1' } }), false, 'cold-boot check: nothing scheduled');
  const a = fakeWin(); const b = fakeWin();
  const lowRead = () => ({ ...good, totalMemBytes: 4 * GiB });
  assert.equal(sc.scheduleOnce(a, { dataDir: '/tmp', delayMs: 5, env: {}, read: lowRead }), true);
  assert.equal(sc.scheduleOnce(b, { dataDir: '/tmp', delayMs: 5, env: {}, read: lowRead }), false, 'second window is not checked again');
  assert.equal(typeof a.handlers['did-finish-load'], 'function');
  assert.equal(a.sent.length, 0, 'nothing is sent before the page has loaded');
  a.handlers['did-finish-load']();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(a.sent.length, 1, 'exactly one notice');
  assert.equal(a.sent[0][0], 'akron:notice');
  assert.match(a.sent[0][1], /^This computer is below Akron Code's minimum: 4 GB of memory/);
  assert.equal(b.sent.length, 0);
  // A window closed before the delay ends gets nothing and nothing throws.
  sc._resetForTests();
  const c = fakeWin();
  sc.scheduleOnce(c, { delayMs: 5, env: {}, read: lowRead });
  c.handlers['did-finish-load'](); c.destroyed = true;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(c.sent.length, 0);
  sc._resetForTests();
});

test('main.js runs the check once after the window loads, and the preload forwards it to the notice toast', () => {
  const root = path.join(__dirname, '..');
  const main = fs.readFileSync(path.join(root, 'electron', 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8');
  assert.match(main, /require\('\.\/system-check'\)\.scheduleOnce\(win, \{ dataDir: /);
  assert.match(preload, /ipcRenderer\.on\('akron:notice'/);
  assert.match(preload, /const t = text\.slice\(0, 600\);/);
  const app = fs.readFileSync(path.join(root, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /d\.type === 'akron:notice'/, 'the page still listens for posted notices');
});

// Item 46s round 30 (5 Dec, 1.7.51): every page still said "the installed app is about 3.3 GB", measured on
// 1.7.43-1.7.47. Since 1.7.50 the Mac and Linux builds leave the agent CLIs out (1.3 GB, plus each CLI on
// first use). The pages state one size, the measured one, and the same minimums the startup check uses.
test('README, guide and download page state the measured install size and the checked minimums', () => {
  const root = path.join(__dirname, '..');
  // The website's pages are checked only where the website is (the owner's computer).
  const pages = ['README.md', 'docs/KNOWLEDGE-BASE.md', 'website/public/guide.html', 'website/public/readme.html', 'website/public/download.html']
    .filter((p) => !p.startsWith('website/') || fs.existsSync(path.join(__dirname, '..', p)));
  for (const p of pages) {
    const t = fs.readFileSync(path.join(root, p), 'utf8').replace(/<[^>]+>/g, ' ').replace(/[|\s]+/g, ' ');
    assert.doesNotMatch(t, /installed app (is|takes) about \d/, `${p} still gives a size from before 1.9.0`);
    assert.match(t, /installed app takes 241 MB \(Apple chip[,)]/, `${p} gives the measured size`);
    assert.match(t, /50 to 610 MB on the disk the first time you use it/, `${p} gives the size of the agent CLIs`);
    assert.ok(t.includes(`${sc.MIN.ramGiB} GB`) && t.includes(`${sc.MIN.recommendedRamGiB} GB`), `${p} states the memory minimum and recommendation`);
    assert.match(t, new RegExp(`macOS ${sc.MIN.macOS}\\b`), `${p} states macOS ${sc.MIN.macOS}`);
  }
  const req = fs.readFileSync(path.join(root, 'docs', 'SYSTEM-REQUIREMENTS.md'), 'utf8');
  assert.match(req, /Akron Code Demo\.app \(1\.7\.51\).*\| 1\.3 GB \|/);
  assert.match(req, /Akron Code\.app for a Mac with an Apple chip \(1\.9\.1.*\| 241 MB;/);
  assert.match(req, /Agent CLIs installed on first use .*\| 2\.4 GB:/);
});

// 46s hand round (5 Dec 20:13): on a fresh install the sign-in screen comes before the app, so the
// startup notice, posted 5 s after load, had no listener and was lost. The preload now keeps the
// main process's notices until the app collects them, and a notice already collected is not shown twice.
test('a startup notice sent while the sign-in screen shows reaches the app once it mounts, once', () => {
  const root = path.join(__dirname, '..');
  const pre = fs.readFileSync(path.join(root, 'electron', 'preload.js'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'src', 'App.jsx'), 'utf8');
  assert.match(pre, /const mainNotices = \[\];/);
  assert.match(pre, /mainNotices\.push\(t\);/);
  assert.match(pre, /postMessage\(\{ type: 'akron:notice', text: t, fromMain: true \}/);
  // Run the preload's take function as written.
  const src = pre.match(/takeMainNotices: (\(only\) => \{[^\n]*?\}), \/\/ 46s/)[1];
  const mainNotices = ['low disk', 'other'];
  const take = new Function('mainNotices', `return ${src};`)(mainNotices);
  assert.deepEqual(take('low disk'), ['low disk']);
  assert.deepEqual(take('low disk'), [], 'a notice is handed over once');
  assert.deepEqual(take(), ['other']);
  assert.deepEqual(take(), []);
  // The app collects on mount, and a posted notice shows only if it was still waiting.
  assert.match(app, /take\(\)\.forEach\(\(t\) => setNotice\(t\)\); \/\/ 46s/);
  assert.match(app, /\(!d\.fromMain \|\| take\(d\.text\)\.length\)/);
});
