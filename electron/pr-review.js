'use strict';
// Review someone else's pull request inside Akron (GitHub pull requests, GitLab
// merge requests), through the accounts in Settings → Git accounts:
//   - listOpenPrs: the repository's open pull requests;
//   - prFiles: the changed files with their patches, shaped like the Review
//     pane's files ({ path, relPath, status, added, removed, lines }), so the
//     existing CodeReviewPane shows them;
//   - checkoutPr: the pull request's head in its own git worktree next to the
//     repository (where Settings → Worktrees puts them); the user's current
//     checkout is never touched;
//   - postReview: Approve / Request changes / Comment with inline line comments.
// git runs through execFile with argument arrays (no shell); tokens go in the
// environment only (git-accounts.gitEnv) and never into logs or results.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const MAX_PRS = 50;
const MAX_FILE_PAGES = 30; // GitHub lists at most 3000 files (30 pages of 100)
const MAX_BODY = 60000; // GitHub's limit is 65 536 characters
const MAX_COMMENTS = 100;
const EVENTS = ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'];

function runGit(cwd, args, { env, timeout = 120000 } = {}) {
  return new Promise((resolve) => {
    execFile('git', require('./git-safe').safeGitArgs(args, { cwd }), { cwd, env: env || { ...process.env, GIT_TERMINAL_PROMPT: '0' }, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || (err && err.message) || '').trim() });
    });
  });
}

function deps() {
  const ga = require('./git-accounts');
  return {
    remoteInfo: ga.remoteInfo,
    repoPathOf: ga.repoPathOf,
    accountFor: ga.accountForHost,
    api: ga.api,
    scrub: ga.scrub,
    git: async (cwd, args, timeout) => {
      const r = await require('./git-turns').inTurn(args, cwd, (a) => runGit(cwd, a, { env: ga.gitEnv(), timeout }), (x) => (x.ok ? '' : x.err || 'failed'));
      return { ...r, out: ga.scrub(r.out), err: ga.scrub(r.err) };
    },
  };
}

function validCwd(cwd) {
  if (typeof cwd !== 'string' || !cwd || !path.isAbsolute(cwd)) return false;
  try { return fs.statSync(cwd).isDirectory(); } catch (_) { return false; }
}

function prNumber(number) {
  const n = Number(number);
  return Number.isInteger(n) && n > 0 && n < 1e9 ? n : 0;
}

const hostError = (r, host) => (r && r.data && (r.data.message || r.data.error)) ? String(r.data.message || r.data.error) : `${host} answered ${(r && r.status) || 'nothing'}`;

// Hunt 58: `wantRepo` ("owner/repo") picks the remote whose URL is that repository. A BugBot review of
// upstream PR #N used to post through `origin` (the user's fork), on the fork's PR #N or an unrelated one.
async function context(cwd, d, wantRepo = '') {
  if (!validCwd(cwd)) return { error: 'Open a project folder first.' };
  const info = await d.remoteInfo(cwd);
  if (!info || !info.origin) return { error: 'This project has no remote yet.' };
  let remote = info.origin;
  const want = String(wantRepo || '').trim().replace(/\.git$/i, '').toLowerCase();
  if (want) {
    const list = Array.isArray(info.remotes) && info.remotes.length ? info.remotes : [info.origin];
    remote = list.find((r) => r && String(d.repoPathOf(r.url) || '').replace(/\.git$/i, '').toLowerCase() === want) || null;
    if (!remote) return { error: `No remote of this folder is ${wantRepo}; nothing was posted.` };
  }
  const acct = d.accountFor(remote.host);
  if (!acct) return { error: `Sign in to ${remote.host || 'your git host'} (Settings → Git accounts) to review pull requests.` };
  if (acct.kind !== 'github' && acct.kind !== 'gitlab') return { error: `Pull request review works with GitHub and GitLab; ${remote.host} is ${acct.kind}.` };
  const repo = d.repoPathOf(remote.url);
  if (!repo) return { error: 'Could not read the repository from the remote URL.' };
  return { info, remote, acct, repo, enc: encodeURIComponent(repo) };
}

function shapeGithubPr(p) {
  const head = p.head || {};
  const base = p.base || {};
  const headRepo = head.repo && head.repo.full_name;
  const baseRepo = base.repo && base.repo.full_name;
  return {
    number: p.number,
    title: p.title || '',
    author: (p.user && p.user.login) || '',
    head: head.ref || '',
    base: base.ref || '',
    sha: head.sha || '',
    url: p.html_url || '',
    draft: Boolean(p.draft),
    fork: !headRepo || (Boolean(baseRepo) && headRepo !== baseRepo), // a deleted fork has no head repo
    updatedAt: p.updated_at || '',
  };
}

function shapeGitlabMr(m) {
  return {
    number: m.iid,
    title: m.title || '',
    author: (m.author && m.author.username) || '',
    head: m.source_branch || '',
    base: m.target_branch || '',
    sha: m.sha || (m.diff_refs && m.diff_refs.head_sha) || '',
    url: m.web_url || '',
    draft: Boolean(m.draft || m.work_in_progress),
    fork: m.source_project_id != null && m.target_project_id != null && m.source_project_id !== m.target_project_id,
    updatedAt: m.updated_at || '',
  };
}

/** Open pull requests (merge requests on GitLab), most recently updated first. */
async function listOpenPrs(cwd, d = deps()) {
  const c = await context(cwd, d);
  if (c.error) return { ok: false, error: c.error };
  if (c.acct.kind === 'gitlab') {
    const r = await d.api(c.acct, 'GET', `/projects/${c.enc}/merge_requests?state=opened&per_page=${MAX_PRS}&order_by=updated_at`);
    if (!r.ok) return { ok: false, error: hostError(r, 'GitLab') };
    return { ok: true, host: 'gitlab', repo: c.repo, prs: (Array.isArray(r.data) ? r.data : []).map(shapeGitlabMr) };
  }
  const r = await d.api(c.acct, 'GET', `/repos/${c.repo}/pulls?state=open&per_page=${MAX_PRS}&sort=updated&direction=desc`);
  if (!r.ok) return { ok: false, error: hostError(r, 'GitHub') };
  return { ok: true, host: 'github', repo: c.repo, prs: (Array.isArray(r.data) ? r.data : []).map(shapeGithubPr) };
}

/** A host patch (hunks from "@@" on) as Review lines: [{ type: add|del|ctx, oldLine, newLine, text }]. */
function patchLines(patch) {
  const lines = [];
  let oldLn = 1;
  let newLn = 1;
  let inHunk = false;
  for (const line of String(patch || '').split('\n')) {
    const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hm) { oldLn = parseInt(hm[1], 10) || 1; newLn = parseInt(hm[2], 10) || 1; inHunk = true; continue; }
    if (!inHunk || line === '\\ No newline at end of file') continue;
    const ch = line[0];
    const text = line.slice(1);
    if (ch === '+') lines.push({ type: 'add', oldLine: null, newLine: newLn++, text });
    else if (ch === '-') lines.push({ type: 'del', oldLine: oldLn++, newLine: null, text });
    else if (ch === ' ') lines.push({ type: 'ctx', oldLine: oldLn++, newLine: newLn++, text });
  }
  return lines;
}

function shapeFile({ relPath, oldPath, status, patch, added, removed }) {
  const lines = patchLines(patch);
  const a = lines.filter((l) => l.type === 'add').length;
  const r = lines.filter((l) => l.type === 'del').length;
  return {
    path: relPath,
    relPath,
    oldPath: oldPath && oldPath !== relPath ? oldPath : '',
    status,
    added: Number.isFinite(added) ? added : a,
    removed: Number.isFinite(removed) ? removed : r,
    lines,
    noPatch: !patch, // binary or too large for the host to show
  };
}

const GH_STATUS = { added: 'added', removed: 'deleted', modified: 'modified', renamed: 'renamed', copied: 'added', changed: 'modified', unchanged: 'modified' };

/** The pull request's changed files with their patches, in the Review pane's shape. */
async function prFiles(cwd, number, d = deps(), { repo: wantRepo = '' } = {}) {
  const c = await context(cwd, d, wantRepo);
  if (c.error) return { ok: false, error: c.error };
  const n = prNumber(number);
  if (!n) return { ok: false, error: 'Which pull request? (number missing)' };
  const files = [];
  let truncated = false;
  if (c.acct.kind === 'gitlab') {
    let page = 1;
    let usedDiffs = true;
    for (; page <= MAX_FILE_PAGES; page++) {
      const r = await d.api(c.acct, 'GET', `/projects/${c.enc}/merge_requests/${n}/diffs?page=${page}&per_page=100`);
      if (!r.ok) {
        if (page === 1) { usedDiffs = false; break; }
        return { ok: false, error: hostError(r, 'GitLab') };
      }
      const list = Array.isArray(r.data) ? r.data : [];
      for (const f of list) files.push(gitlabFile(f));
      if (list.length < 100) break;
    }
    if (page > MAX_FILE_PAGES) truncated = true;
    if (!usedDiffs) {
      // GitLab before 15.7: /changes (one call, the host caps the list itself).
      const r = await d.api(c.acct, 'GET', `/projects/${c.enc}/merge_requests/${n}/changes`);
      if (!r.ok) return { ok: false, error: hostError(r, 'GitLab') };
      for (const f of (r.data && r.data.changes) || []) files.push(gitlabFile(f));
      truncated = Boolean(r.data && r.data.overflow);
    }
    return { ok: true, host: 'gitlab', number: n, files, truncated };
  }
  let page = 1;
  for (; page <= MAX_FILE_PAGES; page++) {
    const r = await d.api(c.acct, 'GET', `/repos/${c.repo}/pulls/${n}/files?per_page=100&page=${page}`);
    if (!r.ok) return { ok: false, error: hostError(r, 'GitHub') };
    const list = Array.isArray(r.data) ? r.data : [];
    for (const f of list) {
      files.push(shapeFile({ relPath: f.filename, oldPath: f.previous_filename || '', status: GH_STATUS[f.status] || 'modified', patch: f.patch || '', added: Number(f.additions), removed: Number(f.deletions) }));
    }
    if (list.length < 100) break;
  }
  if (page > MAX_FILE_PAGES) truncated = true;
  return { ok: true, host: 'github', number: n, files, truncated };
}

function gitlabFile(f) {
  const status = f.new_file ? 'added' : f.deleted_file ? 'deleted' : f.renamed_file ? 'renamed' : 'modified';
  return shapeFile({ relPath: f.deleted_file ? (f.old_path || f.new_path) : (f.new_path || f.old_path), oldPath: f.old_path || '', status, patch: f.diff || '' });
}

function kindOf(host, acct) {
  if (acct && (acct.kind === 'github' || acct.kind === 'gitlab')) return acct.kind;
  if (/(^|\.)github\.com$/i.test(host)) return 'github';
  if (/gitlab/i.test(host)) return 'gitlab';
  return '';
}

function parseWorktrees(porcelain) {
  const out = [];
  let cur = null;
  for (const line of String(porcelain || '').split('\n')) {
    if (line.startsWith('worktree ')) { cur = { path: line.slice(9).trim(), branch: '' }; out.push(cur); }
    else if (cur && line.startsWith('branch ')) cur.branch = line.slice(7).trim();
  }
  return out;
}

/**
 * Fetch the pull request's head (refs/pull/N/head on GitHub, refs/merge-requests/N/head on GitLab) into
 * refs/akron/pr/N and give it its own worktree on branch akron-pr-N, next to the repository
 * (<repo>-akron-pr-N, as Settings → Worktrees names them). An existing worktree for it is reused and
 * fast-forwarded when it can be (local commits there are kept). The current checkout is never touched.
 */
async function checkoutPr(cwd, number, d = deps()) {
  if (!validCwd(cwd)) return { ok: false, error: 'Open a project folder first.' };
  const n = prNumber(number);
  if (!n) return { ok: false, error: 'Which pull request? (number missing)' };
  const info = await d.remoteInfo(cwd);
  if (!info || !info.origin) return { ok: false, error: 'This project has no remote yet.' };
  const kind = kindOf(info.origin.host, d.accountFor(info.origin.host));
  if (!kind) return { ok: false, error: `Checking out pull requests works with GitHub and GitLab; ${info.origin.host || 'this host'} is neither.` };
  const remote = /^[\w.-]+$/.test(String(info.origin.name || '')) ? info.origin.name : 'origin';
  const top = await d.git(cwd, ['rev-parse', '--show-toplevel'], 10000);
  if (!top.ok || !top.out) return { ok: false, error: 'This folder is not a git repository.' };
  const root = top.out;
  const ref = `refs/akron/pr/${n}`;
  const src = kind === 'gitlab' ? `refs/merge-requests/${n}/head` : `refs/pull/${n}/head`;
  const f = await d.git(root, ['fetch', '--no-tags', remote, `+${src}:${ref}`], 180000);
  if (!f.ok) return { ok: false, error: `Could not fetch ${kind === 'gitlab' ? 'merge request !' : 'pull request #'}${n}: ${String(f.err || f.out).split('\n').slice(-2).join(' ')}` };
  const branch = `akron-pr-${n}`;
  await d.git(root, ['worktree', 'prune'], 30000); // forget worktrees whose folders were deleted
  const list = await d.git(root, ['worktree', 'list', '--porcelain'], 10000);
  const existing = parseWorktrees(list.ok ? list.out : '').find((w) => w.branch === `refs/heads/${branch}`);
  if (existing && fs.existsSync(existing.path)) {
    const ff = await d.git(existing.path, ['merge', '--ff-only', ref], 60000);
    return { ok: true, path: existing.path, branch, reused: true, updated: ff.ok, message: ff.ok ? `Worktree for #${n} is up to date.` : `Reused the worktree for #${n}; it has local changes, so it was left as it is.` };
  }
  const dest = path.join(path.dirname(root), `${path.basename(root)}-${branch}`);
  if (fs.existsSync(dest)) return { ok: false, error: `${dest} already exists and is not this pull request's worktree. Move it away and try again.` };
  const has = await d.git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], 10000);
  const add = has.ok
    ? await d.git(root, ['worktree', 'add', dest, branch], 180000)
    : await d.git(root, ['worktree', 'add', '-b', branch, dest, ref], 180000);
  if (!add.ok) return { ok: false, error: `Could not create the worktree: ${String(add.err || add.out).split('\n').slice(-2).join(' ')}` };
  if (has.ok) await d.git(dest, ['merge', '--ff-only', ref], 60000);
  return { ok: true, path: dest, branch, reused: false, message: `Checked out #${n} in ${dest}.` };
}

/** Check the review before anything goes to the host. Returns an error string or ''. */
function validateReview({ event, body, comments }) {
  if (!EVENTS.includes(event)) return `Unknown review action "${String(event).slice(0, 40)}". Use Approve, Request changes or Comment.`;
  if (body != null && typeof body !== 'string') return 'The review summary must be text.';
  const text = String(body || '');
  if (text.length > MAX_BODY) return `The review summary is too long (${text.length} characters; the limit is ${MAX_BODY}).`;
  if (!Array.isArray(comments)) return 'Comments must be a list.';
  if (comments.length > MAX_COMMENTS) return `Too many comments (${comments.length}; the limit is ${MAX_COMMENTS}).`;
  for (const cm of comments) {
    if (!cm || typeof cm.path !== 'string' || !cm.path) return 'Each comment needs a file.';
    if (typeof cm.body !== 'string' || !cm.body.trim()) return `A comment on ${cm.path} is empty.`;
    if (cm.body.length > MAX_BODY) return `A comment on ${cm.path} is too long.`;
    if (cm.line != null && !(Number.isInteger(Number(cm.line)) && Number(cm.line) > 0)) return `A comment on ${cm.path} has a bad line number.`;
    if (cm.side != null && cm.side !== 'LEFT' && cm.side !== 'RIGHT') return `A comment on ${cm.path} has a bad side (LEFT or RIGHT).`;
  }
  if ((event === 'REQUEST_CHANGES' || event === 'COMMENT') && !text.trim() && !comments.length) return event === 'COMMENT' ? 'Write a comment first.' : 'Say what should change.';
  // GitHub needs a summary for "request changes" unless the review holds line comments; file-level
  // comments go separately, so they do not count (hunt, 12 Dec 2026: a 422 lost every comment).
  if (event === 'REQUEST_CHANGES' && !text.trim() && !comments.some((cm) => cm && cm.line != null)) return 'Say what should change (a short summary), or comment on a line.';
  return '';
}

/** Each comment checked against the pull request's files: the path must be one of them, the line in its diff. */
function checkComments(comments, files) {
  const byPath = new Map(files.map((f) => [f.relPath, f]));
  const out = [];
  for (const cm of comments) {
    const file = byPath.get(cm.path);
    if (!file) return { error: `${cm.path} is not one of this pull request's files.` };
    const side = cm.side || 'RIGHT';
    const line = cm.line != null ? Number(cm.line) : null;
    let at = null;
    if (line != null) {
      at = (file.lines || []).find((l) => (side === 'LEFT' ? l.oldLine === line : l.newLine === line));
      if (!at) return { error: `Line ${line} of ${cm.path} is not in this pull request's diff.` };
    }
    out.push({ path: cm.path, line, side, body: cm.body.trim(), file, at });
  }
  return { comments: out };
}

/**
 * Post a review: event APPROVE | REQUEST_CHANGES | COMMENT, a summary and inline comments
 * [{ path, line, side: LEFT|RIGHT, body }]. A comment without a line is posted on the file
 * (GitHub subject_type "file"; on GitLab a note that names the file).
 */
async function postReview(cwd, number, review = {}, d = deps()) {
  const n = prNumber(number);
  if (!n) return { ok: false, error: 'Which pull request? (number missing)' };
  const event = String((review && review.event) || '');
  const comments = review && review.comments != null ? review.comments : [];
  const bad = validateReview({ event, body: review && review.body, comments });
  if (bad) return { ok: false, error: bad };
  const body = String((review && review.body) || '').trim();
  const wantRepo = String((review && review.repo) || '');
  const c = await context(cwd, d, wantRepo);
  if (c.error) return { ok: false, error: c.error };
  const filesRes = await prFiles(cwd, n, d, { repo: wantRepo });
  if (!filesRes.ok) return filesRes;
  const checked = checkComments(comments, filesRes.files);
  if (checked.error) return { ok: false, error: checked.error };
  const items = checked.comments;

  if (c.acct.kind === 'gitlab') {
    const mr = await d.api(c.acct, 'GET', `/projects/${c.enc}/merge_requests/${n}`);
    if (!mr.ok || !mr.data) return { ok: false, error: hostError(mr, 'GitLab') };
    const refs = mr.data.diff_refs || {};
    if (!refs.head_sha || !refs.base_sha) return { ok: false, error: 'GitLab did not say which commit the merge request is at (missing sha); try again in a moment.' };
    const errors = [];
    let posted = 0;
    for (const it of items) {
      let r;
      if (it.line == null) {
        r = await d.api(c.acct, 'POST', `/projects/${c.enc}/merge_requests/${n}/notes`, { body: `**${it.path}**\n\n${it.body}` });
      } else {
        const position = { position_type: 'text', base_sha: refs.base_sha, start_sha: refs.start_sha || refs.base_sha, head_sha: refs.head_sha, old_path: it.file.oldPath || it.path, new_path: it.path };
        if (it.at && it.at.oldLine != null) position.old_line = it.at.oldLine;
        if (it.at && it.at.newLine != null) position.new_line = it.at.newLine;
        r = await d.api(c.acct, 'POST', `/projects/${c.enc}/merge_requests/${n}/discussions`, { body: it.body, position });
      }
      if (r.ok) posted++; else errors.push(`${it.path}${it.line ? ':' + it.line : ''}: ${hostError(r, 'GitLab')}`);
    }
    if (body || event === 'REQUEST_CHANGES') {
      const text = event === 'REQUEST_CHANGES' ? `**Changes requested**${body ? '\n\n' + body : ''}` : body;
      const r = await d.api(c.acct, 'POST', `/projects/${c.enc}/merge_requests/${n}/notes`, { body: text });
      if (!r.ok) errors.push('summary: ' + hostError(r, 'GitLab'));
    }
    if (event === 'APPROVE') {
      const r = await d.api(c.acct, 'POST', `/projects/${c.enc}/merge_requests/${n}/approve`, { sha: refs.head_sha });
      if (!r.ok) errors.push('approve: ' + hostError(r, 'GitLab'));
    }
    if (errors.length) return { ok: false, error: `Part of the review did not post: ${errors.slice(0, 3).join('; ')}`, posted };
    return { ok: true, message: `${event === 'APPROVE' ? 'Approved' : event === 'REQUEST_CHANGES' ? 'Requested changes on' : 'Commented on'} !${n}${posted ? ` with ${posted} ${posted === 1 ? 'comment' : 'comments'}` : ''}.` };
  }

  const pr = await d.api(c.acct, 'GET', `/repos/${c.repo}/pulls/${n}`);
  if (!pr.ok || !pr.data) return { ok: false, error: hostError(pr, 'GitHub') };
  const sha = pr.data.head && pr.data.head.sha;
  if (!sha) return { ok: false, error: 'GitHub did not say which commit the pull request is at (missing sha); try again in a moment.' };
  const payload = { commit_id: sha, event };
  if (body) payload.body = body;
  const inline = items.filter((it) => it.line != null).map((it) => ({ path: it.path, line: it.line, side: it.side, body: it.body }));
  if (inline.length) payload.comments = inline;
  // A "comment" review with no summary and no line comments would be refused (422); post only the file comments.
  const r = event === 'COMMENT' && !body && !inline.length ? { ok: true, data: {} } : await d.api(c.acct, 'POST', `/repos/${c.repo}/pulls/${n}/reviews`, payload);
  if (!r.ok) {
    const e = r.data || {};
    const detail = Array.isArray(e.errors) && e.errors.length ? ': ' + e.errors.map((x) => (typeof x === 'string' ? x : x.message || x.code || '')).filter(Boolean).join('; ') : '';
    return { ok: false, error: hostError(r, 'GitHub') + detail };
  }
  // Comments on a whole file go separately (a review can only hold line comments).
  const errors = [];
  for (const it of items.filter((x) => x.line == null)) {
    const fr = await d.api(c.acct, 'POST', `/repos/${c.repo}/pulls/${n}/comments`, { body: it.body, commit_id: sha, path: it.path, subject_type: 'file' });
    if (!fr.ok) errors.push(`${it.path}: ${hostError(fr, 'GitHub')}`);
  }
  const total = items.length;
  const msg = `${event === 'APPROVE' ? 'Approved' : event === 'REQUEST_CHANGES' ? 'Requested changes on' : 'Commented on'} #${n}${total ? ` with ${total} ${total === 1 ? 'comment' : 'comments'}` : ''}.`;
  if (errors.length) return { ok: false, error: `The review posted, but some file comments did not: ${errors.slice(0, 3).join('; ')}`, reviewUrl: (r.data && r.data.html_url) || '' };
  return { ok: true, message: msg, reviewUrl: (r.data && r.data.html_url) || '' };
}

function register(ipcMain) {
  const ws = require('./window-security');
  const clean = (s) => { try { return require('./git-accounts').scrub(s); } catch (_) { return String(s || ''); } };
  const h = (name, fn) => ipcMain.handle(name, async (e, p) => {
    if (!ws.isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
    try { return await fn(p && typeof p === 'object' ? p : {}); } catch (err) { return { ok: false, error: clean(String((err && err.message) || err)) }; }
  });
  h('pr:list', (p) => listOpenPrs(p.cwd));
  h('pr:files', (p) => prFiles(p.cwd, p.number));
  h('pr:checkout', (p) => checkoutPr(p.cwd, p.number));
  h('pr:postReview', (p) => postReview(p.cwd, p.number, { event: p.event, body: p.body, comments: p.comments }));
}

module.exports = { register, listOpenPrs, prFiles, checkoutPr, postReview, patchLines, validateReview, parseWorktrees, runGit, EVENTS, MAX_BODY, MAX_COMMENTS };
