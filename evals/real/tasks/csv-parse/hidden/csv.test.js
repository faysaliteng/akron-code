const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv } = require('../csv.js');

test('header objects', () => assert.deepEqual(parseCsv('a,b\n1,2\n3,4\n'), [{ a: '1', b: '2' }, { a: '3', b: '4' }]));
test('arrays without header', () => assert.deepEqual(parseCsv('x,y\r\n1,2', { header: false }), [['x', 'y'], ['1', '2']]));
test('quoted commas, quotes and newlines', () => {
  const rows = parseCsv('name,note\n"Smith, J.","He said ""hi""\nthen left"\n', { header: true });
  assert.deepEqual(rows, [{ name: 'Smith, J.', note: 'He said "hi"\nthen left' }]);
});
test('empty fields', () => assert.deepEqual(parseCsv('a,b,c\n,,\n1,,3', { header: false }), [['a', 'b', 'c'], ['', '', ''], ['1', '', '3']]));
test('no final newline and CRLF inside quotes kept', () => assert.deepEqual(parseCsv('q\n"a\r\nb"', { header: false }), [['q'], ['a\r\nb']]));
test('unclosed quote throws SyntaxError', () => assert.throws(() => parseCsv('a\n"oops,1\n'), SyntaxError));
test('quoted empty string', () => assert.deepEqual(parseCsv('a,b\n"",x', { header: true }), [{ a: '', b: 'x' }]));
