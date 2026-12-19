'use strict';
require('./helpers/seal-home');

const test = require('node:test');
const assert = require('node:assert/strict');

const ast = require('../electron/ide/ast-chunker');
const idx = require('../electron/ide/codebase-index');

const depth = (masked) => {
  let d = 0;
  for (const c of masked) { if (c === '{') d++; else if (c === '}') d--; }
  return d;
};

test('mask: JS regex literal with quotes does not open a string', () => {
  const src = "const re = /['\"]/g;\nfunction a() {\n  return 1;\n}\n";
  assert.equal(depth(ast.maskCommentsAndStrings(src, 'javascript')), 0);
  const { symbols } = ast.parseFile(src, 'x.js');
  const a = symbols.find((s) => s.name === 'a');
  assert.ok(a);
  assert.equal(a.line, 2);
  assert.equal(a.endLine, 4);
  // division is not a regex
  const m = ast.maskCommentsAndStrings('const x = a / b; const y = "q" / 2; if (x) { y }', 'javascript');
  assert.ok(m.includes('a / b') && m.includes('{ y }'));
});

test('mask: unterminated quote (JSX apostrophe) stops at the newline', () => {
  const src = "const v = <p>don't {x}</p>;\nfunction b() {\n  return 2;\n}\n";
  const m = ast.maskCommentsAndStrings(src, 'javascript');
  assert.equal(depth(m), 0);
  assert.ok(ast.parseFile(src, 'x.jsx').symbols.some((s) => s.name === 'b' && s.endLine === 4));
  const m2 = ast.maskCommentsAndStrings("let s = 'oops\nfunction c() {\n}\n", 'typescript');
  assert.ok(m2.includes('function c() {'));
});

test('mask: Go escapes in double quotes, none in backticks', () => {
  const m = ast.maskCommentsAndStrings('x := "a\\"{"\ny := `a\\`\nfunc f() {\n}\n', 'go');
  assert.equal(depth(m), 0);
  assert.ok(!m.includes('{"'));
  assert.ok(m.includes('func f() {'));
  const lines = m.split('\n');
  assert.equal(lines[1].trim(), 'y :=');
});

test('mask: Rust lifetimes do not open a string, char literals still do', () => {
  const src = "fn longest<'a>(x: &'a str) -> &'a str {\n    let c = '{';\n    x\n}\n";
  const m = ast.maskCommentsAndStrings(src, 'rust');
  assert.equal(depth(m), 0);
  assert.ok(m.includes("<'a>"));
  const { symbols } = ast.parseFile(src, 'x.rs');
  const f = symbols.find((s) => s.name === 'longest');
  assert.ok(f);
  assert.equal(f.endLine, 4);
});

test('python: multi-line signature closing ): does not pop the symbol', () => {
  const src = [
    'class A:',
    '    def method(',
    '        self,',
    '        x,',
    '    ):',
    '        return x',
    '',
    'def top(',
    '    a,',
    '):',
    '    return a',
    '',
  ].join('\n');
  const { symbols } = ast.parseFile(src, 'x.py');
  const m = symbols.find((s) => s.name === 'method');
  const t = symbols.find((s) => s.name === 'top');
  assert.ok(m && t);
  assert.ok(m.endLine >= 6, `method endLine ${m.endLine}`);
  assert.ok(t.endLine >= 11, `top endLine ${t.endLine}`);
});

test('long chunks are split into several chunks, tail kept, no broken surrogate pairs', () => {
  const line = 'x'.repeat(4799) + '\u{1F600}'.repeat(3000) + 'END_MARKER';
  const { chunks } = ast.parseFile(`var a = "${line}";\n`, 'min.js');
  assert.ok(chunks.length > 1);
  const joined = chunks.map((c) => c.text).join('');
  assert.ok(joined.includes('END_MARKER'));
  for (const c of chunks) {
    assert.ok(c.text.length <= ast.MAX_CHUNK_CHARS);
    assert.ok(!/[\ud800-\udbff]$/.test(c.text) && !/^[\udc00-\udfff]/.test(c.text));
    assert.equal(c.startLine, 1);
    assert.equal(c.endLine, 1);
  }
  const multi = Array.from({ length: 400 }, (_, i) => `const v${i} = ${i}; // padding padding padding`).join('\n');
  const pieces = ast.splitChunkText(multi, 10, 409);
  assert.ok(pieces.length > 1);
  assert.equal(pieces[0].startLine, 10);
  assert.ok(pieces[1].startLine > pieces[0].startLine);
  assert.ok(pieces[pieces.length - 1].endLine <= 409);
  assert.equal(pieces.map((p) => p.text).join(''), multi);
});

test('isIgnored: anchored, glob, directory-only, ** and negation', () => {
  const rules = (txt) => txt.split('\n').map(idx.compileIgnoreLine).filter(Boolean);
  let r = rules('/data\ndocs/*.md\ntmp*\n**/gen\nbuild/*\n*.log\ncache/');
  const ig = (p, d) => idx.isIgnored(p, r, d);
  assert.ok(ig('data/a.js'));
  assert.ok(!ig('src/data/a.js'));
  assert.ok(ig('docs/readme.md'));
  assert.ok(!ig('docs/sub/readme.md'));
  assert.ok(ig('tmpfile.js') && ig('src/tmp1/x.js'));
  assert.ok(ig('a/b/gen/x.js') && ig('gen/x.js'));
  assert.ok(ig('build/out.js') && !ig('src/build/out.js'));
  assert.ok(ig('a/b.log'));
  assert.ok(ig('cache/x.js') && ig('cache', true));
  assert.ok(!ig('cache')); // file named cache: dir-only rule does not apply
  r = rules('*.js\n!keep.js\nvendor/\n!vendor/ok.js');
  assert.ok(ig('x.js') && !ig('keep.js') && !ig('src/keep.js'));
  assert.ok(ig('vendor/ok.js')); // cannot re-include inside an ignored directory
  r = rules('# c\n\n  \nfoo');
  assert.ok(ig('a/foo/b.js') && !ig('a/bar.js'));
});

test('dense pass: chunk_sha256 is indexed and the schema has it', async () => {
  const fs = require('node:fs');
  const src = fs.readFileSync(require.resolve('../electron/ide/codebase-index'), 'utf8');
  assert.match(src, /CREATE INDEX IF NOT EXISTS idx_chunks_sha ON chunks\(chunk_sha256\)/);
  assert.ok(!/pendingRows\.filter/.test(src));
});
