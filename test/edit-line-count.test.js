'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 96 (hand test 4 Dec 21:11, Accept edits): Claude Code's Edit added one line to README.md
// (old_string "does not refuse 0 people.\n", new_string "does not refuse 0 people.\nAccept edits probe.\n").
// git showed "1 insertion(+)", but the row and "1 file changed" read "+3 −2", and Review showed the kept line
// removed and added again with an empty line on each side. Only the lines that differ count now, as git counts them.
const test = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const esbuild = require('esbuild');

const out = esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src', 'components', 'LiveProgress.jsx')],
  bundle: true, write: false, format: 'cjs', platform: 'node', target: 'node20', jsx: 'transform',
  external: ['react'], loader: { '.js': 'jsx' }, logLevel: 'silent',
});
const mod = { exports: {} };
new Function('module', 'exports', 'require', out.outputFiles[0].text)(mod, mod.exports, require);
const { toolDelta, countLines, summarizeChangedFiles } = mod.exports;

const PROBE = { name: 'Edit', status: 'done', args: { file_path: '/p/tip-calc/README.md', old_string: 'does not refuse 0 people.\n', new_string: 'does not refuse 0 people.\nAccept edits probe.\n' } };

test('an edit that adds one line counts +1 −0, as git does', () => {
  assert.deepStrictEqual(toolDelta(PROBE), { added: 1, removed: 0 });
  const s = summarizeChangedFiles([PROBE]);
  assert.strictEqual(s.files.length, 1);
  assert.strictEqual(s.files[0].added, 1);
  assert.strictEqual(s.files[0].removed, 0);
});

test('only changed lines count: a changed line is +1 −1, kept lines count nothing, a final newline is not a line', () => {
  const ed = (o, n) => toolDelta({ name: 'Edit', status: 'done', args: { file_path: '/p/a.js', old_string: o, new_string: n } });
  assert.deepStrictEqual(ed('x = 1', 'x = 2'), { added: 1, removed: 1 });
  assert.deepStrictEqual(ed('a\nb\nc\n', 'a\nB\nc\n'), { added: 1, removed: 1 });
  assert.deepStrictEqual(ed('a\nb\nc', 'a\nc'), { added: 0, removed: 1 });
  assert.deepStrictEqual(ed('a\nc', 'a\nb1\nb2\nc'), { added: 2, removed: 0 });
  assert.deepStrictEqual(ed('one\ntwo\nthree\n', 'zero\none\nthree\nfour\n'), { added: 2, removed: 1 });
  assert.deepStrictEqual(ed('', 'new\n'), { added: 1, removed: 0 });
  const multi = toolDelta({ name: 'MultiEdit', status: 'done', args: { file_path: '/p/a.js', edits: [{ old_string: 'a\n', new_string: 'a\nb\n' }, { old_string: 'y', new_string: 'z' }] } });
  assert.deepStrictEqual(multi, { added: 2, removed: 1 });
  assert.strictEqual(countLines('a\nb\n'), 2);
  assert.strictEqual(countLines('a\nb'), 2);
  assert.strictEqual(countLines(''), 0);
  assert.deepStrictEqual(toolDelta({ name: 'Write', status: 'done', args: { file_path: '/p/n.txt', content: 'hello\n' } }), { added: 1, removed: 0 });
});

test('Review shows kept lines as context, not removed and added again; a real diff is not replaced by the guess', async () => {
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const [f] = rh.fallbackDiffsFromTools([PROBE]);
  assert.strictEqual(f.added, 1);
  assert.strictEqual(f.removed, 0);
  assert.deepStrictEqual(f.lines.map((l) => [l.type, l.text]), [['ctx', 'does not refuse 0 people.'], ['add', 'Accept edits probe.']]);
  const real = [{ path: '/p/tip-calc/README.md', relPath: 'tip-calc/README.md', added: 1, removed: 0, lines: [
    { type: 'ctx', text: '# Tip calculator' }, { type: 'ctx', text: 'Small demo project. `split()` does not round to cents yet and does not refuse 0 people.' }, { type: 'add', text: 'Accept edits probe.' }] }];
  const longGuess = [{ path: '/p/tip-calc/README.md', relPath: 'tip-calc/README.md', added: 3, removed: 2, lines: [1, 2, 3, 4, 5].map((i) => ({ type: 'add', text: String(i) })) }];
  const merged = rh.mergeDiffFiles(real, longGuess);
  assert.strictEqual(merged.length, 1);
  assert.strictEqual(merged[0].added, 1, 'the real diff stays');
  assert.strictEqual(merged[0].lines.length, 3);
  const filled = rh.mergeDiffFiles([{ path: '/p/x.js', relPath: 'p/x.js', status: 'M' }], [{ path: '/p/x.js', relPath: 'p/x.js', added: 1, removed: 0, lines: [{ type: 'add', text: 'z' }] }]);
  assert.strictEqual(filled[0].lines.length, 1, 'a file listed without lines still gets the tools\' lines');
});

test('F1: a new file counts its lines as git does; an empty new file has none (Review, checkpoints)', () => {
  // Hand test 4 Dec 21:24: Review showed the empty accept-edits-probe.txt (0 bytes) as "+1 −0" with one empty "+" line.
  const { computeLineDiff } = require('../electron/checkpoints');
  assert.deepStrictEqual([computeLineDiff('', 'hello\n').added, computeLineDiff('', 'hello\n').removed], [1, 0]);
  assert.strictEqual(computeLineDiff('', '').lines.length, 0);
  const mod = computeLineDiff('a\nb\nc\n', 'a\nB\nc\n');
  assert.deepStrictEqual([mod.added, mod.removed], [1, 1]);
  assert.deepStrictEqual(mod.lines.map((l) => l.type), ['ctx', 'del', 'add', 'ctx']);
  const fs = require('node:fs');
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const git = require('../electron/git');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-96-'));
  try {
    const g = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    g('init', '-q');
    g('config', 'user.email', 'test@example.com');
    g('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(tmp, 'README.md'), '# Tip\n');
    g('add', '.');
    g('commit', '-q', '-m', 'init');
    fs.writeFileSync(path.join(tmp, 'probe.txt'), '');
    fs.writeFileSync(path.join(tmp, 'two.txt'), 'one\ntwo\n');
    const diffs = git.gitDiffFiles(tmp);
    const probe = diffs.find((d) => d.relPath === 'probe.txt');
    const two = diffs.find((d) => d.relPath === 'two.txt');
    assert.ok(!probe || (probe.added === 0 && probe.lines.length === 0), 'an empty new file adds no lines');
    assert.strictEqual(two.added, 2);
    assert.deepStrictEqual(two.lines.map((l) => l.text), ['one', 'two']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('a Write over an existing file reads as its real change, from Claude Code\'s own patch', () => {
  const cli = require('../electron/cli-runner');
  // Claude Code's tool_use_result for a Write that replaced one line of a three-line file.
  const update = { type: 'update', filePath: '/p/notes.txt', content: 'a\nB\nc\n', structuredPatch: [{ oldStart: 1, oldLines: 3, newStart: 1, newLines: 3, lines: [' a', '-b', '+B', ' c'] }] };
  assert.deepStrictEqual(cli.patchLineCounts(update), { added: 1, removed: 1, total: 4 });
  assert.deepStrictEqual(cli.patchHunks(update), [{ oldStart: 1, newStart: 1, lines: [' a', '-b', '+B', ' c'] }]);
  assert.strictEqual(cli.patchLineCounts({ type: 'create', filePath: '/p/n.txt', content: 'x\n', structuredPatch: [] }), null, 'a new file: its content is counted');
  assert.deepStrictEqual(cli.patchLineCounts({ type: 'update', structuredPatch: [] }), { added: 0, removed: 0, total: 0 }, 'written the same: nothing changed');
  const long = { type: 'update', structuredPatch: [{ oldStart: 1, newStart: 1, lines: Array.from({ length: 500 }, (_, i) => '+' + i) }] };
  assert.strictEqual(cli.patchHunks(long), null, 'a long patch is left out; its counts still go');
  assert.strictEqual(cli.patchLineCounts(long).added, 500);
  assert.strictEqual(cli.patchLineCounts(null), null);
  assert.strictEqual(cli.patchLineCounts({ agentType: 'general-purpose' }), null);
  // The row uses the patch's counts when the tool result brought them.
  const w = { name: 'Write', status: 'done', args: { file_path: '/p/notes.txt', content: 'a\nB\nc\n' }, lines: { added: 1, removed: 1 } };
  assert.deepStrictEqual(toolDelta(w), { added: 1, removed: 1 });
  assert.deepStrictEqual(toolDelta({ ...w, status: 'error' }), { added: 0, removed: 0 }, 'a declined write still counts nothing');
  const s = summarizeChangedFiles([w]);
  assert.strictEqual(s.files[0].added, 1);
  assert.strictEqual(s.files[0].removed, 1);
});

test('the parser puts the patch counts on the Write\'s tool result', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'electron', 'cli-runner.js'), 'utf8');
  assert.match(src, /const pc = results\.length === 1 \? patchLineCounts\(ev\.tool_use_result\) : null;/);
  assert.match(src, /const patch = pc \? patchHunks\(ev\.tool_use_result\) : null;/);
  assert.match(src, /\.\.\.\(lines && !block\.is_error \? \{ lines \} : null\), \.\.\.\(patch && !block\.is_error \? \{ patch \} : null\)/);
  const stream = require('node:fs').readFileSync(path.join(__dirname, '..', 'src', 'hooks', 'useAutobotEventStream.js'), 'utf8');
  assert.match(stream, /\.\.\.\(evt\.lines \? \{ lines: evt\.lines \} : null\), \.\.\.\(evt\.patch \? \{ patch: evt\.patch \} : null\)/);
});

test('F2: Review and the summary show a file written twice as its last content, and draw the CLI\'s real hunks', async () => {
  // Hand test 4 Dec 21:35: notes.txt made by Write (alpha, beta, gamma) and written again (alpha, BETA, gamma) read
  // "+6 −0" on All Changes with both writes stacked; git: a new file of 3 lines. The row read +1 −1 (right).
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const made = { name: 'Write', status: 'done', args: { file_path: '/p/notes.txt', content: 'alpha\nbeta\ngamma\n' } };
  const again = { name: 'Write', status: 'done', args: { file_path: '/p/notes.txt', content: 'alpha\nBETA\ngamma\n' }, lines: { added: 1, removed: 1 }, patch: [{ oldStart: 1, newStart: 1, lines: [' alpha', '-beta', '+BETA', ' gamma'] }] };
  const [f] = rh.fallbackDiffsFromTools([made, again]);
  assert.strictEqual(f.status, 'added');
  assert.deepStrictEqual([f.added, f.removed], [3, 0]);
  assert.deepStrictEqual(f.lines.map((l) => [l.type, l.text]), [['add', 'alpha'], ['add', 'BETA'], ['add', 'gamma']]);
  assert.strictEqual(f.content, undefined, 'no file text kept on the result');
  // An Edit of a file made in the same calls is applied to it.
  const edited = rh.fallbackDiffsFromTools([made, { name: 'Edit', status: 'done', args: { file_path: '/p/notes.txt', old_string: 'gamma', new_string: 'gamma\ndelta' } }])[0];
  assert.deepStrictEqual(edited.lines.map((l) => l.text), ['alpha', 'beta', 'gamma', 'delta']);
  assert.deepStrictEqual([edited.added, edited.removed], [4, 0]);
  // A Write over a file that was already there: the CLI's hunks, with their own line numbers.
  const [u] = rh.fallbackDiffsFromTools([{ ...again, args: { ...again.args, file_path: '/p/old.txt' } }]);
  assert.strictEqual(u.status, 'modified');
  assert.deepStrictEqual([u.added, u.removed], [1, 1]);
  assert.deepStrictEqual(u.lines.map((l) => [l.type, l.text, l.oldLine, l.newLine]), [['ctx', 'alpha', 1, 1], ['del', 'beta', 2, null], ['add', 'BETA', null, 2], ['ctx', 'gamma', 3, 3]]);
  // A declined write is not drawn.
  assert.strictEqual(rh.fallbackDiffsFromTools([{ ...made, status: 'error' }]).length, 0);
  // The turn's "files changed" bar: written twice in one turn is +3, not +4 −1.
  const s = summarizeChangedFiles([made, again]);
  assert.deepStrictEqual([s.files[0].added, s.files[0].removed], [3, 0]);
  const s2 = summarizeChangedFiles([{ ...again, args: { ...again.args, file_path: '/p/old.txt' } }]);
  assert.strictEqual(s2.files[0].status, 'modified');
  assert.deepStrictEqual([s2.totalAdded, s2.totalRemoved], [1, 1]);
});

test('F2: on All Changes the real diffs come before the tools\' guess', () => {
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'src', 'components', 'CodeReviewPane.jsx'), 'utf8');
  assert.match(src, /scope === 'all' \? mergeDiffFiles\(mergeDiffFiles\(cpDiffs, gitDiffs\), dropGitUnchanged\(toolDiffs, gitRes && gitRes\.repo\)\)/);
});

test('F3: a file git calls unchanged is not shown from the tools\' guess (an edit and its undo cancel out)', async () => {
  const rh = await import(pathToFileURL(path.join(__dirname, '..', 'src', 'review-helpers.mjs')).href);
  const add = { name: 'Edit', status: 'done', args: { file_path: '/r/tip/README.md', old_string: 'people.\n', new_string: 'people.\nAccept edits probe.\n' }, lines: { added: 1, removed: 0 } };
  const undo = { name: 'Edit', status: 'done', args: { file_path: '/r/tip/README.md', old_string: 'people.\nAccept edits probe.\n', new_string: 'people.\n' }, lines: { added: 0, removed: 1 } };
  const note = { name: 'Write', status: 'done', args: { file_path: '/r/tip/notes.txt', content: 'a\n' } };
  const outside = { name: 'Write', status: 'done', args: { file_path: '/elsewhere/x.txt', content: 'x\n' } };
  const guess = rh.fallbackDiffsFromTools([add, undo, note, outside]);
  assert.deepStrictEqual(guess.map((f) => f.path).sort(), ['/elsewhere/x.txt', '/r/tip/README.md', '/r/tip/notes.txt']);
  const kept = rh.dropGitUnchanged(guess, { root: '/r/tip', changed: ['/r/tip/notes.txt'] });
  assert.deepStrictEqual(kept.map((f) => f.path).sort(), ['/elsewhere/x.txt', '/r/tip/notes.txt'], 'README dropped; a file outside the repository kept');
  assert.strictEqual(rh.dropGitUnchanged(guess, null).length, 3, 'no repository: the guess stays');
  // git's own list: the README edit and its undo leave nothing; an untracked file is listed.
  const fs = require('node:fs');
  const os = require('node:os');
  const { execFileSync } = require('node:child_process');
  const git = require('../electron/git');
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'akron-96f3-')));
  try {
    const g = (...args) => execFileSync('git', args, { cwd: tmp, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    g('init', '-q');
    g('config', 'user.email', 'test@example.com');
    g('config', 'user.name', 'Test');
    fs.writeFileSync(path.join(tmp, 'README.md'), '# Tip\npeople.\n');
    g('add', '.');
    g('commit', '-q', '-m', 'init');
    fs.writeFileSync(path.join(tmp, 'README.md'), '# Tip\npeople.\nAccept edits probe.\n');
    fs.writeFileSync(path.join(tmp, 'README.md'), '# Tip\npeople.\n');
    fs.writeFileSync(path.join(tmp, 'notes.txt'), 'a\n');
    const repo = git.gitChangedPaths(tmp);
    assert.strictEqual(repo.root, tmp);
    assert.deepStrictEqual(repo.changed, [path.join(tmp, 'notes.txt')]);
    assert.strictEqual(git.gitChangedPaths(os.tmpdir()), null, 'not a repository');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const ipc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc', 'ipc-features.js'), 'utf8');
  // Item 70: the handler runs the same pair off the main thread (git.reviewDiffs).
  assert.match(ipc, /await require\('\.\.\/git'\)\.reviewDiffs\(cwd \|\| workspace\.ROOT\)/);
  const gitSrc = fs.readFileSync(path.join(__dirname, '..', 'electron', 'git.js'), 'utf8');
  assert.match(gitSrc, /return repo \? \{ files, repo \} : files;/);
});
