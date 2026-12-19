const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { problemsInChangedFiles: p } = require('../lib/verify-gate.js');

const cwd = path.join(path.sep, 'proj');
const a = path.join(cwd, 'src', 'a.ts');
const b = path.join(cwd, 'src', 'b.ts');
const rel = (f) => path.relative(cwd, f);
const fail = (name, output) => ({ name, ok: false, output });

test('an ok result or no changed files gives an empty string', () => {
  assert.equal(p({ ok: true, checks: [fail('tsc', a + ': error')] }, [a], cwd), '');
  assert.equal(p({ ok: false, checks: [fail('tsc', a + ': error')] }, [], cwd), '');
  assert.equal(p(null, [a], cwd), '');
});
test('a path relative to cwd is matched (tsc style)', () => {
  const out = p({ ok: false, checks: [fail('tsc', `${rel(a)}(3,5): error TS2322: bad type`)] }, [a], cwd);
  assert.match(out, /^\[tsc\]\n/);
  assert.match(out, /error TS2322/);
});
test('an absolute path is matched too', () => {
  const out = p({ ok: false, checks: [fail('eslint', `${a}\n  3:1  error  no-undef`)] }, [a], cwd);
  assert.match(out, /\[eslint\]/);
  assert.match(out, /no-undef/);
});
test('problems in other files are left out', () => {
  const out = p({ ok: false, checks: [fail('tsc', `${rel(b)}(1,1): error TS1: other\n${rel(a)}(2,2): error TS2: mine`)] }, [a], cwd);
  assert.ok(!out.includes('other'));
  assert.match(out, /mine/);
});
test('passing checks are ignored even when they mention the file', () => {
  const out = p({ ok: false, checks: [{ name: 'lint', ok: true, output: `${rel(a)}: warning` }, fail('tsc', `${rel(a)}: error X`)] }, [a], cwd);
  assert.ok(!out.includes('[lint]'));
  assert.match(out, /\[tsc\]/);
});
test('continuation lines: indented or SomethingError lines, at most three', () => {
  const output = [`${a}:4`, '    at foo (x.js:1)', 'TypeError: boom', '  detail one', '  detail two', 'next unrelated line'].join('\n');
  const out = p({ ok: false, checks: [fail('node', output)] }, [a], cwd).split('\n');
  assert.deepEqual(out, ['[node]', `${a}:4`, '    at foo (x.js:1)', '    TypeError: boom', '    detail one']);
});
test('a continuation stops at a plain line and at another diagnostic of a changed file', () => {
  const output = [`${rel(a)}(1,1): error A`, 'plain text', `${rel(a)}(2,2): error B`, `    ${rel(a)} mentioned again`].join('\n');
  const out = p({ ok: false, checks: [fail('tsc', output)] }, [a], cwd).split('\n');
  assert.deepEqual(out, ['[tsc]', `${rel(a)}(1,1): error A`, `${rel(a)}(2,2): error B`, `    ${rel(a)} mentioned again`]);
});
test('maxLines caps the whole answer', () => {
  const output = Array.from({ length: 30 }, (_, i) => `${rel(a)}(${i + 1},1): error E${i}`).join('\n');
  const out = p({ ok: false, checks: [fail('tsc', output), fail('lint', `${rel(a)}: L`)] }, [a], cwd, { maxLines: 5 });
  assert.equal(out.split('\n').length, 5);
  assert.equal(p({ ok: false, checks: [fail('tsc', output)] }, [a], cwd).split('\n').length, 31);
});
test('a file outside cwd is matched by its absolute path only', () => {
  const outside = path.join(path.sep, 'elsewhere', 'c.ts');
  assert.match(p({ ok: false, checks: [fail('tsc', `${outside}: error Z`)] }, [outside], cwd), /error Z/);
});
