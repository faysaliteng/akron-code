/** Akron Doctor results as chat Markdown (the `/doctor` slash command). */
const MARK = { ok: '✅', warn: '⚠️', fail: '❌' };

export function formatDoctorReport(report) {
  const results = report && Array.isArray(report.results) ? report.results : [];
  if (!results.length) return '';
  const lines = results.map((r) => (MARK[r.status] || 'ℹ️') + ' ' + r.title + (r.status === 'ok' ? '' : ': ' + r.detail));
  return '\n\n**Akron Doctor** (' + (report.problems ? report.problems + ' need attention' : 'all clear') + ')\n' + lines.join('\n');
}

/** True for the error texts Doctor knows how to act on (keeps IPC quiet otherwise). */
export function looksLikeEnvError(text) {
  return /ENOENT|EADDRINUSE|ENOSPC|EACCES|EPERM|command not found|not recognized as an internal|MCP server|JSON\.parse|Unexpected (token|end of JSON)|input lock|extension (is )?not connected|screen recording|accessibility|QuotaExceeded|no space left/i.test(String(text || ''));
}
