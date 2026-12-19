'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../electron/permissions');
const dec = (perms, tool, args, cwd) => P.decide(perms, tool, args, { cwd, mode: 'manual' }).decision;

function proj() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'perm20-')));
  fs.mkdirSync(path.join(base, 'designs'));
  return base;
}

test('1: path keys anchor at word boundaries, not bare suffixes', () => {
  const cwd = proj();
  const perms = { allow: ['mcp__figma__get_frame(designs/**)'], ask: [], deny: [] };
  assert.equal(dec(perms, 'mcp__figma__get_frame', { layout: 'grid', file: 'designs/a.fig' }, cwd), 'allow');
  assert.equal(dec(perms, 'mcp__figma__get_frame', { checkout: 'main', about: 'x', payout: 'y', file: 'designs/a.fig' }, cwd), 'allow');
  assert.equal(dec(perms, 'mcp__figma__get_frame', { file: 'designs/a.fig', imageUrl: 'https://x/y.png', baseUrl: 'https://x' }, cwd), 'allow');
  assert.equal(dec(perms, 'mcp__figma__get_frame', { file: 'designs/a.fig', imagePath: '/etc/x' }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__figma__get_frame', { file: 'designs/a.fig', out_dir: '/etc' }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__figma__get_frame', { file: 'designs/a.fig', 'dest-file': '/etc/x' }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__figma__get_frame', { file: 'designs/a.fig', uri: 'file:///etc/passwd' }, cwd), 'ask');
  // a bare word under a directory key is still a path
  assert.equal(dec(perms, 'mcp__figma__get_frame', { file: 'designs/a.fig', dir: 'src' }, cwd), 'ask');
  // a bare word under a file key is still checked for allow (round 21: `to:'id_rsa'` must not ride along)
  assert.equal(dec(perms, 'mcp__figma__get_frame', { file: 'designs/a.fig', target: 'grid' }, cwd), 'ask');
});

test('1b: deny on a url key is not resolved as a cwd path', () => {
  const cwd = proj();
  const perms = { allow: [], ask: [], deny: ['mcp__x__get(https:/**)'] };
  assert.notEqual(dec(perms, 'mcp__x__get', { url: 'https://x', file: 'a.txt' }, cwd), 'deny');
});

test('2: deny/ask see relative values under unrecognised keys', () => {
  const cwd = proj();
  const deny = { allow: [], ask: [], deny: ['mcp__x__run(secrets/**)', 'mcp__x__run(.env)'] };
  assert.equal(dec(deny, 'mcp__x__run', { mode: 'fast', file: 'a.txt', blob: 'secrets/key.pem' }, cwd), 'deny');
  assert.equal(dec(deny, 'mcp__x__run', { mode: 'fast', file: 'a.txt', blob: '.env' }, cwd), 'deny');
  assert.equal(dec(deny, 'mcp__x__run', { mode: 'fast', file: 'a.txt', list: ['secrets/key.pem'] }, cwd), 'deny');
  assert.equal(dec(deny, 'mcp__x__run', { mode: 'fast', file: 'a.txt', opts: { thing: 'secrets/key.pem' } }, cwd), 'deny');
  assert.notEqual(dec(deny, 'mcp__x__run', { mode: 'fast', blob: 'hello', file: 'a.txt' }, cwd), 'deny');
  const ask = { allow: [], ask: ['mcp__x__run(secrets/**)'], deny: [] };
  assert.equal(dec(ask, 'mcp__x__run', { mode: 'fast', file: 'a.txt', blob: 'secrets/key.pem' }, cwd), 'ask');
});

test('2b: allow stays fail-closed for loose path strings', () => {
  const cwd = proj();
  const perms = { allow: ['mcp__x__run(designs/**)'], ask: [], deny: [] };
  assert.equal(dec(perms, 'mcp__x__run', { file: 'designs/a', note: '../../etc/x' }, cwd), 'ask');
  assert.equal(dec(perms, 'mcp__x__run', { file: 'designs/a', note: 'hello' }, cwd), 'allow');
});
