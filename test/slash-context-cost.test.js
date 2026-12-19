'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// /context, /cost, /usage and /insights report this conversation's measured
// figures (2 Dec 2026). Hand test on 1.7.22: /context said model `grok-4.7`
// (the provider default; the chat ran on claude-opus-5-5) and "~981 tokens
// (0.1%)" from a character count, while the Environment panel showed the
// measured 9%. /cost and /insights priced the last run of whichever chat ran
// last, without the cache rates the token chip uses.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'slashCommands.jsx'), 'utf8');
const caseBody = (name) => {
  const at = src.indexOf(`case '${name}': {`);
  assert.ok(at > 0, `case '${name}' not found`);
  const next = src.indexOf('\n    case \'', at + 10);
  return src.slice(at, next > at ? next : undefined);
};

test('/context uses the panel figure and the model that ran, and says whether it is measured', () => {
  const b = caseBody('context');
  assert.match(b, /const effU = effectiveUsageForConv\(lastUsage, active, activeProvider, liveForActive\)/);
  assert.match(b, /const measuredTok = usedTokens\(effU\)/);
  assert.match(b, /Number\(effU\.ctx_v\) >= 2/);
  assert.match(b, /const ranModel = \(effU && effU\.model\)/);
  assert.match(b, /measured on the last model call/);
  assert.match(b, /estimated from the stored messages/);
  assert.doesNotMatch(b, /'- Model: `' \+ model \+/, 'never the provider default when a run reported its model');
});

test('cost commands price this conversation with cached tokens at their own rates', () => {
  assert.match(src, /const priceUsage = \(u\) => estimateCost\(\(u && u\.model\) \|\| model, u && u\.prompt_tokens, u && u\.completion_tokens, cacheReadOf\(u\), cacheWriteOf\(u\)\)/);
  for (const name of ['cost', 'usage', 'insights']) {
    const b = caseBody(name);
    assert.match(b, /effectiveUsageForConv\(lastUsage, active, activeProvider, liveForActive\)/, name + ' reads this conversation');
    assert.match(b, /priceUsage\(u\)/, name + ' uses the shared price');
  }
  assert.doesNotMatch(src.replace(/const priceUsage[^\n]*\n/, ''), /estimateCost\(/, 'no command prices without the cache rates');
  assert.match(caseBody('cost'), /u\.estimated/, 'an estimate is not priced as a run');
});
