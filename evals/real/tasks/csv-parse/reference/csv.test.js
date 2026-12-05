'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseCsv } = require('./csv');

test('header true returns objects', () => {
  assert.deepEqual(parseCsv('a,b\n1,2\n3,4'), [{ a: '1', b: '2' }, { a: '3', b: '4' }]);
});
test('header false returns arrays', () => {
  assert.deepEqual(parseCsv('a,b\n1,2', { header: false }), [['a', 'b'], ['1', '2']]);
});
test('CRLF and optional final line break', () => {
  assert.deepEqual(parseCsv('a,b\r\n1,2\r\n', { header: false }), [['a', 'b'], ['1', '2']]);
  assert.deepEqual(parseCsv('a,b\n1,2\n', { header: false }), [['a', 'b'], ['1', '2']]);
});
test('quoted fields with commas, newlines, doubled quotes', () => {
  const csv = 'x,y\n"a,b","line1\nline2"\n"say ""hi""","\r\n"\n';
  assert.deepEqual(parseCsv(csv), [
    { x: 'a,b', y: 'line1\nline2' },
    { x: 'say "hi"', y: '\r\n' },
  ]);
});
test('empty fields', () => {
  assert.deepEqual(parseCsv(',,\n"",x,', { header: false }), [['', '', ''], ['', 'x', '']]);
  assert.deepEqual(parseCsv('""', { header: false }), [['']]);
  assert.deepEqual(parseCsv('a\n""', { header: false }), [['a'], ['']]);
});
test('empty input', () => {
  assert.deepEqual(parseCsv(''), []);
  assert.deepEqual(parseCsv('', { header: false }), []);
  assert.deepEqual(parseCsv('a,b'), []);
});
test('unclosed quote throws SyntaxError', () => {
  assert.throws(() => parseCsv('a,"b\n1,2'), SyntaxError);
  assert.throws(() => parseCsv('"'), SyntaxError);
  assert.throws(() => parseCsv('"abc""'), SyntaxError);
});
test('short rows fill missing header keys with empty string', () => {
  assert.deepEqual(parseCsv('a,b,c\n1'), [{ a: '1', b: '', c: '' }]);
});
