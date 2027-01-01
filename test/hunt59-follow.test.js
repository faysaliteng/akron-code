'use strict';
require('./helpers/seal-home');
// Hunt 59 / round 21, follow-up group: changes earlier fixers asked for in files outside their own.
// Agent-terminal command marks with the shell-integration nonce, logical CSS for RTL, escaped mind-map
// markdown, Claude Code import never replacing a chat continued in Akron, custom paid-provider ids,
// dead settings controls, the limit-wait sentence in the UI's language, and the Inspect overlay secret.
// Pure helpers run for real; React wiring is read as text. Temp dirs and fakes only.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const esm = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

test('1. agent terminal: the tab nonce travels runStart -> onStartTab -> createTermStatus, so exited/failed work', async () => {
  const { createTermStatus } = await esm('src/utils/agentTermSession.js');
  // What onStartTab now builds: a tracker that knows the tab's nonce reads the shell's genuine marks.
  const st = createTermStatus({ nonce: 'abc123nonce' });
  st.feed('\x1b]133;C;abc123nonce\x07', 0);
  assert.equal(st.feed('\x1b]133;D;2;abc123nonce\x07', 10), 'failed', 'a genuine failed mark');
  const ok = createTermStatus({ nonce: 'abc123nonce' });
  ok.feed('\x1b]633;C;abc123nonce\x07', 0);
  assert.equal(ok.feed('\x1b]633;D;0;abc123nonce\x07', 10), 'exited');
  // The old call (no nonce) could never leave the CLI's own states, and a forged mark is still ignored.
  const old = createTermStatus();
  old.feed('\x1b]133;C;abc123nonce\x07', 0);
  assert.equal(old.feed('\x1b]133;D;1;abc123nonce\x07', 10), 'starting');
  const forged = createTermStatus({ nonce: 'abc123nonce' });
  forged.feed('\x1b]133;C;abc123nonce\x07', 0);
  assert.equal(forged.feed('\x1b]133;D;1;guess\x07', 10), 'starting', 'a mark without the nonce is program output');

  const panel = read('src/ide/TerminalPanel.jsx');
  assert.match(panel, /siNonceByIdRef\.current\.set\(res\.id, res\.siNonce \|\| ''\)/, 'createTab keeps the pty answer\'s nonce by id');
  assert.match(panel, /const siNonce = siNonceByIdRef\.current\.get\(id\) \|\| '';\s*try \{ if \(onStartTabRef\.current\) onStartTabRef\.current\(id, siNonce\); \}/, 'runStart passes the tab nonce');
  const at = read('src/components/chat/AgentTerminal.jsx');
  assert.match(at, /const onStartTab = useCallback\(\(id, siNonce = ''\) =>/);
  assert.match(at, /createTermStatus\(\{ nonce: typeof siNonce === 'string' \? siNonce : '', command: l\.command, resumed: l\.resumed \}\)/);
  // The main process answers idePtyCreate with the nonce the tab stores.
  assert.match(read('electron/ide/pty.js'), /siNonce: integration\.nonce \|\| ''/);
});

test('2. RTL: Live Preview resizer and borders, the debug banner and links, the merge panes use logical CSS', () => {
  const lp = read('src/ide/preview/livePreview.css');
  assert.match(lp, /\.lp-resizer \{[^}]*inset-inline-start: -3px;/);
  assert.doesNotMatch(lp, /\.lp-resizer \{[^}]*\bleft:/);
  assert.doesNotMatch(lp, /border-left/, 'every Live Preview border-left is border-inline-start');
  const dbg = read('src/ide/debug/debug.css');
  assert.match(dbg, /\.ide-dap-banner-x \{[^}]*inset-inline-end: 8px;/);
  assert.doesNotMatch(dbg, /\bright: 8px|text-align: left/);
  const scm = read('src/ide/scm/scm.css');
  assert.match(scm, /\.scm-merge-pane \+ \.scm-merge-pane \{ border-inline-start:/);
  assert.match(scm, /\.scm-deco-gutter-current \{ border-left:/, 'the Monaco gutter decorations stay physical');
});

test('3. mind map: folder title, group names and MINDMAP.md text are escaped (code spans and fences kept)', () => {
  const mindmap = require(path.join(ROOT, 'electron', 'mindmap.js'));
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mm-'));
  try {
    const dir = path.join(base, 'p<img src=x onerror=1>&q');
    fs.mkdirSync(path.join(dir, '<b>grp'), { recursive: true });
    fs.writeFileSync(path.join(dir, '<b>grp', 'a.js'), '1');
    const md = mindmap.buildWorkspaceMarkdown(dir, 'tree');
    assert.match(md, /^# p&lt;img src=x onerror=1&gt;&amp;q/);
    assert.doesNotMatch(md, /<img|### <b>/);
    assert.match(md, /- `<b>grp\/a\.js[^`]*`/, 'a file name in a code span is shown literally, so it stays as it is');
    assert.match(md, /### &lt;b&gt;grp/);

    fs.writeFileSync(path.join(dir, mindmap.FILENAME), '# Plan <script>alert(1)</script>\n- keep `a<b>` & go\n```\n<raw> stays\n```\n- after <i>x</i>');
    const out = mindmap.buildWorkspaceMarkdown(dir, 'auto');
    assert.match(out, /# Plan &lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.match(out, /- keep `a<b>` &amp; go/, 'a code span is shown literally by markdown, so it is left alone');
    assert.match(out, /```\n<raw> stays\n```/, 'a fenced block too');
    assert.match(out, /- after &lt;i&gt;x&lt;\/i&gt;/, 'text after the fence is escaped again');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('4. Claude Code import keeps a chat the user continued in Akron (main, renderer and Settings row)', async () => {
  const ci = require(path.join(ROOT, 'electron', 'claude-import.js'));
  const id = 'cc_sess1';
  const imp = (n, at) => ({ id, updatedAt: at, messages: Array.from({ length: n }, (_, i) => ({ id: `${id}_${i}`, role: i % 2 ? 'assistant' : 'user' })) });
  assert.equal(ci.continuedLocally(imp(4, 100), imp(4, 100)), false, 'the same import again replaces');
  assert.equal(ci.continuedLocally(imp(4, 100), imp(6, 200)), false, 'new Claude Code turns on an untouched chat come in');
  assert.equal(ci.continuedLocally({ ...imp(4, 100), messages: [...imp(4, 100).messages, { id: 'm_local1', role: 'user' }, { id: 'm_local2', role: 'assistant' }] }, imp(6, 50)), true, 'longer here');
  assert.equal(ci.continuedLocally({ ...imp(4, 300) }, imp(5, 200)), true, 'newer here');
  const mixed = imp(4, 100); mixed.messages[3] = { id: 'm_akron', role: 'assistant' };
  assert.equal(ci.continuedLocally(mixed, imp(8, 400)), true, 'an Akron-made message: never imported over');
  assert.equal(ci.continuedLocally(null, imp(2, 1)), false);

  const { keepLocalChat } = await esm('src/utils/r2-guards.js');
  for (const [a, b] of [[imp(4, 100), imp(4, 100)], [imp(4, 100), imp(6, 200)], [mixed, imp(8, 400)], [imp(4, 300), imp(5, 200)]]) {
    assert.equal(keepLocalChat(a, b), ci.continuedLocally(a, b), 'renderer and main use one rule');
  }

  const ipc = read('electron/ipc/ipc-features.js');
  assert.match(ipc, /stored = await sessionDb\.getConversation\(c\.id\)[\s\S]{0,200}ci\.continuedLocally\(stored, c\)\) \{ skipped\.push\(c\.id\); continue; \}/);
  assert.match(read('src/hooks/useAutobotEventStream.js'), /incoming\.has\(c\.id\) && !keepLocalChat\(c, incoming\.get\(c\.id\)\)/);
  assert.match(read('src/components/settings/SettingsModalBody.jsx'), /<MigrationWizard [^>]*convs=\{convs\}/);
});

test('5. a new custom paid provider never takes a preset id (or a saved one)', () => {
  const orch = require(path.join(ROOT, 'electron', 'orch-router.js'));
  const preset = orch.ORCH_PAID_API_PRESETS[0].id;
  assert.equal(orch.customPaidProviderId(preset, []), `${preset}-2`);
  assert.equal(orch.customPaidProviderId(preset.toUpperCase(), [`${preset}-2`]), `${preset}-3`);
  assert.equal(orch.customPaidProviderId('My Gateway', []), 'my-gateway');
  assert.equal(orch.customPaidProviderId('my-gateway', ['my-gateway']), 'my-gateway-2');
  assert.match(orch.customPaidProviderId('', []), /^custom-/);
  const h = read('electron/ipc/ipc-features-2.js');
  assert.match(h, /payload\.custom === true\s*\? orchRouter\.customPaidProviderId\(idRaw, savedList\.map/);
  assert.match(read('src/components/settings/OrchPaidProvidersPanel.jsx'), /\.\.\.\(creatingCustom \? \{ custom: true \} : \{\}\)/);
});

test('6. settings with no reader are gone: Default Link Handling, Downloads Folder, Orchestrator/Executor Model', async () => {
  const cat = await esm('src/utils/phoneSettingsCatalog.js');
  const fake = { settings: {}, features: {}, meta: {}, ipc: {} };
  let entries = [];
  try { entries = cat.buildPhoneEntries(fake); } catch (_) { entries = []; }
  const src = read('src/utils/phoneSettingsCatalog.js');
  assert.doesNotMatch(src, /'browserLinkMode'|'browserDownloadsDir'/);
  assert.ok(!entries.some((e) => /^browser\./.test(e.id)));
  assert.ok(!cat.PHONE_SECTIONS.some((s) => s.id === 'browser'), 'no empty Browser section on the phone');
  const panels = read('src/components/settings/ExtendedSettingsPanels.jsx');
  assert.doesNotMatch(panels, /settings\.browserDownloadsDir|settings\.orchestratorModel|settings\.executorModel|settings\.browserLinkMode/);
  // Nothing in the app reads them (the Orchestrator's executor lives in its own config).
  for (const dir of ['electron', 'src']) {
    const hits = [];
    const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { if (!/node_modules|locales/.test(f.name)) walk(p); } else if (/\.(js|jsx)$/.test(f.name)) { const t = fs.readFileSync(p, 'utf8'); if (/settings\.(orchestratorModel|executorModel|browserDownloadsDir|browserLinkMode)\b|\bs\.browserDownloadsDir\b/.test(t)) hits.push(p); } } };
    walk(path.join(ROOT, dir));
    assert.deepEqual(hits, [], `no reader in ${dir}`);
  }
});

test('7. the limit-wait sentence writes its time with the app locale, not the main process\'s 24-hour clock', async () => {
  const intl = await esm('src/utils/intl.js');
  const lw = await esm('src/utils/limitWait.js');
  const now = Date.now();
  const at = new Date(now + 38 * 60000); at.setSeconds(0, 0);
  const evt = { type: 'limit-wait', convId: 'c1', untilMs: at.getTime(), text: 'Every plan in this turn is at its limit until 99:99 (in 38 min).' };
  intl.setAppLocale('en-US');
  try {
    const m = lw.addOffer({}, evt);
    assert.doesNotMatch(m.c1.text, /99:99/, 'the main process\'s text is not used');
    assert.ok(m.c1.text.includes(lw.clockOf(at.getTime())), 'the clock comes from the locale formatter');
    assert.match(m.c1.text, /AM|PM/, 'en-US writes a 12-hour clock');
    intl.setAppLocale('ar');
    const ar = lw.addOffer({}, evt).c1.text;
    assert.ok(ar.includes(lw.clockOf(at.getTime())), 'the Arabic clock');
    assert.match(lw.clockOf(at.getTime()), /[\u0600-\u06ff\u0660-\u0669]/, 'written the Arabic way (ص / م or Arabic digits)');
  } finally { intl.setAppLocale(''); }
  assert.equal(lw.offerText(0), '');
});

test('8. Inspect: overlay lines carry a per-session secret; the pane accepts only that secret', async () => {
  const origLoad = Module._load;
  Module._load = function (request) { if (request === 'electron') return { webContents: { fromId: () => null } }; return origLoad.apply(this, arguments); };
  let browser;
  try { browser = require(path.join(ROOT, 'electron', 'browser.js')); } finally { Module._load = origLoad; }
  const ran = [];
  const wc = { id: 7, isDestroyed: () => false, once: () => {}, executeJavaScript: async (code) => { ran.push(code); return { ok: true }; } };
  browser._setWebContentsForTests({ fromId: (n) => (Number(n) === 7 ? wc : null) });
  const on = await browser.setInspectMode(7, true);
  assert.equal(on.ok, true, JSON.stringify(on));
  assert.match(on.secret, /^[0-9a-f]{32}$/);
  assert.ok(ran.at(-1).includes(`'__AKRON_INSPECT__:' + '${on.secret}' + ':'`), 'the injected script carries the secret');
  const again = await browser.setInspectMode(7, true);
  assert.equal(again.secret, on.secret, 'the same secret while Inspect stays on (reload re-injection)');
  const off = await browser.setInspectMode(7, false);
  assert.equal(off.secret, undefined);
  const next = await browser.setInspectMode(7, true);
  assert.notEqual(next.secret, on.secret, 'a new session, a new secret');
  assert.throws(() => browser.inspectInjectScript('x\'+alert(1)+\''), /bad inspect secret/);

  // The pane's filter (a plain function in BrowserPaneView.jsx).
  const { transformSync } = require('esbuild');
  const srcText = read('src/components/browser/BrowserPaneView.jsx');
  const fn = srcText.slice(srcText.indexOf('export function inspectMessageBody'), srcText.indexOf('export function normalizeUrl'));
  const code = transformSync(fn.replace('export ', ''), { loader: 'js', format: 'cjs' }).code;
  const inspectMessageBody = new Function(`${code}; return inspectMessageBody;`)();
  const s = next.secret;
  assert.equal(inspectMessageBody(`__AKRON_INSPECT__:${s}:{"type":"exit"}`, s), '{"type":"exit"}');
  assert.equal(inspectMessageBody('__AKRON_INSPECT__:{"type":"select","outerHTML":"<x>"}', s), null, 'the old unsigned line from a page');
  assert.equal(inspectMessageBody(`__AKRON_INSPECT__:${'0'.repeat(32)}:{"type":"exit"}`, s), null, 'another secret');
  assert.equal(inspectMessageBody(`__AKRON_INSPECT__:${s}:{}`, undefined), null, 'no secret known: nothing accepted');
  assert.match(srcText, /noteInspectSecret\(wid, await window\.autobot\.browserInspectSet\(wid, true\)\)/);
  assert.match(srcText, /const body = inspectMessageBody\(msg, inspectSecretsRef\.current\[wid\]\);\s*if \(body == null\) return;/);
});

test('9. SWOOPDIVE.md states the new gate rules', () => {
  const doc = read('docs/SWOOPDIVE.md');
  for (const re of [/by name \(or bundle id\) only/, /no known control under it asks, in every app/, /Return or Enter in a browser asks[\s\S]{0,120}search or\s+address field/, /granted \(judged\) app is in front/, /more than 2,000 characters/, /Cmd\/Ctrl\+Shift\+Esc/, /record a `type` as its target and its length/]) {
    assert.match(doc, re);
  }
});
