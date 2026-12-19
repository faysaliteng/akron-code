// Item 36: one click on an issue starts an agent on it. The instructions name
// the issue, carry its text, and ask for a branch, the tests and a commit that
// closes it; the pull request is then opened, checked and merged from the
// Environment panel (IssuesPrCard).
export function issueBranch(issue) {
  const slug = String((issue && issue.title) || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/, '');
  return `issue-${issue && issue.number}${slug ? '-' + slug : ''}`;
}

export function issuePrompt(issue, host = 'github') {
  if (!issue || !issue.number) return '';
  const kind = host === 'gitlab' ? 'GitLab issue' : 'GitHub issue';
  const body = String(issue.body || '').trim();
  const shown = body.length > 6000 ? `${body.slice(0, 6000)}\n…[the rest is on the issue page]` : body;
  const labels = Array.isArray(issue.labels) && issue.labels.length ? `Labels: ${issue.labels.join(', ')}\n` : '';
  return [
    `Work on ${kind} #${issue.number}: ${issue.title}`,
    issue.url ? issue.url : '',
    labels.trim(),
    shown ? `\n${shown}\n` : '',
    `Make the change on a new branch named ${issueBranch(issue)}, run the project's tests, and commit with a message that ends with "Closes #${issue.number}". Then tell me in a few lines what you changed and how you checked it; I will open the pull request from the Environment panel.`,
  ].filter(Boolean).join('\n');
}

export function checksLine(summary) {
  if (!summary || !summary.total) return 'no checks';
  const parts = [];
  if (summary.passed) parts.push(`${summary.passed} passed`);
  if (summary.failed) parts.push(`${summary.failed} failed`);
  if (summary.running) parts.push(`${summary.running} running`);
  if (summary.skipped) parts.push(`${summary.skipped} skipped`);
  return parts.join(' · ');
}

// Item 46b: "Fix with agent" on the PR card. The instructions carry what the failing checks and the
// reviewers said and ask for fixes on the same branch, the tests, a commit and a push to that branch
// (which re-runs CI). The agent never merges; the card does that, on the user's Merge or auto-merge.
export function prFixPrompt(fb) {
  if (!fb || !fb.pr || !fb.pr.number) return '';
  const kind = fb.host === 'gitlab' ? 'merge request' : 'pull request';
  const lines = [`Fix ${kind} #${fb.pr.number}: ${fb.pr.title || ''}`.trim()];
  if (fb.pr.url) lines.push(fb.pr.url);
  const all = Array.isArray(fb.failed) ? fb.failed : [];
  const failed = all.filter((f) => !f.notCode);
  const comments = Array.isArray(fb.comments) ? fb.comments : [];
  // Checks that never ran the code (CI blocked by billing, no runner) are not the agent's to fix.
  if (!failed.length && !comments.length && all.length) return '';
  if (failed.length) {
    lines.push('', `Failing checks (${failed.length}):`);
    for (const f of failed.slice(0, 6)) {
      lines.push(`- ${f.name}${f.summary ? `: ${f.summary}` : ''}`);
      for (const a of (f.annotations || []).slice(0, 8)) lines.push(`  - ${a.path ? `${a.path}${a.line ? `:${a.line}` : ''} ` : ''}${a.message}`);
    }
  }
  if (comments.length) {
    lines.push('', `Review comments (${comments.length}):`);
    for (const c of comments.slice(0, 20)) {
      const where = c.path ? ` on ${c.path}${c.line ? `:${c.line}` : ''}` : '';
      const age = c.fresh === true ? ', new' : c.fresh === false ? ', before the last commit' : '';
      lines.push(`- ${c.author || 'someone'} (${c.kind}${age})${where}: ${String(c.body || '').replace(/\s+/g, ' ').trim()}`);
    }
  }
  const skipped = all.filter((f) => f.notCode);
  if (skipped.length) lines.push('', `Not a code problem (leave these alone): ${skipped.map((f) => f.name).join(', ')} did not run (${prBlockedReason(fb)}).`);
  if (!failed.length && !comments.length) lines.push('', 'No failing checks or review comments were found; check the pull request page for what is left.');
  lines.push('', `Work on the branch ${fb.pr.branch || 'of this pull request'}: make the fixes${comments.length ? ' (address each comment, or say why not)' : ''}, run the project's tests, commit, and push to the same branch so CI runs again. Do not merge and do not open a new pull request. Then tell me in a few lines what you changed.`);
  return lines.join('\n');
}

// Item 46b: why the failing checks are not the agent's to fix ('' when some are code failures).
export function prBlockedReason(fb) {
  const all = (fb && Array.isArray(fb.failed) ? fb.failed : []).filter((f) => f.notCode);
  if (!all.length) return '';
  const f = all[0];
  const why = (f.annotations || []).map((a) => a.message).find(Boolean) || f.summary || 'the job did not start';
  return String(why).replace(/\s+/g, ' ').trim().slice(0, 300);
}

// Item 46b: auto-merge only when everything is green and nothing waits on a person.
export function autoMergeReady(status) {
  const pr = status && status.pr;
  const sum = status && status.summary;
  const fb = (status && status.feedback) || {};
  if (!pr || pr.draft || pr.mergeable === false) return false;
  if (!sum || sum.overall !== 'passed') return false;
  // A note from a person after the last commit waits for the agent first (found 11 Dec 2026).
  if (typeof fb.pending === 'number' && fb.pending > 0) return false;
  return !(fb.changesRequested > 0);
}

// Item 46b: review notes the agent still has to answer. `pending` (notes from people after the branch's
// newest commit, git-flow.js pendingNotes) when the host gives it; older builds counted every inline
// comment and every "changes requested" forever, so a fixed note kept the loop busy.
export function prNoteCount(fb) {
  const f = fb || {};
  if (typeof f.pending === 'number') return f.pending;
  return (f.reviewComments || 0) + (f.changesRequested || 0);
}

// Item 46b: the PR loop's next step for a pull request's status: 'fix' (send the failing checks and
// review notes to the agent), 'merge' (everything green, nothing waits on a person), or 'wait'
// (checks running, or nothing to do). The PR card and docs/test-rounds/pr-loop-1.8.3 use this.
export function prLoopNext(status) {
  const pr = status && status.pr;
  if (!pr) return 'wait';
  const sum = (status && status.summary) || {};
  const fb = (status && status.feedback) || {};
  if (sum.overall === 'failed' || prNoteCount(fb) > 0) return 'fix';
  return autoMergeReady(status) ? 'merge' : 'wait';
}
