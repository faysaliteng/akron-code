require('./helpers/seal-home');
// Perf budgets, 11 Dec 2026: memory after one chat turn was 1,105 MB against a 1,100 MB budget
// (main + renderer working set, `npm run perf:budgets`). What it was, and what keeps it down:
//   - renderer: Monaco (~19 MB of code with its inline language workers) and markmap were imported
//     by App.jsx, and Rollup's shared helpers made the entry import the whole Monaco chunk;
//   - renderer: every streamed token re-rendered the app and rebuilt the whole reply's HTML and DOM
//     (~150-200 MB of garbage by the end of a 3,000-character reply);
//   - main: doc-studio required pdf-lib, mammoth, xlsx, docx, pptxgenjs, jszip and katex at start-up;
//   - helpers: built-in REA (200-600 MB of child processes) started at launch and on every turn.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
const blocksMod = () => import(path.join(ROOT, 'src', 'utils', 'mdStreamBlocks.js'));

test('a streaming reply is cut only where Markdown cannot join the two sides', async () => {
  const { splitStreamBlocks } = await blocksMod();
  const a = splitStreamBlocks('First paragraph.\n\n## Heading\n\nSecond para');
  assert.deepStrictEqual(a.blocks, ['First paragraph.'], 'the cut before "Second para" waits for that line to finish');
  assert.strictEqual(a.tail, '## Heading\n\nSecond para');
  assert.deepStrictEqual(splitStreamBlocks('First paragraph.\n\n## Heading\n\nSecond para\n').blocks, ['First paragraph.', '## Heading']);
  // A loose list and an indented continuation stay in one piece.
  const b = splitStreamBlocks('Intro:\n\n- one\n\n- two\n\n  more of two\n\nAfter\n');
  assert.deepStrictEqual(b.blocks, ['Intro:\n\n- one\n\n- two\n\n  more of two']);
  assert.strictEqual(b.tail, 'After\n');
  const n = splitStreamBlocks('Steps\n\n1. a\n\n2) b\n\nDone\n');
  assert.deepStrictEqual(n.blocks, ['Steps\n\n1. a\n\n2) b']);
  // Blank lines inside a code fence (``` or ~~~) are not block ends.
  const c = splitStreamBlocks('```js\nconst a = 1;\n\nconst b = 2;\n```\n\nText\n');
  assert.deepStrictEqual(c.blocks, ['```js\nconst a = 1;\n\nconst b = 2;\n```']);
  const open = splitStreamBlocks('Before\n\n~~~\ncode\n\nstill code\n');
  assert.deepStrictEqual(open.blocks, ['Before']);
  assert.strictEqual(open.tail, '~~~\ncode\n\nstill code\n', 'an open fence stays in the tail');
  // Display math spanning a blank line, and raw HTML, are never cut.
  const m = splitStreamBlocks('$$\na = b\n\nc = d\n$$\n\nAfter\n');
  assert.deepStrictEqual(m.blocks, ['$$\na = b\n\nc = d\n$$']);
  const h = splitStreamBlocks('Lead\n\n<details>\n<summary>x</summary>\n\nbody\n\nmore\n');
  assert.deepStrictEqual(h.blocks, ['Lead']);
  assert.match(h.tail, /^<details>[\s\S]*more\n$/);
  // The line still arriving decides nothing ("2" may become "2. item").
  assert.deepStrictEqual(splitStreamBlocks('Para\n\n2').blocks, []);
  assert.deepStrictEqual(splitStreamBlocks('').blocks, []);
});

test('the cut never changes as more text arrives, and nothing is lost', async () => {
  const { splitStreamBlocks } = await blocksMod();
  const { replyText } = require('../scripts/perf/stream-mock');
  const full = replyText(4000);
  let prev = [];
  for (let i = 1; i <= full.length; i += 3) {
    const { blocks, tail } = splitStreamBlocks(full.slice(0, i));
    assert.deepStrictEqual(blocks.slice(0, prev.length), prev, `finished blocks stay finished (at ${i})`);
    prev = blocks;
    const joined = [...blocks, tail].join('\n\n').replace(/\n{3,}/g, '\n\n');
    assert.strictEqual(joined, full.slice(0, i).replace(/\n{3,}/g, '\n\n'));
  }
  assert.ok(prev.length >= 10, 'the perf reply is drawn in many blocks: ' + prev.length);
});

test('the chat draws the streaming reply in blocks and applies streamed text once per frame', () => {
  const wv = read('src', 'components', 'chat', 'WorkspaceViews.jsx');
  assert.match(wv, /if \(streaming && i === lastIdx\) return <StreamingMarkdown /);
  assert.match(wv, /<StreamingMarkdown text=\{live\.content\} \/>/);
  assert.doesNotMatch(wv, /renderMarkdown\(live\.content\)/);
  const sm = read('src', 'components', 'chat', 'StreamingMarkdown.jsx');
  assert.match(sm, /const MdChunk = memo\(/);
  assert.match(read('src', 'styles', 'app-1-base.css'), /\.md-chunk \{ display: contents; \}/);
  const ev = read('src', 'hooks', 'useAutobotEventStream.js');
  assert.match(ev, /case 'delta':\s*\n\s*if \(runRefKey\) queueText\(runRefKey, String\(evt\.text \|\| ''\), evt\.runId\);/);
  assert.match(ev, /if \(evt\.type !== 'delta' && pendingText\.size\) flushText\(\);/, 'any other event applies waiting text first');
  assert.match(ev, /requestAnimationFrame\(flushText\)/);
  assert.match(ev, /setTimeout\(flushText, 50\)/, 'a hidden window (no frames) still gets the text');
});

test('Monaco and the mind map are not in the start-up bundle', () => {
  for (const f of [['src', 'App.jsx'], ['src', 'components', 'chat', 'WorkspaceViews.jsx']]) {
    const src = read(...f);
    assert.doesNotMatch(src, /from '[./]*ide\/IdeWorkbench(\.jsx)?'/, f.join('/') + ' imports the IDE statically');
    assert.doesNotMatch(src, /from '[./]*ide\/MindMapView(\.jsx)?'/, f.join('/') + ' imports markmap statically');
    assert.doesNotMatch(src, /from 'monaco-editor'/);
  }
  const lazy = read('src', 'ide', 'lazyViews.jsx');
  assert.match(lazy, /lazy\(\(\) => import\('\.\/IdeWorkbench\.jsx'\)/);
  assert.match(lazy, /lazy\(\(\) => import\('\.\/MindMapView\.jsx'\)/);
  // Shared helpers get their own chunk, or the entry imports the whole Monaco chunk for one of them.
  assert.match(read('vite.config.mjs'), /vite\\\/preload-helper\|commonjsHelpers\|\\\/node_modules\\\/dompurify\\\/.*return 'vendor-runtime'/);
  const html = path.join(ROOT, 'dist', 'index.html');
  if (fs.existsSync(html)) {
    const page = fs.readFileSync(html, 'utf8');
    assert.doesNotMatch(page, /vendor-monaco|vendor-diagrams/, 'dist/index.html preloads Monaco or mermaid (run `npm run build` again)');
  }
});

test('doc-studio loads its document engines on first use, not with the main process', () => {
  const probe = "require('./electron/doc-studio'); const heavy = Object.keys(require.cache).filter((f) => /node_modules[\\\\/](pdf-lib|pdf-parse|mammoth|xlsx|docx|pptxgenjs|jszip|adm-zip|katex)[\\\\/]/.test(f)); console.log(JSON.stringify(heavy.length))";
  const r = spawnSync(process.execPath, ['-e', probe], { cwd: ROOT, env: process.env, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(JSON.parse(r.stdout.trim()), 0);
  const ds = require('../electron/doc-studio');
  assert.ok(ds.isDocumentPath('a.pdf') && !ds.isDocumentPath('a.txt'), 'the cheap helpers still work');
});

test('built-in REA is not started at launch or by turns that do not ask for it', () => {
  const main = read('electron', 'main.js');
  assert.doesNotMatch(main, /rea\.ensureConnected\(mcp/, 'no REA warm-up at launch');
  assert.match(main, /setTimeout\(\(\) => \{ try \{ rea\.resolveNodeRuntimeAsync\(\)/);
  assert.match(read('electron', 'ipc', 'ipc-features-2.js'), /autoConnectMcp\(dir, \{ budgetMs: 8000, wantRea: false \}\)/, 'the MCP status refresh does not start REA');
  assert.match(read('electron', 'mcp-autoconnect.js'), /const reaP = wantRea \? startRea\(feat\) : Promise\.resolve\(\);/);
  assert.ok(main.split('\n').length <= 1598);
});

test('the dev Dock icon is not kept at 1024 px; the perf probe always talks to its own mock', () => {
  assert.match(read('electron', 'main.js'), /dockImg\.getSize\(\)\.width > 512\) dockImg = dockImg\.resize\(\{ width: 512, height: 512/);
  const probe = read('electron', 'perf-probe.js');
  assert.match(probe, /reasoningLevel: 'auto', _updatedAt: Date\.now\(\) \}/, 'newer than the provider the first load saved');
  const p = require('../electron/perf-probe');
  assert.strictEqual(typeof p.memoryDetail, 'function');
});
