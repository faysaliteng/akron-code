'use strict';
// Inline test runner for the IDE: detects vitest / jest / mocha / node:test / pytest / go test / cargo test,
// runs them with machine-readable output and maps every result to file + line for Monaco gutter decorations.
//
//   vitest    -> --reporter=json --outputFile.json=<tmp>
//   jest      -> --json --outputFile=<tmp> --testLocationInResults
//   mocha     -> --reporter json --reporter-option output=<tmp>
//   node:test -> --test with a tiny NDJSON reporter (file/line for every test); TAP as the fallback
//   pytest  -> --junitxml=<tmp> -o junit_family=xunit1 (adds file/line attributes)
//   go      -> go test -json
//   cargo   -> cargo test (libtest text output is parsed)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { StringDecoder } = require('string_decoder');

const JS_EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts']);
const MAX_CAPTURE = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const FRAMEWORK_LABELS = { vitest: 'Vitest', jest: 'Jest', mocha: 'Mocha', 'node-test': 'node:test', pytest: 'pytest', go: 'go test', cargo: 'cargo test' };

// ---------------------------------------------------------------------------------------------
// Small fs helpers

function exists(p) {
  try { return fs.existsSync(p); } catch (_) { return false; }
}
function readText(p, max = 4 * 1024 * 1024) {
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size > max) return '';
    return fs.readFileSync(p, 'utf8');
  } catch (_) {
    return '';
  }
}
function readJson(p) {
  try { return JSON.parse(readText(p)); } catch (_) { return null; }
}
function isInside(child, parent) {
  const rel = path.relative(parent, child);
  return rel === '' || (!!rel && !rel.startsWith('..') && !path.isAbsolute(rel));
}
function toPosix(p) {
  return String(p || '').replace(/\\/g, '/');
}

function languageOfFile(file) {
  const ext = path.extname(String(file || '')).toLowerCase();
  if (JS_EXT.has(ext)) return 'js';
  if (ext === '.py') return 'py';
  if (ext === '.go') return 'go';
  if (ext === '.rs') return 'rust';
  return null;
}

// ---------------------------------------------------------------------------------------------
// Framework detection

function jsFrameworksAt(dir) {
  const pkg = readJson(path.join(dir, 'package.json'));
  if (!pkg) return [];
  const deps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}), ...(pkg.optionalDependencies || {}) };
  const testScript = String((pkg.scripts && pkg.scripts.test) || '');
  const hasCfg = (base) => ['js', 'ts', 'mjs', 'cjs', 'mts', 'cts', 'json'].some((ext) => exists(path.join(dir, `${base}.${ext}`)));
  const out = [];
  if (deps.vitest || /\bvitest\b/.test(testScript) || hasCfg('vitest.config') || hasCfg('vitest.workspace')) {
    out.push({ id: 'vitest', root: dir, reason: deps.vitest ? 'package.json dependency' : 'config / test script' });
  }
  if (deps.jest || /\bjest\b/.test(testScript) || hasCfg('jest.config') || pkg.jest) {
    out.push({ id: 'jest', root: dir, reason: deps.jest ? 'package.json dependency' : 'config / test script' });
  }
  const mocharc = ['.mocharc.js', '.mocharc.cjs', '.mocharc.mjs', '.mocharc.json', '.mocharc.jsonc', '.mocharc.yaml', '.mocharc.yml'].some((f) => exists(path.join(dir, f)));
  if (deps.mocha || /\bmocha\b/.test(testScript) || mocharc || pkg.mocha) {
    out.push({ id: 'mocha', root: dir, reason: deps.mocha ? 'package.json dependency' : 'config / test script' });
  }
  if (NODE_TEST_SCRIPT.test(testScript)) out.push({ id: 'node-test', root: dir, reason: 'test script uses node --test' });
  else if (dirUsesNodeTest(dir)) out.push({ id: 'node-test', root: dir, reason: 'node:test imports' });
  return out;
}

// `node ... --test ...` in an npm script (not --test-reporter etc.).
const NODE_TEST_SCRIPT = /(?:^|[\s/\\])node(?:\.exe)?\s(?:[^&|;]*\s)?--test(?=\s|$|[&|;])/;
const NODE_TEST_IMPORT = /(?:require\s*\(\s*|from\s+|import\s*\(\s*|import\s+)['"]node:test['"]/;

function importsNodeTest(source) {
  return NODE_TEST_IMPORT.test(String(source || ''));
}

/** Bounded scan of the usual test folders for files that import node:test. */
function dirUsesNodeTest(dir) {
  let budget = 300;
  const testName = /\.(test|spec)\.[cm]?[jt]sx?$/i;
  const scan = (d, depth, inTestDir) => {
    let entries;
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch (_) { return false; }
    for (const e of entries) {
      if (budget-- <= 0) return false;
      if (e.name.startsWith('.') || e.name === 'node_modules') continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (depth > 0 && scan(p, depth - 1, inTestDir || /^(test|tests|__tests__)$/.test(e.name))) return true;
      } else if (JS_EXT.has(path.extname(e.name).toLowerCase()) && (inTestDir || testName.test(e.name))) {
        if (importsNodeTest(readText(p, 512 * 1024).slice(0, 16 * 1024))) return true;
      }
    }
    return false;
  };
  for (const sub of ['test', 'tests', '__tests__']) if (exists(path.join(dir, sub)) && scan(path.join(dir, sub), 2, true)) return true;
  return scan(path.join(dir, 'src'), 2, false) || scan(dir, 0, false);
}

function pytestAt(dir) {
  if (exists(path.join(dir, 'pytest.ini'))) return { id: 'pytest', root: dir, reason: 'pytest.ini' };
  const pyproject = readText(path.join(dir, 'pyproject.toml'));
  if (pyproject && (/\[tool\.pytest/.test(pyproject) || /\bpytest\b/.test(pyproject))) return { id: 'pytest', root: dir, reason: 'pyproject.toml' };
  const setupCfg = readText(path.join(dir, 'setup.cfg'));
  if (setupCfg && /\[tool:pytest\]/.test(setupCfg)) return { id: 'pytest', root: dir, reason: 'setup.cfg' };
  const tox = readText(path.join(dir, 'tox.ini'));
  if (tox && /\[pytest\]/.test(tox)) return { id: 'pytest', root: dir, reason: 'tox.ini' };
  if (exists(path.join(dir, 'conftest.py'))) return { id: 'pytest', root: dir, reason: 'conftest.py' };
  return null;
}

function frameworksAt(dir) {
  const out = jsFrameworksAt(dir);
  const py = pytestAt(dir);
  if (py) out.push(py);
  if (exists(path.join(dir, 'go.mod'))) out.push({ id: 'go', root: dir, reason: 'go.mod' });
  if (exists(path.join(dir, 'Cargo.toml'))) out.push({ id: 'cargo', root: dir, reason: 'Cargo.toml' });
  return out;
}

/** All frameworks configured at the workspace root. */
function detectFrameworks(cwd) {
  if (!cwd || !exists(cwd)) return { ok: false, error: 'Workspace folder not found', frameworks: [] };
  const frameworks = frameworksAt(cwd).map((f) => ({ ...f, label: FRAMEWORK_LABELS[f.id] }));
  return { ok: true, cwd, frameworks };
}

const LANG_FRAMEWORKS = { js: ['vitest', 'jest', 'mocha', 'node-test'], py: ['pytest'], go: ['go'], rust: ['cargo'] };

/** Nearest project (walking up from the file to the workspace root) whose framework fits the file. */
function frameworkForFile(cwd, file, preferred = null) {
  const lang = languageOfFile(file);
  if (!lang) return null;
  const allowed = LANG_FRAMEWORKS[lang];
  const stopAt = cwd && exists(cwd) ? path.resolve(cwd) : path.parse(path.resolve(file)).root;
  // A file that imports node:test runs with node --test even inside a jest / mocha project.
  const nodeTestFile = lang === 'js' && importsNodeTest(readText(path.resolve(file), 1024 * 1024));
  let dir = path.dirname(path.resolve(file));
  for (let guard = 0; guard < 64; guard++) {
    const found = frameworksAt(dir).filter((f) => allowed.includes(f.id));
    if (nodeTestFile && !found.some((f) => f.id === 'node-test') && (found.length || exists(path.join(dir, 'package.json')))) {
      found.push({ id: 'node-test', root: dir, reason: 'node:test import' });
    }
    if (found.length) {
      const pick = (preferred && found.find((f) => f.id === preferred)) || (nodeTestFile && found.find((f) => f.id === 'node-test')) || found[0];
      return { ...pick, label: FRAMEWORK_LABELS[pick.id] };
    }
    if (path.resolve(dir) === stopAt) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  // pytest also runs plain test_*.py files without any config.
  if (lang === 'py' && /(^|[\\/])(test_[^\\/]*|[^\\/]*_test)\.py$/.test(file)) return { id: 'pytest', root: stopAt, reason: 'test file name', label: FRAMEWORK_LABELS.pytest };
  if (nodeTestFile) return { id: 'node-test', root: stopAt, reason: 'node:test import', label: FRAMEWORK_LABELS['node-test'] };
  return null;
}

// ---------------------------------------------------------------------------------------------
// Source helpers (map names to declaration lines)

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 1-based line of a JS test/describe declaration whose title matches, else 0. */
function findJsTestLine(source, title, ancestors = []) {
  if (!source || !title) return 0;
  const lines = source.split(/\r?\n/);
  const q = `(?:['"\`])${escapeRegExp(title)}(?:['"\`])`;
  const re = new RegExp(`\\b(?:it|test|describe|suite|bench|specify|context)(?:\\.(?:only|skip|todo|concurrent|each\\s*\\([^)]*\\)|fails))*\\s*\\(\\s*${q}`);
  // If ancestors are given, start searching after the innermost ancestor's line.
  let from = 0;
  for (const a of ancestors || []) {
    const ln = findJsTestLine(lines.slice(from).join('\n'), a);
    if (ln) from += ln - 1;
  }
  for (let i = from; i < lines.length; i++) if (re.test(lines[i])) return i + 1;
  for (let i = 0; i < from; i++) if (re.test(lines[i])) return i + 1;
  return 0;
}

function findLineByRegex(source, re) {
  if (!source) return 0;
  const lines = source.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) if (re.test(lines[i])) return i + 1;
  return 0;
}

function findPyTestLine(source, name) {
  const base = String(name || '').replace(/\[.*$/, '');
  return findLineByRegex(source, new RegExp(`^\\s*(?:async\\s+)?def\\s+${escapeRegExp(base)}\\s*\\(`));
}
function findGoTestLine(source, name) {
  const top = String(name || '').split('/')[0];
  return findLineByRegex(source, new RegExp(`^func\\s+${escapeRegExp(top)}\\s*\\(`));
}
function findRustTestLine(source, name) {
  const fn = String(name || '').split('::').pop();
  return findLineByRegex(source, new RegExp(`^\\s*(?:pub\\s+)?(?:async\\s+)?fn\\s+${escapeRegExp(fn)}\\s*[<(]`));
}

/** First "file:line" in a stack / message that points into `file` (or any file if none given). */
function failureLocation(text, file, root) {
  const s = String(text || '');
  if (!s) return null;
  const re = /(?:\(|\s|^|file:\/\/)((?:[A-Za-z]:)?[^\s():'"]+\.(?:[cm]?[jt]sx?|py|go|rs)):(\d+)(?::(\d+))?/gm;
  const want = file ? toPosix(path.resolve(file)) : null;
  let m;
  while ((m = re.exec(s))) {
    const raw = m[1];
    const abs = toPosix(path.isAbsolute(raw) ? raw : path.resolve(root || '.', raw));
    if (!want || abs === want) return { file: abs, line: Number(m[2]), column: m[3] ? Number(m[3]) : 1 };
  }
  return null;
}

function stripAnsi(s) {
  return String(s || '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '');
}

function summarize(tests, durationMs) {
  const summary = { total: tests.length, passed: 0, failed: 0, skipped: 0, durationMs: durationMs || 0 };
  for (const t of tests) {
    if (t.status === 'passed') summary.passed++;
    else if (t.status === 'failed') summary.failed++;
    else summary.skipped++;
  }
  return summary;
}

// ---------------------------------------------------------------------------------------------
// Parsers (exported for tests)

function normJestStatus(s) {
  if (s === 'passed') return 'passed';
  if (s === 'failed') return 'failed';
  return 'skipped'; // pending, skipped, todo, disabled, focused-out
}

/** Jest --json and Vitest --reporter=json share the same shape. */
function parseJestJson(json, { root = '', framework = 'jest', readSource = readText } = {}) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  const tests = [];
  const errors = [];
  for (const file of (data && data.testResults) || []) {
    const abs = path.resolve(root || '.', file.name || file.testFilePath || '');
    const source = readSource(abs);
    const assertions = file.assertionResults || file.testResults || [];
    for (const a of assertions) {
      const ancestors = a.ancestorTitles || [];
      const name = a.title || a.fullName || '';
      const fullName = a.fullName || [...ancestors, name].join(' ');
      const msg = stripAnsi((a.failureMessages || []).join('\n'));
      let line = a.location && a.location.line ? Number(a.location.line) : 0;
      if (!line) line = findJsTestLine(source, name, ancestors);
      const fail = msg ? failureLocation(msg, abs, root) : null;
      tests.push({
        id: `${abs}::${fullName}`,
        framework,
        file: abs,
        name,
        fullName,
        ancestors,
        line,
        status: normJestStatus(a.status),
        durationMs: Number(a.duration) || 0,
        message: msg,
        failureLine: fail ? fail.line : 0,
      });
    }
    if (!assertions.length && (file.status === 'failed' || file.message)) {
      const msg = stripAnsi(file.message || file.failureMessage || 'Test file failed to run');
      const fail = failureLocation(msg, abs, root);
      errors.push({ file: abs, message: msg, line: fail ? fail.line : 1 });
    }
  }
  return { tests, errors, durationMs: data && data.startTime ? Math.max(0, Date.now() - data.startTime) : 0, success: !!(data && data.success) };
}

function decodeXml(s) {
  return String(s || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&');
}
function xmlAttrs(tag) {
  const out = {};
  const re = /([\w:.-]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(tag))) out[m[1]] = decodeXml(m[3] != null ? m[3] : m[4]);
  return out;
}

function pyFileFromClassname(classname, root) {
  const parts = String(classname || '').split('.');
  for (let n = parts.length; n > 0; n--) {
    const rel = parts.slice(0, n).join('/') + '.py';
    const abs = path.resolve(root || '.', rel);
    if (exists(abs)) return { file: abs, cls: parts.slice(n).join('.') };
  }
  return { file: path.resolve(root || '.', parts.join('/') + '.py'), cls: '' };
}

/** pytest --junitxml (xunit1 or xunit2). */
function parsePytestJunit(xml, { root = '', readSource = readText } = {}) {
  const tests = [];
  const errors = [];
  const s = String(xml || '');
  const re = /<testcase\b([^>]*?)(\/>|>([\s\S]*?)<\/testcase>)/g;
  let m;
  let total = 0;
  while ((m = re.exec(s))) {
    const a = xmlAttrs(m[1]);
    const body = m[3] || '';
    let file;
    let cls = '';
    if (a.file) {
      file = path.resolve(root || '.', a.file);
      const parts = String(a.classname || '').split('.');
      const modParts = toPosix(a.file).replace(/\.py$/, '').split('/');
      cls = parts.slice(modParts.length).join('.');
    } else {
      ({ file, cls } = pyFileFromClassname(a.classname, root));
    }
    let line = a.line != null && a.line !== '' ? Number(a.line) + 1 : 0; // pytest's junit line is 0-based
    if (!line) line = findPyTestLine(readSource(file), a.name);
    let status = 'passed';
    let message = '';
    const fm = /<(failure|error)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1>)/.exec(body);
    if (fm) {
      status = 'failed';
      const fa = xmlAttrs(fm[2]);
      message = [fa.message, decodeXml(fm[3] || '')].filter(Boolean).join('\n').trim();
    } else if (/<skipped\b/.test(body)) {
      status = 'skipped';
      const sa = /<skipped\b([^>]*)/.exec(body);
      message = sa ? (xmlAttrs(sa[1]).message || '') : '';
    }
    let failureLine = 0;
    if (message) {
      const lre = /^([^\s:]+\.py):(\d+):/gm;
      let lm;
      while ((lm = lre.exec(message))) {
        if (path.resolve(root || '.', lm[1]) === file) failureLine = Number(lm[2]);
      }
    }
    const nodeName = cls ? `${cls.replace(/\./g, '::')}::${a.name}` : a.name;
    total += Number(a.time || 0);
    tests.push({
      id: `${file}::${nodeName}`,
      framework: 'pytest',
      file,
      name: a.name,
      fullName: nodeName,
      ancestors: cls ? cls.split('.') : [],
      line,
      status,
      durationMs: Math.round(Number(a.time || 0) * 1000),
      message,
      failureLine,
    });
  }
  // Collection errors (import errors etc.) show up as <error> on a testcase with an empty name in xunit2,
  // or only in stdout — handled by the caller via the raw output.
  return { tests, errors, durationMs: Math.round(total * 1000) };
}

function goModulePath(root) {
  const mod = readText(path.join(root || '.', 'go.mod'));
  const m = /^module\s+(\S+)/m.exec(mod);
  return m ? m[1] : '';
}

function goPackageDir(pkg, root, modulePath) {
  if (modulePath && (pkg === modulePath || pkg.startsWith(modulePath + '/'))) {
    return path.resolve(root, pkg.slice(modulePath.length + 1));
  }
  return path.resolve(root || '.');
}

/** go test -json event stream. */
function parseGoTestJson(text, { root = '', modulePath = null, readSource = readText, listDir = (d) => { try { return fs.readdirSync(d); } catch (_) { return []; } } } = {}) {
  const mod = modulePath == null ? goModulePath(root) : modulePath;
  const byKey = new Map();
  const pkgOutput = new Map();
  const pkgFailed = new Set();
  for (const raw of String(text || '').split(/\r?\n/)) {
    const ln = raw.trim();
    if (!ln || ln[0] !== '{') continue;
    let ev;
    try { ev = JSON.parse(ln); } catch (_) { continue; }
    const pkg = ev.Package || '';
    if (!ev.Test) {
      if (ev.Action === 'output') pkgOutput.set(pkg, (pkgOutput.get(pkg) || '') + (ev.Output || ''));
      if (ev.Action === 'fail') pkgFailed.add(pkg);
      continue;
    }
    const key = `${pkg}\u0000${ev.Test}`;
    let t = byKey.get(key);
    if (!t) { t = { pkg, name: ev.Test, output: '', status: null, elapsed: 0 }; byKey.set(key, t); }
    if (ev.Action === 'output') t.output += ev.Output || '';
    else if (ev.Action === 'pass' || ev.Action === 'fail' || ev.Action === 'skip') { t.status = ev.Action; t.elapsed = Number(ev.Elapsed) || 0; }
  }
  const fileCache = new Map();
  const testFiles = (dir) => {
    if (!fileCache.has(dir)) {
      fileCache.set(dir, listDir(dir).filter((f) => f.endsWith('_test.go')).map((f) => ({ file: path.join(dir, f), source: readSource(path.join(dir, f)) })));
    }
    return fileCache.get(dir);
  };
  const tests = [];
  for (const t of byKey.values()) {
    const dir = goPackageDir(t.pkg, root, mod);
    let file = '';
    let line = 0;
    for (const f of testFiles(dir)) {
      const l = findGoTestLine(f.source, t.name);
      if (l) { file = f.file; line = l; break; }
    }
    let failureLine = 0;
    const output = t.output.replace(/^=== (RUN|PAUSE|CONT)\s.*\n?/gm, '');
    if (t.status === 'fail') {
      const fm = /^\s+([\w.-]+_test\.go):(\d+):/m.exec(output);
      if (fm) {
        failureLine = Number(fm[2]);
        if (!file) file = path.join(dir, fm[1]);
      }
    }
    tests.push({
      id: `${t.pkg}::${t.name}`,
      framework: 'go',
      file: file || dir,
      name: t.name,
      fullName: t.name,
      ancestors: t.name.includes('/') ? t.name.split('/').slice(0, -1) : [],
      line,
      status: t.status === 'pass' ? 'passed' : t.status === 'fail' ? 'failed' : 'skipped',
      durationMs: Math.round(t.elapsed * 1000),
      message: t.status === 'fail' ? output.trim() : '',
      failureLine,
      package: t.pkg,
    });
  }
  const errors = [];
  for (const pkg of pkgFailed) {
    if (tests.some((t) => t.package === pkg && t.status === 'failed')) continue;
    const out = (pkgOutput.get(pkg) || '').trim();
    if (!out) continue;
    const loc = failureLocation(out, null, goPackageDir(pkg, root, mod));
    errors.push({ file: loc ? loc.file : goPackageDir(pkg, root, mod), line: loc ? loc.line : 1, message: out });
  }
  return { tests, errors };
}

function rustModuleFile(root, crateRoot, segments) {
  // segments: module path without the test fn name, inline `tests` modules included.
  const srcDir = path.dirname(crateRoot);
  for (let n = segments.length; n > 0; n--) {
    const segs = segments.slice(0, n);
    const cands = [path.join(srcDir, ...segs) + '.rs', path.join(srcDir, ...segs, 'mod.rs')];
    for (const c of cands) if (exists(c)) return c;
  }
  return crateRoot;
}

/** cargo test (libtest) human output. */
function parseCargoTestOutput(text, { root = '' } = {}) {
  const lines = String(text || '').split(/\r?\n/).map(stripAnsi);
  const results = [];
  let crateRoot = path.join(root || '.', 'src', 'lib.rs');
  if (!exists(crateRoot) && exists(path.join(root || '.', 'src', 'main.rs'))) crateRoot = path.join(root || '.', 'src', 'main.rs');
  let currentFile = crateRoot;
  let integration = false;
  const failures = new Map();
  let failName = null;
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    const run = /^\s*Running\s+(?:unittests\s+)?(\S+\.rs)\s/.exec(ln);
    if (run) {
      currentFile = path.resolve(root || '.', run[1]);
      integration = !/unittests/.test(ln);
      continue;
    }
    if (/^\s*Doc-tests\s/.test(ln)) { currentFile = crateRoot; integration = false; continue; }
    const doc = /^test\s+(\S+\.rs)\s+-\s+(.+?)\s+\(line\s+(\d+)\)\s+\.\.\.\s+(ok|FAILED|ignored)/.exec(ln);
    if (doc) {
      results.push({ name: doc[2], file: path.resolve(root || '.', doc[1]), line: Number(doc[3]), status: doc[4], doc: true });
      continue;
    }
    const t = /^test\s+(\S+)\s+\.\.\.\s+(ok|FAILED|ignored)\b/.exec(ln);
    if (t) {
      results.push({ name: t[1], file: currentFile, integration, status: t[2] });
      continue;
    }
    const fh = /^----\s+(\S+)\s+stdout\s+----$/.exec(ln);
    if (fh) { failName = fh[1]; failures.set(failName, []); continue; }
    if (failName) {
      if (/^failures:\s*$/.test(ln) || /^test result:/.test(ln)) { failName = null; continue; }
      failures.get(failName).push(ln);
    }
  }
  const tests = results.map((r) => {
    let file = r.file;
    let line = r.line || 0;
    const segs = r.name.split('::');
    const fn = segs[segs.length - 1];
    if (!r.doc) {
      if (!r.integration) file = rustModuleFile(root, file, segs.slice(0, -1).filter((s) => s !== 'tests'));
      line = findRustTestLine(readText(file), fn);
    }
    const msg = (failures.get(r.name) || []).join('\n').trim();
    let failureLine = 0;
    const pm = /panicked at (?:'[\s\S]*?', )?([^\s:]+\.rs):(\d+):(\d+)/.exec(msg);
    if (pm && path.resolve(root || '.', pm[1]) === path.resolve(file)) failureLine = Number(pm[2]);
    return {
      id: `${file}::${r.name}`,
      framework: 'cargo',
      file,
      name: fn,
      fullName: r.name,
      ancestors: segs.slice(0, -1),
      line,
      status: r.status === 'ok' ? 'passed' : r.status === 'FAILED' ? 'failed' : 'skipped',
      durationMs: 0,
      message: r.status === 'FAILED' ? (msg || 'test failed') : '',
      failureLine,
    };
  });
  const errors = [];
  if (!tests.length) {
    const errLine = lines.findIndex((l) => /^error(\[E\d+\])?:/.test(l));
    if (errLine !== -1) {
      const block = lines.slice(errLine, errLine + 30).join('\n');
      const loc = /-->\s+([^\s:]+\.rs):(\d+):(\d+)/.exec(block);
      errors.push({ file: loc ? path.resolve(root || '.', loc[1]) : crateRoot, line: loc ? Number(loc[2]) : 1, message: block.trim() });
    }
  }
  return { tests, errors };
}

// ---------------------------------------------------------------------------------------------
// node:test and mocha

function joinFailure(message, stack) {
  const m = String(message || '').trim();
  const s = String(stack || '').trim();
  if (!s) return m;
  if (!m || s.includes(m)) return s;
  return `${m}\n${s}`;
}

/**
 * Shared by the node:test parsers. Records arrive in completion order (children before their parent),
 * each with { name, nesting, file, line, pass, skip, todo, kind, failureType, message, stack, output }.
 */
function nodeTestResults(recs, { root = '', readSource = readText } = {}) {
  const stacks = new Map();
  for (const r of recs) {
    r.ancestors = [];
    const key = r.stackKey || '';
    if (!stacks.has(key)) stacks.set(key, []);
    const st = stacks.get(key);
    const kids = [];
    while (st.length && st[st.length - 1].nesting > r.nesting) kids.push(st.pop());
    r.desc = [];
    for (const k of kids.reverse()) {
      for (const d of [k, ...k.desc]) {
        d.ancestors.unshift(r.name);
        if (!d.file && r.file) d.file = r.file; // TAP only gives a location on failures
        r.desc.push(d);
      }
    }
    st.push(r);
  }
  const srcCache = new Map();
  const src = (f) => {
    if (!srcCache.has(f)) srcCache.set(f, f ? readSource(f) : '');
    return srcCache.get(f);
  };
  const tests = [];
  const errors = [];
  for (const r of recs) {
    const file = r.file ? path.resolve(root || '.', r.file) : '';
    const failed = !r.pass;
    const detail = failed ? stripAnsi(joinFailure(r.message, r.stack)) : '';
    // A file that crashed before defining tests is reported as a test named after the file.
    if (failed && r.nesting === 0 && file && (r.name === r.file || path.resolve(root || '.', r.name) === file)) {
      const message = stripAnsi(r.output || '').trim() || detail || 'Test file failed to run';
      const loc = failureLocation(message, file, root);
      errors.push({ file, line: loc ? loc.line : 1, message });
      continue;
    }
    if (r.kind === 'suite') {
      if (failed && r.failureType && r.failureType !== 'subtestsFailed') errors.push({ file: file || root, line: r.line || 1, message: detail || 'Suite failed' });
      continue;
    }
    let status = r.pass ? 'passed' : 'failed';
    if (r.skip || r.todo || (failed && r.failureType === 'cancelledByParent')) status = 'skipped';
    const line = r.line || (file ? findJsTestLine(src(file), r.name, r.ancestors) : 0);
    const fail = status === 'failed' ? failureLocation(detail, file, root) : null;
    const fullName = [...r.ancestors, r.name].join(' ');
    const reason = typeof r.skip === 'string' ? r.skip : typeof r.todo === 'string' ? r.todo : '';
    tests.push({
      id: `${file}::${fullName}`,
      framework: 'node-test',
      file: file || path.resolve(root || '.'),
      name: r.name,
      fullName,
      ancestors: r.ancestors.slice(),
      line,
      status,
      durationMs: Math.round(Number(r.durationMs) || 0),
      message: status === 'failed' ? detail : (r.failureType === 'cancelledByParent' ? `cancelled: ${detail}` : reason),
      failureLine: fail ? fail.line : 0,
    });
  }
  return { tests, errors };
}

/** NDJSON written by NODE_TEST_REPORTER_SOURCE (one object per finished test / suite). */
function parseNodeTestEvents(text, { root = '', readSource = readText } = {}) {
  const recs = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const ln = raw.trim();
    if (!ln || ln[0] !== '{') continue;
    let ev;
    try { ev = JSON.parse(ln); } catch (_) { continue; }
    if (ev.type !== 'pass' && ev.type !== 'fail') continue;
    recs.push({
      name: String(ev.name || ''),
      nesting: Number(ev.nesting) || 0,
      file: ev.file || '',
      stackKey: ev.file || '',
      line: Number(ev.line) || 0,
      pass: ev.type === 'pass',
      skip: ev.skip || false,
      todo: ev.todo || false,
      kind: ev.kind || 'test',
      durationMs: ev.durationMs,
      failureType: ev.failureType || '',
      message: ev.message || '',
      stack: ev.stack || '',
      output: ev.output || '',
    });
  }
  return nodeTestResults(recs, { root, readSource });
}

function unquoteYaml(v) {
  const s = String(v || '').trim();
  if (s === '~' || s === 'null') return '';
  const q = s[0];
  if ((q === "'" || q === '"' || q === '`') && s[s.length - 1] === q && s.length >= 2) {
    const body = s.slice(1, -1);
    if (q === "'" && !body.includes('\\')) return body.replace(/''/g, "'");
    return body.replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_, c) => {
      if (c === 'n') return '\n';
      if (c === 't') return '\t';
      if (c === 'r') return '\r';
      if (c[0] === 'u' || c[0] === 'x') return c.length > 1 ? String.fromCharCode(parseInt(c.slice(1), 16)) : c;
      return c;
    });
  }
  return s;
}

function unescapeTapName(s) {
  return String(s || '').replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
}

/**
 * node --test --test-reporter=tap. Failures carry `location: '/abs/file.js:LINE:COL'`; passing tests
 * inherit the file of a parent that has one, else `file` (the file that was run).
 */
function parseNodeTestTap(text, { root = '', file = '', readSource = readText } = {}) {
  const lines = String(text || '').split(/\r?\n/);
  const recs = [];
  let comments = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/^# /.test(ln) && !/^# Subtest: /.test(ln)) { comments.push(ln.slice(2)); continue; }
    const m = /^(\s*)(not ok|ok)\s+\d+(?:\s+-\s+(.*))?$/.exec(ln);
    if (!m) continue;
    let title = m[3] || '';
    let skip = false;
    let todo = false;
    const dm = /(^|[^\\])\s*#\s*(SKIP|TODO)\b\s*(.*)$/i.exec(title);
    if (dm) {
      title = title.slice(0, dm.index + dm[1].length).trimEnd();
      const reason = dm[3].trim() || true;
      if (/skip/i.test(dm[2])) skip = reason; else todo = reason;
    }
    const yaml = {};
    if (lines[i + 1] && lines[i + 1].trim() === '---') {
      let j = i + 2;
      const base = (/^\s*/.exec(lines[j] || '') || [''])[0].length;
      while (j < lines.length && lines[j].trim() !== '...') {
        const km = /^(\s*)([\w-]+):(?:\s(.*))?$/.exec(lines[j]);
        if (km && km[1].length === base) {
          const val = (km[3] || '').trim();
          if (/^[|>][-+]?$/.test(val)) {
            const block = [];
            while (j + 1 < lines.length && lines[j + 1].trim() !== '...' && (!lines[j + 1].trim() || (/^\s*/.exec(lines[j + 1])[0].length > base))) {
              j++;
              block.push(lines[j].slice(base + 2));
            }
            yaml[km[2]] = block.join('\n').replace(/\s+$/, '');
          } else {
            yaml[km[2]] = unquoteYaml(val);
          }
        }
        j++;
      }
      i = j;
    }
    const nesting = Math.floor(m[1].length / 4);
    let recFile = '';
    let line = 0;
    const loc = /^(.*):(\d+):(\d+)$/.exec(yaml.location || '');
    if (loc) { recFile = loc[1]; line = Number(loc[2]); }
    recs.push({
      name: unescapeTapName(title),
      nesting,
      file: recFile,
      line,
      pass: m[2] === 'ok',
      skip,
      todo,
      kind: yaml.type || 'test',
      durationMs: Number(yaml.duration_ms) || 0,
      failureType: yaml.failureType || '',
      message: yaml.error || '',
      stack: yaml.stack || '',
      output: nesting === 0 ? comments.join('\n') : '',
    });
    if (nesting === 0) comments = [];
  }
  const res = nodeTestResults(recs, { root, readSource });
  if (file) {
    const abs = path.resolve(root || '.', file);
    for (const t of res.tests) {
      if (t.file !== path.resolve(root || '.')) continue;
      t.file = abs;
      t.id = `${abs}::${t.fullName}`;
      if (!t.line) t.line = findJsTestLine(readSource(abs), t.name, t.ancestors);
    }
  }
  return res;
}

/** describe/context/suite chains in a JS file: [['outer'], ['outer', 'inner'], ...]. */
function jsSuiteChains(source) {
  const out = [];
  const stack = [];
  const re = /^(\s*)(?:describe|context|suite)(?:\.(?:only|skip))*\s*\(\s*(['"`])((?:\\.|(?!\2).)*)\2/;
  for (const ln of String(source || '').split(/\r?\n/)) {
    const m = re.exec(ln);
    if (!m) continue;
    const indent = m[1].replace(/\t/g, '    ').length;
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    stack.push({ name: m[3].replace(/\\(['"`\\])/g, '$1'), indent });
    out.push(stack.map((s) => s.name));
  }
  return out;
}

/** Mocha only reports fullTitle; recover the describe chain from the source when it matches. */
function mochaAncestors(source, fullTitle, title) {
  const prefix = String(fullTitle || '').endsWith(title) ? String(fullTitle).slice(0, fullTitle.length - title.length).trim() : '';
  if (!prefix) return [];
  const chain = jsSuiteChains(source).find((c) => c.join(' ') === prefix);
  return chain || [prefix];
}

/** Mocha's JSON reporter writes to stdout on versions without reporter-option output. */
function extractMochaJson(text) {
  const s = String(text || '');
  const at = s.search(/\{\s*"stats"\s*:/);
  if (at === -1) return '';
  const body = s.slice(at);
  try { JSON.parse(body); return body; } catch (_) {}
  const end = body.lastIndexOf('}');
  try { JSON.parse(body.slice(0, end + 1)); return body.slice(0, end + 1); } catch (_) { return ''; }
}

/** mocha --reporter json. */
function parseMochaJson(json, { root = '', readSource = readText } = {}) {
  const data = typeof json === 'string' ? JSON.parse(json) : json;
  const key = (t) => `${t.file || ''}\u0000${t.fullTitle || ''}`;
  const failed = new Map(((data && data.failures) || []).map((t) => [key(t), t]));
  const pending = new Set(((data && data.pending) || []).map(key));
  const seen = new Set();
  const srcCache = new Map();
  const src = (f) => {
    if (!srcCache.has(f)) srcCache.set(f, f ? readSource(f) : '');
    return srcCache.get(f);
  };
  const errText = (err) => stripAnsi(joinFailure(err && err.message, err && err.stack));
  const tests = [];
  for (const t of (data && data.tests) || []) {
    const k = key(t);
    seen.add(k);
    const file = t.file ? path.resolve(root || '.', t.file) : path.resolve(root || '.');
    const title = String(t.title || '');
    const fullTitle = String(t.fullTitle || title);
    const source = t.file ? src(file) : '';
    const ancestors = mochaAncestors(source, fullTitle, title);
    const f = failed.get(k);
    const err = (f && f.err) || t.err || {};
    const isFail = !!f || !!(err.message || err.stack);
    const status = isFail ? 'failed' : pending.has(k) ? 'skipped' : 'passed';
    const message = status === 'failed' ? errText(err) : '';
    const loc = message ? failureLocation(message, file, root) : null;
    tests.push({
      id: `${file}::${fullTitle}`,
      framework: 'mocha',
      file,
      name: title,
      fullName: fullTitle,
      ancestors,
      line: source ? findJsTestLine(source, title, ancestors) : 0,
      status,
      durationMs: Number(t.duration) || 0,
      message,
      failureLine: loc ? loc.line : 0,
    });
  }
  // Hook failures ("before all" hook for "x") and errors outside tests.
  const errors = [];
  for (const [k, f] of failed) {
    if (seen.has(k)) continue;
    const file = f.file ? path.resolve(root || '.', f.file) : path.resolve(root || '.');
    const message = [f.fullTitle, errText(f.err)].filter(Boolean).join('\n');
    const loc = failureLocation(message, f.file ? file : null, root);
    errors.push({ file: loc ? loc.file : file, line: loc ? loc.line : 1, message });
  }
  const stats = (data && data.stats) || {};
  return { tests, errors, durationMs: Number(stats.duration) || 0, success: !(Number(stats.failures) > 0) };
}

// ---------------------------------------------------------------------------------------------
// Command building

function which(name, extraDirs = []) {
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const home = os.homedir();
  const dirs = [
    ...String(process.env.PATH || '').split(path.delimiter),
    ...extraDirs,
    ...(process.platform === 'win32' ? [] : ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', path.join(home, '.cargo', 'bin'), '/usr/local/go/bin', path.join(home, 'go', 'bin'), path.join(home, '.local', 'bin')]),
  ].filter(Boolean);
  for (const d of dirs) {
    for (const ext of exts) {
      const p = path.join(d, name + ext);
      try { if (fs.statSync(p).isFile()) return p; } catch (_) {}
    }
  }
  return null;
}

function resolvePackageBin(root, pkgName, binName) {
  let dir = root;
  for (let guard = 0; guard < 32; guard++) {
    const pj = path.join(dir, 'node_modules', pkgName, 'package.json');
    const pkg = readJson(pj);
    if (pkg) {
      const bin = typeof pkg.bin === 'string' ? pkg.bin : pkg.bin && (pkg.bin[binName] || Object.values(pkg.bin)[0]);
      if (bin) return path.join(path.dirname(pj), bin);
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

function resolveNode() {
  try {
    const p = require('../paths').resolveNodeBinary();
    if (p) return p;
  } catch (_) {}
  if (!process.versions.electron) return process.execPath;
  return which('node');
}

function resolvePython(root) {
  const cands = process.platform === 'win32'
    ? [path.join(root, '.venv', 'Scripts', 'python.exe'), path.join(root, 'venv', 'Scripts', 'python.exe')]
    : [path.join(root, '.venv', 'bin', 'python'), path.join(root, 'venv', 'bin', 'python')];
  for (const c of cands) if (exists(c)) return c;
  return which('python3') || which('python');
}

function goRunPattern(name) {
  return String(name).split('/').map((p) => `^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`).join('/');
}

function tmpReport(ext) {
  return path.join(os.tmpdir(), `akron-test-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
}

// node:test custom reporter: one JSON line per finished test / suite, with file + line even for passes
// (the TAP reporter only gives a location on failures). Written to a private temp folder at run time
// because an external node cannot load files from inside app.asar.
const NODE_TEST_REPORTER_SOURCE = `'use strict';
module.exports = async function* akronReporter(source) {
  const output = new Map();
  for await (const ev of source) {
    const d = (ev && ev.data) || {};
    if (ev.type === 'test:stderr' || ev.type === 'test:stdout') {
      const k = d.file || '';
      const prev = output.get(k) || '';
      if (prev.length < 65536) output.set(k, prev + String(d.message || ''));
      continue;
    }
    if (ev.type !== 'test:pass' && ev.type !== 'test:fail') continue;
    const det = d.details || {};
    const rec = { type: ev.type === 'test:pass' ? 'pass' : 'fail', name: d.name, nesting: d.nesting, file: d.file || '', line: d.line || 0, column: d.column || 0, kind: det.type || 'test', skip: d.skip || false, todo: d.todo || false, durationMs: det.duration_ms || 0 };
    if (rec.type === 'fail') {
      const err = det.error || {};
      const cause = err.cause && typeof err.cause === 'object' ? err.cause : (err.cause != null ? { message: String(err.cause) } : err);
      rec.failureType = err.failureType || '';
      rec.message = String((cause && cause.message) || err.message || '');
      rec.stack = String((cause && cause.stack) || '');
      if (d.nesting === 0) rec.output = output.get(d.file || '') || '';
    }
    yield JSON.stringify(rec) + '\\n';
  }
};
`;

let nodeReporterPath = null;
function ensureNodeReporter() {
  try {
    if (nodeReporterPath && readText(nodeReporterPath) === NODE_TEST_REPORTER_SOURCE) return nodeReporterPath;
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-ntr-'));
    const p = path.join(dir, 'reporter.cjs');
    fs.writeFileSync(p, NODE_TEST_REPORTER_SOURCE, { mode: 0o600 });
    nodeReporterPath = p;
    process.once('exit', () => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) {} });
    return p;
  } catch (_) {
    return null;
  }
}

function splitArgs(s) {
  const out = [];
  const re = /"((?:\\.|[^"])*)"|'([^']*)'|(\S+)/g;
  let m;
  while ((m = re.exec(String(s || '')))) out.push(m[1] != null ? m[1] : m[2] != null ? m[2] : m[3]);
  return out;
}

// Node flags from `scripts.test` worth keeping (loaders, TS stripping, env files); the rest is ours.
const NODE_KEEP_FLAG = /^(--(import|require|loader|experimental-loader|conditions|env-file|env-file-if-exists|enable-source-maps|no-warnings|experimental-(?!test-coverage)[\w-]+|no-experimental-[\w-]+|test-concurrency|test-timeout|test-isolation|test-force-exit|test-only|test-skip-pattern|test-global-setup)|-r|-C)(=|$)/;
const NODE_VALUE_FLAG = /^(--(import|require|loader|experimental-loader|conditions|env-file|env-file-if-exists|test-concurrency|test-timeout|test-isolation|test-skip-pattern|test-global-setup|test-reporter|test-reporter-destination|test-name-pattern|test-shard|test-coverage-include|test-coverage-exclude|test-coverage-branches|test-coverage-functions|test-coverage-lines|watch-path|input-type)|-r|-C)$/;

/** { flags, targets } from a `node ... --test a b` npm script; targets only for whole-project runs. */
function nodeTestScriptArgs(script) {
  const seg = String(script || '').split(/&&|\|\||[;|]/).find((p) => NODE_TEST_SCRIPT.test(p));
  if (!seg) return { flags: [], targets: [] };
  const toks = splitArgs(seg);
  const at = toks.findIndex((t) => /(^|[/\\])node(\.exe)?$/.test(t));
  const flags = [];
  const targets = [];
  let afterTest = false;
  for (let i = at + 1; i < toks.length; i++) {
    const t = toks[i];
    if (t === '--test') { afterTest = true; continue; }
    if (t.startsWith('-')) {
      const keep = NODE_KEEP_FLAG.test(t);
      const takesValue = NODE_VALUE_FLAG.test(t) && i + 1 < toks.length;
      if (keep) flags.push(t);
      if (takesValue) { if (keep) flags.push(toks[i + 1]); i++; }
      continue;
    }
    if (afterTest) targets.push(t);
  }
  return { flags, targets };
}

/**
 * Builds the command for one run. Pure apart from resolving binaries, so tests can check args.
 * target: { file?, testName?, ancestors?, line? }
 */
function buildCommand(fw, target = {}, deps = {}) {
  const root = fw.root;
  // A file whose relative path starts with '-' would read as an option: give it absolute (the runners take both).
  const relFile = target.file ? (toPosix(path.relative(root, target.file)).startsWith('-') ? target.file : toPosix(path.relative(root, target.file))) : '';
  const name = target.testName || '';
  const ancestors = (target.ancestors || []).filter(Boolean);
  const nameParts = [...ancestors, name].filter(Boolean);
  const report = deps.reportFile || null;
  if (fw.id === 'vitest' || fw.id === 'jest') {
    const node = deps.node !== undefined ? deps.node : resolveNode();
    const bin = deps.bin !== undefined ? deps.bin : resolvePackageBin(root, fw.id, fw.id);
    const reportFile = report || tmpReport('json');
    const pattern = nameParts.length ? nameParts.map(escapeRegExp).join(' ') : '';
    let args;
    if (fw.id === 'vitest') {
      args = ['run', '--reporter=default', '--reporter=json', `--outputFile.json=${reportFile}`];
      if (relFile) args.push(relFile);
      if (pattern) args.push('-t', pattern);
    } else {
      args = ['--json', `--outputFile=${reportFile}`, '--testLocationInResults', '--watchAll=false'];
      if (relFile) args.push('--runTestsByPath', relFile);
      if (pattern) args.push('-t', pattern);
    }
    if (node && bin) return { cmd: node, args: [bin, ...args], cwd: root, reportFile, kind: 'json' };
    const npx = which('npx');
    if (!npx) return { error: `${FRAMEWORK_LABELS[fw.id]} is not installed (no node_modules/${fw.id}); run your package manager's install first.` };
    // Never shell:true with user-derived arguments (a test name with & | ^, a path with spaces): on Windows
    // npx.cmd goes through winSafeSpawn (see spawnSpecFor), which runs the shim's JS with node or quotes every argument.
    return { cmd: npx, args: ['--no-install', fw.id, ...args], cwd: root, reportFile, kind: 'json' };
  }
  if (fw.id === 'mocha') {
    const node = deps.node !== undefined ? deps.node : resolveNode();
    const bin = deps.bin !== undefined ? deps.bin : resolvePackageBin(root, 'mocha', 'mocha');
    const reportFile = report || tmpReport('json');
    const args = ['--reporter', 'json', '--reporter-option', `output=${reportFile}`];
    if (nameParts.length) args.push('--grep', `^${escapeRegExp(nameParts.join(' '))}$`);
    if (relFile) args.push(relFile);
    if (node && bin) return { cmd: node, args: [bin, ...args], cwd: root, reportFile, kind: 'mocha-json' };
    const npx = which('npx');
    if (!npx) return { error: 'Mocha is not installed (no node_modules/mocha); run your package manager\'s install first.' };
    return { cmd: npx, args: ['--no-install', 'mocha', ...args], cwd: root, reportFile, kind: 'mocha-json' };
  }
  if (fw.id === 'node-test') {
    const node = deps.node !== undefined ? deps.node : resolveNode();
    if (!node) return { error: 'Node.js was not found (needed for node --test).' };
    const reporter = deps.reporter !== undefined ? deps.reporter : ensureNodeReporter();
    const reportFile = report || tmpReport(reporter ? 'ndjson' : 'tap');
    const script = deps.testScript !== undefined ? deps.testScript : String(((readJson(path.join(root, 'package.json')) || {}).scripts || {}).test || '');
    const { flags, targets } = nodeTestScriptArgs(script);
    const reporterArg = reporter ? (process.platform === 'win32' ? require('url').pathToFileURL(reporter).href : reporter) : 'tap';
    const args = [...flags, '--test', '--test-reporter=spec', '--test-reporter-destination=stdout', `--test-reporter=${reporterArg}`, `--test-reporter-destination=${reportFile}`];
    if (nameParts.length) args.push(`--test-name-pattern=^${escapeRegExp(nameParts.join(' '))}$`);
    if (relFile) args.push(relFile);
    else args.push(...targets);
    return { cmd: node, args, cwd: root, reportFile, kind: reporter ? 'node-events' : 'node-tap', targetFile: target.file || '' };
  }
  if (fw.id === 'pytest') {
    const py = deps.python !== undefined ? deps.python : resolvePython(root);
    if (!py) return { error: 'Python was not found (looked for .venv, venv, python3, python).' };
    const reportFile = report || tmpReport('xml');
    const args = ['-m', 'pytest', '-o', 'junit_family=xunit1', `--junitxml=${reportFile}`, '-q', '-p', 'no:cacheprovider'];
    if (relFile) args.push(nameParts.length ? [relFile, ...nameParts].join('::') : relFile);
    return { cmd: py, args, cwd: root, reportFile, kind: 'junit' };
  }
  if (fw.id === 'go') {
    const go = deps.go !== undefined ? deps.go : which('go');
    if (!go) return { error: 'Go was not found on PATH.' };
    const pkgDir = target.file ? toPosix(path.relative(root, path.dirname(target.file))) : '';
    const args = ['test', '-json'];
    if (nameParts.length) args.push('-run', goRunPattern(nameParts.join('/')));
    args.push(pkgDir ? `./${pkgDir}` : './...');
    return { cmd: go, args, cwd: root, kind: 'go-json' };
  }
  if (fw.id === 'cargo') {
    const cargo = deps.cargo !== undefined ? deps.cargo : which('cargo');
    if (!cargo) return { error: 'cargo was not found on PATH.' };
    const args = ['test', '--no-fail-fast'];
    if (target.file && /^tests\/[^/]+\.rs$/.test(relFile)) args.push('--test', path.basename(relFile, '.rs'));
    if (name) args.push(name);
    args.push('--', '--color=never');
    return { cmd: cargo, args, cwd: root, kind: 'cargo-text', env: { CARGO_TERM_COLOR: 'never' } };
  }
  return { error: `Unsupported framework: ${fw.id}` };
}

function parseRun(fw, plan, stdout, reportText) {
  const root = fw.root;
  if (plan.kind === 'json') {
    if (!reportText) return { tests: [], errors: [] };
    return parseJestJson(reportText, { root, framework: fw.id });
  }
  if (plan.kind === 'mocha-json') {
    const json = reportText || extractMochaJson(stdout);
    return json ? parseMochaJson(json, { root }) : { tests: [], errors: [] };
  }
  if (plan.kind === 'node-events') return parseNodeTestEvents(reportText, { root });
  if (plan.kind === 'node-tap') return parseNodeTestTap(reportText, { root, file: plan.targetFile });
  if (plan.kind === 'junit') return reportText ? parsePytestJunit(reportText, { root }) : { tests: [], errors: [] };
  if (plan.kind === 'go-json') return parseGoTestJson(stdout, { root });
  if (plan.kind === 'cargo-text') return parseCargoTestOutput(stdout, { root });
  return { tests: [], errors: [] };
}

// ---------------------------------------------------------------------------------------------
// Running

const runs = new Map(); // runId -> child

function cancelTestRun(runId) {
  const child = runs.get(runId);
  if (!child) return { ok: false, error: 'No such run' };
  // The whole tree: `cargo test` (or cmd.exe for npx on Windows) has the real test program as a child
  // holding our pipes, so killing only the runner left it spinning and 'close' never came (hunt, 12 Dec 2026).
  try { require('../lifecycle').killTree(child, { graceMs: 1500 }); } catch (_) {
    try { child.kill('SIGTERM'); } catch (__) {}
    const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch (__) {} }, 1500);
    if (t.unref) t.unref();
  }
  return { ok: true };
}

function cancelAll() {
  for (const id of [...runs.keys()]) cancelTestRun(id);
}

/**
 * Runs tests and resolves to a normalized result:
 * { ok, runId, framework, root, command, exitCode, summary, tests:[{file,line,name,status,message,...}], errors, output }
 */
/**
 * The spawn call for a plan: on Windows a .cmd/.bat command (npx.cmd) becomes either `node <shim's js>` or
 * cmd.exe /d /s /c with every argument quoted and windowsVerbatimArguments, never shell:true with raw arguments.
 */
function spawnSpecFor(plan, platform = process.platform) {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(String(plan.cmd || ''))) return { cmd: plan.cmd, args: plan.args, verbatim: false };
  return require('../cli-runner').winSpawnSpec(plan.cmd, plan.args, { platform });
}

function runTests(payload = {}, { onOutput } = {}) {
  const cwd = payload.cwd ? path.resolve(payload.cwd) : '';
  const runId = payload.runId || `test-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  if (!cwd || !exists(cwd)) return Promise.resolve({ ok: false, runId, error: 'Workspace folder not found' });
  const file = payload.file ? path.resolve(cwd, payload.file) : '';
  if (file && !isInside(file, cwd)) return Promise.resolve({ ok: false, runId, error: 'File is outside the workspace' });
  let fw = null;
  if (file) fw = frameworkForFile(cwd, file, payload.framework);
  else {
    const det = detectFrameworks(cwd).frameworks;
    fw = (payload.framework && det.find((f) => f.id === payload.framework)) || det[0] || null;
  }
  if (!fw) return Promise.resolve({ ok: false, runId, error: file ? `No supported test framework found for ${path.basename(file)} (vitest, jest, mocha, node:test, pytest, go test, cargo test).` : 'No supported test framework detected in this workspace.' });
  const plan = buildCommand(fw, { file, testName: payload.testName, ancestors: payload.ancestors });
  if (plan.error) return Promise.resolve({ ok: false, runId, framework: fw.id, error: plan.error });

  const started = Date.now();
  const timeoutMs = Math.max(5000, Number(payload.timeoutMs) || DEFAULT_TIMEOUT_MS);
  const command = [plan.cmd, ...plan.args].map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ');
  return new Promise((resolve) => {
    let out = '';
    let truncated = false;
    let child;
    const env = { ...process.env, ...(plan.env || {}), CI: process.env.CI || '1', FORCE_COLOR: '0', NO_COLOR: '1' };
    delete env.NODE_TEST_CONTEXT; // set when Akron itself runs under node --test; it would hijack the child's reporters
    const binDir = path.dirname(plan.cmd);
    if (path.isAbsolute(plan.cmd)) env.PATH = [binDir, env.PATH || ''].filter(Boolean).join(path.delimiter);
    try {
      const sp = spawnSpecFor(plan);
      child = spawn(sp.cmd, sp.args, { cwd: plan.cwd, env, windowsHide: true, ...(sp.verbatim ? { windowsVerbatimArguments: true } : {}) });
    } catch (err) {
      resolve({ ok: false, runId, framework: fw.id, command, error: err && err.message ? err.message : String(err) });
      return;
    }
    runs.set(runId, child);
    // One streaming decoder per pipe: a multibyte character split across two chunks must not become U+FFFD.
    const decoders = new Map();
    const onChunk = (chunk, pipe) => {
      if (!decoders.has(pipe)) decoders.set(pipe, new StringDecoder('utf8'));
      const s = Buffer.isBuffer(chunk) ? decoders.get(pipe).write(chunk) : String(chunk);
      if (!s) return;
      if (out.length < MAX_CAPTURE) out += s;
      else truncated = true;
      if (onOutput) { try { onOutput({ runId, data: s }); } catch (_) {} }
    };
    child.stdout.on('data', (c) => onChunk(c, 'stdout'));
    child.stderr.on('data', (c) => onChunk(c, 'stderr'));
    const timer = setTimeout(() => { cancelTestRun(runId); }, timeoutMs);
    if (timer.unref) timer.unref();
    let settled = false;
    const finish = (code, spawnErr) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      runs.delete(runId);
      let reportText = '';
      if (plan.reportFile) {
        reportText = readText(plan.reportFile, 64 * 1024 * 1024);
        try { fs.unlinkSync(plan.reportFile); } catch (_) {}
      }
      let parsed = { tests: [], errors: [] };
      let parseError = null;
      try { parsed = parseRun(fw, plan, out, reportText); } catch (err) { parseError = err && err.message ? err.message : String(err); }
      const tests = parsed.tests || [];
      const errors = parsed.errors || [];
      const durationMs = Date.now() - started;
      const output = stripAnsi(out);
      const ran = tests.length > 0 || errors.length > 0;
      resolve({
        ok: !spawnErr && (ran || code === 0),
        runId,
        framework: fw.id,
        label: FRAMEWORK_LABELS[fw.id],
        root: fw.root,
        file: file || null,
        testName: payload.testName || null,
        command,
        exitCode: code,
        summary: summarize(tests, durationMs),
        tests,
        errors,
        output: output.length > 64 * 1024 ? output.slice(-64 * 1024) : output,
        truncated,
        error: spawnErr ? spawnErr : (!ran && code !== 0 ? (parseError || lastLines(output, 12) || `Test command exited with code ${code}`) : null),
      });
    };
    child.on('error', (err) => finish(null, err && err.message ? err.message : String(err)));
    child.on('close', (code) => finish(code == null ? -1 : code, null));
    // If a grandchild still holds the pipes after the runner exits, 'close' may never come: finish anyway.
    child.on('exit', (code) => {
      const t = setTimeout(() => {
        if (settled) return;
        try { child.stdout.destroy(); child.stderr.destroy(); } catch (_) {}
        finish(code == null ? -1 : code, null);
      }, 2000);
      if (t.unref) t.unref();
    });
  });
}

function lastLines(s, n) {
  return String(s || '').trim().split(/\r?\n/).slice(-n).join('\n');
}

module.exports = {
  detectFrameworks,
  frameworkForFile,
  buildCommand,
  spawnSpecFor,
  runTests,
  cancelTestRun,
  cancelAll,
  parseJestJson,
  parsePytestJunit,
  parseGoTestJson,
  parseCargoTestOutput,
  parseNodeTestEvents,
  parseNodeTestTap,
  parseMochaJson,
  extractMochaJson,
  nodeTestScriptArgs,
  NODE_TEST_REPORTER_SOURCE,
  findJsTestLine,
  findPyTestLine,
  findGoTestLine,
  findRustTestLine,
  failureLocation,
  languageOfFile,
  FRAMEWORK_LABELS,
};
