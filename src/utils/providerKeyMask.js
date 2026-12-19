// The window never keeps a full provider key (main process: electron/key-boundary.js).
//
// Main gives the window masked keys only ("••••abcd") and resolves a masked key sent back (on a chat
// turn, a model list, a test, a save) to the real one by its endpoint. So the window can pass masked
// values everywhere it used to pass keys. A key the user has just typed is the only full key the window
// ever holds: it goes to main on the next settings save and is masked in memory once the field is left.
//
// localStorage: `autobot:providerKeys` is no longer written. A copy left by an older build is moved to
// main once (only endpoints main has no key for) and then deleted. The provider, orchestrator and
// per-chat session copies are read and written masked.

export const MASK_PREFIX = '••••';
const SECRET_FIELDS = new Set(['apiKey', 'accessToken', 'refreshToken']);
const KEY_MAPS = new Set(['providerKeys']);
const DANGEROUS = new Set(['__proto__', 'constructor', 'prototype']);
export const LEGACY_KEYS_STORAGE = 'autobot:providerKeys';
// localStorage entries that may carry a key: always stored masked.
export const SECRET_STORAGE_KEYS = new Set([LEGACY_KEYS_STORAGE, 'autobot:provider', 'autobot:orchestrator', 'autobot:sessionConfigs']);

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);

/** Same rule as main (secret-fields.js mask): the last four only when the key is long enough. */
export function maskKey(v) {
  const s = String(v == null ? '' : v);
  if (!s) return '';
  if (s.startsWith(MASK_PREFIX)) return s;
  return MASK_PREFIX + (s.length >= 12 ? s.slice(-4) : '');
}
export const isMaskedKey = (v) => typeof v === 'string' && v.startsWith(MASK_PREFIX);

/**
 * Hunt 41: what a key field holds after the user typed into it while it showed `shown` (often a mask).
 * Text typed after the mask ("••••abcdX") was sent as is; main read anything starting with the mask as
 * "unchanged", so the edit was lost. Now: the same mask stays the mask (unchanged); characters typed after
 * the mask are the new key; any other leading bullets (pasted over part of it) are dropped.
 */
export function typedKeyValue(shown, typed) {
  const t = String(typed == null ? '' : typed);
  const prev = String(shown == null ? '' : shown);
  if (!t.startsWith(MASK_PREFIX)) return t;
  if (t === prev) return prev;
  if (isMaskedKey(prev) && t.startsWith(prev)) return t.slice(prev.length);
  return t.replace(/^•+/, '');
}
const isFull = (v) => typeof v === 'string' && v.length > 0 && !isMaskedKey(v);

/** `value` with every key masked. Returns the same object when nothing needed masking. */
export function maskSecrets(value, depth = 0) {
  if (depth > 8 || value == null || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => { const n = maskSecrets(v, depth + 1); if (n !== v) changed = true; return n; });
    return changed ? out : value;
  }
  let out = null;
  const set = (k, v) => { if (!out) out = { ...value }; out[k] = v; };
  for (const [k, v] of Object.entries(value)) {
    if (DANGEROUS.has(k)) continue;
    if (SECRET_FIELDS.has(k)) { if (isFull(v)) set(k, maskKey(v)); continue; }
    if (KEY_MAPS.has(k) && isObj(v)) {
      if (Object.values(v).some(isFull)) {
        const m = {};
        for (const [mk, mv] of Object.entries(v)) if (!DANGEROUS.has(mk)) m[mk] = isFull(mv) ? maskKey(mv) : mv;
        set(k, m);
      }
      continue;
    }
    if (v && typeof v === 'object') { const n = maskSecrets(v, depth + 1); if (n !== v) set(k, n); }
  }
  return out || value;
}

/** A providerKeys map with every value masked (same object when it already was). */
export function maskKeyMap(map) {
  if (!isObj(map)) return {};
  return maskSecrets({ providerKeys: map }).providerKeys;
}

/** True when `value` still holds a full key somewhere a key lives. */
export function hasFullKey(value) {
  return maskSecrets(value) !== value;
}

function normBase(u) {
  return String(u || '').trim().replace(/\/+$/, '').replace(/^(https?:\/\/)localhost\b/i, '$1127.0.0.1').toLowerCase();
}

function readRaw(storage, key) {
  try { const raw = storage.getItem(key); return raw == null ? undefined : JSON.parse(raw); } catch (_) { return undefined; }
}

/** Every full key an older build left in localStorage, as { endpoint: key } (first one per endpoint wins). */
export function collectLegacyKeys(storage) {
  const out = {};
  const add = (base, key) => { if (!base || !isFull(key)) return; const nb = normBase(base); if (nb && !(nb in out)) out[nb] = { base: String(base).trim().replace(/\/+$/, ''), key }; };
  const map = readRaw(storage, LEGACY_KEYS_STORAGE);
  if (isObj(map)) for (const [b, k] of Object.entries(map)) add(b, k);
  const walk = (node, depth) => {
    if (depth > 6 || node == null || typeof node !== 'object') return;
    if (Array.isArray(node)) { node.forEach((x) => walk(x, depth + 1)); return; }
    if (node.baseURL && isFull(node.apiKey)) add(node.baseURL, node.apiKey);
    for (const [k, v] of Object.entries(node)) if (!DANGEROUS.has(k) && v && typeof v === 'object') walk(v, depth + 1);
  };
  for (const k of ['autobot:provider', 'autobot:orchestrator', 'autobot:sessionConfigs']) walk(readRaw(storage, k), 0);
  const res = {};
  for (const { base, key } of Object.values(out)) res[base] = key;
  return res;
}

/**
 * Move the keys an older build kept in localStorage to main (the secret store), then delete / mask the
 * local copies. Main is the source of truth: only endpoints main has no key for are sent. The local
 * copies are removed only after main took the save, so a failed save loses nothing.
 * Returns { moved, providerKeys } where providerKeys is the masked map to show.
 */
export async function migrateLegacyKeys({ storage, diskKeys = {}, setSettings }) {
  if (!storage) return { moved: 0, providerKeys: maskKeyMap(diskKeys) };
  const legacy = collectLegacyKeys(storage);
  const have = new Set(Object.entries(diskKeys || {}).filter(([, v]) => typeof v === 'string' && v).map(([k]) => normBase(k)));
  const toMove = {};
  for (const [base, key] of Object.entries(legacy)) if (!have.has(normBase(base))) toMove[base] = key;
  const moved = Object.keys(toMove).length;
  let merged = { ...(diskKeys || {}) };
  if (moved) {
    if (typeof setSettings !== 'function') return { moved: 0, providerKeys: maskKeyMap(diskKeys) };
    // diskKeys arrive masked: main reads a masked value as "unchanged".
    const res = await setSettings({ providerKeys: { ...merged, ...toMove } });
    if (!res || typeof res !== 'object') return { moved: 0, providerKeys: maskKeyMap({ ...merged, ...toMove }) };
    merged = isObj(res.providerKeys) ? res.providerKeys : { ...merged, ...toMove };
  }
  try { storage.removeItem(LEGACY_KEYS_STORAGE); } catch (_) {}
  for (const k of SECRET_STORAGE_KEYS) {
    if (k === LEGACY_KEYS_STORAGE) continue;
    const v = readRaw(storage, k);
    if (v !== undefined && hasFullKey(v)) { try { storage.setItem(k, JSON.stringify(maskSecrets(v))); } catch (_) {} }
  }
  return { moved, providerKeys: maskKeyMap(merged) };
}

/**
 * After a save main answered (the orchestrator: `autobot:setOrchestrator` returns it masked through
 * electron/key-boundary.js): what the window keeps in memory.
 *   - nothing changed since the save was sent (`current === sent`): main's masked copy, so a key just
 *     typed in Settings › Orchestrator does not stay whole in window memory until a restart;
 *   - edited again meanwhile: the newer value as it is (its own save follows and is masked then; masking
 *     it here would turn a key not yet saved into "unchanged" and lose it);
 *   - main gave no object back (the save is not confirmed): the value as it is.
 * Whatever main gave is masked once more here, so a full key can never be adopted.
 */
export function adoptSavedSecrets(current, sent, saved) {
  if (current !== sent || !isObj(saved)) return current;
  return maskSecrets(saved);
}

/**
 * App.jsx saveOrchestrator: send the orchestrator to main (`api.setOrchestrator`), then, when main has
 * saved it, hand `adopt` what the window keeps (adoptSavedSecrets) if that differs from `getCurrent()`.
 * Never throws; resolves to what was kept (null when main was not reached).
 */
export function sendOrchestratorToMain(api, next, getCurrent, adopt) {
  try {
    if (!api || typeof api.setOrchestrator !== 'function') return Promise.resolve(null);
    return Promise.resolve(api.setOrchestrator(next)).then((saved) => {
      const cur = getCurrent();
      const kept = adoptSavedSecrets(cur, next, saved);
      if (kept !== cur && typeof adopt === 'function') adopt(kept);
      return kept;
    }).catch(() => null);
  } catch (_) { return Promise.resolve(null); }
}
