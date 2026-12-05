'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 19 / 86 / 109, and the owner on 5 Dec 05:31 and 05:55 ("showcase the main usage, the main feature, and good
// animation"; "on the right side of the hero, a small main concept demo"; "do not duplicate anything"): a small
// drawing of Akron's chat on the right of the hero. You ask once; Auto reads the
// request and your plans and picks Claude; the agent reads, edits and runs the tests in the editor and terminal;
// Claude reaches its 5-hour limit and Codex carries on in the same chat until the tests pass. One scene that plays
// in once and holds (owner 03:11: no slide show); the HTML is the last frame, so it reads without script and under
// reduced motion. The changelog page and the release badge come from CHANGELOG.md up to the published version
// (scripts/site/build-changelog.mjs).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const PUB = path.join(__dirname, '..', 'website', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');

const { createHash } = require('node:crypto');
const hero = () => { const html = read('index.html'); return html.slice(html.indexOf('<figure class="hero-run"'), html.indexOf('</figure>', html.indexOf('id="hero-run"'))); };

test('the hero: the main idea in a small chat window on the right, and its HTML is the last frame', () => {
  const html = read('index.html');
  const fig = hero();
  assert.ok(fig.length > 2000, 'the figure is there');
  // owner 05:55: on the right side of the hero, small, like before; nothing drawn twice (the tour shows the full app)
  const grid = html.indexOf('<div class="container hero-grid">');
  assert.ok(grid > 0 && html.indexOf('<div class="hero-copy">') > grid && html.indexOf('<figure class="hero-run"') > html.indexOf('<div class="hero-copy">'), 'text left, demo right');
  assert.match(fig, /^<figure class="hero-run" id="hero-run" aria-labelledby="hero-run-cap">\s*<div class="tw hr" aria-hidden="true">/);
  assert.doesNotMatch(fig, /tw-side|tw-pane(?!l)|tw-ptabs|hr-view/, 'only the chat column: no sidebar, no editor or terminal pane');
  assert.equal((html.match(/class="tw hr"/g) || []).length, 1, 'one hero window');
  assert.match(html, /<script src="\/assets\/hero-run\.js\?v=[0-9a-f]{10}" defer><\/script>/);
  assert.doesNotMatch(html, /route-demo/, 'the routing schematic is gone');
  assert.ok(!fs.existsSync(path.join(PUB, 'assets', 'route-demo.js')), 'and its script');
  // the story, in order: ask, Auto picks, read, edit, tests fail, limit and hand-over, edit, tests pass, answer, summary
  const order = ['tw-user-msg hr-m', 'hr-route hr-m', 'Read <code>src/checkout</code>', 'Edit <code>pay.ts</code>', '2 failing', '2 failed',
    'Claude reached its 5-hour limit', 'Codex continues in this chat', 'Edit <code>pay.test.ts</code>', '58 passing', '58 passed', 'hr-answer hr-m', 'in your plans, no API bill'];
  let at = 0;
  for (const s of order) { const i = fig.indexOf(s, at); assert.ok(i > at, `"${s}" comes next`); at = i; }
  assert.match(fig, /Add Apple Pay to the checkout and make the tests pass\./);
  assert.match(fig, /<div class="hr-pick">.*<b>claude-sonnet-5-5<\/b><span>best at code, room left on your plan<\/span><\/div>/);
  // the composer chip reads like the app's: "Auto → model"
  assert.match(fig, /data-only="claude"><svg class="ic"><use href="#ti-gauge"\/><\/svg>Auto &rarr; <span class="bi bi-claude"><\/span>claude-sonnet-5-5<\/span>/);
  assert.match(fig, /data-only="end"><svg class="ic"><use href="#ti-gauge"\/><\/svg>Auto &rarr; <span class="bi bi-openai"><\/span>gpt-6-astra<\/span>/);
  // the last frame: Claude at its limit, Codex on
  assert.match(fig, /<span class="meter limit" data-p="claude" data-start="0\.58">/);
  assert.match(fig, /<span class="meter on" data-p="codex" data-start="0\.12">/);
  assert.match(fig, /<button class="hr-replay" type="button" hidden>Replay<\/button>/);
  // official logos only, no personal data
  for (const m of fig.match(/class="bi bi-[a-z]+"/g)) assert.match(m, /bi-(claude|openai|gemini)"/);
  assert.doesNotMatch(fig, /@[a-z0-9-]+\.[a-z]{2,}|\/Users\//i, 'no e-mail or real names');
  assert.doesNotMatch(fig, /<img(?![^>]*logo-mark-tight\.svg)[^>]*>/, 'no images but the Akron mark');
});

test('motion: one scene that plays in once when first seen and then holds; Replay plays it again; no slide show', () => {
  const js = read('assets/hero-run.js');
  const code = js.replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /setInterval|SCENES|slide|dots|aria-current|for \(;;\)|while \(true\)/i, 'no loop, no slides');
  assert.doesNotMatch(js, /innerHTML|insertAdjacentHTML|outerHTML/, 'text only, never markup');
  assert.equal((js.match(/\bgo\(\)/g) || []).length, 1, 'started in one place');
  assert.match(js, /io\.disconnect\(\);\n\s*go\(\);/, 'once: the observer lets go after the first look');
  assert.match(js, /replay\.addEventListener\('click', go\)/);
  assert.match(js, /if \(replay\) replay\.hidden = false;/, 'Replay shows only after the play-in');
  // The pick: Claude is named (chat, composer, its meter) at the pick step, not before; Codex after the limit.
  const pick = js.indexOf("pop($('.hr-pick', row));");
  const claude = js.indexOf("root.dataset.stage = 'claude';");
  const limitB = js.indexOf("pop($('.hr-limit-b', row));");
  const end = js.indexOf("root.dataset.stage = 'end';");
  assert.ok(pick > 0 && claude > pick && claude - pick < 80, 'Claude is named right after the pick shows');
  assert.ok(limitB > claude && end > limitB && end - limitB < 80, 'Codex is named right after the hand-over shows');
  assert.match(js, /reset\(\) \{\n\s*root\.dataset\.stage = 'auto';/, 'the play-in starts at Auto with nothing picked');
  assert.ok(js.includes("$$('.hr-chips > span, .hr-pick, .hr-limit-b, .hr-out .tl')"), 'the test output plays in line by line');
  const css = read('assets/site.css');
  assert.match(css, /\.hero-run \[data-only\] \{ display: none; \}/);
  assert.ok(css.includes('.hero-run:not([data-stage]) [data-only~="end"]'), 'without the script the last frame shows');
});

test('reduced motion or no IntersectionObserver: the last frame at once, nothing moves', () => {
  const js = read('assets/hero-run.js');
  assert.match(js, /matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches/);
  assert.match(js, /const canPlay = !still && 'IntersectionObserver' in window;\n\s*if \(!canPlay\) \{ show\(\); return; \}/);
  assert.ok(js.indexOf('if (!canPlay)') < js.indexOf('splitWords(answer)'), 'the answer is left untouched when it does not play');
  const css = read('assets/site.css');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\) \{ \.hr \.hr-pop \{ animation: none; \}/);
});

test('it fits: a 452 px column beside the text, under it below 1100 px, rows keep their height, files restamped', () => {
  const css = read('assets/site.css');
  assert.ok(css.includes('.hero-grid { display: grid; grid-template-columns: minmax(0, 1fr) 452px; gap: 48px; align-items: center; }'));
  assert.ok(css.includes('@media (max-width: 1100px) { .hero-grid { grid-template-columns: minmax(0, 1fr); gap: 40px; } .hero-run { width: 100%; max-width: 560px; margin-inline: auto; } }'));
  assert.ok(css.includes('.hr .tw-panel { position: static; grid-template-columns: minmax(0, 1fr); animation: none; }'), 'the chat column only, whatever the tour window rules say');
  assert.ok(css.includes('.hr .tw-msgs > * { flex: none; }'), 'the fixed-height chat never squashes a row (seen 5 Dec: 14 px rows)');
  assert.ok(css.includes('@media (max-width: 400px) { .hr .tw-msgs { height: 360px; padding-inline: 10px; } .hr .tw-status .bar { display: none; }'), '320 px: nothing clipped');
  const sec = css.slice(css.indexOf('/* ---------- Hero: the main idea'), css.indexOf('/* ---------- Inside Akron Code'));
  assert.ok(sec.length > 1000, 'the hero section of the CSS');
  assert.doesNotMatch(sec, /radial-gradient|blur\(|box-shadow: 0 0 \d/, 'no glows (carbon look)');
  const html = read('index.html');
  const v = (f) => (html.match(new RegExp(`/assets/${f.replace('.', '\\.')}\\?v=([0-9a-f]+)`)) || [])[1];
  for (const f of ['site.css', 'hero-run.js']) assert.equal(v(f), createHash('md5').update(fs.readFileSync(path.join(PUB, 'assets', f))).digest('hex').slice(0, 10), `${f} restamped`);
});

// Item 86 F7 and F8 (hand test 4 Dec, 14:33 and 14:35, 320 px): the header was 340 wide (menu button cut
// off, the page zoomed out to 94%), and two reference links on the research page ran past the edge.
test('F7 and F8: the header fits a 320 px phone and long reference links wrap', () => {
  const css = read('assets/site.css');
  const rule = '@media (max-width: 360px) { .brand { gap: 6px; } .brand img { width: 26px; height: 26px; } .brand .wm { font-size: 14px; } .nav-cta { gap: 2px; padding-left: 6px; } .nav-cta .btn-primary { padding-inline: 8px; } .theme-toggle, .menu-toggle { width: 32px; } }';
  assert.ok(css.includes(rule), 'the 360 px header rule');
  assert.ok(css.indexOf(rule) > css.indexOf('@media (max-width: 1080px) {\n  .nav { gap: 0; }\n  .nav-cta { padding-left: 12px; }'), 'after the menu-width spacing it overrides');
  assert.ok(css.indexOf(rule) > css.indexOf('@media (max-width: 420px) { .nav-cta { gap: 4px; }'), 'after the 420 px rule it narrows');
  assert.match(css, /\.paper ol\.refs a \{ overflow-wrap: anywhere; \}/);
  assert.match(read('research.html'), /<ol class="refs">[\s\S]*https:\/\/www\.electronjs\.org\/docs\/latest\/tutorial\/fuses/, 'the links it is for are in the refs list');
});

// Item 86 F10 (hand test 4 Dec, 15:01, 320 px): the teammates page said "new in Akron Code 1.7.44", a release that was
// tagged but never published (CHANGELOG 1.7.45); teammates reached people in 1.7.45.
test('F10: the teammates page names the release people could download', () => {
  const html = read('teammates.html');
  assert.doesNotMatch(html, /1\.7\.44/);
  assert.match(html, /new in Akron Code 1\.7\.45</);
  assert.match(html, /<h3>In 1\.7\.45 <span class="tag">Ships<\/span><\/h3>/);
  assert.match(html, /Teammates are in Akron Code 1\.7\.45 for macOS, Windows and Linux\./);
  // 86 F16 (4 Dec): the homepage's Teammates section still said "new in 1.7.44".
  assert.match(read('index.html'), /<p class="label">Teammates &middot; new in 1\.7\.45<\/p>/);
});

test('the changelog page and the badge follow CHANGELOG.md up to the published version', async () => {
  const { changelogEntries, headline } = await import(pathToFileURL(path.join(__dirname, '..', 'scripts', 'site', 'build-changelog.mjs')).href);
  const md = '# Changelog\n\n## [1.7.31] - 2026-12-02\n\n### Not out yet\n- x\n\n## [1.7.25] - 2026-12-02\n\n### Use Akron from your phone\n- y\n\n## [1.7.24] - 2026-12-01\n\n### Older\n- z\n';
  const e = changelogEntries(md, '1.7.25');
  assert.deepEqual(e.map((x) => x.version), ['1.7.25', '1.7.24'], 'unpublished versions stay off the site');
  assert.equal(headline(e[0]), 'Use Akron from your phone');
  // A release with no ### heading: the bold lead of its first change, never a sentence cut mid-word.
  const plain = changelogEntries('## [1.7.45] - 2026-12-04\n\n1.7.44 was tagged but not published: its macOS package arrived without the bundled language servers.\n\n- **Code is readable in the light theme.** A code block\n- **Every teammate has its own bot.** Each\n', '1.7.45');
  assert.equal(headline(plain[0]), 'Code is readable in the light theme');
  const long = changelogEntries('## [1.7.43] - 2026-12-03\n\n- Akron\'s routing model is part of the paid plans. On Monthly and Lifetime, Auto picks the model for you\n', '1.7.43');
  const h = headline(long[0]);
  assert.ok(h.length <= 80 && h.endsWith('…') && !/^- /.test(h), h);
  assert.match(h, /Lifetime…$|plans\. On Monthly and…$|Monthly and Lifetime, Auto…$/);
  const page = read('changelog.html');
  const live = (/<span class="v">v([\d.]+)<\/span>/.exec(read('index.html')) || [])[1];
  assert.ok(live, 'badge version');
  assert.match(page, new RegExp(`<h2 id="v${live.replace(/\./g, '\\.')}">`), 'the badge links to an entry that exists');
});
