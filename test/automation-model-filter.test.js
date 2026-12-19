'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 64 round, 5 Dec 2026 on 1.7.51: Automations › New task › model picker, typing "opencode" in
// "Filter models…" blanked the whole window. The filter matched nothing, the button's model was read
// from the filtered list (undefined), and selectedModelMeta.logo threw during render.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'AutomationsView.jsx'), 'utf8');

function load(name) {
  const start = SRC.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, name + ' is exported');
  const body = SRC.slice(start, SRC.indexOf('\n}\n', start) + 2);
  const code = require('esbuild').transformSync(body, { loader: 'js', format: 'cjs' }).code;
  const m = { exports: {} }; new Function('module', 'exports', code)(m, m.exports);
  return m.exports[name];
}

const ITEMS = [
  { id: '', label: 'Default · claude-haiku-5-5', group: 'Recommended', logo: 'claude-haiku-5-5', sub: 'Follows active session' },
  { id: 'auto', label: 'Auto', group: 'Recommended', logo: 'deepseek', sub: 'Picks a model per task' },
  { id: 'account:opencode:opencode-cli::opencode/default', label: 'opencode/default', group: 'OpenCode', logo: 'opencode/default', sub: 'OpenCode' },
];

test('a filter that matches nothing returns an empty list, and the button still has a model', () => {
  const filterModelChoices = load('filterModelChoices');
  const pickModelMeta = load('pickModelMeta');
  assert.deepStrictEqual(filterModelChoices(ITEMS, 'zzz-no-such-model'), []);
  assert.strictEqual(pickModelMeta(ITEMS, '').label, 'Default · claude-haiku-5-5', 'read from every choice, not the filtered list');
  assert.strictEqual(pickModelMeta([], '').logo, 'spark', 'even with no choices at all there is something to draw');
  assert.strictEqual(pickModelMeta([], 'account:x:y::gpt-6').label, 'gpt-6');
});

test('the filter matches label, group and the account line, case-insensitively', () => {
  const filterModelChoices = load('filterModelChoices');
  assert.deepStrictEqual(filterModelChoices(ITEMS, '  OPENCODE ').map((x) => x.id), ['account:opencode:opencode-cli::opencode/default']);
  assert.deepStrictEqual(filterModelChoices(ITEMS, 'per task').map((x) => x.id), ['auto']);
  assert.strictEqual(filterModelChoices(ITEMS, '').length, 3);
});

test('the picker reads the chosen model from the full list and says when nothing matches', () => {
  assert.match(SRC, /const selectedModelMeta = useMemo\(\(\) => pickModelMeta\(allModelChoices, taskModel\)/);
  assert.match(SRC, /const modelChoices = useMemo\(\(\) => filterModelChoices\(allModelChoices, modelSearch\)/);
  assert.match(SRC, /!modelChoices\.length && <div className="model-opt-empty"[^>]*>No models match this filter</);
  assert.doesNotMatch(SRC, /return modelChoices\[0\];/);
});
