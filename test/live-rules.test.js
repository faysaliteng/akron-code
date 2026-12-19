'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Live project rules (Cursor parity, 11 Dec 2026): .cursor/rules/*.mdc and .akron/rules/*.md(c) with
// alwaysApply / globs / description front matter reach a turn the way Cursor attaches them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const lr = require('../electron/live-rules');

function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rules-'));
  const w = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
  w('.cursor/rules/always.mdc', '---\ndescription: House style\nalwaysApply: true\n---\nALWAYS_RULE_BODY');
  w('.cursor/rules/react.mdc', '---\ndescription: React component rules\nglobs: src/**/*.tsx, *.jsx\nalwaysApply: false\n---\nREACT_RULE_BODY');
  w('.cursor/rules/sql/migrations.mdc', '---\ndescription: Migration rules\nglobs:\n  - "db/migrations/*.sql"\n---\nSQL_RULE_BODY');
  w('.cursor/rules/testing.mdc', '---\ndescription: How we write tests\n---\nTESTING_RULE_BODY');
  w('.cursor/rules/manual.mdc', 'MANUAL_RULE_BODY');
  w('.cursor/rules/notes.md', 'not a rule: Cursor reads .mdc only');
  w('.akron/rules/python.md', '---\nglobs: "*.py"\n---\nPYTHON_RULE_BODY');
  return dir;
}

test('rules are found with their kind', () => {
  const dir = project();
  try {
    const rules = lr.discoverRules(dir);
    const by = Object.fromEntries(rules.map((r) => [r.name, r]));
    assert.deepEqual(Object.keys(by).sort(), ['always', 'manual', 'python', 'react', 'sql/migrations', 'testing']);
    assert.equal(by.always.type, 'always');
    assert.equal(by.react.type, 'auto');
    assert.deepEqual(by.react.globs, ['src/**/*.tsx', '*.jsx']);
    assert.deepEqual(by['sql/migrations'].globs, ['db/migrations/*.sql']);
    assert.equal(by.testing.type, 'agent');
    assert.equal(by.manual.type, 'manual');
    assert.equal(by.python.source, 'akron');
    assert.equal(by.react.rel, '.cursor/rules/react.mdc');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('globs: a slash pattern matches the path, a bare pattern matches the name at any depth', () => {
  assert.ok(lr.matchesGlobs(['src/**/*.tsx'], 'src/a/b/c.tsx'));
  assert.ok(lr.matchesGlobs(['src/**/*.tsx'], 'src/c.tsx'));
  assert.ok(!lr.matchesGlobs(['src/**/*.tsx'], 'lib/c.tsx'));
  assert.ok(lr.matchesGlobs(['*.jsx'], 'deep/down/x.jsx'));
  assert.ok(lr.matchesGlobs(['**/*.{ts,tsx}'], 'a/b.ts'));
  assert.ok(!lr.matchesGlobs(['*.py'], 'x.pyc'));
});

test('a turn gets the always rules, the glob rules for files it names, and @rule ones; description rules are offered', () => {
  const dir = project();
  try {
    let r = lr.rulesForTurn(dir, { text: 'hello' });
    assert.match(r.block, /ALWAYS_RULE_BODY/);
    assert.doesNotMatch(r.block, /REACT_RULE_BODY|SQL_RULE_BODY|TESTING_RULE_BODY|MANUAL_RULE_BODY/);
    assert.match(r.block, /- testing \(\.cursor\/rules\/testing\.mdc\): How we write tests/, 'description-only rules are listed with their file to read');
    assert.match(r.block, /- react \(\.cursor\/rules\/react\.mdc\): React component rules \[files: src\/\*\*\/\*\.tsx, \*\.jsx\]/);
    assert.match(r.block, /- python \(\.akron\/rules\/python\.md\): rules for matching files \[files: \*\.py\]/, 'a glob rule without a description is listed too');
    assert.doesNotMatch(r.block, /- manual \(/, 'manual rules are only attached with @rule');

    r = lr.rulesForTurn(dir, { text: 'fix the button in @src/ui/Button.tsx and db/migrations/001_init.sql' });
    assert.match(r.block, /REACT_RULE_BODY/);
    assert.match(r.block, /SQL_RULE_BODY/);
    assert.ok(r.attached.has('react') && r.attached.has('sql/migrations'));

    r = lr.rulesForTurn(dir, { text: 'x', explicit: ['manual'] });
    assert.match(r.block, /MANUAL_RULE_BODY/);
    assert.match(r.block, /applies="mentioned with @rule"/);

    r = lr.rulesForTurn(dir, { text: '<editor_context>\nActive file: app/main.py (python)\n</editor_context>' });
    assert.match(r.block, /PYTHON_RULE_BODY/, "the IDE's active file counts");

    r = lr.rulesForTurn(dir, { text: 'look at @src/' });
    assert.match(r.block, /REACT_RULE_BODY/, 'a folder mention picks rules for files under it');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('mid-turn: reading or editing a matching file attaches the rule once', () => {
  const dir = project();
  try {
    const start = lr.rulesForTurn(dir, { text: 'hello' });
    const t = lr.createRuleTracker(dir, { rules: start.rules, attached: start.attached });
    assert.equal(t.onTool('Read', { file_path: path.join(dir, 'README.md') }), '');
    const first = t.onTool('Read', { file_path: path.join(dir, 'src', 'x', 'Card.tsx') });
    assert.match(first, /REACT_RULE_BODY/);
    assert.equal(t.onTool('Edit', { file_path: 'src/x/Other.tsx' }), '', 'never twice in one turn');
    assert.equal(t.onTool('Bash', { command: 'cat db/migrations/1.sql' }), '');
    assert.match(t.onTool('MultiEdit', { edits: [{ file_path: 'db/migrations/2.sql' }] }), /SQL_RULE_BODY/);
    assert.equal(t.onTool('Read', { file_path: '/elsewhere/z.py' }), '', 'files outside the project do not count');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('rules are capped per rule and in total', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rules-big-'));
  try {
    fs.mkdirSync(path.join(dir, '.cursor', 'rules'), { recursive: true });
    for (let i = 0; i < 6; i++) fs.writeFileSync(path.join(dir, '.cursor', 'rules', `r${i}.mdc`), '---\nalwaysApply: true\n---\n' + 'x'.repeat(9000));
    const r = lr.rulesForTurn(dir, { text: '' });
    assert.ok(r.block.length < lr.TOTAL_CHARS + 2000, `block ${r.block.length}`);
    assert.match(r.block, /rule cut at/);
    assert.match(r.block, /left out: the rules cap/);
    assert.ok(lr.rulesForTurn(dir, { text: '', small: true }).block.length < 7000);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('no rules folder: nothing, and nothing is slow', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rules-none-'));
  try {
    const r = lr.rulesForTurn(dir, { text: 'src/a.tsx' });
    assert.equal(r.block, '');
    assert.equal(lr.createRuleTracker(dir).onTool('Read', { file_path: 'src/a.tsx' }), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('Import & Migrate no longer copies .mdc rules into AGENTS.md: they are live', () => {
  const importer = require('../electron/importer');
  const dir = project();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rules-home-'));
  const target = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-rules-target-'));
  try {
    const { items } = importer.scanExternalConfigs({ homeDir: home, cwd: dir, targetDir: target });
    const react = items.find((i) => i.id === 'cursor:mdc:react.mdc');
    assert.equal(react.scope, 'live');
    assert.ok(react.notes.some((n) => /reads \.cursor\/rules live/.test(n)));
    const res = importer.importExternalConfigs({ items: [react], targetDir: target, cwd: dir });
    assert.equal(res.ok, true);
    assert.ok(!fs.existsSync(path.join(dir, 'AGENTS.md')) || !/REACT_RULE_BODY/.test(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')));
  } finally {
    for (const d of [dir, home, target]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('the agent loop attaches rules at turn start and on tool results', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'electron', 'agent-loop.js'), 'utf8');
  assert.match(src, /require\('\.\/turn-mentions'\)\.buildTurnContext\(/);
  assert.match(src, /turnRuleTracker = require\('\.\/live-rules'\)\.createRuleTracker\(/);
  assert.match(src, /ruleNote = turnRuleTracker\.onTool\(name, args\)/);
  assert.match(src, /const rn = turnRuleTracker\.onTool\(p\.name, p\.args\)/);
});
