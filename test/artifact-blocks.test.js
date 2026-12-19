'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Hand test 3 Dec 00:00 (installed 1.7.40): the Artifacts page showed the one-line `open "…"` command
// instead of the stopwatch.html the agent wrote. Pure helpers; no real files.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');

let mod;
test.before(async () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'utils', 'artifactBlocks.js'), 'utf8');
  const code = require('esbuild').transformSync(src, { loader: 'js', format: 'cjs' }).code;
  const m = { exports: {} };
  new Function('module', 'exports', 'require', code)(m, m.exports, require);
  mod = m.exports;
});

test('a short shell command or a two-line note is not an artifact; real code is', () => {
  const { isArtifactBlock } = mod;
  assert.strictEqual(isArtifactBlock({ lang: 'text', code: 'open "/Users/me/Akron Bot/ola/stopwatch.html"\n' }), false, 'the 00:00 case');
  assert.strictEqual(isArtifactBlock({ lang: 'bash', code: 'npm test\nnpm run build\n' }), false);
  assert.strictEqual(isArtifactBlock({ lang: 'sh', code: 'a\nb\nc\n' }), true, 'a real script stays');
  assert.strictEqual(isArtifactBlock({ lang: 'js', code: 'console.log(1)' }), true, 'code in a language stays even when short');
  assert.strictEqual(isArtifactBlock({ lang: 'html', code: '<p>hi</p>' }), true);
  assert.strictEqual(isArtifactBlock({ lang: 'text', code: '   \n' }), false);
});

test('pages, SVGs and Markdown the agent wrote become artifacts, newest last; scratch files and failures do not', () => {
  const { fileArtifactPaths } = mod;
  const tools = [
    { name: 'Write', args: { file_path: '/Users/me/Akron Bot/ola/stopwatch.html' } },
    { name: 'Write', args: { file_path: '/Users/me/p/app.js' } },
    { name: 'Write', args: { file_path: '/private/tmp/claude-501/x/scratchpad/sw.js' } },
    { name: 'Write', args: { file_path: '/Users/me/p/logo.svg' }, isError: true },
    { name: 'Edit', args: { file_path: '/Users/me/p/README.md' } },
    { name: 'Edit', args: { path: '/Users/me/Akron Bot/ola/stopwatch.html' } },
    { name: 'Bash', args: { command: 'cat x.html' } },
  ];
  assert.deepStrictEqual(fileArtifactPaths(tools), [
    { path: '/Users/me/p/README.md', lang: 'markdown', label: 'README.md' },
    { path: '/Users/me/Akron Bot/ola/stopwatch.html', lang: 'html', label: 'stopwatch.html' },
  ]);
  assert.strictEqual(fileArtifactPaths(Array.from({ length: 12 }, (_, i) => ({ name: 'Write', args: { file_path: `/p/${i}.html` } }))).length, 8);
});

test('the list: written files first, then opened artifacts, then real code blocks (no duplicate of a file)', () => {
  const { artifactList } = mod;
  const page = '<!doctype html><title>Stopwatch</title>';
  const list = artifactList({
    files: [{ path: '/p/stopwatch.html', lang: 'html', label: 'stopwatch.html', code: page }],
    explicit: [{ name: 'Plan', language: 'markdown', content: '# Plan' }],
    blocks: [{ lang: 'text', code: 'open "/p/stopwatch.html"' }, { lang: 'html', code: page }, { lang: 'py', code: 'print(1)' }],
  });
  assert.deepStrictEqual(list.map((b) => b.label || b.lang), ['stopwatch.html', 'Plan', 'py']);
  assert.strictEqual(list[0].path, '/p/stopwatch.html');
});

test('wired: App reads the files from disk and the page offers Open in IDE', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'App.jsx'), 'utf8');
  assert.match(app, /return artifactList\(\{ files: artifactFiles, explicit: artifactsExplicit, blocks \}\);/);
  assert.match(app, /window\.autobot\.ideReadFile\(\{ path: f\.path, maxBytes: 512 \* 1024 \}\)/);
  assert.match(app, /\}, \[artifactPathKey, Boolean\(liveForActive\)\]\);/, 'read again when a turn ends');
  const view = fs.readFileSync(path.join(__dirname, '..', 'src', 'components', 'chat', 'WorkspaceViews.jsx'), 'utf8');
  assert.match(view, /block\.path && onOpenInIde && <button data-testid="artifact-open-ide"/);
});
