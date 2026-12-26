'use strict';
/** The line over a turn's steps ("Ran 2 commands, read 1 file") in every language of the app, with that language's own word order. */
require('./helpers/seal-home');
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const LOCALES = path.join(__dirname, '..', 'src', 'locales');
const dict = (l) => JSON.parse(fs.readFileSync(path.join(LOCALES, `${l}.json`), 'utf8'));
const LANGS = ['ar', 'bn', 'de', 'es', 'fr', 'hi', 'zh-CN'];
const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'toolGroup.js'), 'utf8').replace(/\r\n/g, '\n');
const HELP = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'appHelpers.jsx'), 'utf8').replace(/\r\n/g, '\n');

const templates = () => {
  const out = new Set();
  for (const m of SRC.matchAll(/(?:one|other): '([^']+)'/g)) out.add(m[1]);
  for (const m of SRC.matchAll(/\btr\('([^']+)'/g)) out.add(m[1]);
  return [...out];
};
/** What a tool did, as the line says it: the short words and the past tense of the long list. */
const did = () => {
  const short = HELP.match(/const DONE_SHORT = \{([\s\S]*?)\n\};/)[1]; const list = HELP.match(/const TOOL_WORDS = \{([\s\S]*?)\n\};/)[1];
  const out = new Set(['used {name}', 'used REA']);
  for (const m of short.matchAll(/: '([^']+)'/g)) out.add(m[1]);
  for (const m of list.matchAll(/\['[^']+', '([^']+)'\]/g)) out.add(m[1].charAt(0).toLowerCase() + m[1].slice(1));
  return [...out];
};

test('every part of the line has a translation in every language, with the same slots', () => {
  const all = [...templates(), ...did()]; assert.ok(all.length > 70, `only ${all.length} found`);
  const en = new Set(JSON.parse(fs.readFileSync(path.join(LOCALES, 'en.json'), 'utf8')));
  assert.deepStrictEqual(all.filter((s) => !en.has(s)), []);
  const slots = (s) => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const l of LANGS) { const d = dict(l); for (const s of all) { assert.ok(d[s], `${l}: ${s}`); assert.strictEqual(slots(d[s]), slots(s), `${l}: ${s}`); } }
});

test('the line itself, put together in German, Bengali and English', async () => {
  const out = path.join(fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'step-line-')), 'line.cjs');
  await require('esbuild').build({ stdin: { contents: "export { describeGroup } from './src/utils/toolGroup.js'; export { setTranslator } from './src/utils/r1-i18n.js';", resolveDir: path.join(__dirname, '..'), loader: 'js' }, bundle: true, format: 'cjs', platform: 'node', outfile: out, loader: { '.js': 'jsx', '.png': 'dataurl', '.svg': 'dataurl', '.css': 'empty' }, logLevel: 'silent', jsx: 'automatic' });
  const { describeGroup, setTranslator } = require(out);
  const rows = [{ id: 1, name: 'Bash', status: 'done', args: { command: 'ls' } }, { id: 2, name: 'Bash', status: 'done', args: { command: 'pwd' } }, { id: 3, name: 'Read', status: 'done', args: { path: '/a/tip.js' } }];
  const say = (l) => { const d = l ? dict(l) : {}; setTranslator((tpl, v) => (d[tpl] || tpl).replace(/\{(\w+)\}/g, (m, k) => (v && v[k] != null ? String(v[k]) : m))); return describeGroup(rows).text; };
  assert.strictEqual(say(''), 'Ran 2 commands, read 1 file · tip.js');
  assert.strictEqual(say('de'), '2 Befehle ausgeführt, 1 Datei gelesen · tip.js');
  assert.strictEqual(say('bn'), '2টি কমান্ড চালিয়েছে, 1টি ফাইল পড়েছে · tip.js');
});
