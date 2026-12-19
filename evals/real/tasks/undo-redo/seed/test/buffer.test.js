const test = require('node:test');
const assert = require('node:assert/strict');
const { TextBuffer } = require('../src/buffer');

test('insert and delete', () => {
  const b = new TextBuffer('hello');
  b.insert(5, ' world');
  assert.equal(b.text, 'hello world');
  assert.equal(b.delete(0, 6), 'hello ');
  assert.equal(b.text, 'world');
});

test('delete stops at the end', () => {
  const b = new TextBuffer('abc');
  assert.equal(b.delete(1, 10), 'bc');
  assert.equal(b.text, 'a');
});

test('replace', () => {
  const b = new TextBuffer('cat');
  b.replace(0, 1, 'b');
  assert.equal(b.text, 'bat');
});
