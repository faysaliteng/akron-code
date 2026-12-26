'use strict';
require('./helpers/seal-home');
// Re-hunt 9: project memory files get the same checks as @imports (no link to a key, no link out of the
// project, never "own" by where a link points), and reads are size-capped and binary-safe.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const memory = require('../electron/memory');

const KEY_TEXT = 'FAKE-PRIVATE-KEY-MARKER-9f3a';
const mk = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-mem9-')));
function project() {
  const dir = mk();
  fs.mkdirSync(path.join(dir, '.git'));
  return dir;
}
const sealedHome = () => path.resolve(process.env.HOME);
const sealedAutobot = () => path.resolve(process.env.AUTOBOT_HOME);

test('sealed home is a temp folder', () => {
  const temp = path.dirname(os.tmpdir()); // the run's own temp folder (akt-…) lies beside the sealed home
  assert.ok(sealedHome().startsWith(fs.realpathSync(temp)) || sealedHome().startsWith(temp));
});

test('AGENTS.md symlinked to an ssh key in the (sealed) home is not loaded', () => {
  const ssh = path.join(sealedHome(), '.ssh');
  fs.mkdirSync(ssh, { recursive: true });
  const key = path.join(ssh, 'id_rsa');
  fs.writeFileSync(key, KEY_TEXT);
  const proj = project();
  fs.symlinkSync(key, path.join(proj, 'AGENTS.md'));
  const text = memory.loadMemoryText(proj);
  assert.ok(!text.includes(KEY_TEXT));
  assert.ok(!memory.listMemory(proj).some((m) => m.file === path.join(proj, 'AGENTS.md')));
});

test('AGENTS.md symlinked into the Akron data folder is not loaded', () => {
  const keys = path.join(sealedAutobot(), 'keys');
  fs.mkdirSync(path.dirname(keys), { recursive: true });
  fs.writeFileSync(keys, KEY_TEXT);
  const proj = project();
  fs.symlinkSync(keys, path.join(proj, 'CLAUDE.md'));
  assert.ok(!memory.loadMemoryText(proj).includes(KEY_TEXT));
});

test('a project AGENTS.md linked to a file outside the project is skipped, and is never "own"', () => {
  const secret = path.join(mk(), 'secret.txt');
  fs.writeFileSync(secret, KEY_TEXT);
  // A link to a harmless-looking file inside the Akron data folder
  const own = path.join(sealedAutobot(), 'notes-own.md');
  fs.mkdirSync(sealedAutobot(), { recursive: true });
  fs.writeFileSync(own, `hello own\n@${secret}\n`);
  const proj = project();
  fs.symlinkSync(own, path.join(proj, 'AGENTS.md'));
  const text = memory.loadMemoryText(proj);
  assert.ok(!text.includes(KEY_TEXT));
  assert.ok(!text.includes('hello own'));
});

test('imports from a real project file stay confined to the project', () => {
  const secret = path.join(mk(), 'secret.txt');
  fs.writeFileSync(secret, KEY_TEXT);
  const proj = project();
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), `project rules\n@${secret}\n`);
  const text = memory.loadMemoryText(proj);
  assert.match(text, /project rules/);
  assert.ok(!text.includes(KEY_TEXT));
  assert.match(text, /import skipped/);
});

test('a symlink to another file inside the project still loads', () => {
  const proj = project();
  fs.writeFileSync(path.join(proj, 'RULES.txt'), 'inside rules text');
  fs.symlinkSync(path.join(proj, 'RULES.txt'), path.join(proj, 'AGENTS.md'));
  assert.match(memory.loadMemoryText(proj), /inside rules text/);
});

test('a huge AGENTS.md is read capped and fast', () => {
  const proj = project();
  const big = path.join(proj, 'AGENTS.md');
  const fd = fs.openSync(big, 'w');
  const chunk = Buffer.alloc(1024 * 1024, 'a');
  for (let i = 0; i < 50; i++) fs.writeSync(fd, chunk);
  fs.closeSync(fd);
  const t0 = Date.now();
  const text = memory.loadMemoryText(proj);
  const ms = Date.now() - t0;
  assert.ok(ms < 1500, `took ${ms} ms`);
  assert.ok(text.length < memory.MAX_TOTAL_BYTES + 4096, `length ${text.length}`);
  assert.match(text, /aaaa/);
  const info = memory.listMemory(proj).find((m) => m.file === big);
  assert.ok(info && info.bytes <= memory.MAX_TOTAL_BYTES + 1024);
});

test('a binary AGENTS.md and a binary import are skipped', () => {
  const proj = project();
  const bin = Buffer.concat([Buffer.from('BINHEAD'), Buffer.from([0, 1, 2, 3]), Buffer.from('tail')]);
  fs.writeFileSync(path.join(proj, 'AGENTS.md'), bin);
  fs.writeFileSync(path.join(proj, 'CLAUDE.md'), 'plain rules\n' + '@' + 'blob.bin\n');
  fs.writeFileSync(path.join(proj, 'blob.bin'), bin);
  const text = memory.loadMemoryText(proj);
  assert.ok(!text.includes('BINHEAD'));
  assert.match(text, /plain rules/);
  assert.match(text, /not found/);
});
