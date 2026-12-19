'use strict';
function parseNodeTap(text) {
  const s = String(text || '');
  const num = (k) => { const m = new RegExp(`^# ${k} (\\d+)`, 'm').exec(s); return m ? Number(m[1]) : 0; };
  const failures = [];
  const lines = s.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const m = /^\s*not ok \d+ - (.+)$/.exec(lines[i]);
    if (!m) continue;
    const name = m[1].replace(/\s+#.*$/, '').trim();
    let message = '';
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s*(not )?ok \d+ - /.test(lines[j]) || /^\s*\.\.\.\s*$/.test(lines[j])) break;
      const em = /^(\s+)error:\s*(.*)$/.exec(lines[j]);
      if (!em) continue;
      const v = em[2].trim();
      if (v === '|-' || v === '|' || v === '>-' || v === '') {
        const body = [];
        for (let k = j + 1; k < lines.length && body.length < 3; k++) {
          if (!lines[k].trim()) continue;
          if (lines[k].search(/\S/) <= em[1].length) break;
          body.push(lines[k].trim());
        }
        message = body.join(' ');
      } else message = v.replace(/^'(.*)'$/, '$1').replace(/^"(.*)"$/, '$1');
      break;
    }
    if (/^\d+ subtests? failed$/.test(message)) continue;
    failures.push({ name, message: message.slice(0, 300) });
  }
  return { passed: num('pass'), failed: failures.length || num('fail'), failures };
}
module.exports = { parseNodeTap };
