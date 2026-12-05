'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Plan item 45 (3 Dec 17:35): the note of an earlier turn's tool actions carried the start of a
// picture's base64 when the agent had read a picture, and named no file for Claude's Read.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'src', 'utils', 'traceSummary.js')).href);

test('a Read of a picture reads "[image]" and names the file', async () => {
  const { summarizeTrace } = await load();
  const out = summarizeTrace([
    { name: 'Read', args: { file_path: '/Users/x/.autobot/attachments/c1/img-c2c8.png' }, result: JSON.stringify([{ type: 'image', source: { type: 'base64', data: 'iVBORw0KGgo'.repeat(80) } }]) },
    { name: 'Read', args: { file_path: '/p/index.html' }, result: '1 <!DOCTYPE html>' },
  ]);
  assert.match(out, /- Read\(\/Users\/x\/\.autobot\/attachments\/c1\/img-c2c8\.png\) → \[image\]/);
  assert.match(out, /- Read\(\/p\/index\.html\) → 1 <!DOCTYPE html>/);
  assert.doesNotMatch(out, /iVBORw0KGgo/);
});

test('other long base64 in a result is cut; ordinary text stays; errors are marked', async () => {
  const { summarizeTrace } = await load();
  const out = summarizeTrace([
    { name: 'Bash', args: { command: 'base64 logo.png' }, result: 'A'.repeat(500) + ' done' },
    { name: 'Bash', args: { command: 'npm test' }, result: 'Error: 2 failing' },
  ]);
  assert.match(out, /- Bash\(base64 logo\.png\) → \[…\] done/);
  assert.match(out, /- Bash\(npm test\) → ERROR: Error: 2 failing/);
  assert.equal(summarizeTrace([]), '');
});
