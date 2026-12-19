'use strict';
// Plan item 29 (study 02 §9.10), item 40: best-of-N with a judge, as a Swarm preset.
//   1. The same task runs 2–4 times at once, each on a different model (a different vendor
//      when the roster has one) in its own worktree; nothing is merged into the user's folder.
//   2. Akron runs the project's own tests in each candidate's worktree (item 40), then a judge
//      from a vendor none of the candidates use (the verifier rule) reads the task, each
//      candidate's report, its diff and those measured results, may read files read-only, and
//      names a winner with its reasoning.
//   3. The user applies the winner or any other candidate (Swarm preset "best-of-n" with
//      `apply`): its changes land as uncommitted edits like any team run; the other candidates'
//      worktrees are removed and their branches kept, so nothing is thrown away.

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const dr = require('./duet-review');
const { gitRun } = require('./lanes');

const DIFF_CAP = 12000;

const MAX_CANDIDATES = 4;
const CHECK_TIMEOUT_MS = Number(process.env.AKRON_BON_CHECK_TIMEOUT_MS) || 180000;
const IS_WIN = process.platform === 'win32';

/** 2–4 candidate rows: the models asked for, else one per vendor (the lead's first), else repeats. */
function pickCandidates(roster, { n = 3, models = [], lead = null } = {}) {
  const rows = (roster || []).filter((r) => r && r.model);
  const max = Math.max(2, Math.min(MAX_CANDIDATES, Number(n) || 3));
  const out = [];
  const want = (Array.isArray(models) ? models : []).map((m) => String(m || '').toLowerCase()).filter(Boolean);
  for (const w of want) {
    const r = rows.find((x) => String(x.model).toLowerCase() === w);
    if (r && !out.includes(r)) out.push(r);
  }
  if (!want.length) {
    const leadRow = lead && rows.find((r) => r.model === lead.model);
    const ordered = leadRow ? [leadRow, ...rows.filter((r) => r !== leadRow)] : rows;
    const fams = new Set();
    for (const r of ordered) {
      const f = dr.detectModelFamily(r);
      if (fams.has(f)) continue;
      fams.add(f);
      out.push(r);
      if (out.length >= max) break;
    }
    for (const r of ordered) { if (out.length >= Math.min(max, rows.length)) break; if (!out.includes(r)) out.push(r); }
  }
  if (!out.length && lead && lead.model) out.push(lead);
  while (out.length && out.length < 2) out.push(out[0]); // one model: two independent attempts
  return out.slice(0, max);
}

// A light variant (low effort, flash, mini, lite, fast) judges less carefully: a full model of
// the same vendor goes first (3 Dec: a "codex-low" model was picked as judge).
const LIGHT_RE = /(?:^|[-_.\s])(low|minimal|flash|mini|lite|fast|nano|haiku)(?:$|[-_.\s])/i;
const strongFirst = (rows) => [...rows.filter((r) => !LIGHT_RE.test(String(r.model))), ...rows.filter((r) => LIGHT_RE.test(String(r.model)))];

/** The judge: a vendor none of the candidates use, else a model none of them is, else the first. */
function pickJudge(roster, candidates) {
  const rows = strongFirst((roster || []).filter((r) => r && r.model));
  const fams = new Set(candidates.map((c) => dr.detectModelFamily(c)));
  const used = new Set(candidates.map((c) => c.model));
  const other = rows.find((r) => !fams.has(dr.detectModelFamily(r)));
  if (other) return { row: other, differentVendor: true };
  const fresh = rows.find((r) => !used.has(r.model));
  if (fresh) return { row: fresh, differentVendor: false };
  return { row: candidates[0] || null, differentVendor: false };
}

const fileThere = (p) => { try { return fs.existsSync(p); } catch (_) { return false; } };
function readJsonFile(p) { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch (_) { return null; } }
let pytestKnown = null;
function hasPytest(py) {
  if (pytestKnown !== null) return pytestKnown;
  try { pytestKnown = spawnSync(py, ['-m', 'pytest', '--version'], { encoding: 'utf8', timeout: 15000, windowsHide: true }).status === 0; } catch (_) { pytestKnown = false; }
  return pytestKnown;
}

/**
 * The project's own test command, found from its files (item 40): npm test, go test, cargo test,
 * pytest or unittest, make test. null when the project has none.
 */
function projectCheck(dir) {
  if (!dir || !fileThere(dir)) return null;
  const pkg = readJsonFile(path.join(dir, 'package.json'));
  const t = pkg && pkg.scripts && typeof pkg.scripts.test === 'string' ? pkg.scripts.test : '';
  if (t && !/no test specified/i.test(t)) return { cmd: IS_WIN ? 'npm.cmd' : 'npm', args: ['test', '--silent'], label: 'npm test' };
  if (fileThere(path.join(dir, 'go.mod'))) return { cmd: 'go', args: ['test', './...'], label: 'go test ./...' };
  if (fileThere(path.join(dir, 'Cargo.toml'))) return { cmd: 'cargo', args: ['test', '-q'], label: 'cargo test' };
  let names = [];
  try { names = fs.readdirSync(dir); } catch (_) {}
  const py = IS_WIN ? 'python' : 'python3';
  const pyTests = names.some((n) => /^test_.*\.py$|_test\.py$/.test(n)) || (names.includes('tests') && fileThere(path.join(dir, 'tests')));
  const pytestCfg = ['pytest.ini', 'conftest.py'].some((n) => names.includes(n)) || /\[tool\.pytest/.test((() => { try { return fs.readFileSync(path.join(dir, 'pyproject.toml'), 'utf8'); } catch (_) { return ''; } })());
  if (pytestCfg || (pyTests && hasPytest(py))) return { cmd: py, args: ['-m', 'pytest', '-q'], label: 'pytest -q' };
  if (pyTests) return { cmd: py, args: ['-m', 'unittest', 'discover', '-q'], label: 'python -m unittest discover' };
  try { if (/^test:/m.test(fs.readFileSync(path.join(dir, 'Makefile'), 'utf8'))) return { cmd: 'make', args: ['test'], label: 'make test' }; } catch (_) {}
  return null;
}

function checkEnv() {
  return { ...require('./mcp-env').minimalEnv(process.env), CI: '1', FORCE_COLOR: '0' };
}

/** Kill a check and everything it started: the process group on POSIX, the tree on Windows. */
function killGroup(child) {
  if (!child) return;
  const pid = child.pid;
  if (!IS_WIN && pid) { try { process.kill(-pid, 'SIGKILL'); return; } catch (_) {} }
  try { require('./lifecycle').killTree(child, { signal: 'SIGKILL' }); return; } catch (_) {}
  try { child.kill('SIGKILL'); } catch (_) {}
}

/** Run the project's tests in one candidate's worktree; the result is evidence for the judge. */
function runCheck(c, check, { timeoutMs = CHECK_TIMEOUT_MS, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    if (!c || !c.path || !check) return resolve(null);
    // A worktree has no node_modules of its own: borrow the main checkout's while the tests run.
    let linked = '';
    const nm = path.join(c.path, 'node_modules');
    const mainNm = c.gitRoot ? path.join(c.gitRoot, 'node_modules') : '';
    if (check.label === 'npm test' && !fileThere(nm) && mainNm && fileThere(mainNm)) {
      try { fs.symlinkSync(mainNm, nm, IS_WIN ? 'junction' : 'dir'); linked = nm; } catch (_) {}
    }
    const started = Date.now();
    let out = '';
    let done = false;
    const finish = (code, timedOut = false) => {
      if (done) return;
      done = true;
      if (linked) { try { fs.unlinkSync(linked); } catch (_) {} }
      const tail = out.replace(/\x1b\[[0-9;]*m/g, '').trim().slice(-1500);
      resolve({ label: check.label, ok: code === 0 && !timedOut, code, timedOut, ms: Date.now() - started, tail });
    };
    let child;
    // Hunt 58: the test script is model-written code, so it gets the small allowlisted env (PATH, HOME, locale,
    // proxy…), never the app's API keys and tokens, and runs as its own process group so the timeout kills
    // npm's grandchildren too, not just npm.
    try { child = spawnImpl(check.cmd, check.args, { cwd: c.path, env: checkEnv(), windowsHide: true, detached: !IS_WIN, shell: IS_WIN && /\.cmd$/i.test(check.cmd) }); } catch (e) { out = String((e && e.message) || e); return finish(-1); }
    const add = (d) => { out += d.toString(); if (out.length > 200000) out = out.slice(-100000); };
    if (child.stdout) child.stdout.on('data', add);
    if (child.stderr) child.stderr.on('data', add);
    const timer = setTimeout(() => { killGroup(child); finish(-1, true); }, timeoutMs);
    if (timer.unref) timer.unref();
    child.on('error', (e) => { clearTimeout(timer); out += String((e && e.message) || e); finish(-1); });
    child.on('close', (code) => { clearTimeout(timer); finish(code == null ? -1 : code); });
  });
}

function checkLine(chk) {
  if (!chk) return '';
  if (chk.timedOut) return `${chk.label}: did not finish in ${Math.round(CHECK_TIMEOUT_MS / 1000)} s`;
  return `${chk.label}: ${chk.ok ? 'passed' : `failed (exit ${chk.code})`}`;
}

async function candidateDiff(gitRoot, baseHead, branch) {
  if (!gitRoot || !baseHead || !branch) return { stat: '', diff: '' };
  const q = { cwd: gitRoot, encoding: 'utf8', timeout: 30000 };
  let stat = '';
  let diff = '';
  try { stat = String(await gitRun(['diff', '--stat', baseHead, branch], q)).trim(); } catch (_) {}
  try { diff = String(await gitRun(['diff', baseHead, branch], { ...q, maxBuffer: 32 * 1024 * 1024 })); } catch (_) {}
  if (diff.length > DIFF_CAP) diff = diff.slice(0, DIFF_CAP) + `\n… (${diff.length - DIFF_CAP} more characters; read the files in the worktree for the rest)`;
  return { stat, diff };
}

function judgePrompt(goal, cands) {
  const blocks = cands.map((c) => [
    `### Candidate ${c.id} — ${c.model || 'model'} — ${c.status}`,
    c.branch ? `Branch ${c.branch}${c.path ? `, worktree ${c.path}` : ''}` : 'No changes were made.',
    c.report ? `Its report: files ${c.report.files || '-'}; checks ${c.report.checks || '-'}; blockers ${c.report.blockers || '-'}` : '',
    c.check ? `Akron ran the project's tests in this worktree — ${checkLine(c.check)}${c.check.tail ? `:\n\`\`\`\n${c.check.tail}\n\`\`\`` : ''}` : '',
    c.stat ? `Diff summary:\n${c.stat}` : '',
    c.diff ? '```diff\n' + c.diff + '\n```' : '',
    !c.diff && c.result ? `Its answer:\n${String(c.result).slice(0, 3000)}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');
  return [
    `You judge ${cands.length} candidate solutions to the same task. Each was made independently by a different model in its own git worktree.`,
    'Pick the one that best does the task: correct, complete, no broken or unrelated changes, consistent with the code around it. The test results Akron measured in each worktree count most; checks a candidate says it ran count less, and claims without evidence do not.',
    'You may read files inside the worktrees (Read, Grep, Glob) to check; change nothing.',
    'Reply with ONLY this JSON: {"winner": "<candidate id>", "reasoning": "<two to four sentences>", "ranking": ["<id>", "..."]}',
    '',
    `TASK:\n${String(goal).slice(0, 4000)}`,
    '',
    blocks,
  ].join('\n');
}

function parseVerdict(text, ids) {
  const j = dr.parseJsonResponse(String(text || ''));
  if (j && ids.includes(String(j.winner))) {
    return { winner: String(j.winner), reasoning: String(j.reasoning || '').slice(0, 1200), ranking: Array.isArray(j.ranking) ? j.ranking.map(String).filter((x) => ids.includes(x)) : [] };
  }
  const m = new RegExp(`\\b(${ids.map((x) => x.replace(/[^\w]/g, '')).join('|')})\\b`).exec(String(text || ''));
  return m ? { winner: m[1], reasoning: String(text).slice(0, 600), ranking: [], loose: true } : null;
}

// The last runs, so `apply` knows each candidate's branch and worktree (kept on disk too).
const runs = new Map();
function stateFile() { return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'best-of-n', 'last.json'); }
function remember(rec) {
  runs.set(rec.id, rec);
  try { fs.mkdirSync(path.dirname(stateFile()), { recursive: true }); fs.writeFileSync(stateFile(), JSON.stringify(rec, null, 2)); } catch (_) {}
}
function lastRun() {
  if (runs.size) return [...runs.values()].pop();
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch (_) { return null; }
}

function summary(rec) {
  const lines = [`BEST-OF-${rec.candidates.length}: ${rec.goal.slice(0, 160)}`];
  for (const c of rec.candidates) {
    const tag = rec.verdict && rec.verdict.winner === c.id ? ' ← judge\'s pick' : '';
    lines.push(`- ${c.id}: ${c.model || 'model'} · ${c.status}${c.branch ? ` · branch ${c.branch}` : ' · no changes'}${c.stat ? ` · ${c.stat.split('\n').pop().trim()}` : ''}${c.check ? ` · ${checkLine(c.check)}` : ''}${tag}`);
  }
  if (rec.verdict) lines.push('', `Judge (${rec.judge || 'model'}${rec.judgePlanned ? `, in place of ${rec.judgePlanned}` : ''}${rec.judgeDifferentVendor ? ', another vendor' : ''}): ${rec.verdict.winner} — ${rec.verdict.reasoning}`);
  else lines.push('', `The judge gave no clear verdict${rec.judgeError ? ` (${rec.judgeError})` : ''}; compare the candidates yourself.`);
  lines.push('', `Nothing is in your folder yet. To use one, send \`/best-of-n apply winner\` (or ${rec.candidates.map((c) => c.id).join(', ')}) in this chat, or ask the agent (Swarm preset "best-of-n" with apply). The others' worktrees are then removed and their branches kept.`);
  return lines.join('\n');
}

async function runBestOfN(goal, base, o = {}) {
  const sw = o.swarmModule || require('./swarm');
  if (o.apply) return applyCandidate(String(o.apply), { base, swarmModule: sw });
  // Each candidate needs its own worktree; without git they would all edit the same folder.
  try { await gitRun(['rev-parse', '--show-toplevel'], { cwd: base.cwd || process.cwd(), encoding: 'utf8', timeout: 15000 }); } catch (_) {
    return { ok: false, preset: 'best-of-n', text: 'Best-of-N needs a git repository: each candidate works in its own worktree. Run `git init` (and a first commit) in this folder first.' };
  }
  if (base.permissionMode === 'plan') return { ok: false, preset: 'best-of-n', text: 'Best-of-N writes code in worktrees; it does not run in plan mode.' };
  // The swarm only runs frontier models (others are rejected and swapped), so candidates come
  // from that same roster; the full one only when fewer than two frontier models are set up.
  let roster = o.roster || sw.buildRoster({ orchestrator: base.orchestrator, provider: base.provider, frontierOnly: true });
  if (!o.roster && roster.filter((r) => r && r.model).length < 2) roster = sw.buildRoster({ orchestrator: base.orchestrator, provider: base.provider, frontierOnly: false });
  const cands = pickCandidates(roster, { n: o.n, models: o.models, lead: base.provider });
  if (cands.length < 2) return { ok: false, preset: 'best-of-n', text: 'Best-of-N needs at least one usable model in Settings → Models.' };
  const emit = typeof base.emit === 'function' ? base.emit : () => {};
  emit({ type: 'notice', text: `Best-of-${cands.length}: ${cands.map((c) => c.model).join(', ')} each try the task in their own worktree.` });
  const tasks = cands.map((c, i) => ({
    id: `c${i + 1}`, title: `Candidate ${i + 1} (${c.model})`, tier: 'critical', model: c.model, isolation: 'worktree',
    prompt: `${goal}\n\nYou are one of ${cands.length} independent attempts at this task; a judge compares them. Do the whole task yourself in this worktree, run the project's checks, and end with the REPORT block.`,
  }));
  const out = await sw.swarm(String(goal), {
    ...base, tasks, isolatedWorkers: true, worktreeIsolation: 'worktree', autoMergeWorktrees: false,
    critique: false, monitor: false, allowTrivialFastPath: false, assignSkills: base.assignSkills,
    concurrency: cands.length,
  });
  const results = (out && out.results) || [];
  const cs = [];
  for (const t of tasks) {
    const r = results.find((x) => String(x.id) === t.id) || {};
    const wt = r.worktree || null;
    const d = wt ? await candidateDiff(wt.gitRoot, wt.baseHead, wt.branch) : { stat: '', diff: '' };
    cs.push({ id: t.id, model: r.model || t.model, status: r.status || 'missing', branch: wt ? wt.branch : '', path: wt ? wt.path : '', gitRoot: wt ? wt.gitRoot : '', baseHead: wt ? wt.baseHead : '', report: r.report || null, result: r.result || '', stat: d.stat, diff: d.diff, _r: r });
  }
  // Item 40: the project's own tests, run by Akron in every finished candidate's worktree.
  const finished = cs.filter((c) => c.status === 'done' && c.path);
  const check = finished.length ? projectCheck(finished[0].path) : null;
  if (check && o.runChecks !== false) {
    emit({ type: 'notice', text: `Running \`${check.label}\` in each candidate's worktree.` });
    const results = await Promise.all(finished.map((c) => runCheck(c, projectCheck(c.path) || check, { spawnImpl: o.checkSpawn })));
    finished.forEach((c, i) => { c.check = results[i]; });
  }
  const rec = { id: `bon-${Date.now().toString(36)}`, goal: String(goal), cwd: base.cwd || '', candidates: cs.map(({ _r, diff, ...c }) => c), at: Date.now() };
  const withWork = cs.filter((c) => c.status === 'done');
  if (withWork.length >= 2) {
    // The judge must not share a vendor with any candidate. Its fallback chain leaves those
    // vendors out, and if a fallback still lands on one (3 Dec: planned copilot-gpt-5-4,
    // answered by gemini-4-neon-high, which then picked its own candidate), that verdict is
    // dropped and the next independent judge tries.
    const candFams = new Set(cands.map((c) => dr.detectModelFamily(c)));
    const tried = new Set();
    for (let attempt = 0; attempt < 3; attempt++) {
      const j = pickJudge(roster.filter((r) => !tried.has(r.model)), cands);
      if (!j.row || tried.has(j.row.model)) break;
      tried.add(j.row.model);
      rec.judge = j.row.model;
      rec.judgePlanned = undefined;
      rec.judgeDifferentVendor = j.differentVendor;
      emit({ type: 'notice', text: `Judge: ${rec.judge}${j.differentVendor ? ' (a vendor none of the candidates use)' : ''} compares the candidates.` });
      try {
        const jo = await sw.swarm(`Judge the ${withWork.length} candidates`, {
          ...base, tasks: [{ id: 'judge', title: 'Best-of-N judge', tier: 'critical', model: rec.judge, tools: ['read'], prompt: judgePrompt(goal, withWork), avoidFamilies: j.differentVendor ? [...candFams] : [] }],
          isolatedWorkers: true, worktreeIsolation: 'off', readOnly: true, critique: false, monitor: false, allowTrivialFastPath: false, assignSkills: false,
        });
        const jr = jo && jo.results && jo.results[0];
        // The model that answered, which is not the planned one after a failover (3 Dec: planned
        // deepseek-reasoner, answered by deepseek-flash, and the summary named the first).
        if (jr && jr.model && String(jr.model) !== String(rec.judge)) { rec.judgePlanned = rec.judge; rec.judge = String(jr.model); }
        if (j.differentVendor && candFams.has(dr.detectModelFamily({ model: rec.judge }))) {
          rec.judgeError = `${rec.judge} answered in place of ${rec.judgePlanned || j.row.model} but is a candidate's vendor; its verdict was not used`;
          emit({ type: 'notice', text: `The judge's fallback, ${rec.judge}, is one of the candidates' vendors: its verdict is not used.` });
          tried.add(rec.judge);
          rec.verdict = null;
          continue;
        }
        rec.verdict = parseVerdict(jr && jr.result, withWork.map((c) => c.id));
        rec.judgeError = rec.verdict ? undefined : (jr ? `unreadable reply: ${String(jr.result || '').slice(0, 160)}` : 'no reply');
      } catch (e) { rec.judgeError = String((e && e.message) || e).slice(0, 200); }
      break;
    }
  } else if (withWork.length === 1) {
    rec.verdict = { winner: withWork[0].id, reasoning: 'The only candidate that finished.', ranking: [withWork[0].id] };
  }
  remember(rec);
  emit({ type: 'swarm', phase: 'best-of-n', id: rec.id, candidates: rec.candidates.map((c) => ({ id: c.id, model: c.model, status: c.status, branch: c.branch })), winner: rec.verdict ? rec.verdict.winner : '', judge: rec.judge || '' });
  return { ok: true, preset: 'best-of-n', record: rec, text: summary(rec) };
}

/** Bring one candidate's changes into the user's folder; remove the others' worktrees, keep their branches. */
async function applyCandidate(which, { base = {}, swarmModule = null, rec = null } = {}) {
  const sw = swarmModule || require('./swarm');
  const r = rec || lastRun();
  if (!r || !Array.isArray(r.candidates)) return { ok: false, preset: 'best-of-n', text: 'No best-of-N run to apply from.' };
  const id = which === 'winner' ? (r.verdict && r.verdict.winner) : which;
  const c = r.candidates.find((x) => x.id === id || x.branch === id);
  if (!c) return { ok: false, preset: 'best-of-n', text: `No candidate "${which}" in the last best-of-N run (${r.candidates.map((x) => x.id).join(', ')}).` };
  if (!c.branch) return { ok: false, preset: 'best-of-n', text: `Candidate ${c.id} made no changes; nothing to apply.` };
  if (r.applied) return { ok: false, preset: 'best-of-n', text: `Candidate ${r.applied} was already applied from this run.` };
  const recon = await sw.reconcileWorkerWorktrees([{ name: `candidate ${c.id}`, result: '', worktree: { branch: c.branch, path: c.path, gitRoot: c.gitRoot } }], base.cwd || r.cwd || c.gitRoot, base.emit, { autoCommit: false });
  const merged = recon && recon.merged && recon.merged[0];
  const conflict = recon && recon.conflicts && recon.conflicts[0];
  // Hunt 58: nothing landed (a conflict, or no changes) — the run stays open and every other candidate's
  // worktree stays, so the user can retry or pick another candidate.
  if (!merged) {
    const why = conflict ? `Candidate ${c.id} conflicts with the folder's current changes in ${(conflict.files || []).join(', ')}; its work stays on branch ${c.branch}.`
      : `Candidate ${c.id} had no changes against the current HEAD.`;
    return { ok: false, preset: 'best-of-n', text: `${why} Nothing was applied; the other candidates are untouched, so you can apply another one.` };
  }
  const kept = [];
  for (const o of r.candidates) {
    if (o === c || !o.path) continue;
    try { await gitRun(['worktree', 'remove', '--force', o.path], { cwd: o.gitRoot, encoding: 'utf8', timeout: 60000 }); } catch (_) {}
    try { await gitRun(['worktree', 'prune'], { cwd: o.gitRoot, encoding: 'utf8', timeout: 30000 }); } catch (_) {}
    if (o.branch) kept.push(`${o.id} on ${o.branch}`);
  }
  r.applied = c.id;
  remember(r);
  const files = Array.isArray(merged.files) ? merged.files : [];
  const text = `Applied candidate ${c.id} (${c.model}): ${files.length} file${files.length === 1 ? '' : 's'} changed in the folder, not committed (${files.slice(0, 12).join(', ')}).`;
  return { ok: true, preset: 'best-of-n', text: text + (kept.length ? ` The other candidates' worktrees are removed; their work stays on branches (${kept.join('; ')}).` : '') };
}

module.exports = { runBestOfN, applyCandidate, pickCandidates, pickJudge, judgePrompt, parseVerdict, candidateDiff, summary, lastRun, projectCheck, runCheck, checkLine, checkEnv, MAX_CANDIDATES, _runs: runs };
