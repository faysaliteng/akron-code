'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
{ const why = require('./helpers/private-part').core(); if (why) { require('node:test').test('best-of-n (needs the protected core)', { skip: why }, () => {}); return; } } // item 79b: the public copy has no core
// Plan item 29 (study 02 §9.10): best-of-N with a judge from another vendor; the user applies
// the winner or any other candidate; the others' worktrees go, their branches stay.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'bon-home-'));
process.env.AUTOBOT_HOME = home;
const bon = require('../electron/best-of-n');
const realSwarm = require('../electron/swarm');
test.after(() => fs.rmSync(home, { recursive: true, force: true }));

const roster = [
  { model: 'claude-opus-5-5', baseURL: 'x' },
  { model: 'claude-sonnet-5-5', baseURL: 'x' },
  { model: 'gpt-5.6', baseURL: 'y' },
  { model: 'gemini-3-pro', baseURL: 'z' },
  { model: 'deepseek-v4', baseURL: 'w' },
];

test('candidates: one per vendor, the lead first; named models win; one model gives two attempts', () => {
  assert.deepEqual(bon.pickCandidates(roster, { lead: { model: 'gpt-5.6' } }).map((r) => r.model), ['gpt-5.6', 'claude-opus-5-5', 'gemini-3-pro']);
  assert.deepEqual(bon.pickCandidates(roster, { n: 2, models: ['gemini-3-pro', 'claude-sonnet-5-5'] }).map((r) => r.model), ['gemini-3-pro', 'claude-sonnet-5-5']);
  assert.deepEqual(bon.pickCandidates([roster[0]], {}).map((r) => r.model), ['claude-opus-5-5', 'claude-opus-5-5']);
  assert.equal(bon.pickCandidates(roster, { n: 9 }).length, 4, 'at most four (item 40)');
  assert.deepEqual(bon.pickCandidates(roster, { n: 4, lead: { model: 'gpt-5.6' } }).map((r) => r.model), ['gpt-5.6', 'claude-opus-5-5', 'gemini-3-pro', 'deepseek-v4'], 'four vendors');
});

test('judge: a vendor none of the candidates use, else a model none of them is', () => {
  const c = bon.pickCandidates(roster, { lead: { model: 'gpt-5.6' } });
  const j = bon.pickJudge(roster, c);
  assert.equal(j.row.model, 'deepseek-v4');
  assert.equal(j.differentVendor, true);
  const j2 = bon.pickJudge(roster.slice(0, 2), [roster[0]]);
  assert.deepEqual([j2.row.model, j2.differentVendor], ['claude-sonnet-5-5', false]);
});

test('item 40: the judge prefers a full model to a light one, and the summary names the model that answered', async () => {
  const rows = [
    { model: 'claude-opus-5-5', baseURL: 'x' },
    { model: 'gemini-4-neon-high', baseURL: 'z' },
    { model: 'cursor-gpt-5.3-codex-low', baseURL: 'y' },
    { model: 'gpt-5.6', baseURL: 'y' },
  ];
  const c = bon.pickCandidates(rows, { n: 2, models: ['claude-opus-5-5', 'gemini-4-neon-high'] });
  assert.equal(bon.pickJudge(rows, c).row.model, 'gpt-5.6', 'not the low-effort variant');
  const text = bon.summary({ goal: 'g', candidates: [{ id: 'c1', model: 'm1', status: 'done', branch: 'b' }], judge: 'deepseek-flash', judgePlanned: 'deepseek-reasoner', judgeDifferentVendor: true, verdict: { winner: 'c1', reasoning: 'ok' } });
  assert.match(text, /Judge \(deepseek-flash, in place of deepseek-reasoner, another vendor\): c1/);
});

test('item 40: a judge whose fallback lands on a candidate\'s vendor is not used; the next independent judge decides', async () => {
  const { root, g } = repo();
  const baseHead = g('rev-parse', 'HEAD').trim();
  const wts = [];
  const judgeCalls = [];
  try {
    const stub = {
      ...realSwarm,
      buildRoster: () => roster,
      swarm: async (goal, opts) => {
        if (opts.tasks[0].id === 'judge') {
          judgeCalls.push({ model: opts.tasks[0].model, avoid: opts.tasks[0].avoidFamilies });
          // First judge: its fallback answers as one of the candidates' models.
          if (judgeCalls.length === 1) return { results: [{ id: 'judge', status: 'done', model: 'claude-opus-5-5', result: '{"winner":"c2","reasoning":"mine is best","ranking":["c2","c1"]}' }] };
          return { results: [{ id: 'judge', status: 'done', model: opts.tasks[0].model, result: '{"winner":"c1","reasoning":"c1 is cleaner","ranking":["c1","c2"]}' }] };
        }
        const results = [];
        for (const t of opts.tasks) {
          const branch = `swmj-${t.id}`;
          const dir = path.join(os.tmpdir(), `akron-bonj-${t.id}-${Date.now().toString(36)}`);
          wts.push(dir);
          g('worktree', 'add', '-q', '-b', branch, dir, baseHead);
          fs.writeFileSync(path.join(dir, `${t.id}.js`), '1\n');
          execFileSync('git', ['add', '.'], { cwd: dir });
          execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', t.id], { cwd: dir });
          results.push({ id: t.id, model: t.model, status: 'done', result: 'done', worktree: { path: dir, branch, gitRoot: root, baseHead } });
        }
        return { results };
      },
    };
    const notices = [];
    const out = await bon.runBestOfN('x', { cwd: root, provider: { model: 'gpt-5.6' }, emit: (e) => notices.push(e) }, { n: 2, swarmModule: stub });
    assert.equal(judgeCalls.length, 2);
    assert.ok(judgeCalls[0].avoid.length >= 2, 'the judge task names the candidates\' vendors to avoid');
    assert.notEqual(judgeCalls[1].model, judgeCalls[0].model);
    assert.equal(out.record.verdict.winner, 'c1');
    assert.equal(out.record.judge, judgeCalls[1].model);
    assert.ok(notices.some((e) => e.type === 'notice' && /is one of the candidates' vendors: its verdict is not used/.test(e.text)));
  } finally {
    for (const d of wts) fs.rmSync(d, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('verdict: JSON with a known id; a stray id is rejected; a loose mention still counts', () => {
  assert.equal(bon.parseVerdict('{"winner":"c2","reasoning":"tests pass","ranking":["c2","c1"]}', ['c1', 'c2']).winner, 'c2');
  assert.equal(bon.parseVerdict('{"winner":"c9"}', ['c1', 'c2']), null);
  assert.equal(bon.parseVerdict('I prefer c1 because it is smaller.', ['c1', 'c2']).loose, true);
  const p = bon.judgePrompt('Add a /health route', [{ id: 'c1', model: 'm1', status: 'done', branch: 'b1', stat: ' 1 file changed', diff: '+ok' }]);
  assert.match(p, /Reply with ONLY this JSON/);
  assert.match(p, /### Candidate c1 — m1 — done/);
  assert.match(p, /change nothing/);
});

function repo() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bon-repo-'));
  const g = (...a) => execFileSync('git', a, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  g('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(root, 'app.js'), 'module.exports = 1;\n');
  g('add', '.'); g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'init');
  return { root, g };
}

test('a full run: candidates in worktrees, the judge picks, nothing lands until apply; apply brings one in and keeps the others\' branches', async () => {
  const { root, g } = repo();
  const wts = [];
  try {
    const calls = [];
    const rosterCalls = [];
    const baseHead = g('rev-parse', 'HEAD').trim();
    const stub = {
      ...realSwarm,
      buildRoster: (o) => { rosterCalls.push(o.frontierOnly); return roster; },
      swarm: async (goal, opts) => {
        calls.push(opts);
        if (opts.tasks[0].id === 'judge') {
          assert.deepEqual(opts.tasks[0].tools, ['read'], 'the judge only reads');
          assert.equal(opts.tasks[0].model, 'gemini-3-pro', 'the first vendor neither candidate uses');
          return { results: [{ id: 'judge', status: 'done', result: '{"winner":"c2","reasoning":"c2 adds the route and its test.","ranking":["c2","c1"]}' }] };
        }
        assert.equal(opts.autoMergeWorktrees, false, 'candidates are never merged automatically');
        assert.equal(opts.isolatedWorkers, true);
        assert.ok(opts.tasks.every((t) => t.isolation === 'worktree'));
        const results = [];
        for (const t of opts.tasks) {
          const branch = `swm-${t.id}`;
          const dir = path.join(os.tmpdir(), `akron-bon-${t.id}-${Date.now().toString(36)}`);
          wts.push(dir);
          g('worktree', 'add', '-q', '-b', branch, dir, baseHead);
          fs.writeFileSync(path.join(dir, `${t.id}.js`), `// by ${t.model}\n`);
          execFileSync('git', ['add', '.'], { cwd: dir });
          execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', t.id], { cwd: dir });
          results.push({ id: t.id, model: t.model, status: 'done', result: 'done\nREPORT\nFiles: x\nChecks: ok\nBlockers: none', report: { files: `${t.id}.js`, checks: 'ok', blockers: 'none' }, worktree: { path: dir, branch, gitRoot: root, baseHead } });
        }
        return { results };
      },
    };
    const notices = [];
    const out = await bon.runBestOfN('Add a /health route', { cwd: root, provider: { model: 'gpt-5.6' }, emit: (e) => notices.push(e) }, { n: 2, swarmModule: stub });
    assert.equal(out.ok, true);
    assert.equal(calls.length, 2);
    assert.deepEqual(rosterCalls, [true], 'candidates come from the frontier roster the swarm uses');
    assert.deepEqual(calls[0].tasks.map((t) => t.model), ['gpt-5.6', 'claude-opus-5-5']);
    assert.equal(out.record.verdict.winner, 'c2');
    assert.match(out.text, /c2: claude-opus-5-5 · done · branch swm-c2 · 1 file changed, 1 insertion\(\+\) ← judge's pick/);
    assert.match(out.text, /Judge \(gemini-3-pro, another vendor\): c2 — c2 adds the route/);
    assert.ok(!fs.existsSync(path.join(root, 'c1.js')) && !fs.existsSync(path.join(root, 'c2.js')), 'nothing in the folder yet');
    assert.ok(notices.some((e) => e.type === 'swarm' && e.phase === 'best-of-n' && e.winner === 'c2'));

    const ap = await bon.runBestOfN('apply', { cwd: root, emit: () => {} }, { apply: 'winner', swarmModule: stub });
    assert.equal(ap.ok, true, ap.text);
    assert.match(ap.text, /Applied candidate c2 \(claude-opus-5-5\): 1 file changed in the folder, not committed \(c2\.js\)/);
    assert.ok(fs.existsSync(path.join(root, 'c2.js')) && !fs.existsSync(path.join(root, 'c1.js')));
    assert.match(g('status', '--porcelain'), /c2\.js/, 'uncommitted, like any team run');
    assert.equal(g('rev-parse', 'HEAD').trim(), baseHead, 'no commit added');
    assert.ok(!fs.existsSync(wts[0]), "the other candidate's worktree is removed");
    assert.match(g('branch', '--list', 'swm-c1'), /swm-c1/, '…and its branch is kept');
    assert.match(ap.text, /their work stays on branches \(c1 on swm-c1\)/);
    const again = await bon.runBestOfN('apply', { cwd: root }, { apply: 'c1', swarmModule: stub });
    assert.match(again.text, /already applied/);
  } finally {
    for (const d of wts) fs.rmSync(d, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('item 40: the project\'s own test command is found from its files', () => {
  const mk = (files) => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bon-check-'));
    for (const [n, c] of Object.entries(files)) fs.writeFileSync(path.join(d, n), c);
    return d;
  };
  const dirs = [];
  try {
    const npm = mk({ 'package.json': JSON.stringify({ scripts: { test: 'node test.js' } }) }); dirs.push(npm);
    assert.equal(bon.projectCheck(npm).label, 'npm test');
    const none = mk({ 'package.json': JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }) }); dirs.push(none);
    assert.equal(bon.projectCheck(none), null, 'npm init\'s placeholder is not a test');
    const go = mk({ 'go.mod': 'module x\n' }); dirs.push(go);
    assert.equal(bon.projectCheck(go).label, 'go test ./...');
    const mkf = mk({ Makefile: 'build:\n\ttrue\ntest:\n\ttrue\n' }); dirs.push(mkf);
    assert.equal(bon.projectCheck(mkf).label, 'make test');
    const py = mk({ 'test_add.py': 'import unittest\n' }); dirs.push(py);
    assert.match(bon.projectCheck(py).label, /^(pytest -q|python -m unittest discover)$/);
    const bare = mk({ 'app.js': '1' }); dirs.push(bare);
    assert.equal(bon.projectCheck(bare), null);
  } finally { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); }
});

test('item 40: Akron runs the tests in each candidate\'s worktree; the judge and the summary see the results', async () => {
  const { root, g } = repo();
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'x', version: '1.0.0', scripts: { test: 'node test.js' } }));
  fs.writeFileSync(path.join(root, 'sum.js'), 'module.exports = (a, b) => 0;\n');
  fs.writeFileSync(path.join(root, 'test.js'), "const s = require('./sum'); if (s(2, 3) !== 5) { console.error('sum(2, 3) should be 5, got ' + s(2, 3)); process.exit(1); } console.log('ok');\n");
  g('add', '.'); g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '-m', 'tests');
  const baseHead = g('rev-parse', 'HEAD').trim();
  const wts = [];
  let judgePromptText = '';
  try {
    const stub = {
      ...realSwarm,
      buildRoster: () => roster,
      swarm: async (goal, opts) => {
        if (opts.tasks[0].id === 'judge') {
          judgePromptText = opts.tasks[0].prompt;
          return { results: [{ id: 'judge', status: 'done', result: '{"winner":"c2","reasoning":"Only c2 passes the tests.","ranking":["c2","c1"]}' }] };
        }
        const results = [];
        for (const t of opts.tasks) {
          const branch = `swm40-${t.id}`;
          const dir = path.join(os.tmpdir(), `akron-bon40-${t.id}-${Date.now().toString(36)}`);
          wts.push(dir);
          g('worktree', 'add', '-q', '-b', branch, dir, baseHead);
          // c1 gets it wrong, c2 right.
          fs.writeFileSync(path.join(dir, 'sum.js'), t.id === 'c1' ? 'module.exports = (a, b) => a - b;\n' : 'module.exports = (a, b) => a + b;\n');
          execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qam', t.id], { cwd: dir });
          results.push({ id: t.id, model: t.model, status: 'done', result: 'done', report: { files: 'sum.js', checks: 'npm test passed', blockers: 'none' }, worktree: { path: dir, branch, gitRoot: root, baseHead } });
        }
        return { results };
      },
    };
    const notices = [];
    const out = await bon.runBestOfN('Fix sum()', { cwd: root, provider: { model: 'gpt-5.6' }, emit: (e) => notices.push(e) }, { n: 2, swarmModule: stub });
    assert.equal(out.ok, true, out.text);
    const [c1, c2] = out.record.candidates;
    assert.equal(c1.check.ok, false);
    assert.equal(c1.check.code, 1);
    assert.match(c1.check.tail, /sum\(2, 3\) should be 5, got -1/);
    assert.equal(c2.check.ok, true);
    assert.match(judgePromptText, /### Candidate c1[\s\S]*Akron ran the project's tests in this worktree — npm test: failed \(exit 1\)/);
    assert.match(judgePromptText, /### Candidate c2[\s\S]*Akron ran the project's tests in this worktree — npm test: passed/);
    assert.match(judgePromptText, /The test results Akron measured in each worktree count most/);
    assert.match(out.text, /c1: gpt-5\.6 · done · branch swm40-c1 · .* · npm test: failed \(exit 1\)/);
    assert.match(out.text, /c2: claude-opus-5-5 · done · branch swm40-c2 · .* · npm test: passed ← judge's pick/);
    assert.match(out.text, /\(or c1, c2\)/);
    assert.ok(notices.some((e) => e.type === 'notice' && /Running `npm test` in each candidate's worktree/.test(e.text)));
  } finally {
    for (const d of wts) fs.rmSync(d, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('refuses without git (candidates would share one folder) and in plan mode; the Swarm tool offers the preset', async () => {
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), 'bon-plain-'));
  try {
    const r = await bon.runBestOfN('x', { cwd: plain }, { swarmModule: { ...realSwarm, swarm: async () => { throw new Error('must not run'); } } });
    assert.match(r.text, /needs a git repository/);
  } finally { fs.rmSync(plain, { recursive: true, force: true }); }
  assert.ok(require('../electron/swarm-presets').PRESETS.includes('best-of-n'));
  const tools = fs.readFileSync(path.join(__dirname, '..', 'electron', 'tools.js'), 'utf8');
  assert.match(tools, /enum: \['security-audit', 'autoresearch', 'best-of-n'\]/);
  assert.match(tools, /n: args\.n, models: Array\.isArray\(args\.models\) \? args\.models : undefined, apply: args\.apply/);
});

test('/best-of-n works with every model: the chat command, the run payload, main and the host-started Swarm call', () => {
  const read = (...p) => fs.readFileSync(path.join(__dirname, '..', ...p), 'utf8');
  const slash = read('src', 'hooks', 'slashCommands.jsx');
  assert.match(slash, /case 'best-of-n':\n\s+case 'bestofn': \{/);
  assert.match(slash, /send\(`\/best-of-n apply \$\{ap\[1\]\}`, undefined, undefined, \{ bestOfN: \{ apply: ap\[1\] \} \}\)/);
  assert.match(slash, /send\(task, undefined, undefined, \{ own: !holdsAppText\(task\), bestOfN: \{ goal: task, \.\.\.\(nm \? \{ n: Number\(nm\[1\]\) \} : \{\}\) \} \}\)/);
  assert.match(read('src', 'App.jsx'), /\.\.\.\(\(opts && opts\.bestOfN\) \|\| bestOfNFromText\(text\) \? \{ bestOfN: \(opts && opts\.bestOfN\) \|\| bestOfNFromText\(text\) \} : \{\}\)/);
  assert.match(read('electron', 'main.js'), /swarm: swarm === true \|\| Boolean\(payload && payload\.bestOfN\), bestOfN: \(payload && payload\.bestOfN\) \|\| null/);
  const loop = read('electron', 'agent-loop.js');
  assert.match(loop, /const hostBestOfN = !hostSwarmGoal && depth === 0 && opts\.bestOfN/);
  // A best-of-N request is never turned into an ordinary team (item 40 hand test: a request that
  // named the Swarm was planned as a team job and ran a normal team).
  assert.match(loop, /if \(opts\.swarm === true && depth === 0 && !trivialTurn && allAllowedDefs\.has\('Swarm'\) && !opts\.bestOfN/);
  assert.match(loop, /JSON\.stringify\(hostBestOfN \|\| \{ goal: hostSwarmGoal \}\)/);
  assert.match(loop, /\.replace\(\/\^SWARM PRESET \[\\w-\]\+ COMPLETE\\s\*\/, ''\)/);
  assert.match(read('electron', 'commands.js'), /\{ name: 'best-of-n', description: /);
});
