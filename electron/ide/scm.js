'use strict';
// Source Control parity for the IDE (main process):
//  - diff pairs: HEAD <-> index (staged) and index <-> working tree
//  - merge conflicts: unmerged paths, the three index stages (:1: base, :2: ours, :3: theirs), mark resolved
//  - agentic commit message / PR title+body from a capped, secret-filtered diff
// Pure helpers (secret filtering, diff capping, response parsing) are exported for tests.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { safeGitArgs } = require('../git-safe');

const MAX_MODEL_DIFF_BYTES = 20 * 1024;
const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

function gitRun(args, cwd, { timeout = 30000, allowFail = false } = {}) {
  return new Promise((resolve, reject) => {
    execFile('git', safeGitArgs(args, { cwd }), { cwd, encoding: 'utf8', windowsHide: true, timeout, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        if (allowFail) return resolve(null);
        const e = new Error(String(stderr || err.message || err).trim());
        return reject(e);
      }
      resolve(String(stdout || ''));
    });
  });
}

function realish(p) {
  try { return fs.realpathSync(p); } catch (_) {}
  try { return path.join(fs.realpathSync(path.dirname(p)), path.basename(p)); } catch (_) {}
  return p;
}

async function repoRoot(cwd) {
  const out = await gitRun(['rev-parse', '--show-toplevel'], cwd || process.cwd(), { allowFail: true });
  return out ? out.trim() : null;
}

// Absolute, repo-relative or cwd-relative path -> repo-relative forward-slash path (null if outside).
function toRel(root, cwd, p) {
  const raw = String(p == null ? '' : p).trim();
  if (!raw) return null;
  const abs = path.isAbsolute(raw) ? realish(path.resolve(raw)) : realish(path.resolve(cwd || root, raw));
  let r = path.relative(root, abs);
  if (!r || r.startsWith('..') || path.isAbsolute(r)) {
    // Maybe it was repo-relative while cwd is a subfolder.
    r = path.relative(root, path.resolve(root, raw));
    if (!r || r.startsWith('..') || path.isAbsolute(r)) return null;
  }
  return r.split(path.sep).join('/');
}

function looksBinary(s) {
  return typeof s === 'string' && s.slice(0, 8000).includes('\0');
}

// ---- Blobs & diff pairs ----------------------------------------------------

// spec: 'HEAD' | 'INDEX' | '1' | '2' | '3'
async function showBlob(root, spec, rel) {
  const ref = spec === 'HEAD' ? `HEAD:${rel}` : spec === 'INDEX' ? `:0:${rel}` : `:${spec}:${rel}`;
  const out = await gitRun(['show', ref], root, { allowFail: true });
  if (out == null) return { exists: false, content: '' };
  return { exists: true, content: out };
}

function readWorking(root, rel) {
  try {
    const abs = path.join(root, rel);
    const st = fs.statSync(abs);
    if (!st.isFile()) return { exists: false, content: '' };
    return { exists: true, content: fs.readFileSync(abs, 'utf8') };
  } catch (_) {
    return { exists: false, content: '' };
  }
}

function detectLanguage(abs) {
  try { return require('./fs-watcher').detectLanguage(abs) || 'plaintext'; } catch (_) { return 'plaintext'; }
}

/**
 * mode 'staged':  original = HEAD,  modified = index
 * mode 'working': original = index (HEAD for files not in the index), modified = working tree
 */
async function diffPair(cwd, filePath, mode = 'working') {
  const root = await repoRoot(cwd);
  if (!root) return { ok: false, error: 'Not a git repository' };
  const rel = toRel(root, cwd, filePath);
  if (!rel) return { ok: false, error: 'File is outside the repository' };
  let original;
  let modified;
  let labels;
  if (mode === 'staged') {
    original = await showBlob(root, 'HEAD', rel);
    modified = await showBlob(root, 'INDEX', rel);
    labels = { original: 'HEAD', modified: 'Index (staged)' };
  } else {
    original = await showBlob(root, 'INDEX', rel);
    if (!original.exists) original = await showBlob(root, 'HEAD', rel);
    modified = readWorking(root, rel);
    labels = { original: 'Index', modified: 'Working Tree' };
  }
  const binary = looksBinary(original.content) || looksBinary(modified.content);
  return {
    ok: true,
    root,
    relPath: rel,
    path: path.join(root, rel),
    mode: mode === 'staged' ? 'staged' : 'working',
    language: detectLanguage(path.join(root, rel)),
    binary,
    original: binary ? '' : original.content,
    modified: binary ? '' : modified.content,
    originalExists: original.exists,
    modifiedExists: modified.exists,
    labels,
  };
}

// ---- Merge conflicts --------------------------------------------------------

function parseUnmerged(porcelainZ) {
  const out = [];
  const tokens = String(porcelainZ || '').split('\0').filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t.length < 4) continue;
    const xy = t.slice(0, 2);
    if ((xy[0] === 'R' || xy[0] === 'C') && tokens[i + 1]) { i++; continue; }
    if (CONFLICT_CODES.has(xy)) out.push({ xy, rel: t.slice(3) });
  }
  return out;
}

async function listConflicts(cwd) {
  const root = await repoRoot(cwd);
  if (!root) return { ok: true, isRepo: false, conflicts: [], merging: false };
  const raw = await gitRun(['status', '--porcelain=v1', '-z'], root, { allowFail: true });
  const conflicts = parseUnmerged(raw || '').map(({ xy, rel }) => ({ relPath: rel, path: path.join(root, rel), status: xy }));
  let op = null;
  const gitDir = (await gitRun(['rev-parse', '--git-dir'], root, { allowFail: true }) || '').trim();
  const gd = gitDir ? path.resolve(root, gitDir) : null;
  if (gd) {
    if (fs.existsSync(path.join(gd, 'MERGE_HEAD'))) op = 'merge';
    else if (fs.existsSync(path.join(gd, 'rebase-merge')) || fs.existsSync(path.join(gd, 'rebase-apply'))) op = 'rebase';
    else if (fs.existsSync(path.join(gd, 'CHERRY_PICK_HEAD'))) op = 'cherry-pick';
    else if (fs.existsSync(path.join(gd, 'REVERT_HEAD'))) op = 'revert';
  }
  return { ok: true, isRepo: true, root, conflicts, merging: Boolean(op), operation: op };
}

async function mergeSides(cwd, filePath) {
  const root = await repoRoot(cwd);
  if (!root) return { ok: false, error: 'Not a git repository' };
  const rel = toRel(root, cwd, filePath);
  if (!rel) return { ok: false, error: 'File is outside the repository' };
  const [base, ours, theirs] = await Promise.all([showBlob(root, '1', rel), showBlob(root, '2', rel), showBlob(root, '3', rel)]);
  const result = readWorking(root, rel);
  const st = parseUnmerged(await gitRun(['status', '--porcelain=v1', '-z', '--', rel], root, { allowFail: true }) || '')[0];
  const binary = [base, ours, theirs, result].some((x) => looksBinary(x.content));
  return {
    ok: true,
    root,
    relPath: rel,
    path: path.join(root, rel),
    status: st ? st.xy : null,
    language: detectLanguage(path.join(root, rel)),
    binary,
    base: binary ? '' : base.content,
    ours: binary ? '' : ours.content,
    theirs: binary ? '' : theirs.content,
    result: binary ? '' : result.content,
    exists: { base: base.exists, ours: ours.exists, theirs: theirs.exists, result: result.exists },
  };
}

/**
 * Write the resolved content (when given) and stage it. action 'rm' resolves a
 * delete/modify conflict by deleting the file; 'ours'/'theirs' take one whole side.
 */
async function markResolved(cwd, filePath, { content, action = 'add' } = {}) {
  const root = await repoRoot(cwd);
  if (!root) return { ok: false, error: 'Not a git repository' };
  const rel = toRel(root, cwd, filePath);
  if (!rel) return { ok: false, error: 'File is outside the repository' };
  try {
    if (action === 'rm') {
      await gitRun(['rm', '-q', '--', rel], root);
    } else if (action === 'ours' || action === 'theirs') {
      await gitRun(['checkout', '--' + action, '--', rel], root);
      await gitRun(['add', '--', rel], root);
    } else {
      if (typeof content === 'string') fs.writeFileSync(path.join(root, rel), content, 'utf8');
      await gitRun(['add', '--', rel], root);
    }
    const left = await listConflicts(root);
    return { ok: true, relPath: rel, remaining: left.conflicts.length };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

// ---- Secret filtering & capping for model input --------------------------------

const SECRET_NAME_PATTERNS = [
  /^\.env(\..*)?$/i, // .env, .env.local, .env.production, .env.example
  /^.*\.env$/i, // prod.env
  /\.(pem|key|crt|cer|der|p8|p12|pfx|jks|keystore|asc|gpg|pgp|ppk|kdbx|ovpn|mobileprovision|tfstate|tfvars)$/i,
  /\.tfstate\.backup$/i,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/i,
  /^\.?(npmrc|pypirc|netrc|_netrc|git-credentials|htpasswd|pgpass|s3cfg|boto|dockercfg)$/i,
  /^credentials?(\.(json|ya?ml|toml|ini|txt|xml|csv))?$/i,
  /(^|[-_.])(credentials?|secrets?|(?:access|auth|refresh)[-_]?tokens?|api[-_]?keys?|private[-_]?key|passwords?)([-_.][a-z0-9]+)*\.(json|ya?ml|toml|ini|txt|xml|properties|cfg|conf|env)$/i,
  /^service[-_]?account.*\.json$/i,
  /^google-services\.json$/i,
  /^GoogleService-Info\.plist$/i,
  /^\.?auth\.json$/i,
];
const SECRET_DIR_PATTERNS = [/(^|\/)\.ssh\//i, /(^|\/)\.aws\//i, /(^|\/)\.gnupg\//i, /(^|\/)\.docker\/config\.json$/i, /(^|\/)\.kube\/config$/i, /(^|\/)secrets?\//i];

function isSecretPath(rel) {
  const p = String(rel || '').replace(/\\/g, '/').replace(/^"|"$/g, '');
  if (!p) return false;
  const base = p.split('/').pop();
  if (SECRET_NAME_PATTERNS.some((re) => re.test(base))) return true;
  return SECRET_DIR_PATTERNS.some((re) => re.test(p));
}

const SECRET_VALUE_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  /\b(sk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,})/g,
  /\b(gh[pousr]_[A-Za-z0-9]{20,})/g,
  /\b(github_pat_[A-Za-z0-9_]{20,})/g,
  /\b(glpat-[A-Za-z0-9_-]{16,})/g,
  /\b(xox[abposr]-[A-Za-z0-9-]{10,})/g,
  /\b(AKIA[0-9A-Z]{16})\b/g,
  /\b(AIza[0-9A-Za-z_-]{30,})/g,
  /\b(eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})/g,
];
const SECRET_ASSIGN = /((?:pass(?:word|wd)?|secret|token|api[-_]?key|access[-_]?key|private[-_]?key|client[-_]?secret|auth[-_]?token)[A-Za-z0-9_-]*["']?\s*[:=]\s*)(["'])([^"'\n]{6,})\2/gi;

// Unquoted assignments too (shell `export API_KEY=abc123def456`, docker-compose `- TOKEN=…`, YAML `password: …`,
// `?token=…` in a URL): a secret-looking key, no quote, a literal-looking value of 8+ characters. The key is
// the word itself or ends a longer name (GITHUB_TOKEN, db.password, x-api-key, apiKey, authToken, password2).
const SECRET_WORD = '(?:[Aa]pi[_-]?[Kk]ey|API[_-]?KEY|[Pp]rivate[_-]?[Kk]ey|PRIVATE[_-]?KEY|[Kk]ey|KEY|[Ss]ecret|SECRET|[Tt]oken|TOKEN'
  + '|[Pp]ass(?:word|wd)?|PASS(?:WORD|WD)?|[Pp]wd|PWD|[Aa]uth|AUTH|[Bb]earer|BEARER|[Cc]redentials?|CREDENTIALS?)';
const SECRET_ASSIGN_BARE = new RegExp('((?:^|[^A-Za-z0-9])(?:[A-Za-z0-9]+[_.-])*(?:[a-z]+(?=[A-Z]))?' + SECRET_WORD + 's?[0-9]*\\s*[:=]\\s*)([^\\s"\'`<$][^\\s"\'`,;#&]{7,})', 'gm');
// Not a secret: placeholders (<your-key>, ${VAR}, changeme, example, your_…, xxxx, ****), a code reference
// (process.env.X, os.environ[...], getToken()) or something already redacted.
const PLACEHOLDER_VALUE = /^(?:\[REDACTED\]|changeme|change[_-]?me|example|your[_-]|placeholder|replace[_-]?me|xxx+|\*\*\*+|dummy|sample|todo|none|null|true|false|undefined|default)/i;
const LITERAL_VALUE = /^[A-Za-z0-9_./+=:@~%-]+$/;
const CODE_REFERENCE = /^(?:process\.env|os\.environ|os\.getenv|env\.|settings\.|config\.|this\.|self\.|System\.getenv)/;
function isPlaceholderValue(v) {
  return PLACEHOLDER_VALUE.test(v) || !LITERAL_VALUE.test(v) || CODE_REFERENCE.test(v);
}

/** Redact secret-looking values in diff text (keeps the line, hides the value). */
function redactSecrets(text) {
  let s = String(text || '');
  for (const re of SECRET_VALUE_PATTERNS) s = s.replace(re, '[REDACTED]');
  s = s.replace(SECRET_ASSIGN, (m, pre, q) => `${pre}${q}[REDACTED]${q}`);
  s = s.replace(SECRET_ASSIGN_BARE, (m, pre, value) => (isPlaceholderValue(value) ? m : `${pre}[REDACTED]`));
  return s;
}

function chunkPath(header) {
  // "diff --git a/foo b/foo" (paths may be quoted)
  const m = /^diff --git (?:"?a\/(.+?)"?) (?:"?b\/(.+?)"?)$/.exec(header);
  if (m) return m[2] || m[1];
  return header.replace(/^diff --git /, '');
}

/**
 * Prepare a unified diff for the model: drop credential-like files (name kept,
 * content omitted), redact secret-looking values, cap total size.
 * Returns { diff, omitted, truncated, files, bytes }.
 */
function filterDiffForModel(diffText, { maxBytes = MAX_MODEL_DIFF_BYTES } = {}) {
  const text = String(diffText || '');
  const chunks = [];
  const re = /^diff --git .*$/gm;
  let m;
  const starts = [];
  while ((m = re.exec(text))) starts.push(m.index);
  if (!starts.length && text.trim()) chunks.push({ path: '', body: text });
  for (let i = 0; i < starts.length; i++) {
    const body = text.slice(starts[i], i + 1 < starts.length ? starts[i + 1] : text.length);
    const header = body.split('\n', 1)[0];
    chunks.push({ path: chunkPath(header), header, body });
  }
  const omitted = [];
  const files = [];
  const prepared = [];
  for (const c of chunks) {
    if (c.path) files.push(c.path);
    let body;
    if (c.path && isSecretPath(c.path)) {
      omitted.push(c.path);
      body = `${c.header}\n[content omitted: credential-like file]\n`;
    } else if (/^Binary files .* differ$/m.test(c.body) || /^GIT binary patch$/m.test(c.body)) {
      body = `${c.header}\n[binary file changed]\n`;
    } else {
      body = redactSecrets(c.body);
    }
    prepared.push({ header: c.header || '', body });
  }
  // Item 72: every file gets a fair share of the cap. It used to be first come,
  // first served, so one big lock file early in the diff hid every file after it.
  const fit = require('../helper-lane').fitDiff(prepared, maxBytes);
  const parts = fit.parts;
  const truncated = fit.truncated;
  const diff = parts.join('');
  return { diff, omitted, truncated, files, bytes: diff.length };
}

// Exclude credential-like paths at the git level too, so their content is never read for the model.
const GIT_EXCLUDES = [':(exclude,glob)**/.env', ':(exclude,glob)**/.env.*', ':(exclude,glob)**/*.pem', ':(exclude,glob)**/*.key', ':(exclude,glob)**/id_rsa*', ':(exclude,glob)**/id_ed25519*'];

async function stagedDiffForModel(cwd, opts = {}) {
  const root = await repoRoot(cwd);
  if (!root) return { ok: false, error: 'Not a git repository' };
  const names = (await gitRun(['diff', '--cached', '--name-only', '-z'], root, { allowFail: true }) || '').split('\0').filter(Boolean);
  if (!names.length) return { ok: false, error: 'No staged changes. Stage files first.' };
  const stat = (await gitRun(['diff', '--cached', '--stat', '--no-color', '--', '.', ...GIT_EXCLUDES], root, { allowFail: true }) || '').trim();
  const raw = await gitRun(['diff', '--cached', '--no-color', '--no-ext-diff', '-U3', '--', '.', ...GIT_EXCLUDES], root, { allowFail: true }) || '';
  const f = filterDiffForModel(raw, opts);
  const extraOmitted = names.filter((n) => isSecretPath(n) && !f.omitted.includes(n));
  return { ok: true, root, stat, names, ...f, omitted: [...f.omitted, ...extraOmitted] };
}

async function detectBaseRef(root) {
  const sym = await gitRun(['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], root, { allowFail: true });
  const cands = [sym && sym.trim(), 'origin/main', 'origin/master', 'main', 'master'].filter(Boolean);
  const cur = ((await gitRun(['rev-parse', '--abbrev-ref', 'HEAD'], root, { allowFail: true })) || '').trim();
  for (const c of cands) {
    if (c === cur) continue;
    const ok = await gitRun(['rev-parse', '--verify', '-q', c + '^{commit}'], root, { allowFail: true });
    if (ok) return c;
  }
  return null;
}

async function branchDiffForModel(cwd, opts = {}) {
  const root = await repoRoot(cwd);
  if (!root) return { ok: false, error: 'Not a git repository' };
  const branch = ((await gitRun(['rev-parse', '--abbrev-ref', 'HEAD'], root, { allowFail: true })) || '').trim();
  const base = opts.base || await detectBaseRef(root);
  const range = base ? `${base}...HEAD` : 'HEAD~1...HEAD';
  const logRange = base ? `${base}..HEAD` : '-1';
  const log = ((await gitRun(['log', '--no-merges', '--pretty=format:- %s%n%b', logRange], root, { allowFail: true })) || '').replace(/\n{2,}/g, '\n').trim();
  const raw = await gitRun(['diff', '--no-color', '--no-ext-diff', '-U2', range, '--', '.', ...GIT_EXCLUDES], root, { allowFail: true }) || '';
  const f = filterDiffForModel(raw, { maxBytes: opts.maxBytes || MAX_MODEL_DIFF_BYTES });
  if (!log && !f.diff.trim()) return { ok: false, error: base ? `No commits on ${branch} that are not on ${base}.` : 'No commits to summarize.' };
  return { ok: true, root, branch, base, log: log.slice(0, 6000), ...f };
}

// ---- Model prompts & parsing ------------------------------------------------

function stripFences(s) {
  return String(s || '').replace(/^\s*```[a-z]*\s*\n?/i, '').replace(/\n?```\s*$/, '').trim();
}

const CC_TYPES = 'feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert';

function cleanCommitMessage(raw) {
  let s = stripFences(raw).replace(/^(commit message|message)\s*:\s*/i, '').trim();
  s = s.replace(/^["'`]+|["'`]+$/g, '').trim();
  const lines = s.split(/\r?\n/);
  // Drop leading chatter before the conventional subject, if present.
  const idx = lines.findIndex((l) => new RegExp(`^(${CC_TYPES})(\\([^)]*\\))?!?:\\s`, 'i').test(l.trim()));
  const kept = idx > 0 ? lines.slice(idx) : lines;
  let subject = (kept[0] || '').trim();
  if (subject.length > 100) subject = subject.slice(0, 100).replace(/\s+\S*$/, '');
  const body = kept.slice(1).join('\n').replace(/^\s*\n/, '').trimEnd();
  return body ? `${subject}\n\n${body}` : subject;
}

function parsePrResponse(raw, fallbackTitle = '') {
  const s = stripFences(raw);
  const j = /\{[\s\S]*\}/.exec(s);
  if (j) {
    try {
      const o = JSON.parse(j[0]);
      if (o && (o.title || o.body)) return { title: String(o.title || fallbackTitle).trim().slice(0, 120), body: String(o.body || '').trim() };
    } catch (_) {}
  }
  const lines = s.split(/\r?\n/);
  const ti = lines.findIndex((l) => l.trim());
  const title = ti >= 0 ? lines[ti].replace(/^#+\s*/, '').replace(/^title\s*:\s*/i, '').trim() : fallbackTitle;
  const body = lines.slice(ti + 1).join('\n').replace(/^\s*body\s*:\s*/i, '').trim();
  return { title: (title || fallbackTitle).slice(0, 120), body };
}

function omittedNote(omitted) {
  return omitted && omitted.length ? `\n\n(Credential-like files changed, content not shown: ${omitted.join(', ')})` : '';
}

/** chat: async ({ system, user, maxTokens }) => string */
async function generateCommitMessage({ cwd, chat, maxBytes }) {
  const d = await stagedDiffForModel(cwd, { maxBytes });
  if (!d.ok) return d;
  const system = 'You write git commit messages in the Conventional Commits format. '
    + `Line 1: <type>(<optional scope>): <imperative summary>, max 72 chars, type is one of ${CC_TYPES.split('|').join(', ')}. `
    + 'Then, only if the change is not trivial, a blank line and a short body (bullets or 1-3 sentences, wrapped at 72 chars) that says what changed and why. '
    + 'Output ONLY the commit message, no quotes, no code fences.';
  const user = `Staged files:\n${d.stat || d.names.join('\n')}${d.truncated ? '\n(diff truncated)' : ''}${omittedNote(d.omitted)}\n\nStaged diff:\n${d.diff}`;
  const raw = await chat({ system, user, maxTokens: 300 });
  const message = cleanCommitMessage(raw);
  if (!message) return { ok: false, error: 'The model returned an empty message.' };
  return { ok: true, message, truncated: d.truncated, omitted: d.omitted };
}

async function generatePrSummary({ cwd, chat, base, maxBytes }) {
  const d = await branchDiffForModel(cwd, { base, maxBytes });
  if (!d.ok) return d;
  const system = 'You write pull request descriptions. Reply with JSON only: {"title": "...", "body": "..."}. '
    + 'title: concise, max 72 chars, Conventional Commits style when it fits. '
    + 'body: GitHub markdown with "## Summary" (2-5 bullets of what and why), "## Changes" (notable files/areas), and "## Testing" (how it was or should be verified). No secrets, no invented facts.';
  const user = `Branch: ${d.branch}${d.base ? ` (into ${d.base})` : ''}\n\nCommits:\n${d.log || '(none)'}${omittedNote(d.omitted)}\n\nDiff${d.truncated ? ' (truncated)' : ''}:\n${d.diff}`;
  const raw = await chat({ system, user, maxTokens: 900 });
  const pr = parsePrResponse(raw, d.branch);
  if (!pr.title) return { ok: false, error: 'The model returned an empty summary.' };
  return { ok: true, ...pr, base: d.base, branch: d.branch, truncated: d.truncated, omitted: d.omitted };
}

// ---- IPC ----------------------------------------------------------------------

/**
 * register(ipcMain, { resolveAuth, isRemote, guard })
 *   resolveAuth(payload) -> { provider, orchestrator } (hydrated)
 */
function register(ipcMain, { resolveAuth, isRemote = () => false, guard = () => null, humanize = (e) => String((e && e.message) || e) } = {}) {
  const local = (fn) => async (e, payload = {}) => {
    const blocked = guard(e, payload && payload.path);
    if (blocked) return blocked;
    if (isRemote()) return { ok: false, error: 'Not available for remote environments yet.' };
    try { return await fn(payload || {}); } catch (err) { return { ok: false, error: humanize(err) }; }
  };
  // Item 72: commit and PR text go through the helper lane: the account's small fast
  // model first (the chat's model as failover), capped input, metered.
  const chatFor = (payload, feature) => async ({ system, user, maxTokens }) => {
    const { provider, orchestrator } = await resolveAuth(payload);
    const r = await require('../helper-lane').run({
      feature,
      provider,
      orchestrator,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      cwd: payload.cwd || process.cwd(),
      maxTokens,
    });
    return r.content;
  };
  ipcMain.handle('ide:scmDiffPair', local((p) => diffPair(p.cwd, p.path, p.mode)));
  ipcMain.handle('ide:scmConflicts', local((p) => listConflicts(p.cwd)));
  ipcMain.handle('ide:scmMergeSides', local((p) => mergeSides(p.cwd, p.path)));
  ipcMain.handle('ide:scmMarkResolved', local((p) => markResolved(p.cwd, p.path, { content: p.content, action: p.action })));
  ipcMain.handle('ide:scmCommitMessage', local((p) => generateCommitMessage({ cwd: p.cwd, chat: chatFor(p, 'commit-message') })));
  ipcMain.handle('ide:scmPrSummary', local((p) => generatePrSummary({ cwd: p.cwd, base: p.base, chat: chatFor(p, 'pr-summary') })));
}

module.exports = {
  register,
  diffPair,
  listConflicts,
  mergeSides,
  markResolved,
  parseUnmerged,
  isSecretPath,
  redactSecrets,
  filterDiffForModel,
  stagedDiffForModel,
  branchDiffForModel,
  cleanCommitMessage,
  parsePrResponse,
  generateCommitMessage,
  generatePrSummary,
  MAX_MODEL_DIFF_BYTES,
  gitRun, // @git mentions (turn-mentions.js)
  repoRoot,
  GIT_EXCLUDES,
};
