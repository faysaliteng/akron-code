'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 65: the first-run look picker also lives in Settings → Appearance, applied live, with a
// Reset to default. Both use the same components (src/components/firstrun/LookPicker.jsx); the
// default "Akron" look stays the dark carbon design it was.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const esm = () => import(path.join(ROOT, 'src', 'components', 'firstrun', 'firstRun.js'));

function load(entry) {
  const out = esbuild.buildSync({
    entryPoints: [path.join(ROOT, entry)],
    bundle: true, write: false, format: 'cjs', platform: 'node', jsx: 'automatic', logLevel: 'silent',
    external: ['react', 'react/jsx-runtime', 'react-dom'],
  });
  const mod = { exports: {} };
  // eslint-disable-next-line no-new-func
  // Item 53's Orca looks re-render the grid through a store hook; the tree here is expanded by calling
  // the components, so that hook reads the store's current value directly.
  const req = (id) => (id === 'react' ? { ...React, useSyncExternalStore: (_sub, get) => get() } : require(id));
  new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, req);
  return mod.exports;
}
const { LookLayoutCard } = load('src/components/settings/LookLayoutCard.jsx');

// The card and its pickers have no hooks, so the tree can be expanded by calling them.
function hostNodes(el, acc = []) {
  if (el == null || typeof el === 'boolean' || typeof el === 'string' || typeof el === 'number') return acc;
  if (Array.isArray(el)) { el.forEach((e) => hostNodes(e, acc)); return acc; }
  if (typeof el.type === 'function') return hostNodes(el.type(el.props), acc);
  if (el.type === React.Fragment) return hostNodes(el.props.children, acc);
  acc.push(el);
  hostNodes(el.props && el.props.children, acc);
  return acc;
}
const textOf = (el) => {
  if (el == null || typeof el === 'boolean') return '';
  if (typeof el === 'string' || typeof el === 'number') return String(el);
  if (Array.isArray(el)) return el.map(textOf).join('');
  return textOf(el.props && el.props.children);
};
function card(settings) {
  let saved = null;
  const last = () => saved;
  const tree = React.createElement(LookLayoutCard, { settings, setSettings: (v) => { saved = v; } });
  const buttons = hostNodes(tree).filter((n) => n.type === 'button');
  const click = (label) => {
    const b = buttons.find((x) => textOf(x).trim() === label);
    assert.ok(b, `button ${label}`);
    b.props.onClick();
    return saved;
  };
  return { buttons, click, last, html: renderToStaticMarkup(tree) };
}

test('Settings → Appearance shows colour mode, every look, every layout and Reset to default', async () => {
  const { LOOKS, LAYOUTS, COLOR_MODES } = await esm();
  const { html, buttons } = card({ look: 'nord', theme: 'light', layout: 'ide' });
  for (const l of LOOKS) assert.ok(html.includes(`>${l.label}</span>`), l.label);
  for (const l of LAYOUTS) assert.ok(html.includes(l.label), l.label);
  for (const m of COLOR_MODES) assert.ok(html.includes(`>${m.label}</button>`), m.label);
  assert.match(html, /Reset to default/);
  const on = buttons.filter((b) => b.props['aria-pressed'] === true || b.props['aria-checked'] === true).map((b) => textOf(b).trim());
  assert.deepStrictEqual(on.sort(), ['IDEFiles, editor and terminal, with the agent alongside.', 'Light', 'Nord'].sort());
});

test('picks are saved at once (applied live): colour mode, look with its finish, layout', async () => {
  const { lookSettings } = await esm();
  const s0 = { look: 'akron', theme: 'dark', layout: 'classic', chatWidth: 'wide' };
  const c = card(s0);
  assert.deepStrictEqual(c.click('Light'), { ...s0, theme: 'light' });
  assert.deepStrictEqual(c.click('System'), { ...s0, theme: 'auto' });
  assert.deepStrictEqual(c.click('Gruvbox'), { ...s0, ...lookSettings('gruvbox') });
  assert.strictEqual(c.click('Gruvbox').surfaceFinish, 'clean');
  const lay = c.buttons.find((b) => textOf(b).startsWith('Terminal-first'));
  lay.props.onClick();
  assert.deepStrictEqual(c.last(), { ...s0, layout: 'terminal' });
  const app = read('src', 'App.jsx');
  assert.match(app, /data-look=\{settings\.look \|\| 'akron'\}/, 'the look is drawn from settings');
  assert.match(app, /if \(settings\.layout\) applyLayout\(settings\.layout\);/, 'a layout picked in Settings applies at once');
});

test('Reset to default goes back to the Akron look, dark, Classic; it is off when already there', async () => {
  const { LOOK_DEFAULTS, isLookDefault, lookSettings } = await esm();
  const s0 = { ...lookSettings('dracula'), theme: 'light', layout: 'focus', chatWidth: 'wide' };
  const c = card(s0);
  const reset = c.buttons.find((b) => textOf(b) === 'Reset to default');
  assert.strictEqual(reset.props.disabled, false);
  const next = c.click('Reset to default');
  assert.deepStrictEqual(next, { ...s0, ...LOOK_DEFAULTS });
  assert.strictEqual(next.chatWidth, 'wide', 'other settings are kept');
  assert.ok(isLookDefault(next));
  assert.ok(isLookDefault({}), 'a fresh install is at the default');
  assert.strictEqual(card({}).buttons.find((b) => textOf(b) === 'Reset to default').props.disabled, true);
  assert.ok(!isLookDefault({ accentColor: '#f43f5e' }), 'an own accent is not the default');
  assert.ok(!isLookDefault({ surfaceFinish: 'clean', keepClean: true }));
  assert.ok(isLookDefault(lookSettings('akron')), 'picking Akron is the default look');
});

test('the reset values are the app defaults (DEFAULT_APPEARANCE_SETTINGS)', async () => {
  const { LOOK_DEFAULTS } = await esm();
  const src = read('src', 'components', 'settings', 'ExtendedSettingsPanels.jsx');
  const block = src.slice(src.indexOf('export const DEFAULT_APPEARANCE_SETTINGS = {'), src.indexOf('};', src.indexOf('export const DEFAULT_APPEARANCE_SETTINGS = {')));
  for (const k of ['theme', 'surfaceFinish', 'keepEmerald', 'keepClean', 'keepSolid', 'accentColor', 'bgPattern']) {
    const m = block.match(new RegExp(`\\n  ${k}: ('[^']*'|true|false),`));
    assert.ok(m, k);
    assert.strictEqual(String(LOOK_DEFAULTS[k]), m[1].replace(/'/g, ''), k);
  }
  assert.strictEqual(LOOK_DEFAULTS.look, 'akron');
  assert.strictEqual(LOOK_DEFAULTS.layout, 'classic');
});

test('one picker, two places: the first run and Settings share LookPicker.jsx', () => {
  const sheet = read('src', 'components', 'firstrun', 'FirstRun.jsx');
  const cardSrc = read('src', 'components', 'settings', 'LookLayoutCard.jsx');
  for (const s of [sheet, cardSrc]) {
    assert.match(s, /import \{ ColorModePicker, LookGrid, LayoutGrid, colorModeIsLight \} from '\.\.?\/(firstrun\/)?LookPicker\.jsx';/);
    assert.match(s, /<ColorModePicker /);
    assert.match(s, /<LookGrid /);
    assert.match(s, /<LayoutGrid /);
    assert.doesNotMatch(s, /LOOKS\.map|LAYOUTS\.map|COLOR_MODES\.map|function LayoutPreview/, 'no copy of the tiles');
  }
  assert.doesNotMatch(read('src', 'components', 'firstrun', 'FirstRunSettings.jsx'), /LOOKS\.map|LAYOUTS\.map/);
  const body = read('src', 'components', 'settings', 'SettingsModalBody.jsx');
  assert.match(body, /\{section === 'appearance' && \(\n\s+<>\n\s+<LookLayoutCard settings=\{settings\} setSettings=\{setSettings\} \/>/);
});

test('the default Akron look is the dark carbon design, unchanged', async () => {
  const { lookSettings, LOOKS } = await esm();
  const looks = read('src', 'styles', 'looks.css');
  assert.doesNotMatch(looks, /data-look="akron"/, 'looks.css never restyles the Akron look');
  assert.strictEqual(LOOKS[0].id, 'akron');
  assert.deepStrictEqual(lookSettings('akron'), { look: 'akron', accentColor: '#10b981', surfaceFinish: 'emerald-carbon', keepEmerald: true, keepClean: false, keepSolid: false, bgPattern: 'carbon-weave' });
  const { surfaceFinishOf, bgPatternOf } = await import(path.join(ROOT, 'src', 'utils', 'surfaceFinish.js'));
  assert.strictEqual(surfaceFinishOf({}), 'emerald-carbon');
  assert.strictEqual(bgPatternOf({}), 'carbon-weave');
  // The obsidian tokens and the carbon weave the Akron look is drawn with.
  const base = read('src', 'styles', 'app-1-base.css');
  const root = base.slice(base.indexOf(':root {'), base.indexOf('}', base.indexOf(':root {')));
  const want = { 'bg-000': '#131316', 'bg-100': '#18181c', 'bg-200': '#202026', 'bg-300': '#0e0e11', 'bg-400': '#09090b', 'text-000': '#f4f4f6', 'text-100': '#e4e4ea', 'text-200': '#c8c8d0', 'text-300': '#a2a2ae', 'text-400': '#8a8a96', accent: '#10b981' };
  for (const [k, v] of Object.entries(want)) assert.match(root, new RegExp(`--${k}: ${v};`), k);
  const carbon = read('src', 'styles', 'emerald-carbon.css');
  assert.match(carbon, /linear-gradient\(180deg, #0b110f 0%, #070b0a 100%\);/);
  assert.match(carbon, /\.app\[data-surface="emerald-carbon"\] \{[\s\S]*?background: var\(--carbon-weave-dark\);/);
});
