'use strict';
// Settings, page by page, with long names, several accounts and German texts, in a narrow and in a wide window: no button is
// pressed down to a few letters a line, the plan and "session expired" are read whole, cards do not touch, every field has a
// name, and the example text in an empty field can be read (test/helpers/narrow-page opens the built page, unseen).
require('./helpers/seal-home');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const PAGES = ['system', 'appearance', 'providers', 'orchestrator', 'media', 'agentsmd', 'skills', 'project', 'worktrees', 'environments', 'migrate', 'browser', 'server', 'security', 'storage', 'runtimes'];
const LONG = 'maximiliane.donaudampfschifffahrtsgesellschaftskapitaen';
const mail = (i) => `${LONG}-${i}@verwaltung.example`;
const at = 1798160000000;
const account = (id, i, more) => ({ id: `${id}:${i}`, provider: id, account: mail(i), label: mail(i), plan: 'max', planName: 'Max 20x', source: 'oauth', ...more });
const provider = (id, label, vendor, accounts) => ({ id, label, vendor, accounts, canPasteKey: true, canBrowserSignIn: false, canManualCode: false });
const answers = {
  providerStatus: { ok: true, status: { providers: [
    provider('claude', 'Claude', 'Anthropic', [account('claude', 0), account('claude', 1, { needsSignIn: true })]),
    provider('antigravity', 'Google Gemini / Antigravity', 'Google', [account('antigravity', 2)]),
  ] } },
  planUsage: ['claude', 'antigravity'].map((v, i) => ({ account: `${v}:${i}`, label: mail(i), at, facts: { plan: 'Max 20x' }, windows: [{ name: '5-hour', key: 'five_hour', used: 0.43, resetAtMs: at + 9e6 }, { name: 'Weekly', key: 'seven_day', used: 0.87, resetAtMs: at + 3e8 }] })),
  worktreeList: { isRepo: true, root: '/work/desk', worktrees: [0, 1].map((i) => ({ path: `/work/feature-${LONG}-${i}`, branch: `feature/${LONG}/${LONG}-${i}`, head: '8ad6336f', isMain: !i, main: !i })) },
};
const OPEN = (id) => `window.dispatchEvent(new CustomEvent('akron:open-settings', { detail: { section: '${id}' } }))`;
const LOOK = `(() => {
  const box = document.querySelector('.settings-body'); const seen = (e) => e.checkVisibility({ visibilityProperty: true }); const out = { torn: [], cut: [], nameless: [], tight: [], faint: [], past: [] };
  const say = (e) => (e.innerText || e.placeholder || e.value || '').replace(/\\s+/g, ' ').trim().slice(0, 40);
  const g = document.createRange();
  for (const e of box.querySelectorAll('button, summary, .ct-row > span, .pu-head b, .check > span')) { if (!seen(e) || e.closest('.model-opt-name')) continue;
    const w = document.createTreeWalker(e, 4); for (let n = w.nextNode(); n; n = w.nextNode()) for (const m of n.textContent.matchAll(/[A-Za-z\\u00c0-\\u024f]{3,22}/g)) { g.setStart(n, m.index); g.setEnd(n, m.index + m[0].length); const tops = new Set([...g.getClientRects()].filter((r) => r.width > 0.5).map((r) => Math.round(r.top / 6))); if (tops.size > 1) out.torn.push(m[0] + ' in "' + say(e) + '"'); } }
  for (const e of box.querySelectorAll('.acct-prov .model-opt-prov, .acct-prov .acct-count, .acct-prov .prov-name')) if (seen(e) && e.scrollWidth > e.clientWidth + 1) out.cut.push(say(e));
  for (const e of box.querySelectorAll('.pu-win-used, .pu-win-lift, .oc-row-title, .acct-count, .settings-card button')) { const c = e.closest('.pu-row, .oc-row, .acct-prov, .settings-card'); if (!c || !seen(e)) continue; g.selectNodeContents(e); const R = Math.max(e.getBoundingClientRect().right, ...(e.matches('.prov-pick') ? [] : [...g.getClientRects()].map((r) => r.right))); /* an account's long name ends in dots */ let rolls = false; for (let p = e.parentElement; p && p !== c; p = p.parentElement) if (/auto|scroll/.test(getComputedStyle(p).overflowX)) rolls = true; if (!rolls && R > c.getBoundingClientRect().right + 1) out.past.push(say(e)); }
  for (const e of box.querySelectorAll('input:not([type=hidden]), select, textarea')) { if (!seen(e)) continue; const said = e.getAttribute('aria-label') || e.title || e.getAttribute('aria-labelledby') || e.placeholder; const label = [...(e.labels || [])][0]; if (!said && !(label && label.innerText.trim() && label.control === e)) out.nameless.push(e.tagName + ' ' + (e.parentElement.innerText || '').slice(0, 40)); }
  for (const e of box.querySelectorAll('.settings-card, .oc-group')) { let q = e.nextElementSibling; while (q && !seen(q)) q = q.nextElementSibling; if (!q || !seen(e) || !q.matches('.settings-card, .oc-group')) continue; const gap = Math.round(q.getBoundingClientRect().top - e.getBoundingClientRect().bottom); if (gap < 10 || gap > 40) out.tight.push(gap + 'px over "' + say(q) + '"'); }
  const lum = (c) => { const v = c.match(/[\\d.]+/g).slice(0, 3).map((x) => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
  const ground = lum(document.documentElement.dataset.theme === 'light' ? 'rgb(255,255,255)' : 'rgb(19,19,22)');
  for (const e of box.querySelectorAll('input, textarea')) { if (!e.placeholder || !seen(e)) continue; const l = lum(getComputedStyle(e, '::placeholder').color); const k = (Math.max(l, ground) + 0.05) / (Math.min(l, ground) + 0.05); if (k < 4.5) out.faint.push(k.toFixed(2) + ' ' + e.placeholder.slice(0, 30)); }
  const clock = box.querySelector('input[type=time]'); out.clock = clock ? getComputedStyle(clock).colorScheme : ''; out.page = document.querySelector('.settings-nav-btn.on').dataset.section;
  for (const k of Object.keys(out)) if (Array.isArray(out[k])) out[k] = [...new Set(out[k])].slice(0, 6);
  return out; })()`;
const asks = Object.fromEntries([...PAGES, 'notifications'].map((id) => [id, [OPEN(id), 'new Promise((r) => setTimeout(() => r(1), 350))', LOOK]]));
const variants = [
  { view: 'agent', locale: 'de', theme: 'dark', widths: [380], answers, asks },
  { view: 'agent', locale: 'de', theme: 'light', widths: [1200], answers, asks },
  { view: 'agent', locale: 'en', theme: 'dark', widths: [800], answers, asks },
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

test('settings: buttons keep their words, plans are read whole, cards stand apart, fields have names and readable examples', { skip: why || false, timeout: 200000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-settings-tidy-')); const what = path.join(dir, 'what.json'); const out = path.join(dir, 'out.json');
  fs.writeFileSync(what, JSON.stringify({ variants }));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const err = await new Promise((resolve, reject) => { const p = spawn(require('electron'), [path.join(__dirname, 'helpers', 'narrow-page', 'main.js'), what, out, ''], { env, stdio: ['ignore', 'ignore', 'pipe'] }); let e = ''; p.stderr.on('data', (d) => { e = (e + d).slice(-1500); }); const late = setTimeout(() => p.kill('SIGKILL'), 180000); p.on('error', reject); p.on('exit', () => { clearTimeout(late); resolve(e); }); });
  assert.ok(fs.existsSync(out), `the page was not opened: ${err}`);
  const pages = JSON.parse(fs.readFileSync(out, 'utf8')).report; assert.equal(pages.length, variants.length, JSON.stringify(pages.map((p) => p.faults)).slice(0, 600));
  const bad = [];
  for (const p of pages) for (const id of Object.keys(asks)) {
    const r = p.asks[id]; assert.equal(r && r.page, id, `${p.label}: ${id} opens`);
    for (const k of ['torn', 'cut', 'past', 'nameless', 'tight', 'faint']) if (r[k].length) bad.push(`${p.label} ${id} ${k}: ${r[k].join(' | ')}`);
    if (id === 'notifications' && p.theme === 'dark') assert.equal(r.clock, 'dark', 'the clock of a time field is drawn for a dark window');
  }
  assert.deepEqual(bad, []);
});

test('a short notice does not lie over the way out of the settings', () => {
  assert.match(read('src/styles/settings-tidy.css'), /:root:not\(\.akron-compact\) \.app:has\(> \.settings-fullscreen\) \.notif-toast-pop \{ top: auto; bottom: \d+px; \}/);
  assert.match(read('src/main.jsx'), /narrow-window\.css'[\s\S]*settings-tidy\.css'[\s\S]*carbon-everywhere\.css'/);
});

test('a connector that cannot be used yet is not faded with its words', () => {
  assert.match(read('src/styles/settings-tidy.css'), /\.plugin-card\.unavailable \{ opacity: 1;/);
});

test('shortcuts in the settings are named as this computer writes them', async () => {
  assert.doesNotMatch(read('src/components/settings/SettingsModalBody.jsx'), /CmdOrCtrl/);
  const { platformKeys } = await import('../src/ide/shortcuts.js');
  assert.equal(platformKeys('⌘⇧Space', 'win32'), 'Ctrl+Shift+Space'); assert.equal(platformKeys('⌘⇧Space', 'darwin'), '⌘⇧Space');
});
