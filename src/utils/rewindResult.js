// Hunt 43: one plain-words description of an autobot:rewind result, shared by every place that shows one.
// `partial` means some files were left alone; each is listed with a short reason.
const REASONS = {
  'changed since': 'changed since the agent wrote it',
  'too-large': 'too large to back up',
  'unknown': 'not backed up (changed by a shell command)',
  'outside': 'outside the project',
  'outside-project': 'outside the project',
};
const DEFAULT_REASON = 'not backed up (changed by a shell command)';

export function rewindSkipReason(code) {
  return REASONS[String(code || '')] || (code ? String(code) : DEFAULT_REASON);
}

export function rewindSkippedLines(r) {
  const files = Array.isArray(r && r.skippedFiles) ? r.skippedFiles : [];
  const reasons = (r && r.skippedReasons) || {};
  return files.map((f) => `${f}: ${rewindSkipReason(reasons[f])}`);
}

export function isPartialRewind(r) {
  return Boolean(r && (r.partial || Number(r.skipped) > 0 || (Array.isArray(r.skippedFiles) && r.skippedFiles.length > 0)));
}

// Short warning text, or '' when nothing was skipped.
export function rewindWarning(r) {
  if (!isPartialRewind(r)) return '';
  const lines = rewindSkippedLines(r);
  const n = lines.length || Number(r && r.skipped) || 0;
  return `Partly rewound: ${n} file${n === 1 ? ' was' : 's were'} left as they are. ` + lines.join('; ');
}
