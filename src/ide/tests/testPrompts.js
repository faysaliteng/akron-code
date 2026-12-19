// "Fix Failing Test" prompt for the agent: the failure plus the test's own source. Pure.

export const MAX_FAILURE_CHARS = 6000;
export const MAX_SOURCE_LINES = 120;

/** Source of the test starting at `line` (1-based): brace-balanced for JS/Go/Rust, indentation for Python. */
export function extractTestSource(source, line, filePath = '') {
  const lines = String(source || '').split(/\r?\n/);
  const start = Math.max(0, (Number(line) || 1) - 1);
  if (start >= lines.length) return '';
  const isPy = /\.py$/i.test(filePath);
  let end = start;
  if (isPy) {
    const baseIndent = /^\s*/.exec(lines[start])[0].length;
    // include decorators directly above
    end = start;
    for (let i = start + 1; i < lines.length; i++) {
      const ln = lines[i];
      if (!ln.trim()) { end = i; continue; }
      if (/^\s*/.exec(ln)[0].length <= baseIndent) break;
      end = i;
    }
  } else {
    let depth = 0;
    let opened = false;
    for (let i = start; i < lines.length; i++) {
      const text = lines[i].replace(/(['"`])(?:\\.|(?!\1).)*\1/g, '""').replace(/\/\/.*$/, '');
      for (const ch of text) {
        if (ch === '{' || ch === '(') { depth++; opened = true; } else if (ch === '}' || ch === ')') depth--;
      }
      end = i;
      if (opened && depth <= 0) break;
    }
  }
  while (end > start && !lines[end].trim()) end--;
  const slice = lines.slice(start, Math.min(end + 1, start + MAX_SOURCE_LINES));
  if (end + 1 > start + MAX_SOURCE_LINES) slice.push('// … (truncated)');
  return slice.join('\n');
}

function capFailure(text) {
  const s = String(text || '').trim();
  if (s.length <= MAX_FAILURE_CHARS) return s;
  return s.slice(0, MAX_FAILURE_CHARS) + '\n… (truncated)';
}

const LANG_FENCE = { js: 'js', ts: 'ts', tsx: 'tsx', jsx: 'jsx', py: 'python', go: 'go', rs: 'rust' };

function fenceFor(filePath) {
  const ext = String(filePath || '').split('.').pop().toLowerCase();
  if (/^[cm]?ts$/.test(ext)) return 'ts';
  if (/^[cm]?js$/.test(ext)) return 'js';
  return LANG_FENCE[ext] || '';
}

/** Text for the agent composer when the user clicks "Fix Failing Test". */
export function buildFixTestPrompt({ result = {}, relPath = '', source = '', framework = '', command = '' } = {}) {
  const file = relPath || result.file || '';
  const title = [...(result.ancestors || []), result.name].filter(Boolean).join(' › ') || result.fullName || 'test';
  const body = extractTestSource(source, result.line || result.failureLine || 1, file);
  const lines = [
    `This test fails. Find out why and fix it (fix the code under test unless the test itself is wrong).`,
    '',
    `Test: ${title}`,
    `File: ${file}${result.line ? `:${result.line}` : ''}`,
  ];
  if (result.failureLine && result.failureLine !== result.line) lines.push(`Failure at line: ${result.failureLine}`);
  if (framework) lines.push(`Framework: ${framework}`);
  if (command) lines.push(`Re-run with: \`${command}\``);
  lines.push('', 'Failure:', '```', capFailure(result.message) || '(no failure message)', '```');
  if (body) lines.push('', 'Test source:', '```' + fenceFor(file), body, '```');
  return lines.join('\n');
}
