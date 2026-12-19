require('./helpers/seal-home');
// 11 Dec (1.8.0 coding/swarm/IDE test round): the <relevant_code> block filtered secret files with its
// own narrow regex, so hits for .npmrc, *.pem or files under .ssh (from an index built before those
// joined the shared list in ide/secret-paths.js) would be shown to the model. It now uses both.
const test = require('node:test');
const assert = require('assert');
const { formatBlock } = require('../electron/turn-retrieval');

test('relevant_code never lists credential files from the shared sensitive list', () => {
  const hit = (file) => ({ file, startLine: 1, endLine: 2, snippet: 'TOKEN=abc' });
  const block = formatBlock([
    hit('.env'), hit('app/.env.production'), hit('config/.npmrc'), hit('keys/server.pem'), hit('deploy/prod.key'),
    hit('home/.ssh/config'), hit('secrets.json'), hit('credentials.yml'), hit('.netrc'), hit('src/ok.js'),
  ]);
  assert.match(block, /src\/ok\.js:1-2/);
  for (const bad of ['.env', '.npmrc', 'server.pem', 'prod.key', '.ssh', 'secrets.json', 'credentials.yml', '.netrc']) {
    assert.ok(!block.includes(bad), `${bad} must not be in the block`);
  }
});

test('relevant_code respects the size cap', () => {
  const hits = Array.from({ length: 40 }, (_, i) => ({ file: `src/f${i}.js`, startLine: 1, endLine: 9, snippet: 'x'.repeat(120) }));
  for (const cap of [300, 800, 2400]) {
    const b = formatBlock(hits, { maxChars: cap });
    assert.ok(b.length <= cap, `${b.length} <= ${cap}`);
    assert.match(b, /^<relevant_code>[\s\S]*<\/relevant_code>$/);
  }
});
