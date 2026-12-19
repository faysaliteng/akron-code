const test = require('node:test');
const assert = require('node:assert/strict');
const { buildArgs, wireModel } = require('../cursor-args.js');

test('the fixed head and the prompt last after --', () => {
  const a = buildArgs({ prompt: '-rf everything' });
  assert.deepEqual(a.slice(0, 5), ['-p', '--output-format', 'stream-json', '--stream-partial-output', '--trust']);
  assert.deepEqual(a.slice(-2), ['--', '-rf everything']);
  assert.equal(a.filter((x) => x === '-rf everything').length, 1);
});
test('system prompt, blank line, prompt', () => {
  assert.equal(buildArgs({ prompt: 'do it', systemPrompt: 'rules' }).at(-1), 'rules\n\ndo it');
});
test('workspace and model', () => {
  const a = buildArgs({ prompt: 'x', cwd: '/p', model: 'Cursor-gpt-6' });
  assert.deepEqual(a.slice(5, 9), ['--workspace', '/p', '--model', 'gpt-6']);
  assert.ok(!buildArgs({ prompt: 'x', model: 'gpt-6', omitModel: true }).includes('--model'));
  assert.ok(!buildArgs({ prompt: 'x', model: '  ' }).includes('--model'));
});
test('wireModel strips the prefix in any case and trims', () => {
  assert.equal(wireModel('  CURSOR-sonnet-5 '), 'sonnet-5');
  assert.equal(wireModel('auto'), 'auto');
  assert.equal(wireModel(''), '');
  assert.equal(wireModel(null), '');
});
test('permission modes', () => {
  const flags = (o) => buildArgs({ prompt: 'x', ...o }).slice(5, -2);
  assert.deepEqual(flags({ permissions: 'plan' }), ['--mode', 'plan']);
  assert.deepEqual(flags({ permissions: 'Bypass' }), ['--force']);
  assert.deepEqual(flags({}), ['--auto-review']);
  assert.deepEqual(flags({ permissions: 'auto', autoReview: false }), ['--force']);
  assert.deepEqual(flags({ permissions: 'ask' }), []);
  assert.deepEqual(flags({ permissions: 'default' }), []);
});
test('resume ids are validated', () => {
  assert.deepEqual(buildArgs({ prompt: 'x', resume: 'chat_01.a-b' }).slice(-4, -2), ['--resume', 'chat_01.a-b']);
  assert.ok(!buildArgs({ prompt: 'x', resume: 'bad id; rm -rf /' }).includes('--resume'));
  assert.ok(!buildArgs({ prompt: 'x', resume: 'a'.repeat(129) }).includes('--resume'));
});
