'use strict';
/**
 * Check every image/video model the studio can use, with the same keys and URLs
 * the generator would use — one cheap, free call per provider key (list models,
 * account / token checks). Nothing is generated and nothing is billed.
 *
 * Status per candidate:
 *   ok         key accepted (and the model is listed, where the provider lists models)
 *   replaced   Google retired this model id; the newest one in the family is used instead
 *   rejected   the provider refused the key (401/403/invalid key / wrong account)
 *   retired    the key works but the provider no longer lists this model
 *   unverified key saved, but the provider has no free check endpoint
 *   free       keyless free tier, reachable
 *   offline    keyless or local endpoint not reachable
 *   local      built-in offline generator
 *   noquota    the key works but the provider refused generation for quota
 *              (HTTP 429 "exceeded your current quota"). Listing models can't
 *              see this, so it is learned from a real generation and kept per
 *              key for 24 h in ~/.autobot/media-quota.json.
 */
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pickBest, familyOf } = require('./google-model-resolver');

const TTL_MS = 10 * 60 * 1000;
const cache = new Map(); // probe key -> { at, res }
// Last verdict per model, so generation can skip models the check already proved unusable.
// Hunt 53: a verdict belongs to one provider + key + model. `v.scope` (a chain candidate: backend,
// baseURL, apiKey) narrows it: a 401 for model X on provider A says nothing about X on provider B
// or on another key, and "Check all models" keeps one verdict per candidate instead of the last
// one overwriting the rest. A verdict noted without a scope applies to the model on any provider.
const verdicts = new Map(); // scope|model -> { at, status, detail }
const BAD = new Set(['rejected', 'unavailable', 'retired', 'noquota']);
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 24);
function scopeKey(scope) {
  if (!scope || typeof scope !== 'object') return '';
  const key = String(scope.apiKey || '').trim();
  return [String(scope.backend || ''), rootOf(scope.baseURL || ''), key ? sha(key).slice(0, 10) : ''].join('|');
}
const verdictKey = (model, scope) => scopeKey(scope) + '#' + String(model || '');
function noteVerdict(model, v) {
  if (!model || !v) return;
  verdicts.set(verdictKey(model, v.scope), { at: Date.now(), status: v.status, detail: v.detail || '' });
}

// ---- quota verdicts learned from real generations (persisted) ----
const QUOTA_TTL_MS = 24 * 60 * 60 * 1000;
const quotaFile = () => process.env.AKRON_MEDIA_QUOTA_FILE || path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'media-quota.json');
let quotaCache = null;
function loadQuota() {
  if (quotaCache) return quotaCache;
  try { quotaCache = JSON.parse(fs.readFileSync(quotaFile(), 'utf8')) || {}; } catch (_) { quotaCache = {}; }
  return quotaCache;
}
function saveQuota() {
  try { fs.mkdirSync(path.dirname(quotaFile()), { recursive: true }); fs.writeFileSync(quotaFile(), JSON.stringify(quotaCache || {})); } catch (_) { /* best effort */ }
}
/** HTTP 429 that is about quota/billing (not a short burst rate limit). */
function isQuotaError(e) {
  const m = String((e && e.message) || e || '');
  return /\b429\b/.test(m) && /quota|RESOURCE_EXHAUSTED|billing|limit:\s*0/i.test(m);
}
function noteQuota(model, apiKey, detail) {
  if (!model) return;
  loadQuota()[String(model)] = { keyHash: apiKey ? sha(apiKey) : '', at: Date.now(), detail: String(detail || '').slice(0, 240) };
  saveQuota();
  noteVerdict(model, { status: 'noquota', detail: quotaDetail(model) });
}
/** The saved quota verdict for this model and key (24 h; another key resets it), else null. */
function quotaVerdict(model, apiKey) {
  const q = loadQuota()[String(model || '')];
  if (!q || Date.now() - q.at > QUOTA_TTL_MS) return null;
  if (q.keyHash && apiKey && q.keyHash !== sha(apiKey)) return null;
  return q;
}
function clearQuota(model, scope = null) {
  const q = loadQuota();
  if (q[String(model)]) { delete q[String(model)]; saveQuota(); }
  for (const k of [verdictKey(model, scope), verdictKey(model, null)]) {
    const v = verdicts.get(k);
    if (v && v.status === 'noquota') verdicts.delete(k);
  }
}
function quotaDetail(model) {
  const google = /gemini|imagen|veo|google/i.test(String(model));
  return 'The provider refused this model for quota on your key' + (google ? ' (Google gives free-tier keys little or no image/video quota; turn on billing in Google AI Studio)' : '') + '. Auto skips it; pick it again to retry.';
}

/**
 * The verdict for a model if a check or a generation proved it unusable, else null. With `scope`
 * (the chain candidate) only that provider + key's verdict counts, plus one noted without a scope.
 * Only Auto's pick honours it: a model the user chose by name is always tried (media-gen.js).
 */
function knownBad(model, apiKey, scope = null) {
  const keys = scope ? [verdictKey(model, scope), verdictKey(model, null)] : [verdictKey(model, null)];
  for (const k of keys) {
    const v = verdicts.get(k);
    if (v && BAD.has(v.status) && v.status !== 'noquota' && Date.now() - v.at < 30 * 60 * 1000) return v;
  }
  if (quotaVerdict(model, apiKey)) return { status: 'noquota', detail: quotaDetail(model) };
  return null;
}

async function readError(res) {
  try {
    const t = await res.text();
    try {
      const j = JSON.parse(t);
      const e = j.error || (Array.isArray(j.errors) && j.errors[0]) || j;
      return String((e && (e.message || e.detail || e.status)) || t).slice(0, 220);
    } catch (_) { return t.slice(0, 220); }
  } catch (_) { return ''; }
}

async function getJson(fetchImpl, url, headers) {
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(12000) });
  if (!res.ok) return { ok: false, status: res.status, detail: await readError(res) };
  let body = null;
  try { body = await res.json(); } catch (_) {}
  return { ok: true, status: res.status, body };
}

const authFail = (r) => r.status === 401 || r.status === 403 || (r.status === 400 && /api.?key|invalid|credential|auth/i.test(r.detail || ''));

function rootOf(baseURL) {
  const u = String(baseURL || '').replace(/\/+$/, '');
  const m = /^(https?:\/\/[^/]+(?:\/(?:api\/)?v1|\/inference\/v1)?)/.exec(u);
  return m ? m[1] : u;
}

/** One provider-level probe, cached per (kind, key). */
async function probe(kind, key, run) {
  const k = kind + ':' + sha(key);
  const hit = cache.get(k);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.res;
  let res;
  try { res = await run(); } catch (e) { res = { status: 'unverified', detail: 'Check failed: ' + String((e && e.message) || e).slice(0, 160) }; }
  cache.set(k, { at: Date.now(), res });
  return res;
}

async function verifyCandidate(c, fetchImpl) {
  const b = c.backend || '';
  if (c.offline || b === 'offline-image-studio' || /offline|motion-canvas/.test(b)) return { status: 'local', detail: 'Built-in offline generator' };
  if (b === 'pollinations-flux') {
    return probe('pollinations', 'free', async () => {
      try {
        const r = await fetchImpl('https://image.pollinations.ai/models', { signal: AbortSignal.timeout(8000) });
        return r.ok ? { status: 'free', detail: 'Free service reachable' } : { status: 'offline', detail: 'Free service answered ' + r.status };
      } catch (e) { return { status: 'offline', detail: 'Free service not reachable' }; }
    });
  }
  if (['comfyui', 'a1111', 'drawthings'].includes(b)) {
    return probe('local:' + c.baseURL, 'local', async () => {
      try { await fetchImpl(c.baseURL, { signal: AbortSignal.timeout(3000) }); return { status: 'ok', detail: 'Local server reachable' }; } catch (_) { return { status: 'offline', detail: 'Local server not running at ' + c.baseURL }; }
    });
  }
  const key = String(c.apiKey || '').trim();
  if (!key) return { status: 'missing', detail: 'No API key saved' };

  if (b === 'gemini' || b === 'gemini-flash-image' || b === 'google-veo') {
    const base = String(c.baseURL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
    const list = await probe('google', key, async () => {
      const r = await getJson(fetchImpl, base + '/models?pageSize=1000', { 'x-goog-api-key': key });
      if (!r.ok) return authFail(r) ? { status: 'rejected', detail: r.detail || ('HTTP ' + r.status) } : { status: 'unverified', detail: 'Google answered ' + r.status };
      const models = ((r.body && r.body.models) || []).map((m) => ({ id: String(m.name || '').replace(/^models\//, ''), methods: m.supportedGenerationMethods || [] }));
      return { status: 'ok', models };
    });
    if (list.status !== 'ok') return list;
    if (list.models.some((m) => m.id === c.model)) return { status: 'ok', detail: 'Key accepted, model listed' };
    const fam = familyOf(c.model);
    const alt = fam ? pickBest(list.models, fam, c.model) : '';
    if (alt) return { status: 'replaced', detail: c.model + ' is retired; using ' + alt, resolved: alt };
    const famName = fam === 'veo' ? 'Veo' : (fam === 'imagen' ? 'Imagen' : 'image');
    return { status: 'unavailable', detail: 'This Gemini key lists no ' + famName + ' model (Google may require a paid plan for it)' };
  }

  if (b === 'cloudflare-flux') {
    if (/accounts\/?$/.test(String(c.baseURL || ''))) return { status: 'rejected', detail: 'Cloudflare Account ID is missing' };
    return probe('cloudflare:' + c.baseURL, key, async () => {
      // Listing models works with a read-only token, but generating needs "Workers AI: Edit",
      // so test what generation does: a 1-token run on the smallest model (Cloudflare free tier).
      const url = String(c.baseURL).replace(/\/+$/, '') + '/ai/run/@cf/meta/llama-3.2-1b-instruct';
      let r;
      try {
        const res = await fetchImpl(url, { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' }, body: JSON.stringify({ prompt: 'ok', max_tokens: 1 }), signal: AbortSignal.timeout(15000) });
        r = res.ok ? { ok: true, status: res.status } : { ok: false, status: res.status, detail: await readError(res) };
      } catch (e) { return { status: 'unverified', detail: 'Cloudflare not reachable' }; }
      if (r.ok) return { status: 'ok', detail: 'Token can run Workers AI models for this account' };
      if (authFail(r) || r.status === 404 || r.status === 400) return { status: 'rejected', detail: (r.detail || ('HTTP ' + r.status)) + ' — the token needs "Workers AI: Read/Edit" for this Account ID' };
      return { status: 'unverified', detail: 'Cloudflare answered ' + r.status };
    });
  }

  if (b === 'replicate' || b === 'replicate-video') {
    return probe('replicate', key, async () => {
      const r = await getJson(fetchImpl, 'https://api.replicate.com/v1/account', { authorization: 'Bearer ' + key });
      return r.ok ? { status: 'ok', detail: 'Key accepted' } : (authFail(r) ? { status: 'rejected', detail: r.detail || ('HTTP ' + r.status) } : { status: 'unverified', detail: 'Replicate answered ' + r.status });
    });
  }

  if (b === 'nvidia-flux') {
    return probe('nvidia', key, async () => {
      const r = await getJson(fetchImpl, 'https://integrate.api.nvidia.com/v1/models', { authorization: 'Bearer ' + key });
      return r.ok ? { status: 'ok', detail: 'Key accepted' } : (authFail(r) ? { status: 'rejected', detail: r.detail || ('HTTP ' + r.status) } : { status: 'unverified', detail: 'NVIDIA answered ' + r.status });
    });
  }

  if (b === 'luma' || /luma|ray-2/i.test(c.model || '')) {
    return probe('luma', key, async () => {
      const r = await getJson(fetchImpl, 'https://api.lumalabs.ai/dream-machine/v1/generations?limit=1', { authorization: 'Bearer ' + key });
      return r.ok ? { status: 'ok', detail: 'Key accepted' } : (authFail(r) ? { status: 'rejected', detail: r.detail || ('HTTP ' + r.status) } : { status: 'unverified', detail: 'Luma answered ' + r.status });
    });
  }

  // OpenAI-style providers (OpenAI, xAI, Together, OpenRouter, Fireworks, ElectronHub…): list models.
  if (/openai|xai|together|openrouter|fireworks|sora|grok/.test(b) || b === 'openai-compat') {
    const root = rootOf(c.baseURL || '');
    if (!/^https?:/.test(root)) return { status: 'unverified', detail: 'No endpoint to check' };
    const list = await probe('oai:' + root, key, async () => {
      const r = await getJson(fetchImpl, root + '/models', { authorization: 'Bearer ' + key });
      if (!r.ok) return authFail(r) ? { status: 'rejected', detail: r.detail || ('HTTP ' + r.status) } : { status: 'unverified', detail: 'Provider answered ' + r.status };
      const ids = (((r.body && (r.body.data || r.body.models)) || [])).map((m) => String((m && (m.id || m.name)) || m));
      return { status: 'ok', ids };
    });
    if (list.status !== 'ok') return list;
    // Exact model lists only from OpenAI and xAI; aggregators list differently.
    if (/api\.openai\.com|api\.x\.ai/.test(root) && list.ids.length && !/^sora$/.test(c.model)) {
      const fam = String(c.model).replace(/-\d.*$/, '');
      if (!list.ids.includes(c.model)) {
        const near = list.ids.filter((id) => id.startsWith(fam)).sort().pop();
        return near
          ? { status: 'retired', detail: c.model + ' is not offered to this key; available: ' + near, suggest: near }
          : { status: 'retired', detail: c.model + ' is not offered to this key' };
      }
    }
    return { status: 'ok', detail: 'Key accepted' };
  }

  return { status: 'unverified', detail: 'Key saved; this provider has no free check endpoint' };
}

const RANK = { ok: 6, replaced: 5, free: 5, local: 4, unverified: 3, offline: 2, noquota: 2, retired: 1, unavailable: 1, rejected: 1, missing: 0 };

/** Does a studio catalog row correspond to this chain candidate? Pure, for tests. */
function rowMatches(row, c) {
  const n = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const r = n(row.id); const m = n(c.model);
  if (!r || r === 'auto') return false;
  if (r === m || m.includes(r) || r.includes(m)) return true;
  if (/flux11pro/.test(r) && /flux11pro/.test(m)) return true;
  if (/wan/.test(r) && /wan/.test(m)) return true;
  if (/veo/.test(r) && c.backend === 'google-veo') return true;
  return false;
}

const LABEL = {
  ok: 'Verified', replaced: 'Verified', free: 'Free · online', local: 'Offline', unverified: 'Key saved',
  offline: 'Not reachable', retired: 'Model retired', unavailable: 'Not on this key', rejected: 'Key rejected', missing: 'Needs API Key',
  noquota: 'No quota on this key',
};

/** Annotate catalog rows with live status from their matching chain candidates. */
async function verifyCatalog({ catalog, imageChain, videoChain, fetchImpl = fetch, force = false }) {
  if (force) cache.clear();
  const annotate = async (rows, chain) => {
    const cands = (chain && chain.candidates) || [];
    const results = await Promise.all(cands.map((c) => verifyCandidate(c, fetchImpl).then((v) => {
      // Listing can't see quota: keep what a real generation learned for this key.
      if ((v.status === 'ok' || v.status === 'replaced') && quotaVerdict(c.model, c.apiKey)) v = { status: 'noquota', detail: quotaDetail(c.model) };
      noteVerdict(c.model, { ...v, scope: c });
      return { c, v };
    })));
    return rows.map((row) => {
      if (row.id === 'auto') {
        const any = results.some(({ v }) => ['ok', 'replaced', 'free', 'local'].includes(v.status));
        return { ...row, verify: { status: any ? 'ok' : 'missing', detail: any ? 'At least one model works' : 'No working model' }, statusLabel: any ? 'Verified' : 'Needs API Key' };
      }
      const exact = results.filter(({ c }) => c.model === row.id);
      const mine = exact.length ? exact : results.filter(({ c }) => rowMatches(row, c)); // exact model first; fuzzy only as a fallback
      if (!mine.length) return { ...row, verify: { status: row.available ? 'unverified' : 'missing', detail: row.available ? 'Not checked' : 'No API key saved' } };
      const best = mine.slice().sort((a, b) => RANK[b.v.status] - RANK[a.v.status])[0].v;
      // A no-quota model stays selectable (picking it retries once), shown with a warning.
      const usable = ['ok', 'replaced', 'free', 'local', 'unverified', 'noquota'].includes(best.status);
      return { ...row, available: usable, verify: best, statusLabel: LABEL[best.status] || row.statusLabel };
    });
  };
  const [imageModels, videoModels] = await Promise.all([
    annotate(catalog.imageModels || [], imageChain),
    annotate(catalog.videoModels || [], videoChain),
  ]);
  return { ...catalog, imageModels, videoModels, verifiedAt: Date.now() };
}

module.exports = { verifyCatalog, verifyCandidate, rowMatches, knownBad, noteVerdict, verdictKey, isQuotaError, noteQuota, quotaVerdict, clearQuota, quotaDetail, _cache: cache, _verdicts: verdicts, _resetQuota: () => { quotaCache = null; } };
