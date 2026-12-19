'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46f: a "finished" push alert per run — per-chat bell, automation option and the
// Settings default (off / long runs only / every run). No network: every push goes to a
// stub transport, and every file lives under a temp AUTOBOT_HOME.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-46f-'));
process.env.AUTOBOT_HOME = HOME;

const { test, after } = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.join(__dirname, '..');
const fin = require('../electron/run-finish-alert');
const push = require('../electron/push-channels');

after(() => { try { fs.rmSync(HOME, { recursive: true, force: true }); } catch (_) {} });

let n = 0;
function rig(events = {}) {
  const dir = path.join(HOME, `case-${++n}`);
  fs.mkdirSync(dir, { recursive: true });
  const pushStorePath = path.join(dir, 'push-channels.json');
  const chatStorePath = path.join(dir, 'finish-alerts.json');
  push.saveConfig({ enabled: true, ntfy: { enabled: true, topicUrl: 'https://ntfy.invalid/akron-test' }, webhook: { enabled: true, url: 'https://hooks.invalid/akron', secret: 'k' }, events }, pushStorePath);
  const sent = [];
  const deps = {
    push,
    pushStorePath,
    chatStorePath,
    send: {
      storePath: pushStorePath,
      rateLimiter: push.createRateLimiter({ maxPerWindow: 100, windowMs: 60000 }),
      transportFn: async (url, headers, body) => { sent.push({ url, headers, body }); return { ok: true, status: 200 }; },
    },
  };
  return { deps, sent, chatStorePath, pushStorePath };
}

const reply = (text) => [
  { role: 'user', content: 'PRIVATE-PROMPT refactor /Users/someone/secret-project please' },
  { role: 'assistant', content: [{ type: 'text', text }] },
];

test('the default reads from the push config; a config from before 46f keeps its meaning', async () => {
  assert.equal(fin.finishModeOf({}), 'long');
  assert.equal(fin.finishModeOf({ events: { longRuns: true } }), 'long');
  assert.equal(fin.finishModeOf({ events: { longRuns: false } }), 'off');
  assert.equal(fin.finishModeOf({ events: { finishMode: 'every', longRuns: false } }), 'every');
  assert.equal(fin.finishModeOf({ events: { finishMode: 'bogus' } }), 'long');
  const ui = await import(pathToFileURL(path.join(ROOT, 'src/utils/finishAlert.js')).href);
  for (const cfg of [{}, { events: { longRuns: false } }, { events: { finishMode: 'every' } }, { events: { finishMode: 'off', longRuns: true } }]) {
    assert.equal(ui.finishModeOf(cfg), fin.finishModeOf(cfg), 'Settings and the main process read the same mode');
  }
  assert.deepEqual(ui.finishModePatch('off', { events: { permissions: true } }).events, { permissions: true, finishMode: 'off', longRuns: false });
  assert.equal(ui.finishModePatch('every', {}).events.longRuns, true);
  assert.equal(ui.finishModePatch('nonsense', {}).events.finishMode, 'long');
});

test('who gets an alert: bell, default mode, 30 s rule, and Stop', () => {
  assert.equal(fin.shouldAlert({ mode: 'long', elapsedMs: 29999 }), false);
  assert.equal(fin.shouldAlert({ mode: 'long', elapsedMs: 30000 }), true, 'the old 30 s rule stays the default');
  assert.equal(fin.shouldAlert({ mode: 'every', elapsedMs: 10 }), true);
  assert.equal(fin.shouldAlert({ mode: 'off', elapsedMs: 600000 }), false);
  assert.equal(fin.shouldAlert({ mode: 'off', elapsedMs: 10, asked: true }), true, 'the chat bell beats an Off default');
  assert.equal(fin.shouldAlert({ mode: 'every', elapsedMs: 90000, asked: true, cancelled: true }), false, 'a run the user stopped sends nothing');
});

test('the bell is remembered per chat, privately, and can be turned off', () => {
  const storePath = path.join(HOME, 'bell', 'finish-alerts.json');
  assert.equal(fin.getChatAlert('c1', { storePath }), false);
  assert.equal(fin.setChatAlert('c1', true, { storePath }).ok, true);
  fin.setChatAlert('c2', true, { storePath });
  assert.equal(fin.getChatAlert('c1', { storePath }), true);
  assert.equal(fin.getChatAlert('c3', { storePath }), false);
  fin.setChatAlert('c1', false, { storePath });
  assert.equal(fin.getChatAlert('c1', { storePath }), false);
  assert.equal(fin.getChatAlert('c2', { storePath }), true, 'other chats keep their choice');
  if (process.platform !== 'win32') assert.equal(fs.statSync(storePath).mode & 0o777, 0o600);
  assert.equal(fin.setChatAlert('', true, { storePath }).ok, false);
  assert.equal(fin.getChatAlert(null, { storePath }), false);
  fs.writeFileSync(storePath, '{not json');
  assert.equal(fin.getChatAlert('c2', { storePath }), false, 'a damaged file reads as "no bell", never throws');
});

test('the alert names the chat, says finished or failed, and carries one short clean line', () => {
  const ok = fin.buildFinishAlert({ title: 'Fix login redirect', ok: true, elapsedMs: 75000, summary: '## Done\n\n**Fixed** the [redirect](https://x.invalid/a) loop in `auth.js`.\nMore detail here.' });
  assert.equal(ok.kind, 'finished');
  assert.equal(ok.title, 'Akron Code · Finished');
  assert.equal(ok.body, 'Chat “Fix login redirect” finished in 1m 15s.\nDone');
  const bad = fin.buildFinishAlert({ title: 'x'.repeat(200), ok: false, elapsedMs: 4000, summary: 'Rate limited by the provider. Try again in a minute.' });
  assert.equal(bad.kind, 'failed');
  assert.equal(bad.title, 'Akron Code · Failed');
  assert.match(bad.body, /^Chat “x{59}…” failed after 4s\.\nRate limited by the provider/);
  const code = fin.buildFinishAlert({ title: '', ok: true, elapsedMs: 0, summary: '```js\nconst token = "abc";\n```\nAll tests pass.' });
  assert.equal(code.body, 'Chat “Untitled chat” finished in 0s.\nAll tests pass.', 'code blocks never travel');
  assert.ok(fin.firstLine('y'.repeat(500)).length <= 110);
  assert.equal(fin.fmtDuration(3725000), '1h 02m');
  assert.equal(fin.lastReplyText(reply('Answer')), 'Answer');
  assert.equal(fin.lastReplyText([{ role: 'assistant', content: 'A' }, { role: 'assistant', content: [{ type: 'tool_use' }] }]), 'A');
});

// The ntfy Title header carries non-ASCII titles as an RFC 2047 encoded word (hunt 58): decoded here.
const ntfyTitle = (h) => { const m = /^=\?UTF-8\?B\?([A-Za-z0-9+/=]*)\?=$/.exec(String(h)); return m ? Buffer.from(m[1], 'base64').toString('utf8') : h; };

test('a chat run: default long-runs-only keeps today\'s behaviour', async () => {
  const { deps, sent } = rig();
  const short = await fin.afterChatRun({ convId: 'a', title: 'Quick question', elapsedMs: 5000, outcome: { ok: true, messages: reply('Yes.') }, deps });
  assert.equal(short.skipped, 'not_wanted');
  assert.equal(sent.length, 0);
  const long = await fin.afterChatRun({ convId: 'a', title: 'Big refactor', elapsedMs: 45000, outcome: { ok: true, messages: reply('Refactor complete; 12 files changed.') }, deps });
  assert.equal(long.ok, true);
  assert.equal(sent.length, 2, 'ntfy and webhook');
  const ntfy = sent.find((s) => s.url.includes('ntfy'));
  assert.equal(ntfyTitle(ntfy.headers.Title), 'Akron Code · Finished'); // hunt 58: non-ASCII goes RFC 2047-encoded
  assert.equal(ntfy.body, 'Chat “Big refactor” finished in 45s.\nRefactor complete; 12 files changed.');
  const hook = JSON.parse(sent.find((s) => s.url.includes('hooks')).body);
  assert.equal(hook.kind, 'finished');
  for (const s of sent) assert.ok(!/PRIVATE-PROMPT|secret-project/.test(s.body), 'the prompt never leaves the computer');
});

test('a chat run: the bell asks for every run, even a 1 s one, and even with the default Off', async () => {
  const { deps, sent, chatStorePath } = rig({ finishMode: 'off', longRuns: false });
  await fin.afterChatRun({ convId: 'b', title: 'Off chat', elapsedMs: 120000, outcome: { ok: true, messages: reply('Done') }, deps });
  assert.equal(sent.length, 0, 'Off means off');
  fin.setChatAlert('b', true, { storePath: chatStorePath });
  await fin.afterChatRun({ convId: 'b', title: 'Off chat', elapsedMs: 1000, outcome: { ok: true, messages: reply('Done') }, deps });
  assert.equal(sent.length, 2);
  await fin.afterChatRun({ convId: 'b', title: 'Off chat', elapsedMs: 1000, outcome: { ok: true, messages: reply('Done') }, cancelled: true, deps });
  assert.equal(sent.length, 2, 'Stop sends nothing');
});

test('a chat run: Every run, and a failure says so with the error line', async () => {
  const { deps, sent } = rig({ finishMode: 'every' });
  await fin.afterChatRun({ convId: 'c', title: 'Deploy', elapsedMs: 2000, outcome: { ok: false, error: 'The model provider is unreachable.\nstack...' }, deps });
  assert.equal(sent.length, 2);
  const ntfy = sent.find((s) => s.url.includes('ntfy'));
  assert.equal(ntfyTitle(ntfy.headers.Title), 'Akron Code · Failed'); // hunt 58: non-ASCII goes RFC 2047-encoded
  assert.equal(ntfy.body, 'Chat “Deploy” failed after 2s.\nThe model provider is unreachable.');
  assert.equal(JSON.parse(sent.find((s) => s.url.includes('hooks')).body).kind, 'failed');
  const none = await fin.afterChatRun({ convId: 'c', title: 'Deploy', elapsedMs: 2000, outcome: undefined, deps });
  assert.equal(none.skipped, 'not_wanted', 'a turn that never reported an outcome sends nothing');
});

test('nothing is sent while push is switched off, and errors never escape', async () => {
  const { deps, sent, pushStorePath } = rig({ finishMode: 'every' });
  push.saveConfig({ enabled: false }, pushStorePath);
  const r = await fin.afterChatRun({ convId: 'd', title: 'T', elapsedMs: 1, outcome: { ok: true }, deps });
  assert.equal(r.skipped, 'disabled');
  assert.equal(sent.length, 0);
  const boom = await fin.afterChatRun({ convId: 'd', outcome: { ok: true }, deps: { ...deps, push: { loadConfig() { throw new Error('disk gone'); } } } });
  assert.equal(boom.ok, false);
  assert.match(boom.error, /disk gone/);
});

test('an automation: its own option sends after every run; quiet hours hold only successes', async () => {
  const { deps, sent } = rig();
  await fin.afterAutomationRun({ task: { name: 'Nightly tests', pushAlert: false }, ok: true, elapsedMs: 90000, output: 'All green', deps });
  assert.equal(sent.length, 0, 'without the option, long-runs-only does not start pushing automations');
  await fin.afterAutomationRun({ task: { name: 'Nightly tests', pushAlert: true }, ok: true, elapsedMs: 3000, output: '**All green** (212 tests)', deps });
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body, 'Automation “Nightly tests” finished in 3s.\nAll green (212 tests)');
  const held = await fin.afterAutomationRun({ task: { name: 'Nightly tests', pushAlert: true }, ok: true, elapsedMs: 3000, output: 'x', quiet: true, deps });
  assert.equal(held.skipped, 'quiet_hours');
  await fin.afterAutomationRun({ task: { name: 'Nightly tests', pushAlert: true }, ok: false, elapsedMs: 3000, error: 'npm test exited 1', quiet: true, deps });
  assert.equal(sent.length, 4, 'a failure still gets through quiet hours');
  assert.match(sent[2].body, /^Automation “Nightly tests” failed after 3s\.\nnpm test exited 1$/);
  const every = rig({ finishMode: 'every' });
  await fin.afterAutomationRun({ task: { name: 'Digest' }, ok: true, elapsedMs: 100, output: 'ok', deps: every.deps });
  assert.equal(every.sent.length, 2, 'an Every run default covers automations too');
});

test('IPC: the bell reads and saves per chat and reports whether a channel is ready', async () => {
  const handlers = {};
  fin.registerIpc({ handle: (ch, fn) => { handlers[ch] = fn; } });
  assert.ok(handlers['autobot:finishAlertGet'] && handlers['autobot:finishAlertSet']);
  const g0 = await handlers['autobot:finishAlertGet']({}, 'ipc-chat');
  assert.deepEqual(g0, { ok: true, on: false, mode: 'long', pushReady: false });
  const s1 = await handlers['autobot:finishAlertSet']({}, 'ipc-chat', true);
  assert.equal(s1.ok, true);
  assert.equal(s1.on, true);
  assert.ok(fs.existsSync(path.join(HOME, 'finish-alerts.json')), 'kept under AUTOBOT_HOME');
  push.saveConfig({ enabled: true, telegram: { enabled: true, botToken: 't', chatId: '1' }, events: { finishMode: 'every' } }, path.join(HOME, 'push-channels.json'));
  const g1 = await handlers['autobot:finishAlertGet']({}, 'ipc-chat');
  assert.deepEqual(g1, { ok: true, on: true, mode: 'every', pushReady: true });
  const bad = await handlers['autobot:finishAlertSet']({}, '', true);
  assert.equal(bad.ok, false);
});

test('wiring: chat runs, automations, the composer bell and the Settings picker', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const main = read('electron/main.js');
  assert.ok(main.split('\n').length < 1600, 'main.js stays under 1600 lines');
  assert.ok(!/Long Run Complete|elapsedMs >= 30000/.test(main), 'the 30 s rule moved into run-finish-alert.js');
  assert.match(main, /require\('\.\/run-finish-alert'\)\.afterChatRun\(\{ convId, title, elapsedMs: Date\.now\(\) - runStartedMs, outcome: runEntry\.finished/);
  assert.match(main, /runEntry\.finished = \{ ok: true, messages: finalMessages \}/);
  assert.match(main, /runEntry\.finished = \{ ok: false, error: message \}/);
  assert.ok(read('src/App.jsx').split('\n').length <= 3492, 'App.jsx gains no lines (3492 split lines at 17e7eff1)');
  assert.equal((read('src/App.jsx').match(/queued=\{filterQueueForConv\(queued, activeId\)\} convId=\{activeId\}/g) || []).length, 2, 'both composers know their chat');
  assert.match(read('electron/ipc/ipc-runtimes.js'), /run-finish-alert'\)\.afterAutomationRun\(\{ task, ok, elapsedMs: completedAt - startedAt/);
  assert.match(read('electron/ipc/ipc-features.js'), /run-finish-alert'\)\.registerIpc\(ipcMain\)/);
  const preload = read('electron/preload.js');
  assert.match(preload, /finishAlertGet: \(convId\) => ipcRenderer\.invoke\('autobot:finishAlertGet', convId\)/);
  assert.match(preload, /finishAlertSet: \(convId, on\) => ipcRenderer\.invoke\('autobot:finishAlertSet', convId, on\)/);
  const bar = read('src/components/chat/InputBarView.jsx');
  assert.match(bar, /<FinishAlertBell convId=\{convId\} streaming=\{streaming\} openSettings=\{openSettings\} \/>/);
  const bell = read('src/components/chat/FinishAlertBell.jsx');
  assert.match(bell, /Tell me when this finishes/);
  assert.match(bell, /createPendingBell\(\)/, 'a new chat can ask before its first message');
  const settings = read('src/components/settings/SettingsSections.jsx');
  assert.match(settings, /data-testid="finish-alert-mode"/);
  for (const label of ['Off', 'Long runs only (30 s or more)', 'Every run']) assert.ok(settings.includes(`>${label}</option>`), label);
  assert.match(read('src/components/AutomationsView.jsx'), /Send a &ldquo;finished&rdquo; alert after every run/);
  const css = read('src/styles/finish-alert.css');
  assert.ok(!/#[0-9a-f]{3,6}\b/i.test(css.replace(/\.finish-bell\.no-channel[^}]*\}/g, '')), 'colours come from the theme variables (only the amber "no channel" dot is fixed)');
});

test('a bell set in a brand-new chat goes to the chat that draft becomes, and to no other chat', async () => {
  const ui = await import(pathToFileURL(path.join(ROOT, 'src/utils/finishAlert.js')).href);
  const target = new EventTarget();
  const saved = [];
  const bell = ui.createPendingBell();
  const off = ui.wirePendingBell(target, bell, async (id, on) => { saved.push([id, on]); return { ok: true }; });
  const created = (convId) => target.dispatchEvent(new CustomEvent(ui.DRAFT_CREATED_EVENT, { detail: { convId } }));

  // 1. Set in the draft, then the draft is sent: saved for exactly that new chat, once.
  bell.set(true);
  created('new-1');
  await bell.settled();
  assert.deepEqual(saved, [['new-1', true]]);
  assert.equal(bell.on, false, 'used up');
  created('new-2');
  await bell.settled();
  assert.deepEqual(saved, [['new-1', true]], 'a later new chat does not inherit it');

  // 2. Set in the draft, then the user opens an existing chat: dropped (the component clears on a chat switch).
  bell.set(true);
  bell.clear();
  created('new-3');
  await bell.settled();
  assert.deepEqual(saved, [['new-1', true]]);

  // 3. Set in the draft, then "New chat" starts another draft before sending: dropped.
  bell.set(true);
  target.dispatchEvent(new Event(ui.NEW_CHAT_EVENT));
  assert.equal(bell.on, false);
  created('new-4');
  await bell.settled();
  assert.deepEqual(saved, [['new-1', true]]);

  // 4. Turned on and back off in the draft: nothing saved.
  bell.set(true); bell.set(false);
  created('new-5');
  assert.deepEqual(saved, [['new-1', true]]);

  // A failing save never throws out of the event.
  const bell2 = ui.createPendingBell();
  ui.wirePendingBell(target, bell2, async () => { throw new Error('ipc gone'); });
  bell2.set(true);
  created('new-6');
  assert.equal(await bell2.settled(), null);
  off();
  bell.set(true);
  created('new-7');
  assert.equal(bell.on, true, 'unsubscribed listeners no longer act');
  assert.doesNotThrow(() => ui.wirePendingBell(null, bell, () => {})());
});

test('wiring: App announces a draft becoming a chat and a new chat; the bell clears on a chat switch', () => {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  const app = read('src/App.jsx');
  assert.match(app, /if \(isNewConv\) \{ convId = uid\(\); window\.dispatchEvent\(new CustomEvent\('akron:draft-chat-created', \{ detail: \{ convId \} \}\)\); \}/);
  assert.match(app, /setActiveId\(null\); window\.dispatchEvent\(new Event\('akron:new-chat'\)\);/);
  const bell = read('src/components/chat/FinishAlertBell.jsx');
  assert.match(bell, /if \(prevId\.current !== convId\) pendingBell\.clear\(\);/);
  assert.match(bell, /await pendingBell\.settled\(\);/, 'the new chat reads its bell after the save');
  assert.match(bell, /if \(!convId\) \{ pendingBell\.set\(next\); \}/);
  assert.ok(!/pendingForNewChat/.test(bell), 'the old module flag is gone');
});

test('locales: every new string is in en.json and translated (not copied) in each language; old labels removed', () => {
  const dir = path.join(ROOT, 'src', 'locales');
  const en = JSON.parse(fs.readFileSync(path.join(dir, 'en.json'), 'utf8'));
  const keys = [
    '“Finished” alerts',
    'Which runs end with an alert: the chat’s title, succeeded or failed, and one short line. The bell beside a chat’s message box, and an automation’s own option, ask for every run of that one.',
    'Deliver rate-limited permission, “finished”, and stuck-session alerts cleanly.',
    'Long runs only (30 s or more)',
    'Every run',
    'Send a “finished” alert after every run (ntfy · Telegram · webhook)',
    'Tell me when this finishes',
    'Finished alert on for this chat',
    'Set up a push channel so the “finished” alert can reach you.',
  ];
  // The bell's tooltips, exactly as the translator sees them (whitespace collapsed).
  const titles = [];
  for (const mode of ['every', 'long', 'off']) for (const on of [false, true]) for (const pushReady of [true, false]) {
    titles.push(bellTitleOf({ on, mode, pushReady }).replace(/\s+/g, ' ').trim());
  }
  const all = [...new Set([...keys, ...titles])];
  assert.equal(all.length, 17);
  const old = ['Send mobile push relay alert', 'Deliver rate-limited permission, long-run (≥30s), and stuck-session alerts cleanly.'];
  for (const k of all) assert.ok(en.includes(k), `en.json: ${k}`);
  for (const k of old) assert.ok(!en.includes(k), `en.json still has ${k}`);
  const langs = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'en.json');
  assert.ok(langs.length >= 7, langs.join(','));
  for (const f of langs) {
    const cat = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const k of all) {
      assert.ok(typeof cat[k] === 'string' && cat[k].trim(), `${f}: ${k}`);
      assert.notEqual(cat[k], k, `${f}: "${k}" is an English copy`);
    }
    for (const k of old) assert.ok(!(k in cat), `${f} still has ${k}`);
  }
  for (const k of old) {
    for (const rel of ['src/components/AutomationsView.jsx', 'src/components/settings/SettingsSections.jsx']) {
      assert.ok(!fs.readFileSync(path.join(ROOT, rel), 'utf8').includes(k.replace('≥', '&ge;')), `${rel} still uses ${k}`);
    }
  }
});

// bellTitle lives in a JSX file; this mirrors it, and the check below keeps the two identical.
function bellTitleOf({ on, mode, pushReady }) {
  const NO_CHANNEL_HINT = 'No push channel is set up yet: Settings → Notifications → Mobile Push Channels.';
  const tail = pushReady ? '' : `\n${NO_CHANNEL_HINT}`;
  if (mode === 'every') return `Every run already ends with a “finished” alert (Settings → Notifications).${tail}`;
  if (on) return `On: you get a “finished” alert after every run in this chat. Click to turn off.${tail}`;
  const dflt = mode === 'off' ? 'no alerts' : 'alerts only for runs of 30 s or more';
  return `Tell me when this finishes: a “finished” alert after every run in this chat (the default is ${dflt}).${tail}`;
}

test('the tooltip texts in FinishAlertBell.jsx match the ones the locale check uses', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/components/chat/FinishAlertBell.jsx'), 'utf8');
  const mirror = bellTitleOf.toString();
  for (const piece of [
    "'No push channel is set up yet: Settings → Notifications → Mobile Push Channels.'",
    '`Every run already ends with a “finished” alert (Settings → Notifications).${tail}`',
    '`On: you get a “finished” alert after every run in this chat. Click to turn off.${tail}`',
    "mode === 'off' ? 'no alerts' : 'alerts only for runs of 30 s or more'",
    '`Tell me when this finishes: a “finished” alert after every run in this chat (the default is ${dflt}).${tail}`',
  ]) {
    assert.ok(src.includes(piece), `FinishAlertBell.jsx: ${piece}`);
    assert.ok(mirror.includes(piece), `mirror: ${piece}`);
  }
});
