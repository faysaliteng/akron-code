const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('../ini.js');

test('top-level keys, sections and trimming', () => {
  const text = 'name = demo\n[server]\nhost = example.test\n  port=8080  \n[ client ]\nretries =3\n';
  assert.deepEqual(parse(text), { name: 'demo', server: { host: 'example.test', port: 8080 }, client: { retries: 3 } });
});
test('comments, blank lines and CRLF', () => {
  const text = '; top comment\r\n# another\r\n\r\n[a]\r\n  ; indented comment\r\nk = v\r\n\r\n';
  assert.deepEqual(parse(text), { a: { k: 'v' } });
  assert.deepEqual(parse(''), {});
});
test('booleans, numbers and strings', () => {
  const text = 't = true\nf = false\ni = 42\nneg = -3\nd = 1.5\nempty =\nver = 1.2.3\nyes = yes\ncap = True\n';
  assert.deepEqual(parse(text), { t: true, f: false, i: 42, neg: -3, d: 1.5, empty: '', ver: '1.2.3', yes: 'yes', cap: 'True' });
});
test('quoted values keep their content and stay strings', () => {
  const text = [
    'greeting = "  hello ; world # !  "',
    'q = "say \\"hi\\" \\\\ ok"',
    'n = "42"',
    't = "true"',
    'c = "a" ; trailing comment',
    'e = ""',
  ].join('\n');
  assert.deepEqual(parse(text), { greeting: '  hello ; world # !  ', q: 'say "hi" \\ ok', n: '42', t: 'true', c: 'a', e: '' });
});
test('inline comments only after whitespace', () => {
  const text = 'path = /tmp/x ; temp dir\nurl = http://x.test/#top\ncolor = red\t# primary\nratio = 3;4\n';
  assert.deepEqual(parse(text), { path: '/tmp/x', url: 'http://x.test/#top', color: 'red', ratio: '3;4' });
});
test('dotted sections nest, sections merge, last key wins', () => {
  const text = '[db]\nuser = a\nport = 1\n[db.replica]\nhost = r1\n[db]\nuser = b\n';
  assert.deepEqual(parse(text), { db: { user: 'b', port: 1, replica: { host: 'r1' } } });
});
test('key[] collects values into an array', () => {
  const text = '[paths]\ndirs[] = /a\ndirs[] = /b\nports[] = 80\nports[]=443\n';
  assert.deepEqual(parse(text), { paths: { dirs: ['/a', '/b'], ports: [80, 443] } });
});
test('syntax errors name the line', () => {
  const cases = [['a = 1\njust text\n', 2], ['[open\n', 1], ['x = 1\n\n= value\n', 3], ['[]\n', 1], ['ok = 1\nk = "unterminated\n', 2]];
  for (const [text, line] of cases) {
    assert.throws(() => parse(text), (err) => err instanceof SyntaxError && new RegExp(`line ${line}\\b`).test(err.message), JSON.stringify(text));
  }
});
