// The end of a command's output as a terminal would show it (owner, 7 Dec 2026).
// Progress bars (pip, Hugging Face, curl, npm) redraw one line with "\r"; shown raw, the
// live box held a pile of half-drawn bars or nothing readable. Here each line keeps only
// what was drawn last, colour codes go, and the last few lines remain.
export function termTail(text, maxLines = 12, maxChars = 1600) {
  let t = String(text || '');
  if (!t) return '';
  // eslint-disable-next-line no-control-regex
  t = t.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\x1b\][^\x07]*\x07/g, '');
  const lines = t.split('\n').map((line) => {
    if (!line.includes('\r')) return line;
    const parts = line.split('\r').filter((p) => p.length > 0);
    return parts.length ? parts[parts.length - 1] : '';
  });
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  let out = lines.slice(-maxLines).join('\n');
  if (out.length > maxChars) out = '…' + out.slice(-maxChars);
  return out;
}
