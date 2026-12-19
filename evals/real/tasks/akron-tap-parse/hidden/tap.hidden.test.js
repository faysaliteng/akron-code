const test = require('node:test');
const assert = require('node:assert/strict');
const { parseNodeTap } = require('../tap.js');

const SAMPLE = [
  'TAP version 13',
  '# Subtest: adds',
  'ok 1 - adds',
  '  ---',
  '  duration_ms: 0.2',
  '  ...',
  '# Subtest: breaks',
  'not ok 2 - breaks',
  '  ---',
  "  location: '/x/a.test.js:3:1'",
  '  error: |-',
  '    Expected values to be strictly equal:',
  '    ',
  '    2 !== 3',
  '    ',
  '    more text',
  "  code: 'ERR_ASSERTION'",
  '  ...',
  '# Subtest: group',
  '    # Subtest: inner bad',
  '    not ok 1 - inner bad',
  '      ---',
  "      error: 'boom inner'",
  '      ...',
  '    1..1',
  'not ok 3 - group',
  '  ---',
  "  error: '1 subtest failed'",
  '  ...',
  'not ok 4 - skipped thing # TODO later',
  '  ---',
  '  error: "quoted"',
  '  ...',
  '1..4',
  '# tests 5',
  '# pass 1',
  '# fail 4',
].join('\n');

test('counts passes from the summary line', () => {
  assert.equal(parseNodeTap(SAMPLE).passed, 1);
});
test('block error messages: first three non-empty lines joined', () => {
  assert.deepEqual(parseNodeTap(SAMPLE).failures[0], { name: 'breaks', message: 'Expected values to be strictly equal: 2 !== 3 more text' });
});
test('inline messages lose their quotes; indented subtests count', () => {
  const f = parseNodeTap(SAMPLE).failures;
  assert.deepEqual(f[1], { name: 'inner bad', message: 'boom inner' });
  assert.deepEqual(f[2], { name: 'skipped thing', message: 'quoted' });
});
test('a parent that only reports its failed subtests is not listed', () => {
  const r = parseNodeTap(SAMPLE);
  assert.equal(r.failures.length, 3);
  assert.ok(!r.failures.some((x) => x.name === 'group'));
  assert.equal(r.failed, 3);
});
test('no error field gives an empty message; long messages are cut to 300', () => {
  const r = parseNodeTap(['not ok 1 - quiet', '  ---', '  duration_ms: 1', '  ...', 'not ok 2 - long', '  ---', `  error: '${'x'.repeat(400)}'`, '  ...'].join('\n'));
  assert.equal(r.failures[0].message, '');
  assert.equal(r.failures[1].message.length, 300);
});
test('failed falls back to the summary; empty input', () => {
  assert.deepEqual(parseNodeTap('# pass 0\n# fail 2\n'), { passed: 0, failed: 2, failures: [] });
  assert.deepEqual(parseNodeTap(''), { passed: 0, failed: 0, failures: [] });
  assert.deepEqual(parseNodeTap(undefined), { passed: 0, failed: 0, failures: [] });
});
