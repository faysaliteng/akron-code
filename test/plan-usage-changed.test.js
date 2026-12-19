'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 84 F12 (hand test 4 Dec, 15:59): after a start the status bar kept the stored Antigravity figures
// ("32% · 41%") while the Environment panel already showed agy's fresh answer ("33% · 42%", stored 8 s
// after the start): the bar asked only when the window opened and every 30 s. New figures now tell the
// window at once. Fake accounts and CLIs only; nothing here reaches a real provider or ~/.autobot.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-pu84f12-'));
const prevHome = process.env.AUTOBOT_HOME;
process.env.AUTOBOT_HOME = HOME;
test.after(() => {
  if (prevHome === undefined) delete process.env.AUTOBOT_HOME; else process.env.AUTOBOT_HOME = prevHome;
  fs.rmSync(HOME, { recursive: true, force: true });
});

const pu = require('../electron/plan-usage');
const more = require('../electron/plan-usage-more');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('new figures tell the listeners; the same figures again tell nobody', () => {
  let told = 0;
  const off = pu.onChange(() => { told += 1; });
  const win = (used) => [{ name: 'weekly · Gemini', key: 'w', used, resetAtMs: 1_800_000_000_000, status: '' }];
  pu.recordEntry('antigravity:test', { label: 'antigravity', windows: win(0.41), source: 'agy-usage', at: 1 });
  assert.equal(told, 1, 'a first reading');
  pu.recordEntry('antigravity:test', { label: 'antigravity', windows: win(0.41), source: 'agy-usage', at: 2 });
  assert.equal(told, 1, 'only the time of the reading changed');
  pu.recordEntry('antigravity:test', { label: 'antigravity', windows: win(0.42), source: 'agy-usage', at: 3 });
  assert.equal(told, 2, '41% to 42%');
  pu.recordEntry('grok:test', { label: 'grok', windows: [], facts: { plan: 'SuperGrok' }, at: 4 });
  assert.equal(told, 3, 'facts without windows count too');
  off();
  pu.recordEntry('antigravity:test', { label: 'antigravity', windows: win(0.5), source: 'agy-usage', at: 5 });
  assert.equal(told, 3, 'a listener that left hears nothing');
  // A listener that throws does not stop the reading being kept.
  const offBad = pu.onChange(() => { throw new Error('closed window'); });
  assert.ok(pu.recordEntry('antigravity:test', { label: 'antigravity', windows: win(0.6), at: 6 }));
  offBad();
});

test('a changed CLI answer (Grok refused, gh needs the user scope) tells the window too', async () => {
  const which = (b) => `/bin/${b}`;
  const refusing = async (bin, args) => {
    if (bin.endsWith('grok')) return { ok: false, stdout: '', stderr: "Error: `grok usage` can't show your plan's usage here yet." };
    if (args[1] === 'user') return { ok: true, stdout: 'octo-cat\n', stderr: '' };
    return { ok: false, stdout: '', stderr: 'gh: This API operation needs the "user" scope.' };
  };
  let changed = 0;
  await more.refreshCliUsage({ record: () => {}, changed: () => { changed += 1; }, run: refusing, which, now: 5_000_000 });
  assert.equal(changed, 1, '"" "" became "refused" "scope"');
  await more.refreshCliUsage({ record: () => {}, changed: () => { changed += 1; }, run: refusing, which, now: 5_000_000, force: true });
  assert.equal(changed, 1, 'the same answers again');
  more._reset();
});

test('the window hears it: main sends it, the preload passes it on, and the three views ask again', () => {
  const ipc = read('electron', 'ipc', 'ipc-features-2.js');
  assert.match(ipc, /require\('\.\.\/plan-usage'\)\.onChange\(\(\) => \{\n {2}for \(const w of BrowserWindow\.getAllWindows\(\)\) \{\n {4}try \{ if \(!w\.isDestroyed\(\)\) w\.webContents\.send\('autobot:planUsageChanged'\); \} catch \(_\) \{\}/);
  assert.match(ipc, /more\.refreshCliUsage\(\{ record: pu\.recordEntry, [^\n]*, changed: pu\.notifyChanged \}\);/);
  const pre = read('electron', 'preload.js');
  assert.match(pre, /onPlanUsageChanged: \(cb\) => \{[\s\S]{0,160}ipcRenderer\.on\('autobot:planUsageChanged', h\);\n {4}return \(\) => ipcRenderer\.removeListener\('autobot:planUsageChanged', h\);/);
  for (const f of [['src', 'components', 'StatusBar.jsx'], ['src', 'components', 'chat', 'PlanUsageCard.jsx'], ['src', 'components', 'settings', 'PlanUsagePanel.jsx']]) {
    const src = read(...f);
    assert.match(src, /const off = api && api\.onPlanUsageChanged \? api\.onPlanUsageChanged\(load\) : null;/, f.join('/'));
    assert.match(src, /return \(\) => \{ alive = false; (?:clearInterval|clearVisibleInterval)\(t\); if \(off\) off\(\); \};/, `${f.join('/')} stops listening when it closes`);
  }
});

test('F13: the window gets the rows in one fixed order, whichever reading came last', () => {
  pu._reset();
  const win = (used) => [{ name: 'weekly', key: 'seven_day', used, resetAtMs: 1_800_000_000_000, status: '' }];
  pu.recordEntry('chatgpt:codex-cli', { windows: win(0.09), at: 1000 });
  pu.recordEntry('claude:claude-cli', { windows: win(0.28), at: 2000 });
  pu.recordEntry('antigravity:agy-cli', { windows: win(0.42), at: 3000 }); // the freshest (16:46:56 in the hand test)
  pu.recordEntry('kimi:platform', { windows: win(0.5), at: 4000 });
  pu.recordEntry('grok:cli', { windows: win(0.1), at: 3500 });
  const now = 5000;
  assert.deepEqual(pu.list(now).map((r) => r.account.split(':')[0]), ['kimi', 'grok', 'antigravity', 'claude', 'chatgpt'], 'the list itself stays freshest first');
  const order = () => pu.displayOrder(pu.list(now)).map((r) => r.account.split(':')[0]);
  assert.deepEqual(order(), ['claude', 'antigravity', 'chatgpt', 'grok', 'kimi']);
  pu.recordEntry('claude:claude-cli', { windows: win(0.29), at: 4500 }); // a Claude turn's reading
  assert.deepEqual(order(), ['claude', 'antigravity', 'chatgpt', 'grok', 'kimi'], 'a new reading moves nothing');
  pu.recordEntry('claude:me_example.com', { windows: [{ name: '5-hour', key: 'five_hour', used: 0.1, resetAtMs: 1_800_000_000_000, status: '' }], at: 4800 });
  assert.deepEqual(pu.displayOrder(pu.list(now)).map((r) => r.account).slice(0, 2), ['claude:me_example.com', 'claude:claude-cli'], 'two accounts of one vendor: freshest first');
  assert.deepEqual(pu.displayOrder(undefined), []);
  assert.match(read('electron', 'ipc', 'ipc-features-2.js'), /const rows = pu\.displayOrder\(pu\.list\(\)\)/, 'the window gets the ordered rows');
  pu._reset();
});
