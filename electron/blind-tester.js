'use strict';
// Blind tester (Gemini audit, claim 13): the second-opinion reviewer used to
// read the diff and run nothing, so it could only agree or disagree with the
// code's own story. A blind tester never sees the diff. It gets the goal the
// change was meant to meet and a throwaway, runnable copy of the project, and
// tries to prove the goal is NOT met by running things: the tests, the app,
// requests against it, edge cases. Every failure comes with the command that
// shows it. It fixes nothing, and it cannot touch the real project.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { gitRun, prepareLane, releasePort } = require('./lanes');

const SKIP = new Set(['.git', 'node_modules', '.venv', 'venv', 'dist', 'build', '.next', 'coverage', '.autobot']);

/** `rel` joined under `root`, or '' when it would land outside it (an absolute path, `..`). */
function sandboxPath(root, rel) {
  const r = String(rel || '');
  if (!r || path.isAbsolute(r) || r.includes('\0')) return '';
  const dst = path.resolve(root, r);
  const back = path.relative(path.resolve(root), dst);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return '';
  return dst;
}
/** True when `p` (an existing folder), with symlinks resolved, is `root` or inside it. */
function insideReal(root, p) {
  try {
    const R = fs.realpathSync(root);
    const P = fs.realpathSync(p);
    const back = path.relative(R, P);
    return back === '' || (!back.startsWith('..') && !path.isAbsolute(back));
  } catch (_) { return false; }
}

/**
 * A runnable copy of the project as it is now, uncommitted changes included.
 * Git projects get a detached worktree plus the changed and new files; other
 * folders are copied (without dependency folders, which are linked).
 */
async function makeSandbox(cwd) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-blind-'));
  const dir = path.join(base, 'project');
  let gitRoot = '';
  try { gitRoot = String(await gitRun(['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', timeout: 15000 })).trim(); } catch (_) {}
  if (gitRoot) {
    await gitRun(['worktree', 'add', '--detach', dir, 'HEAD'], { cwd: gitRoot, encoding: 'utf8' });
    const raw = String(await gitRun(['status', '--porcelain', '-z', '--untracked-files=all'], { cwd: gitRoot, encoding: 'utf8' }));
    const parts = raw.split('\0').filter(Boolean);
    const changed = [];
    for (let i = 0; i < parts.length; i++) {
      const xy = parts[i].slice(0, 2);
      let rel = parts[i].slice(3);
      if (xy[0] === 'R' || xy[0] === 'C') {
        i += 1; // renames carry the old path next
        const old = xy[0] === 'R' ? sandboxPath(dir, parts[i]) : '';
        if (old && !fs.existsSync(path.join(gitRoot, parts[i]))) { try { if (insideReal(dir, path.dirname(old))) fs.rmSync(old, { force: true }); } catch (_) {} }
      }
      const src = path.join(gitRoot, rel);
      // Hunt 58: every write stays inside the sandbox. A `..` path, or a directory that is a symlink in HEAD
      // (checked out as a link in the worktree), would otherwise copy or delete a file outside it.
      const dst = sandboxPath(dir, rel);
      if (!dst) continue;
      if (xy.includes('D')) { try { if (insideReal(dir, path.dirname(dst))) fs.rmSync(dst, { force: true }); } catch (_) {} continue; }
      changed.push({ rel, tracked: xy !== '??' });
      try {
        if (fs.statSync(src).isFile()) {
          fs.mkdirSync(path.dirname(dst), { recursive: true });
          if (!insideReal(dir, path.dirname(dst))) continue;
          try { if (fs.lstatSync(dst).isSymbolicLink()) fs.unlinkSync(dst); } catch (_) {}
          fs.copyFileSync(src, dst);
        }
      } catch (_) {}
    }
    const lane = await prepareLane({ gitRoot, wtDir: dir, index: require('./lanes').nextLaneId(), runHooks: require('./git').runWorktreeHooks });
    const sub = path.relative(gitRoot, cwd);
    const workDir = sub && !sub.startsWith('..') ? path.join(dir, sub) : dir;
    return {
      dir: workDir, root: dir, gitRoot, changed, lane, kind: 'worktree',
      cleanup: async () => {
        await require('./lanes').releaseLane(lane);
        try { await gitRun(['worktree', 'remove', '--force', dir], { cwd: gitRoot }); } catch (_) {}
        try { await gitRun(['worktree', 'prune'], { cwd: gitRoot }); } catch (_) {}
        try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {}
      },
    };
  }
  let files = 0;
  fs.cpSync(cwd, dir, {
    recursive: true,
    filter: (src) => {
      const name = path.basename(src);
      if (src !== cwd && SKIP.has(name)) return false;
      files += 1;
      return files < 20000;
    },
  });
  for (const dep of ['node_modules', '.venv', 'venv']) {
    const src = path.join(cwd, dep);
    if (fs.existsSync(src)) { try { fs.symlinkSync(src, path.join(dir, dep), process.platform === 'win32' ? 'junction' : 'dir'); } catch (_) {} }
  }
  return { dir, lane: null, kind: 'copy', cleanup: async () => { try { fs.rmSync(base, { recursive: true, force: true }); } catch (_) {} } };
}

// ---- What the tester may see: the public surface of the changed files ----------
// Exported signatures (from the AST chunker) and schema statements, never bodies:
// enough to aim at the right functions and tables while staying blind to how
// the code was written (Gemini audit module 2).
const SOURCE_RE = /\.(m?[jt]sx?|cjs|py|go|rb|java|kt|rs|php|cs)$/i;
function publicSurface(dir, changed = [], { maxChars = 6000 } = {}) {
  const out = [];
  for (const c of changed) {
    const rel = c.rel || c;
    let text = '';
    try { text = fs.readFileSync(path.join(dir, rel), 'utf8'); } catch (_) { continue; }
    if (text.length > 400000) continue;
    if (/\.sql$/i.test(rel)) {
      const stmts = text.split(';').map((x) => x.replace(/--[^\n]*/g, '').replace(/\s+/g, ' ').trim()).filter((x) => /^(create|alter|drop)\s+(table|index|unique index|type|view)/i.test(x));
      if (stmts.length) out.push(`${rel}:\n` + stmts.slice(0, 12).map((x) => '  ' + x.slice(0, 300)).join('\n'));
      continue;
    }
    if (/schema\.prisma$/i.test(rel)) {
      const models = text.match(/^(model|enum)\s+\w+\s*\{[\s\S]*?^\}/gm) || [];
      if (models.length) out.push(`${rel}:\n` + models.slice(0, 8).map((m) => m.replace(/\n\s*\/\/[^\n]*/g, '').slice(0, 600)).join('\n'));
      continue;
    }
    if (!SOURCE_RE.test(rel) || /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\./i.test(rel)) continue;
    let parsed = null;
    try { parsed = require('./ide/ast-chunker').parseFile(text, rel); } catch (_) { parsed = null; }
    if (!parsed || !Array.isArray(parsed.symbols)) continue;
    const isPy = /\.py$/i.test(rel);
    const pub = parsed.symbols.filter((sy) => sy && (sy.exported || (isPy && !sy.parent && !String(sy.name).startsWith('_') && /function|class|def/.test(sy.kind))));
    const lines = String(text).split('\n');
    const sigs = pub.slice(0, 20).map((sy) => '  ' + String(lines[(sy.line || 1) - 1] || sy.name).trim().replace(/\{\s*$/, '').slice(0, 200));
    if (sigs.length) out.push(`${rel}:\n${sigs.join('\n')}`);
  }
  const all = out.join('\n');
  return all.length > maxChars ? all.slice(0, maxChars) + '\n…' : all;
}

function blindPrompt(goal, port, surface = '') {
  return [
    'You are a blind tester. You did not write this code and you will not be shown what changed.',
    'Your current folder is a throwaway copy of the project. Nothing you do here reaches the real project.',
    '',
    'THE GOAL THE PROJECT IS SUPPOSED TO MEET:',
    String(goal || '').slice(0, 4000),
    '',
    ...(surface ? ['THE PUBLIC SURFACE OF WHAT CHANGED (signatures and schemas only, not the code):', surface, ''] : []),
    'Try to prove that it does NOT meet that goal, by running it:',
    '- run its tests and its build;',
    `- start it if it is an app${port ? ` (use port ${port}: PORT=${port})` : ''}, and exercise it from the shell (curl, a short script);`,
    '- try the edge cases the goal implies: empty, invalid and duplicate input, wrong roles, two requests at once.',
    '- if it has users, accounts or anything owned by someone: create two users and, as user B, try to read, change and delete what user A created (by id in the URL or body); try it with no login and with an expired or forged token. Any success is a critical finding.',
    '- if it takes money, quantities or limits: try zero, negative, huge and non-numeric values.',
    'Do not fix anything and do not edit the project\'s files; throwaway scripts go in /tmp. Stop any server you started.',
    'Report only what you saw happen, each failure with the exact command that shows it.',
    '',
    'End your reply with JSON only, in this shape:',
    '{"summary":"one or two sentences","checked":["what you ran"],"findings":[{"severity":"critical|high|medium|low","title":"short","detail":"what you expected and what happened","repro":"the exact command"}]}',
    'If everything you tried held, return "findings": [].',
  ].join('\n');
}

function lastJson(text) {
  const t = String(text || '');
  for (let end = t.lastIndexOf('}'); end > 0; end = t.lastIndexOf('}', end - 1)) {
    for (let start = t.lastIndexOf('{', end); start >= 0; start = t.lastIndexOf('{', start - 1)) {
      try { const j = JSON.parse(t.slice(start, end + 1)); if (j && typeof j === 'object' && ('findings' in j || 'summary' in j)) return j; } catch (_) {}
    }
  }
  return {};
}

/**
 * Run the blind test. `runAgent` is the app's agent loop (injected, so tests
 * can stand in for it). Never throws: a tester that could not run returns
 * ok:false with the reason, and the review carries on without it.
 */
async function runBlindTest({ cwd, goal, provider, runAgent, maxSteps = 30, signal = null, makeSandboxFn = makeSandbox, mutation = true, mutationFn = mutationScore } = {}) {
  if (!goal || !cwd || typeof runAgent !== 'function') return { ok: false, error: 'blind test needs a goal, a folder and an agent', findings: [] };
  let box = null;
  const startedAt = Date.now();
  try {
    box = await makeSandboxFn(cwd);
    let text = '';
    const out = await runAgent({
      provider,
      messages: [{ role: 'user', content: blindPrompt(goal, box.lane && box.lane.port, publicSurface(box.root || box.dir, box.changed || [])) }],
      cwd: box.dir,
      maxSteps,
      permissionMode: 'auto',
      useMemory: false,
      signal,
      emit: (evt) => { if (evt && evt.type === 'delta' && evt.text) text += evt.text; },
    });
    const last = Array.isArray(out) ? out[out.length - 1] : null;
    if (!text && last && typeof last.content === 'string') text = last.content;
    const j = lastJson(text);
    const findings = (Array.isArray(j.findings) ? j.findings : []).slice(0, 20).map((f, i) => ({
      id: 'blind' + (i + 1),
      severity: ['critical', 'high', 'medium', 'low'].includes(String(f && f.severity)) ? f.severity : 'medium',
      category: 'behaviour',
      file: '',
      line: 0,
      title: String((f && f.title) || 'Behaviour check failed').slice(0, 160),
      detail: String((f && f.detail) || '').slice(0, 1200),
      repro: String((f && f.repro) || '').slice(0, 600),
      fix: '',
      confidence: 80,
      pass: 'blind',
    }));
    // After the tester (it never sees this): how well the tests guard the changed lines.
    let mut = null;
    if (mutation && typeof mutationFn === 'function') { try { mut = await mutationFn({ box }); } catch (e) { mut = { skipped: String((e && e.message) || e).slice(0, 160) }; } }
    if (mut && mut.survivors && mut.survivors.length) {
      findings.push({ id: 'mutation', severity: mut.score < 50 ? 'high' : 'medium', category: 'tests', file: mut.survivors[0].file, line: mut.survivors[0].line, title: `Tests miss ${mut.survivors.length} of ${mut.total} small changes to the new code (mutation score ${mut.score}%)`, detail: mut.survivors.slice(0, 4).map((x) => `${x.file}:${x.line} ${x.from} → ${x.to}`).join('; '), repro: mut.command, fix: '', confidence: 90, pass: 'mutation' });
    }
    return { ok: true, summary: String(j.summary || '').slice(0, 600), checked: (Array.isArray(j.checked) ? j.checked : []).map(String).slice(0, 12), findings, mutation: mut, falsify: falsifyPrompt(findings, mut), sandbox: box.kind, durationMs: Date.now() - startedAt };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e).slice(0, 300), findings: [], durationMs: Date.now() - startedAt };
  } finally {
    if (box) await box.cleanup();
  }
}

// ---- Diff-scoped mutation score -------------------------------------------------
// Small, plausible bugs are put into the CHANGED lines only, one at a time, in the
// throwaway copy, and the project's own tests run against each. A change the tests
// do not notice ("survived") shows code the tests do not really check.
function testCommand(dir) {
  try {
    const pj = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    const t = pj && pj.scripts && pj.scripts.test;
    if (t && !/no test specified/i.test(t)) return { cmd: process.platform === 'win32' ? 'npm.cmd' : 'npm', args: ['test', '--silent'] };
  } catch (_) {}
  const has = (f) => fs.existsSync(path.join(dir, f));
  if (has('pytest.ini') || has('pyproject.toml') || has('conftest.py')) return { cmd: 'python3', args: ['-m', 'pytest', '-q', '-x'] };
  if (has('tests') || has('test')) {
    try { if (fs.readdirSync(path.join(dir, has('tests') ? 'tests' : 'test')).some((f) => /^test_.*\.py$/.test(f))) return { cmd: 'python3', args: ['-m', 'unittest', 'discover', '-s', has('tests') ? 'tests' : 'test', '-q'] }; } catch (_) {}
  }
  return null;
}

/** Changed line numbers per file (1-based, in the new version). */
async function changedLines(gitRoot, changed) {
  const out = {};
  for (const c of changed || []) {
    const rel = c.rel || c;
    if (!SOURCE_RE.test(rel) || /(^|\/)(test|tests|__tests__|spec)\/|\.(test|spec)\.|(^|\/)test_[^/]+\.py$/i.test(rel)) continue;
    if (c.tracked === false) {
      try { out[rel] = fs.readFileSync(path.join(gitRoot, rel), 'utf8').split('\n').map((_, i) => i + 1); } catch (_) {}
      continue;
    }
    let diff = '';
    try { diff = String(await gitRun(['diff', '-U0', 'HEAD', '--', rel], { cwd: gitRoot, encoding: 'utf8', timeout: 15000 })); } catch (_) { continue; }
    const lines = [];
    for (const m of diff.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(m[1]); const n = m[2] === undefined ? 1 : Number(m[2]);
      for (let k = 0; k < n; k += 1) lines.push(start + k);
    }
    if (lines.length) out[rel] = lines;
  }
  return out;
}

const OPERATORS = [
  [/===/, '!=='], [/!==/, '==='], [/(?<![<=!])<=(?!=)/, '<'], [/(?<![>=])>=(?!=)/, '>'],
  [/(?<![<=!-])<(?![=<])/, '<='], [/(?<![>=-])>(?![=>])/, '>='], [/&&/, '||'], [/\|\|/, '&&'],
  [/ \+ (?!=)/, ' - '], [/ - (?!=)/, ' + '], [/\btrue\b/, 'false'], [/\bfalse\b/, 'true'],
  [/\bTrue\b/, 'False'], [/\bFalse\b/, 'True'], [/ == /, ' != '], [/ != /, ' == '], [/\band\b/, 'or'], [/\bor\b/, 'and'],
];
function mutate(line) {
  const code = line.replace(/(\/\/|#).*$/, '');
  if (!code.trim() || /^\s*(import|from|export \{|require\(|\*|\/\*)/.test(code) || /^\s*['"`].*['"`];?\s*$/.test(code)) return null;
  for (const [re, to] of OPERATORS) {
    const m = re.exec(code);
    if (m && !/['"`]/.test(code.slice(0, m.index).replace(/(['"`]).*?\1/g, ''))) return { from: m[0].trim(), to: to.trim(), text: line.slice(0, m.index) + to + line.slice(m.index + m[0].length) };
  }
  return null;
}

// Hunt 58: the project's test scripts get the small allowlisted env (PATH, HOME, locale, proxy…), never the
// app's API keys and tokens.
function testEnv() {
  return { ...require('./mcp-env').minimalEnv(process.env), CI: '1', FORCE_COLOR: '0' };
}

/**
 * Run the project's tests once. Asynchronous (hunt 58): the old spawnSync blocked the main process for up to
 * 13 runs of a minute each. The run is its own process group, killed as a whole on the timeout. Passing
 * `spawnSync` (tests) keeps the synchronous form.
 */
function runTests(dir, tc, timeoutMs, { spawnSync = null, spawn = require('child_process').spawn, platform = process.platform } = {}) {
  const env = testEnv();
  // Windows: npm.cmd cannot be spawned without a shell (EINVAL); buildSpawn quotes it for cmd.exe.
  let sp = { cmd: tc.cmd, args: tc.args, verbatim: false };
  try { const dm = require('./dep-manager'); sp = dm.buildSpawn(tc.cmd, tc.args, { platform, env, resolveNpmCli: () => dm.findNpmCli(env) }); } catch (_) {}
  if (typeof spawnSync === 'function') {
    const r = spawnSync(sp.cmd, sp.args, { cwd: dir, encoding: 'utf8', timeout: timeoutMs, env, windowsVerbatimArguments: sp.verbatim, stdio: ['ignore', 'pipe', 'pipe'] });
    const timedOut = Boolean(r.error && /ETIMEDOUT/.test(String(r.error.code || r.error.message)));
    // A spawn failure (ENOENT, EINVAL, EACCES...) means the tests never ran: not a failing test, not a killed mutant.
    const spawnError = Boolean(r.error) && !timedOut;
    return { ok: r.status === 0 && !r.error, timedOut, spawnError };
  }
  return new Promise((resolve) => {
    let done = false;
    let timer = null;
    const finish = (r) => { if (done) return; done = true; if (timer) clearTimeout(timer); resolve(r); };
    let child;
    try {
      child = spawn(sp.cmd, sp.args, { cwd: dir, env, windowsVerbatimArguments: sp.verbatim, stdio: 'ignore', windowsHide: true, detached: platform !== 'win32' });
    } catch (_) { finish({ ok: false, timedOut: false, spawnError: true }); return; }
    timer = setTimeout(() => {
      if (platform !== 'win32' && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch (_) {} }
      try { require('./lifecycle').killTree(child, { signal: 'SIGKILL' }); } catch (_) { try { child.kill('SIGKILL'); } catch (_) {} }
      finish({ ok: false, timedOut: true, spawnError: false });
    }, timeoutMs);
    if (timer.unref) timer.unref();
    child.on('error', () => finish({ ok: false, timedOut: false, spawnError: true }));
    child.on('close', (code) => finish({ ok: code === 0, timedOut: false, spawnError: false }));
  });
}

async function mutationScore({ box, maxMutants = 12, timeoutMs = 60000, budgetMs = 4 * 60000 } = {}) {
  if (!box || !box.gitRoot || !Array.isArray(box.changed) || !box.changed.length) return { skipped: 'no git diff to mutate' };
  const tc = testCommand(box.dir);
  if (!tc) return { skipped: 'no test command found (package.json "test", pytest or unittest)' };
  const lines = await changedLines(box.gitRoot, box.changed);
  const candidates = [];
  for (const [rel, nums] of Object.entries(lines)) {
    const file = path.join(box.root || box.dir, rel);
    let text = ''; try { text = fs.readFileSync(file, 'utf8'); } catch (_) { continue; }
    const arr = text.split('\n');
    for (const n of nums) { const m = mutate(arr[n - 1] || ''); if (m) candidates.push({ rel, file, line: n, ...m }); }
  }
  if (!candidates.length) return { skipped: 'no mutable changed lines' };
  const t0 = Date.now();
  const base = await runTests(box.dir, tc, timeoutMs);
  if (base.spawnError) return { skipped: 'the test command could not be started' };
  if (!base.ok) return { skipped: base.timedOut ? 'the tests took too long' : 'the tests already fail without any change' };
  // Spread over files and lines: every k-th candidate.
  const step = Math.max(1, Math.floor(candidates.length / maxMutants));
  const picked = candidates.filter((_, i) => i % step === 0).slice(0, maxMutants);
  const survivors = []; let killed = 0; let total = 0;
  for (const c of picked) {
    if (Date.now() - t0 > budgetMs) break;
    const orig = fs.readFileSync(c.file, 'utf8');
    const arr = orig.split('\n'); arr[c.line - 1] = c.text;
    fs.writeFileSync(c.file, arr.join('\n'));
    try {
      const r = await runTests(box.dir, tc, timeoutMs);
      if (r.spawnError) continue; // could not run: neither killed nor survived
      total += 1;
      if (r.ok) survivors.push({ file: c.rel, line: c.line, from: c.from, to: c.to }); else killed += 1;
    } finally { fs.writeFileSync(c.file, orig); }
  }
  return { total, killed, score: total ? Math.round((killed / total) * 100) : null, survivors, command: [tc.cmd, ...tc.args].join(' ') };
}

// ---- [falsify]: what goes back to the writer ---------------------------------------
function falsifyPrompt(findings = [], mutation = null) {
  const items = [];
  for (const f of findings) items.push(`- ${String(f.severity || 'medium').toUpperCase()}: ${f.title}${f.detail ? ` — ${f.detail}` : ''}${f.repro ? `\n  shown by: ${f.repro}` : ''}`);
  if (mutation && mutation.survivors && mutation.survivors.length) {
    items.push(`- Your tests did not notice ${mutation.survivors.length} of ${mutation.total} small changes to the new code (score ${mutation.score}%):`);
    for (const s of mutation.survivors.slice(0, 6)) items.push(`  ${s.file}:${s.line} \`${s.from}\` → \`${s.to}\` still passes \`${mutation.command}\``);
  }
  if (!items.length) return '';
  return `[falsify] An independent tester tried to prove your work wrong without seeing it, and found:\n${items.join('\n')}\nFix the real causes (do not weaken or delete tests to make them pass), add tests that would have caught each one, then run every "shown by" command again and show its output.`;
}

module.exports = { makeSandbox, runBlindTest, blindPrompt, lastJson, publicSurface, testCommand, changedLines, mutate, mutationScore, runTests, falsifyPrompt, sandboxPath, insideReal, testEnv };
