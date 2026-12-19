'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 29b (found in item 28's hand test): the model picker listed 1,962 Copilot rows ("Copilot
// Auto" 327 times) and many identical "auto" router rows, and the router's own row could not be found.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');

test('Copilot probe: the catalog snapshot is an array; ids stay real, repeats and index ids are dropped', async () => {
  const mc = require('../electron/model-catalog');
  const cli = require('../electron/cli-runner');
  mc.clear('copilot');
  mc.register('copilot', [
    { id: 'copilot-auto', label: 'Copilot Auto', contextWindow: 1000000 },
    { id: 'copilot-gpt-5', label: 'GPT-5 (Copilot)', contextWindow: 400000 },
    { id: '7', label: 'Copilot Auto', contextWindow: 1000000 },
  ]);
  const out = await cli.probeCliModels('copilot', '');
  assert.deepEqual(out.map((m) => m.id), ['copilot-auto', 'copilot-gpt-5']);
  assert.equal(out[0].label, 'Copilot Auto');
  // Probing again (as every refresh does) does not grow the list.
  mc.register('copilot', out);
  assert.equal((await cli.probeCliModels('copilot', '')).length, 2);
  mc.clear('copilot');
});

test('the provider list and the cached catalog drop index ids and repeats', () => {
  const ipc = read('electron', 'ipc', 'ipc-oauth-models.js');
  assert.match(ipc, /const liveClean = dedupe\(mergedLive\);\n\s+if \(liveClean\.length\) \{\n\s+modelCatalog\.register\(provId, liveClean\);/);
  assert.match(ipc, /if \(!rid \|\| \/\^\\d\+\$\/\.test\(rid\) \|\| seenIds\.has\(rid\.toLowerCase\(\)\)\) return false;/);
  const picker = read('src', 'components', 'chat', 'ModelPickerPopover.jsx');
  assert.match(picker, /!\/\^\\d\+\$\/\.test\(m\.id\) && !seen\.has\(m\.id\) && seen\.add\(m\.id\)/);
});

test('router catalogs: one row per name per endpoint, prefixes kept, the router\'s own rows first and labelled', () => {
  const bar = read('src', 'components', 'chat', 'InputBarView.jsx');
  assert.match(bar, /if \(!m\.name \|\| seenPairs\.has\(pair\)\) continue;/);
  assert.match(bar, /label: isAlias\(m\.name\) \? `\$\{shortLabel\} · router` : \(parts\.length \? `\$\{shortLabel\} · \$\{parts\.join\('\/'\)\}` : shortLabel\)/);
  assert.match(bar, /const isRouter = !isOllamaBase && list\.length > 40;/);
  const picker = read('src', 'components', 'chat', 'ModelPickerPopover.jsx');
  assert.match(picker, /configuredRows: routerFirst\(conf\)/);
});
