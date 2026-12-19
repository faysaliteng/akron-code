'use strict';
// Desktop <-> Browser Extension bridge (Akron Browser Bot) on 127.0.0.1:8766.
//
// Two surfaces share the same local listener:
//   1. HTTP OpenAI-compatible proxy (`http://127.0.0.1:8766/v1/*`) so Akron
//      Browser Bot automatically shares ALL configured Akron Code Desktop models
//      and pools with ZERO separate API keys required.
//   2. WebSocket bridge (`ws://127.0.0.1:8766`) so Akron Code Desktop agents
//      can control the user's live Chrome/Brave/Edge tabs via `ext_browser`.

const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const orchRouter = require('./orch-router');
const freellm = require('./freellm');

const DEFAULT_PORT = 8766;
const ALIAS_ROLES = ['planner', 'coder', 'vision', 'fast', 'longctx'];
const OLLAMA_TTL_MS = 15000;

let state = {
  server: null,
  wss: null,
  port: DEFAULT_PORT,
  running: false,
  reclaimTimer: null,
  pingTimer: null,
  reloadAttemptedForVersion: '',
  getProvider: null,
  getOrchestrator: null,
  getExtraProviders: null,
  ollamaCache: { at: 0, models: [] },
  clients: new Set(),
  activeSocket: null,
  extensionVersion: null,
  lastTabs: [],
  pending: new Map(), // request_id -> { resolve, reject, timer }
};

function extensionDir() {
  try {
    const installer = require('./browser-ext-installer');
    const res = installer.syncStandaloneExtension();
    if (res && res.extensionDir && fs.existsSync(res.extensionDir)) return res.extensionDir;
  } catch (_) {}
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'akron-browser-bot') : null,
    path.join(__dirname, '..', 'resources', 'akron-browser-bot'),
  ].filter(Boolean);
  for (const d of candidates) {
    if (fs.existsSync(d)) return d;
  }
  return candidates[candidates.length - 1];
}

// Who may talk to the bridge: local programs (no Origin header: the agy plugin, the CLI, curl) and browser
// extensions. Any web page sends an Origin header, and a DNS-rebinding page sends a foreign Host; both are
// refused. Before, any website could open ws://127.0.0.1:8766 and take over the extension's tool calls, or
// POST /v1/chat/completions and spend the user's keys (CORS was `*`) (hunt, 12 Dec 2026).
const EXT_ORIGIN_RE = /^(chrome-extension|moz-extension|safari-web-extension):\/\//i;
function bridgeRequestAllowed(req) {
  const h = (req && req.headers) || {};
  const host = String(h.host || '').toLowerCase();
  if (host && !/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return false;
  const origin = String(h.origin || '');
  return !origin || EXT_ORIGIN_RE.test(origin);
}

// chrome-extension:// origins are pinned to the id(s) of the shipped Browser Bot (derived from its signing key).
// moz-/safari- ids are random per install, so those stay open. Tests can pass explicit ids.
let _shippedIds = null;
function shippedExtensionIds() {
  if (_shippedIds) return _shippedIds;
  const ids = new Set();
  try {
    const inst = require('./browser-ext-installer');
    const k = inst.loadOrCreateSigningKey();
    ids.add(inst.computeExtensionIdFromPublicKeyDer(k.spkiDer));
  } catch (_) {}
  // If the key could not be read the pin cannot be computed; do not cache an empty set.
  if (ids.size) _shippedIds = ids;
  return ids;
}
// true when the Origin header may open the socket.
function extensionOriginAllowed(origin, ids) {
  const o = String(origin || '');
  if (!o) return true;
  const m = /^chrome-extension:\/\/([a-z]{32})\/?$/i.exec(o);
  if (/^chrome-extension:\/\//i.test(o)) {
    if (!m) return false;
    const set = ids || shippedExtensionIds();
    // Hunt 42: no computable id (key unreadable) fails CLOSED. Failing open let every installed extension in.
    return !!(set && set.size) && set.has(m[1].toLowerCase());
  }
  return true;
}

// Hunt 42: the shipped Browser Bot only (a chrome-extension:// origin whose id is pinned). Used by the routes that
// drive the browser or fill passwords, where an unpinnable moz-/safari- origin or any other extension is refused.
function pinnedChromeExtensionOrigin(origin, ids) {
  const o = String(origin || '');
  return /^chrome-extension:\/\//i.test(o) && extensionOriginAllowed(o, ids);
}
// Hunt 42: the Origin a response may echo in Access-Control-Allow-Origin ('' = no CORS headers).
function corsOriginFor(origin, ids) {
  const o = String(origin || '');
  return EXT_ORIGIN_RE.test(o) && extensionOriginAllowed(o, ids) ? o : '';
}

// Hunt 42: per-install bridge secret. A WebSocket peer becomes the active Browser Bot only when it proves it holds
// this secret (`token` in ext_hello, `?token=` on the socket URL or an `x-akron-bridge-token` header), or, as the
// one compatibility path for the shipped extension that does not send it yet, when its Origin is the pinned
// chrome-extension id. Before, a local process that sent no Origin became the active socket, received the agent's
// browser tool calls and could answer them with forged page text. Stored 0600 in the app data folder.
const BRIDGE_SECRET_FILE = 'browser-bridge.key';
let _bridgeSecret = { file: '', value: '' };
function bridgeSecretFile() {
  return path.join(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'), BRIDGE_SECRET_FILE);
}
function bridgeSecret() {
  const file = bridgeSecretFile();
  if (_bridgeSecret.file === file && _bridgeSecret.value) return _bridgeSecret.value;
  let malformed = false;
  const readIt = () => {
    try {
      const s = fs.readFileSync(file, 'utf8').trim();
      if (/^[a-f0-9]{64}$/.test(s)) { try { fs.chmodSync(file, 0o600); } catch (_) {} return s; }
      malformed = s.length > 0; // empty may be another process mid-write: never removed
    } catch (_) {}
    return '';
  };
  let value = readIt();
  if (!value) {
    const fresh = crypto.randomBytes(32).toString('hex');
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      if (malformed) { try { fs.unlinkSync(file); } catch (_) {} }
      fs.writeFileSync(file, fresh + '\n', { mode: 0o600, flag: 'wx' });
      value = fresh;
    } catch (_) {
      // Another process wrote it first (keep theirs), or the folder is read-only (this process only).
      value = readIt() || fresh;
    }
  }
  _bridgeSecret = { file, value };
  return value;
}
function bridgeSecretMatches(token) {
  const t = String(token == null ? '' : token);
  const s = bridgeSecret();
  if (!t || !s || t.length !== s.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(t), Buffer.from(s)); } catch (_) { return false; }
}
function handshakeToken(req) {
  const h = (req && req.headers) || {};
  if (h['x-akron-bridge-token']) return String(h['x-akron-bridge-token']);
  const auth = String(h.authorization || '');
  if (/^Bearer\s+[a-f0-9]{64}$/i.test(auth)) return auth.replace(/^Bearer\s+/i, '');
  try { return new URL(String((req && req.url) || '/'), 'http://127.0.0.1').searchParams.get('token') || ''; } catch (_) { return ''; }
}

// Hunt 53, bug 1: mutual authentication of the Browser Bot socket. The extension never sends the secret itself: it
// sends a nonce in ext_hello, the desktop answers ext_hello_challenge with its own nonce and an HMAC proof that it
// holds the per-install secret, the extension checks that proof before it executes anything and answers ext_auth
// with the mirror proof; only then is the peer trusted. A process that merely binds 127.0.0.1:8766 cannot pass as
// the desktop, and a process that merely connects cannot pass as the extension (the Origin header was spoofable).
const AUTH_TIMEOUT_MS = 10000; // bug 6: an unauthenticated socket is closed after this
const MAX_BRIDGE_CLIENTS = 8; // bug 6: total sockets
const MAX_UNAUTH_CLIENTS = 4; // bug 6: sockets still in the handshake
const MAX_PAYLOAD_BYTES = 8 * 1024 * 1024; // bug 6
const DISCONNECTED_MESSAGE = 'the extension disconnected'; // bug 5
const NONCE_RE = /^[A-Za-z0-9_-]{16,128}$/;
function validNonce(n) { return typeof n === 'string' && NONCE_RE.test(n); }
function hmacHex(label, a, b) {
  return crypto.createHmac('sha256', Buffer.from(bridgeSecret(), 'hex')).update(`${label}\n${a}\n${b}`).digest('hex');
}
const serverProof = (clientNonce, serverNonce) => hmacHex('akron-bridge-server', clientNonce, serverNonce);
const clientProof = (serverNonce, clientNonce) => hmacHex('akron-bridge-client', serverNonce, clientNonce);
function proofMatches(given, expected) {
  const g = String(given == null ? '' : given);
  if (!g || g.length !== expected.length) return false;
  try { return crypto.timingSafeEqual(Buffer.from(g), Buffer.from(expected)); } catch (_) { return false; }
}
// `Authorization: Bearer <secret>` (or the x-akron-bridge-token header) on an HTTP route (bug 2).
function httpRequestAuthenticated(req) { return bridgeSecretMatches(handshakeToken(req)); }

// Bug 1: how the extension learns the secret. The desktop writes bridge-key.json (0600) into the extension folder(s)
// it maintains on disk; the extension reads it with chrome.runtime.getURL at start-up and keeps it in its storage.
// A copy installed another way (the .crx) takes the key once from its options page instead.
const BRIDGE_KEY_FILE = 'bridge-key.json';
function provisionBridgeKey(dirs) {
  const written = [];
  let list = Array.isArray(dirs) ? dirs : null;
  if (!list) {
    list = [];
    try {
      const installer = require('./browser-ext-installer');
      const res = installer.syncStandaloneExtension();
      if (res && res.extensionDir) list.push(res.extensionDir);
      if (res && Array.isArray(res.syncedExtraDirs)) list.push(...res.syncedExtraDirs);
    } catch (_) {}
  }
  const body = JSON.stringify({ version: 1, bridgeKey: bridgeSecret(), port: state.port || DEFAULT_PORT }) + '\n';
  for (const dir of new Set(list.filter(Boolean))) {
    try {
      if (!fs.existsSync(path.join(dir, 'manifest.json'))) continue; // only a folder that holds the extension
      const file = path.join(dir, BRIDGE_KEY_FILE);
      let cur = '';
      try { cur = fs.readFileSync(file, 'utf8'); } catch (_) {}
      if (cur !== body) fs.writeFileSync(file, body, { mode: 0o600 });
      try { fs.chmodSync(file, 0o600); } catch (_) {}
      written.push(file);
    } catch (_) {}
  }
  return written;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  const origin = corsOriginFor((res && res.__akronOrigin) || '');
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    ...(origin ? {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    } : {}),
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    // A client that stalls mid-body must not hold the request open forever.
    const timer = setTimeout(() => {
      reject(new Error('Request body timed out'));
      try { req.destroy(); } catch (_) {}
    }, 30000);
    if (timer.unref) timer.unref();
    req.on('data', (c) => {
      raw += c;
      if (raw.length > 25 * 1024 * 1024) {
        clearTimeout(timer);
        reject(new Error('Request body too large'));
        try { req.destroy(); } catch (_) {}
      }
    });
    req.on('end', () => {
      clearTimeout(timer);
      if (!raw.trim()) return resolve({});
      try { resolve(JSON.parse(raw)); } catch (e) { reject(new Error('Invalid JSON: ' + e.message)); }
    });
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

async function gatherOllamaModels() {
  if (Date.now() - state.ollamaCache.at < OLLAMA_TTL_MS) return state.ollamaCache.models;
  let models = [];
  try {
    const r = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1200) });
    if (r.ok) {
      const j = await r.json().catch(() => null);
      if (j && Array.isArray(j.models)) {
        models = j.models.map((m) => String((m && (m.model || m.name)) || '').trim()).filter(Boolean);
      }
    }
  } catch (_) {}
  state.ollamaCache = { at: Date.now(), models };
  return models;
}

function loadStoreAndSecret() {
  let settings = {};
  let secretstore = null;
  try {
    const store = require('./store');
    if (store && typeof store.getSettings === 'function') settings = store.getSettings() || {};
  } catch (_) {}
  try {
    secretstore = require('./secretstore');
  } catch (_) {}
  return { settings, secretstore };
}

function enrichRow(row) {
  if (!row || typeof row !== 'object') return row;
  if (!row.apiKey && /:(3001|31415)\b/.test(String(row.baseURL || ''))) {
    try {
      const cfg = freellm.loadConfig ? freellm.loadConfig() : null;
      if (cfg && cfg.token) return { ...row, apiKey: cfg.token };
    } catch (_) {}
  }
  if (!row.apiKey && !row.oauthProvider && !row.transport && row.baseURL && typeof orchRouter.resolvePaidProviderApiKey === 'function') {
    try {
      const { settings, secretstore } = loadStoreAndSecret();
      const resolvedKey = orchRouter.resolvePaidProviderApiKey(row, { settings, secretstore });
      if (resolvedKey) return { ...row, apiKey: resolvedKey };
    } catch (_) {}
  }
  return row;
}

async function gatherBackends() {
  const llm = require('./llm');
  const rawBase = state.getProvider ? await Promise.resolve(state.getProvider()).catch(() => null) : null;
  const orch = state.getOrchestrator ? await Promise.resolve(state.getOrchestrator()).catch(() => null) : null;
  const extras = state.getExtraProviders ? await Promise.resolve(state.getExtraProviders()).catch(() => []) : [];
  const ollamaModels = await gatherOllamaModels();

  const backends = [];
  const addBackend = (raw, extraCatalog = []) => {
    if (!raw || typeof raw !== 'object') return;
    const enriched = enrichRow(raw);
    const norm = llm.normalizeProvider(enriched);
    const catalogModels = [...new Set([
      norm.model,
      ...(Array.isArray(raw.catalogModels) ? raw.catalogModels : []),
      ...(Array.isArray(raw.models) ? raw.models : []),
      ...extraCatalog,
    ].map((x) => String(x || '').trim()).filter(Boolean))];
    norm.catalogModels = catalogModels;
    norm._isOllama = /11434/.test(String(norm.baseURL || ''));
    norm._isFreeLlm = /:(3001|31415)\b/.test(String(norm.baseURL || ''));
    backends.push(norm);
  };

  if (rawBase && (rawBase.model || rawBase.baseURL || rawBase.oauthProvider || rawBase.transport)) {
    addBackend(rawBase);
  }
  if (orch && Array.isArray(orch.providers)) {
    for (const p of orch.providers) {
      if (p && p.enabled !== false) addBackend(p);
    }
  }
  const poolsCfg = orch && orchRouter.poolsConfig(orch);
  if (poolsCfg && poolsCfg.roles) {
    for (const r of ALIAS_ROLES) {
      const scoped = orchRouter.orchestratorFor(orch, r, rawBase ? llm.normalizeProvider(enrichRow(rawBase)) : null);
      if (scoped && Array.isArray(scoped.providers)) {
        for (const p of scoped.providers) addBackend(p);
      }
    }
  }
  if (Array.isArray(extras)) {
    for (const ex of extras) addBackend(ex);
  }
  try {
    const { settings, secretstore } = loadStoreAndSecret();
    const savedPaid = Array.isArray(settings.orchPaidProviders) ? settings.orchPaidProviders : [];
    for (const p of savedPaid) {
      if (!p || !p.baseURL) continue;
      const baseURL = String(p.baseURL || '').trim();
      if (!baseURL || !/^https?:\/\//i.test(baseURL)) continue;
      const resolvedKey = typeof orchRouter.resolvePaidProviderApiKey === 'function'
        ? orchRouter.resolvePaidProviderApiKey({ orchProviderId: p.id, baseURL }, { settings, secretstore })
        : '';
      if (!p.custom && !resolvedKey) continue;
      const rawModels = Array.isArray(p.models) && p.models.length
        ? p.models
        : (p.model ? [{ id: p.model }] : []);
      const modelIds = rawModels.map((m) => String((m && (m.id || m.model)) || m || '').trim()).filter(Boolean);
      if (!modelIds.length) continue;
      const firstModelObj = rawModels[0] && typeof rawModels[0] === 'object' ? rawModels[0] : null;
      addBackend({
        id: p.id,
        name: p.name || p.id,
        baseURL,
        apiKey: resolvedKey,
        orchProviderId: p.id,
        model: modelIds[0],
        contextWindow: Number((firstModelObj && firstModelObj.contextWindow) || p.contextWindow) || 0,
        supportsTools: true,
      }, modelIds);
    }
  } catch (_) {}
  if (ollamaModels.length) {
    addBackend({
      id: 'ollama',
      name: 'Ollama (Local)',
      baseURL: 'http://127.0.0.1:11434/v1',
      model: ollamaModels[0],
      supportsTools: true,
    }, ollamaModels);
  }
  return { base: rawBase ? llm.normalizeProvider(enrichRow(rawBase)) : null, orch, backends };
}

function inferModelTransport(reqModel) {
  const id = String(reqModel || '').trim();
  if (!id) return [];
  if (/:/.test(id)) return ['ollama'];
  if (/^gemini-/i.test(id)) return ['google'];
  if (/^claude-.*-(low|medium|high|xhigh|minimal)$/i.test(id)) return ['google'];
  if (/^claude-/i.test(id)) return ['anthropic', 'google'];
  if (/^(gpt-5|gpt-6|gpt-reserve|codex|o[1-9]\b)/i.test(id)) return ['codex'];
  if (/^grok-/i.test(id)) return ['grok'];
  if (/^(qwen|deepseek|nemotron|mistral|devstral|gpt-oss|llama|glm|kimi|minimax)/i.test(id)) return ['freellm', 'ollama'];
  return ['freellm', 'ollama'];
}

function backendTransportKind(b) {
  if (!b) return '';
  if (b.transport === 'cli' || b.cliMode) {
    const rawKind = String(b.cliKind || String(b.oauthProvider || '').split(':')[0] || '').toLowerCase().trim();
    if (rawKind === 'claude' || rawKind === 'anthropic' || rawKind === 'claude-code') return 'anthropic';
    if (rawKind === 'chatgpt' || rawKind === 'codex' || rawKind === 'openai') return 'codex';
    if (rawKind === 'antigravity' || rawKind === 'google' || rawKind === 'gemini' || rawKind === 'agy') return 'google';
    if (rawKind === 'grok' || rawKind === 'xai') return 'grok';
  }
  if (b.transport) return String(b.transport);
  if (b._isOllama || /11434/.test(String(b.baseURL || ''))) return 'ollama';
  if (b._isFreeLlm || /:(3001|31415)\b/.test(String(b.baseURL || ''))) return 'freellm';
  return 'openai';
}

function withModel(backend, modelId) {
  const copy = { ...backend, model: modelId };
  return copy;
}

function normalizeOpenAIMessages(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const toolNameById = new Map();
  let seq = 0;
  return list.map((raw) => {
    if (!raw || typeof raw !== 'object') return raw;
    const m = { ...raw };
    if (m.role === 'assistant' && Array.isArray(m.tool_calls)) {
      m.tool_calls = m.tool_calls.map((tc) => {
        if (!tc || typeof tc !== 'object') return tc;
        const fn = tc.function || {};
        const name = String(fn.name || tc.name || 'tool');
        const id = String(tc.id || '').trim() || ('call_akron_' + (++seq));
        toolNameById.set(id, name);
        return {
          id,
          type: 'function',
          function: {
            name,
            arguments: typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {}),
          },
          ...(tc.thoughtSignature ? { thoughtSignature: tc.thoughtSignature } : {}),
        };
      });
    }
    if (m.role === 'tool') {
      const id = String(m.tool_call_id || m.toolCallId || '').trim();
      if (id) m.tool_call_id = id;
      if (!m.name && !m.tool_name && id && toolNameById.has(id)) {
        m.name = toolNameById.get(id);
      }
    }
    return m;
  });
}

async function gatherModels() {
  const { backends } = await gatherBackends();
  const ids = new Set(['akron-default']);
  for (const r of ALIAS_ROLES) ids.add('akron-' + r);
  for (const b of backends) {
    if (b.model) ids.add(String(b.model));
    for (const m of b.catalogModels || []) {
      if (m) ids.add(String(m));
    }
  }
  const now = Math.floor(Date.now() / 1000);
  return [...ids].map((id) => ({
    id,
    object: 'model',
    created: now,
    owned_by: id.startsWith('akron-') ? 'akron-desktop' : 'akron-pool',
  }));
}

// Rows the rate-limit tracker says are usable right now (not dead, not cooling).
function liveRows(rows) {
  let gate = null;
  try { gate = require('./provider-gate'); } catch (_) {}
  const ok = (r) => { try { return !gate || gate.usable(r); } catch (_) { return true; } };
  const live = rows.filter((r) => r && r.model && String(r.model).toLowerCase() !== 'auto' && ok(r));
  return live.length ? live : rows;
}

async function smartPick(base, backends, messages) {
  if (!Array.isArray(messages) || !messages.length) return null;
  const rows = liveRows([...(base && base.model ? [base] : []), ...backends]);
  if (!rows.length) return null;
  const taskRouter = require('./task-router');
  const sel = await taskRouter.classifyAndSelect({
    messages,
    // Only the bridge's own hydrated rows: no unsigned account rows are added.
    orchestrator: { enabled: true, providers: rows },
    oauthAccounts: null,
    gate: require('./provider-gate'),
    store: false, // heuristic tiering only: no extra dispatcher call per browser step
  });
  if (!sel || !sel.chosen || !sel.chosen.model) return null;
  // The owner's own selected model leads when it already fits the task's tier.
  const role = (sel.classification && sel.classification.role) || '';
  const baseLive = base && base.model && rows.includes(base);
  if (baseLive && role) {
    const tiers = taskRouter.buildAvailableRoster({ orchestrator: { providers: [base] }, store: false });
    if (Array.isArray(tiers[role]) && tiers[role].length) return [base, sel.chosen, ...(sel.failoverChain || []), ...rows];
  }
  return [sel.chosen, ...(sel.failoverChain || []), ...rows];
}

async function resolveCandidateList(requestedModel, messages) {
  const llm = require('./llm');
  const { base, orch, backends: allBackends } = await gatherBackends();
  const backends = liveRows(allBackends);
  const reqModel = String(requestedModel || '').trim();

  const dedupList = (items) => {
    const seen = new Set();
    const out = [];
    for (const row of items) {
      if (!row || !row.model) continue;
      const key = `${row.transport || ''}|${row.oauthProvider || row.baseURL || ''}|${row.model}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(llm.normalizeProvider(row));
    }
    return out;
  };

  if (reqModel.startsWith('akron-') && ALIAS_ROLES.includes(reqModel.slice(6))) {
    const role = reqModel.slice(6);
    const list = [];
    if (orch && orchRouter.poolsConfig(orch)) {
      const scoped = orchRouter.orchestratorFor(orch, role, base);
      if (scoped && Array.isArray(scoped.providers)) {
        for (const p of scoped.providers) list.push(enrichRow(p));
      }
    }
    if (base && base.model) list.push(base);
    for (const b of backends) list.push(b);
    return dedupList(list);
  }

  if (!reqModel || reqModel === 'akron-default') {
    // Same picker as Akron's Auto: pick by how hard the request is and skip
    // dead / rate-limited / signed-out rows, so a simple step never spends a big model.
    const smart = await smartPick(base, backends, messages).catch(() => null);
    if (smart && smart.length) return dedupList(smart);
    const list = [];
    if (base && base.model) list.push(base);
    const poolsActive = orch && orchRouter.poolsActive(orch, base);
    if (poolsActive) {
      const scoped = orchRouter.orchestratorFor(orch, 'coder', base);
      if (scoped && Array.isArray(scoped.providers)) {
        for (const p of scoped.providers) list.push(enrichRow(p));
      }
    }
    for (const b of backends) list.push(b);
    return dedupList(list);
  }

  // Explicit model ID requested: route strictly to owning/compatible backends first.
  const exact = [];
  const catalogHits = [];
  const inferredKinds = inferModelTransport(reqModel);
  const affinityHits = [];

  for (const b of backends) {
    if (b.model === reqModel) {
      exact.push(b);
      continue;
    }
    if (Array.isArray(b.catalogModels) && b.catalogModels.includes(reqModel)) {
      catalogHits.push(withModel(b, reqModel));
      continue;
    }
    const kind = backendTransportKind(b);
    if (inferredKinds.includes(kind)) {
      affinityHits.push(withModel(b, reqModel));
    }
  }

  // Only allow mutating a generic plain OpenAI-compatible gateway when neither exact/catalog/affinity matched.
  const genericFallback = [];
  if (!exact.length && !catalogHits.length && !affinityHits.length) {
    for (const b of backends) {
      if (backendTransportKind(b) === 'openai') genericFallback.push(withModel(b, reqModel));
    }
  }

  const hasCustomOpenAi = [...exact, ...catalogHits].some((b) => backendTransportKind(b) === 'openai');
  const ordered = hasCustomOpenAi
    ? [...exact, ...catalogHits]
    : [...exact, ...catalogHits, ...affinityHits, ...genericFallback];
  // Never append unrelated transports/models for an explicit non-alias request;
  // that caused wrong-provider 400s instead of testing the requested model cleanly.
  return dedupList(ordered);
}

async function handleChatCompletions(req, res) {
  let body;
  try { body = await readJsonBody(req); }
  catch (e) { return sendJson(res, 400, { error: { message: e.message } }); }

  const list = await resolveCandidateList(body.model, body.messages);
  if (!list.length) {
    return sendJson(res, 503, {
      error: {
        message: `Akron Code Desktop bridge is online (:8766), but no AI model or signed-in provider is configured for "${body.model || 'akron-default'}". Sign in or add a model in Akron Code → Settings → Models & Providers.`,
      },
    });
  }

  const llm = require('./llm');
  const normalizedMessages = normalizeOpenAIMessages(body.messages);
  // Owner, 2 Dec 21:59: the Browser Bot drives ITS OWN tab with its own tools; a CLI model
  // (Claude Code, Codex…) must answer as a plain model, not run as an agent with Akron's
  // built-in browser. Its tool calls go back to the extension (electron/ext-tool-emulation.js).
  const extTools = Array.isArray(body.tools) && body.tools.length ? body.tools : null;
  let emulate = false;
  try { emulate = Boolean(extTools && list[0] && require('./cli-runner').isCliProvider(list[0])); } catch (_) {}
  const emu = emulate ? require('./ext-tool-emulation') : null;
  const ac = new AbortController();
  // `req` emits 'close' once its body has been read (readJsonBody above), before this listener
  // existed, so a client that gave up never stopped its turn: on 3 Dec stuck Claude CLI processes
  // were still running 12 minutes later. The response closes when the connection does.
  res.on('close', () => { if (!res.writableEnded) ac.abort(); });

  const wantStream = body.stream === true;
  const id = 'chatcmpl-akron-' + Date.now().toString(36);
  const created = Math.floor(Date.now() / 1000);
  const streamModel = String(body.model || (list[0] && list[0].model) || 'akron-default');
  let sseStarted = false;

  const ensureSse = () => {
    if (sseStarted || res.writableEnded) return;
    sseStarted = true;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    });
  };

  try {
    let idx = 0;
    const out = await llm.chatWithFailover({
      list,
      getIndex: () => idx,
      setIndex: (i) => { idx = i; },
      messages: emulate ? emu.toTextTranscript(normalizedMessages, extTools) : normalizedMessages,
      tools: emulate ? undefined : (extTools || undefined),
      maxTokens: body.max_tokens || body.maxTokens,
      signal: ac.signal,
      // A one-step answer for the extension: a CLI quiet for 25 s is stuck (it was 4 minutes), and
      // the turn fails over to the next model instead of leaving the Browser Bot spinning.
      ...(emulate ? { timeoutMs: 120000, cliIdleMs: 25000, cliFirstEventMs: 30000 } : {}),
      onDelta: (delta) => {
        if (emulate) return; // the reply may hold tool blocks: sent once, cleaned, below
        if (!wantStream || !delta || res.writableEnded) return;
        ensureSse();
        const chunk = {
          id,
          object: 'chat.completion.chunk',
          created,
          model: streamModel,
          choices: [{ index: 0, delta: { content: delta }, finish_reason: null }],
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      },
      emit: () => {},
    });

    const servedModel = (out && out.servedBy) || streamModel;
    let emuText = null;
    let emuCalls = null;
    if (emulate) {
      const r = emu.fromTextReply(out && out.content, extTools);
      emuText = r.content;
      emuCalls = r.toolCalls.length ? r.toolCalls : null;
    }
    const tcs = emulate ? emuCalls : ((out && Array.isArray(out.tool_calls) && out.tool_calls.length) ? out.tool_calls : null);
    // A CLI's own finish reason is "stop"; with tool calls handed back the extension must see "tool_calls".
    const finish = emulate ? (tcs ? 'tool_calls' : 'stop') : ((out && out.finish_reason) || (tcs ? 'tool_calls' : 'stop'));

    if (wantStream) {
      ensureSse();
      if (emulate && emuText) {
        res.write(`data: ${JSON.stringify({ id, object: 'chat.completion.chunk', created, model: servedModel, choices: [{ index: 0, delta: { content: emuText }, finish_reason: null }] })}\n\n`);
      }
      if (tcs) {
        const tcChunk = {
          id,
          object: 'chat.completion.chunk',
          created,
          model: servedModel,
          choices: [{ index: 0, delta: { tool_calls: tcs.map((tc, i) => ({ ...tc, index: tc.index != null ? tc.index : i })) }, finish_reason: null }],
        };
        res.write(`data: ${JSON.stringify(tcChunk)}\n\n`);
      }
      const endChunk = {
        id,
        object: 'chat.completion.chunk',
        created,
        model: servedModel,
        choices: [{ index: 0, delta: {}, finish_reason: finish }],
        ...(out && out.usage ? { usage: out.usage } : {}),
      };
      res.write(`data: ${JSON.stringify(endChunk)}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }

    const msg = {
      role: 'assistant',
      content: emulate ? (emuText || '') : ((out && out.content) || ''),
      ...(tcs ? { tool_calls: tcs } : {}),
    };
    sendJson(res, 200, {
      id,
      object: 'chat.completion',
      created,
      model: servedModel,
      choices: [{ index: 0, message: msg, finish_reason: finish }],
      ...(out && out.usage ? { usage: out.usage } : {}),
    });
  } catch (e) {
    if (ac.signal.aborted) return;
    const friendlyMsg = llm.humanizeLLMError ? llm.humanizeLLMError(e) : String((e && e.message) || e);
    if (sseStarted && !res.writableEnded) {
      res.write(`data: ${JSON.stringify({ error: { message: friendlyMsg } })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    sendJson(res, Number(e && e.status) || 502, { error: { message: friendlyMsg } });
  }
}

// No extension connected: open Akron's own browser profile with the Browser
// Bot preloaded (Chrome / Brave / Edge, whichever is installed) and wait for
// it to dial in, instead of failing with "Load unpacked". One launch at a time.
let _autoLaunch = null;
function ensureExtensionConnected(waitMs = 20000) {
  const live = () => state.activeSocket && state.activeSocket.readyState === 1;
  if (live()) return Promise.resolve(true);
  if (process.env.AKRON_NO_DIALOG === '1' || process.env.NODE_TEST_CONTEXT) return Promise.resolve(false);
  if (!_autoLaunch) {
    _autoLaunch = (async () => {
      try {
        const r = require('./browser-ext-installer').launchBrowserWithExtension({});
        if (!r || !r.launched) return false;
      } catch (_) { return false; }
      const t0 = Date.now();
      while (Date.now() - t0 < waitMs) {
        if (live()) return true;
        await new Promise((res) => setTimeout(res, 400));
      }
      return live();
    })().finally(() => { setTimeout(() => { _autoLaunch = null; }, 0); });
  }
  return _autoLaunch;
}

async function sendExtensionRequest(payload, timeoutMs = 20000) {
  if (!(state.activeSocket && state.activeSocket.readyState === 1)) await ensureExtensionConnected();
  const sock = state.activeSocket;
  if (!sock || sock.readyState !== 1) {
    throw new Error('Akron Browser Bot is not connected. Akron tried to open its browser profile with the extension; if no browser window appeared, install Chrome, Brave or Edge, or load resources/akron-browser-bot via chrome://extensions → Developer mode → Load unpacked.');
  }
  const reqId = 'ext_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      state.pending.delete(reqId);
      reject(new Error('Timed out waiting for Akron Browser Bot extension response'));
    }, timeoutMs);
    if (timer.unref) timer.unref();
    state.pending.set(reqId, { resolve, reject, timer, sock });
    try {
      sock.send(JSON.stringify({ ...payload, request_id: reqId }));
    } catch (e) {
      clearTimeout(timer);
      state.pending.delete(reqId);
      reject(e);
    }
  });
}

// One implementation, shared with the installer that writes the bundle.
function compareSemver(a, b) { return require('./browser-ext-installer').compareSemver(a, b); }

function getBundledExtensionVersion() {
  try {
    const installer = require('./browser-ext-installer');
    const src = installer.getBundledSourceExtensionDir();
    if (src && fs.existsSync(path.join(src, 'manifest.json'))) {
      const m = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
      if (m && m.version) return String(m.version);
    }
  } catch (_) {}
  return '';
}

function maybeSyncAndHotReloadExtension(connectedVersion, ws) {
  try {
    const bundledVer = getBundledExtensionVersion();
    const curVer = String(connectedVersion || '').trim();
    if (!bundledVer || !curVer || compareSemver(curVer, bundledVer) >= 0) return;
    if (state.reloadAttemptedForVersion === `${curVer}->${bundledVer}`) return;
    state.reloadAttemptedForVersion = `${curVer}->${bundledVer}`;
    let synced = null;
    try { synced = require('./browser-ext-installer').syncStandaloneExtension({ force: true }); } catch (_) {}
    // Every folder just rewritten (the standalone one and any legacy folder the browser may load from) gets the key.
    try { provisionBridgeKey(synced && synced.extensionDir ? [synced.extensionDir, ...(synced.syncedExtraDirs || [])] : undefined); } catch (_) {}
    if (ws && ws.readyState === 1 && compareSemver(curVer, '1.6.13') >= 0) {
      try { ws.send(JSON.stringify({ type: 'ext_reload', request_id: 'reload_' + Date.now() })); } catch (_) {}
    }
  } catch (_) {}
}

function socketHealthy(ws) {
  return !!ws && ws.readyState === 1 && ws.__akronAlive !== false;
}

function unauthenticatedCount() {
  let n = 0;
  for (const c of state.clients) if (c && !c.__akronTrusted) n++;
  return n;
}
// Rejects every command still waiting on this socket (bug 5: before, a close left them hanging for 35 s).
function failPendingFor(sock, message) {
  for (const [id, p] of [...state.pending]) {
    if (sock && p.sock && p.sock !== sock) continue;
    state.pending.delete(id);
    clearTimeout(p.timer);
    try { p.reject(new Error(message)); } catch (_) {}
  }
}
function clearAuthTimer(ws) {
  if (ws.__akronAuthTimer) { clearTimeout(ws.__akronAuthTimer); ws.__akronAuthTimer = null; }
}
// The peer proved it holds the secret: it may become the active Browser Bot (same rules as before for two peers).
function promoteTrusted(ws, hello) {
  ws.__akronTrusted = true;
  clearAuthTimer(ws);
  const cur = state.activeSocket;
  if (cur !== ws) {
    if (socketHealthy(cur) && cur.__akronOrigin !== ws.__akronOrigin) {
      try { console.warn('[extbridge] keeping the active extension; ignoring hello from origin ' + (ws.__akronOrigin || '(none)')); } catch (_) {}
      try { ws.send(JSON.stringify({ type: 'ext_hello_ack', ok: true, active: false })); } catch (_) {}
      return;
    }
    state.activeSocket = ws;
  }
  const h = hello || {};
  state.extensionVersion = h.version || state.extensionVersion || '1.6.7';
  try { ws.send(JSON.stringify({ type: 'ext_hello_ack', ok: true, active: true })); } catch (_) {}
  maybeSyncAndHotReloadExtension(state.extensionVersion, ws);
}

function attachSocket(ws, req) {
  const origin = String((req && req.headers && req.headers.origin) || '');
  if (!extensionOriginAllowed(origin)) {
    try { console.warn('[extbridge] refused extension origin ' + origin); } catch (_) {}
    try { ws.close(1008, 'unknown extension'); } catch (_) {}
    return;
  }
  ws.__akronOrigin = origin;
  // Hunt 53, bug 1: trusted = proved the per-install secret (a token from a local client, or the challenge below).
  // The Origin header no longer counts: any local process can send a forged one.
  ws.__akronTrusted = bridgeSecretMatches(handshakeToken(req));
  // Bug 6: caps. More sockets than this is never the Browser Bot (one per browser profile, plus local tools).
  if (state.clients.size >= MAX_BRIDGE_CLIENTS || (!ws.__akronTrusted && unauthenticatedCount() >= MAX_UNAUTH_CLIENTS)) {
    try { console.warn('[extbridge] refused a bridge peer: too many clients'); } catch (_) {}
    try { ws.close(1013, 'too many bridge clients'); } catch (_) {}
    return;
  }
  state.clients.add(ws);
  if (!ws.__akronTrusted) {
    ws.__akronAuthTimer = setTimeout(() => {
      ws.__akronAuthTimer = null;
      if (ws.__akronTrusted) return;
      try { console.warn('[extbridge] closed a bridge peer that did not authenticate in time (origin ' + (ws.__akronOrigin || '(none)') + ')'); } catch (_) {}
      try { ws.close(1008, 'authentication timed out'); } catch (_) {}
    }, state.authTimeoutMs || AUTH_TIMEOUT_MS);
    if (ws.__akronAuthTimer.unref) ws.__akronAuthTimer.unref();
  }
  // A trusted sole client is usable at once; any other becomes active only after a valid ext_hello (below).
  if (ws.__akronTrusted && (!state.activeSocket || state.activeSocket.readyState !== 1)) state.activeSocket = ws;
  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(String(raw || '')); } catch { return; }
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ping') {
      try { ws.send(JSON.stringify({ type: 'pong' })); } catch (_) {}
      return;
    }
    if (msg.type === 'pong') {
      return;
    }
    if (msg.type === 'ext_hello') {
      if (ws.__akronTrusted || bridgeSecretMatches(msg.token)) { promoteTrusted(ws, msg); return; }
      if (validNonce(msg.nonce)) {
        // Challenge: the desktop proves itself first; the extension answers with ext_auth.
        const serverNonce = crypto.randomBytes(24).toString('base64url');
        ws.__akronChallenge = { clientNonce: msg.nonce, serverNonce, hello: msg };
        try { ws.send(JSON.stringify({ type: 'ext_hello_challenge', nonce: serverNonce, proof: serverProof(msg.nonce, serverNonce) })); } catch (_) {}
        return;
      }
      try { console.warn('[extbridge] refused a bridge peer without the bridge secret (origin ' + (ws.__akronOrigin || '(none)') + ')'); } catch (_) {}
      // An older shipped Browser Bot (no nonce, no token) is asked to reload: the folder on disk already holds the
      // version that authenticates, so one reload brings it back in without the user clicking anything.
      if (msg.version) { try { maybeSyncAndHotReloadExtension(msg.version, ws); } catch (_) {} }
      try { ws.close(1008, 'bridge secret required'); } catch (_) {}
      return;
    }
    if (msg.type === 'ext_auth') {
      if (ws.__akronTrusted) return;
      const ch = ws.__akronChallenge;
      ws.__akronChallenge = null;
      if (ch && proofMatches(msg.proof, clientProof(ch.serverNonce, ch.clientNonce))) { promoteTrusted(ws, ch.hello); return; }
      try { console.warn('[extbridge] refused a bridge peer with a wrong proof (origin ' + (ws.__akronOrigin || '(none)') + ')'); } catch (_) {}
      try { ws.close(1008, 'bridge secret required'); } catch (_) {}
      return;
    }
    if (msg.request_id && state.pending.has(msg.request_id)) {
      // Only the socket the request was sent to may answer it (requests go to the active, authenticated socket).
      const p = state.pending.get(msg.request_id);
      if (p.sock && p.sock !== ws) return;
      state.pending.delete(msg.request_id);
      clearTimeout(p.timer);
      if (msg.type === 'error' || msg.ok === false) {
        p.reject(new Error(msg.error || msg.message || 'Extension error'));
      } else {
        p.resolve(msg);
      }
      if (!(msg.type === 'ext_status_result' && msg.version && ws.__akronTrusted)) return;
    }
    // Hunt 53: nothing else is read from a peer that has not authenticated.
    if (!ws.__akronTrusted) return;
    if (msg.type === 'ext_status_result' && msg.version) {
      state.extensionVersion = msg.version;
      maybeSyncAndHotReloadExtension(msg.version, ws);
    }
  });
  ws.on('close', () => {
    clearAuthTimer(ws);
    state.clients.delete(ws);
    failPendingFor(ws, DISCONNECTED_MESSAGE); // bug 5: settle at once, not after the 35 s timeout
    if (state.activeSocket === ws) {
      state.activeSocket = [...state.clients].filter((c) => c && c.__akronTrusted).pop() || null;
      if (!state.activeSocket) state.lastTabs = [];
    }
  });
  ws.on('error', () => {});
}

async function peerFetchJson(endpoint, opts = {}) {
  const port = state.port || DEFAULT_PORT;
  const timeoutMs = Number(opts.timeoutMs) || 8000;
  // The peer (a standalone bridge daemon of the same install) shares the per-install secret (hunt 53, bug 2).
  const res = await fetch(`http://127.0.0.1:${port}${endpoint}`, {
    method: opts.method || 'GET',
    headers: { Authorization: 'Bearer ' + bridgeSecret(), ...(opts.body ? { 'Content-Type': 'application/json' } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new Error((data && data.error) || `Bridge peer HTTP ${res.status}`);
  }
  return data;
}

async function ensureConnectedOrShared() {
  if (state.activeSocket && state.activeSocket.readyState === 1) return 'direct';
  if (state.shared) {
    // Try reclaiming once if the peer is a yieldable standalone MCP daemon.
    try {
      const h = await peerFetchJson('/v1/health', { timeoutMs: 1200 });
      if (h && (h.mode === 'mcp-standalone' || h.yieldable === true)) {
        await fetch(`http://127.0.0.1:${state.port || DEFAULT_PORT}/v1/ext/yield`, { method: 'POST', signal: AbortSignal.timeout(1200) }).catch(() => {});
        await new Promise((r) => setTimeout(r, 220));
        await start({ port: state.port || DEFAULT_PORT }).catch(() => {});
        if (state.activeSocket && state.activeSocket.readyState === 1) return 'direct';
      }
    } catch (_) {}
    return 'shared';
  }
  // If THIS process owns the HTTP+WS server on state.port, never probe localhost as a peer
  // (self-probing our own /v1/health used to misclassify a momentary MV3 wake gap as 'shared').
  if (state.running && state.server) {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (state.activeSocket && state.activeSocket.readyState === 1) return 'direct';
      await new Promise((r) => setTimeout(r, 100));
    }
    return 'none';
  }
  try {
    const h = await peerFetchJson('/v1/health', { timeoutMs: 1000 });
    if (h && h.ok) return 'shared';
  } catch (_) {}
  return 'none';
}

async function listTabs() {
  const mode = await ensureConnectedOrShared();
  if (mode === 'direct') {
    const res = await sendExtensionRequest({ type: 'ext_status' }, 6000);
    if (Array.isArray(res.tabs)) state.lastTabs = res.tabs;
    if (res.version) state.extensionVersion = res.version;
    return state.lastTabs;
  }
  if (mode === 'shared') {
    try {
      const peer = await peerFetchJson('/v1/ext/tabs', { timeoutMs: 6000 });
      if (Array.isArray(peer && peer.tabs)) state.lastTabs = peer.tabs;
      if (peer && peer.extensionVersion) state.extensionVersion = peer.extensionVersion;
      return state.lastTabs;
    } catch (_) {}
  }
  return [];
}

async function callTool(tool, args = {}, tabId) {
  if (tool === 'list_tabs') {
    let tabs = await listTabs();
    const activeOnly = Boolean(args && args.activeOnly);
    const currentWindowOnly = Boolean(args && args.currentWindowOnly);
    if (activeOnly) {
      tabs = tabs.filter((t) => t && t.active);
    } else if (currentWindowOnly) {
      const refTab = (Number.isInteger(tabId) && tabs.find((t) => t && t.id === tabId))
        || tabs.find((t) => t && t.active)
        || tabs[0];
      if (refTab && refTab.windowId != null) {
        tabs = tabs.filter((t) => t && t.windowId === refTab.windowId);
      }
    }
    return {
      text: tabs.map((t) => `[${t.id}]${t.windowId != null ? `(w:${t.windowId})` : ''}${t.active ? ' *' : ''} ${t.title} — ${t.url}`).join('\n') || '(no open tabs)',
      tabs,
    };
  }
  let result;
  try {
    const mode = await ensureConnectedOrShared();
    if (mode === 'shared') {
      const body = { action: tool, args: args && typeof args === 'object' ? args : {} };
      if (Number.isInteger(tabId)) body.tabId = tabId;
      const peer = await peerFetchJson('/v1/ext/tool', { method: 'POST', body, timeoutMs: 36000 });
      result = peer && peer.result !== undefined ? peer.result : peer;
    } else {
      const payload = { type: 'ext_tool', tool, args };
      if (Number.isInteger(tabId)) payload.tabId = tabId;
      const res = await sendExtensionRequest(payload, 35000);
      result = res.result;
    }
    return result;
  } catch (err) {
    const msg = String((err && err.message) || err);
    if (/Unknown tool:\s*sidepanel_status/i.test(msg)) {
      return {
        ok: true,
        bridgeConnected: true,
        extensionVersion: state.extensionVersion || 'legacy',
        openPanels: 0,
        sessions: [],
        note: `Loaded browser extension (${state.extensionVersion || 'legacy'}) does not expose sidepanel_status in memory yet. Extension files on disk were synced — click Reload once on Akron Browser Bot in chrome://extensions or brave://extensions.`,
      };
    }
    if (/Unknown tool:\s*(close_tab|tabs_close)/i.test(msg)) {
      throw new Error(`Browser extension v${state.extensionVersion || 'legacy'} loaded in browser memory does not support ${tool} yet. Extension files were upgraded on disk (${extensionDir()}); click Reload once on Akron Browser Bot in brave://extensions / chrome://extensions and retry.`);
    }
    throw err;
  }
}

/** Plans v2: the Browser Bot is part of Pro and Lifetime. On Free the bridge does not listen, so an
 *  extension loaded by hand cannot reach the app's models or tabs either. */
function browserBotLocked() {
  try { return !require('./entitlements').entitled('browser_bot'); } catch (_) { return false; }
}

async function status() {
  if (browserBotLocked()) {
    let browserMeta = {};
    try { browserMeta = require('./browser-ext-installer').detectBrowsers() || {}; } catch (_) {}
    return {
      running: false, shared: false, locked: true, port: state.port,
      bridgeUrl: '', proxyUrl: '', extensionConnected: false, connectedClients: 0,
      extensionVersion: null, extensionDir: '', extensionId: '', crxPath: '',
      defaultBrowser: browserMeta.defaultBrowser || null,
      preferredChromiumBrowser: browserMeta.preferredChromiumBrowser || null,
      installedBrowsers: browserMeta.installedBrowsers || [], tabs: [],
    };
  }
  let tabs = state.lastTabs;
  let connected = !!(state.activeSocket && state.activeSocket.readyState === 1);
  if (connected) {
    try { tabs = await listTabs(); } catch (_) {}
  } else if (state.shared) {
    try {
      const peer = await peerFetchJson('/v1/ext/tabs', { timeoutMs: 3000 });
      if (peer) {
        connected = Boolean(peer.extensionConnected);
        if (Array.isArray(peer.tabs)) { tabs = peer.tabs; state.lastTabs = peer.tabs; }
        if (peer.extensionVersion) state.extensionVersion = peer.extensionVersion;
      }
    } catch (_) {}
  }
  let extMeta = {};
  let browserMeta = {};
  try {
    const installer = require('./browser-ext-installer');
    extMeta = installer.syncStandaloneExtension() || {};
    browserMeta = installer.detectBrowsers() || {};
  } catch (_) {}
  return {
    running: state.running || Boolean(state.shared),
    shared: Boolean(state.shared),
    port: state.port,
    bridgeUrl: `ws://127.0.0.1:${state.port}`,
    proxyUrl: `http://127.0.0.1:${state.port}/v1`,
    extensionConnected: connected,
    connectedClients: state.clients.size,
    extensionVersion: state.extensionVersion || extMeta.version || null,
    extensionDir: extMeta.extensionDir || extensionDir(),
    extensionId: extMeta.extensionId || '',
    crxPath: extMeta.crxPath || '',
    defaultBrowser: browserMeta.defaultBrowser || null,
    preferredChromiumBrowser: browserMeta.preferredChromiumBrowser || null,
    installedBrowsers: browserMeta.installedBrowsers || [],
    tabs: Array.isArray(tabs) ? tabs : [],
  };
}

function start(opts = {}) {
  // Keep the model hooks even on Free, so an upgrade later can open the bridge without a restart.
  if (opts.getProvider) state.getProvider = opts.getProvider;
  if (opts.getOrchestrator) state.getOrchestrator = opts.getOrchestrator;
  if (opts.getExtraProviders) state.getExtraProviders = opts.getExtraProviders;
  if (browserBotLocked()) {
    let error = 'The Akron Browser Bot is part of Pro and Lifetime.';
    try { error = require('./entitlements').upgradeMessage('browser_bot'); } catch (_) {}
    return Promise.resolve({ ok: false, locked: true, error });
  }
  if (state.server && state.running) {
    if (opts.getProvider) state.getProvider = opts.getProvider;
    if (opts.getOrchestrator) state.getOrchestrator = opts.getOrchestrator;
    if (opts.getExtraProviders) state.getExtraProviders = opts.getExtraProviders;
    return Promise.resolve({ ok: true, port: state.port });
  }
  state.getProvider = opts.getProvider || state.getProvider;
  state.getOrchestrator = opts.getOrchestrator || state.getOrchestrator;
  state.getExtraProviders = opts.getExtraProviders || state.getExtraProviders;
  const yieldable = Boolean(opts.yieldable);
  const onYield = typeof opts.onYield === 'function' ? opts.onYield : null;
  const listenPort = opts.port !== undefined ? Number(opts.port) : (Number(process.env.AKRON_BRIDGE_PORT) || DEFAULT_PORT);

  return new Promise((resolve) => {
    const server = http.createServer(async (req, res) => {
      const reqOrigin = String((req.headers && req.headers.origin) || '');
      res.__akronOrigin = reqOrigin;
      if (!bridgeRequestAllowed(req)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, error: 'Web pages cannot use the local bridge.' }));
      }
      // Hunt 42: a chrome-extension origin must be the pinned Browser Bot on every route (the socket already checked
      // this; the HTTP routes and the CORS echo did not, so any installed extension could use them).
      if (!extensionOriginAllowed(reqOrigin)) {
        res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
        return res.end(JSON.stringify({ ok: false, error: 'Unknown browser extension.' }));
      }
      if (req.method === 'OPTIONS') {
        const cors = corsOriginFor(reqOrigin);
        res.writeHead(204, cors ? {
          'Access-Control-Allow-Origin': cors,
          Vary: 'Origin',
          'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        } : {});
        return res.end();
      }
      const pathname = (req.url || '/').split('?')[0];
      if (req.method === 'GET' && (pathname === '/v1/health' || pathname === '/health')) {
        return sendJson(res, 200, {
          ok: true,
          mode: yieldable ? 'bridge-daemon' : 'desktop-primary',
          yieldable,
          port: state.port,
          extensionConnected: !!(state.activeSocket && state.activeSocket.readyState === 1),
          connectedClients: state.clients.size,
        });
      }
      if (req.method === 'POST' && (pathname === '/v1/ext/yield' || pathname === '/ext/yield') && yieldable) {
        const ra = String((req.socket && req.socket.remoteAddress) || '');
        const isLoop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
        if (!isLoop) return sendJson(res, 403, { ok: false, error: 'Loopback local control only' });
        sendJson(res, 200, { ok: true, yielded: true, port: state.port });
        setTimeout(() => { stop().then(() => { if (onYield) onYield(); }).catch(() => {}); }, 20);
        return;
      }
      if (pathname === '/v1/ext/tabs' || pathname === '/ext/tabs' || pathname === '/v1/ext/tool' || pathname === '/ext/tool') {
        const ra = String((req.socket && req.socket.remoteAddress) || '');
        const isLoop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
        const origin = String((req.headers && req.headers.origin) || '');
        const badOrigin = origin && !pinnedChromeExtensionOrigin(origin); // hunt 42: only the pinned Browser Bot
        if (!isLoop || badOrigin) {
          return sendJson(res, 403, { ok: false, error: 'Loopback local control only' });
        }
        // Hunt 53, bug 2: loopback alone let any local process drive the browser and skip the tool guards. The caller
        // must hold the per-install secret (Authorization: Bearer <secret>, see bridgeSecretFile()).
        if (!httpRequestAuthenticated(req)) {
          return sendJson(res, 401, { ok: false, error: 'Bridge secret required: send Authorization: Bearer <the contents of browser-bridge.key in the Akron data folder>.' });
        }
        if (req.method === 'GET' && (pathname === '/v1/ext/tabs' || pathname === '/ext/tabs')) {
          try {
            const st = await status();
            return sendJson(res, 200, { ok: true, ...st });
          } catch (e) {
            return sendJson(res, 500, { ok: false, error: e.message });
          }
        }
        if (req.method === 'POST' && (pathname === '/v1/ext/tool' || pathname === '/ext/tool')) {
          try {
            const body = await readJsonBody(req);
            const action = String((body && (body.action || body.tool)) || '').trim();
            if (!action) return sendJson(res, 400, { ok: false, error: 'Missing action/tool' });
            const rawArgs = (body && body.args && typeof body.args === 'object') ? body.args : {};
            const { action: _a, tool: _t, args: _ar, tabId: rawTabId, ...rest } = body || {};
            const mergedArgs = { ...rawArgs, ...rest };
            const tabId = Number.isInteger(rawTabId) ? rawTabId : undefined;
            // Hunt 53, bug 2: the same guards as the ext_browser tool (checkout gate, vault scripts, URL leaks).
            // Nobody can answer an approval card here, so a guarded action is refused (fail closed).
            const bx = require('./tools/browser-executors');
            const guardCtx = { interactive: false };
            if (action === 'browser_batch' && Array.isArray(mergedArgs.actions)) {
              const br = await bx.runExtBatch(mergedArgs, tabId, guardCtx, { callTool });
              if (br.blocked) return sendJson(res, 403, { ok: false, error: br.blocked, result: br.results });
              return sendJson(res, 200, { ok: true, result: br.results });
            }
            const blocked = await bx.extBrowserPreflight(action, mergedArgs, tabId, guardCtx, { callTool });
            if (blocked) return sendJson(res, 403, { ok: false, error: blocked });
            const result = await callTool(action, mergedArgs, tabId);
            return sendJson(res, 200, { ok: true, result });
          } catch (e) {
            return sendJson(res, 502, { ok: false, error: e.message });
          }
        }
      }
      if (pathname === '/v1/vault/autofill' && req.method === 'POST') {
        const ra = String((req.socket && req.socket.remoteAddress) || '');
        const isLoop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
        const origin = String((req.headers && req.headers.origin) || '');
        // A localhost web page may not autofill passwords, nor may any extension but the pinned Browser Bot (hunt 42).
        const badOrigin = origin && !pinnedChromeExtensionOrigin(origin);
        if (!isLoop || badOrigin) {
          return sendJson(res, 403, { ok: false, error: 'Loopback local control only' });
        }
        try {
          const body = await readJsonBody(req);
          const v2 = require('./browser-bot-v2');
          // pageUrl in the body is ignored: the origin comes from the tab actually being filled.
          const result = await v2.vaultAutofillViaTool({
            callTool,
            tabId: Number.isInteger(body.tabId) ? body.tabId : undefined,
            expectedOrigin: body.expectedOrigin || body.origin || undefined,
            selectors: body.selectors || {},
          });
          return sendJson(res, result.blocked ? 403 : (result.ok ? 200 : 404), result);
        } catch (e) {
          return sendJson(res, 500, { ok: false, error: e.message });
        }
      }
      if (pathname === '/v1/browser/skills' && req.method === 'GET') {
        const ra = String((req.socket && req.socket.remoteAddress) || '');
        const isLoop = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1';
        if (!isLoop) return sendJson(res, 403, { ok: false, error: 'Loopback only' });
        const skills = require('./browser-skills').listSkills();
        return sendJson(res, 200, { ok: true, skills });
      }
      if (pathname === '/v1/models' || pathname === '/models') {
        const data = await gatherModels();
        return sendJson(res, 200, { object: 'list', data });
      }
      if (req.method === 'POST' && (pathname === '/v1/chat/completions' || pathname === '/chat/completions')) {
        return handleChatCompletions(req, res);
      }
      return sendJson(res, 404, { error: { message: 'Not found: ' + pathname } });
    });

    const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_PAYLOAD_BYTES }); // hunt 53, bug 6
    wss.on('connection', attachSocket);
    server.on('upgrade', (req, socket, head) => {
      if (!bridgeRequestAllowed(req)) { try { socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); } catch (_) {} try { socket.destroy(); } catch (_) {} return; }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });

    const listenAsync = () => new Promise((resListen, rejListen) => {
      const onErr = (e) => {
        server.removeListener('listening', onOk);
        rejListen(e);
      };
      const onOk = () => {
        server.removeListener('error', onErr);
        const addr = server.address();
        state.server = server;
        state.wss = wss;
        state.port = (addr && addr.port) || listenPort;
        state.running = true;
        state.shared = false;
        if (!state.pingTimer) {
          state.pingTimer = setInterval(() => {
            for (const ws of state.clients) {
              if (ws && ws.readyState === 1) {
                try { ws.send(JSON.stringify({ type: 'ping' })); } catch (_) {}
              }
            }
          }, 20000);
          if (state.pingTimer.unref) state.pingTimer.unref();
        }
        // Hunt 53, bug 1: the extension folder on disk gets the key the socket handshake needs (off the listen path).
        const prov = setTimeout(() => { try { provisionBridgeKey(); } catch (_) {} }, 10);
        if (prov.unref) prov.unref();
        resListen(state.port);
      };
      server.once('error', onErr);
      server.once('listening', onOk);
      try {
        server.listen(listenPort, '127.0.0.1');
      } catch (e) {
        server.removeListener('error', onErr);
        server.removeListener('listening', onOk);
        rejListen(e);
      }
    });

    const bindWithRetries = async (attempts = 6) => {
      for (let i = 0; i < attempts; i++) {
        try {
          const p = await listenAsync();
          return { ok: true, port: p };
        } catch (err) {
          if (!err || err.code !== 'EADDRINUSE' || i === attempts - 1) {
            return { ok: false, error: err };
          }
          await new Promise((rWait) => setTimeout(rWait, 180));
        }
      }
      return { ok: false, error: new Error('EADDRINUSE') };
    };

    const scheduleReclaim = () => {
      if (state.reclaimTimer) return;
      state.reclaimTimer = setInterval(async () => {
        if (!state.shared || state.server) {
          clearInterval(state.reclaimTimer);
          state.reclaimTimer = null;
          return;
        }
        try {
          const r = await fetch(`http://127.0.0.1:${listenPort}/v1/health`, { signal: AbortSignal.timeout(1000) });
          if (r && r.ok) {
            const h = await r.json().catch(() => ({}));
            if (h && (h.mode === 'mcp-standalone' || h.yieldable === true)) {
              await fetch(`http://127.0.0.1:${listenPort}/v1/ext/yield`, { method: 'POST', signal: AbortSignal.timeout(1200) }).catch(() => {});
              await new Promise((rWait) => setTimeout(rWait, 200));
              const bound = await bindWithRetries(6);
              if (bound.ok && state.reclaimTimer) {
                clearInterval(state.reclaimTimer);
                state.reclaimTimer = null;
              }
            } else if (h && h.mode === 'desktop-primary') {
              return;
            }
          } else {
            const bound = await bindWithRetries(3);
            if (bound.ok && state.reclaimTimer) {
              clearInterval(state.reclaimTimer);
              state.reclaimTimer = null;
            }
          }
        } catch (_) {
          const bound = await bindWithRetries(3);
          if (bound.ok && state.reclaimTimer) {
            clearInterval(state.reclaimTimer);
            state.reclaimTimer = null;
          }
        }
      }, 8000);
      if (state.reclaimTimer.unref) state.reclaimTimer.unref();
    };

    (async () => {
      const initial = await bindWithRetries(1);
      if (initial.ok) {
        return resolve({ ok: true, port: initial.port });
      }
      const err = initial.error;
      if (err && err.code === 'EADDRINUSE') {
        try {
          const r = await fetch(`http://127.0.0.1:${listenPort}/v1/health`, { signal: AbortSignal.timeout(1200) });
          if (r && r.ok) {
            const h = await r.json().catch(() => ({}));
            if (h && (h.mode === 'mcp-standalone' || h.yieldable === true)) {
              try {
                await fetch(`http://127.0.0.1:${listenPort}/v1/ext/yield`, {
                  method: 'POST',
                  signal: AbortSignal.timeout(1500),
                });
                await new Promise((rWait) => setTimeout(rWait, 200));
                const reclaimed = await bindWithRetries(6);
                if (reclaimed.ok) {
                  return resolve({ ok: true, running: true, shared: false, reclaimedFromStandalone: true, port: reclaimed.port });
                }
              } catch (_) {}
            }
            state.shared = true;
            state.running = true;
            state.port = listenPort;
            scheduleReclaim();
            return resolve({ ok: true, running: true, shared: true, port: listenPort });
          }
        } catch (_) {}
      }
      console.error('extbridge listener error:', err && err.message ? err.message : String(err));
      state.running = false;
      resolve({ ok: false, error: err && err.message ? err.message : String(err) });
    })();
  });
}

function stop() {
  if (state.reclaimTimer) {
    try { clearInterval(state.reclaimTimer); } catch (_) {}
    state.reclaimTimer = null;
  }
  if (state.pingTimer) {
    try { clearInterval(state.pingTimer); } catch (_) {}
    state.pingTimer = null;
  }
  state.shared = false;
  failPendingFor(null, DISCONNECTED_MESSAGE); // hunt 53, bug 5: every waiting command settles now
  state.pending.clear();
  for (const ws of state.clients) {
    clearAuthTimer(ws);
    try { ws.close(); } catch (_) {}
  }
  state.clients.clear();
  state.activeSocket = null;
  state.running = false;
  return new Promise((resolve) => {
    try { state.wss && state.wss.close(); } catch (_) {}
    if (!state.server) return resolve();
    const srv = state.server;
    state.server = null;
    state.wss = null;
    srv.close(() => resolve());
  });
}

/** Plans v2, after the plan changes: on Free, stop a bridge that start-up opened on a cached Pro licence; after
 *  an upgrade, open it (and copy the extension out) without a restart. */
function enforcePlan() {
  const up = !!(state.running || state.shared || state.server);
  if (browserBotLocked()) {
    if (!up) return '';
    try { stop(); } catch (_) {}
    return 'stopped';
  }
  if (up || !state.getProvider) return '';
  start({}).catch(() => {});
  try { require('./browser-ext-installer').installExternalExtension(); } catch (_) {}
  return 'started';
}

module.exports = {
  bridgeRequestAllowed,
  start,
  stop,
  enforcePlan,
  status,
  listTabs,
  callTool,
  extensionDir,
  browserBotLocked,
  bridgeSecret,
  bridgeSecretFile,
  provisionBridgeKey,
  _internal: { gatherBackends, resolveCandidateList, normalizeOpenAIMessages, inferModelTransport, ensureConnectedOrShared, maybeSyncAndHotReloadExtension, state, attachSocket, extensionOriginAllowed, shippedExtensionIds, sendExtensionRequest, pinnedChromeExtensionOrigin, corsOriginFor, bridgeSecretMatches, serverProof, clientProof, httpRequestAuthenticated, MAX_BRIDGE_CLIENTS, MAX_UNAUTH_CLIENTS, MAX_PAYLOAD_BYTES, AUTH_TIMEOUT_MS, DISCONNECTED_MESSAGE, BRIDGE_KEY_FILE },
};
