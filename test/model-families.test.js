'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 29 (study 04 §7): one picker row per model family with effort and Fast chips.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const load = () => import('../src/utils/modelFamilies.js');

const ids = [
  'claude-opus-5-5', 'claude-opus-5-5-high', 'claude-opus-5-5-xhigh', 'claude-opus-5-5-max', 'claude-opus-5-5-max-fast', 'claude-opus-5-5-fast',
  'gpt-5.6-low', 'gpt-5.6-medium', 'gpt-5.6-high', 'gpt-5.6-xhigh',
  'grok-4.6-minimal', 'grok-4.6-high',
  'composer-2.5', 'auto', 'gpt-5-mini', 'o3-mini-high',
];
const rows = ids.map((id) => ({ id, label: id.replace(/-/g, ' '), providerKey: 'cursor' }));

test('parseVariant: effort, Fast and thinking come off the end; a provider prefix stays', async () => {
  const { parseVariant } = await load();
  assert.deepEqual(parseVariant('cursor:claude-opus-5-5-max-fast'), { base: 'cursor:claude-opus-5-5', effort: 'max', fast: true, thinking: false, long: false });
  assert.equal(parseVariant('gpt-5.6-xhigh').effort, 'xhigh');
  assert.deepEqual([parseVariant('gpt-5-mini').base, parseVariant('gpt-5-mini').effort], ['gpt-5-mini', '']);
  assert.equal(parseVariant('o3-mini-high').base, 'o3-mini');
  assert.deepEqual([parseVariant('cursor-claude-fable-5-1-thinking-high').base, parseVariant('cursor-claude-fable-5-1-thinking-high').effort], ['cursor-claude-fable-5-1-thinking', 'high'], 'thinking is its own family');
  assert.equal(parseVariant('claude-sonnet-5-5-1m').long, true);
  assert.equal(parseVariant('max').base, 'max', 'a bare word is a model, not an effort');
});

test('collapseFamilies: 16 slugs become 7 rows; the plain variant is the default; others pass through in order', async () => {
  const { collapseFamilies } = await load();
  const out = collapseFamilies(rows);
  assert.deepEqual(out.map((r) => r.id), ['claude-opus-5-5', 'gpt-5.6-medium', 'grok-4.6-high', 'composer-2.5', 'auto', 'gpt-5-mini', 'o3-mini-high']);
  const opus = out[0];
  assert.deepEqual(opus.efforts, ['high', 'xhigh', 'max']);
  assert.equal(opus.hasFast, true);
  assert.equal(opus.variants.length, 6);
  assert.equal(opus.label, 'claude opus 5 5');
  const gpt = out[1];
  assert.equal(gpt.defaultEffort, 'medium');
  assert.equal(gpt.label, 'gpt 5.6', 'effort words come off the label');
  const { familyLabelOf } = await load();
  assert.equal(familyLabelOf('Claude Opus 5.5 (High · Agy)'), 'Claude Opus 5.5 (Agy)');
  assert.equal(familyLabelOf('Gemini 4 Argon (Medium)'), 'Gemini 4 Argon');
  assert.equal(familyLabelOf('Fable 5.2 Max Fast'), 'Fable 5.2');
  assert.equal(out[2].defaultEffort, 'high', 'no medium: high is the default');
  assert.equal(collapseFamilies([{ id: 'a-high', providerKey: 'x' }, { id: 'a-high', providerKey: 'y' }]).length, 2, 'different providers never merge');
});

test('real ids from this Mac: Claude efforts fold; Cursor thinking and non-thinking stay two families', async () => {
  const { collapseFamilies } = await load();
  const real = ['claude-opus-5-5', 'claude-opus-5-5-high', 'claude-opus-5-5-medium', 'claude-opus-5-5-low', 'claude-sonnet-5-5', 'claude-sonnet-5-5-low'].map((id) => ({ id, label: id, providerKey: 'claude' }));
  const cur = ['cursor-claude-fable-5-1-low', 'cursor-claude-fable-5-1-high', 'cursor-claude-fable-5-1-thinking-low', 'cursor-claude-fable-5-1-thinking-high', 'cursor-claude-fable-5-2-max-fast', 'cursor-claude-fable-5-2-medium'].map((id) => ({ id, label: id, providerKey: 'cursor' }));
  assert.deepEqual(collapseFamilies(real).map((r) => [r.id, r.efforts]), [['claude-opus-5-5', ['low', 'medium', 'high']], ['claude-sonnet-5-5', ['low']]]);
  assert.deepEqual(collapseFamilies(cur).map((r) => r.family), ['cursor-claude-fable-5-1', 'cursor-claude-fable-5-1-thinking', 'cursor-claude-fable-5-2']);
});

test('variantFor / activeVariant / the costliest variant asks first', async () => {
  const { collapseFamilies, variantFor, activeVariant, isMostExpensive } = await load();
  const opus = collapseFamilies(rows)[0];
  assert.equal(variantFor(opus, 'max', true).id, 'claude-opus-5-5-max-fast');
  assert.equal(variantFor(opus, 'xhigh', true).id, 'claude-opus-5-5-xhigh', 'no xhigh-fast: xhigh without Fast');
  assert.equal(variantFor(opus, '', true).id, 'claude-opus-5-5-fast');
  assert.equal(activeVariant(opus, 'claude-opus-5-5-max').effort, 'max');
  assert.equal(isMostExpensive(variantFor(opus, 'max', true), opus.variants), true);
  assert.equal(isMostExpensive(variantFor(opus, 'max', false), opus.variants), false, 'max without Fast is not the top when max-fast exists');
  assert.equal(isMostExpensive(variantFor(opus, 'high', false), opus.variants), false);
  const grok = collapseFamilies(rows)[2];
  assert.equal(isMostExpensive(variantFor(grok, 'high', false), grok.variants), false, 'high is not an expensive tier');
});

test('wired into the picker: subscription rows fold, chips pick a real id, search matches any variant', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'ModelPickerPopover.jsx'), 'utf8');
  assert.match(src, /const models = collapseFamilies\(rawModels/);
  assert.match(src, /selectItem\(\{ \.\.\.item, id: v\.id \}\)/);
  assert.match(src, /\(m\.variants \|\| \[\]\)\.map\(\(v\) => v\.id\)\.join\(' '\)/);
  assert.match(src, /provider\.model === item\.id \|\| Boolean\(activeVariant\(item, provider\.model\)\)/);
  // The chips are their own buttons beside the row's pick button, never inside it (nested controls
  // are flattened away for screen readers and keyboard users; found in the 3 Dec hand test).
  const row = src.slice(src.indexOf("className={'mp-model-row'"), src.indexOf('// All models available for Customize'));
  assert.ok(row.indexOf('{renderVariantChips(item)}') > row.indexOf('</button>'), 'chips come after the pick button closes');
  assert.match(src.slice(src.indexOf('const renderVariantChips'), src.indexOf('const renderModelItem')), /<button\n\s+type="button"\n\s+key=\{key\}\n\s+aria-pressed/);
});
