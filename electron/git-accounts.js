'use strict';
/**
 * Git accounts + remote git operations for the IDE (Cursor / VS Code parity):
 * sign in to GitHub, GitLab (gitlab.com or self-hosted), Gitea / Forgejo hosts
 * (Codeberg, Gitxen-style hosts) or any other HTTPS git server, then push,
 * pull, fetch, sync, clone, publish a folder as a new repository, git init.
 *
 * One account per host. Kinds:
 *  - github : github.com or GitHub Enterprise (api at /api/v3)
 *  - gitlab : gitlab.com or self-hosted (api at /api/v4)
 *  - gitea  : Gitea / Forgejo / Codeberg-style hosts (api at /api/v1)
 *  - git    : any other HTTPS git server (username + password/token, no API)
 * "auto" probes the host's API to pick the kind.
 *
 * Tokens live in Akron's encrypted secret store and are never written to git
 * config or put on a command line: each git command gets an Authorization
 * header per signed-in host through GIT_CONFIG_COUNT env entries scoped to
 * that host, so nothing shows in `ps` and nothing persists afterwards.
 */
const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SECRET = 'git.accounts';
const LEGACY_GITHUB = 'github.token';

const TOKEN_PAGES = {
  github: (h) => `https://${h}/settings/tokens/new?description=Akron%20Code&scopes=repo,read:user,workflow`,
  gitlab: (h) => `https://${h}/-/user_settings/personal_access_tokens?name=Akron%20Code&scopes=api,read_user,write_repository`,
  gitea: (h) => `https://${h}/user/settings/applications`,
  git: () => '',
};

let secrets = null;
function store() { if (!secrets) secrets = require('./secretstore'); return secrets; }

function normHost(h) {
  return String(h || '').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
}

function loadAccounts() {
  let list = [];
  try { list = JSON.parse(store().get(SECRET) || '[]'); } catch (_) { list = []; }
  if (!Array.isArray(list)) list = [];
  // Earlier 1.7.0 builds stored a single GitHub token.
  try {
    const legacy = store().get(LEGACY_GITHUB);
    if (legacy && !list.some((a) => a.host === 'github.com')) list.push({ host: 'github.com', kind: 'github', token: legacy, username: 'x-access-token' });
  } catch (_) {}
  return list.filter((a) => a && a.host && a.token);
}

function saveAccounts(list) {
  store().set(SECRET, JSON.stringify(list));
  try { store().del(LEGACY_GITHUB); } catch (_) {}
}

function publicAccount(a) {
  return { host: a.host, kind: a.kind, login: a.login || a.username || '', name: a.name || a.login || a.username || a.host, avatar: a.avatar || '', tokenUrl: TOKEN_PAGES[a.kind] ? TOKEN_PAGES[a.kind](a.host) : '', hasApi: a.kind !== 'git' };
}

function apiBase(kind, host) {
  if (kind === 'github') return host === 'github.com' ? 'https://api.github.com' : `https://${host}/api/v3`;
  if (kind === 'gitlab') return `https://${host}/api/v4`;
  if (kind === 'gitea') return `https://${host}/api/v1`;
  return '';
}

function authHeaders(kind, token, scheme) {
  if (kind === 'gitlab') return { 'PRIVATE-TOKEN': token };
  if (kind === 'gitea') return { Authorization: (scheme === 'bearer' ? 'Bearer ' : 'token ') + token };
  return { Authorization: 'Bearer ' + token, 'X-GitHub-Api-Version': '2022-11-28' };
}

async function api(acct, method, p, body) {
  const base = apiBase(acct.kind, acct.host);
  if (!base) return { ok: false, status: 0, data: null };
  const res = await fetch(base + p, {
    method,
    headers: { Accept: 'application/json', 'User-Agent': 'Akron-Code', ...authHeaders(acct.kind, acct.token, acct.authScheme), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  let data = null;
  try { data = await res.json(); } catch (_) {}
  return { ok: res.ok, status: res.status, data, scopes: res.headers.get('x-oauth-scopes') || '' };
}

function userOf(kind, d) {
  if (!d) return {};
  if (kind === 'gitlab') return { login: d.username, name: d.name || d.username, avatar: d.avatar_url || '' };
  return { login: d.login, name: d.full_name || d.name || d.login, avatar: d.avatar_url || '' };
}

/** Validate credentials for a host and save the account. */
async function addAccount({ kind = 'auto', host = 'github.com', username = '', token = '' } = {}) {
  const h = normHost(host);
  const t = String(token || '').trim();
  if (!h || !/^[a-z0-9.-]+(:\d+)?$/.test(h)) return { ok: false, error: 'Enter the git host, e.g. gitlab.com or git.example.com.' };
  if (t.length < 8) return { ok: false, error: 'Paste an access token (or password).' };
  const kinds = kind === 'auto' ? (h === 'github.com' ? ['github'] : h === 'gitlab.com' ? ['gitlab'] : ['gitlab', 'gitea', 'github']) : [kind];
  let rejectedBy = '';
  for (const k of kinds) {
    if (k === 'git') break;
    const acct = { host: h, kind: k, token: t };
    let r;
    try { r = await api(acct, 'GET', '/user'); } catch (_) { continue; }
    if (k === 'gitea' && (r.status === 401 || r.status === 403)) {
      // Some Gitea-style hosts only take "Bearer".
      try { const rb = await api({ ...acct, authScheme: 'bearer' }, 'GET', '/user'); if (rb.ok) { r = rb; acct.authScheme = 'bearer'; } } catch (_) {}
    }
    if (r.status === 401 || r.status === 403) {
      if (kind !== 'auto' || kinds.length === 1) return { ok: false, error: `${h} rejected this token.` };
      rejectedBy = k;
      continue;
    }
    if (r.ok && r.data && (r.data.login || r.data.username)) {
      const u = userOf(k, r.data);
      const saved = { host: h, kind: k, token: t, authScheme: acct.authScheme, username: k === 'github' ? 'x-access-token' : k === 'gitlab' ? 'oauth2' : (u.login || username), ...u };
      saveAccounts([...loadAccounts().filter((a) => a.host !== h), saved]);
      const warning = k === 'github' && r.scopes && !/\brepo\b/.test(r.scopes) && !/^github_pat_/.test(t) ? 'Signed in, but this token has no "repo" scope, so pushing to private repositories will fail.' : '';
      return { ok: true, account: publicAccount(saved), warning };
    }
  }
  if (rejectedBy && String(username || '').trim()) {
    // The host's API did not accept it, but git over HTTPS may: keep it for git.
    const saved = { host: h, kind: 'git', token: t, username: String(username).trim(), login: String(username).trim() };
    saveAccounts([...loadAccounts().filter((a) => a.host !== h), saved]);
    return { ok: true, account: publicAccount(saved), warning: `${h}'s API did not accept this token, so it is saved for git push / pull / clone only.` };
  }
  if (rejectedBy) return { ok: false, error: `${h} (${rejectedBy === 'gitea' ? 'Gitea / Forgejo' : rejectedBy === 'gitlab' ? 'GitLab' : 'GitHub'}) rejected this token.` };
  // No API we recognise: a plain git server. Needs a username for basic auth.
  if (kind !== 'auto' && kind !== 'git') return { ok: false, error: `Could not reach the ${kind} API on ${h}.` };
  if (!String(username || '').trim()) return { ok: false, error: `${h} has no GitHub / GitLab / Gitea API. Enter your username too, and Akron will use it with the token for git.` };
  const saved = { host: h, kind: 'git', token: t, username: String(username).trim(), login: String(username).trim() };
  saveAccounts([...loadAccounts().filter((a) => a.host !== h), saved]);
  return { ok: true, account: publicAccount(saved), warning: 'Saved for git push / pull / clone. This host has no API Akron knows, so repository lists and Publish are not available there.' };
}

function removeAccount(host) {
  const h = normHost(host);
  saveAccounts(loadAccounts().filter((a) => a.host !== h));
  return { ok: true };
}

function listAccounts() {
  return { ok: true, accounts: loadAccounts().map(publicAccount), deviceFlow: Boolean(clientId()) };
}

function run(bin, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: opts.timeout || 60000, maxBuffer: 16 * 1024 * 1024, windowsHide: true, cwd: opts.cwd, env: opts.env || process.env }, (err, stdout, stderr) => {
      resolve({ ok: !err, code: err ? (err.code || 1) : 0, out: String(stdout || '').trim(), err: String(stderr || (err && err.message) || '').trim() });
    });
  });
}

async function signInWithGhCli() {
  const r = await run('gh', ['auth', 'token'], { timeout: 15000 });
  if (!r.ok || !r.out) return { ok: false, error: 'GitHub CLI is not installed or not signed in. Run "gh auth login" in the terminal, or paste a token.' };
  return addAccount({ kind: 'github', host: 'github.com', token: r.out });
}

// Browser sign-in for github.com (device flow), when an OAuth App client id is
// configured: AKRON_GITHUB_CLIENT_ID or ~/.autobot/github.json { clientId }.
function clientId() {
  if (process.env.AKRON_GITHUB_CLIENT_ID) return process.env.AKRON_GITHUB_CLIENT_ID;
  try {
    const f = path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), 'github.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    return typeof j.clientId === 'string' ? j.clientId : '';
  } catch (_) { return ''; }
}

async function deviceStart() {
  const id = clientId();
  if (!id) return { ok: false, error: 'Browser sign-in is not configured. Use a token or the GitHub CLI.' };
  const res = await fetch('https://github.com/login/device/code', {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: id, scope: 'repo read:user workflow' }),
  });
  const d = await res.json().catch(() => ({}));
  if (!d.device_code) return { ok: false, error: d.error_description || 'GitHub did not start the sign-in.' };
  return { ok: true, deviceCode: d.device_code, userCode: d.user_code, verificationUri: d.verification_uri, interval: d.interval || 5 };
}

async function devicePoll(deviceCode) {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST', headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: clientId(), device_code: deviceCode, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }),
  });
  const d = await res.json().catch(() => ({}));
  if (d.access_token) return addAccount({ kind: 'github', host: 'github.com', token: d.access_token });
  if (d.error === 'authorization_pending' || d.error === 'slow_down') return { ok: false, pending: true, slowDown: d.error === 'slow_down' };
  return { ok: false, error: d.error_description || d.error || 'Sign-in failed.' };
}

/** Env that lets one git command authenticate. `onlyHosts` (lower-case hosts) limits it to those hosts' accounts; omitted = all signed-in hosts. */
function gitEnv(accounts = loadAccounts(), onlyHosts) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  let n = Number(env.GIT_CONFIG_COUNT || 0) || 0;
  for (const a of accounts) {
    if (onlyHosts && !onlyHosts.has(String(a.host).toLowerCase())) continue;
    env['GIT_CONFIG_KEY_' + n] = `http.https://${a.host}/.extraheader`;
    env['GIT_CONFIG_VALUE_' + n] = 'AUTHORIZATION: basic ' + Buffer.from(`${a.username || 'x-access-token'}:${a.token}`).toString('base64');
    n++;
  }
  env.GIT_CONFIG_COUNT = String(n);
  return env;
}

function scrub(s) {
  return String(s || '')
    .replace(/(gh[pousr]_|github_pat_|glpat-)[A-Za-z0-9_-]+/g, '$1***')
    .replace(/basic [A-Za-z0-9+/=]{12,}/g, 'basic ***')
    .replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/g, '$1***@');
}

const NET_COMMANDS = new Set(['clone', 'push', 'pull', 'fetch']);

/** Hosts a network git command talks to: the clone URL, or every remote's URL of the repository in `cwd`. */
async function remoteHostsFor(cwd, args) {
  const urls = [];
  if (args[0] === 'clone') { const i = args.indexOf('--'); if (i >= 0 && args[i + 1]) urls.push(args[i + 1]); }
  else {
    const r = await run('git', require('./git-safe').gitArgsFor(['remote', '-v'], cwd), { cwd, timeout: 10000 });
    for (const line of (r.ok ? r.out.split('\n') : [])) { const m = /^\S+\s+(.+?)\s+\((?:fetch|push)\)$/.exec(line.trim()); if (m) urls.push(m[1]); }
    for (const a of args.slice(1)) if (/^https?:\/\//i.test(a)) urls.push(a);
  }
  return new Set(urls.map(hostOfUrl).filter(Boolean));
}

async function git(cwd, args, timeout = 120000) {
  // Same hardening as every other git call (git-safe.js): a copied folder's core.fsmonitor / sshCommand / pager /
  // credential.helper / hooks must not run a program that sees our tokens. The Authorization header goes only to the
  // hosts this command talks to, never every signed-in host.
  const env = NET_COMMANDS.has(String(args[0])) ? gitEnv(loadAccounts(), await remoteHostsFor(cwd, args)) : { ...process.env, GIT_TERMINAL_PROMPT: '0' };
  const r = await run('git', require('./git-safe').gitArgsFor(args, cwd), { cwd, env, timeout });
  return { ...r, out: scrub(r.out), err: scrub(r.err) };
}

function hostOfUrl(u) {
  const s = String(u || '');
  let m = /^https?:\/\/(?:[^@/]+@)?([^/:]+(?::\d+)?)/i.exec(s);
  if (m) return m[1].toLowerCase();
  m = /^(?:ssh:\/\/)?[^@]+@([^:/]+)/.exec(s);
  return m ? m[1].toLowerCase() : '';
}

function friendly(r, what, host) {
  const e = r.err || r.out || '';
  if (/could not read Username|Authentication failed|403|401|terminal prompts disabled|HTTP Basic: Access denied/i.test(e)) {
    const has = host && loadAccounts().some((a) => a.host === host);
    return has ? `${host} refused the ${what}: your account may not have access to this repository.` : `Sign in to ${host || 'your git host'} to ${what} (Source Control → account button, or Settings → Git accounts).`;
  }
  if (/Permission denied \(publickey\)/i.test(e)) return 'SSH key rejected. Add your SSH key to the host, or use the HTTPS URL with a signed-in account.';
  if (/non-fast-forward|fetch first|rejected/i.test(e)) return 'The remote has commits you do not have. Pull first, then push.';
  return e.split('\n').slice(-4).join('\n') || `${what} failed`;
}

async function remoteInfo(cwd) {
  const [remotes, branch, upstream, counts] = await Promise.all([
    git(cwd, ['remote', '-v'], 10000),
    git(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], 10000),
    git(cwd, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'], 10000),
    git(cwd, ['rev-list', '--left-right', '--count', '@{u}...HEAD'], 10000),
  ]);
  const list = [];
  for (const line of (remotes.ok ? remotes.out.split('\n') : [])) {
    const m = /^(\S+)\s+(.+?)\s+\(fetch\)$/.exec(line.trim()); // URLs/paths may contain spaces
    if (m) list.push({ name: m[1], url: m[2], host: hostOfUrl(m[2]) });
  }
  let behind = 0, ahead = 0;
  if (counts.ok) { const [b, a] = counts.out.split(/\s+/).map(Number); behind = b || 0; ahead = a || 0; }
  const origin = list.find((r) => r.name === 'origin') || list[0] || null;
  const acct = origin ? loadAccounts().find((a) => a.host === origin.host) : null;
  return { ok: true, remotes: list, origin, branch: branch.ok ? branch.out : '', upstream: upstream.ok ? upstream.out : '', ahead, behind, account: acct ? publicAccount(acct) : null };
}

async function push(cwd) {
  const info = await remoteInfo(cwd);
  if (!info.origin) return { ok: false, error: 'This repository has no remote yet. Use Publish.' };
  const args = info.upstream ? ['push'] : ['push', '-u', info.origin.name, info.branch];
  const r = await git(cwd, args, 300000);
  return r.ok ? { ok: true, message: info.upstream ? 'Pushed.' : `Published ${info.branch} to ${info.origin.name}.` } : { ok: false, error: friendly(r, 'push', info.origin.host) };
}

async function pull(cwd) {
  const info = await remoteInfo(cwd);
  const r = await git(cwd, ['pull', '--ff-only'], 300000);
  // Never merge behind the owner's back: a real merge can stop on conflicts and leave the repository mid-merge
  // with conflict markers. Tell them the branches diverged and let them choose (merge or rebase) themselves.
  if (!r.ok && /Not possible to fast-forward|diverg/i.test(r.err)) {
    return { ok: false, diverged: true, error: 'Your branch and its remote have diverged, so it cannot be fast-forwarded. Nothing was changed. Merge or rebase the remote branch yourself (for example in the terminal), then push.' };
  }
  return r.ok ? { ok: true, message: /Already up to date/i.test(r.out) ? 'Already up to date.' : 'Pulled.' } : { ok: false, error: friendly(r, 'pull', info.origin && info.origin.host) };
}

async function fetchRemote(cwd) {
  const info = await remoteInfo(cwd);
  const r = await git(cwd, ['fetch', '--all', '--prune'], 300000);
  return r.ok ? { ok: true, message: 'Fetched.' } : { ok: false, error: friendly(r, 'fetch', info.origin && info.origin.host) };
}

async function sync(cwd) {
  const p = await pull(cwd);
  if (!p.ok) return p;
  const s = await push(cwd);
  return s.ok ? { ok: true, message: 'Synced.' } : s;
}

function validCloneUrl(url) {
  const u = String(url || '').trim();
  if (!u || u.startsWith('-')) return '';
  if (/^(https:\/\/|http:\/\/|ssh:\/\/)[^\s]+$/.test(u) || /^[\w.-]+@[\w.-]+:[^\s]+$/.test(u)) return u;
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(u)) return `https://github.com/${u.replace(/\.git$/, '')}.git`; // owner/repo
  // A repository on this computer (a bare repo, another checkout), as VS Code allows.
  const local = u.replace(/^file:\/\//, '').replace(/^~(?=\/|\\|$)/, os.homedir());
  if (path.isAbsolute(local) && fs.existsSync(local)) return local;
  return '';
}

// The same clone asked for twice while it runs (double click, Enter + click, two windows)
// shares one run instead of racing into the same folder.
const inflightClones = new Map();

/** Reserves a new, empty folder atomically: mkdir fails if it exists, so two clones never share one. */
function reserveCloneDir(parent, base) {
  for (let i = 1; i < 1000; i++) {
    const dest = path.join(parent, i === 1 ? base : `${base}-${i}`);
    try { fs.mkdirSync(dest); return dest; } catch (e) { if (e.code !== 'EEXIST') throw e; }
  }
  throw new Error('Could not find a free folder name for the clone.');
}

function clone(url, parentDir, name) {
  if (parentDir && !path.isAbsolute(String(parentDir))) return Promise.resolve({ ok: false, error: 'Choose a folder with a full path to clone into.' });
  const u = validCloneUrl(url);
  if (!u) return Promise.resolve({ ok: false, error: 'Enter a repository URL (https://…, ssh://… or git@host:owner/repo) or owner/repo for GitHub.' });
  const parent = parentDir && fs.existsSync(parentDir) ? parentDir : path.join(os.homedir(), 'Akron Bot');
  const key = `${u}\u0000${parent}\u0000${name || ''}`;
  if (inflightClones.has(key)) return inflightClones.get(key);
  const run1 = (async () => {
    fs.mkdirSync(parent, { recursive: true });
    const base = String(name || u.replace(/\.git$/, '').split(/[/:]/).pop() || 'repo').replace(/[^\w.-]/g, '-') || 'repo';
    let dest;
    try { dest = reserveCloneDir(parent, base); } catch (e) { return { ok: false, error: e.message }; }
    const r = await git(parent, ['clone', '--', u, dest], 30 * 60 * 1000);
    if (r.ok && fs.existsSync(path.join(dest, '.git'))) return { ok: true, path: dest };
    // Never leave a half-made folder behind: it is ours (reserved above), remove it.
    try { fs.rmSync(dest, { recursive: true, force: true }); } catch (_) {}
    return { ok: false, error: r.ok ? 'The clone did not finish (the folder was changed while cloning). Try again.' : friendly(r, 'clone', hostOfUrl(u)) };
  })().finally(() => inflightClones.delete(key));
  inflightClones.set(key, run1);
  return run1;
}

async function reposOf(a) {
  if (a.kind === 'github') {
    const r = await api(a, 'GET', '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member');
    return r.ok ? (r.data || []).map((x) => ({ fullName: x.full_name, private: x.private, url: x.clone_url, description: x.description || '' })) : [];
  }
  if (a.kind === 'gitlab') {
    const r = await api(a, 'GET', '/projects?membership=true&simple=true&per_page=100&order_by=last_activity_at');
    return r.ok ? (r.data || []).map((x) => ({ fullName: x.path_with_namespace, private: x.visibility !== 'public', url: x.http_url_to_repo, description: x.description || '' })) : [];
  }
  if (a.kind === 'gitea') {
    const r = await api(a, 'GET', '/user/repos?limit=50');
    return r.ok ? (r.data || []).map((x) => ({ fullName: x.full_name, private: x.private, url: x.clone_url, description: x.description || '' })) : [];
  }
  return [];
}

async function listRepos() {
  const accts = loadAccounts().filter((a) => a.kind !== 'git');
  if (!accts.length) return { ok: false, error: 'Sign in to a git host to list your repositories.', repos: [] };
  const all = await Promise.all(accts.map((a) => reposOf(a).then((rs) => rs.map((r) => ({ ...r, host: a.host }))).catch(() => [])));
  return { ok: true, repos: all.flat() };
}

async function init(cwd) {
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, error: 'Open a folder first.' };
  let r = await run('git', ['init', '-b', 'main'], { cwd, timeout: 20000 });
  if (!r.ok) r = await run('git', ['init'], { cwd, timeout: 20000 });
  return r.ok ? { ok: true, message: 'Initialized a git repository.' } : { ok: false, error: r.err || 'git init failed' };
}

/** Create a repository on a signed-in host, add it as origin and push. */
async function publish(cwd, { host, name, isPrivate = true, description = '' } = {}) {
  const accts = loadAccounts().filter((a) => a.kind !== 'git');
  // Hunt 58: a named host with no account is refused. Falling back to the first account created the
  // repository (public, if asked) on another service than the one the user chose.
  const want = host ? normHost(host) : '';
  const a = want ? accts.find((x) => x.host === want) : accts[0];
  if (!a && want) return { ok: false, error: `Not signed in to ${want}. Sign in to it first (Settings → Git accounts); nothing was published.` };
  if (!a) return { ok: false, error: 'Sign in to GitHub, GitLab or a Gitea host first.' };
  const info = await remoteInfo(cwd);
  if (info.origin) return push(cwd);
  const repoName = String(name || path.basename(cwd)).trim().replace(/[^\w.-]/g, '-');
  const head = await git(cwd, ['rev-parse', 'HEAD'], 10000);
  if (!head.ok) return { ok: false, error: 'Commit something first: the new repository needs at least one commit.' };
  let r;
  if (a.kind === 'gitlab') r = await api(a, 'POST', '/projects', { name: repoName, visibility: isPrivate ? 'private' : 'public', description });
  else r = await api(a, 'POST', '/user/repos', { name: repoName, private: Boolean(isPrivate), description });
  if (!r.ok) {
    const d = r.data || {};
    return { ok: false, error: (d.errors && d.errors[0] && (d.errors[0].message || d.errors[0])) || (typeof d.message === 'string' ? d.message : JSON.stringify(d.message || '')) || 'Could not create the repository.' };
  }
  const cloneUrl = r.data.clone_url || r.data.http_url_to_repo;
  const web = r.data.html_url || r.data.web_url;
  const add = await git(cwd, ['remote', 'add', 'origin', cloneUrl], 10000);
  if (!add.ok) return { ok: false, error: add.err };
  const p = await push(cwd);
  return p.ok ? { ok: true, message: `Published to ${web || cloneUrl}.`, url: web } : p;
}

/** owner/repo (or group/sub/repo for GitLab) from a remote URL. */
function repoPathOf(url) {
  const u = String(url || '').replace(/\.git$/, '');
  let m = /^https?:\/\/[^/]+\/(.+)$/i.exec(u);
  if (m) return m[1];
  m = /^(?:ssh:\/\/)?[^@]+@[^:/]+[:/](.+)$/.exec(u);
  return m ? m[1].replace(/^\d+\//, '') : '';
}

/**
 * Push the current branch and open a pull request (GitHub, Gitea) or merge
 * request (GitLab) against the repository's default branch.
 */
async function createPullRequest(cwd, { title = '', body = '', draft = false } = {}) {
  const info = await remoteInfo(cwd);
  if (!info.origin) return { ok: false, error: 'This repository has no remote. Publish it first.' };
  const acct = loadAccounts().find((a) => a.host === info.origin.host && a.kind !== 'git');
  if (!acct) return { ok: false, error: `Sign in to ${info.origin.host || 'your git host'} (Settings → Git accounts) to create a pull request.` };
  const repo = repoPathOf(info.origin.url);
  if (!repo) return { ok: false, error: 'Could not read the repository from the remote URL.' };
  const branch = info.branch;
  if (!branch || branch === 'HEAD') return { ok: false, error: 'Check out a branch first.' };
  const enc = encodeURIComponent(repo);
  let base = '';
  if (acct.kind === 'gitlab') { const r = await api(acct, 'GET', `/projects/${enc}`); base = r.ok && r.data ? r.data.default_branch : ''; }
  else { const r = await api(acct, 'GET', `/repos/${repo}`); base = r.ok && r.data ? r.data.default_branch : ''; }
  base = base || 'main';
  if (branch === base) return { ok: false, error: `You are on ${base}. Create a branch for your changes first (Source Control → New Branch).` };
  // The pull request's head must be the branch that was really pushed: `git push` goes to the configured upstream,
  // whose name can differ from the local branch (a 422 otherwise). Push explicitly to that name.
  const up = String(info.upstream || '');
  const prefix = `${info.origin.name}/`;
  const head = up.startsWith(prefix) && up.length > prefix.length ? up.slice(prefix.length) : branch;
  let pushed;
  if (head !== branch) {
    const pr0 = await git(cwd, ['push', info.origin.name, `HEAD:refs/heads/${head}`], 300000);
    pushed = pr0.ok ? { ok: true } : { ok: false, error: friendly(pr0, 'push', info.origin.host) };
  } else pushed = await push(cwd);
  if (!pushed.ok) return pushed;
  if (!title) { const t = await git(cwd, ['log', '-1', '--pretty=%s'], 10000); title = (t.ok && t.out) || branch; }
  let r;
  if (acct.kind === 'gitlab') r = await api(acct, 'POST', `/projects/${enc}/merge_requests`, { source_branch: head, target_branch: base, title: draft ? 'Draft: ' + title : title, description: body });
  else r = await api(acct, 'POST', `/repos/${repo}/pulls`, { title, head, base, body, ...(acct.kind === 'github' ? { draft: Boolean(draft) } : {}) });
  if (!r.ok) {
    const d = r.data || {};
    const msg = (d.errors && d.errors[0] && (d.errors[0].message || d.errors[0])) || d.message || 'Could not create the pull request.';
    return { ok: false, error: typeof msg === 'string' ? msg : JSON.stringify(msg) };
  }
  const url = r.data.html_url || r.data.web_url || '';
  return { ok: true, url, number: r.data.number || r.data.iid, message: `Opened ${acct.kind === 'gitlab' ? 'merge request' : 'pull request'} into ${base}.` };
}

/** An absolute path of an existing directory (a missing or relative one would run git in Electron's own folder). */
function validDir(d) {
  if (typeof d !== 'string' || !d || !path.isAbsolute(d)) return false;
  try { return fs.statSync(d).isDirectory(); } catch (_) { return false; }
}

function register(ipcMain) {
  const trusted = (e) => require('./window-security').isTrustedRendererEvent(e);
  const h = (name, fn) => ipcMain.handle(name, async (_e, p = {}) => { try { return await fn(p || {}); } catch (e) { return { ok: false, error: scrub(String(e && e.message || e)) }; } });
  // Handlers that change a repository or the saved accounts: only our own window may call them.
  const ht = (name, fn) => ipcMain.handle(name, async (e, p = {}) => {
    try {
      if (!trusted(e)) return { ok: false, error: 'Untrusted renderer origin' };
      return await fn(p || {});
    } catch (err) { return { ok: false, error: scrub(String(err && err.message || err)) }; }
  });
  // The same, plus a required absolute, existing folder in `cwd`.
  const hc = (name, fn) => ht(name, (p) => (validDir(p.cwd) ? fn(p) : { ok: false, error: 'Open a project folder first.' }));
  // Hunt 58: signing in (gh token import, device flow) and every handler that runs git in a folder or uses the
  // saved token answers only Akron's own window; a folder must be an absolute, existing directory (an
  // undefined or relative cwd ran git in Electron's own working directory).
  h('gitacct:list', () => listAccounts());
  ht('gitacct:add', (p) => addAccount(p));
  ht('gitacct:remove', (p) => removeAccount(p.host));
  ht('gitacct:ghCli', () => signInWithGhCli());
  ht('gitacct:deviceStart', () => deviceStart());
  ht('gitacct:devicePoll', (p) => devicePoll(p.deviceCode));
  h('gitacct:repos', () => listRepos());
  hc('git:remoteInfo', (p) => remoteInfo(p.cwd));
  hc('git:push', (p) => push(p.cwd));
  hc('git:pull', (p) => pull(p.cwd));
  hc('git:fetch', (p) => fetchRemote(p.cwd));
  hc('git:sync', (p) => sync(p.cwd));
  ht('git:clone', (p) => clone(p.url, p.parentDir, p.name));
  hc('git:init', (p) => init(p.cwd));
  hc('git:publish', (p) => publish(p.cwd, p));
  hc('git:createPr', (p) => createPullRequest(p.cwd, p));
  // Item 36: issues, the branch's pull request with its CI checks, merge (git-flow.js).
  hc('git:issues', (p) => require('./git-flow').listIssues(p.cwd, p));
  hc('git:prStatus', (p) => require('./git-flow').prStatus(p.cwd));
  hc('git:mergePr', (p) => require('./git-flow').mergePr(p.cwd, p));
  hc('git:prFeedback', (p) => require('./git-flow').prFeedback(p.cwd, p)); // item 46b
  // Item 50: repository, worktree and branch of each chat folder (workspace-map.js).
  ht('git:workspaceMap', (p) => require('./workspace-map').map(p.cwds));
}

function accountForHost(host) { return loadAccounts().find((a) => a.host === host && a.kind !== 'git') || null; }

module.exports = { register, validDir, createPullRequest, api, accountForHost, repoPathOf, addAccount, signInWithGhCli, removeAccount, listAccounts, gitEnv, scrub, validCloneUrl, hostOfUrl, remoteInfo, push, pull, fetchRemote, sync, clone, init, publish, listRepos, TOKEN_PAGES };
