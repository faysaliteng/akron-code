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
  const failed = Array.isArray(fb.failed) ? fb.failed : [];
  const comments = Array.isArray(fb.comments) ? fb.comments : [];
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
      lines.push(`- ${c.author || 'someone'} (${c.kind})${where}: ${String(c.body || '').replace(/\s+/g, ' ').trim()}`);
    }
  }
  if (!failed.length && !comments.length) lines.push('', 'No failing checks or review comments were found; check the pull request page for what is left.');
  lines.push('', `Work on the branch ${fb.pr.branch || 'of this pull request'}: make the fixes${comments.length ? ' (address each comment, or say why not)' : ''}, run the project's tests, commit, and push to the same branch so CI runs again. Do not merge and do not open a new pull request. Then tell me in a few lines what you changed.`);
  return lines.join('\n');
}

// Item 46b: auto-merge only when everything is green and nothing waits on a person.
export function autoMergeReady(status) {
  const pr = status && status.pr;
  const sum = status && status.summary;
  const fb = (status && status.feedback) || {};
  if (!pr || pr.draft || pr.mergeable === false) return false;
  if (!sum || sum.overall !== 'passed') return false;
  return !(fb.changesRequested > 0);
}
