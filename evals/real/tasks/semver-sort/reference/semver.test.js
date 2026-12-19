const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, compare, sort } = require('./semver');

test('parse', () => {
  assert.deepEqual(parse('v1.2.3-beta.2+sha.1'), { major: 1, minor: 2, patch: 3, prerelease: ['beta', 2], build: ['sha', '1'] });
  for (const bad of ['1.2', '01.0.0', '1.0.0-01', '1.0.0-', '1.0.0+', null]) assert.throws(() => parse(bad), TypeError);
});

test('compare', () => {
  assert.equal(compare('1.0.0-alpha', '1.0.0'), -1);
  assert.equal(compare('1.0.0-beta.11', '1.0.0-beta.2'), 1);
  assert.equal(compare('1.0.0+x', '1.0.0+y'), 0);
});

test('sort', () => {
  const input = ['1.0.0', '1.0.0-rc.1', '0.9.0'];
  assert.deepEqual(sort(input), ['0.9.0', '1.0.0-rc.1', '1.0.0']);
  assert.deepEqual(input, ['1.0.0', '1.0.0-rc.1', '0.9.0']);
});
