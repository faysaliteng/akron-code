const test = require('node:test');
const assert = require('node:assert/strict');
const { TextBuffer } = require('../src/buffer');

test('undo and redo', () => {
  const b = new TextBuffer('abc');
  b.delete(1, 10);
  b.insert(1, 'Z');
  assert.equal(b.text, 'aZ');
  assert.equal(b.undo(), true);
  assert.equal(b.undo(), true);
  assert.equal(b.text, 'abc');
  assert.equal(b.undo(), false);
  assert.equal(b.redo(), true);
  assert.equal(b.text, 'a');
});

test('transactions', () => {
  const b = new TextBuffer('x');
  b.transaction((buf) => { buf.insert(0, '('); buf.insert(2, ')'); });
  assert.equal(b.text, '(x)');
  b.undo();
  assert.equal(b.text, 'x');
  assert.throws(() => b.transaction((buf) => { buf.insert(0, 'oops'); throw new Error('no'); }), /no/);
  assert.equal(b.text, 'x');
});

test('maxHistory', () => {
  const b = new TextBuffer('', { maxHistory: 1 });
  b.insert(0, 'a');
  b.insert(1, 'b');
  assert.equal(b.undo(), true);
  assert.equal(b.undo(), false);
  assert.equal(b.text, 'a');
});
