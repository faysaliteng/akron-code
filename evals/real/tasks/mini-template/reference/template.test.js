const test = require('node:test');
const assert = require('node:assert/strict');
const { render } = require('./template');

test('variables', () => {
  assert.equal(render('Hi {{ user.name }}! {{{ raw }}} {{n}}', { user: { name: '<Ann>' }, raw: '<br>', n: 0 }), 'Hi &lt;Ann&gt;! <br> 0');
});

test('blocks', () => {
  assert.equal(render('{{#each xs}}{{@index}}:{{this}} {{/each}}', { xs: ['a', 'b'] }), '0:a 1:b ');
  assert.equal(render('{{#if list}}some{{else}}none{{/if}}', { list: [] }), 'none');
});

test('errors', () => {
  assert.throws(() => render('{{#if a}}', {}), SyntaxError);
  assert.throws(() => render('{{#if a}}{{/each}}', {}), SyntaxError);
});
