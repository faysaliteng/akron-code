'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 40: asking for best-of-N in words starts it like `/best-of-n` (a Claude Code chat cannot call
// Akron's Swarm tool and improvised in its own worktrees instead, 3 Dec hand test).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const load = () => import(pathToFileURL(path.join(ROOT, 'src', 'utils', 'bestOfNIntent.js')).href);

test('a request to use best-of-N starts it, with its count and the task after the colon', async () => {
  const { bestOfNFromText } = await load();
  assert.deepEqual(
    bestOfNFromText('Use the Swarm best-of-n preset with two models for this: add stddev(xs) to stats.js and test it.'),
    { goal: 'add stddev(xs) to stats.js and test it.', n: 2 },
  );
  assert.deepEqual(bestOfNFromText('Run best-of-3 on this: fix the date parser in utils.js'), { goal: 'fix the date parser in utils.js', n: 3 });
  assert.deepEqual(bestOfNFromText('Please try best of four candidates to add dark mode to the settings page'), { goal: 'Please try best of four candidates to add dark mode to the settings page', n: 4 });
  assert.equal(bestOfNFromText('Thanks. Now use best-of-2 on this: add a --quiet flag to the CLI').n, 2, 'after another sentence');
  assert.equal(bestOfNFromText("OK, let's run best-of-3: rewrite the slug helper to keep unicode letters").n, 3);
  const noCount = bestOfNFromText('Use best-of-n: rename the config loader and update its callers');
  assert.equal(noCount.goal, 'rename the config loader and update its callers');
  assert.equal(noCount.n, undefined, 'the default count is used');
});

test('a question or a mention starts nothing', async () => {
  const { bestOfNFromText } = await load();
  assert.equal(bestOfNFromText('What is best-of-n and how does the judge pick a winner?'), null);
  // Hand test, 3 Dec: this question started a run.
  assert.equal(bestOfNFromText('Should I use best-of-n for small fixes like these, or is one model enough? One short paragraph, no tools.'), null);
  assert.equal(bestOfNFromText('Would you use best-of-3 for a refactor like this one, or not? Just tell me.'), null);
  assert.equal(bestOfNFromText('We could run best-of-n on the parser some day, it might help.'), null, 'not a request');
  assert.equal(bestOfNFromText('I read about best-of-n in another editor last week, nice idea.'), null);
  assert.equal(bestOfNFromText('use best-of-n'), null, 'no task');
  assert.equal(bestOfNFromText('/best-of-n 2 do the thing properly please'), null, 'the slash command has its own path');
});

test('the send path passes it to the run like the slash command', () => {
  const app = fs.readFileSync(path.join(ROOT, 'src', 'App.jsx'), 'utf8');
  assert.match(app, /import \{ bestOfNFromText \} from '\.\/utils\/bestOfNIntent\.js';/);
  assert.match(app, /\.\.\.\(\(opts && opts\.bestOfN\) \|\| bestOfNFromText\(text\) \? \{ bestOfN: \(opts && opts\.bestOfN\) \|\| bestOfNFromText\(text\) \} : \{\}\),/);
});
