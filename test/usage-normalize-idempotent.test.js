'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// A turn's usage is normalized more than once on its way to the token chip. On
// 2 Dec 2026 each pass added the cache reads again: a Claude Code turn of 204,363
// tokens (18,745 in + 180,460 cache reads + 5,158 out) was shown as 384,823.
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCallUsage } = require('../electron/usage-estimator');

test('normalizing usage twice gives the same figures (cache reads counted once)', () => {
  const cli = { calls: 7, input_tokens: 18745, output_tokens: 5158, cache_read_input_tokens: 180460, total_tokens: 204363 };
  const once = normalizeCallUsage(cli);
  const twice = normalizeCallUsage(once);
  assert.equal(once.prompt_tokens, 199205);
  assert.equal(once.total_tokens, 204363);
  assert.equal(twice.prompt_tokens, once.prompt_tokens);
  assert.equal(twice.total_tokens, 204363);
  assert.equal(twice.cache_read_input_tokens, 180460);
});

test('Anthropic and OpenAI shapes still add up the same way', () => {
  const anth = normalizeCallUsage({ input_tokens: 1000, cache_read_input_tokens: 9000, cache_creation_input_tokens: 500, output_tokens: 200 });
  assert.equal(anth.prompt_tokens, 10500);
  assert.equal(anth.total_tokens, 10700);
  const oai = normalizeCallUsage({ prompt_tokens: 10000, completion_tokens: 300, prompt_tokens_details: { cached_tokens: 8000 } });
  assert.equal(oai.prompt_tokens, 10000);
  assert.equal(oai.total_tokens, 10300);
  assert.equal(oai.cache_read_input_tokens, 8000);
});
