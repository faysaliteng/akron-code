'use strict';
// A calm narrow window (owner's photo, 25 Dec 2026: "99+" in red, "click 507 473", "38 failed", three lines for each waiting
// message, five rows for one text field). The built page is opened in a window nobody sees and measured: one quiet line for
// each waiting message with every function in its menu, one row under the words, the chat's name first in its bar.
require('./helpers/seal-home');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const { spawn } = require('node:child_process'); const { pathToFileURL } = require('node:url');
const root = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(root, ...p), 'utf8');

/* ---------- words ---------- */

test('what the hands do stands there in words: no place on the screen, no number of an element', async () => {
  const { linesInWords: l, swoopdiveStep: s, handInWords: h } = await import(pathToFileURL(path.join(root, 'src/utils/handWords.js')).href);
  const words = {
    'click 507 473': 'clicks on the screen',
    'click 507 473 · click 12 40 · type e4 "Reading lamp, brass"': 'clicks on the screen · types “Reading lamp, brass”',
    'click Color +120 +0 · click Next at 300 400': 'clicks Color · clicks Next',
    'click Name · press cmd+a · type 9 characters · press Return · press Save': 'clicks Name · presses cmd+a · types a text · presses Return · clicks Save',
    'fill Email = kim@example.com · pick Size = L · on Bold · off Wrap · set Volume = 63': 'fills in Email · chooses L · switches Bold on · switches Wrap off · sets Volume to 63',
    'goto "https://www.example.com/shop/" · wait gone Loading · look 300 400 · scroll 20': 'opens example.com/shop · waits a moment · looks at the screen · scrolls the page',
    'type a · b\\n · key cmd+l': 'types “a · b” · presses cmd+l',
    'if Save password: click Not now · tell I take the second one.': 'clicks Not now',
    'stroke 300 400 > 350 320 · drag 100 200 > 300 400': 'draws on the screen · drags something',
    'press Name = 1500 · type 1200': 'clicks Name · types “1200”',
  };
  for (const [line, said] of Object.entries(words)) assert.equal(l(line), said, line);
  assert.equal(s({ did: 'click 507 473' }), 'clicks on the screen'); assert.equal(s({ steps: [{ action: 'click', name: 'Next product' }, { action: 'scroll' }] }), 'clicks Next product · scrolls the page');
  assert.equal(h('type', 'hunter2', { secret: true }), 'types the password'); assert.equal(h('left_click'), 'clicks on the screen'); assert.equal(h('screenshot'), 'looks at the screen');
  assert.match(read('src', 'styles', 'rtl-code-ltr.css'), /\[dir="rtl"\] :is\(\.tool-args, \.live-tool-target\)\.in-words \{ direction: rtl;/, 'an Arabic sentence runs from the right');
  // Each of these is in the list that all seven languages translate (test/locales-in-sync.test.js).
  const en = new Set(JSON.parse(read('src', 'locales', 'en.json')));
  const used = [...read('src', 'utils', 'handWords.js').matchAll(/tf\('((?:[^'\\]|\\.)+)'/g)].map((m) => m[1]); assert.ok(used.length > 15);
  assert.deepEqual(used.filter((k) => !en.has(k)), []);
});

test('something new is a dot, not a number in red; how many stands in the title', () => {
  for (const f of ['src/components/NotificationCenter.jsx', 'src/components/inbox/ActivityInbox.jsx']) {
    const src = read(f); assert.doesNotMatch(src, /99\+/, f); assert.match(src, /<span className=\{'notif-badge[^>]*aria-hidden="true" \/>/, f); assert.match(src, /unread/, f);
  }
  const css = read('src', 'styles', 'workspace-panels.css'); const dot = /\.notif-badge \{([^}]*)\}/.exec(css)[1];
  assert.match(dot, /width: 7px; height: 7px;/); assert.doesNotMatch(dot, /font|padding|color: /);
});

test('"1 working" is no warning, and the hint of the first page is read whole', () => {
  assert.match(read('src', 'styles', 'workspace-tree.css'), /\.sb-running \{ color: var\(--text-200\); \}/);
  assert.doesNotMatch(/\.wqs-tip \{([^}]*)\}/.exec(read('src', 'styles', 'app-4-team-ide.css'))[1], /nowrap|ellipsis|overflow/);
});

/* ---------- the built page ---------- */

const SEEN = "const seen = (e) => !!e && e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && e.getBoundingClientRect().width > 1; const one = (s) => [...document.querySelectorAll(s)].find(seen); const box = (e) => { if (!e) return null; const r = e.getBoundingClientRect(); return { x: Math.round(r.x), r: Math.round(r.right), y: Math.round(r.y), b: Math.round(r.bottom), w: Math.round(r.width), h: Math.round(r.height) }; };";
const run = (code) => `(() => { ${SEEN} ${code} })()`;
const PRESS = (sel) => run(`const e = one('${sel}'); if (!e) return false; e.focus(); e.click(); return true;`);
const WRITE = (text) => run(`const t = one('.composer textarea'); t.focus(); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(t, ${JSON.stringify(text)}); t.dispatchEvent(new Event('input', { bubbles: true })); setTimeout(() => t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })), 150); return true;`);
const ESC = "(document.activeElement || document.body).dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))";
const BOX = run(`return { width: innerWidth, row: box(one('.composer-topbar')), pill: box(one('.swoopdive-pill')), on: (one('.swoopdive-pill') || { getAttribute() {} }).getAttribute('aria-label'), more: box(one('[data-testid=composer-more]')), stop: box(one('button.send.stop')),
  keys: ['.composer-topbar .reason-pick', '.composer-topbar .swarm-pill', '.composer-topbar .mode-toggle', '.composer-topbar .perm-pill', '.composer-topbar .wand-btn', '.composer-topbar .finish-bell'].map((s) => !!one(s)), foot: box(one('.composer-foot')) };`);
// React has drawn the page for this width (a busy machine is late with it).
const DRAWN = `(async () => { ${SEEN} for (let i = 0; i < 60 && (innerWidth < 760) === !one('[data-testid=composer-more]'); i++) await new Promise((r) => setTimeout(r, 50)); return true; })()`;
const QUEUE = run(`return { rows: [...document.querySelectorAll('.queue-chip')].filter(seen).map((r) => ({ row: box(r), text: box(r.querySelector('.queue-chip-text')), way: getComputedStyle(r.querySelector('.queue-chip-text')).direction, said: r.querySelector('.queue-chip-text').innerText, keys: [...r.querySelectorAll('button')].filter(seen).map(box) })), head: !!one('.queue-head-btn'), bar: box(one('.queue-bar')) };`);
const MENU = run(`const m = one('.queue-menu'); return m && { box: box(m), items: [...m.querySelectorAll('[role=menuitem]')].map((b) => ({ words: b.innerText.trim(), off: b.disabled, ...box(b) })), in: m.contains(document.activeElement) };`);
const ITEM = (n) => run(`const b = [...document.querySelectorAll('.queue-menu [role=menuitem]')].at(${n}); if (!b) return false; b.click(); return true;`);
const TITLE = run("return { bar: box(one('.conv-toolbar')), title: box(one('.conv-title-text')), keys: [...document.querySelectorAll('.conv-toolbar button')].filter(seen).length };");
const LONGEST = 'Use the contact address of the shop for the last three products, not mine';

const variants = [];
for (const locale of ['en', 'de', 'ar']) variants.push({ view: 'agent', locale, theme: locale === 'de' ? 'light' : 'dark', job: 'run', widths: [420], asks: {
  queue: [WRITE(LONGEST), WRITE('Then a short list'), WRITE('And close the page'), QUEUE],
  menu: [PRESS('.queue-chip:nth-child(2) [data-testid=queue-more]'), MENU], closed: [ESC, run("return { menu: !!one('.queue-menu'), focus: (document.activeElement || {}).dataset?.testid };")],
  up: [PRESS('.queue-chip:nth-child(2) [data-testid=queue-more]'), ITEM(2), QUEUE],
  paused: [PRESS('.queue-chip:nth-child(1) [data-testid=queue-more]'), ITEM(-2), QUEUE],
  gone: [PRESS('.queue-chip:nth-child(1) [data-testid=queue-more]'), ITEM(-1), run("return !!one('.queue-bar');")],
} });
for (const locale of ['en', 'fr']) for (const swoopdive of [false, true]) variants.push({ view: 'agent', locale, theme: 'dark', swoopdive, widths: [360, 420, 520, 700, 1000], asks: { box: [DRAWN, BOX], title: [TITLE] } });
variants.push({ view: 'agent', locale: 'en', theme: 'light', widths: [360, 420], asks: { shut: [DRAWN, BOX], open: [PRESS('[data-testid=composer-more]'), BOX], again: [PRESS('[data-testid=composer-more]'), BOX] } });
variants.push({ view: 'agent', locale: 'en', theme: 'dark', widths: [420], asks: { audit: [PRESS('.conv-pop-wrap .conv-env-btn'), run("const e = one('.conv-pop-item.narrow-only'); if (!e) return null; const r = box(e); e.click(); return r;"), run("return !!one('.sa-drawer');")] } });
// SwoopDive is on and macOS has not allowed it yet: one key more in the row, in every language.
for (const locale of ['en', 'de', 'fr', 'es', 'ar', 'hi', 'bn', 'zh-CN']) variants.push({ view: 'agent', locale, theme: 'dark', swoopdive: true, widths: [360, 420], answers: { swoopdive: { ok: true, supported: true, enabled: true, missing: ['accessibility', 'screen'], sends: 'ask' } }, asks: { allow: [DRAWN, run("const e = one('.composer-foot .swoopdive-fix'); return e && { ...box(e), name: e.getAttribute('aria-label') };")] } });
// A question in the narrowest window, and the list of settings pages at its narrowest.
const QUESTION = { type: 'question', id: 'q1', question: 'Should old notes be kept as well?', questions: [{ question: 'Should old notes be kept as well?', header: 'Old notes', options: [{ label: 'Yes, for 30 days', description: 'Needs a little more space' }, { label: 'No', description: 'Only the newest file stays' }] }] };
variants.push({ view: 'agent', locale: 'de', theme: 'dark', job: 'run', widths: [360], asks: { question: [`(() => { const r = window.__page.runs[0]; window.__page.send({ runId: r.runId, convId: r.convId, ...${JSON.stringify(QUESTION)} }); return true; })()`, run("const c = one('.question-dock-custom'); return c && { box: box(c), keys: [...c.children].filter(seen).map(box) };")] } });
variants.push({ view: 'agent', locale: 'en', theme: 'dark', widths: [760], asks: { settings: ["window.dispatchEvent(new CustomEvent('akron:open-settings', { detail: { section: 'general' } }))", run("return [...document.querySelectorAll('.settings-nav-btn > span:not(.icon):not(.settings-nav-pill)')].filter(seen).map((e) => [e.innerText, e.scrollWidth - e.clientWidth]);")] } });

function cannot() {
  const page = path.join(root, 'dist', 'index.html'); if (!fs.existsSync(page)) return 'dist is not built (npm run build)';
  const built = fs.statSync(page).mtimeMs; let old = '';
  const look = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) look(f); else if (fs.statSync(f).mtimeMs > built) old = f; } }; look(path.join(root, 'src'));
  if (old) return `dist is older than ${path.relative(root, old)} (npm run build)`;
  if (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return 'no display';
  if (!process.env.CI && process.env.AKRON_TEST_ELECTRON !== '1') return 'Electron is started on nobody\'s own computer (AKRON_TEST_ELECTRON=1 asks for it)';
  let bin = ''; try { bin = require('electron'); } catch (_) { return 'electron is not installed'; }
  return typeof bin === 'string' && fs.existsSync(bin) ? '' : 'electron is not installed';
}
const why = cannot(); let all = null;
const measured = () => (all ||= new Promise((resolve, reject) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-calm-test-')); const what = path.join(dir, 'what.json'); const out = path.join(dir, 'out.json'); fs.writeFileSync(what, JSON.stringify({ variants }));
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE; delete env.NODE_OPTIONS;
  const p = spawn(require('electron'), [path.join(__dirname, 'helpers', 'narrow-page', 'main.js'), what, out, ''], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let err = ''; p.stderr.on('data', (d) => { err = (err + d).slice(-2000); }); const late = setTimeout(() => p.kill('SIGKILL'), 150000); p.on('error', reject);
  p.on('exit', (code) => { clearTimeout(late); try { resolve(JSON.parse(fs.readFileSync(out, 'utf8')).report.filter((x) => !x.back)); } catch (_) { reject(new Error(`the page was not measured (exit ${code}): ${err}`)); } });
}));
const page = { skip: why || false, timeout: 170000 };

test('a waiting message is one quiet line with its words first, and its menu does everything the buttons did', page, async () => {
  const rows = (await measured()).filter((x) => x.asks && x.asks.queue); assert.equal(rows.length, 3);
  for (const { label, asks: a } of rows) {
    assert.equal(a.queue.rows.length, 3, label);
    for (const r of a.queue.rows) {
      assert.equal(r.way, 'ltr', `${label}: English words are cut at their end, also in an Arabic window`);
      assert.ok(r.row.h <= 34, `${label}: one line, ${r.row.h} high`); assert.ok(r.text.w >= r.row.w * 0.6 || r.said.length < 24, `${label}: the words have ${r.text.w} of ${r.row.w}`);
      assert.equal(r.keys.length, 2, label); for (const k of r.keys) assert.ok(k.w >= 28 && k.h >= 28, `${label}: a key of ${k.w} × ${k.h}`);
    }
    assert.ok(a.queue.bar.h <= 3 * 34 + 14, `${label}: no heading, no second line: ${a.queue.bar.h}`); assert.equal(a.queue.head, false, label);
    // Edit, Pause, Move up, Move down, Delete | Pause Queue, Clear All
    assert.equal(a.menu.items.length, 7, label); assert.equal(new Set(a.menu.items.map((x) => x.words)).size, 7, label); assert.equal(a.menu.in, true, `${label}: the keyboard is in the menu`);
    assert.ok(a.menu.box.x >= 0 && a.menu.box.r <= 420 && a.menu.box.y >= 0, `${label}: the menu is whole: ${JSON.stringify(a.menu.box)}`);
    assert.deepEqual(a.closed, { menu: false, focus: 'queue-more' }, `${label}: Escape closes it, and the keyboard is where it was`);
    assert.equal(a.up.rows[0].said, 'Then a short list', `${label}: moved up`);
    assert.equal(a.paused.head, true, `${label}: a queue that stands still says so, with the way to go on`); assert.equal(a.gone, false, `${label}: Clear All`);
  }
});

test('a narrow window has one row under the words; SwoopDive\'s sign is there at every width, "…" opens the rest', page, async () => {
  const at = (await measured()).filter((x) => x.asks && x.asks.box); assert.equal(at.length, 20);
  for (const { label, asks: { box: b } } of at) {
    assert.ok(b.pill && b.pill.h >= 28 && b.pill.w >= 28 && b.pill.x >= 0 && b.pill.r <= b.width, `${label}: SwoopDive's sign ${JSON.stringify(b.pill)}`); assert.ok(b.on, `${label}: it has a name`);
    if (b.width < 760) { assert.equal(b.row, null, `${label}: no second row`); assert.ok(b.more.h >= 28 && b.more.w >= 28, label); assert.ok(b.foot.h <= 40, `${label}: ${b.foot.h}`); } else { assert.ok(b.row, `${label}: room for both`); assert.equal(b.more, null, label); }
  }
  const asked = (await measured()).filter((x) => x.asks && x.asks.open); assert.equal(asked.length, 2);
  for (const { label, asks: a } of asked) { assert.equal(a.shut.row, null, label); assert.ok(a.open.row && a.open.row.r <= a.open.width, label); assert.deepEqual(a.open.keys, [true, true, true, true, true, true], `${label}: thinking, team, Build | Plan, permissions, wand, bell`); assert.equal(a.again.row, null, label); }
});

test('a missing permission is one key more beside SwoopDive\'s sign, and the row stays whole in every language', page, async () => {
  const at = (await measured()).filter((x) => x.asks && 'allow' in x.asks); assert.equal(at.length, 16);
  for (const { label, faults, asks: { allow: k } } of at) { assert.ok(k && k.w >= 28 && k.h >= 28 && k.name, `${label}: ${JSON.stringify(k)}`); assert.deepEqual(faults, [], label); }
});

test('the chat\'s name has the most room in its bar, and what left the bar stands in the menu', page, async () => {
  const at = (await measured()).filter((x) => x.asks && x.asks.title && x.width === 420); assert.equal(at.length, 4);
  for (const { label, asks: { title: t } } of at) { assert.ok(t.title.w >= t.bar.w * 0.55, `${label}: ${t.title.w} of ${t.bar.w}`); }
  const [{ asks }] = (await measured()).filter((x) => x.asks && 'audit' in x.asks); assert.equal(asks.audit, true, 'Security & Audit opens from the menu');
});

test('"Send" stays inside the question box, and every settings page has its whole name in the list', page, async () => {
  const [{ asks: q }] = (await measured()).filter((x) => x.asks && 'question' in x.asks); assert.ok(q.question && q.question.keys.length === 2, 'the question is there');
  for (const k of q.question.keys) assert.ok(k.x >= q.question.box.x && k.r <= q.question.box.r, JSON.stringify(q.question));
  const [{ asks: s }] = (await measured()).filter((x) => x.asks && 'settings' in x.asks); assert.ok(s.settings.length > 20, `${s.settings.length}`); assert.deepEqual(s.settings.filter(([, over]) => over > 1), []);
});
