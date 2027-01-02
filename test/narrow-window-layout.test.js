'use strict';
// A narrow window shows only the talk, whole: the built page is opened in a window nobody sees, at every width, in both views,
// light and dark, in seven languages, with a long model name and with a job under way. Whatever is cut, stands outside its
// parent, lies over something else or breaks its row is named (test/helpers/narrow-page/measure.js).
require('./helpers/seal-home');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { spawn } = require('node:child_process');
const root = path.join(__dirname, '..');

const LONG = 'anthropic/claude-sonnet-5-6-20260915-extended-thinking-preview';
const WIDTHS = [360, 420, 520, 700, 900];
const variants = [];
for (const view of ['ide', 'agent']) {
  for (const [locale, theme] of [['en', 'dark'], ['de', 'light'], ['hi', 'dark'], ['ar', 'light']]) {
    variants.push({ view, locale, theme, job: 'swoopdive', compact: true, widths: [440, 360], model: locale === 'de' ? LONG : undefined });
    variants.push({ view, locale, theme, job: 'run', widths: WIDTHS, model: locale === 'en' || locale === 'ar' ? LONG : undefined });
    variants.push({ view, locale, theme, swoopdive: true, widths: WIDTHS });
  }
  for (const locale of ['fr', 'es', 'bn', 'zh-CN']) variants.push({ view, locale, theme: 'light', swoopdive: true, widths: [360, 900, 1000], model: locale === 'es' ? LONG : undefined }, { view, locale, theme: 'dark', job: 'swoopdive', compact: true, widths: [360, 440] });
}

const SEEN = (sel) => `(() => { const e = document.querySelector('${sel}'); if (!e || !e.checkVisibility({ visibilityProperty: true })) return null; const r = e.getBoundingClientRect(); const on = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return { left: Math.round(r.left), right: Math.round(r.right), front: !!on && (e === on || e.contains(on)), solid: !/^(transparent|rgba\\(.*, *(0|0?\\.\\d+)\\))$/.test(getComputedStyle(e).backgroundColor) }; })()`;
const PRESS = (sel) => `(() => { const e = document.querySelector('${sel}'); if (!e) return false; e.click(); return true; })()`;
// The kept, hidden view has the same button: the one that can be seen is pressed.
const PRESS_PANE = "(() => { const e = [...document.querySelectorAll('.conv-env-btn')].find((x) => /side pane/i.test(x.title) && x.checkVisibility({ visibilityProperty: true })); if (!e) return false; e.click(); return true; })()";
for (const [view, theme] of [['ide', 'dark'], ['agent', 'light']]) variants.push({ view, locale: 'en', theme, widths: [520], asks: {
  paneFirst: [SEEN('.session-pane')], pane: [PRESS_PANE, SEEN('.session-pane')], paneAgain: [PRESS_PANE, SEEN('.session-pane')],
  listFirst: [SEEN('.sidebar')], list: [PRESS('[data-testid=narrow-list]'), SEEN('.sidebar')], listEsc: ["document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))", SEEN('.sidebar')], listBeside: [PRESS('[data-testid=narrow-list]'), PRESS('.narrow-scrim'), SEEN('.sidebar')],
} });
// Settings, page by page: each fills the window, nothing of it runs off the side, the way out can be reached.
const SECTIONS = [...(/const SETTINGS_SECTIONS[^=]*= \[([\s\S]*?)\n\];/.exec(fs.readFileSync(path.join(root, 'src', 'App.jsx'), 'utf8')) || ['', ''])[1].matchAll(/\{ id: '([a-z-]+)', group/g)].map((m) => m[1]);
const OPEN = (id) => `window.dispatchEvent(new CustomEvent('akron:open-settings', { detail: { section: '${id}' } }))`;
const SETTINGS = `(() => { const box = document.querySelector('.settings-modal'); if (!box) return null; const W = innerWidth; const body = box.querySelector('.settings-body'); const off = [];
  const rolls = (e) => { for (let p = e.parentElement; p && p !== box; p = p.parentElement) { if (/auto|scroll/.test(getComputedStyle(p).overflowX) && p !== body && p.scrollWidth > p.clientWidth + 1) return true; } return false; };
  for (const e of box.querySelectorAll('button, input, select, textarea, h2, h3, p, label, code')) { if (!e.checkVisibility({ visibilityProperty: true })) continue; const r = e.getBoundingClientRect(); if (r.width > 2 && r.height > 2 && (r.right > W + 1 || r.left < -1) && !rolls(e)) off.push(e.tagName + ' ' + Math.round(r.left) + '..' + Math.round(r.right) + ' ' + (e.innerText || '').slice(0, 24)); }
  const done = box.querySelector('.settings-foot .primary').getBoundingClientRect(); const on = box.querySelector('.settings-nav-btn.on').getBoundingClientRect();
  return { page: box.querySelector('.settings-nav-btn.on').dataset.section, off: off.slice(0, 5), wide: body.scrollWidth - body.clientWidth, body: Math.round(body.clientWidth / W * 100), done: done.left >= 0 && done.right <= W && done.bottom <= innerHeight, on: on.left >= -1 && on.right <= W + 1 }; })()`;
for (const [locale, width] of [['en', 360], ['ar', 420], ['de', 700]]) variants.push({ view: 'agent', locale, theme: locale === 'de' ? 'light' : 'dark', widths: [width], asks: Object.fromEntries(SECTIONS.map((id) => ['settings:' + id, [OPEN(id), SETTINGS]])) });

/** Why the page cannot be measured here, or ''. */
function cannot() {
  const page = path.join(root, 'dist', 'index.html');
  if (!fs.existsSync(page)) return 'dist is not built (npm run build)';
  const built = fs.statSync(page).mtimeMs; let newest = 0; let which = '';
  const look = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) look(f); else { const t = fs.statSync(f).mtimeMs; if (t > newest) { newest = t; which = f; } } } };
  look(path.join(root, 'src'));
  if (newest > built) return `dist is older than ${path.relative(root, which)} (npm run build)`;
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return 'no display';
  if (!process.env.CI && process.env.AKRON_TEST_ELECTRON !== '1') return 'Electron is started on nobody\'s own computer (AKRON_TEST_ELECTRON=1 asks for it)';
  let bin = ''; try { bin = require('electron'); } catch (_) { return 'electron is not installed'; }
  return typeof bin === 'string' && fs.existsSync(bin) ? '' : 'electron is not installed';
}

const why = cannot();
let all = null;
const measured = () => (all ||= new Promise((resolve, reject) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-narrow-test-')); const what = path.join(dir, 'what.json'); const out = path.join(dir, 'out.json');
  fs.writeFileSync(what, JSON.stringify({ variants }));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const p = spawn(require('electron'), [path.join(__dirname, 'helpers', 'narrow-page', 'main.js'), what, out, ''], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; p.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
  const late = setTimeout(() => p.kill('SIGKILL'), 240000);
  p.on('error', reject);
  p.on('exit', (code) => { clearTimeout(late); try { resolve(JSON.parse(fs.readFileSync(out, 'utf8')).report); } catch (_) { reject(new Error(`the page was not measured (exit ${code}): ${err}`)); } });
}));

test('at every width, in every view, theme and language nothing is cut, stands outside its parent or lies over another', { skip: why || false, timeout: 260000 }, async () => {
  const pages = (await measured()).filter((x) => !x.back);
  assert.equal(pages.length, variants.reduce((n, v) => n + v.widths.length, 0), 'every page was opened and measured: ' + JSON.stringify(pages.filter((x) => !x.sees).slice(0, 2)));
  const bad = pages.filter((x) => x.faults.length);
  assert.equal(bad.length, 0, bad.slice(0, 6).map((x) => `${x.label}\n  ${x.faults.join('\n  ')}`).join('\n'));
});

test('a narrow window shows the talk and the message box, and puts editor, files, terminal and the long rows out of sight', { skip: why || false, timeout: 260000 }, async () => {
  for (const x of (await measured()).filter((p) => !p.back)) {
    for (const k of ['talk', 'box', 'model', 'mic', 'send']) assert.equal(x.sees[k], true, `${x.label}: ${k} is there`);
    if (x.width < 880) for (const k of ['editor', 'files', 'bar', 'ideStatus']) assert.equal(x.sees[k], false, `${x.label}: ${k} is out of sight`);
    if (x.width < 760) for (const k of ['status', 'list']) assert.equal(x.sees[k], false, `${x.label}: ${k} is out of sight`);
    if (x.view === 'ide' && x.width >= 900) for (const k of ['editor', 'files', 'bar', 'ideStatus']) assert.equal(x.sees[k], true, `${x.label}: ${k} is there again`);
    if (x.compact) for (const k of ['stop', 'now', 'choice']) assert.equal(x.sees[k], true, `${x.label}: while SwoopDive works, ${k} can be seen`);
    if (!x.compact) assert.equal(x.sees.stop, false, `${x.label}: SwoopDive's title only while it works`);
  }
});

test('the side pane and the list of chats come to the front when they are asked for, also from the IDE, and go again', { skip: why || false, timeout: 260000 }, async () => {
  const asked = (await measured()).filter((x) => x.asks && 'pane' in x.asks); assert.equal(asked.length, 2);
  for (const { label, asks: a } of asked) {
    assert.equal(a.paneFirst, null, label); assert.ok(a.pane && a.pane.front && a.pane.left >= 0 && a.pane.right <= 521, `${label}: the pane is there after the click: ${JSON.stringify(a.pane)}`); assert.equal(a.paneAgain, null, `${label}: and gone after the next`);
    assert.equal(a.listFirst, null, label); assert.ok(a.list && a.list.front && a.list.solid && a.list.left >= 0 && a.list.right < 521, `${label}: the list: ${JSON.stringify(a.list)}`); assert.equal(a.listEsc, null, `${label}: Esc`); assert.equal(a.listBeside, null, `${label}: a click beside it`);
  }
});

test('settings in a narrow window: every page fills it, nothing runs off the side, "Done" and the page that is open can be seen', { skip: why || false, timeout: 260000 }, async () => {
  assert.ok(SECTIONS.length > 20, `the pages of the settings: ${SECTIONS.length}`);
  const asked = (await measured()).filter((x) => x.asks && 'settings:security' in x.asks); assert.equal(asked.length, 3);
  for (const { label, asks } of asked) for (const id of SECTIONS) {
    const a = asks['settings:' + id]; assert.ok(a, `${label}: ${id} opens`); assert.equal(a.page, id, label);
    assert.deepEqual(a.off, [], `${label}: ${id}`); assert.ok(a.wide <= 1, `${label}: ${id} can be moved sideways by ${a.wide}`);
    assert.ok(a.body > 90, `${label}: ${id} has ${a.body} % of the width`); assert.ok(a.done, `${label}: ${id}: "Done"`); assert.ok(a.on, `${label}: ${id} is in view in the list`);
  }
});

test('wide again: the same files, the same line at the top of the editor, the same terminal, the same sizes', { skip: why || false, timeout: 260000 }, async () => {
  const back = (await measured()).filter((x) => x.back && !variants[x.i].asks); // opening the pane brings the Agent view along
  assert.equal(back.length, variants.filter((v) => v.view === 'ide' && !v.asks).length);
  for (const x of back) {
    assert.ok(x.before.top > 1, `the editor was scrolled before (first line ${x.before.top})`); assert.match(x.before.term, /12 tests, 12 passed/); assert.ok(x.before.editor[0] > 300);
    assert.deepEqual(x.after, x.before, x.label);
  }
});

test('a short notice does not lie over what SwoopDive does now', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'src/styles/narrow-window.css'), 'utf8'); const m = /\.akron-compact \.notif-toast-pop \{ top: (\d+)px;/.exec(css);
  assert.ok(m && Number(m[1]) >= 44 + 8 + 2 * 18 + 8 + 1, 'title bar, two lines and their edges stand above it');
});

test('which shape a window has, and what SwoopDive does now', async () => {
  const { windowShape, doingNow } = await import('../src/utils/narrowWindow.js');
  const win = (innerWidth, compact) => ({ innerWidth, document: { documentElement: { classList: { contains: (c) => !!compact && c === 'akron-compact' } } } });
  assert.deepEqual([[420, true], [420], [759], [760], [879], [880], [1400]].map(([w, c]) => windowShape(win(w, c))), ['compact', 'narrow', 'narrow', 'ide-narrow', 'ide-narrow', 'wide', 'wide']);
  assert.equal(doingNow(null), '');
});

test('Pause, Go on and Stop are three different words in every language', () => {
  for (const l of ['de', 'fr', 'es', 'ar', 'bn', 'hi', 'zh-CN']) {
    const s = fs.readFileSync(path.join(root, 'src', 'locales', fs.readdirSync(path.join(root, 'src', 'locales')).find((f) => f.startsWith(l + '.'))), 'utf8');
    const word = (k) => (s.match(new RegExp(`"${k}":\\s*"([^"]+)"`)) || [])[1];
    const three = ['Pause', 'Go on', 'Stop'].map(word); assert.ok(three.every(Boolean), `${l}: ${three}`); assert.equal(new Set(three).size, 3, `${l}: ${three}`);
  }
});
