'use strict';
/**
 * Authenticated HTTP + WebSocket Remote Server for Akron Code.
 * Exposes workspace filesystem, search, git, agent tools, and interactive PTY
 * over Bearer-token-authenticated endpoints for Settings -> Environments -> Remote.
 */
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { URL } = require('url');
const { WebSocketServer, WebSocket } = require('ws');
const fsWatcher = require('./ide/fs-watcher');
const search = require('./ide/search');
const git = require('./git');
const ptyMod = require('./ide/pty');
const tools = require('./tools');
const { execFileSync } = require('child_process');

const MAX_BODY = 16 * 1024 * 1024;
const MAX_WEBHOOK_BODY = 1024 * 1024; // GitHub's own payload cap is 25 MB, but a review hook needs far less

function defaultDataDir() {
  return path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
}

function killSwitchPath(dataDir = defaultDataDir()) {
  return path.join(dataDir || defaultDataDir(), 'remote.OFF');
}

function isKillSwitchActive(dataDir = defaultDataDir()) {
  try { return fs.existsSync(killSwitchPath(dataDir)); } catch (_) { return false; }
}

const activeRelays = new Set();
const killListeners = new Set();
/** Run fn(active) whenever the kill switch is switched on (true) or cleared (false) (phone-link stops its relay socket this way). Returns an off function. */
function onKillSwitch(fn) { killListeners.add(fn); return () => killListeners.delete(fn); }

function setKillSwitch(active, dataDir = defaultDataDir()) {
  const fp = killSwitchPath(dataDir);
  if (active) {
    fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
    fs.writeFileSync(fp, `REMOTE_KILL_SWITCH_ACTIVE=${new Date().toISOString()}\n`, { encoding: 'utf8', mode: 0o600 });
    for (const r of activeRelays) {
      try { r.disconnect('kill_switch'); } catch (_) {}
    }
    for (const fn of killListeners) { try { fn(true); } catch (_) {} }
  } else {
    let had = false;
    try { had = fs.existsSync(fp); if (had) fs.unlinkSync(fp); } catch (_) {}
    if (had && !isKillSwitchActive(dataDir)) for (const fn of killListeners) { try { fn(false); } catch (_) {} }
  }
  return { active: isKillSwitchActive(dataDir), path: fp };
}

function timingSafeBearer(authHeader, expectedToken) {
  if (!expectedToken) return false;
  const raw = String(authHeader || '').trim();
  if (!raw.toLowerCase().startsWith('bearer ')) return false;
  const supplied = raw.slice(7).trim();
  const a = Buffer.from(supplied, 'utf8');
  const b = Buffer.from(String(expectedToken), 'utf8');
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

async function readRawBody(req, max = MAX_BODY, onOver = null) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let over = false;
    let drained = 0;
    req.on('data', (c) => {
      if (over) {
        // After the 413, the rest of the body is read and thrown away (bounded), so the socket closes cleanly
        // and the sender actually receives the 413. Closing with unread data sends a reset that can wipe the
        // reply on the sender's side (round 15: a flaky "413" test, and real webhook senders saw a reset).
        drained += c.length;
        if (drained > 8 * max) { try { req.destroy(); } catch (_) {} }
        return;
      }
      total += c.length;
      if (total > max) {
        over = true;
        reject(new Error('Request body too large'));
        let replied = false;
        try { if (onOver) replied = onOver() === true; } catch (_) {}
        if (!replied) { try { req.destroy(); } catch (_) {} return; }
        const t = setTimeout(() => { try { req.destroy(); } catch (_) {} }, 10000); // a sender that never stops
        if (t.unref) t.unref();
        req.once('end', () => clearTimeout(t));
        req.once('close', () => clearTimeout(t));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
    // A client that disconnects mid-body never sends 'end': settle so the handler does not wait forever (round 18).
    req.on('close', () => { if (!req.complete) reject(new Error('Request aborted')); });
  });
}

async function readJsonBody(req) {
  const buf = await readRawBody(req);
  const raw = buf.toString('utf8').trim();
  if (!raw) return {};
  try { return JSON.parse(raw); } catch (_) { throw new Error('Invalid JSON body'); }
}

function verifyGitHubSignature(rawBuf, signatureHeader, secret) {
  if (!secret) return false;
  const sig = String(signatureHeader || '').trim();
  if (!sig.startsWith('sha256=')) return false;
  const expectedHex = crypto.createHmac('sha256', String(secret)).update(rawBuf).digest('hex');
  const expected = Buffer.from(`sha256=${expectedHex}`, 'utf8');
  const supplied = Buffer.from(sig, 'utf8');
  if (expected.length !== supplied.length) return false;
  return crypto.timingSafeEqual(expected, supplied);
}

function githubCommentsUrlAllowed(raw) {
  try {
    const u = new URL(String(raw || ''));
    if (u.protocol !== 'https:' || u.username || u.password) return '';
    const hosts = new Set(['api.github.com']);
    try { if (process.env.GITHUB_API_URL) hosts.add(new URL(process.env.GITHUB_API_URL).host.toLowerCase()); } catch (_) {}
    return hosts.has(u.host.toLowerCase()) ? u.toString() : '';
  } catch (_) { return ''; }
}

async function runIsolatedWebhookReview({ payload, event, rootDir, githubToken, onWebhookReview, onGitHubComment }) {
  const pr = payload.pull_request || payload.issue || null;
  const sha = payload.pull_request?.head?.sha || payload.after || 'HEAD';
  // The GitHub token goes only to GitHub's API (or GITHUB_API_URL for Enterprise), never to a host named in the payload.
  const commentsUrl = githubCommentsUrlAllowed(payload.pull_request?.comments_url || payload.issue?.comments_url || '') || '';
  const hasGit = fs.existsSync(path.join(rootDir, '.git'));
  let workDir = rootDir;
  let worktreeCreated = false;
  let tmpWt = '';
  let diffSummary = '';
  try {
    if (hasGit) {
      await require('./parts').needAll(['git']);
      tmpWt = fs.mkdtempSync(path.join(os.tmpdir(), 'akron-webhook-wt-'));
      fs.rmSync(tmpWt, { recursive: true, force: true });
      let ref = 'HEAD';
      try {
        execFileSync('git', require('./git-safe').safeGitArgs(['-C', rootDir, 'rev-parse', '--verify', `${sha}^{commit}`], { cwd: rootDir }), { stdio: 'ignore' });
        ref = sha;
      } catch (_) {
        // Without the pull request's own commit the review would be of whatever this folder has checked out, posted as a review of the pull request.
        if (payload.pull_request && sha !== 'HEAD') return { ok: false, event, worktreeIsolated: false, workDir: rootDir, summary: `The commit of pull request #${payload.pull_request.number || '?'} is not in this folder: fetch it (git fetch), then ask again.`, commentPosted: false };
      }
      execFileSync('git', require('./git-safe').safeGitArgs(['-C', rootDir, 'worktree', 'add', '--detach', tmpWt, ref], { cwd: rootDir }), { stdio: 'ignore' });
      workDir = tmpWt;
      worktreeCreated = true;
      try {
        diffSummary = execFileSync('git', require('./git-safe').safeGitArgs(['-C', workDir, 'show', '--stat', '--oneline', '-1'], { cwd: workDir }), { encoding: 'utf8' });
      } catch (_) {}
    }
    const review = typeof onWebhookReview === 'function'
      ? await onWebhookReview({ event, payload, pr, cwd: workDir, rootDir, diffSummary })
      : { ok: true, summary: `Akron Code verified ${event}${pr?.number ? ` #${pr.number}` : ''} in isolated worktree.` };
    const bodyText = String(review?.summary || review?.text || 'Akron Code review complete.');
    if (commentsUrl && typeof onGitHubComment === 'function') {
      await onGitHubComment({ commentsUrl, body: bodyText, event, pr });
    } else if (commentsUrl && githubToken && /^https:\/\//i.test(commentsUrl)) {
      await fetch(commentsUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${githubToken}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'User-Agent': 'akron-code-webhook-bot',
        },
        body: JSON.stringify({ body: bodyText }),
      }).catch(() => {});
    }
    return {
      ok: true,
      event,
      worktreeIsolated: worktreeCreated,
      workDir,
      summary: bodyText,
      commentPosted: Boolean(commentsUrl && (typeof onGitHubComment === 'function' || githubToken)),
    };
  } finally {
    if (worktreeCreated && tmpWt) {
      try { execFileSync('git', require('./git-safe').safeGitArgs(['-C', rootDir, 'worktree', 'remove', '--force', tmpWt], { cwd: rootDir }), { stdio: 'ignore' }); } catch (_) {}
      try { fs.rmSync(tmpWt, { recursive: true, force: true }); } catch (_) {}
    }
  }
}

function listCandidateWorkspaces(rootDir) {
  const base = path.resolve(rootDir || os.homedir());
  const out = [{ name: path.basename(base) || base, path: base }];
  try {
    const entries = fs.readdirSync(base, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules') {
        out.push({ name: e.name, path: path.join(base, e.name) });
        if (out.length >= 25) break;
      }
    }
  } catch (_) {}
  return out;
}

function createRemoteServer({
  port = 0,
  host = '127.0.0.1',
  token,
  workspaceRoot,
  dataDir = defaultDataDir(),
  webhookSecret = process.env.AKRON_GITHUB_WEBHOOK_SECRET || '',
  githubToken = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '',
  onWebhookReview = null,
  onGitHubComment = null,
  api = null, // Akron Server routes (server-api.js): tasks, keys, schedules, session sync
} = {}) {
  const activeToken = String(token || '').trim() || crypto.randomBytes(24).toString('hex');
  const activeWebhookSecret = String(webhookSecret || '').trim();
  const rootDir = path.resolve(workspaceRoot || os.homedir());

  const server = http.createServer(async (req, res) => {
    if (isKillSwitchActive(dataDir)) {
      return sendJson(res, 503, { ok: false, error: 'Remote kill switch active (remote.OFF)' });
    }
    let u;
    try { u = new URL(req.url || '/', 'http://127.0.0.1'); } catch (_) { return sendJson(res, 400, { ok: false, error: 'Bad request' }); }
    const p = u.pathname;

    if (req.method === 'POST' && p === '/webhooks/github') {
      try {
        if (!activeWebhookSecret) {
          return sendJson(res, 403, { ok: false, error: 'GitHub webhook secret not configured' });
        }
        // No signature header: refuse before reading a byte. A body over 1 MB is refused too.
        if (!String(req.headers['x-hub-signature-256'] || '').startsWith('sha256=')) {
          return sendJson(res, 401, { ok: false, error: 'Invalid GitHub webhook signature' });
        }
        if (Number(req.headers['content-length'] || 0) > MAX_WEBHOOK_BODY) {
          return sendJson(res, 413, { ok: false, error: 'Webhook body too large' });
        }
        const rawBuf = await readRawBody(req, MAX_WEBHOOK_BODY, () => {
          try { res.setHeader('Connection', 'close'); } catch (_) {}
          sendJson(res, 413, { ok: false, error: 'Webhook body too large' }); // the rest is drained, then closed
          return true;
        });
        if (!verifyGitHubSignature(rawBuf, req.headers['x-hub-signature-256'], activeWebhookSecret)) {
          return sendJson(res, 401, { ok: false, error: 'Invalid GitHub webhook signature' });
        }
        const payload = JSON.parse(rawBuf.toString('utf8') || '{}');
        const event = String(req.headers['x-github-event'] || 'ping');
        const action = String(payload.action || '');
        const commentBody = String(payload.comment?.body || '');
        const prTrigger = event === 'pull_request' && ['opened', 'synchronize', 'reopened'].includes(action);
        const commentTrigger = event === 'issue_comment' && action === 'created' && /(@akron\b|\/review\b)/i.test(commentBody);
        if (!prTrigger && !commentTrigger) {
          return sendJson(res, 200, { ok: true, ignored: true, event, action });
        }
        const result = await runIsolatedWebhookReview({
          payload,
          event,
          rootDir,
          githubToken,
          onWebhookReview,
          onGitHubComment,
        });
        return sendJson(res, 200, result);
      } catch (err) {
        if (res.headersSent) return undefined; // the 413 for an over-cap body already went out
        return sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
      }
    }

    const authed = timingSafeBearer(req.headers.authorization, activeToken);
    if (!authed) {
      // A session-sync device token is good for its own sync routes and nothing else.
      if (api && api.acceptsDeviceToken(p)) {
        const bearer = String(req.headers.authorization || '').replace(/^bearer\s+/i, '').trim();
        try {
          if (await api.handle(req, res, { authed: false, bearer, sendJson, readJsonBody, url: u })) return undefined;
        } catch (err) {
          return sendJson(res, 400, { ok: false, error: err && err.message ? err.message : String(err) });
        }
      }
      return sendJson(res, 401, { ok: false, error: 'Unauthorized' });
    }

    try {
      if (req.method === 'GET' && p === '/v1/env/ping') {
        return sendJson(res, 200, {
          ok: true,
          hostname: os.hostname(),
          platform: process.platform,
          arch: process.arch,
          cwd: rootDir,
          version: (() => { try { return require('../package.json').version || '1.3.0'; } catch (_) { return '1.3.0'; } })(),
        });
      }

      if (req.method === 'GET' && p === '/v1/env/workspaces') {
        return sendJson(res, 200, { ok: true, workspaces: listCandidateWorkspaces(rootDir) });
      }

      if (req.method === 'POST' && p === '/v1/env/fs') {
        const b = await readJsonBody(req);
        const op = b.op;
        const blockedPath = envFsBlockedPath(b);
        if (blockedPath) return sendJson(res, 403, { ok: false, error: 'Access to Akron credential store is blocked' });
        // Hunt 57: the same sandbox read/write rules and data-folder boundary as /v1/env/search, for every path.
        const fsGuard = envFsGuard(b, op, rootDir);
        if (fsGuard.blocked) return sendJson(res, 403, { ok: false, error: fsGuard.error });
        if (op === 'readTree') return sendJson(res, 200, await fsWatcher.readTreeAsync(b.cwd || rootDir, b));
        if (op === 'readFile') return sendJson(res, 200, fsWatcher.readFile(b.path, b));
        if (op === 'writeFile') return sendJson(res, 200, fsWatcher.writeFile(b.path, b.content, { expectedMtimeMs: b.expectedMtimeMs, expectedSize: b.expectedSize, expectedHash: b.expectedHash, encoding: b.encoding, force: b.force === true }));
        if (op === 'createEntry') return sendJson(res, 200, fsWatcher.createEntry(b.path, b.kind));
        if (op === 'renameEntry') return sendJson(res, 200, fsWatcher.renameEntry(b.oldPath, b.newPath));
        if (op === 'duplicateEntry') return sendJson(res, 200, fsWatcher.duplicateEntry(b.path));
        if (op === 'deleteEntry') return Promise.resolve(fsWatcher.deleteEntry(b.path)).then((r) => sendJson(res, 200, r));
        return sendJson(res, 400, { ok: false, error: 'Unsupported fs op: ' + op });
      }

      if (req.method === 'POST' && p === '/v1/env/search') {
        const b = await readJsonBody(req);
        const op = b.op || 'search';
        const guard = envSearchGuard(b, op, rootDir);
        if (guard.blocked) return sendJson(res, 403, { ok: false, error: guard.error });
        const sb = { ...b, cwd: b.cwd || rootDir, allowFile: guard.allowFile };
        if (op === 'replace') return sendJson(res, 200, await search.replaceInWorkspace(sb));
        return sendJson(res, 200, await search.searchWorkspace(sb));
      }

      if (req.method === 'POST' && p === '/v1/env/git') {
        const b = await readJsonBody(req);
        const op = b.op;
        const cwd = b.cwd || rootDir;
        if (op === 'status') return sendJson(res, 200, await git.gitStatusDetailed(cwd));
        if (op === 'stage') return sendJson(res, 200, await git.stageFiles(cwd, b.files));
        if (op === 'unstage') return sendJson(res, 200, await git.unstageFiles(cwd, b.files));
        if (op === 'stagePatch') return sendJson(res, 200, await git.stagePatch(cwd, b.patch, !!b.reverse));
        if (op === 'discard') return sendJson(res, 200, await git.discardFiles(cwd, b.files));
        if (op === 'commit') return sendJson(res, 200, await git.commitChanges(cwd, b.message));
        if (op === 'branches') return sendJson(res, 200, await git.listBranches(cwd));
        if (op === 'checkout') return sendJson(res, 200, await git.checkoutBranch(cwd, b.branch, !!b.createNew));
        if (op === 'fileAtHead') return sendJson(res, 200, await git.fileAtHead(cwd, b.path));
        return sendJson(res, 400, { ok: false, error: 'Unsupported git op: ' + op });
      }

      if (req.method === 'POST' && p === '/v1/env/tool') {
        const b = await readJsonBody(req);
        const out = await tools.runTool(String(b.name || ''), { ...(b.args || {}) }, {
          forceLocal: true,
          cwd: (b.args && b.args.cwd) || rootDir,
        });
        const result = out && typeof out === 'object' && 'content' in out ? out.content : String(out || '');
        return sendJson(res, 200, { ok: true, result });
      }

      if (api && await api.handle(req, res, { authed: true, bearer: '', sendJson, readJsonBody, url: u })) return undefined;

      return sendJson(res, 404, { ok: false, error: 'Not found' });
    } catch (err) {
      return sendJson(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
    }
  });

  // Round 17: a terminal message is a few KB at most; the ws default (100 MB) let one client hold that much memory.
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  wss.on('error', () => {}); // a server-level error never becomes an uncaught exception in the main process
  // The kill switch closes terminals that are already open, not only new connections (round 17).
  const offKill = onKillSwitch((active) => { if (active) for (const c of wss.clients) { try { c.terminate(); } catch (_) {} } });
  server.on('upgrade', (req, socket, head) => {
    // Node drops its own socket error handler once 'upgrade' fires: a client that resets right away would turn
    // the refusal write below into an uncaught exception in the main process (round 18).
    socket.on('error', () => {});
    if (isKillSwitchActive(dataDir)) {
      socket.write('HTTP/1.1 503 Service Unavailable\r\n\r\n');
      socket.destroy();
      return;
    }
    let u;
    try { u = new URL(req.url || '/', 'http://127.0.0.1'); } catch (_) { try { socket.write('HTTP/1.1 400 Bad Request\r\n\r\n'); socket.destroy(); } catch (_) {} return; }
    if (u.pathname !== '/v1/env/pty' || !timingSafeBearer(req.headers.authorization, activeToken)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const cwd = u.searchParams.get('cwd') || rootDir;
      const cols = Number(u.searchParams.get('cols')) || 100;
      const rows = Number(u.searchParams.get('rows')) || 28;
      const session = ptyMod.createPty(
        { cwd, cols, rows, localOnly: true },
        {
          onData: (_id, data) => {
            if (ws.readyState === ws.OPEN) ws.send(JSON.stringify({ type: 'data', data }));
          },
          onExit: (_id, exitCode) => {
            if (ws.readyState === ws.OPEN) {
              ws.send(JSON.stringify({ type: 'exit', exitCode }));
              ws.close();
            }
          },
        }
      );
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify({ type: 'ready', id: session.id, shell: session.shell, cwd: session.cwd }));
      }
      // A malformed frame (bad UTF-8, reserved bits, too big) emits 'error'; with no listener it would crash the app.
      ws.on('error', () => { try { ptyMod.killPty(session.id); } catch (_) {} try { ws.terminate(); } catch (_) {} });
      ws.on('message', (raw) => {
        // remote.OFF can also be created by hand while a terminal is open: check on every message.
        if (isKillSwitchActive(dataDir)) { try { ws.terminate(); } catch (_) {} return; }
        try {
          const msg = JSON.parse(String(raw || '{}'));
          if (msg.type === 'write') ptyMod.writePty(session.id, msg.data);
          else if (msg.type === 'resize') ptyMod.resizePty(session.id, msg.cols, msg.rows);
          else if (msg.type === 'kill') ptyMod.killPty(session.id);
        } catch (_) {}
      });
      ws.on('close', () => {
        try { ptyMod.killPty(session.id); } catch (_) {}
      });
    });
  });

  // Slow-loris guard: headers and a whole request must arrive in bounded time.
  try { server.headersTimeout = 15000; server.requestTimeout = 60000; } catch (_) {}

  return {
    token: activeToken,
    start() {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
          server.removeListener('error', reject);
          const addr = server.address();
          resolve({ ok: true, host, port: addr.port, url: `http://${host}:${addr.port}`, token: activeToken });
        });
      });
    },
    stop() {
      return new Promise((resolve) => {
        try { offKill(); } catch (_) {}
        try { if (api && typeof api.close === 'function') api.close(); } catch (_) {}
        for (const c of wss.clients) { try { c.terminate(); } catch (_) {} }
        try { wss.close(); } catch (_) {}
        server.close(() => resolve({ ok: true }));
      });
    },
  };
}

function createOutboundRelay({ relayUrl, token = '', onCommand = null, dataDir = defaultDataDir(), wsFactory = null } = {}) {
  let ws = null;
  let connected = false;
  let stopped = false;

  const disconnect = (reason = 'manual') => {
    stopped = true;
    connected = false;
    activeRelays.delete(api);
    if (ws) {
      try { ws.close(1000, reason); } catch (_) {}
      try { ws.terminate && ws.terminate(); } catch (_) {}
      ws = null;
    }
    return { ok: true, connected: false, reason };
  };

  const connect = () => {
    if (isKillSwitchActive(dataDir)) {
      return { ok: false, connected: false, error: 'Kill switch active (remote.OFF)' };
    }
    if (!relayUrl) return { ok: false, connected: false, error: 'Relay URL is required.' };
    stopped = false;
    const makeWs = wsFactory || ((url, opts) => new WebSocket(url, opts));
    ws = makeWs(relayUrl, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    activeRelays.add(api);

    const onOpen = () => {
      if (isKillSwitchActive(dataDir) || stopped) return disconnect('kill_switch');
      connected = true;
      try { ws.send(JSON.stringify({ type: 'hello', role: 'host', ts: Date.now() })); } catch (_) {}
    };

    // The socket may close while a command runs: sending then must not become an unhandled rejection in main.
    const safeSend = (obj) => {
      try {
        const w = ws;
        if (!w || (w.readyState !== undefined && w.readyState !== 1)) return false;
        w.send(JSON.stringify(obj));
        return true;
      } catch (_) { return false; }
    };

    const onMessage = async (raw) => {
      if (isKillSwitchActive(dataDir)) return disconnect('kill_switch');
      let msg;
      try { msg = JSON.parse(String(raw || '{}')); } catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (typeof onCommand === 'function') {
        try {
          const result = await onCommand(msg);
          if (msg.id) safeSend({ id: msg.id, ok: true, result });
        } catch (err) {
          if (msg.id) safeSend({ id: msg.id, ok: false, error: err && err.message });
        }
      }
    };

    const onClose = () => {
      connected = false;
      activeRelays.delete(api);
    };

    if (typeof ws.on === 'function') {
      ws.on('open', onOpen);
      ws.on('message', onMessage);
      ws.on('close', onClose);
      ws.on('error', () => { connected = false; });
    }
    return { ok: true, connecting: true };
  };

  const status = () => ({
    connected,
    relayUrl: relayUrl || '',
    killSwitchActive: isKillSwitchActive(dataDir),
    killSwitchPath: killSwitchPath(dataDir),
  });

  const api = { connect, disconnect, status };
  return api;
}

// Same credential guard as the local IDE IPC (ide/ipc.js guardIdeFile), for every path an fs op names.
function envFsBlockedPath(b) {
  const winSec = require('./window-security');
  const sandbox = require('./sandbox');
  for (const k of ['path', 'oldPath', 'newPath', 'cwd']) {
    const v = b && b[k];
    if (v && winSec.isBlockedCredentialTarget(String(v), sandbox)) return String(v);
  }
  return null;
}

// Hunt 57: /v1/env/fs used to apply only the credential-store check. Now every path an op names (path, oldPath,
// newPath, cwd) passes the sandbox read rules, the write rules for a writing op, and the Akron data-folder
// boundary, the same way envSearchGuard treats a search. Unknown ops fall through to the handler's 400.
const ENV_FS_WRITE_OPS = new Set(['writeFile', 'createEntry', 'renameEntry', 'duplicateEntry', 'deleteEntry']);
function envFsGuard(b, op, rootDir) {
  const winSec = require('./window-security');
  const sandbox = require('./sandbox');
  const writing = ENV_FS_WRITE_OPS.has(String(op || ''));
  const base = path.resolve(String((b && b.cwd) || rootDir || process.cwd()));
  const deny = (why) => ({ blocked: true, error: why || 'Access to Akron credential store is blocked' });
  const real = (x) => { try { return (fs.realpathSync.native || fs.realpathSync)(x); } catch (_) { return path.resolve(x); } };
  const inData = (p) => {
    const rel = path.relative(real(defaultDataDir()), real(p));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  for (const k of ['cwd', 'path', 'oldPath', 'newPath']) {
    const v = b && b[k];
    if (v === undefined || v === null || v === '') continue;
    if (typeof v !== 'string') return deny(`${k} must be a path`);
    const abs = path.resolve(base, v);
    try {
      if (winSec.isBlockedCredentialTarget(abs, sandbox)) return deny();
      if (inData(abs)) return deny();
      const r = sandbox.isReadAllowed(abs);
      if (r !== true) return deny((r && r.reason) || `read denied by policy: ${v}`);
      if (writing && k !== 'cwd') {
        const w = sandbox.isWriteAllowed(abs);
        if (w !== true) return deny((w && w.reason) || `write denied by policy: ${v}`);
      }
    } catch (_) { return deny(); }
  }
  return { blocked: false };
}

// /v1/env/search: the credential store and the sandbox read/write rules apply to cwd, root, include and every
// named file; found files are filtered the same way (a search from a parent folder must not list ~/.autobot).
function envSearchGuard(b, op, rootDir) {
  const winSec = require('./window-security');
  const sandbox = require('./sandbox');
  const cwd = path.resolve(String((b && b.cwd) || rootDir || process.cwd()));
  const writing = op === 'replace';
  const okPath = (p) => {
    try {
      if (winSec.isBlockedCredentialTarget(String(p), sandbox)) return false;
      if (sandbox.isReadAllowed(p) !== true) return false;
      if (writing && sandbox.isWriteAllowed(p) !== true) return false;
      return true;
    } catch (_) { return false; }
  };
  const deny = { blocked: true, error: 'Access to Akron credential store is blocked' };
  // A search root inside Akron's own data folder is refused whole.
  const inData = (p) => {
    const real = (x) => { try { return (fs.realpathSync.native || fs.realpathSync)(x); } catch (_) { return path.resolve(x); } };
    const rel = path.relative(real(defaultDataDir()), real(p));
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };
  for (const k of ['cwd', 'root', 'include', 'includeGlob']) {
    const v = b && b[k];
    if (typeof v === 'string' && v) {
      if (winSec.isBlockedCredentialTarget(v, sandbox)) return deny;
      if (k === 'cwd' || k === 'root') { const abs = path.resolve(cwd, v); if (!okPath(abs) || inData(abs)) return deny; }
    }
  }
  if (!okPath(cwd) || inData(cwd)) return deny;
  if (b && b.files !== undefined) {
    if (!Array.isArray(b.files)) return { blocked: true, error: 'files must be a list' };
    for (const f of b.files) {
      if (typeof f !== 'string') return { blocked: true, error: 'files must be paths' };
      if (!okPath(path.resolve(cwd, f))) return deny;
    }
  }
  return { blocked: false, allowFile: (f) => okPath(f) };
}

module.exports = {
  envSearchGuard,
  envFsGuard,
  envFsBlockedPath,
  githubCommentsUrlAllowed,
  createRemoteServer,
  createOutboundRelay,
  timingSafeBearer,
  verifyGitHubSignature,
  runIsolatedWebhookReview,
  killSwitchPath,
  isKillSwitchActive,
  setKillSwitch,
  onKillSwitch,
};
