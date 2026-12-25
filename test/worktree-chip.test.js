require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Item 46k: the chat's branch chip in the composer (switch worktree, new worktree, Merge into main).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
const chip = read('src', 'components', 'chat', 'WorktreeChip.jsx');
const bar = read('src', 'components', 'chat', 'InputBarView.jsx');

// The two pure helpers, run as plain functions (the file itself needs the bundler for its icons).
function helper(name) {
  const start = chip.indexOf(`export function ${name}(`);
  assert.ok(start >= 0, name + ' exists');
  let depth = 0; let i = chip.indexOf('{', start);
  for (; i < chip.length; i += 1) { if (chip[i] === '{') depth += 1; else if (chip[i] === '}') { depth -= 1; if (!depth) break; } }
  const body = chip.slice(start, i + 1).replace('export function', 'function');
  const norm = "const norm = (p) => String(p || '').replace(/\\\\/g, '/').replace(/\\/+$/, '');";
  return new Function(`${norm}\n${body}\nreturn ${name};`)();
}

test('the chip finds the worktree a chat folder is in (the deepest match)', () => {
  const currentWorktree = helper('currentWorktree');
  const wts = [{ path: '/r/app', branch: 'main', main: true }, { path: '/r/app-feature', branch: 'feature' }, { path: '/r/app/sub-wt', branch: 'sub' }];
  assert.equal(currentWorktree(wts, '/r/app').branch, 'main');
  assert.equal(currentWorktree(wts, '/r/app/src/x').branch, 'main');
  assert.equal(currentWorktree(wts, '/r/app-feature/').branch, 'feature', 'not fooled by a shared prefix');
  assert.equal(currentWorktree(wts, '/r/app/sub-wt/lib').branch, 'sub');
  assert.equal(currentWorktree(wts, '/elsewhere'), null);
  assert.equal(currentWorktree(wts, ''), null);
});

test('the Merge row says what a merge would do, or why it cannot', () => {
  const mergeSummary = helper('mergeSummary');
  assert.equal(mergeSummary(null), 'Checking…');
  assert.equal(mergeSummary({ ok: true, branch: 'feature', into: 'main', ahead: 2, behind: 0, blockers: [] }), '2 commits from feature into main');
  assert.match(mergeSummary({ ok: true, branch: 'f', into: 'main', ahead: 1, behind: 3, blockers: [] }), /^1 commit from f into main \(main is 3 ahead/);
  assert.match(mergeSummary({ ok: true, branch: 'f', into: 'main', ahead: 0, upToDate: true, blockers: [] }), /Nothing to merge/);
  assert.equal(mergeSummary({ ok: true, blockers: ['2 files in this worktree are not committed.'] }), '2 files in this worktree are not committed.');
  assert.equal(mergeSummary({ ok: false, error: 'This chat works in the main checkout, so there is nothing to merge back.' }), 'This chat works in the main checkout, so there is nothing to merge back.');
});

test('the chip sits in the composer folder row and switches the chat folder like Change does', () => {
  assert.match(bar, /import \{ WorktreeChip \} from '\.\/WorktreeChip\.jsx'/);
  assert.match(bar, /<WorktreeChip cwd=\{cwd\} streaming=\{!!streaming\} onSwitch=\{\(d\) => \{ if \(!d\) return; setCwd\(d, convId \|\| undefined\); const id = convId;[^}]*setWorkspace\(id, d\)/);
});

test('merging asks first, never pushes, and the merge row is off until a merge is possible', () => {
  assert.match(chip, /api\.worktreeMerge\(cur\.path\)/);
  assert.match(chip, /setConfirm\(true\)/);
  assert.match(chip, /disabled=\{!preview \|\| !preview\.ok \|\| !preview\.canMerge\}/);
  assert.doesNotMatch(chip, /worktreePush|gitPush/);
  assert.match(chip, /Nothing is pushed/);
});

test('the merge icon is in the open-licensed icon set', () => {
  const map = JSON.parse(read('src', 'icons.json'));
  assert.equal(map.GitMerge, 'git-merge');
  assert.match(read('src', 'assets', 'icons-svg', 'git-merge.svg'), /lucide-static .* ISC/);
});

test('the chip reads the worktrees again after a turn and on window focus (a folder can become a repo later)', () => {
  // Hand round 1 on 1.7.56: the chat folder became a git repo after the chat opened and the chip stayed hidden.
  assert.match(chip, /export function WorktreeChip\(\{ cwd, onSwitch, streaming = false \}\)/);
  assert.match(chip, /useEffect\(\(\) => \{ if \(!streaming\) load\(\); \}, \[load, streaming\]\)/, 'reloads when a turn ends');
  assert.match(chip, /window\.addEventListener\('focus', onFocus\)/, 'reloads on window focus');
  assert.match(chip, /window\.removeEventListener\('focus', onFocus\)/, 'and cleans up');
  assert.match(bar, /<WorktreeChip cwd=\{cwd\} streaming=\{!!streaming\}/, 'the input bar passes the turn state');
});
