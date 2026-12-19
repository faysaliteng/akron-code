'use strict';
/**
 * Google retires media model IDs (imagen-3.0-generate-002, veo-2.0-generate-001, …)
 * and the API then answers 404 "not found for API version v1beta". Instead of
 * hard-coding the next ID, ask ListModels which models this key can use and pick
 * the newest one of the same family. Results are cached per key for a few hours.
 */
const crypto = require('crypto');

const TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map(); // keyHash -> { at, models: [{ id, methods }] }

const FAMILIES = {
  imagen: { re: /^imagen-/i, method: 'predict' },
  veo: { re: /^veo-/i, method: 'predictLongRunning' },
  'flash-image': { re: /^gemini-.*image/i, method: 'generateContent' },
};

function familyOf(model) {
  const m = String(model || '');
  if (/^veo-/i.test(m)) return 'veo';
  if (/^imagen-/i.test(m)) return 'imagen';
  if (/^gemini-.*image/i.test(m)) return 'flash-image';
  return '';
}

function isModelGone(err) {
  const s = String((err && err.message) || err || '');
  return /\b404\b|not found for API version|is not found|is not supported for (predict|generateContent|predictLongRunning)|NOT_FOUND/i.test(s);
}

/** Version-aware score: newer version first, stable before preview/exp, standard before fast/ultra. */
function score(id) {
  const nums = (String(id).match(/\d+(?:\.\d+)?/g) || []).map(Number);
  const major = nums.length ? nums[0] : 0;
  let s = major * 1000;
  if (!/preview|exp|experimental/i.test(id)) s += 100;
  if (!/fast|lite|ultra/i.test(id)) s += 10;
  return s;
}

/** Pick the best model of a family from a ListModels result. Pure, for tests. */
function pickBest(models, family, wanted = '') {
  const fam = FAMILIES[family];
  if (!fam) return '';
  const usable = (models || []).filter((m) => fam.re.test(m.id) && (!m.methods || !m.methods.length || m.methods.includes(fam.method)));
  if (!usable.length) return '';
  if (wanted && usable.some((m) => m.id === wanted)) return wanted;
  // Keep the flavour the user picked (fast / ultra / pro) when the family still has it.
  const flavour = (String(wanted).match(/fast|ultra|pro|flash/i) || [''])[0].toLowerCase();
  const pool = flavour ? usable.filter((m) => m.id.toLowerCase().includes(flavour)) : [];
  const list = (pool.length ? pool : usable).slice().sort((a, b) => score(b.id) - score(a.id) || b.id.localeCompare(a.id));
  return list[0].id;
}

async function listModels({ base, headers, fetchImpl = fetch, force = false }) {
  const keyMaterial = String(headers['x-goog-api-key'] || headers.authorization || '');
  const keyHash = crypto.createHash('sha256').update(base + '|' + keyMaterial).digest('hex');
  const hit = cache.get(keyHash);
  if (!force && hit && Date.now() - hit.at < TTL_MS) return hit.models;
  const models = [];
  let pageToken = '';
  let complete = false;
  for (let page = 0; page < 10; page += 1) {
    const url = `${base}/models?pageSize=1000${pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : ''}`;
    const h = {};
    for (const [k, v] of Object.entries(headers || {})) if (v && k.toLowerCase() !== 'content-type') h[k] = v;
    let j;
    try {
      const res = await fetchImpl(url, { headers: h, signal: AbortSignal.timeout(15000) });
      if (!res.ok) break;
      j = await res.json();
    } catch (e) {
      if (page === 0) throw e; // nothing read: the caller keeps the wanted model
      break; // a later page failed: what was read is partial
    }
    for (const m of ((j && j.models) || [])) {
      models.push({ id: String(m.name || '').replace(/^models\//, ''), methods: m.supportedGenerationMethods || [] });
    }
    pageToken = (j && j.nextPageToken) || '';
    if (!pageToken) { complete = true; break; }
  }
  // Only a list read to its last page is cached: a partial one (page 2 failed) would say for 6 hours that
  // the key has no Veo or Imagen model, when those were only on the page that did not arrive.
  if (models.length && complete) cache.set(keyHash, { at: Date.now(), models });
  if (!complete) Object.defineProperty(models, 'partial', { value: true });
  return models;
}

/**
 * The model to call for `wanted`: itself when this key still lists it, else the
 * newest model of the same family. Returns `wanted` unchanged when the list
 * can't be read (offline, no permission), so the original error still surfaces.
 */
async function resolveGoogleModel({ base, headers, wanted, fetchImpl, force = false }) {
  const family = familyOf(wanted);
  if (!family) return wanted;
  let models;
  try { models = await listModels({ base, headers, fetchImpl, force }); } catch (_) { return wanted; }
  const best = pickBest(models, family, wanted);
  if (best) return best;
  if (models && models.length && !models.partial) {
    // The key works but Google lists no model of this family for it: say so plainly instead of a raw 404.
    const name = family === 'veo' ? 'Veo (video)' : (family === 'imagen' ? 'Imagen' : 'Gemini image');
    const err = new Error(`Your Gemini API key has no access to ${name} models — Google lists none for it (this usually needs a paid Gemini API plan). Pick "Gemini 2.5 Flash Image" or another model marked Verified.`);
    err.notOnKey = true;
    throw err;
  }
  return wanted;
}

module.exports = { resolveGoogleModel, listModels, pickBest, familyOf, isModelGone, _cache: cache };
