const test = require('node:test');
const assert = require('node:assert/strict');
const { modelKey, decayed, score, adjustment } = require('../quality.js');
const DAY = 86400000;

test('modelKey normalises provider prefixes, case and effort suffixes', () => {
  assert.equal(modelKey('  anthropic/Claude-Opus-5-5-HIGH '), 'claude-opus-5-5');
  assert.equal(modelKey('openrouter/x/gpt-6-xhigh'), 'gpt-6');
  assert.equal(modelKey('gpt-6-mini'), 'gpt-6-mini');
  assert.equal(modelKey('model-low-max'), 'model-low');
  assert.equal(modelKey(''), '');
  assert.equal(modelKey(null), '');
  assert.equal(modelKey('a'.repeat(200)).length, 120);
});
test('decayed halves per half-life and drops unknown counters', () => {
  const d = decayed({ verifyFail: 4, revert: 2, other: 9 }, 0, 21 * DAY);
  assert.deepEqual(Object.keys(d).sort(), ['revert', 'verifyFail']);
  assert.ok(Math.abs(d.verifyFail - 2) < 1e-9);
  assert.ok(Math.abs(decayed({ verifyPass: 8 }, 0, 20 * DAY, 10).verifyPass - 2) < 1e-9);
});
test('a future timestamp means no decay', () => {
  assert.equal(decayed({ verifyPass: 3 }, 10 * DAY, 0).verifyPass, 3);
});
test('score: neutral without evidence, weighted bad events', () => {
  assert.equal(score({}), 0.5);
  assert.equal(score({ verifyPass: 2 }), 4 / 6);
  assert.equal(score({ revert: 1 }), 2 / 6);
  assert.equal(score({ reviewHigh: 2, reviewClean: 1 }), 3 / 6);
});
test('adjustment fades in with evidence and is capped by the weight', () => {
  assert.equal(adjustment({}), 0);
  assert.equal(adjustment({ verifyFail: 1 }), -0.5);
  assert.equal(adjustment({ verifyPass: 100 }), 11.5);
  assert.equal(adjustment({ verifyFail: 100 }, { weight: 10 }), -9.6);
  assert.equal(adjustment({ verifyPass: 1 }, { minEvidence: 1 }), 2.4);
});
