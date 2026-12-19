const test = require('node:test');
const assert = require('node:assert/strict');
const { parse, compare, sort } = require('../semver.js');

test('parse returns numbers, prerelease and build parts', () => {
  assert.deepEqual(parse('1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: [], build: [] });
  assert.deepEqual(parse('v2.0.0-rc.1+build.05'), { major: 2, minor: 0, patch: 0, prerelease: ['rc', 1], build: ['build', '05'] });
  assert.deepEqual(parse('10.20.30-alpha-1.0.x-y'), { major: 10, minor: 20, patch: 30, prerelease: ['alpha-1', 0, 'x-y'], build: [] });
  assert.deepEqual(parse('0.0.0'), { major: 0, minor: 0, patch: 0, prerelease: [], build: [] });
});
test('parse rejects invalid versions with TypeError', () => {
  for (const bad of ['1.2', '1.2.3.4', '01.2.3', '1.02.3', '1.2.03', '1.0.0-01', '1.2.3-', '1.2.3-a..b', '1.2.3+', '1.2.3+a..b', ' 1.2.3', '1.2.3 ', 'a.b.c', '', 'V1.2.3', '1.2.3-é', -1, null, undefined, 123]) {
    assert.throws(() => parse(bad), TypeError, JSON.stringify(bad));
  }
});
test('compare major, minor and patch numerically', () => {
  assert.equal(compare('1.10.0', '1.9.0'), 1);
  assert.equal(compare('1.9.0', '1.10.0'), -1);
  assert.equal(compare('2.0.0', '1.99.99'), 1);
  assert.equal(compare('1.2.3', '1.2.3'), 0);
  assert.equal(compare('0.0.9', '0.0.10'), -1);
});
test('prerelease precedence from the spec', () => {
  const chain = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  for (let i = 0; i < chain.length; i++) {
    for (let j = 0; j < chain.length; j++) {
      const want = i < j ? -1 : i > j ? 1 : 0;
      assert.equal(compare(chain[i], chain[j]), want, `${chain[i]} vs ${chain[j]}`);
    }
  }
});
test('numeric identifiers sort below text, text in ASCII order', () => {
  assert.equal(compare('1.0.0-1', '1.0.0-a'), -1);
  assert.equal(compare('1.0.0-a.1', '1.0.0-a.a'), -1);
  assert.equal(compare('1.0.0-Beta', '1.0.0-alpha'), -1);
  assert.equal(compare('1.0.0-2', '1.0.0-10'), -1);
  assert.equal(compare('1.0.0-a-b', '1.0.0-a'), 1);
});
test('build metadata and the v prefix are ignored by compare', () => {
  assert.equal(compare('1.0.0+a', '1.0.0+b'), 0);
  assert.equal(compare('1.0.0-rc.1+x.7', '1.0.0-rc.1'), 0);
  assert.equal(compare('v1.0.0', '1.0.0'), 0);
});
test('sort is ascending, stable, keeps strings and does not mutate', () => {
  const input = ['1.0.0', 'v0.9.0', '1.0.0-rc.1', '1.0.0+b', '0.10.0', '1.0.0-alpha', '1.0.0+a', '2.0.0-0'];
  const copy = [...input];
  const out = sort(input);
  assert.deepEqual(out, ['v0.9.0', '0.10.0', '1.0.0-alpha', '1.0.0-rc.1', '1.0.0', '1.0.0+b', '1.0.0+a', '2.0.0-0']);
  assert.deepEqual(input, copy);
  assert.notEqual(out, input);
});
