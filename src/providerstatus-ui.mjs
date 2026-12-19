// Pure helpers behind the model picker's key / quota dots.
// Kept out of App.jsx (JSX) so they can be unit-tested in plain node.

export const normBase = (u) => String(u || '').replace(/\/+$/, '');
export const LOCAL_BASE = /^https?:\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:|\/|$)/i;
export const KEY_STATUS_TTL = 60 * 1000;

// Last 6 chars distinguish two keys without storing the secret twice.
export const keySig = (apiKey) => (apiKey || '').slice(-6);

// A cached verdict only applies to the exact key it was learned from and only
// for a minute, so pasting a new key can never inherit the previous dot.
export function statusOf(status, base, apiKey, now = Date.now()) {
  const s = status && status[base];
  if (!s) return null;
  if (s.sig !== undefined && s.sig !== keySig(apiKey)) return null;
  if (s.at && now - s.at > KEY_STATUS_TTL) return null;
  return s;
}

// How one preset should render in the picker:
//   row: 'live' (light green — auth accepted) | 'dim' (no usable key) | ''
//   dot: 'ok' (green, quota available) | 'out' (red, out of credit/bad key) | 'idle'
export function presetStatus(p, ctx) {
  const base = normBase(p.baseURL);
  if (!base) return { row: 'dim', dot: 'idle', label: 'Custom endpoint — configure it in Manage providers' };
  const key = ctx.keyFor(p);
  const local = LOCAL_BASE.test(base);
  if (!key && !local) return { row: 'dim', dot: 'idle', label: 'No API key — click to add one' };
  const s = statusOf(ctx.status, base, key, ctx.now);
  const state = s && s.state;
  if (state === 'ok') return { row: 'live', dot: 'ok', label: s.detail || 'Quota available' };
  if (state === 'out') return { row: 'live', dot: 'out', label: s.detail || 'Out of credit' };
  if (state === 'badkey') return { row: 'dim', dot: 'out', label: s.detail || 'Key rejected' };
  return { row: '', dot: 'idle', label: local ? 'Local endpoint' : (ctx.probing ? 'Checking key…' : 'Key set — status unknown') };
}

// ---------- The primary provider's own remote endpoint (Custom preset) ----------
// Owner, 13 Dec 2026: a custom remote base set in Settings → "LLM Provider (OpenAI-compatible)" listed
// nothing in the composer picker. These helpers decide which such bases the picker lists and build their
// rows from the live /models list main fetched (window.autobot.primaryProviderModels).

// The host of a base, for row labels ("ullmapi.online · custom").
export function endpointHost(base) {
  try { return new URL(String(base || '')).host.toLowerCase(); } catch (_) { return ''; }
}

const lowBase = (u) => normBase(u).toLowerCase();

// True when `base` is a remote endpoint no built-in preset and no Orchestrator paid provider already lists.
export function isUncoveredRemoteBase(base, presets, paidProviders) {
  const nb = lowBase(base);
  if (!nb || !/^https?:\/\//i.test(nb) || LOCAL_BASE.test(nb)) return false;
  for (const p of presets || []) if (p && p.baseURL && lowBase(p.baseURL) === nb) return false;
  // A provider main only "detected" from Settings (one row with the configured model, no list of its own)
  // does not cover the base: the live /models list replaces it (owner, 13 Dec: 12 models showed as 1).
  for (const p of paidProviders || []) if (p && p.baseURL && !p.detectedFromSettings && lowBase(p.baseURL) === nb) return false;
  return true;
}

// A cached /models list is reused for this long; after that the next picker open fetches it again.
export const CUSTOM_ENDPOINT_TTL = 5 * 60 * 1000;

// Picker rows for the custom endpoints. `endpoints`: [{ base, models: [{ id, contextWindow }] }] (models
// empty when the live list could not be fetched); the active provider's model is always one row.
export function customEndpointRows(endpoints, provider) {
  const rows = [];
  const seen = new Set();
  const cur = provider || {};
  for (const ep of endpoints || []) {
    const base = normBase(ep && ep.base);
    const host = endpointHost(base);
    if (!base || !host) continue;
    const list = Array.isArray(ep.models) ? ep.models.slice() : [];
    if (lowBase(cur.baseURL) === base.toLowerCase() && cur.model && !list.some((m) => m && m.id === cur.model)) {
      list.unshift({ id: cur.model, contextWindow: Number(cur.contextWindow) || 0 });
    }
    const name = host + ' · custom';
    for (const m of list) {
      const mid = String((m && m.id) || '').trim();
      const pair = base.toLowerCase() + '|' + mid.toLowerCase();
      if (!mid || seen.has(pair)) continue;
      seen.add(pair);
      const ctxWin = Number(m.contextWindow) || 0;
      const ctxBadge = ctxWin >= 1000000
        ? `${Math.round(ctxWin / 100000) / 10}M`
        : (ctxWin > 0 ? `${ctxWin % 1024 === 0 ? ctxWin / 1024 : Math.round(ctxWin / 1000)}K` : '');
      rows.push({
        key: 'primary|' + base + '|' + mid,
        preset: {
          name,
          baseURL: base,
          model: mid,
          apiKey: '',
          supportsTools: lowBase(cur.baseURL) === base.toLowerCase() ? cur.supportsTools !== false : true,
          contextWindow: ctxWin,
          // A quarter of the window leaves room for the prompt (a 32K model got 32000 and every request was
          // refused); an unknown window gets a safe middle value (re-hunt 41).
          maxTokens: customMaxTokens(ctxWin),
        },
        model: mid,
        label: mid.split('/').pop(),
        ctxBadge,
        prov: name,
        local: true,
        customEndpoint: true,
      });
    }
  }
  return rows;
}

export function customMaxTokens(ctxWin) {
  const w = Number(ctxWin) || 0;
  if (w <= 0) return 8192;
  return Math.max(1024, Math.min(32000, Math.floor(w / 4)));
}
