'use strict';
require('./helpers/seal-home');
require('./helpers/private-home');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const P = require('../electron/permissions');

function fixture() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'perm18-')));
  const proj = path.join(base, 'proj');
  const outside = path.join(base, 'outside');
  fs.mkdirSync(path.join(proj, 'src'), { recursive: true });
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, path.join(proj, 'src', 'link'));
  fs.symlinkSync(outside, path.join(proj, 'out'));
  return { base, proj, outside };
}
const dec = (perms, tool, args, cwd, mode = 'manual') => P.decide(perms, tool, args, { cwd, mode }).decision;

test('1: allow Edit(src/**) does not cover a symlink leading outside; deny/ask still match the lexical form', () => {
  const { proj, base } = fixture();
  try {
    const perms = { allow: ['Edit(src/**)', 'Write(src/**)'], ask: [], deny: [] };
    assert.equal(dec(perms, 'Write', { file_path: 'src/link/authorized_keys' }, proj), 'ask');
    assert.equal(dec(perms, 'Edit', { file_path: path.join(proj, 'src/link/x') }, proj), 'ask');
    assert.equal(dec(perms, 'Write', { file_path: 'src/new.js' }, proj), 'allow');
    assert.equal(dec(perms, 'Write', { file_path: 'src/../src/ok.js' }, proj), 'allow');
    const denyPerms = { allow: [], ask: [], deny: ['Write(src/link/**)'] };
    assert.equal(dec(denyPerms, 'Write', { file_path: 'src/link/x' }, proj), 'deny');
    assert.equal(P.ruleMatches('Edit(src/**)', 'Edit', { file_path: 'src/link/x' }, proj), true);
    assert.equal(P.ruleMatches('Edit(src/**)', 'Edit', { file_path: 'src/link/x' }, proj, { allow: true }), false);
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('2: auto/explicit custom rules do not grant through a symlink; ask rules still do', () => {
  const { proj, base } = fixture();
  try {
    const mk = (mode) => ({ allow: [], ask: [], deny: [], customRules: [{ pattern: 'Write(src/**)', mode }] });
    assert.notEqual(P.decide(mk('auto'), 'Write', { file_path: 'src/link/k' }, { cwd: proj, mode: 'manual' }).customMode, 'auto');
    assert.equal(P.decide(mk('auto'), 'Write', { file_path: 'src/a.js' }, { cwd: proj, mode: 'manual' }).customMode, 'auto');
    assert.equal(P.decide(mk('ask'), 'Write', { file_path: 'src/link/k' }, { cwd: proj, mode: 'auto' }).decision, 'ask');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});

test('3: redirect through a project symlink to outside is not "inside the project"', () => {
  const { proj, base } = fixture();
  const prevTmp = process.env.TMPDIR;
  const otherTmp = fs.mkdtempSync(path.join(os.homedir(), 'perm18-tmp-')); // the temp root must not contain the link target
  process.env.TMPDIR = otherTmp;
  try {
    const perms = { allow: ['Bash(git status:*)'], ask: [], deny: [] };
    assert.equal(dec(perms, 'Bash', { command: 'git status > out/x' }, proj, 'auto'), 'ask');
    assert.equal(dec(perms, 'Bash', { command: 'git status > plain.txt' }, proj, 'auto'), 'allow');
  } finally { if (prevTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmp; fs.rmSync(otherTmp, { recursive: true, force: true }); fs.rmSync(base, { recursive: true, force: true }); }
});

test('4: MCP rule with a specifier matches the call path argument', () => {
  const { proj, base } = fixture();
  try {
    const tool = 'mcp__fs__write_file';
    assert.equal(P.ruleMatches(`${tool}(src/**)`, tool, { path: 'src/a.js' }, proj, { allow: true }), true);
    assert.equal(P.ruleMatches(`${tool}(src/**)`, tool, { path: '/etc/passwd' }, proj, { allow: true }), false);
    assert.equal(P.ruleMatches(`${tool}(src/**)`, tool, { path: 'src/link/k' }, proj, { allow: true }), false);
    assert.equal(P.ruleMatches(`${tool}(src/**)`, tool, { content: 'x' }, proj, { allow: true }), false);
    // deny/ask: no path argument -> fail safe (matches)
    assert.equal(P.ruleMatches(`${tool}(src/**)`, tool, { content: 'x' }, proj), true);
    assert.equal(P.ruleMatches(`${tool}(secret/**)`, tool, { path: 'src/a.js' }, proj), false);
    assert.equal(P.ruleMatches(`${tool}(secret/**)`, tool, { path: 'secret/k' }, proj), true);
    assert.equal(P.ruleMatches(`mcp__fs__*(src/**)`, tool, { path: '/etc/passwd' }, proj, { allow: true }), false);
    assert.equal(P.ruleMatches(`mcp__fs(src/**)`, tool, { path: 'src/a' }, proj, { allow: true }), true);
    assert.equal(P.ruleMatches(tool, tool, { path: '/etc/passwd' }, proj, { allow: true }), true);
    // every path-like arg must be in scope for an allow
    assert.equal(P.ruleMatches(`mcp__fs__move(src/**)`, 'mcp__fs__move', { source: 'src/a', destination: '/etc/x' }, proj, { allow: true }), false);
    const perms = { allow: [`${tool}(src/**)`], ask: [], deny: [] };
    assert.equal(dec(perms, 'mcp__fs__write_file', { path: '/etc/hosts' }, proj, 'manual'), 'ask');
    assert.equal(dec(perms, 'mcp__fs__write_file', { path: 'src/ok' }, proj, 'manual'), 'allow');
  } finally { fs.rmSync(base, { recursive: true, force: true }); }
});
