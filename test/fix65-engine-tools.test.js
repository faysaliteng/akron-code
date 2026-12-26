'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Version 1.8.65: Akron's sub-agents reach the kept Claude Code process, a tsconfig with comments is not a syntax
// error, and Read shows UTF-16 text files.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'fix65-tools-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('the kept Claude Code process is started with Akron\'s sub-agents', () => {
  const cli = require('../electron/cli-runner');
  const spec = cli.warmSpecForKind('claude', '/x/claude', { model: 'claude-opus-5-5' }, { cwd: '/p', permissions: 'auto', mcpConfigFile: '/tmp/m.json' });
  const i = spec.args.indexOf('--agents');
  assert.ok(i > 0, spec.args.join(' '));
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(spec.args[i + 1], 'utf8'))), ['code-reviewer', 'verifier']);
});

test('JSON with comments is fine where its tools read it so; package.json stays strict', (t) => {
  const { quickSyntaxDiagnostic } = require('../electron/tools/fs-helpers');
  const { collectPostEditDiagnostics } = require('../electron/ide/edit-guard');
  const dir = tmp(t);
  const check = (rel, text) => {
    const fp = path.join(dir, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, text);
    const both = [quickSyntaxDiagnostic(fp), collectPostEditDiagnostics(fp, dir)];
    assert.equal(!both[0], !both[1], `both checks agree on ${rel}`);
    return both.join('');
  };
  const vite = '{\n  "compilerOptions": {\n    /* Bundler mode */\n    "module": "ESNext", // "x"\n    "paths": { "@/*": ["./src/*"] },\n  },\n}\n';
  assert.equal(check('tsconfig.app.json', vite), '');
  assert.equal(check('tsconfig.json', '{ "files": [], }'), '');
  assert.equal(check('.vscode/settings.json', '{ "editor.tabSize": 2, }'), '');
  assert.equal(check('.devcontainer/devcontainer.json', '// the image\n{ "image": "x", }'), '');
  assert.equal(check('data/rules.json', '{\n  // why\n  "a": "http://x/*y*/"\n}'), '', 'a file that really has comments');
  assert.equal(check('bom.json', '\ufeff{"a":1}'), '', 'a byte-order mark is no error');
  assert.match(check('package.json', '{"name":"a",}'), /JSON syntax/);
  assert.match(check('sub/package.json', '{\n // no\n "name":"a"}'), /JSON syntax/);
  assert.match(check('data/list.json', '{"url":"http://x",}'), /JSON syntax/, 'a stray comma, and // only inside a string');
  assert.match(check('tsconfig.node.json', '{ "files": [ }'), /JSON syntax/, 'broken is broken');
});

test('the completion check passes a project whose tsconfig has comments', async (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'tsconfig.app.json'), '{\n  /* Bundler mode */\n  "compilerOptions": { "strict": true, },\n}\n');
  fs.writeFileSync(path.join(dir, 'data.json'), '{"a":1}\n');
  const res = await require('../electron/ide/edit-guard').runShadowCheck(dir, { timeoutMs: 20000 });
  assert.equal(res.ok, true, JSON.stringify(res).slice(0, 600));
});

test('Read shows UTF-16 text (a log written with PowerShell\'s >) and still refuses binary files', async (t) => {
  const { executeTool, runTool } = require('../electron/tools');
  const exec = runTool || executeTool;
  const dir = tmp(t);
  const text = 'ok 1 - Müller\r\nnot ok 2 - Größe\r\n';
  const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, 'utf16le')]);
  const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from(text, 'utf16le').swap16()]);
  fs.writeFileSync(path.join(dir, 'log.txt'), le);
  fs.writeFileSync(path.join(dir, 'be.sql'), be);
  fs.writeFileSync(path.join(dir, 'big.log'), Buffer.concat([le, Buffer.from('line\r\n'.repeat(1800000), 'utf16le')]));
  fs.writeFileSync(path.join(dir, 'a.bin'), Buffer.from([1, 2, 0, 0, 3]));
  fs.writeFileSync(path.join(dir, 'plain.txt'), 'Größe\n');
  const read = async (p) => { const r = await exec('Read', { path: p, file_path: p }, { cwd: dir }); return String((r && r.content) || r); };
  const want = '     1\tok 1 - Müller\n     2\tnot ok 2 - Größe';
  assert.equal(await read('log.txt'), want);
  assert.equal(await read('be.sql'), want);
  assert.ok((await read('big.log')).startsWith(want), 'over 20 MB: the first part');
  assert.equal(await read('plain.txt'), '     1\tGröße');
  assert.match(await read('a.bin'), /^Binary file: .* not shown\. Use Bash \(e\.g\. /);
  const edited = await exec('Edit', { path: 'log.txt', file_path: 'log.txt', old_string: 'Müller', new_string: 'Meier' }, { cwd: dir });
  assert.match(String((edited && edited.content) || edited), /is not UTF-8 text \(for example UTF-16/);
  assert.ok(fs.readFileSync(path.join(dir, 'log.txt')).equals(le), 'the file is untouched');
});
