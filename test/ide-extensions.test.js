'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ideext-'));
process.env.AUTOBOT_HOME = HOME;
const ext = require('../electron/ide-extensions.js');

test('JSONC: comments and trailing commas (VS Code theme files)', () => {
  assert.deepEqual(ext.parseJsonc('{ // c\n "a": "http://x//y", /* b */ "b": [1,2,], }'), { a: 'http://x//y', b: [1, 2] });
});

test('built-ins seed once, load gives themes + snippets, user edits survive', () => {
  ext.seedBuiltins(path.join(__dirname, '..', 'resources', 'ide-extensions'));
  const l = ext.list();
  assert.ok(l.extensions.length >= 5, 'seeded built-ins');
  const data = ext.load();
  assert.deepEqual(data.errors, []);
  assert.ok(data.themes.some((t) => /Dracula/i.test(t.label)));
  assert.ok(data.themes.every((t) => t.data && t.data.colors && Array.isArray(t.data.tokenColors)));
  assert.ok(data.snippets.some((s) => s.language === 'javascriptreact'));
  // edit a built-in, seed again: the edit stays (seeding happens once)
  const f = path.join(ext.extDir(), 'dracula-theme.theme-dracula', 'package.json');
  const pkg = JSON.parse(fs.readFileSync(f, 'utf8')); pkg.description = 'edited'; fs.writeFileSync(f, JSON.stringify(pkg));
  ext.seedBuiltins(path.join(__dirname, '..', 'resources', 'ide-extensions'));
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).description, 'edited');
});

test('theme conversion: colors and token rules for Monaco', async () => {
  const { vscodeThemeToMonaco } = await import('../src/ide/extensions/themeConvert.js');
  const m = vscodeThemeToMonaco({
    colors: { 'editor.background': '#282a36', 'editor.foreground': '#f8f8f2', bad: 'rgba(1,2,3)' },
    tokenColors: [
      { scope: ['comment', 'punctuation.definition.comment'], settings: { foreground: '#6272A4', fontStyle: 'italic' } },
      { scope: 'keyword', settings: { foreground: '#FF79C6' } },
      { scope: 'keyword.operator', settings: { foreground: '#ff00ff' } },
      { scope: 'string', settings: { foreground: '#F1FA8C' } },
    ],
  }, 'vs-dark');
  assert.equal(m.base, 'vs-dark');
  assert.equal(m.colors['editor.background'], '#282a36');
  assert.equal(m.colors.bad, undefined);
  const rule = (t) => m.rules.find((r) => r.token === t);
  assert.deepEqual([rule('comment').foreground, rule('comment').fontStyle], ['6272A4', 'italic']);
  assert.equal(rule('keyword').foreground, 'FF79C6');
  assert.equal(rule('operator').foreground, 'ff00ff');
  assert.equal(rule('string').foreground, 'F1FA8C');
});
