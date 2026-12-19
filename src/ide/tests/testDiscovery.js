// Finds test declarations in a source file so the editor can show "Run test" gutter glyphs before
// anything has run. Pure (no Monaco / DOM), shared with the Node tests.

const JS_TEST_FILE = /(\.(test|spec)\.[cm]?[jt]sx?$)|([\\/]__tests__[\\/].+\.[cm]?[jt]sx?$)/i;
const PY_TEST_FILE = /(^|[\\/])(test_[^\\/]*|[^\\/]*_test)\.py$/i;

export function testLanguage(filePath) {
  const p = String(filePath || '');
  if (JS_TEST_FILE.test(p)) return 'js';
  if (PY_TEST_FILE.test(p)) return 'py';
  if (/_test\.go$/i.test(p)) return 'go';
  if (/\.rs$/i.test(p)) return 'rust';
  return null;
}

/** True when the file can hold tests the runner understands (Rust files are checked for #[test]). */
export function isTestFile(filePath, source = null) {
  const lang = testLanguage(filePath);
  if (!lang) return false;
  if (lang === 'rust') return source == null ? true : /#\[(?:[\w:]+::)?test\b/.test(source);
  return true;
}

function indentOf(line) {
  const m = /^[ \t]*/.exec(line);
  return m ? m[0].replace(/\t/g, '    ').length : 0;
}

const JS_DECL = /^(\s*)(it|test|describe|suite|context)((?:\.(?:only|skip|todo|concurrent|sequential|fails|skipIf\([^)]*\)|runIf\([^)]*\)))*)(\.each\b[^(]*(?:\([^)]*\))?)?\s*\(\s*(['"`])((?:\\.|(?!\5).)*)\5/;

function discoverJs(lines) {
  const out = [];
  const stack = []; // { name, indent }
  for (let i = 0; i < lines.length; i++) {
    const m = JS_DECL.exec(lines[i]);
    if (!m) continue;
    const indent = indentOf(lines[i]);
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const fn = m[2];
    const kind = fn === 'describe' || fn === 'suite' || fn === 'context' ? 'suite' : 'test';
    const name = m[6].replace(/\\(['"`\\])/g, '$1');
    const each = !!m[4];
    out.push({ name, ancestors: stack.map((s) => s.name), line: i + 1, kind, each, skipped: /\.(skip|todo)/.test(m[3] || '') });
    if (kind === 'suite') stack.push({ name, indent });
  }
  return out;
}

function discoverPy(lines) {
  const out = [];
  const stack = []; // classes { name, indent }
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (!ln.trim() || /^\s*#/.test(ln)) continue;
    const indent = indentOf(ln);
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    const cm = /^\s*class\s+(Test\w*)\s*[:(]/.exec(ln);
    if (cm) {
      out.push({ name: cm[1], ancestors: stack.map((s) => s.name), line: i + 1, kind: 'suite' });
      stack.push({ name: cm[1], indent });
      continue;
    }
    const fm = /^\s*(?:async\s+)?def\s+(test\w*)\s*\(/.exec(ln);
    if (fm && (stack.length || indent === 0)) {
      out.push({ name: fm[1], ancestors: stack.map((s) => s.name), line: i + 1, kind: 'test' });
    }
  }
  return out;
}

function discoverGo(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^func\s+(Test\w*)\s*\(\s*\w+\s+\*testing\.T\s*\)/.exec(lines[i]);
    if (m && m[1] !== 'TestMain') out.push({ name: m[1], ancestors: [], line: i + 1, kind: 'test' });
  }
  return out;
}

function discoverRust(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*#\[(?:[\w:]+::)?test\b/.test(lines[i])) continue;
    for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
      const m = /^\s*(?:pub\s+)?(?:async\s+)?fn\s+(\w+)/.exec(lines[j]);
      if (m) { out.push({ name: m[1], ancestors: [], line: j + 1, kind: 'test' }); break; }
    }
  }
  return out;
}

/** [{ name, ancestors, line (1-based), kind: 'test'|'suite', each?, skipped? }] */
export function discoverTests(source, filePath) {
  const lang = testLanguage(filePath);
  if (!lang || !source) return [];
  const lines = String(source).split(/\r?\n/);
  if (lang === 'js') return discoverJs(lines);
  if (lang === 'py') return discoverPy(lines);
  if (lang === 'go') return discoverGo(lines);
  if (lang === 'rust') return discoverRust(lines);
  return [];
}

/** What to send to the runner for a discovered entry. */
export function runTargetFor(entry) {
  if (!entry) return { testName: null, ancestors: [] };
  // `.each` titles contain printf placeholders; run the enclosing suite instead.
  if (entry.each) {
    const anc = entry.ancestors || [];
    return { testName: anc.length ? anc[anc.length - 1] : null, ancestors: anc.slice(0, -1) };
  }
  return { testName: entry.name, ancestors: entry.ancestors || [] };
}

function normPath(p) {
  return String(p || '').replace(/\\/g, '/');
}

const STATUS_RANK = { running: 4, failed: 3, passed: 2, skipped: 1 };

/**
 * Merges discovered declarations with run results into per-line gutter state:
 * Map<line, { status, entry, results: [] }>.
 */
export function gutterStateForFile(filePath, discovered, results = [], running = null) {
  const file = normPath(filePath);
  const lines = new Map();
  const mine = (results || []).filter((r) => normPath(r.file) === file);
  const bump = (line, status, extra = {}) => {
    if (!line) return;
    const cur = lines.get(line) || { status: null, entry: null, results: [] };
    if (!cur.status || (STATUS_RANK[status] || 0) > (STATUS_RANK[cur.status] || 0)) cur.status = status;
    if (extra.entry) cur.entry = extra.entry;
    if (extra.result) cur.results.push(extra.result);
    lines.set(line, cur);
  };
  for (const d of discovered || []) {
    lines.set(d.line, { status: null, entry: d, results: [] });
  }
  const sameAnc = (a, b) => (a || []).join('\u0000') === (b || []).join('\u0000');
  // The result's own test by name and suite path first: after lines are added or removed above it, the
  // saved line can hold another test's declaration. Among same-named tests the one nearest the saved
  // line wins; the saved line alone is used only when no declaration has the name.
  const nearest = (list, want) => list.reduce((best, d) => (!best || Math.abs(d.line - want) < Math.abs(best.line - want) ? d : best), null);
  for (const r of mine) {
    const want = Number(r.line) || 0;
    const exact = (discovered || []).filter((d) => d.kind === 'test' && d.name === r.name && sameAnc(d.ancestors, r.ancestors));
    const loose = exact.length ? exact : (discovered || []).filter((d) => d.name === r.name);
    const byName = loose.length ? nearest(loose, want) : null;
    const line = byName ? byName.line : r.line;
    bump(line, r.status, { result: r });
    // Roll results up into their suites (describe / class) when the suite is on screen.
    for (const d of discovered || []) {
      if (d.kind === 'suite' && (r.ancestors || []).includes(d.name)) bump(d.line, r.status, { result: r });
    }
  }
  if (running) {
    if (running.line) bump(running.line, 'running');
    else for (const d of discovered || []) bump(d.line, 'running');
  }
  return lines;
}
