'use strict';
// Help › Report a Problem… (roadmap Phase 0.3). Builds the scrubbed diagnostics bundle (debug-logger) on
// this computer, then asks "Send this report to Akron?" in a dialog of the app's own, listing exactly what
// would be sent: the app version, the OS and recent warning/error lines, all scrubbed (no prompts, code,
// file contents, home-folder paths, keys or emails). "Show What Is Sent" opens that exact file first.
//   Send       → uploaded to akroncode.dev/api/crash (kind 'report'); the reply reference is shown, and
//                the contact page can open with it filled in.
//   Don't Send → nothing leaves the computer: the bundle is shown in Finder/Explorer and the contact page
//                opens with the details filled in. They stand behind the # of its address, the part a browser
//                keeps to itself, so the server never gets them; the user decides there whether to email anything.

const fs = require('fs');
const os = require('os');
const path = require('path');

const REPO_ISSUES = 'https://akroncode.dev/contact';
const SEND = 0; const DONT = 1; const SHOW = 2;

/** Contact URL with version, OS, a few scrubbed error lines and the reference when sent (pure; tested). */
function issueUrl({ version = '', platform = process.platform, arch = process.arch, osRelease = os.release(), errors = [], ref = '' } = {}) {
  const lines = (Array.isArray(errors) ? errors : []).slice(-6).map((l) => String(l).slice(0, 300));
  const body = [
    ref ? `**Report reference:** ${ref}\n` : '',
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
    ref
      ? '_The scrubbed report was sent to Akron with the reference above._'
      : '_A diagnostics file was saved on this computer; drag it into this issue if you want to share it. It contains no prompts, code or keys._',
  ].join('\n');
  const q = new URLSearchParams({ title: `[${version}] ${ref ? ref + ' ' : ''}`, body: body.slice(0, 6000), labels: 'bug' });
  return `${REPO_ISSUES}#${q.toString()}`; // never after a ?: that part of an address goes to the server
}

/** Remove keys, home paths and emails from a log line (pure; tested). */
function scrub(line) {
  return require('./secret-scrub').scrubSecrets(String(line))
    .replace(/\[REDACTED_[A-Z_]+\]/g, '[key]')
    .replace(/\b(sk|pk|ghp|gho|ghs|xox[abp])[-_][A-Za-z0-9_-]{8,}/g, '[key]')
    .replace(/\/(Users|home)\/[^/\s]+/g, '~')
    .replace(/[A-Z]:\\Users\\[^\\\s]+/gi, '~')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '[email]');
}

/** The consent dialog's text: what is included, with a preview of the error lines (pure; tested). */
function consentText(report, { collector = 'akroncode.dev' } = {}) {
  const errs = (report && Array.isArray(report.errors)) ? report.errors : [];
  const o = (report && report.os) || {};
  const preview = errs.slice(-5).map((l) => '  ' + String(l).slice(0, 140));
  return {
    message: 'Send this report to Akron?',
    detail: [
      `If you click Send, this goes to ${collector}:`,
      `• Akron Code ${report && report.appVersion}`,
      `• ${o.platform || ''} ${o.arch || ''} ${o.release || ''}`.trimEnd(),
      `• ${errs.length} recent warning and error line${errs.length === 1 ? '' : 's'} from the debug log, scrubbed${errs.length ? ':' : ''}`,
      ...preview,
      ...(errs.length > preview.length ? [`  … and ${errs.length - preview.length} more (Show What Is Sent lists them all)`] : []),
      '',
      'Never your prompts, chats, code, file contents, folder names, keys or email address. No account or device id is attached.',
      'Don\'t Send keeps everything on this computer: the report is saved here and the contact page opens instead.',
    ].join('\n'),
  };
}

function describeCollector(url) {
  try { const u = new URL(url); return u.host + (u.host === 'akroncode.dev' ? '' : u.pathname); } catch (_) { return 'akroncode.dev'; }
}

/**
 * @param {object} o
 * @param {object} [o.shell]   electron shell (showItemInFolder, openExternal)
 * @param {object} [o.dialog]  electron dialog (showMessageBox); without it nothing is uploaded
 * @param {Function} [o.getWindow]
 * @param {string} [o.version]
 * @param {Function} [o.upload] (report) → { ok, ref, error }; tests pass their own
 */
async function reportProblem({ shell, dialog, getWindow, version, upload } = {}) {
  const dl = require('./debug-logger');
  const res = await dl.sendReportNow({ category: 'user-report', summary: 'Report a Problem (Help menu)', upload: false }).catch(() => null);
  const errors = dl.recentErrorLines(120).map(scrub);
  const report = dl.problemReport({ errors });
  const openContact = async (ref = '') => { if (shell) await shell.openExternal(issueUrl({ version, errors, ref })); };
  const keepLocal = async () => {
    if (shell && res && res.savedPath) { try { shell.showItemInFolder(res.savedPath); } catch (_) {} }
    await openContact();
    return { ok: true, sent: false, url: issueUrl({ version, errors }), savedPath: res && res.savedPath };
  };
  if (!dialog) return keepLocal();

  // Exactly what Send would upload, saved next to the bundle so the user can read it first.
  let previewPath = '';
  try {
    previewPath = path.join(dl.reportsDir(), `${(res && res.reportId) || 'report'}-to-send.json`);
    fs.writeFileSync(previewPath, JSON.stringify(report, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch (_) { previewPath = ''; }

  const win = typeof getWindow === 'function' ? getWindow() : null;
  const box = (opts) => (win && !win.isDestroyed() ? dialog.showMessageBox(win, opts) : dialog.showMessageBox(opts));
  const text = consentText(report, { collector: describeCollector(dl.collectorUrl()) });
  let choice = DONT;
  for (let i = 0; i < 10; i++) {
    const r = await box({ type: 'question', buttons: ['Send', 'Don\'t Send', 'Show What Is Sent'], defaultId: DONT, cancelId: DONT, noLink: true, title: 'Report a Problem', message: text.message, detail: text.detail });
    choice = r && typeof r.response === 'number' ? r.response : DONT;
    if (choice !== SHOW) break;
    if (shell && previewPath) { try { shell.showItemInFolder(previewPath); } catch (_) {} }
  }
  if (choice !== SEND) return keepLocal();

  const sent = await (upload || ((rep) => dl.postToCollector(rep)))(report).catch((e) => ({ ok: false, error: e && e.message }));
  if (sent && sent.ok) {
    const ref = sent.ref || '';
    const r = await box({
      type: 'info', buttons: ['Done', 'Open Contact Page'], defaultId: 0, cancelId: 0, noLink: true, title: 'Report a Problem',
      message: 'Report sent. Thank you.',
      detail: ref ? `Your reference is ${ref}. Quote it if you write to support; the contact page can open with it filled in.` : 'It reached Akron.',
    });
    if (r && r.response === 1) await openContact(ref);
    return { ok: true, sent: true, ref, savedPath: res && res.savedPath };
  }
  await box({
    type: 'warning', buttons: ['OK'], defaultId: 0, noLink: true, title: 'Report a Problem',
    message: 'The report could not be sent.',
    detail: `${(sent && sent.error) || 'No answer from Akron.'}\n\nIt is saved on this computer; the contact page opens so you can write to Akron instead.`,
  });
  const local = await keepLocal();
  return { ...local, error: (sent && sent.error) || 'not sent' };
}

module.exports = { issueUrl, reportProblem, scrub, consentText };
