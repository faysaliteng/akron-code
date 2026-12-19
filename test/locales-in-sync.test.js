'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// The UI catalog cannot drift behind the UI again. src/i18n-dom.js translates only strings that are
// in src/locales/en.json and in the chosen language's file; on 5 Dec 2026 about 850 labels added since
// the last catalog update showed in English in every other language. This runs the extractor
// (scripts/extract-ui-strings.js) in memory, on the real src/, and fails when:
//   - a string it finds is missing from en.json (run `node scripts/extract-ui-strings.js`, or add it), or
//   - any en.json string has no translation in one of the language files.
// It writes nothing.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const DIR = path.join(ROOT, 'src', 'locales');
const LANGS = ['ar', 'bn', 'de', 'es', 'fr', 'hi', 'zh-CN'];
const readJson = (f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
const { extract, keep } = require('../scripts/extract-ui-strings.js');

test('every UI string the extractor finds in src/ is in en.json', () => {
  const { list, where } = extract({ where: true });
  assert.ok(list.length > 3000, `the extractor found only ${list.length} strings`);
  const en = new Set(readJson('en.json'));
  const missing = list.filter((s) => !en.has(s));
  assert.deepEqual(
    missing.map((s) => `${JSON.stringify(s)}  (${where.get(s)})`), [],
    `${missing.length} UI string(s) are not in src/locales/en.json, so they would show in English in every language. ` +
    'Add them (node scripts/extract-ui-strings.js) and translate them in each language file.',
  );
});

test('en.json is a list of unique strings', () => {
  const en = readJson('en.json');
  assert.ok(Array.isArray(en));
  assert.equal(new Set(en).size, en.length, 'duplicates in en.json');
  for (const s of en) assert.equal(typeof s, 'string');
});

test('every en.json string has a translation in every language file', () => {
  const en = readJson('en.json');
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && f !== 'en.json').map((f) => f.replace(/\.json$/, '')).sort();
  assert.deepEqual(files, [...LANGS].sort(), 'the language files changed: update LANGS here');
  for (const code of LANGS) {
    const cat = readJson(code + '.json');
    const missing = en.filter((k) => !(typeof cat[k] === 'string' && cat[k].trim()));
    assert.deepEqual(missing, [], `${code}.json has no translation for ${missing.length} en.json string(s)`);
  }
});

test('Arabic (right to left) mirrors every → arrow', () => {
  const ar = readJson('ar.json');
  const bad = Object.keys(ar).filter((k) => k.includes('→') && ar[k].includes('→'));
  assert.deepEqual(bad, []);
});

test('the extractor leaves out code, ids, placeholders and icon names, and keeps real labels', () => {
  for (const s of [
    'GraduationCap', 'CreateCustomTool', // PascalCase icon / component names
    'npm ci && cp .env.example .env', // a command shown as a placeholder
    'you@company.com', 'figd_…', // placeholders that are not words
    'cmd+s', 'Shift+E', // keyboard shortcuts
    '-worktrees/…', '~/Downloads', 'https://akroncode.dev', 'sidebar-tutorial-btn',
  ]) assert.equal(keep(s), null, s);
  for (const s of ['Menu', 'Pause (||)', 'Needs you', 'Squash and merge', ': open its chat', 'Run /', 'MB', '~ (no folder chosen: your home folder)']) {
    assert.equal(keep(s), s, s);
  }
});

test('the extractor skips object values that are not labels, templates with ${…} and data-no-i18n samples', () => {
  const os = require('os');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-i18n-'));
  try {
    fs.writeFileSync(path.join(tmp, 'Demo.jsx'), [
      "export function Demo({ n }) {",
      "  const items = { a: { icon: 'Clock', id: 'tutorial', label: 'Open the guide' } };",
      "  return (<div>",
      "    {[{ icon: 'Palette', label: 'Images and video' }].map((x) => <b key={x.label}>{x.label}</b>)}",
      "    <span title={`${n} files changed`}>Changed files</span>",
      "    <span title={`Plain template title`} />",
      "    <div data-no-i18n><span>Editing cart page</span></div>",
      "    {n ? 'Shown when on' : 'Shown when off'}",
      "  </div>);",
      "}",
    ].join('\n'));
    const got = extract({ root: tmp });
    for (const s of ['Open the guide', 'Images and video', 'Changed files', 'Plain template title', 'Shown when on', 'Shown when off']) {
      assert.ok(got.includes(s), `missing ${s}: ${got.join(' | ')}`);
    }
    for (const s of ['Clock', 'Palette', 'tutorial', 'files changed', 'Editing cart page']) assert.ok(!got.includes(s), `should skip ${s}`);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
