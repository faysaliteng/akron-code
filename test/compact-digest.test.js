'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// electron/compact-digest.js: the local compaction digest. Hand round 46g (5 Dec, 1.7.53): a second
// compaction quoted the first digest as "Recent progress", header and all, cut mid-word.
const test = require('node:test');
const assert = require('node:assert/strict');
const { buildLocalDigest, parseDigest, clip } = require('../electron/compact-digest');

test('a first digest lists requests, files and progress', () => {
  const d = buildLocalDigest([
    { role: 'user', content: 'please use skill csv-check, release-notes' },
    { role: 'assistant', content: 'Done (mock model).', tools: [{ args: { file_path: 'a.txt' } }] },
  ]);
  assert.equal(d, [
    'Compacted 2 earlier messages into working digest.',
    '- User requests: "please use skill csv-check, release-notes"',
    '- Files touched: a.txt',
    '- Recent progress: Done (mock model).',
  ].join('\n'));
});

test('a second compaction merges the earlier digest instead of quoting it', () => {
  const first = buildLocalDigest([
    { role: 'user', content: 'round 7: use skill csv-check' },
    { role: 'assistant', content: 'The Skill step finished.', tools: [{ args: { path: 'one.md' } }] },
  ]);
  const card = `**Compacted conversation** — 2 earlier messages summarized.\n\n${first}`;
  const second = buildLocalDigest([
    { role: 'assistant', content: card },
    { role: 'user', content: 'round 8: call mcp akron memory_list' },
    { role: 'assistant', content: 'No tool was offered.', tools: [{ args: { path: 'two.md' } }] },
  ]);
  assert.equal((second.match(/working digest/g) || []).length, 1, second);
  assert.doesNotMatch(second, /Compacted conversation/);
  assert.match(second, /- User requests: "round 7: use skill csv-check" · "round 8: call mcp akron memory_list"/);
  assert.match(second, /- Files touched: one\.md, two\.md/);
  assert.match(second, /- Recent progress: The Skill step finished\. · No tool was offered\./);
});

test('long items are cut at a word boundary with an ellipsis', () => {
  const long = 'word '.repeat(60).trim();
  const c = clip(long);
  assert.ok(c.length <= 160, c.length);
  assert.match(c, /word…$/);
  assert.equal(clip('short one'), 'short one');
  assert.equal(parseDigest('just a reply'), null);
});
