'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../electron/permissions');
const SE = require('../electron/skill-extractor');
const dec = (perms, tool, args, cwd) => P.decide(perms, tool, args, { cwd, mode: 'manual' }).decision;

function proj() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'perm19-')));
  fs.mkdirSync(path.join(base, 'src'));
  return base;
}

test('1: MCP allow does not cover camelCase / other path keys or loose path strings', () => {
  const cwd = proj();
  const perms = { allow: ['mcp__fs__move(src/**)'], ask: [], deny: [] };
  assert.equal(dec(perms, 'mcp__fs__move', { source: 'src/a', destination: 'src/b' }, cwd), 'allow');
  assert.equal(dec(perms, 'mcp__fs__move', { source: 'src/a', destinationPath: '/etc/x' }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__fs__move', { source: 'src/a', DestPath: '/etc/x' }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__fs__move', { path: 'src/a', outDir: '/etc' }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__fs__move', { path: 'src/a', note: '../../etc/x' }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__fs__move', { path: 'src/a', note: 'C:\\Windows\\x' }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__fs__move', { path: 'src/a', items: [{ targetPath: '/etc/x' }] }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__fs__move', { path: 'src/a', note: 'hello' }, cwd), 'allow');
});

test('1b: MCP deny matches camelCase path keys', () => {
  const cwd = proj();
  const perms = { allow: [], ask: [], deny: ['mcp__fs__write(/etc/**)'] };
  assert.equal(dec(perms, 'mcp__fs__write', { filePath: '/etc/passwd' }, cwd), 'deny');
  assert.equal(dec(perms, 'mcp__fs__write', { items: [{ outputPath: '/etc/passwd' }] }, cwd), 'deny');
});

test('2: file:// URLs are decoded properly', () => {
  const cwd = proj();
  const perms = { allow: ['mcp__fs__read(src/**)'], ask: [], deny: [] };
  const good = require('url').pathToFileURL(path.join(cwd, 'src', 'a b.txt')).href;
  assert.equal(dec(perms, 'mcp__fs__read', { uri: good }, cwd), 'allow');
  const enc = require('url').pathToFileURL(path.join(cwd, 'src', '..', 'secret')).href.replace('/src/..', '/src/%2e%2e');
  assert.equal(dec(perms, 'mcp__fs__read', { uri: enc }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__fs__read', { uri: 'file://otherhost/etc/x' }, cwd), 'ask');
  const d = { allow: [], ask: [], deny: ['mcp__fs__read(**/secret)'] };
  assert.equal(dec(d, 'mcp__fs__read', { uri: 'file://' + path.join(cwd, 'sec%72et') }, cwd), 'deny');
});

test('3: key-token scrub needs a left boundary', () => {
  const s = (t) => SE.scrubPii(t);
  for (const w of ['task-testing-utils', 'disk-antivirus-scan', 'risk-antipattern', 'gaps-liveness-check']) {
    assert.equal(s('see ' + w + ' now'), 'see ' + w + ' now');
  }
  const real = ['sk', 'ant', 'api03abcdefghij'].join('-');
  assert.ok(!s('key=' + real).includes('abcdefghij'));
  assert.ok(!s('"' + real + '"').includes('abcdefghij'));
  const gh = ['gh', 'p_'].join('') + 'abcdefghijklmnop';
  assert.ok(!s('token: ' + gh).includes('abcdefghij'));
});

test('4: "I am <Word>" is not a name intro', () => {
  const s = (t) => SE.scrubPii(t);
  assert.equal(s('I am Done. I am Sorry. I am Happy To help. Done is good.'), 'I am Done. I am Sorry. I am Happy To help. Done is good.');
  assert.ok(s('My name is Zorblat Quux. Zorblat wrote it.').includes('<name>'));
});
