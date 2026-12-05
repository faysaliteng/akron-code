'use strict';
// Inline test runner for the IDE: detects vitest / jest / pytest / go test / cargo test, runs them with
// machine-readable output and maps every result to file + line for Monaco gutter decorations.
//
//   vitest  -> --reporter=json --outputFile.json=<tmp>
//   jest    -> --json --outputFile=<tmp> --testLocationInResults
//   pytest  -> --junitxml=<tmp> -o junit_family=xunit1 (adds file/line attributes)
//   go      -> go test -json
//   cargo   -> cargo test (libtest text output is parsed)

const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const JS_EXT = new Set(['.js', '.jsx', '.ts', '.tsx', '.mjs', '.cjs', '.mts', '.cts']);
const MAX_CAPTURE = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000;
const FRAMEWORK_LABELS = { vitest: 'Vitest', jest: 'Jest', pytest: 'pytest', go: 'go test', cargo: 'cargo test' };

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
  return out;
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

const LANG_FRAMEWORKS = { js: ['vitest', 'jest'], py: ['pytest'], go: ['go'], rust: ['cargo'] };

/** Nearest project (walking up from the file to the workspace root) whose framework fits the file. */
function frameworkForFile(cwd, file, preferred = null) {
  const lang = languageOfFile(file);
  if (!lang) return null;
  const allowed = LANG_FRAMEWORKS[lang];
  const stopAt = cwd && exists(cwd) ? path.resolve(cwd) : path.parse(path.resolve(file)).root;
  let dir = path.dirname(path.resolve(file));
  for (let guard = 0; guard < 64; guard++) {
    const found = frameworksAt(dir).filter((f) => allowed.includes(f.id));
    if (found.length) {
      const pick = (preferred && found.find((f) => f.id === preferred)) || found[0];
      return { ...pick, label: FRAMEWORK_LABELS[pick.id] };
    }
    if (path.resolve(dir) === stopAt) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  // pytest also runs plain test_*.py files without any config.
  if (lang === 'py' && /(^|[\\/])(test_[^\\/]*|[^\\/]*_test)\.py$/.test(file)) return { id: 'pytest', root: stopAt, reason: 'test file name', label: FRAMEWORK_LABELS.pytest };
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
  const re = new RegExp(`\\b(?:it|test|describe|suite|bench)(?:\\.(?:only|skip|todo|concurrent|each\\s*\\([^)]*\\)|fails))*\\s*\\(\\s*${q}`);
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

/**
 * Builds the command for one run. Pure apart from resolving binaries, so tests can check args.
 * target: { file?, testName?, ancestors?, line? }
 */
function buildCommand(fw, target = {}, deps = {}) {
  const root = fw.root;
  const relFile = target.file ? toPosix(path.relative(root, target.file)) : '';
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
    return { cmd: npx, args: ['--no-install', fw.id, ...args], cwd: root, reportFile, kind: 'json', shell: process.platform === 'win32' };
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
  try { child.kill('SIGTERM'); } catch (_) {}
  const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch (_) {} }, 1500);
  if (t.unref) t.unref();
  return { ok: true };
}

function cancelAll() {
  for (const id of [...runs.keys()]) cancelTestRun(id);
}

/**
 * Runs tests and resolves to a normalized result:
 * { ok, runId, framework, root, command, exitCode, summary, tests:[{file,line,name,status,message,...}], errors, output }
 */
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
  if (!fw) return Promise.resolve({ ok: false, runId, error: file ? `No supported test framework found for ${path.basename(file)} (vitest, jest, pytest, go test, cargo test).` : 'No supported test framework detected in this workspace.' });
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
    const binDir = path.dirname(plan.cmd);
    if (path.isAbsolute(plan.cmd)) env.PATH = [binDir, env.PATH || ''].filter(Boolean).join(path.delimiter);
    try {
      child = spawn(plan.cmd, plan.args, { cwd: plan.cwd, env, windowsHide: true, shell: !!plan.shell });
    } catch (err) {
      resolve({ ok: false, runId, framework: fw.id, command, error: err && err.message ? err.message : String(err) });
      return;
    }
    runs.set(runId, child);
    const onChunk = (chunk) => {
      const s = chunk.toString('utf8');
      if (out.length < MAX_CAPTURE) out += s;
      else truncated = true;
      if (onOutput) { try { onOutput({ runId, data: s }); } catch (_) {} }
    };
    child.stdout.on('data', onChunk);
    child.stderr.on('data', onChunk);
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
  });
}

function lastLines(s, n) {
  return String(s || '').trim().split(/\r?\n/).slice(-n).join('\n');
}

module.exports = {
  detectFrameworks,
  frameworkForFile,
  buildCommand,
  runTests,
  cancelTestRun,
  cancelAll,
  parseJestJson,
  parsePytestJunit,
  parseGoTestJson,
  parseCargoTestOutput,
  findJsTestLine,
  findPyTestLine,
  findGoTestLine,
  findRustTestLine,
  failureLocation,
  languageOfFile,
  FRAMEWORK_LABELS,
};
