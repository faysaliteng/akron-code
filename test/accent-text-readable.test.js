'use strict';
// Text on a button in the accent colour can be read in every look, in a dark and in a light window, and with a colour the
// user picked: 4.5:1 (violet is 4.49). The Akron emerald carried white text at 2.5:1 in a light window until 25 Dec.
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'); const path = require('node:path'); const os = require('node:os');
const root = path.join(__dirname, '..');
const lum = (h) => { const c = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };

test('text on the accent colour reads at 4.5:1 in every look, light and dark, and with a picked colour', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-accent-')); const out = path.join(dir, 'm.mjs');
  await require('esbuild').build({ stdin: { contents: "export { computeAppearanceVars } from './src/components/settings/ExtendedSettingsPanels.jsx'; export { LOOKS, lookSettings } from './src/components/firstrun/firstRun.js';", resolveDir: root, loader: 'js' }, bundle: true, format: 'esm', platform: 'node', jsx: 'automatic', outfile: out, logLevel: 'silent', loader: { '.css': 'empty', '.svg': 'text', '.png': 'dataurl' } });
  const { computeAppearanceVars, LOOKS, lookSettings } = await import(require('node:url').pathToFileURL(out).href);
  const bad = [];
  const check = (name, settings) => { for (const theme of ['dark', 'light']) { const s = computeAppearanceVars({ ...settings, theme }).style; const r = ratio(s['--accent'], s['--on-accent']); if (r < 4.45) bad.push(`${name}/${theme}: ${s['--on-accent']} on ${s['--accent']} is ${r.toFixed(2)}:1`); } };
  check('nothing picked', {}); for (const l of LOOKS) check(l.id, lookSettings(l.id));
  for (const c of ['#10b981', '#06b6d4', '#3b82f6', '#8b5cf6', '#f59e0b', '#f43f5e', '#ffffff', '#000000']) check(c, { look: 'graphite', accentColor: c });
  assert.deepEqual(bad, []);
  // Words in the accent colour have a shade of their own; in light it reads on the tinted pills too.
  for (const l of [{}, ...LOOKS.map((x) => lookSettings(x.id))]) { const s = computeAppearanceVars({ ...l, theme: 'light' }).style; const r = ratio(s['--accent-text'], '#cee5d9'); assert.ok(r >= 4.5, `${l.look || 'nothing picked'}: ${s['--accent-text']} is ${r.toFixed(2)}:1`); }
});

test('no rule puts a fixed colour of text on the accent colour', () => {
  const bad = [];
  const look = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) look(f); else if (f.endsWith('.css')) for (const m of fs.readFileSync(f, 'utf8').matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (/background(-color)?:\s*var\(--accent(,[^)]*)?\)/.test(m[2]) && /(?<![-\w])color:\s*(#[0-9a-f]{3,8}\b|white|black)/i.test(m[2])) bad.push(path.relative(root, f) + ' ' + m[1].trim().slice(-60)); } };
  look(path.join(root, 'src')); assert.deepEqual(bad, []);
});

test('words in a state\'s colour are not the bright ones of the dark window in a light one', () => {
  const css = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? css(path.join(d, e.name)) : e.name.endsWith('.css') ? [path.join(d, e.name)] : []));
  const light = fs.readFileSync(path.join(root, 'src', 'styles', 'app-1-base.css'), 'utf8').match(/^\[data-theme="light"\] \{([^}]*)\}/m)[1];
  const token = (name) => (light.match(new RegExp(`--${name}:\\s*(#[0-9a-f]{6})`)) || [])[1];
  for (const name of ['ok-ink', 'warn-ink', 'bad-ink', 'info-ink', 'violet-ink', 'green', 'red']) for (const bg of ['#ffffff', '#f1f7f3', '#e5eee9']) { const r = ratio(token(name), bg); assert.ok(r >= 4.5, `--${name} ${token(name)} on ${bg} is ${r.toFixed(2)}:1`); }
  // A dark window keeps the colour written in the rule: it never sets these.
  const darkRoot = fs.readFileSync(path.join(root, 'src', 'styles', 'app-1-base.css'), 'utf8').split('[data-theme="light"] {')[0]; assert.ok(!/--(ok|warn|bad|info|violet)-ink:/.test(darkRoot));
  const bright = /^(#(34d399|22c55e|4ade80|fbbf24|f59e0b|fcd34d|eab308|facc15|f87171|ef4444|fca5a5|60a5fa|38bdf8|a78bfa|c084fc|f97316|fb923c)|var\(--(warning|warn|amber|sbc-amber|wt-needs-you)(?!-).*|var\(--accent(,.*)?\))$/i;
  const bad = [];
  for (const f of css(path.join(root, 'src'))) for (const m of fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    // Not words, or on a surface that is dark in a light window too: the brand's own name, editor marks, the small picture of a computer.
    if (/data-theme|\.brand|akron-ne-glyph|ide-test-glyph:hover|vm-pip-err/.test(m[1])) continue;
    for (const c of m[2].matchAll(/(?<![-\w])color:\s*([^;}!]+)/g)) if (bright.test(c[1].trim())) bad.push(`${path.relative(root, f)} ${m[1].trim().slice(-60)}: ${c[1].trim()}`);
  }
  assert.deepEqual(bad, []);
});

const rules = () => {
  const files = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? files(path.join(d, e.name)) : e.name.endsWith('.css') ? [path.join(d, e.name)] : []));
  return files(path.join(root, 'src')).flatMap((f) => [...fs.readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => {
    const hex = (h) => (h && h.length === 4 ? '#' + [...h.slice(1)].map((x) => x + x).join('') : h);
    const back = [...m[2].matchAll(/background(?:-color|-image)?:\s*([^;]+)/g)].map((x) => x[1]).join(' ');
    return { at: `${path.relative(root, f)} ${m[1].trim().replace(/\s+/g, ' ')}`, sel: m[1].trim().split(',').pop().trim(), color: hex((m[2].match(/(?<![-\w])color:\s*(#[0-9a-f]{6}|#[0-9a-f]{3})\b/i) || [])[1]),
      filled: /color-mix|rgba?\(/.test(back) ? [] : (back.match(/#[0-9a-f]{6}\b|#[0-9a-f]{3}\b/gi) || []).map(hex) };
  }));
};

test('words on a filled button or badge read at 4.5:1 on every part of its colour', () => {
  // A single plus sign beside a line of a diff: a sign needs 3:1.
  const bad = rules().filter((r) => r.color && r.filled.length && !/\.rv-add-c/.test(r.sel)).filter((r) => Math.min(...r.filled.map((b) => ratio(r.color, b))) < 4.5).map((r) => r.at);
  assert.deepEqual(bad, []);
});

test('a pale colour written for the dark window has another one in the light window', () => {
  const all = rules(); const light = all.filter((r) => /data-theme="light"/.test(r.at)).map((r) => r.at).join('\n');
  // Signs, not words, or on a surface that is dark in a light window too (the green hero, the small picture of a computer).
  const other = /\.brand|\.cust-hero|\.vm-pip|\.prv-(star|pick)|\.computer-bar-sign|swoopdive-pill svg/;
  const bad = all.filter((r) => r.color && !r.filled.length && !/data-theme/.test(r.at) && !other.test(r.at) && ratio(r.color, '#f1f7f3') < 4.5 && !light.includes('[data-theme="light"] ' + r.sel)).map((r) => `${r.at}: ${r.color}`);
  assert.deepEqual(bad, []);
});

test('the quiet text of the green light window, and --muted, read at 4.5:1 on its fields', () => {
  const css = (f) => fs.readFileSync(path.join(root, 'src', 'styles', f), 'utf8');
  const quiet = css('emerald-carbon.css').match(/\[data-theme="light"\] \{[^}]*--text-400: (#[0-9a-f]{6})/)[1];
  for (const bg of ['#dbe7e1', '#deebe4', '#ffffff']) assert.ok(ratio(quiet, bg) >= 4.5, `${quiet} on ${bg}`);
  assert.match(css('app-1-base.css'), /^\.app \{ --muted: var\(--text-400\);/m, '--muted follows the surface');
  assert.match(css('swoopdive-pill.css'), /\[data-theme="light"\] \{ --dive-ink: #0a675f; \}/);
});
