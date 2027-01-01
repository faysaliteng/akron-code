// The composer's slash commands. Listing them reads every command file and every skill in the main process (0.2-2 s
// with many installed), and the window has two composers: the chat's and the IDE dock's. So the list is asked for only
// once a message begins with "/", and both composers share the answer. Kept for a short time, because skills,
// commands and connected MCP servers change outside the composer.
export const SLASH_TTL_MS = 30000;
const lists = new Map(); // folder -> { at, promise, list (null while it is on its way) }

/** The commands for a folder, as a promise; a failed call gives [] and is asked again next time. */
export function loadSlashActions(cwd, { api = globalThis.window && globalThis.window.autobot, now = Date.now() } = {}) {
  const key = String(cwd || '');
  const hit = lists.get(key);
  if (hit && (hit.list === null || now - hit.at < SLASH_TTL_MS)) return hit.promise;
  if (!api || !api.listSlashActions) return Promise.resolve([]);
  const entry = { at: now, promise: null, list: null };
  entry.promise = Promise.resolve().then(() => api.listSlashActions(cwd)).then((list) => {
    if (!Array.isArray(list)) throw new Error('no list');
    entry.list = list;
    return list;
  }).catch(() => { if (lists.get(key) === entry) lists.delete(key); return []; });
  lists.set(key, entry);
  if (lists.size > 12) lists.delete(lists.keys().next().value);
  return entry.promise;
}

/** What fits the letters behind the "/": the very command first, then those that begin so, contain it, or are described so. */
export function filterSlash(list, query) {
  const all = list || [];
  const q = String(query || '').toLowerCase();
  if (!q) return all.slice(0, 60);
  const hits = [];
  for (const item of all) {
    const name = String(item.name || '').toLowerCase();
    const aliases = (item.aliases || []).map((x) => String(x).toLowerCase());
    const rank = name === q ? 0 : aliases.includes(q) ? 1 : name.startsWith(q) ? 2 : name.includes(q) || aliases.some((x) => x.includes(q)) ? 3
      : String(item.description || '').toLowerCase().includes(q) ? 4 : 99;
    if (rank < 99) hits.push({ item, rank });
  }
  hits.sort((a, b) => a.rank - b.rank);
  return hits.slice(0, 40).map((h) => h.item);
}

/** Every name a list answers to, for isSlashCommandText. */
export const slashNames = (list) => (list || []).flatMap((x) => [x && x.name, ...((x && x.aliases) || [])]);
