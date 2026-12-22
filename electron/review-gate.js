'use strict';
// Reviewer agent (roadmap Phase 4): before a coding turn that changed files may end, a
// SECOND model — a different one from the model that wrote the code — reads the diff
// and reports only real defects (crashes, wrong logic, security holes, broken
// contracts). High-severity findings go back to the writing model for one fix round.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_DIFF = 24000;

/** A reviewer different from the writer: prefer another vendor, then another model (pure; tested). */
function pickReviewer(list, writerIndex = 0) {
  const rows = Array.isArray(list) ? list : [];
  const w = rows[writerIndex] || rows[0] || {};
  const vendor = (p) => String((p && (String(p.oauthProvider || '').split(':')[0] || p.transport || p.baseURL)) || '').toLowerCase();
  const others = rows.filter((p, i) => i !== writerIndex && p && p.model && p.model !== w.model);
  return others.find((p) => vendor(p) !== vendor(w)) || others[0] || null;
}

/** The diff of the changed files (git when possible, else the files' text), bounded. */
// Item 72: each changed file gets a fair share of MAX_DIFF (helper-lane.fitDiff), so one
// big file no longer pushes the others out of the review.
function fitChunks(chunks) {
  const fit = require('./helper-lane').fitDiff(chunks.filter((c) => c.body), MAX_DIFF);
  return fit.parts.join('') + (fit.truncated ? '\n…[diff truncated: each file got a fair share]' : '');
}

const gitArgs = (args, cwd) => require('./git-safe').gitArgsFor(args, cwd);

function diffFor(cwd, files) {
  const rel = files.map((f) => path.relative(cwd, f)).filter((f) => f && !f.startsWith('..'));
  const chunks = [];
  try {
    if (!rel.length) throw new Error('nothing inside this folder'); // `git diff --` without a path is the whole project
    execFileSync('git', gitArgs(['-C', cwd, 'rev-parse', '--is-inside-work-tree'], cwd), { stdio: 'ignore', timeout: 5000, windowsHide: true });
    const tracked = execFileSync('git', gitArgs(['-C', cwd, 'diff', '--no-color', '-U3', 'HEAD', '--', ...rel], cwd), { encoding: 'utf8', timeout: 15000, windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
    const starts = [];
    const re = /^diff --git .*$/gm;
    let m;
    while ((m = re.exec(tracked))) starts.push(m.index);
    if (!starts.length && tracked.trim()) chunks.push({ header: '', body: tracked });
    for (let i = 0; i < starts.length; i++) {
      const body = tracked.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : tracked.length);
      chunks.push({ header: body.split('\n', 1)[0], body });
    }
    const untracked = execFileSync('git', gitArgs(['-C', cwd, 'ls-files', '-z', '--others', '--exclude-standard', '--', ...rel], cwd), { encoding: 'utf8', timeout: 5000, windowsHide: true }).split('\0').filter(Boolean);
    for (const f of untracked) { // -z: git quotes a name such as `prüfung.js` otherwise, and the new file was left out (hunt 61)
      try {
        const header = `\n--- /dev/null\n+++ b/${f} (new file)`;
        chunks.push({ header, body: header + '\n' + fs.readFileSync(path.join(cwd, f), 'utf8').split('\n').map((l) => '+' + l).join('\n') });
      } catch (_) {}
    }
  } catch (_) {
    chunks.length = 0;
    for (const f of files) {
      try {
        const header = `\n=== ${path.relative(cwd, f) || f} (current content) ===`;
        chunks.push({ header, body: header + '\n' + fs.readFileSync(f, 'utf8') });
      } catch (_) {}
    }
  }
  // Hunt 53: the diff goes to a second model; keys, tokens and passwords in it are masked first.
  return require('./secret-scrub').scrubSecrets(fitChunks(chunks));
}

function reviewMessages(diff, goal = '') {
  const { scrubSecrets } = require('./secret-scrub');
  return [
    { role: 'system', content: 'You are a strict senior code reviewer. Report ONLY real defects in the diff: crashes, wrong logic, security holes, data loss, broken API contracts, missing error handling that will fail in normal use. No style, naming or preference comments. If unsure, leave it out. Answer with JSON only: {"issues":[{"file":"…","line":0,"severity":"high"|"medium","problem":"…","fix":"…"}]} — or {"issues":[]} when the change is correct.' },
    { role: 'user', content: `${goal ? `The user asked: ${scrubSecrets(String(goal).slice(0, 600))}\n\n` : ''}Review this change:\n\n${scrubSecrets(diff)}` },
  ];
}

/** Parse the reviewer's reply; tolerant of fences and prose around the JSON (pure; tested). */
function parseReview(text) {
  const s = String(text || '');
  const m = /\{[\s\S]*"issues"[\s\S]*\}/.exec(s);
  if (!m) return null;
  let j = null;
  for (let end = m[0].length; end > 0 && !j; end = m[0].lastIndexOf('}', end - 1)) {
    try { j = JSON.parse(m[0].slice(0, end + 1)); } catch (_) { j = null; }
    if (end <= 0) break;
  }
  if (!j || !Array.isArray(j.issues)) return null;
  return j.issues
    .filter((i) => i && i.problem)
    .map((i) => ({ file: String(i.file || ''), line: Number(i.line) || 0, severity: /high/i.test(String(i.severity)) ? 'high' : 'medium', problem: String(i.problem).slice(0, 600), fix: String(i.fix || '').slice(0, 600) }));
}

function formatIssues(issues) {
  return issues.map((i, k) => `${k + 1}. [${i.severity}] ${i.file}${i.line ? `:${i.line}` : ''} — ${i.problem}${i.fix ? ` Fix: ${i.fix}` : ''}`).join('\n');
}

module.exports = { pickReviewer, diffFor, reviewMessages, parseReview, formatIssues };
