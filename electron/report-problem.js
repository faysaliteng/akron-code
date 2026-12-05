'use strict';
// Help › Report a Problem… (roadmap Phase 0.3): builds the scrubbed diagnostics
// bundle (debug-logger), shows it in Finder/Explorer so the user can attach it, and
// opens a pre-filled GitHub issue in the browser. Nothing is uploaded by Akron: the
// user reads the issue text and decides whether to submit it.

const os = require('os');

const REPO_ISSUES = 'https://akroncode.dev/contact';

/** Issue URL with version, OS and a few scrubbed error lines (pure; tested). */
function issueUrl({ version = '', platform = process.platform, arch = process.arch, osRelease = os.release(), errors = [] } = {}) {
  const lines = (Array.isArray(errors) ? errors : []).slice(-6).map((l) => String(l).slice(0, 300));
  const body = [
    '**What happened**',
    '<!-- What did you do, what did you expect, what happened instead? -->',
    '',
    '**Steps to reproduce**',
    '1. ',
    '',
    '**Environment**',
    `- Akron Code ${version}`,
    `- ${platform} ${arch} (${osRelease})`,
    '',
    lines.length ? '**Recent errors (scrubbed)**\n```\n' + lines.join('\n') + '\n```' : '',
    '',
    '_A diagnostics file was saved on this computer; drag it into this issue if you want to share it. It contains no prompts, code or keys._',
  ].join('\n');
  const q = new URLSearchParams({ title: `[${version}] `, body: body.slice(0, 6000), labels: 'bug' });
  return `${REPO_ISSUES}?${q.toString()}`;
}

/** Remove keys, home paths and emails from a log line (pure; tested). */
function scrub(line) {
  return String(line)
    .replace(/\b(sk|pk|ghp|gho|ghs|xox[abp])[-_][A-Za-z0-9_-]{8,}/g, '[key]')
    .replace(/\/(Users|home)\/[^/\s]+/g, '~')
    .replace(/[A-Z]:\\Users\\[^\\\s]+/gi, '~')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]');
}

async function reportProblem({ shell, version } = {}) {
  const dl = require('./debug-logger');
  const res = await dl.sendReportNow({ category: 'user-report', summary: 'Report a Problem (Help menu)' }).catch(() => null);
  const errors = dl.tail(120)
    .filter((e) => e && (e.level === 'error' || e.level === 'warn'))
    .map((e) => `${e.category}/${e.event}: ${typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail || '')}`);
  const url = issueUrl({ version, errors: errors.map(scrub) });
  if (shell) {
    if (res && res.savedPath) { try { shell.showItemInFolder(res.savedPath); } catch (_) {} }
    await shell.openExternal(url);
  }
  return { ok: true, url, savedPath: res && res.savedPath };
}

module.exports = { issueUrl, reportProblem, scrub };
