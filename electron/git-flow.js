'use strict';
// Issue → agent → pull request (item 36; Emdash, Cursor, Copilot and Devin
// take an issue to a merged change without leaving the app).
//
// Akron already signs in to GitHub and GitLab (git-accounts.js) and opens pull
// requests. This adds the rest of the loop, through the same accounts and the
// hosts' official REST APIs:
//   - the project's open issues, so one click starts an agent on an issue;
//   - the current branch's pull request with its CI checks;
//   - merging it (squash by default), only when the user presses Merge.

const MAX_ISSUES = 30;

function deps() {
  const ga = require('./git-accounts');
  return { remoteInfo: ga.remoteInfo, repoPathOf: ga.repoPathOf, accountFor: ga.accountForHost, api: ga.api };
}

async function context(cwd, d) {
  const info = await d.remoteInfo(cwd);
  if (!info || !info.origin) return { error: 'This project has no remote yet.' };
  const acct = d.accountFor(info.origin.host);
  if (!acct) return { error: `Sign in to ${info.origin.host} (Settings → Git accounts) to see issues and pull requests.` };
  if (acct.kind !== 'github' && acct.kind !== 'gitlab') return { error: `Issues and pull requests work with GitHub and GitLab; ${info.origin.host} is ${acct.kind}.` };
  const repo = d.repoPathOf(info.origin.url);
  if (!repo) return { error: 'Could not read the repository from the remote URL.' };
  return { info, acct, repo, enc: encodeURIComponent(repo) };
}

/** Open issues (not pull requests), newest first. */
async function listIssues(cwd, { limit = 20 } = {}, d = deps()) {
  const c = await context(cwd, d);
  if (c.error) return { ok: false, error: c.error };
  const n = Math.max(1, Math.min(Number(limit) || 20, MAX_ISSUES));
  if (c.acct.kind === 'gitlab') {
    const r = await d.api(c.acct, 'GET', `/projects/${c.enc}/issues?state=opened&per_page=${n}&order_by=updated_at`);
    if (!r.ok) return { ok: false, error: (r.data && r.data.message) || `GitLab answered ${r.status}` };
    return { ok: true, host: 'gitlab', repo: c.repo, issues: (r.data || []).map((i) => ({ number: i.iid, title: i.title || '', body: String(i.description || ''), url: i.web_url || '', labels: (i.labels || []).map(String), author: (i.author && i.author.username) || '' })) };
  }
  const r = await d.api(c.acct, 'GET', `/repos/${c.repo}/issues?state=open&per_page=${n}&sort=updated`);
  if (!r.ok) return { ok: false, error: (r.data && r.data.message) || `GitHub answered ${r.status}` };
  return { ok: true, host: 'github', repo: c.repo, issues: (r.data || []).filter((i) => !i.pull_request).map((i) => ({ number: i.number, title: i.title || '', body: String(i.body || ''), url: i.html_url || '', labels: (i.labels || []).map((l) => (typeof l === 'string' ? l : l.name)).filter(Boolean), author: (i.user && i.user.login) || '' })) };
}

/** One word per check: passed, failed, running, skipped. */
function checkState(status, conclusion) {
  const s = String(status || '').toLowerCase();
  const c = String(conclusion || '').toLowerCase();
  // GitHub check runs: status queued|in_progress|completed + a conclusion. Commit
  // statuses and GitLab pipelines: one state word. Known end states first.
  if (['success', 'neutral'].includes(c) || ['success', 'passed'].includes(s)) return 'passed';
  if (['skipped'].includes(c) || ['skipped', 'manual'].includes(s)) return 'skipped';
  if (['failure', 'timed_out', 'cancelled', 'action_required', 'startup_failure', 'stale'].includes(c) || ['failed', 'failure', 'error', 'canceled'].includes(s)) return 'failed';
  if (['pending', 'queued', 'in_progress', 'running', 'created', 'waiting_for_resource', 'preparing', 'scheduled'].includes(s)) return 'running';
  if (s && s !== 'completed' && !c) return 'running';
  return c || s || 'unknown';
}

function summarize(checks) {
  const n = { passed: 0, failed: 0, running: 0, skipped: 0 };
  for (const ch of checks) if (n[ch.state] != null) n[ch.state]++;
  const overall = n.failed ? 'failed' : n.running ? 'running' : checks.length ? 'passed' : 'none';
  return { ...n, total: checks.length, overall };
}

/** The open pull request for the current branch, with its CI checks. */
async function prStatus(cwd, d = deps()) {
  const c = await context(cwd, d);
  if (c.error) return { ok: false, error: c.error };
  const branch = c.info.branch;
  if (!branch || branch === 'HEAD') return { ok: true, pr: null, reason: 'not on a branch' };
  if (c.acct.kind === 'gitlab') {
    const r = await d.api(c.acct, 'GET', `/projects/${c.enc}/merge_requests?state=opened&source_branch=${encodeURIComponent(branch)}`);
    const mr = r.ok && Array.isArray(r.data) ? r.data[0] : null;
    if (!mr) return { ok: true, pr: null, branch };
    const p = await d.api(c.acct, 'GET', `/projects/${c.enc}/merge_requests/${mr.iid}/pipelines`);
    const pipe = p.ok && Array.isArray(p.data) ? p.data[0] : null;
    const checks = pipe ? [{ name: `pipeline #${pipe.id}`, state: checkState(pipe.status), url: pipe.web_url || '' }] : [];
    return { ok: true, branch, pr: { number: mr.iid, title: mr.title, url: mr.web_url, draft: Boolean(mr.draft || mr.work_in_progress), mergeable: mr.merge_status === 'can_be_merged', kind: 'merge request' }, checks, summary: summarize(checks) };
  }
  const owner = c.repo.split('/')[0];
  const r = await d.api(c.acct, 'GET', `/repos/${c.repo}/pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  const pr = r.ok && Array.isArray(r.data) ? r.data[0] : null;
  if (!pr) return { ok: true, pr: null, branch };
  const sha = pr.head && pr.head.sha;
  const [runs, st, one, reviews] = await Promise.all([
    d.api(c.acct, 'GET', `/repos/${c.repo}/commits/${sha}/check-runs?per_page=50`),
    d.api(c.acct, 'GET', `/repos/${c.repo}/commits/${sha}/status`),
    d.api(c.acct, 'GET', `/repos/${c.repo}/pulls/${pr.number}`),
    d.api(c.acct, 'GET', `/repos/${c.repo}/pulls/${pr.number}/reviews?per_page=50`),
  ]);
  // Item 46b: how much review feedback waits (inline comments + reviews asking for changes).
  const full = one && one.ok && one.data ? one.data : {};
  const changesRequested = latestReviewStates((reviews && reviews.ok && reviews.data) || []).filter((x) => x === 'CHANGES_REQUESTED').length;
  const feedback = { reviewComments: Number(full.review_comments) || 0, comments: Number(full.comments) || 0, changesRequested };
  const checks = [];
  for (const cr of (runs.ok && runs.data && runs.data.check_runs) || []) checks.push({ name: cr.name, state: checkState(cr.status, cr.conclusion), url: cr.html_url || '' });
  for (const s of (st.ok && st.data && st.data.statuses) || []) checks.push({ name: s.context, state: checkState(s.state), url: s.target_url || '' });
  return { ok: true, branch, pr: { number: pr.number, title: pr.title, url: pr.html_url, draft: Boolean(pr.draft), mergeable: full.mergeable !== false && pr.mergeable !== false, kind: 'pull request' }, checks, summary: summarize(checks), feedback };
}

/** Each reviewer's latest review state (a later approval replaces an earlier request for changes). */
function latestReviewStates(reviews) {
  const by = new Map();
  for (const r of Array.isArray(reviews) ? reviews : []) {
    const who = (r && r.user && r.user.login) || '';
    const st = String((r && r.state) || '');
    if (!who || st === 'COMMENTED' || st === 'PENDING') continue;
    by.set(who, st);
  }
  return [...by.values()];
}

const clip = (t, n) => { const x = String(t || '').replace(/\r/g, '').trim(); return x.length > n ? x.slice(0, n) + '…' : x; };

/**
 * Item 46b: what a pull request's failing checks and reviewers say, for "Fix with agent":
 * the failed checks with their summary and annotations, the inline review comments, the reviews
 * that ask for changes and the conversation comments. Bots' comments are kept (CI bots explain
 * failures); everything is clipped so the instructions stay short.
 */
async function prFeedback(cwd, { number } = {}, d = deps()) {
  const c = await context(cwd, d);
  if (c.error) return { ok: false, error: c.error };
  const n = Number(number);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, error: 'Which pull request? (number missing)' };
  const failed = [];
  const comments = [];
  if (c.acct.kind === 'gitlab') {
    const [mr, notes, pipes] = await Promise.all([
      d.api(c.acct, 'GET', `/projects/${c.enc}/merge_requests/${n}`),
      d.api(c.acct, 'GET', `/projects/${c.enc}/merge_requests/${n}/notes?per_page=50&sort=asc`),
      d.api(c.acct, 'GET', `/projects/${c.enc}/merge_requests/${n}/pipelines`),
    ]);
    const pipe = pipes.ok && Array.isArray(pipes.data) ? pipes.data[0] : null;
    if (pipe) {
      const jobs = await d.api(c.acct, 'GET', `/projects/${c.enc}/pipelines/${pipe.id}/jobs?scope[]=failed&per_page=20`);
      for (const j of (jobs.ok && jobs.data) || []) failed.push({ name: j.name || `job ${j.id}`, summary: clip(j.failure_reason || '', 400), url: j.web_url || '', annotations: [] });
    }
    for (const nt of (notes.ok && notes.data) || []) {
      if (nt.system) continue;
      const pos = nt.position || {};
      comments.push({ kind: pos.new_path ? 'inline' : 'comment', author: (nt.author && nt.author.username) || '', path: pos.new_path || '', line: pos.new_line || null, body: clip(nt.body, 1200) });
    }
    const m = mr.ok && mr.data ? mr.data : {};
    return { ok: true, host: 'gitlab', pr: { number: n, title: m.title || '', url: m.web_url || '', branch: m.source_branch || '' }, failed, comments };
  }
  const one = await d.api(c.acct, 'GET', `/repos/${c.repo}/pulls/${n}`);
  if (!one.ok || !one.data) return { ok: false, error: (one.data && one.data.message) || `GitHub answered ${one.status}` };
  const pr = one.data;
  const sha = pr.head && pr.head.sha;
  const [runs, st, reviews, inline, convo] = await Promise.all([
    d.api(c.acct, 'GET', `/repos/${c.repo}/commits/${sha}/check-runs?per_page=50`),
    d.api(c.acct, 'GET', `/repos/${c.repo}/commits/${sha}/status`),
    d.api(c.acct, 'GET', `/repos/${c.repo}/pulls/${n}/reviews?per_page=50`),
    d.api(c.acct, 'GET', `/repos/${c.repo}/pulls/${n}/comments?per_page=50`),
    d.api(c.acct, 'GET', `/repos/${c.repo}/issues/${n}/comments?per_page=30`),
  ]);
  const badRuns = ((runs.ok && runs.data && runs.data.check_runs) || []).filter((cr) => checkState(cr.status, cr.conclusion) === 'failed');
  for (const cr of badRuns.slice(0, 6)) {
    const out = cr.output || {};
    let annotations = [];
    if (out.annotations_count) {
      const a = await d.api(c.acct, 'GET', `/repos/${c.repo}/check-runs/${cr.id}/annotations?per_page=20`);
      annotations = ((a.ok && a.data) || []).slice(0, 12).map((x) => ({ path: x.path || '', line: x.start_line || null, level: x.annotation_level || '', message: clip(x.message, 300) }));
    }
    failed.push({ name: cr.name, summary: clip([out.title, out.summary].filter(Boolean).join(': '), 600), url: cr.html_url || '', annotations });
  }
  for (const s2 of (st.ok && st.data && st.data.statuses) || []) {
    if (checkState(s2.state) === 'failed') failed.push({ name: s2.context, summary: clip(s2.description, 300), url: s2.target_url || '', annotations: [] });
  }
  for (const r of (reviews.ok && reviews.data) || []) {
    if (r.body && String(r.body).trim() && r.state !== 'PENDING') comments.push({ kind: r.state === 'CHANGES_REQUESTED' ? 'changes requested' : 'review', author: (r.user && r.user.login) || '', path: '', line: null, body: clip(r.body, 1200) });
  }
  for (const x of (inline.ok && inline.data) || []) comments.push({ kind: 'inline', author: (x.user && x.user.login) || '', path: x.path || '', line: x.line || x.original_line || null, body: clip(x.body, 1200) });
  for (const x of (convo.ok && convo.data) || []) comments.push({ kind: 'comment', author: (x.user && x.user.login) || '', path: '', line: null, body: clip(x.body, 1200) });
  return { ok: true, host: 'github', pr: { number: n, title: pr.title || '', url: pr.html_url || '', branch: (pr.head && pr.head.ref) || '' }, failed, comments: comments.slice(0, 40) };
}

/** Merge the pull request (squash unless told otherwise). Only ever called from the user's Merge button. */
async function mergePr(cwd, { number, method = 'squash' } = {}, d = deps()) {
  const c = await context(cwd, d);
  if (c.error) return { ok: false, error: c.error };
  const n = Number(number);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, error: 'Which pull request? (number missing)' };
  const how = ['squash', 'merge', 'rebase'].includes(method) ? method : 'squash';
  const r = c.acct.kind === 'gitlab'
    ? await d.api(c.acct, 'PUT', `/projects/${c.enc}/merge_requests/${n}/merge`, { squash: how === 'squash' })
    : await d.api(c.acct, 'PUT', `/repos/${c.repo}/pulls/${n}/merge`, { merge_method: how });
  if (!r.ok) return { ok: false, error: (r.data && (r.data.message || r.data.error)) || `The host answered ${r.status}` };
  return { ok: true, message: `Merged #${n} (${how}).` };
}

/**
 * Item 46d: GitHub / GitLab events since a time, for Automations' "GitHub event" trigger (polled, so
 * it works without a public address). Kinds: issue_opened, pr_comment, ci_failed.
 * Returns [{ kind, id, at, title, url, author, body, branch }] oldest first.
 */
async function repoEvents(cwd, { kinds = [], since = 0 } = {}, d = deps()) {
  const c = await context(cwd, d);
  if (c.error) return { ok: false, error: c.error };
  const want = new Set((Array.isArray(kinds) ? kinds : []).map(String));
  const sinceMs = Number(since) || 0;
  const iso = new Date(sinceMs || Date.now() - 3600 * 1000).toISOString();
  const after = (t) => Date.parse(t || 0) > sinceMs;
  const out = [];
  if (c.acct.kind === 'gitlab') {
    if (want.has('issue_opened')) {
      const r = await d.api(c.acct, 'GET', `/projects/${c.enc}/issues?state=opened&created_after=${encodeURIComponent(iso)}&per_page=20`);
      for (const i of (r.ok && r.data) || []) if (after(i.created_at)) out.push({ kind: 'issue_opened', id: `i${i.id}`, at: Date.parse(i.created_at), title: `Issue #${i.iid}: ${i.title || ''}`, url: i.web_url || '', author: (i.author && i.author.username) || '', body: clip(i.description, 2000), branch: '' });
    }
    if (want.has('pr_comment')) {
      const r = await d.api(c.acct, 'GET', `/projects/${c.enc}/events?action=commented&after=${iso.slice(0, 10)}&per_page=50`);
      for (const e of (r.ok && r.data) || []) {
        const n = e.note || {};
        if (n.noteable_type !== 'MergeRequest' || n.system || !after(e.created_at)) continue;
        out.push({ kind: 'pr_comment', id: `n${n.id || e.id}`, at: Date.parse(e.created_at), title: `Comment on merge request !${n.noteable_iid || ''}`, url: '', author: (e.author && e.author.username) || '', body: clip(n.body, 2000), branch: '' });
      }
    }
    if (want.has('ci_failed')) {
      const r = await d.api(c.acct, 'GET', `/projects/${c.enc}/pipelines?status=failed&updated_after=${encodeURIComponent(iso)}&per_page=10`);
      for (const p2 of (r.ok && r.data) || []) if (after(p2.updated_at)) out.push({ kind: 'ci_failed', id: `p${p2.id}`, at: Date.parse(p2.updated_at), title: `Pipeline #${p2.id} failed on ${p2.ref || ''}`, url: p2.web_url || '', author: '', body: '', branch: p2.ref || '' });
    }
  } else {
    if (want.has('issue_opened')) {
      const r = await d.api(c.acct, 'GET', `/repos/${c.repo}/issues?state=open&sort=created&direction=desc&since=${encodeURIComponent(iso)}&per_page=20`);
      for (const i of (r.ok && r.data) || []) if (!i.pull_request && after(i.created_at)) out.push({ kind: 'issue_opened', id: `i${i.id}`, at: Date.parse(i.created_at), title: `Issue #${i.number}: ${i.title || ''}`, url: i.html_url || '', author: (i.user && i.user.login) || '', body: clip(i.body, 2000), branch: '' });
    }
    if (want.has('pr_comment')) {
      const [ic, rc] = await Promise.all([
        d.api(c.acct, 'GET', `/repos/${c.repo}/issues/comments?sort=created&direction=desc&since=${encodeURIComponent(iso)}&per_page=30`),
        d.api(c.acct, 'GET', `/repos/${c.repo}/pulls/comments?sort=created&direction=desc&since=${encodeURIComponent(iso)}&per_page=30`),
      ]);
      for (const x of (ic.ok && ic.data) || []) {
        if (!/\/pull\/\d+/.test(String(x.html_url || '')) || !after(x.created_at)) continue;
        const num = (String(x.html_url).match(/\/pull\/(\d+)/) || [])[1] || '';
        out.push({ kind: 'pr_comment', id: `c${x.id}`, at: Date.parse(x.created_at), title: `Comment on pull request #${num}`, url: x.html_url || '', author: (x.user && x.user.login) || '', body: clip(x.body, 2000), branch: '' });
      }
      for (const x of (rc.ok && rc.data) || []) {
        if (!after(x.created_at)) continue;
        const num = (String(x.pull_request_url || '').match(/\/pulls\/(\d+)/) || [])[1] || '';
        out.push({ kind: 'pr_comment', id: `r${x.id}`, at: Date.parse(x.created_at), title: `Review comment on pull request #${num}${x.path ? ` (${x.path}${x.line ? `:${x.line}` : ''})` : ''}`, url: x.html_url || '', author: (x.user && x.user.login) || '', body: clip(x.body, 2000), branch: '' });
      }
    }
    if (want.has('ci_failed')) {
      const r = await d.api(c.acct, 'GET', `/repos/${c.repo}/actions/runs?status=failure&per_page=10&created=${encodeURIComponent('>=' + iso.slice(0, 10))}`);
      for (const w of (r.ok && r.data && r.data.workflow_runs) || []) {
        const t = w.updated_at || w.created_at;
        if (after(t)) out.push({ kind: 'ci_failed', id: `w${w.id}`, at: Date.parse(t), title: `${w.name || 'Workflow'} failed on ${w.head_branch || ''}`, url: w.html_url || '', author: (w.actor && w.actor.login) || '', body: clip(w.display_title || '', 300), branch: w.head_branch || '' });
      }
    }
  }
  out.sort((a, b) => a.at - b.at);
  return { ok: true, host: c.acct.kind, repo: c.repo, events: out };
}

module.exports = { listIssues, prStatus, mergePr, prFeedback, repoEvents, latestReviewStates, checkState, summarize, MAX_ISSUES };
