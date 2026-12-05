const test = require('node:test');
const assert = require('node:assert/strict');
const { slugify } = require('../slug.js');

test('basic title', () => assert.equal(slugify('Hello, World!'), 'hello-world'));
test('accents and special letters', () => assert.equal(slugify('Crème Brûlée für Æsir, Straße, Ørsted'), 'creme-brulee-fur-aesir-strasse-orsted'));
test('runs of separators collapse', () => assert.equal(slugify('  a -- b __ c  '), 'a-b-c'));
test('digits kept', () => assert.equal(slugify('Top 10 tips for 2026'), 'top-10-tips-for-2026'));
test('nothing usable', () => { assert.equal(slugify('!!! ??? ***'), ''); assert.equal(slugify(''), ''); });
test('max 60 characters, no trailing hyphen after cutting', () => {
  const s = slugify('word '.repeat(40));
  assert.ok(s.length <= 60, `length ${s.length}`);
  assert.ok(!s.endsWith('-'));
  assert.ok(s.startsWith('word-word'));
});
test('emoji and symbols become separators', () => assert.equal(slugify('I ❤️ Node.js & Deno'), 'i-node-js-deno'));
