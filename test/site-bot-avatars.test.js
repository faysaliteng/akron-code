'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 92 (owner, 4 Dec: "on website, where is the teammates avatars on demos", "the demos must be same
// like the desktop app"): the site's teammate demos drew a coloured letter; the app draws each teammate's
// own bot. scripts/site/bot-avatars.mjs now draws the site's bots, and these tests hold it to the app's
// own Avatar, shape for shape and colour for colour.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

function appAvatar() {
  const out = esbuild.buildSync({
    stdin: { contents: "export { Avatar } from './src/components/teammates/TeammateHome.jsx'; export { default as React } from 'react'; export { renderToStaticMarkup } from 'react-dom/server';", resolveDir: ROOT, loader: 'js' },
    bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform', logLevel: 'silent',
    loader: { '.js': 'jsx', '.json': 'json' },
  });
  const mod = { exports: {} };
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
  return mod.exports;
}

// The shapes inside the svg, attributes in a fixed order, so JSX and the site's markup compare.
function shapes(svg) {
  const inner = svg.replace(/^[\s\S]*?<svg[^>]*>/, '').replace(/<\/svg>[\s\S]*$/, '');
  return [...inner.matchAll(/<(\w+)([^>]*?)\/?>(?:<\/\1>)?/g)].map(([, tag, attrs]) => {
    const a = [...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(([, k, v]) => `${k === 'className' ? 'class' : k}=${Number.isFinite(Number(v)) && v !== '' ? Number(v) : v}`).sort();
    return `${tag} ${a.join(' ')}`;
  });
}

test('the site draws the same bot as the app, for every demo teammate and every part', async () => {
  const { botSvg, SITE_BOTS } = await import('../scripts/site/bot-avatars.mjs');
  const { Avatar, React, renderToStaticMarkup } = appAvatar();
  const seeds = [...Object.values(SITE_BOTS)];
  // Every colour, head, antenna, eyes and mouth at least once.
  for (let n = 0; n < 8 * 4 * 4 * 5 * 4; n += 37) seeds.push(n);
  for (const seed of seeds) {
    const app = renderToStaticMarkup(React.createElement(Avatar, { seed }));
    const site = botSvg(seed);
    assert.ok(shapes(app).length >= 5, `bot ${seed}: the app drew its shapes`);
    assert.deepStrictEqual(shapes(site.svg), shapes(app), `bot ${seed}`);
    assert.match(app, new RegExp(`--tm-h:\\s*${site.hue}\\b`), `bot ${seed} colour`);
    assert.match(app, new RegExp(`data-bot="${site.bot}"`), `bot ${seed} parts`);
  }
});

test('the teammate pages show each teammate\'s bot, not a letter', async () => {
  const { addBotAvatars, SITE_BOTS } = await import('../scripts/site/bot-avatars.mjs');
  for (const page of ['teammates.html', 'index.html']) {
    const html = read('website', 'public', page);
    assert.doesNotMatch(html, /<span class="tmd-av[^"]*"[^>]*>[A-Z]<\/span>/, `${page} still has a letter tile`);
    const avs = [...html.matchAll(/<span class="tmd-av tm-avatar" data-name="(\w+)"[^>]*>/g)];
    assert.ok(avs.length >= 3, `${page} shows the bots`);
    for (const [, name] of avs) assert.ok(name in SITE_BOTS, `${page}: ${name} has a number`);
    assert.strictEqual(addBotAvatars(html), html, `${page} is current (run node scripts/site/sync-site.mjs --stamps-only)`);
  }
  // A letter tile becomes the named teammate's bot, by the name shown next to it.
  const tile = '<span class="tmd-av c" aria-hidden="true">C</span><span class="tx"><span class="nm">Cass</span>';
  assert.match(addBotAvatars(tile), /^<span class="tmd-av tm-avatar" data-name="Cass" data-bot="\d{5}" style="--tm-h: \d+" aria-hidden="true"><svg viewBox="0 0 40 40"/);
});

test('the site\'s bot colours are the app\'s, dark and light', () => {
  const app = read('src', 'styles', 'workspace-tree.css');
  const site = read('website', 'public', 'assets', 'teammates.css');
  const vars = (css, sel) => {
    const i = css.indexOf(sel);
    assert.ok(i >= 0, `${sel} is there`);
    return css.slice(i, css.indexOf('}', i)).match(/--tmb-[\w-]+: [^;]+/g).join('; ');
  };
  assert.strictEqual(vars(site, '.tmd-av { '), vars(app, '.tm-avatar { '));
  assert.strictEqual(vars(site, ':root[data-theme="light"] .tmd-av {'), vars(app, '[data-theme="light"] .tm-avatar {'));
  for (const cls of ['tmb-bg', 'tmb-face', 'tmb-ink', 'tmb-glow', 'tmb-line', 'tmb-stroke', 'tmb-face-line']) {
    const rule = (css, pre) => (css.match(new RegExp(`${pre} \\.${cls} \\{([^}]*)\\}`)) || [])[1];
    assert.strictEqual(rule(site, '\\.tmd-av'), rule(app, '\\.tm-avatar'), cls);
  }
});
