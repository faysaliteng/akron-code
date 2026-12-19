const test = require('node:test');
const assert = require('node:assert/strict');
const { parse } = require('./ini');

test('sections, types and arrays', () => {
  const text = 'app = demo\n[server]\nport = 80\ndebug = false\nhosts[] = a\nhosts[] = b\n[server.tls]\ncert = "/etc/x ; y"\n';
  assert.deepEqual(parse(text), { app: 'demo', server: { port: 80, debug: false, hosts: ['a', 'b'], tls: { cert: '/etc/x ; y' } } });
});

test('comments', () => {
  assert.deepEqual(parse('# c\r\nk = v ; note\r\nurl = http://h/#x\r\n'), { k: 'v', url: 'http://h/#x' });
});

test('errors carry the line number', () => {
  assert.throws(() => parse('a = 1\nbad line'), /line 2/);
  assert.throws(() => parse('k = "open'), SyntaxError);
});
