'use strict';
// The pages around the talk, opened as the user sees them (test/helpers/narrow-page, unseen window, made-up accounts): with a
// side pane open the sidebar, the talk and the pane stand beside each other inside the window at every width, the status bar
// shows whole numbers only, and the notices, the automations and the customizations keep inside a window of 380.
require('./helpers/seal-home');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
const at = 1798160000000;
const answers = {
  planUsage: ['claude', 'claude', 'codex', 'antigravity', 'kimi', 'copilot', 'cursor'].map((v, i) => ({ account: `${v}:${i}`, label: `maximiliane-${i}@verwaltung.example`, at, facts: { plan: 'Max 20x' }, windows: [{ name: '5-hour', key: 'five_hour', used: 0.43, resetAtMs: at + 9e6 }, { name: 'Weekly', key: 'seven_day', used: 0.87, resetAtMs: at + 3e8 }] })),
};
const PRESS = (sel, re = '') => `(() => { const re = new RegExp(${JSON.stringify(re)}, 'i'); const e = [...document.querySelectorAll(${JSON.stringify(sel)})].find((x) => re.test((x.innerText || x.textContent || '') + ' ' + x.title)); if (!e) return false; e.click(); return true; })()`;
const NAV = (re) => PRESS('.sidenav-row > button:not(.sidenav-pin)', re); // "automatic" stands on other buttons of the sidebar too
/** What stands outside the window or outside its own page, and what lies over something else in one row. */
const LOOK = (sel) => `(() => { const box = document.querySelector('${sel}'); if (!box || !box.checkVisibility({ visibilityProperty: true })) return null; const W = innerWidth; const off = []; const over = []; const seen = (e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const say = (e) => (e.innerText || e.title || e.className || '').toString().replace(/\\s+/g, ' ').trim().slice(0, 40);
  for (const e of box.querySelectorAll('button, input, select, h1, h2, h3, strong, p, .env-crow-val, .env-sec-title')) { if (!seen(e)) continue; const r = e.getBoundingClientRect(); let right = r.right; if (e.matches('strong')) { const g = document.createRange(); g.selectNodeContents(e); right = Math.max(...[...g.getClientRects()].map((x) => x.right)); const c = e.closest('button'); if (c && right > c.getBoundingClientRect().right) over.push(say(e) + ' past its card'); }
    let rolls = false; for (let p = e.parentElement; p; p = p.parentElement) if (/auto|scroll|hidden/.test(getComputedStyle(p).overflowX) && p !== box && p.matches('.mkt-tabs, .ws-tabs, .sb-kanban, .sb-columns')) rolls = true;
    if (!rolls && r.width > 2 && (right > W + 1 || r.left < -1)) off.push(say(e) + ' ' + Math.round(r.left) + '..' + Math.round(right)); }
  for (const row of box.querySelectorAll('.notif-drawer-head')) { const k = [...row.querySelectorAll('.notif-drawer-title, .notif-unread-pill, button')]; for (let i = 0; i < k.length; i++) for (let j = i + 1; j < k.length; j++) { const a = k[i].getBoundingClientRect(), b = k[j].getBoundingClientRect(); if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1) over.push(say(k[i]) + ' under ' + say(k[j])); } for (const b of row.querySelectorAll('button')) if (b.scrollHeight > b.clientHeight + 2) over.push(say(b) + ' is higher than its button'); }
  return { off: [...new Set(off)].slice(0, 6), over: [...new Set(over)].slice(0, 6), wide: box.scrollWidth - box.clientWidth }; })()`;
const BESIDE = `(() => { const W = innerWidth; const r = (s) => { const e = document.querySelector(s); return e && e.checkVisibility({ visibilityProperty: true }) ? e.getBoundingClientRect() : null; }; const a = r('.sidebar'), t = r('.main-content'), p = r('.session-pane'); const bar = r('.statusbar'); const cut = [];
  if (bar) { const box = document.querySelector('.sbc-usage').getBoundingClientRect(); for (const e of document.querySelectorAll('.statusbar button, .statusbar .sb-item')) { const q = e.getBoundingClientRect(); if (e.closest('.sbc-usage')) { if (q.top >= box.bottom - 1) continue; if (q.right > box.right + 1) cut.push(e.innerText); } else if (q.right > W + 1) cut.push(e.title); } }
  return { width: W, folded: document.querySelector('.sidebar').classList.contains('collapsed'), side: a && Math.round(a.width), talk: t && Math.round(t.width), pane: p && [Math.round(p.width), Math.round(p.right)], chips: document.querySelectorAll('.sbc-chip').length, cut }; })()`;
const WAIT = 'new Promise((r) => setTimeout(() => r(1), 500))';
const variants = [
  { view: 'agent', locale: 'de', theme: 'light', widths: [1000, 940, 880, 800, 780], answers, pane: true, asks: { pane: [`document.querySelector('.session-pane') ? 1 : ${PRESS('.conv-env-btn', 'side pane|Seiten')}`, WAIT, BESIDE] } },
  { view: 'agent', locale: 'en', theme: 'dark', widths: [800], answers, pane: true, asks: { pane: [`document.querySelector('.session-pane') ? 1 : ${PRESS('.conv-env-btn', 'side pane')}`, WAIT, BESIDE], unfold: [PRESS('.sidebar .sidebar-actions button', 'expand|open'), WAIT, BESIDE] } },
  { view: 'agent', locale: 'de', theme: 'light', widths: [380], answers, asks: {
    notices: [PRESS('.notif-center-anchor:not(.inbox-anchor) button'), WAIT, LOOK('.notif-drawer')],
    automations: [NAV('Automat'), WAIT, `!!document.querySelector('.auto-hub') || ${PRESS('[data-testid=sidenav-more]')}`, WAIT, `!!document.querySelector('.auto-hub') || ${NAV('Automat')}`, WAIT, WAIT, LOOK('.auto-hub')],
    customizations: [NAV('Anpass|Customiz'), WAIT, WAIT, LOOK('.cust-hub')],
  } },
];

/** Why the page cannot be opened here, or ''. */
function cannot() {
  const page = path.join(root, 'dist', 'index.html'); if (!fs.existsSync(page)) return 'dist is not built (npm run build)';
  const built = fs.statSync(page).mtimeMs; let newer = '';
  const look = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) look(f); else if (fs.statSync(f).mtimeMs > built) newer = f; } };
  look(path.join(root, 'src')); if (newer) return `dist is older than ${path.relative(root, newer)} (npm run build)`;
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return 'no display';
  if (!process.env.CI && process.env.AKRON_TEST_ELECTRON !== '1') return 'Electron is started on nobody\'s own computer (AKRON_TEST_ELECTRON=1 asks for it)';
  let bin = ''; try { bin = require('electron'); } catch (_) { return 'electron is not installed'; }
  return typeof bin === 'string' && fs.existsSync(bin) ? '' : 'electron is not installed';
}
const why = cannot();

test('sidebar, talk and side pane stand inside the window, numbers and names are whole', { skip: why || false, timeout: 200000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-surfaces-')); const what = path.join(dir, 'what.json'); const out = path.join(dir, 'out.json');
  fs.writeFileSync(what, JSON.stringify({ variants }));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const err = await new Promise((resolve, reject) => { const p = spawn(require('electron'), [path.join(__dirname, 'helpers', 'narrow-page', 'main.js'), what, out, process.env.AKRON_TEST_PICTURES || ''], { env, stdio: ['ignore', 'ignore', 'pipe'] }); let e = ''; p.stderr.on('data', (d) => { e = (e + d).slice(-1500); }); const late = setTimeout(() => p.kill('SIGKILL'), 180000); p.on('error', reject); p.on('exit', () => { clearTimeout(late); resolve(e); }); });
  assert.ok(fs.existsSync(out), `the page was not opened: ${err}`);
  const pages = JSON.parse(fs.readFileSync(out, 'utf8')).report; const bad = []; let panes = 0;
  for (const p of pages) {
    if (p.asks && p.asks.pane) {
      const s = p.asks.pane; panes += 1; assert.equal(s.width, p.width);
      if (!s.pane) bad.push(`${p.label}: the pane is not there`); else if (s.pane[1] > s.width + 1 || s.pane[0] < 318) bad.push(`${p.label}: the pane is ${s.pane[0]} wide and ends at ${s.pane[1]} of ${s.width}`);
      if (s.talk < 340) bad.push(`${p.label}: the talk has ${s.talk}`);
      if (s.folded !== (s.width < 920)) bad.push(`${p.label}: the sidebar is ${s.folded ? '' : 'not '}folded`);
      if (s.chips < 5) bad.push(`${p.label}: only ${s.chips} chips`); if (s.cut.length) bad.push(`${p.label}: cut in the status bar: ${s.cut.join(' | ')}`);
    }
    if (p.asks && p.asks.unfold) { const u = p.asks.unfold; if (u.folded || u.pane || u.side < 240) bad.push(`${p.label}: the button unfolds the sidebar and puts the pane away: ${JSON.stringify(u)}`); }
    for (const id of ['notices', 'automations', 'customizations']) if (p.asks && id in p.asks) { const r = p.asks[id]; if (!r) { bad.push(`${p.label}: ${id} did not open`); continue; } for (const k of ['off', 'over']) if (r[k].length) bad.push(`${p.label} ${id} ${k}: ${r[k].join(' | ')}`); if (r.wide > 1) bad.push(`${p.label} ${id} is ${r.wide} wider than the window`); }
  }
  assert.equal(panes, 6, JSON.stringify(pages.map((p) => p.faults)).slice(0, 500)); assert.deepEqual(bad, []);
});

test('the sidebar is drawn folded only where a side pane takes its room', async () => {
  const { paneIsTight } = await import('../src/utils/narrowWindow.js');
  const win = (w, dock) => ({ innerWidth: w, localStorage: { getItem: () => dock || null } });
  assert.deepEqual([[759], [760], [919], [920], [800, 'left'], [800, 'top'], [800, 'bottom']].map(([w, d]) => paneIsTight(win(w, d))), [false, true, true, false, true, false, false]);
  assert.equal(paneIsTight(null), false); assert.equal(paneIsTight({ innerWidth: 800, localStorage: { getItem() { throw new Error('shut'); } } }), true);
});

test('small rules of the pages around the talk stay', () => {
  const src = (...p) => fs.readFileSync(path.join(root, 'src', ...p), 'utf8');
  const first = src('components', 'firstrun', 'FirstRun.jsx');
  assert.doesNotMatch(first, /[✳✴]/, 'the brand is its own sign: macOS draws that character as a green emoji');
  assert.match(first, /disabled=\{i > step && !canContinue\}/, 'a step that cannot be opened yet is not a button that does nothing');
  assert.match(src('components', 'chat', 'WorkspaceViews.jsx'), /className="sp-add-menu" ref=\{placeAddMenu\}/, 'the menu of the pane keeps inside the window');
  assert.match(src('ide', 'preview', 'livePreview.css'), /@media \(max-width: 1100px\) \{\s*\.ide-editor-area\.has-live-preview \{ flex-direction: column; \}/);
  assert.match(src('ide', 'ide.css'), /grid-template-columns: repeat\(auto-fit, minmax\(min\(100%, 150px\), 1fr\)\)/, 'the debugger\'s lists fold');
  assert.match(src('ide', 'ide.css'), /\.clone-signin \{[^}]*min-height: 0; overflow-y: auto;/, 'many accounts scroll inside the clone dialog');
  assert.match(first, /aria-label="Skip setup" ref=\{intoView\}/, 'the question of "Set up later" comes into view');
  assert.doesNotMatch(src('components', 'MissionControlPane.jsx'), /need\{nNeeds/, 'one sentence, translated whole ("0 need dich")');
  assert.match(src('styles', 'app-1-base.css'), /\.rv-body > \.env-empty \{ padding: 10px 12px; \}/, 'the review pane\'s message does not touch the edge');
  assert.match(src('styles', 'first-run.css'), /\.fr-test \{ flex: none; white-space: nowrap;/, '"Play a test" stays on one line');
  assert.match(src('styles', 'narrow-window.css'), /\.ide-tabs-scroll:not\(:empty\) \{ min-width: 104px; \}\n@container \(max-width: 420px\) \{\n  \.ide-tabs-bar :is\(\.ide-ghost, \.ide-icon-btn:not\(\.active\), \.ide-save-key\) \{ display: none; \}/, 'the open file keeps its tab beside "Preview" and "Save"');
  assert.match(src('ide', 'MonacoPane.jsx'), /Save <kbd className="ide-save-key">/, '"Save" is not cut in a narrow editor: its shortcut goes first');
  assert.match(src('styles', 'narrow-window.css'), /\.ide-tabs-bar \.ide-md-toggle \{ display: block; flex-shrink: 1;/, 'only "Preview" gives way, not the short key beside it');
  assert.match(src('ide', 'MonacoPane.jsx'), /'ide-mini-action ide-md-toggle' \+ \(mdPreviewOn/);
  const gate = src('styles', 'app-4-team-ide.css');
  assert.match(gate, /\.license-gate \{[^}]*grid-template-columns: minmax\(0, 1fr\)/, 'a long account address does not push the card aside');
  assert.match(gate, /\.license-card \{[^}]*grid-template-columns: minmax\(0, 1fr\)/);
  assert.match(gate, /\.license-card p \{ overflow-wrap: anywhere; \}/);
  assert.match(src('components', 'LicenseGate.jsx'), /st\.signInAgain && st\.email\s*\? tf\('Akron Code is no longer signed in as \{email\}/, 'the lost sign-in is told in the app\'s language');
  assert.match(src('ide', 'monacoSetup.js'), /'#131316'[^}]*'editorLineNumber\.foreground': '#85858f'[^]*'#ffffff'[^}]*'editorLineNumber\.foreground': '#6b6b76'/, 'line numbers read at 4.5:1');
  assert.match(src('ide', 'ide.css'), /\.ide-debug-col \{[^}]*min-width: 0;/, 'the debug console keeps its last button in a narrow column');
  assert.match(first, /className="fr-agent-sub" title=\{sub\}/, 'a cut line can be read');
  assert.match(src('components', 'chat', 'EnvPanelView.jsx'), /\{remoteDir \|\| cwd \? <>\{folderName\}[^\n]*: 'No folder'\}/, 'no "~ · ~" where no folder is open');
  assert.equal((src('ide', 'MindMapView.jsx').match(/flexWrap: 'wrap'/g) || []).length >= 2, true);
});

test('a button that shows only a cross says what it does', () => {
  const bad = [];
  const look = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const f = path.join(d, e.name);
    if (e.isDirectory()) { look(f); continue; }
    if (!f.endsWith('.jsx')) continue;
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/<button\b((?:=>|[^>])*)>\s*[×✕✖]\s*<\/button>/g)) if (!/aria-label=|title=/.test(m[1])) bad.push(path.relative(root, f) + ' ' + m[1].trim().slice(0, 60));
  } };
  look(path.join(root, 'src'));
  assert.deepEqual(bad, []);
});

test('a plan\'s limit speaks the app\'s language', async () => {
  const url = (...p) => require('node:url').pathToFileURL(path.join(root, 'src', ...p)).href;
  const sb = await import(url('utils', 'statusBar.js')); const { _test } = await import(url('i18n-dom.js'));
  const src = (...p) => fs.readFileSync(path.join(root, 'src', ...p), 'utf8');
  const de = JSON.parse(src('locales', 'de.json')); const now = Date.now();
  for (const k of ['lifts {when}', 'lifts {when} · in {left}', 'at limit ({window})', 'week']) assert.ok(de[k], k);
  assert.equal(_test.tf(de, 'at limit ({window})', { window: '5h' }), 'am Limit (5h)');
  const row = { windows: [{ name: '5-hour', used: 0.4 }, { name: 'weekly', used: 0.9, resetAtMs: now + 3 * 86400000 }] };
  assert.match(sb.compactLine(row, now), /^40% 5h · 90% week · lifts [^·]+$/, 'without the time left, whatever the language');
  assert.doesNotMatch(src('utils', 'statusBar.js'), /replace\(\/ · in/, 'no English word is cut out of a translated line');
});
