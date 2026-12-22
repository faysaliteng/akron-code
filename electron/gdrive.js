'use strict';
/**
 * Google Drive connector for Akron Bot.
 *
 * Supports three connection modes so Google Drive works both out-of-the-box and
 * against cloud OAuth / MCP endpoints:
 *   1. `local` — Google Drive for Desktop synced folder (`~/Library/CloudStorage/GoogleDrive-*` or chosen folder)
 *   2. `oauth` / `token` — Google Drive REST API v3 (OAuth 2.0 PKCE loopback, refresh token, or pasted access token)
 *   3. `mcp` — External Google Drive MCP server (`@modelcontextprotocol/server-gdrive` stdio or HTTP/SSE)
 */
const fs = require('fs');
const path = require('path');
const { isInsideOrSame, isDirectChild } = require('./safe-path');
const os = require('os');
const mcpoauth = require('./mcpoauth');
const defaultSecretStore = require('./secretstore');

const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const DEFAULT_DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const DEFAULT_SCOPES = [
  'https://www.googleapis.com/auth/drive.readonly',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
].join(' ');
const SECRET_KEY = 'gdrive:oauth_tokens';

const SKIP_DIRS = new Set(['.Trash', '.Trashes', '.git', 'node_modules', '.DS_Store', '.Spotlight-V100']);
const TEXT_EXT_RE = /\.(txt|md|markdown|csv|tsv|json|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|c|cpp|h|hpp|css|scss|html|htm|xml|yaml|yml|toml|ini|sh|sql|log|env|gdoc|gsheet|gslides|gform)$/i;

const FETCH_TIMEOUT_MS = 30000;
const MEDIA_TYPE_RE = /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}$/;
const MAX_READ_BYTES = 256 * 1024;
const REFRESH_EXPIRED_MSG = 'Google Drive sign-in expired \u2014 reconnect';

/** Test-only: a loopback http(s) fake server is accepted as the Drive address (never in the packaged app). */
function testLoopbackAllowed() {
  if (process.env.AKRON_TEST_GDRIVE_STRICT === '1') return false;
  return !!(process.env.AKRON_TEST || process.env.NODE_TEST_CONTEXT || process.env.NODE_ENV === 'test');
}

/**
 * The only hosts the Google bearer token (or the client secret) may be sent to. Returns the address with
 * trailing slashes cut, or throws. An empty value gives `fallback`.
 */
function checkedGoogleUrl(value, fallback, allowedOrigins = ['https://www.googleapis.com']) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return fallback;
  let u;
  try { u = new URL(raw); } catch (_) { throw new Error('Google Drive address is not a valid URL'); }
  if (u.username || u.password) throw new Error('Google Drive address must not contain credentials');
  const ok = allowedOrigins.includes(u.origin)
    || (testLoopbackAllowed() && (u.protocol === 'http:' || u.protocol === 'https:') && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname));
  if (!ok) throw new Error(`Google Drive address must be ${allowedOrigins[0]} (got ${u.origin})`);
  return raw.replace(/\/+$/, '');
}
const TOKEN_ORIGINS = ['https://oauth2.googleapis.com'];
function driveApiBase(cfg) { return checkedGoogleUrl(cfg && cfg.apiBaseUrl, DEFAULT_DRIVE_API_BASE); }
function driveUploadBase(cfg) { return checkedGoogleUrl(cfg && cfg.uploadBaseUrl, DEFAULT_DRIVE_UPLOAD_BASE); }

function timedFetch(fetchImpl, url, init = {}) {
  const o = { ...init };
  if (!o.signal && typeof AbortSignal !== 'undefined' && AbortSignal.timeout) o.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  return fetchImpl(url, o);
}

/** Reads at most `cap` bytes of a response body (stops the download there) and decodes them as UTF-8. */
async function readCappedText(res, cap = MAX_READ_BYTES) {
  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
      total += value.length;
      if (total >= cap) { try { await reader.cancel(); } catch (_) {} break; }
    }
    return Buffer.concat(chunks).subarray(0, cap).toString('utf8');
  }
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.subarray(0, cap).toString('utf8');
}

const TEXT_MIME_RE = /^(text\/|application\/(json|xml|x-yaml|yaml|toml|javascript|x-javascript|x-sh|sql|csv|x-ndjson)|application\/[a-z.+-]*\+(json|xml))/i;

/** realpath of `p`, or of its nearest existing parent plus the missing rest; a dangling symlink throws. */
function nearestReal(p) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch (_) {}
    let dangling = false;
    try { fs.lstatSync(cur); dangling = true; } catch (_) {}
    if (dangling) throw new Error('Path leaves the configured Drive folder (broken link)');
    const parent = path.dirname(cur);
    if (parent === cur) return path.resolve(p);
    rest.push(path.basename(cur));
    cur = parent;
  }
}
function assertRealInside(root, target) {
  let realRoot;
  try { realRoot = fs.realpathSync(path.resolve(root)); } catch (_) { realRoot = path.resolve(root); }
  if (!isInsideOrSame(realRoot, nearestReal(target))) throw new Error('Path leaves the configured Drive folder (link)');
}

function configFile() {
  return process.env.AUTOBOT_GDRIVE_FILE || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'gdrive.json');
}

/**
 * A local-mode folder id (`root`, a path relative to the Drive folder, or an absolute path listFolder
 * returned) resolved and kept inside the configured Drive folder. Used by listFolder and saveFile
 * (5 Dec 2026 audit: saveFile joined `../..` unchecked; listFolder's prefix test let a sibling folder through).
 */
function localFolder(cfg, folderId) {
  const root = path.resolve(cfg.folderPath);
  const dir = folderId && folderId !== 'root' ? path.resolve(root, String(folderId)) : root;
  if (!isInsideOrSame(root, dir)) throw new Error('Folder outside configured Drive root');
  assertRealInside(root, dir);
  return dir;
}

function readConfig() {
  try {
    const f = configFile();
    if (fs.existsSync(f)) {
      const cfg = JSON.parse(fs.readFileSync(f, 'utf8')) || {};
      // A plain-file address that is not Google's is dropped, so the token never follows it.
      for (const [k, d] of [['apiBaseUrl', DEFAULT_DRIVE_API_BASE], ['uploadBaseUrl', DEFAULT_DRIVE_UPLOAD_BASE]]) {
        if (cfg[k]) { try { cfg[k] = checkedGoogleUrl(cfg[k], d); } catch (_) { cfg[k] = d; } }
      }
      return cfg;
    }
  } catch (_) {}
  return {};
}

function writeConfig(cfg) {
  const f = configFile();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, JSON.stringify(cfg, null, 2), { mode: 0o600 });
  try { fs.chmodSync(f, 0o600); } catch (_) {}
}

function readSecretTokens(store = defaultSecretStore) {
  try {
    const raw = store.get(SECRET_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

function writeSecretTokens(obj, store = defaultSecretStore) {
  store.set(SECRET_KEY, JSON.stringify(obj));
}

function deleteSecretTokens(store = defaultSecretStore) {
  try { store.del(SECRET_KEY); } catch (_) {}
}

function detectLocalDriveFolders() {
  const out = [];
  const seen = new Set();
  const home = os.homedir();
  const pushCandidate = (folderPath, label, email = '') => {
    try {
      const clean = path.resolve(folderPath);
      if (seen.has(clean)) return;
      if (!fs.existsSync(clean) || !fs.statSync(clean).isDirectory()) return;
      seen.add(clean);
      out.push({ path: clean, label: label || path.basename(clean), email });
    } catch (_) {}
  };

  try {
    const cs = path.join(home, 'Library', 'CloudStorage');
    if (fs.existsSync(cs)) {
      for (const name of fs.readdirSync(cs)) {
        if (!/^GoogleDrive/i.test(name)) continue;
        const base = path.join(cs, name);
        const myDrive = path.join(base, 'My Drive');
        const email = name.replace(/^GoogleDrive-/i, '');
        if (fs.existsSync(myDrive) && fs.statSync(myDrive).isDirectory()) {
          pushCandidate(myDrive, `${email || name} (My Drive)`, email);
        } else {
          pushCandidate(base, email || name, email);
        }
      }
    }
  } catch (_) {}

  pushCandidate('/Volumes/GoogleDrive/My Drive', 'Google Drive Volume (My Drive)');
  pushCandidate('/Volumes/GoogleDrive', 'Google Drive Volume');
  pushCandidate(path.join(home, 'Google Drive'), 'Google Drive');
  return out;
}

function status(mcpClient) {
  const cfg = readConfig();
  const detectedLocalFolders = detectLocalDriveFolders();
  let connected = !!cfg.connected;
  if (cfg.mode === 'local') {
    connected = !!(cfg.folderPath && fs.existsSync(cfg.folderPath));
  } else if (cfg.mode === 'mcp') {
    const sid = cfg.serverId || 'gdrive';
    const srv = mcpClient && mcpClient.servers ? mcpClient.servers.get(sid) : null;
    connected = !!(srv && !srv.exited);
  }
  return {
    ok: true,
    connected,
    mode: connected ? (cfg.mode || null) : (cfg.mode || null),
    accountEmail: cfg.accountEmail || '',
    accountName: cfg.accountName || '',
    folderPath: cfg.folderPath || '',
    serverId: cfg.serverId || 'gdrive',
    mcpName: cfg.mcpName || '',
    apiBaseUrl: cfg.apiBaseUrl || DEFAULT_DRIVE_API_BASE,
    connectedAt: cfg.connectedAt || null,
    detectedLocalFolders,
  };
}

function connectLocalFolder(folderPath) {
  const raw = String(folderPath || '').trim();
  if (!raw) throw new Error('Drive folder path is required');
  const resolved = path.resolve(raw);
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
    throw new Error(`Drive folder does not exist or is not a directory: ${resolved}`);
  }
  fs.readdirSync(resolved); // verify read permission
  const cfg = {
    connected: true,
    mode: 'local',
    folderPath: resolved,
    accountName: path.basename(resolved),
    accountEmail: /GoogleDrive-([^/]+)/i.test(resolved) ? RegExp.$1 : '',
    connectedAt: Date.now(),
  };
  writeConfig(cfg);
  return { ok: true, status: status() };
}

async function fetchDriveAbout(accessToken, apiBaseUrl, fetchImpl = globalThis.fetch) {
  const base = checkedGoogleUrl(apiBaseUrl, DEFAULT_DRIVE_API_BASE);
  const res = await timedFetch(fetchImpl, `${base}/about?fields=user(displayName,emailAddress)`, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Google Drive API error (${res.status}): ${mcpoauth._internal ? mcpoauth._internal.stripMarkup(txt).slice(0, 180) : txt.slice(0, 180)}`);
  }
  const data = await res.json();
  return (data && data.user) || {};
}

async function connectToken({
  accessToken,
  refreshToken = '',
  clientId = '',
  clientSecret = '',
  apiBaseUrl = DEFAULT_DRIVE_API_BASE,
  uploadBaseUrl = DEFAULT_DRIVE_UPLOAD_BASE,
  verify = true,
  fetchImpl = globalThis.fetch,
  store = defaultSecretStore,
} = {}) {
  const token = String(accessToken || '').trim();
  if (!token) throw new Error('Google OAuth access token is required');
  if (refreshToken && !String(clientId || '').trim()) throw new Error('A Google OAuth client ID is required together with a refresh token');
  const apiBase = checkedGoogleUrl(apiBaseUrl, DEFAULT_DRIVE_API_BASE);
  const uploadBase = checkedGoogleUrl(uploadBaseUrl, DEFAULT_DRIVE_UPLOAD_BASE);
  let user = {};
  if (verify) {
    user = await fetchDriveAbout(token, apiBase, fetchImpl);
  }
  writeSecretTokens({
    access_token: token,
    refresh_token: refreshToken || undefined,
    client_id: clientId || undefined,
    client_secret: clientSecret || undefined,
    expires_at: refreshToken ? Date.now() + 3600 * 1000 : undefined,
  }, store);

  const cfg = {
    connected: true,
    mode: refreshToken ? 'oauth' : 'token',
    accountEmail: user.emailAddress || '',
    accountName: user.displayName || 'Google Drive',
    apiBaseUrl: apiBase,
    uploadBaseUrl: uploadBase,
    connectedAt: Date.now(),
  };
  writeConfig(cfg);
  return { ok: true, user, status: status() };
}

async function connectOAuth({
  clientId,
  clientSecret = '',
  openExternal,
  fetchImpl = globalThis.fetch,
  tokenUrl = GOOGLE_TOKEN_URL,
  authUrl = GOOGLE_AUTH_URL,
  apiBaseUrl = DEFAULT_DRIVE_API_BASE,
  uploadBaseUrl = DEFAULT_DRIVE_UPLOAD_BASE,
  scope = DEFAULT_SCOPES,
  store = defaultSecretStore,
  timeoutMs,
} = {}) {
  const cid = String(clientId || '').trim();
  if (!cid) throw new Error('Google OAuth Client ID is required');
  if (typeof openExternal !== 'function') throw new Error('openExternal handler is required');
  const apiBase = checkedGoogleUrl(apiBaseUrl, DEFAULT_DRIVE_API_BASE);
  const uploadBase = checkedGoogleUrl(uploadBaseUrl, DEFAULT_DRIVE_UPLOAD_BASE);
  const tokenEndpoint = checkedGoogleUrl(tokenUrl, GOOGLE_TOKEN_URL, TOKEN_ORIGINS);

  const pair = mcpoauth.pkce();
  const state = mcpoauth.randomState();
  // The state goes to the loopback too, so a stray local request can't end the sign-in (re-hunt 3).
  const loop = await mcpoauth.startLoopback({ timeoutMs, state });

  let url;
  try { url = new URL(authUrl); } catch (e) { loop.close(); throw e; }
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', cid);
  url.searchParams.set('redirect_uri', loop.redirectUri);
  url.searchParams.set('scope', scope);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('code_challenge', pair.challenge);
  url.searchParams.set('code_challenge_method', pair.method);
  url.searchParams.set('state', state);

  let cb;
  try {
    await openExternal(url.toString());
    cb = await loop.wait();
  } finally {
    loop.close();
  }
  if (cb.error) throw new Error(cb.errorDescription || cb.error);
  if (!cb.code) throw new Error('Google sign-in did not return an authorization code');
  if (cb.state !== state) throw new Error('OAuth state mismatch during Google sign-in');

  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code: cb.code,
    redirect_uri: loop.redirectUri,
    client_id: cid,
    code_verifier: pair.verifier,
  });
  if (clientSecret) body.set('client_secret', String(clientSecret).trim());

  const res = await timedFetch(fetchImpl, tokenEndpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: body.toString(),
  });
  const tokData = await res.json().catch(() => null);
  if (!res.ok || !tokData || !tokData.access_token) {
    throw new Error(`Google token exchange failed (${res.status}): ${(tokData && (tokData.error_description || tokData.error)) || 'unknown error'}`);
  }
  const user = await fetchDriveAbout(tokData.access_token, apiBase, fetchImpl);
  writeSecretTokens({
    access_token: tokData.access_token,
    refresh_token: tokData.refresh_token || undefined,
    client_id: cid,
    client_secret: clientSecret ? String(clientSecret).trim() : undefined,
    scope: tokData.scope || scope,
    expires_at: tokData.expires_in ? Date.now() + Number(tokData.expires_in) * 1000 : undefined,
  }, store);

  writeConfig({
    connected: true,
    mode: 'oauth',
    accountEmail: user.emailAddress || '',
    accountName: user.displayName || 'Google Drive',
    apiBaseUrl: apiBase,
    uploadBaseUrl: uploadBase,
    connectedAt: Date.now(),
  });
  return { ok: true, user, status: status() };
}

async function connectMcp(cfg, mcpClient) {
  if (!mcpClient) throw new Error('MCP client required');
  const connectCfg = {
    serverId: 'gdrive',
    name: (cfg && cfg.name) || 'Google Drive',
    ...(cfg && cfg.url ? { url: cfg.url, transport: cfg.transport === 'sse' ? 'sse' : 'http', headers: cfg.headers } : {}),
    ...(cfg && cfg.command ? { command: cfg.command, args: cfg.args || [], env: cfg.env || {} } : {}),
  };
  if (!connectCfg.url && !connectCfg.command) {
    connectCfg.command = 'npx';
    connectCfg.args = ['-y', '@modelcontextprotocol/server-gdrive'];
  }
  const info = await mcpClient.connect(connectCfg);
  const srv = mcpClient.servers.get(info.serverId);
  if (srv) srv.fullTools = info.tools || [];
  writeConfig({
    connected: true,
    mode: 'mcp',
    serverId: info.serverId,
    mcpName: info.name || 'Google Drive',
    endpointUrl: connectCfg.url || '',
    command: connectCfg.command || '',
    connectedAt: Date.now(),
  });
  return { ok: true, serverId: info.serverId, tools: info.tools || [], status: status(mcpClient) };
}

function disconnect(mcpClient, store = defaultSecretStore) {
  const cfg = readConfig();
  if (mcpClient && mcpClient.servers && mcpClient.servers.has(cfg.serverId || 'gdrive')) {
    try { mcpClient.disconnect(cfg.serverId || 'gdrive'); } catch (_) {}
  }
  deleteSecretTokens(store);
  writeConfig({ connected: false, mode: null });
  return { ok: true, status: status(mcpClient) };
}

let refreshInFlight = null;

function markSignedOut() {
  try { writeConfig({ ...readConfig(), connected: false }); } catch (_) {}
}

async function refreshAccessToken(tok, store, fetchImpl) {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: tok.refresh_token,
    client_id: tok.client_id,
  });
  if (tok.client_secret) body.set('client_secret', tok.client_secret);
  let res;
  try {
    res = await timedFetch(fetchImpl, GOOGLE_TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: body.toString(),
    });
  } catch (_) {
    throw new Error(REFRESH_EXPIRED_MSG);
  }
  const next = await res.json().catch(() => null);
  // Google busy or in trouble (429, 5xx), or a page that is not its answer: the sign-in is still good, so keep it.
  if (res.status === 429 || res.status >= 500 || (res.ok && !next)) throw new Error(`Google did not renew the Drive sign-in just now (HTTP ${res.status}). Try again in a moment.`);
  if (!res.ok || !next || !next.access_token) {
    markSignedOut();
    throw new Error(REFRESH_EXPIRED_MSG);
  }
  tok.access_token = next.access_token;
  if (next.expires_in) tok.expires_at = Date.now() + Number(next.expires_in) * 1000;
  writeSecretTokens(tok, store);
  return tok.access_token;
}

async function validAccessToken(store = defaultSecretStore, fetchImpl = globalThis.fetch) {
  const tok = readSecretTokens(store);
  if (!tok || !tok.access_token) throw new Error('Google Drive is not signed in. Open Add Context -> Drive -> Set up.');
  if (!tok.expires_at || Date.now() < tok.expires_at - 60000) return tok.access_token;
  if (!tok.refresh_token || !tok.client_id) {
    if (Date.now() >= tok.expires_at) { markSignedOut(); throw new Error(REFRESH_EXPIRED_MSG); }
    return tok.access_token;
  }
  if (!refreshInFlight) {
    refreshInFlight = refreshAccessToken(tok, store, fetchImpl).finally(() => { refreshInFlight = null; });
  }
  return refreshInFlight;
}

/**
 * Hunt 58: a Drive API call with the current token; a 401 (the token expired before the time Akron assumed, e.g.
 * a pasted access token with only minutes left) refreshes once and retries. Before, calls failed with 401 until
 * the assumed hour had passed.
 */
async function driveFetch(store, fetchImpl, url, init = {}) {
  const token = await validAccessToken(store, fetchImpl);
  const send = (t) => timedFetch(fetchImpl, url, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${t}` } });
  const res = await send(token);
  if (!res || res.status !== 401) return res;
  const tok = readSecretTokens(store);
  if (!tok || !tok.refresh_token || !tok.client_id) return res;
  if (!refreshInFlight) refreshInFlight = refreshAccessToken(tok, store, fetchImpl).finally(() => { refreshInFlight = null; });
  return send(await refreshInFlight);
}

// Hunt 58: the search walks the Drive folder asynchronously, with a cap on entries looked at and a time budget.
// A synchronous readdir of a large streamed Drive mount (each folder listing can wait on the network) froze
// the main process.
const WALK_MAX_ENTRIES = 20000;
const WALK_BUDGET_MS = 4000;
async function walkLocalFiles(rootDir, query = '', limit = 50, maxDepth = 6, { maxEntries = WALK_MAX_ENTRIES, budgetMs = WALK_BUDGET_MS } = {}) {
  const out = [];
  const q = String(query || '').trim().toLowerCase();
  const stack = [{ dir: rootDir, depth: 0 }];
  const deadline = Date.now() + budgetMs;
  let seen = 0;
  while (stack.length && out.length < limit && seen < maxEntries && Date.now() < deadline) {
    const { dir, depth } = stack.pop();
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const ent of entries) {
      if (++seen > maxEntries || Date.now() >= deadline) break;
      if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
      const full = path.join(dir, ent.name);
      const rel = path.relative(rootDir, full);
      if (ent.isDirectory()) {
        if (depth < maxDepth) stack.push({ dir: full, depth: depth + 1 });
        continue;
      }
      if (!ent.isFile()) continue;
      if (q && !rel.toLowerCase().includes(q) && !ent.name.toLowerCase().includes(q)) continue;
      let st = null;
      try { st = await fs.promises.stat(full); } catch (_) {}
      out.push({
        id: full,
        path: full,
        name: ent.name,
        relativePath: rel,
        mimeType: /\.(gdoc|gsheet|gslides)$/i.test(ent.name) ? 'application/vnd.google-apps.shortcut' : 'text/plain',
        size: st ? st.size : 0,
        modifiedTime: st ? new Date(st.mtimeMs).toISOString() : null,
        source: 'local',
      });
      if (out.length >= limit) break;
    }
  }
  return out;
}

async function searchFiles(query = '', opts = {}, mcpClient, fetchImpl = globalThis.fetch, store = defaultSecretStore) {
  const cfg = readConfig();
  const limit = Math.max(1, Math.min(Number(opts.limit) || 30, 100));
  if (!cfg.connected) throw new Error('Google Drive is not connected');

  if (cfg.mode === 'local') {
    const files = await walkLocalFiles(cfg.folderPath, query, limit);
    return { ok: true, mode: 'local', files };
  }

  if (cfg.mode === 'mcp') {
    const sid = cfg.serverId || 'gdrive';
    const srv = mcpClient && mcpClient.servers ? mcpClient.servers.get(sid) : null;
    if (!srv) throw new Error('Google Drive MCP server is not connected');
    const searchTool = (srv.fullTools || []).find((t) => /search/i.test(t.name)) || (srv.fullTools || [])[0];
    if (!searchTool) throw new Error('Google Drive MCP server exposed no search tool');
    const raw = mcpResultText(await mcpClient.callTool(sid, searchTool.name, { query: String(query || '') }));
    return { ok: true, mode: 'mcp', files: [{ id: String(query || 'search'), name: `${searchTool.name} result`, mimeType: 'text/plain', preview: raw }] };
  }

  const base = driveApiBase(cfg);
  const escaped = String(query || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const qExpr = escaped
    ? `trashed=false and (name contains '${escaped}' or fullText contains '${escaped}')`
    : 'trashed=false';
  const u = new URL(`${base}/files`);
  u.searchParams.set('q', qExpr);
  u.searchParams.set('pageSize', String(limit));
  u.searchParams.set('orderBy', 'modifiedTime desc');
  u.searchParams.set('fields', 'files(id,name,mimeType,modifiedTime,size,webViewLink)');

  const res = await driveFetch(store, fetchImpl, u.toString(), {
    headers: { accept: 'application/json' },
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Drive search failed (${res.status}): ${txt.slice(0, 200)}`);
  }
  const data = await res.json();
  return { ok: true, mode: cfg.mode, files: Array.isArray(data && data.files) ? data.files : [] };
}

async function listFolder(folderId = 'root', opts = {}, mcpClient, fetchImpl = globalThis.fetch, store = defaultSecretStore) {
  const cfg = readConfig();
  const limit = Math.max(1, Math.min(Number(opts.limit) || 50, 200));
  if (!cfg.connected) throw new Error('Google Drive is not connected');

  if (cfg.mode === 'local') {
    const dir = localFolder(cfg, folderId);
    const items = fs.readdirSync(dir, { withFileTypes: true })
      .filter((e) => !SKIP_DIRS.has(e.name) && !e.name.startsWith('.'))
      .slice(0, limit)
      .map((e) => {
        const full = path.join(dir, e.name);
        return {
          id: full,
          name: e.name,
          mimeType: e.isDirectory() ? 'application/vnd.google-apps.folder' : 'text/plain',
          relativePath: path.relative(cfg.folderPath, full),
        };
      });
    return { ok: true, mode: 'local', files: items };
  }

  const base = driveApiBase(cfg);
  const fid = String(folderId || 'root').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const u = new URL(`${base}/files`);
  u.searchParams.set('q', `'${fid}' in parents and trashed=false`);
  u.searchParams.set('pageSize', String(limit));
  u.searchParams.set('fields', 'files(id,name,mimeType,modifiedTime,size,webViewLink)');
  const res = await driveFetch(store, fetchImpl, u.toString(), {
    headers: { accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`Drive listFolder failed (${res.status})`);
  const data = await res.json();
  return { ok: true, mode: cfg.mode, files: Array.isArray(data && data.files) ? data.files : [] };
}

async function readFile(idOrPath, mcpClient, fetchImpl = globalThis.fetch, store = defaultSecretStore) {
  const cfg = readConfig();
  if (!cfg.connected) throw new Error('Google Drive is not connected');
  const target = String(idOrPath || '').trim();
  if (!target) throw new Error('File id or path is required');

  if (cfg.mode === 'local') {
    const root = path.resolve(cfg.folderPath);
    const resolved = path.isAbsolute(target) ? path.resolve(target) : path.resolve(root, target);
    if (!isInsideOrSame(root, resolved)) {
      throw new Error(`Path must stay inside configured Drive folder: ${root}`);
    }
    if (!fs.existsSync(resolved)) throw new Error(`Drive file not found: ${resolved}`);
    assertRealInside(root, resolved);
    const name = path.basename(resolved);
    if (/\.(gdoc|gsheet|gslides)$/i.test(name)) {
      const raw = fs.readFileSync(resolved, 'utf8').slice(0, MAX_READ_BYTES);
      let meta = null;
      try { meta = JSON.parse(raw); } catch (_) {}
      return {
        ok: true,
        id: resolved,
        name,
        mimeType: 'application/vnd.google-apps.shortcut',
        content: meta ? `Google Workspace shortcut (${name})\nURL: ${meta.url || 'n/a'}\nDoc ID: ${meta.doc_id || 'n/a'}` : raw,
      };
    }
    if (!TEXT_EXT_RE.test(name)) {
      const st = fs.statSync(resolved);
      if (st.size > 256 * 1024) {
        return { ok: true, id: resolved, name, mimeType: 'application/octet-stream', content: `[Binary Drive file: ${name}, ${st.size} bytes]` };
      }
    }
    const fd = fs.openSync(resolved, 'r');
    let head;
    try {
      const buf = Buffer.alloc(MAX_READ_BYTES);
      head = buf.subarray(0, fs.readSync(fd, buf, 0, MAX_READ_BYTES, 0));
    } finally { fs.closeSync(fd); }
    if (!TEXT_EXT_RE.test(name) && head.includes(0)) {
      return { ok: true, id: resolved, name, mimeType: 'application/octet-stream', content: `[Binary Drive file: ${name}]` };
    }
    return { ok: true, id: resolved, name, mimeType: 'text/plain', content: head.toString('utf8'), ...(fs.statSync(resolved).size > MAX_READ_BYTES ? { truncated: true } : {}) };
  }

  if (cfg.mode === 'mcp') {
    const sid = cfg.serverId || 'gdrive';
    const content = await mcpClient.readResource(sid, target.startsWith('gdrive:///') ? target : `gdrive:///${target}`);
    return { ok: true, id: target, name: path.basename(target), mimeType: 'text/plain', content };
  }

  const base = driveApiBase(cfg);
  const metaRes = await driveFetch(store, fetchImpl, `${base}/files/${encodeURIComponent(target)}?fields=id,name,mimeType,size,webViewLink`, {
    headers: { accept: 'application/json' },
  });
  if (!metaRes.ok) throw new Error(`Drive metadata lookup failed (${metaRes.status})`);
  const meta = await metaRes.json();

  const isGoogleApp = /^application\/vnd\.google-apps\./.test(meta.mimeType || '');
  if (!isGoogleApp && meta.mimeType && !TEXT_MIME_RE.test(meta.mimeType) && !TEXT_EXT_RE.test(meta.name || '')) {
    return {
      ok: true, id: meta.id || target, name: meta.name || target, mimeType: meta.mimeType,
      webViewLink: meta.webViewLink || '',
      content: `[Binary Drive file: ${meta.name || target}, ${meta.size || 'unknown'} bytes]`,
    };
  }
  let fetchUrl = `${base}/files/${encodeURIComponent(target)}?alt=media`;
  if (meta.mimeType === 'application/vnd.google-apps.document' || meta.mimeType === 'application/vnd.google-apps.presentation') {
    fetchUrl = `${base}/files/${encodeURIComponent(target)}/export?mimeType=text/plain`;
  } else if (meta.mimeType === 'application/vnd.google-apps.spreadsheet') {
    fetchUrl = `${base}/files/${encodeURIComponent(target)}/export?mimeType=text/csv`;
  }
  const bodyRes = await driveFetch(store, fetchImpl, fetchUrl, {
    headers: { range: `bytes=0-${MAX_READ_BYTES - 1}` },
  });
  if (!bodyRes.ok) throw new Error(`Drive file read failed (${bodyRes.status})`);
  const content = await readCappedText(bodyRes, MAX_READ_BYTES);
  return {
    ok: true,
    id: meta.id || target,
    name: meta.name || target,
    mimeType: meta.mimeType || 'text/plain',
    webViewLink: meta.webViewLink || '',
    content,
    ...(Number(meta.size) > MAX_READ_BYTES || Buffer.byteLength(content, 'utf8') > MAX_READ_BYTES - 4 ? { truncated: true } : {}),
  };
}

async function saveFile({ name, content, mimeType = 'text/plain', folderId } = {}, mcpClient, fetchImpl = globalThis.fetch, store = defaultSecretStore) {
  const cfg = readConfig();
  if (!cfg.connected) throw new Error('Google Drive is not connected');
  const fileName = String(name || 'akron-export.txt').replace(/[/\\]/g, '_');
  const bodyText = String(content == null ? '' : content);
  // Hunt 58: the type goes into a multipart header line, so it must be a plain media type (a CR/LF in it added
  // parts or headers to the upload).
  mimeType = String(mimeType == null || mimeType === '' ? 'text/plain' : mimeType).trim();
  if (!MEDIA_TYPE_RE.test(mimeType)) throw new Error(`Not a valid media type: ${JSON.stringify(mimeType.slice(0, 80))}`);

  if (cfg.mode === 'local') {
    const destDir = localFolder(cfg, folderId);
    const dest = path.join(destDir, fileName);
    if (!isDirectChild(destDir, dest)) throw new Error(`File name must be a plain name inside the Drive folder: ${fileName}`);
    assertRealInside(cfg.folderPath, dest);
    fs.writeFileSync(dest, bodyText, 'utf8');
    return { ok: true, id: dest, name: fileName, path: dest, mode: 'local' };
  }

  if (cfg.mode === 'mcp') {
    const sid = cfg.serverId || 'gdrive';
    const srv = mcpClient && mcpClient.servers ? mcpClient.servers.get(sid) : null;
    const uploadTool = srv && (srv.fullTools || []).find((t) => /create|upload|write/i.test(t.name));
    if (!uploadTool) throw new Error('Connected Google Drive MCP server has no file creation tool');
    const out = mcpResultText(await mcpClient.callTool(sid, uploadTool.name, { name: fileName, content: bodyText, mimeType }));
    return { ok: true, name: fileName, mode: 'mcp', result: out };
  }

  const uploadBase = driveUploadBase(cfg);
  // A random boundary (never one the content contains): a predictable one let file content close the part early.
  let boundary;
  do { boundary = 'akron_drive_' + require('crypto').randomBytes(18).toString('hex'); } while (bodyText.includes(boundary) || fileName.includes(boundary));
  const metadata = { name: fileName, mimeType, ...(folderId ? { parents: [folderId] } : {}) };
  const multipart = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    JSON.stringify(metadata),
    `--${boundary}`,
    `Content-Type: ${mimeType}; charset=UTF-8`,
    '',
    bodyText,
    `--${boundary}--`,
  ].join('\r\n');

  const res = await driveFetch(store, fetchImpl, `${uploadBase}/files?uploadType=multipart&fields=id,name,webViewLink`, {
    method: 'POST',
    headers: {
      'content-type': `multipart/related; boundary=${boundary}`,
    },
    body: multipart,
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Drive upload failed (${res.status}): ${txt.slice(0, 200)}`);
  }
  const created = await res.json();
  return { ok: true, mode: cfg.mode, id: created.id, name: created.name || fileName, webViewLink: created.webViewLink || '' };
}

function toolSpecs() {
  return [
    {
      name: 'search_files',
      description: '[Google Drive] Search files, Docs, Sheets, and Slides in connected Google Drive.',
      inputSchema: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search text or file name' },
          limit: { type: 'number', description: 'Max files to return (default 20)' },
        },
      },
    },
    {
      name: 'list_folder',
      description: '[Google Drive] List files inside a Google Drive folder (default root).',
      inputSchema: {
        type: 'object',
        properties: {
          folderId: { type: 'string', description: 'Folder ID or relative path (default root)' },
          limit: { type: 'number' },
        },
      },
    },
    {
      name: 'read_file',
      description: '[Google Drive] Read or export text content of a Google Drive file / Google Doc / Sheet.',
      inputSchema: {
        type: 'object',
        properties: {
          fileId: { type: 'string', description: 'Google Drive file ID or local Drive path' },
        },
        required: ['fileId'],
      },
    },
    {
      name: 'create_file',
      description: '[Google Drive] Save/upload a new file into connected Google Drive.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', description: 'File name' },
          content: { type: 'string', description: 'File text content' },
          mimeType: { type: 'string', description: 'MIME type (default text/plain)' },
          folderId: { type: 'string', description: 'Optional destination folder ID or relative path' },
        },
        required: ['name', 'content'],
      },
    },
  ];
}

// An MCP tool error comes back as { content, isError: true }: surface it as a failure, not as file text.
function mcpResultText(r) {
  if (r && typeof r === 'object' && r.isError) throw new Error(String(r.content || 'The Drive tool failed.'));
  return r;
}

async function callTool(toolName, args = {}, mcpClient) {
  if (toolName === 'search_files') {
    const r = await searchFiles(args.query || '', { limit: args.limit }, mcpClient);
    return JSON.stringify(r.files, null, 2);
  }
  if (toolName === 'list_folder') {
    const r = await listFolder(args.folderId || 'root', { limit: args.limit }, mcpClient);
    return JSON.stringify(r.files, null, 2);
  }
  if (toolName === 'read_file') {
    const r = await readFile(args.fileId || args.id || args.path, mcpClient);
    return `# ${r.name} (${r.mimeType})\n\n${r.content}${r.truncated ? `\n\n[Cut here: only the first ${MAX_READ_BYTES / 1024} KB of this file were read.]` : ''}`;
  }
  if (toolName === 'create_file') {
    const r = await saveFile(args, mcpClient);
    return JSON.stringify(r, null, 2);
  }
  throw new Error(`Unknown Google Drive tool: ${toolName}`);
}

module.exports = {
  detectLocalDriveFolders,
  status,
  connectLocalFolder,
  connectToken,
  connectOAuth,
  connectMcp,
  disconnect,
  searchFiles,
  walkLocalFiles,
  listFolder,
  readFile,
  saveFile,
  toolSpecs,
  callTool,
};
