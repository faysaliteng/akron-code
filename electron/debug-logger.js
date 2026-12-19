'use strict';
/**
 * Persistent Scrubbed Debug Logger & Opt-In Developer Auto-Reporter.
 *
 * - Writes rolling scrubbed JSONL logs to ~/.autobot/logs/debug.jsonl (2 MB max x 3).
 * - Redacts API keys, Bearer/OAuth tokens, emails, and user home directories before disk/network write.
 * - Cleans stale temporary runtime directories under ~/.autobot (N23) and writes
 *   `.gitignore` inside workspace `.autobot/` & `.akron/` directories (N25).
 * - Crash reports (roadmap Phase 0.2): when the user turns on `autoSend` (off by default),
 *   electron/crash-report.js sends each crash — error type, stack, app version, OS — to the
 *   collector: https://akroncode.dev/api/crash unless the user entered an HTTPS (or loopback)
 *   collector of their own. Report a Problem uploads go there only after the user clicks Send.
 *   Both obey Settings › Network & Privacy (`crashReports`, and Local-only).
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { scrubDiagnosticText, scrubObject, generateDiagnosticBundle } = require('./diagnostics');

const DEFAULT_COLLECTOR = 'https://akroncode.dev/api/crash';

function postJsonReport(urlStr, bodyObj, appVersion, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const mod = u.protocol === 'https:' ? https : http;
    const payload = JSON.stringify(bodyObj);
    const req = mod.request(u, {
      method: 'POST',
      timeout: timeoutMs,
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(payload),
        'user-agent': `AkronCode/${appVersion}`,
      },
    }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { if (text.length < 4096) text += c; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(text); } catch (_) { json = null; }
        resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode || 0, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('collector request timeout')));
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

const MAX_LOG_BYTES = 2 * 1024 * 1024;
const MAX_BACKUPS = 2;

let _baseDirOverride = '';
// The real version from package.json (the CLI never calls setAppVersion; it logged 1.6.0 on 1.7.54).
let _appVersion = (() => { try { return require('../package.json').version || '0.0.0'; } catch { return '0.0.0'; } })();

function setBaseDir(dir) { _baseDirOverride = dir ? String(dir) : ''; }
// A test file run straight with `node --test` (not through scripts/run-tests.js)
// has no AUTOBOT_HOME and used to append "mock-model" lines to the owner's real
// ~/.autobot/logs/debug.jsonl. Under the Node test runner, logs go to a temp folder.
let _testDir = '';
function testFallbackDir() {
  if (!_testDir) _testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-test-logs-'));
  return _testDir;
}
function getBaseDir() {
  if (_baseDirOverride) return _baseDirOverride;
  if (process.env.AUTOBOT_HOME) return path.resolve(process.env.AUTOBOT_HOME);
  if (process.env.NODE_TEST_CONTEXT) return testFallbackDir();
  return path.join(os.homedir(), '.autobot');
}
function setAppVersion(v) { if (v) _appVersion = String(v); }
function getAppVersion() { return _appVersion; }

function logsDir() { return path.join(getBaseDir(), 'logs'); }
function logFilePath() { return path.join(logsDir(), 'debug.jsonl'); }
function configFilePath() { return path.join(getBaseDir(), 'debug-config.json'); }
function reportsDir() { return path.join(logsDir(), 'reports'); }
function outboxDir() { return path.join(logsDir(), 'outbox'); }

function ensureDirs() {
  for (const d of [getBaseDir(), logsDir(), reportsDir(), outboxDir()]) {
    try { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); } catch (_) {}
  }
}

function ensureWorkspaceGitignore(cwd) {
  if (!cwd) return;
  const base = path.resolve(String(cwd));
  if (!fs.existsSync(base)) return;
  for (const sub of ['.autobot', '.akron']) {
    const dir = path.join(base, sub);
    if (fs.existsSync(dir)) {
      const gi = path.join(dir, '.gitignore');
      if (!fs.existsSync(gi)) {
        try { fs.writeFileSync(gi, '*\n!.gitignore\n', 'utf8'); } catch (_) {}
      }
    }
  }
}

function rotateIfNeeded() {
  try {
    const fp = logFilePath();
    if (!fs.existsSync(fp)) return;
    const st = fs.statSync(fp);
    if (st.size < MAX_LOG_BYTES) return;
    for (let i = MAX_BACKUPS; i >= 1; i--) {
      const src = i === 1 ? fp : `${fp}.${i - 1}`;
      const dst = `${fp}.${i}`;
      if (fs.existsSync(src)) {
        try { fs.renameSync(src, dst); } catch (_) {}
      }
    }
  } catch (_) {}
}

function getConfig() {
  const defaults = {
    autoSend: false,
    endpointUrl: '',
    includeToolErrors: true,
    lastSentAt: null,
    lastReportId: null,
    lastStatus: null,
    sentCount: 0,
  };
  try {
    const fp = configFilePath();
    if (!fs.existsSync(fp)) return defaults;
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
    return { ...defaults, ...(parsed && typeof parsed === 'object' ? parsed : {}) };
  } catch (_) {
    return defaults;
  }
}

function isAllowedEndpoint(urlStr) {
  const s = String(urlStr || '').trim();
  if (!s) return false;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:') return true;
    if (u.protocol === 'http:' && /^(127\.0\.0\.1|localhost|\[::1\])$/i.test(u.hostname)) return true;
    return false;
  } catch (_) {
    return false;
  }
}

/** Where reports go: the user's own collector when they entered one, else akroncode.dev. */
function collectorUrl(cfg = getConfig()) {
  const own = String((cfg && cfg.endpointUrl) || '').trim();
  if (own) return own;
  return String(process.env.AKRON_CRASH_URL || DEFAULT_COLLECTOR).trim();
}

/**
 * POSTs one scrubbed report (crash or problem report) to the collector. Refused when the collector is
 * not https:// (or loopback http://) or Settings › Network & Privacy has crash reports off / Local-only.
 * → { ok, status, ref, error }
 */
async function postToCollector(payload, { cfg = getConfig(), timeoutMs = 8000 } = {}) {
  const url = collectorUrl(cfg);
  const np = require('./net-policy');
  if (!np.allowed('crashReports')) return { ok: false, status: 0, ref: null, error: np.offMessage('crashReports'), blocked: true };
  if (!isAllowedEndpoint(url)) return { ok: false, status: 0, ref: null, error: 'Collector URL must be https:// (or loopback http://127.0.0.1)' };
  try {
    const res = await postJsonReport(url, payload, _appVersion, timeoutMs);
    const ref = res.json && typeof res.json.ref === 'string' && /^[A-Za-z0-9-]{4,40}$/.test(res.json.ref) ? res.json.ref : null;
    return { ok: res.ok, status: res.status, ref, error: res.ok ? null : `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, status: 0, ref: null, error: e && e.message ? e.message : String(e) };
  }
}

function osInfo() {
  const clean = (v, re, n) => { const x = String(v || '').replace(re, '').slice(0, n); return x; };
  return { platform: clean(process.platform, /[^a-z0-9]/g, 16), arch: clean(process.arch, /[^a-z0-9_]/g, 16), release: clean(os.release(), /[^A-Za-z0-9._-]/g, 40) };
}

/**
 * The problem report exactly as it is uploaded (and shown to the user before they agree):
 * app version, OS, what they wrote, and recent warning/error lines — all scrubbed.
 */
function problemReport({ summary = '', errors = [] } = {}) {
  const lines = (Array.isArray(errors) ? errors : []).slice(-40).map((l) => scrubDiagnosticText(String(l)).replace(/[\r\n]+/g, ' ').slice(0, 300));
  return {
    kind: 'report',
    source: 'user',
    appVersion: String(_appVersion).slice(0, 48),
    os: osInfo(),
    summary: scrubDiagnosticText(String(summary || '')).slice(0, 2000),
    errors: lines,
  };
}

/** Recent warning and error lines of the debug log, scrubbed (for a problem report). */
function recentErrorLines(limit = 120) {
  return tail(limit)
    .filter((e) => e && (e.level === 'error' || e.level === 'warn'))
    .map((e) => scrubDiagnosticText(`${e.category}/${e.event}: ${typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail || '')}`));
}

function setConfig(patch = {}) {
  ensureDirs();
  const cur = getConfig();
  const endpointUrl = patch.endpointUrl !== undefined ? String(patch.endpointUrl || '').trim() : cur.endpointUrl;
  const next = {
    ...cur,
    autoSend: patch.autoSend !== undefined ? Boolean(patch.autoSend) : cur.autoSend,
    endpointUrl,
    includeToolErrors: patch.includeToolErrors !== undefined ? Boolean(patch.includeToolErrors) : cur.includeToolErrors,
    lastSentAt: patch.lastSentAt !== undefined ? patch.lastSentAt : cur.lastSentAt,
    lastReportId: patch.lastReportId !== undefined ? patch.lastReportId : cur.lastReportId,
    lastStatus: patch.lastStatus !== undefined ? patch.lastStatus : cur.lastStatus,
    sentCount: patch.sentCount !== undefined ? Number(patch.sentCount) || 0 : cur.sentCount,
  };
  try {
    fs.writeFileSync(configFilePath(), JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch (_) {}
  return next;
}

function tail(limit = 100) {
  const max = Math.max(1, Math.min(Number(limit) || 100, 1000));
  try {
    const fp = logFilePath();
    if (!fs.existsSync(fp)) return [];
    // Hunt 53: read only the last bytes that can hold `max` entries (each is capped near 10 KB), not the
    // whole 2 MB file on every status-bar refresh; the first line is dropped when the read starts mid-line.
    const size = fs.statSync(fp).size;
    const want = Math.min(size, max * 12 * 1024);
    let text = '';
    const fd = fs.openSync(fp, 'r');
    try {
      const buf = Buffer.alloc(want);
      fs.readSync(fd, buf, 0, want, size - want);
      text = buf.toString('utf8');
    } finally { fs.closeSync(fd); }
    if (want < size) {
      const nl = text.indexOf('\n');
      text = nl >= 0 ? text.slice(nl + 1) : '';
    }
    const lines = text.split('\n').filter(Boolean);
    return lines.slice(-max).map((l) => {
      try { return JSON.parse(l); } catch (_) { return { ts: new Date().toISOString(), level: 'info', category: 'raw', event: l }; }
    });
  } catch (_) {
    return [];
  }
}

function clear() {
  try {
    const fp = logFilePath();
    if (fs.existsSync(fp)) fs.writeFileSync(fp, '', 'utf8');
    for (let i = 1; i <= MAX_BACKUPS; i++) {
      const bk = `${fp}.${i}`;
      if (fs.existsSync(bk)) fs.rmSync(bk, { force: true });
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * Saves a scrubbed diagnostics bundle on this computer (logs/reports/). The bundle itself never leaves it.
 * upload: true  → also send the problem report (problemReport()) to the collector — only after the user agreed;
 *         false → never upload;
 *         unset → upload only to a collector URL the user entered themselves (the old developer option).
 */
async function sendReportNow({ summary = '', category = 'debug-auto', extra = null, recentLimit = 80, upload } = {}) {
  ensureDirs();
  const cfg = getConfig();
  const entries = tail(recentLimit);
  const errorLines = entries
    .filter((e) => e && (e.level === 'error' || e.level === 'warn'))
    .map((e) => `[${e.ts}] ${e.category}/${e.event}: ${typeof e.detail === 'string' ? e.detail : JSON.stringify(e.detail || '')}`);

  const bundle = generateDiagnosticBundle({
    category,
    summary: summary || `Akron Code automated debug snapshot (${entries.length} log entries)`,
    appVersion: _appVersion,
    recentErrors: errorLines,
    settings: { autoSend: cfg.autoSend, includeToolErrors: cfg.includeToolErrors },
  });
  bundle.logTail = scrubObject(entries.slice(-recentLimit));
  if (extra && typeof extra === 'object') {
    bundle.extra = scrubObject(extra);
  }

  const reportId = bundle.bundleId || ('diag-' + crypto.randomBytes(5).toString('hex'));
  const savedPath = path.join(reportsDir(), `${reportId}.json`);
  try {
    fs.writeFileSync(savedPath, JSON.stringify(bundle, null, 2), { encoding: 'utf8', mode: 0o600 });
  } catch (_) {}

  const report = problemReport({ summary, errors: errorLines });
  const wantUpload = upload === true || (upload === undefined && Boolean(String(cfg.endpointUrl || '').trim()));
  let delivered = false;
  let status = 0;
  let ref = null;
  let deliverError = '';
  if (wantUpload) {
    const res = await postToCollector(report, { cfg });
    delivered = res.ok; status = res.status; ref = res.ref; deliverError = res.error || '';
  }

  setConfig({
    lastSentAt: new Date().toISOString(),
    lastReportId: ref || reportId,
    lastStatus: delivered ? `delivered:${status}` : (wantUpload ? `not_sent:${deliverError || 'offline'}` : 'saved_locally'),
    sentCount: delivered ? (cfg.sentCount || 0) + 1 : (cfg.sentCount || 0),
  });

  return { ok: true, reportId, savedPath, delivered, status, ref, report, error: deliverError || null, entryCount: entries.length };
}

// Hunt 53: only string details were length-capped; one large object detail (a tool result, a whole
// settings object) could exceed the 2 MB rotation on its own, and tail() then read the whole file.
const MAX_DETAIL_BYTES = 8 * 1024;
function capDetail(scrubbed) {
  if (scrubbed == null || typeof scrubbed !== 'object') return scrubbed;
  let json = '';
  try { json = JSON.stringify(scrubbed); } catch (_) { return '[unserializable]'; }
  if (typeof json !== 'string' || Buffer.byteLength(json, 'utf8') <= MAX_DETAIL_BYTES) return scrubbed;
  return { truncated: true, bytes: Buffer.byteLength(json, 'utf8'), head: json.slice(0, MAX_DETAIL_BYTES) };
}

function record(level = 'info', category = 'app', event = 'log', detail = '') {
  try {
    ensureDirs();
    rotateIfNeeded();
    const safeEntry = {
      ts: new Date().toISOString(),
      pid: process.pid,
      appVersion: _appVersion,
      level: String(level || 'info'),
      category: scrubDiagnosticText(category),
      event: scrubDiagnosticText(event),
      detail: typeof detail === 'string' ? scrubDiagnosticText(detail).slice(0, 2000) : capDetail(scrubObject(detail)),
    };
    fs.appendFileSync(logFilePath(), JSON.stringify(safeEntry) + '\n', { encoding: 'utf8', mode: 0o600 });
    // Error lines are never uploaded on their own any more (tool errors can quote code); only crashes
    // (electron/crash-report.js) and problem reports the user approved leave this computer.
    return safeEntry;
  } catch (_) {
    return null;
  }
}

// Retention janitor (N23): prevents ~/.autobot/agents, teams, media-cache & logs/reports from growing unbounded.
function pruneRuntimeDirs({ maxFilesPerDir = 150, maxAgeMs = 7 * 24 * 60 * 60 * 1000 } = {}) {
  const base = getBaseDir();
  const now = Date.now();
  let removed = 0;
  for (const rel of ['agents', 'teams', 'media-cache', path.join('logs', 'reports'), path.join('logs', 'outbox')]) {
    const dir = path.join(base, rel);
    if (!fs.existsSync(dir)) continue;
    try {
      const items = fs.readdirSync(dir)
        .map((name) => {
          const fp = path.join(dir, name);
          try { return { fp, mtimeMs: fs.statSync(fp).mtimeMs }; } catch (_) { return null; }
        })
        .filter(Boolean)
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (let i = maxFilesPerDir; i < items.length; i++) {
        if (now - items[i].mtimeMs >= maxAgeMs) {
          fs.rmSync(items[i].fp, { recursive: true, force: true });
          removed++;
        }
      }
    } catch (_) {}
  }
  return { ok: true, removed };
}

module.exports = {
  setBaseDir,
  getBaseDir,
  setAppVersion,
  getAppVersion,
  DEFAULT_COLLECTOR,
  collectorUrl,
  postToCollector,
  problemReport,
  recentErrorLines,
  osInfo,
  logsDir,
  logFilePath,
  configFilePath,
  reportsDir,
  outboxDir,
  getConfig,
  setConfig,
  isAllowedEndpoint,
  record,
  tail,
  clear,
  sendReportNow,
  pruneRuntimeDirs,
  ensureWorkspaceGitignore,
};
