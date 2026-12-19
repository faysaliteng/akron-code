'use strict';
require('./helpers/seal-home');
// Hunt 59 (round 21, group r4): renderer utilities. One test per finding of the r4 review.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

// intl.js follows the UI's language; pin English (UK) so the expected strings are stable.
async function englishUk() { (await load('src/utils/intl.js')).setAppLocale('en-GB'); }

test('1: a beginner preset never changes the permission mode', async () => {
  const { applyBeginnerPreset } = await load('src/utils/tutorialPresets.js');
  const orch = { enabled: false, providers: [{ model: 'claude-opus-5-5', oauthProvider: 'claude:me', enabled: true }] };
  for (const id of ['auto', 'orchestrator', 'swarm', 'direct']) {
    for (const mode of ['ask', 'plan', 'acceptEdits', 'auto']) {
      const r = applyBeginnerPreset(id, { provider: { model: 'claude-opus-5-5', oauthProvider: 'claude:me' }, orchestrator: orch, permissions: mode });
      assert.equal(r.permissions, mode, `${id} keeps ${mode}`);
    }
    assert.equal(applyBeginnerPreset(id, { orchestrator: orch }).permissions, 'ask', `${id} with no mode is the safest`);
    assert.equal(applyBeginnerPreset(id, { orchestrator: orch, permissions: 'whatever' }).permissions, 'ask');
  }
});

function phoneCtx(over = {}) {
  const calls = [];
  const ctx = {
    settings: { voiceEngine: 'auto' }, features: {}, provider: {}, orchestrator: { enabled: false, providers: [] },
    permissions: 'ask', skills: [], normalizeTypography: (t) => t, main: {}, orchConfigured: () => false, calls, ...over,
  };
  ctx.patch = (next) => { calls.push(['patch', next]); ctx.settings = { ...ctx.settings, ...next }; };
  ctx.saveFeat = (next) => { calls.push(['feat', next]); ctx.features = next; };
  ctx.setProvider = () => {}; ctx.saveOrch = () => {};
  ctx.setPermissions = (v) => { calls.push(['perm', v]); ctx.permissions = v; };
  ctx.ipc = new Proxy({}, { get: () => () => ({ ok: true }) });
  return ctx;
}

test('2: the phone can make Akron ask more, never less, and cannot send voice off the computer', async () => {
  const cat = await load('src/utils/phoneSettingsCatalog.js');
  const lib = await load('src/utils/phoneSettings.js');
  const apply = (ctx, id, v) => lib.applyPhoneSetting(ctx, cat.buildPhoneEntries(ctx), id, v);
  for (const [from, looser] of [['ask', ['auto', 'acceptEdits']], ['plan', ['ask', 'auto', 'acceptEdits']], ['acceptEdits', ['auto']]]) {
    const ctx = phoneCtx({ permissions: from });
    const entry = cat.buildPhoneEntries(ctx).find((e) => e.id === 'security.permissions');
    for (const v of looser) {
      assert.ok(!entry.choices.some(([c]) => c === v), `${v} is not offered from ${from}`);
      assert.ok((await apply(ctx, 'security.permissions', v)).error, `${from} -> ${v} refused`);
      // Even straight to the setter (a stale entry list): still refused.
      const r = await entry.set(ctx, v);
      assert.ok(r && r.error, `${from} -> ${v} refused by set`);
    }
    assert.equal(ctx.calls.length, 0, `${from}: nothing changed`);
  }
  const ctx = phoneCtx({ permissions: 'auto' });
  assert.deepEqual(await apply(ctx, 'security.permissions', 'ask'), { ok: true }, 'tightening works');
  assert.equal(ctx.permissions, 'ask');
  // Voice: once on this computer, it stays on this computer; going local works from anywhere.
  const v = phoneCtx({ settings: { voiceEngine: 'local' } });
  for (const eng of ['auto', 'gateway']) assert.ok((await apply(v, 'voice.engine', eng)).error, `local -> ${eng} refused`);
  assert.equal(v.calls.length, 0);
  const listed = lib.phoneSettingsList(v, cat.PHONE_SECTIONS, cat.buildPhoneEntries(v));
  const item = listed.sections.find((s) => s.id === 'voice').items.find((i) => i.id === 'voice.engine');
  assert.ok(item.locked, 'shown locked on the phone');
  const a = phoneCtx({ settings: { voiceEngine: 'gateway' } });
  assert.deepEqual(await apply(a, 'voice.engine', 'local'), { ok: true });
  assert.equal(a.settings.voiceEngine, 'local');
});

test('3: a failed speech worker is dropped, so the next dictation does not hang', async () => {
  const made = [];
  class FakeWorker {
    constructor() { this.posted = []; this.terminated = false; made.push(this); }
    postMessage(m) { this.posted.push(m); }
    terminate() { this.terminated = true; }
  }
  const prevWorker = globalThis.Worker;
  globalThis.Worker = FakeWorker;
  try {
    const voice = await load('src/voice.js');
    // 1. The worker fails to load: the waiting dictation fails and the worker is dropped.
    const p1 = voice.runLocalWhisper(new Float32Array(4), 'en-US', null, { idleMs: 5000 });
    made[0].onerror({ message: 'module script failed' });
    await assert.rejects(p1, /module script failed/);
    assert.equal(made[0].terminated, true);
    // 2. The next one starts a fresh worker and gets its answer.
    const p2 = voice.runLocalWhisper(new Float32Array(4), 'en-US', null, { idleMs: 5000 });
    assert.equal(made.length, 2, 'a new worker');
    made[1].onmessage({ data: { id: made[1].posted[0].id, text: ' hello ' } });
    assert.equal(await p2, 'hello');
    // 3. An error with no id fails what is waiting instead of being dropped.
    const p3 = voice.runLocalWhisper(new Float32Array(4), 'en-US', null, { idleMs: 5000 });
    made[1].onmessage({ data: { type: 'error', error: 'model fetch failed' } });
    await assert.rejects(p3, /model fetch failed/);
    // 4. A worker that never answers times out; progress messages keep it alive.
    const p4 = voice.runLocalWhisper(new Float32Array(4), 'en-US', null, { idleMs: 40 });
    const w = made[made.length - 1];
    await new Promise((r) => setTimeout(r, 25));
    w.onmessage({ data: { type: 'progress', text: 'Downloading' } });
    await new Promise((r) => setTimeout(r, 25));
    let settled = false; p4.then(() => { settled = true; }, () => { settled = true; });
    await new Promise((r) => setImmediate(r));
    assert.equal(settled, false, 'progress restarted the clock');
    await assert.rejects(p4, /did not answer/);
    assert.equal(w.terminated, true);
  } finally {
    globalThis.Worker = prevWorker;
  }
});

test('4: @web followed by punctuation is still @web, in the window and in the main process alike', async () => {
  const win = await load('src/utils/mentionTokens.mjs');
  const main = require('../electron/mention-tokens.js');
  const samples = [
    'Look it up @web, then fix the bug', 'search @web.', 'what changed? @web!', '(see @web) now', 'ask @web; then @src/app.js.',
    '@website is an agent', '@web.com is a file', '@web latest node', 'go @web:x', 'quote "@web" here',
  ];
  for (const s of samples) {
    const a = win.parseMentions(s).map((m) => `${m.kind}=${m.value}@${m.index}`);
    const b = main.parseMentions(s).map((m) => `${m.kind}=${m.value}@${m.index}`);
    assert.deepEqual(a, b, `both read the same tokens: ${s}`);
  }
  for (const s of samples.slice(0, 5)) assert.equal(win.parseMentions(s)[0].kind, 'web', s);
  assert.equal(win.parseMentions('@website is an agent')[0].kind, 'agent');
  assert.equal(win.parseMentions('@web.com is a file')[0].kind, 'file');
  assert.equal(main.webQuery('Look it up @web, then fix the bug'), 'then fix the bug');
  assert.equal(main.webQuery('what is new in vite 7 @web.'), 'what is new in vite 7');
  assert.equal(main.stripContextTokens('search @web, please'), 'search please');
  assert.deepEqual(win.mentionsForText('search @web.').map((m) => m.kind), ['web'], 'the chip shows');
});

function fakeDialogDom() {
  const listeners = {};
  const doc = {
    activeElement: null,
    addEventListener: (t, fn) => { (listeners[t] = listeners[t] || []).push(fn); },
    removeEventListener: (t, fn) => { listeners[t] = (listeners[t] || []).filter((f) => f !== fn); },
    body: { appendChild: (el) => { el.isConnected = true; } },
    createElement: () => back,
    key: (key, extra = {}) => {
      const e = { key, target: doc.activeElement, shiftKey: false, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
      for (const fn of listeners.keydown || []) fn(e);
      return e;
    },
  };
  const mk = (tag, attrs) => ({ tagName: tag, attrs, getAttribute: (k) => attrs[k] || null, focus() { doc.activeElement = this; } });
  const radioApp = { ...mk('INPUT', { value: 'app' }), value: 'app', checked: true };
  const radioBrowser = { ...mk('INPUT', { value: 'browser' }), value: 'browser', checked: false };
  const cancel = mk('BUTTON', { 'data-act': 'cancel' });
  const done = mk('BUTTON', { 'data-act': 'done', class: 'primary' });
  const kids = [radioApp, radioBrowser, cancel, done];
  const back = {
    removed: false, isConnected: false, innerHTML: '',
    setAttribute() {}, set className(_v) {},
    remove() { this.removed = true; },
    contains: (el) => kids.includes(el),
    addEventListener(t, fn) { this.onclick = fn; },
    querySelector: (sel) => (sel === 'button.primary' ? done : sel.includes(':checked') ? [radioApp, radioBrowser].find((r) => r.checked) : null),
    querySelectorAll: () => [[radioApp, radioBrowser].find((r) => r.checked), cancel, done],
  };
  return { doc, back, radioApp, radioBrowser, cancel, done };
}

test('5: the link dialog: Enter on Cancel cancels, Tab stays inside, focus comes back', async () => {
  const lo = await load('src/utils/linkOpen.js');
  const saved = { document: globalThis.document, window: globalThis.window, localStorage: globalThis.localStorage, CustomEvent: globalThis.CustomEvent };
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  globalThis.window = { dispatchEvent() {} };
  globalThis.CustomEvent = class { constructor(t, o) { this.type = t; this.detail = o && o.detail; } };
  try {
    const opener = { focused: 0, isConnected: true, focus() { this.focused += 1; } };
    // Enter with Cancel focused: not saved, cancelled (the button's own click does it).
    let d = fakeDialogDom();
    globalThis.document = d.doc; d.doc.activeElement = opener;
    let p = lo.askLinkPreference();
    assert.equal(d.doc.activeElement, d.done, 'Done has focus first');
    d.cancel.focus();
    const ev = d.doc.key('Enter');
    assert.equal(ev.defaultPrevented, false, 'left to the button');
    assert.equal(store.size, 0, 'nothing saved by Enter on Cancel');
    d.back.onclick({ target: d.cancel });
    assert.equal(await p, '');
    assert.equal(opener.focused, 1, 'focus is back where it was');
    // An IME composing: Enter does nothing. Tab wraps inside the dialog. Enter elsewhere in it is Done.
    d = fakeDialogDom();
    globalThis.document = d.doc; d.doc.activeElement = opener;
    p = lo.askLinkPreference();
    d.radioApp.checked = false; d.radioBrowser.checked = true;
    d.radioBrowser.focus();
    d.doc.key('Enter', { isComposing: true });
    assert.equal(d.back.removed, false, 'IME Enter commits nothing');
    d.done.focus();
    assert.equal(d.doc.key('Tab').defaultPrevented, true);
    assert.equal(d.doc.activeElement, d.radioBrowser, 'Tab from the last control wraps to the first');
    d.doc.key('Tab', { shiftKey: true });
    assert.equal(d.doc.activeElement, d.done, 'Shift+Tab from the first wraps to the last');
    d.radioBrowser.focus();
    d.doc.key('Enter');
    assert.equal(await p, 'browser');
    assert.equal(store.get('autobot:linkOpen'), 'browser');
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; }
  }
});

test('6: in right-to-left the sidebar edge widens toward the left', async () => {
  const sw = await load('src/utils/sidebarWidth.js');
  assert.equal(sw.sidebarWidthForDrag(300, 500, 540), 340, 'ltr: right widens');
  assert.equal(sw.sidebarWidthForDrag(300, 500, 460, 'rtl'), 340, 'rtl: left widens');
  assert.equal(sw.sidebarWidthForDrag(300, 500, 540, 'rtl'), 260);
  assert.equal(sw.sidebarWidthForKey(300, 'ArrowRight'), 316);
  assert.equal(sw.sidebarWidthForKey(300, 'ArrowLeft', false, 'rtl'), 316, 'rtl: ArrowLeft widens');
  assert.equal(sw.sidebarWidthForKey(300, 'ArrowRight', true, 'rtl'), 260);
});

test('7: a failed Mermaid load is retried, and each diagram uses the current theme', async () => {
  const { installDiagramHydrator } = await load('src/utils/diagramBlocks.js');
  let observe = null;
  const prevMO = globalThis.MutationObserver;
  globalThis.MutationObserver = class { constructor(fn) { observe = fn; } observe() {} };
  let theme = 'dark';
  const boxes = [];
  const mkBox = (src) => {
    const attrs = {};
    const out = { textContent: '', child: null, replaceChildren(c) { this.child = c; } };
    const box = { attrs, out, classList: { add() {}, toggle() {}, contains: () => false }, closest: () => null,
      setAttribute: (k, v) => { attrs[k] = v; }, querySelector: (s) => (s === 'pre code' ? { textContent: src } : out) };
    boxes.push(box);
    return box;
  };
  const doc = {
    addEventListener() {}, body: {}, getElementById: () => null,
    documentElement: { getAttribute: () => theme },
    createElement: () => ({}),
    querySelectorAll: () => boxes.filter((b) => !b.attrs['data-drawn']),
  };
  const themes = [];
  let loads = 0;
  const mermaid = { initialize: (cfg) => themes.push(cfg.theme), render: async () => ({ svg: '<svg width="10"></svg>' }) };
  const loadMermaid = () => { loads += 1; return loads === 1 ? Promise.reject(new Error('chunk failed')) : Promise.resolve({ default: mermaid }); };
  const settle = () => new Promise((r) => setTimeout(r, 120));
  try {
    mkBox('graph TD; A-->B');
    installDiagramHydrator({ doc, loadMermaid });
    await settle();
    assert.equal(boxes[0].attrs['data-drawn'], 'error', 'the first load failed');
    mkBox('graph TD; C-->D');
    observe(); await settle();
    assert.equal(boxes[1].attrs['data-drawn'], '1', 'the next diagram loads Mermaid again and draws');
    theme = 'light';
    mkBox('graph TD; E-->F');
    observe(); await settle();
    assert.equal(boxes[2].attrs['data-drawn'], '1');
    assert.deepEqual(themes, ['dark', 'default'], 'the theme is read at each draw');
    assert.equal(loads, 2);
  } finally {
    globalThis.MutationObserver = prevMO;
  }
});

test('8: saved browser tabs keep the tab you were on', async () => {
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)) };
  try {
    const t = await load('src/utils/convBrowserTabs.js');
    const tabs = [{ id: 1, url: 'about:blank' }, { id: 2, url: 'data:text/html,x' }, { id: 3, url: 'https://a.example/' }, { id: 4, url: 'https://b.example/' }];
    t.saveConvTabs('c1', tabs, 4);
    const back = t.loadConvTabs('c1');
    assert.equal(back.tabs[back.active].url, 'https://b.example/');
    t.saveConvTabs('c2', tabs, 1);
    assert.equal(t.loadConvTabs('c2').active, 0, 'a tab that is not kept falls back to the first');
  } finally {
    globalThis.localStorage = prev;
  }
});

test('9: Windows scratch and plan files are not artifacts', async () => {
  const { fileArtifactPaths } = await load('src/utils/artifactBlocks.js');
  const w = (p) => ({ name: 'Write', args: { file_path: p } });
  const got = fileArtifactPaths([w('C:\\home\\x\\.claude\\plans\\plan.md'), w('C:\\home\\x\\AppData\\Local\\Temp\\claude-1\\scratchpad\\a.html'), w('C:\\work\\site\\index.html')]);
  assert.deepEqual(got.map((g) => g.path), ['C:\\work\\site\\index.html']);
});

test('10: a project is found whatever slashes or drive-letter case the folder has', async () => {
  const { projectForDir } = await load('src/utils/projectSystem.js');
  const projects = [{ id: 'p', path: 'C:\\work\\a\\proj' }];
  assert.equal(projectForDir('C:/work/a/proj/src', projects)?.id, 'p');
  assert.equal(projectForDir('c:\\WORK\\a\\proj', projects)?.id, 'p');
  assert.equal(projectForDir('C:/work/a/project2', projects), null, 'a sibling with the same start is not inside');
  assert.equal(projectForDir('/srv/x', [{ id: 'root', path: '/' }])?.id, 'root', 'a project at the root');
  assert.equal(projectForDir('/srv/A/proj', [{ id: 'm', path: '/srv/a/proj' }]), null, 'POSIX paths keep their case');
});

test('11: read-aloud keeps "x < 3 and y > 2"', async () => {
  const { speechTextFromMarkdown } = await load('src/voice-loop.mjs');
  assert.equal(speechTextFromMarkdown('Make sure x < 3 and y > 2 holds'), 'Make sure x < 3 and y > 2 holds');
  assert.equal(speechTextFromMarkdown('> quoted line'), 'quoted line');
  assert.equal(speechTextFromMarkdown('Hello <b>there</b> friend'), 'Hello there friend');
});

test('12: previews keep underscores in names; the board folder works on Windows; CJK sentences split', async () => {
  const sb = await load('src/utils/sessionBoard.js');
  assert.equal(sb.previewText('Edited build_output.txt and my_file.py'), 'Edited build_output.txt and my_file.py');
  assert.equal(sb.previewText('This is _important_ and **bold**'), 'This is important and bold');
  const card = sb.cardFor({ id: 'c', cwd: 'C:\\work\\x\\proj\\', messages: [] }, {});
  assert.equal(card.folder, 'proj');
  const ls = await load('src/utils/liveStatus.js');
  assert.match(ls.lastSentence('Now editing my_file.py to fix the bug.'), /my_file\.py/);
  assert.equal(ls.lastSentence('我先读取了配置文件并检查了所有设置。现在正在修改登录页面的验证逻辑代码。'), '现在正在修改登录页面的验证逻辑代码。');
});

test('13: times, dates and token counts follow the UI language; 999,999 tokens is 1.0M', async () => {
  await englishUk();
  const intl = await load('src/utils/intl.js');
  const uh = await load('src/utils/usageHistory.js');
  assert.equal(uh.fmtTokens(999999), '1.0M');
  assert.equal(uh.fmtTokens(999500), '1.0M');
  assert.equal(uh.fmtTokens(999), '999');
  assert.equal(uh.fmtTokens(999.6), '1.0k');
  assert.equal(uh.fmtTokens(99960), '100k');
  assert.deepEqual([uh.fmtTokens(950), uh.fmtTokens(1500), uh.fmtTokens(2_500_000), uh.fmtTokens(12_000_000)], ['950', '1.5k', '2.5M', '12M']);
  const lw = await load('src/utils/limitWait.js');
  const at = new Date(2026, 11, 11, 18, 5).getTime();
  assert.equal(lw.clockOf(at), '18:05');
  const sb = await load('src/utils/statusBar.js');
  const now = new Date(2026, 11, 7, 10, 0).getTime();
  assert.match(sb.liftText(now + 3 * 86400000, now), /^lifts Thu 10:00 · in 3d 0h$/);
  const inbox = await load('src/utils/teammateInbox.js');
  assert.equal(inbox.whenNext(new Date(2026, 11, 11, 9, 0).getTime(), now), 'Fri 9:00');
  intl.setAppLocale('ar');
  try {
    assert.doesNotMatch(sb.liftText(now + 3 * 86400000, now), /Thu/, 'Arabic day name');
    assert.doesNotMatch(inbox.whenNext(new Date(2026, 11, 11, 9, 0).getTime(), now), /Fri/);
    assert.equal(uh.dayLabel('2026-12-05'), intl.fmtDate(new Date(2026, 11, 5), { month: 'short', day: 'numeric' }));
    assert.notEqual(uh.dayLabel('2026-12-05'), 'Dec 5');
  } finally {
    await englishUk();
  }
});

test('15: an open (still streaming) fence is not linkified; "a.js:0" splits its line', async () => {
  const h = await load('src/utils/linkAndFileHelpers.js');
  const streaming = 'Run this:\n```sh\ncurl api.example.com/v1/x';
  assert.equal(h.linkifyBareDomains(streaming), streaming);
  assert.match(h.linkifyBareDomains('see example.com/docs now'), /\]\(https?:\/\/example\.com\/docs\)/, 'prose still links');
  assert.deepEqual(h.parseFileToken('a.js:0'), { path: 'a.js', line: 0 });
  assert.deepEqual(h.parseFileToken('a.js:12'), { path: 'a.js', line: 12 });
  assert.deepEqual(h.parseFileToken('a.js'), { path: 'a.js', line: null });
});

test('16: a new chat from the phone is waited for while it is still being made', async () => {
  const { newChatResult } = await load('src/utils/endDrain.js');
  let id = null;
  const slow = new Promise((r) => setTimeout(r, 2600));
  setTimeout(() => { id = 'c9'; }, 2300); // past the old 2 s limit
  assert.deepEqual(await newChatResult(slow, () => id), { ok: true, convId: 'c9' });
  assert.deepEqual(await newChatResult(Promise.resolve(), () => null), { ok: false, error: 'no chat was created' });
  const never = new Promise(() => {});
  assert.deepEqual(await newChatResult(never, () => null, { maxMs: 60 }), { ok: false, error: 'the chat is still starting' });
});

test('17: a tool result with no id closes the oldest open call of that name', async () => {
  const { reduceProgress } = await load('src/utils/liveStatus.js');
  let p = {};
  p = reduceProgress(p, { type: 'tool', name: 'Bash', args: { command: 'npm test' } });
  p = reduceProgress(p, { type: 'tool', name: 'Bash', args: { command: 'npm run lint' } });
  p = reduceProgress(p, { type: 'toolResult', name: 'Bash' });
  assert.deepEqual(p.log.map((e) => Boolean(e.done)), [true, false]);
  p = reduceProgress(p, { type: 'toolResult', name: 'Bash' });
  assert.deepEqual(p.log.map((e) => Boolean(e.done)), [true, true]);
  p = reduceProgress(p, { type: 'toolResult', name: 'Bash', isError: true });
  assert.equal(p.log.some((e) => e.isError), false, 'a stray result never reopens or re-marks a finished call');
});

test('18: SSH and HTTPS forms of one marketplace share a review key, in the window and the main process', async () => {
  const { reviewKey } = await load('src/utils/reviewKey.js');
  const main = require('../electron/plugin-reviews.js');
  for (const [url, want] of [
    ['git@github.com:2fa/plugins.git', 'github.com/2fa/plugins#p1'],
    ['https://github.com/2fa/plugins', 'github.com/2fa/plugins#p1'],
    ['github.com:2fa/plugins', 'github.com/2fa/plugins#p1'],
    ['https://gitlab.example.com:8443/team/market.git', 'gitlab.example.com:8443/team/market#p1'],
  ]) {
    assert.equal(reviewKey(url, 'p1'), want, url);
    assert.equal(main.reviewKey(url, 'p1'), want, `main: ${url}`);
  }
});

test('19: a finished worker chat with no messages does not throw', async () => {
  const { finishedWorkers } = await load('src/utils/teammateWorkers.js');
  const conv = { id: 'w1', workerOf: { teammateId: 't1', startedAt: 1000 } };
  const out = finishedWorkers(new Set(['w1']), new Set(), [conv], 5000);
  assert.equal(out.length, 1);
  assert.equal(out[0].state, 'done');
  assert.equal(out[0].ms, 4000);
});

test('20: an empty, null or true value from the phone is not a number', async () => {
  const { checkPhoneValue } = await load('src/utils/phoneSettings.js');
  const e = { type: 'number', min: 0, max: 100 };
  for (const raw of ['', ' ', null, undefined, true, false, [], {}]) assert.ok(checkPhoneValue(e, raw).error, JSON.stringify(raw));
  assert.deepEqual(checkPhoneValue(e, 5), { value: 5 });
  assert.deepEqual(checkPhoneValue(e, ' 7 '), { value: 7 });
  assert.deepEqual(checkPhoneValue(e, 0), { value: 0 });
});
