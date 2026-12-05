const test = require('node:test');
const assert = require('node:assert/strict');
const { render } = require('../template.js');

test('double braces escape HTML, spaces optional', () => {
  const name = `<b>"Tom" & 'Jerry'</b>`;
  const want = '<p>&lt;b&gt;&quot;Tom&quot; &amp; &#39;Jerry&#39;&lt;/b&gt;</p>';
  assert.equal(render('<p>{{ name }}</p>', { name }), want);
  assert.equal(render('<p>{{name}}</p>', { name }), want);
  assert.equal(render('<p>{{   name   }}</p>', { name }), want);
});
test('triple braces insert raw values', () => {
  assert.equal(render('{{{ html }}}|{{html}}', { html: '<i>x</i>' }), '<i>x</i>|&lt;i&gt;x&lt;/i&gt;');
});
test('dotted paths, missing values, zero and false', () => {
  const data = { user: { address: { city: 'Oslo' }, age: 0, admin: false, nick: null } };
  assert.equal(render('{{user.address.city}}', data), 'Oslo');
  assert.equal(render('[{{user.age}}][{{user.admin}}][{{user.nick}}][{{user.nope.deeper}}][{{missing}}]', data), '[0][false][][][]');
  assert.equal(render('a { b } {c} {{x}}', { x: 1 }), 'a { b } {c} 1');
});
test('if and else follow truthiness, empty arrays are false', () => {
  const t = '{{#if v}}yes{{else}}no{{/if}}';
  assert.equal(render(t, { v: 1 }), 'yes');
  assert.equal(render(t, { v: 0 }), 'no');
  assert.equal(render(t, { v: [] }), 'no');
  assert.equal(render(t, { v: [0] }), 'yes');
  assert.equal(render(t, {}), 'no');
  assert.equal(render('{{#if a}}A{{#if b}}B{{/if}}{{/if}}!', { a: true, b: false }), 'A!');
  assert.equal(render('{{#if a.b}}deep{{/if}}', { a: { b: 'x' } }), 'deep');
});
test('each with this, @index and outer lookup', () => {
  assert.equal(render('{{#each xs}}{{@index}}={{this}};{{/each}}', { xs: ['a', '<b>'] }), '0=a;1=&lt;b&gt;;');
  const data = { title: 'T', people: [{ name: 'Ann' }, { name: 'Bob', title: 'Dr' }] };
  assert.equal(render('{{#each people}}{{title}} {{name}}|{{/each}}', data), 'T Ann|Dr Bob|');
  assert.equal(render('[{{#each nope}}x{{/each}}][{{#each s}}x{{/each}}][{{#each e}}x{{/each}}]', { s: 'str', e: [] }), '[][][]');
});
test('nested each and if inside each', () => {
  const data = { groups: [{ name: 'g1', items: [1, 2] }, { name: 'g2', items: [] }], sep: ',' };
  const t = '{{#each groups}}{{name}}:{{#each items}}{{this}}{{sep}}{{/each}}{{#if items}}+{{else}}-{{/if}} {{/each}}';
  assert.equal(render(t, data), 'g1:1,2,+ g2:- ');
});
test('malformed templates throw SyntaxError', () => {
  for (const bad of ['{{#if x}}open', '{{/each}}', '{{#if a}}x{{/each}}', '{{#each a}}{{#if b}}{{/each}}{{/if}}', '{{#with a}}x{{/with}}', 'a{{else}}b', '{{#each xs}}a{{else}}b{{/each}}']) {
    assert.throws(() => render(bad, { a: 1, b: 1, x: 1, xs: [1] }), SyntaxError, bad);
  }
});
