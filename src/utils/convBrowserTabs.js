// Each conversation keeps its own in-app browser tabs, like each session in
// Claude's app keeps its own side panel. Before 2 Dec 2026 the tabs were one
// shared list: a page opened in one chat showed up in every new chat.

const KEY = 'autobot:browserTabsByConv';
const MAX_CONVS = 100;

function readAll() {
  try { const j = JSON.parse(localStorage.getItem(KEY) || '{}'); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch (_) { return {}; }
}

/** { tabs: [{url,title}], active: index, savedAt } for a conversation, or null. */
export function loadConvTabs(convId) {
  if (!convId) return null;
  const rec = readAll()[convId];
  if (!rec || !Array.isArray(rec.tabs) || !rec.tabs.length) return null;
  const tabs = rec.tabs.filter((t) => t && typeof t.url === 'string' && /^(https?|file):/i.test(t.url)).slice(0, 12);
  if (!tabs.length) return null;
  const active = Math.min(Math.max(0, Number(rec.active) || 0), tabs.length - 1);
  return { tabs, active, savedAt: Number(rec.savedAt) || 0 };
}

export function saveConvTabs(convId, tabs, activeTabId, now = Date.now()) {
  if (!convId || !Array.isArray(tabs)) return;
  const list = tabs.filter((t) => t && /^(https?|file):/i.test(String(t.url || ''))).map((t) => ({ url: String(t.url), title: String(t.title || '').slice(0, 120) }));
  const all = readAll();
  if (!list.length) delete all[convId];
  else all[convId] = { tabs: list.slice(0, 12), active: Math.max(0, tabs.findIndex((t) => t && t.id === activeTabId)), savedAt: now };
  const ids = Object.keys(all);
  if (ids.length > MAX_CONVS) {
    ids.sort((a, b) => (all[a].savedAt || 0) - (all[b].savedAt || 0)).slice(0, ids.length - MAX_CONVS).forEach((id) => { delete all[id]; });
  }
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch (_) {}
}
