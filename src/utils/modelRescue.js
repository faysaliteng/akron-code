// When the model a chat is set to cannot run (its account signed out, out of
// credit), Akron continues the turn on another account and says so in a notice
// (electron/orch-hydrate.js). The notice fades; the composer chip kept showing the
// model that could not run while the answers came from another one (owner, 2 Dec:
// chip "grok-4-fast", answer from claude-fable-5-2). This remembers the move per
// chat, so the chip can say "grok-4-fast → claude-fable-5-2" until that model runs
// again or another one is chosen.
const KEY = 'autobot:rescueByConv';

const norm = (m) => String(m || '').split('/').pop().trim().toLowerCase();

function readMap(store) {
  try { return JSON.parse(store.getItem(KEY) || '{}') || {}; } catch (_) { return {}; }
}
function writeMap(store, map) {
  try { store.setItem(KEY, JSON.stringify(map)); } catch (_) {}
}
const defaultStore = () => (typeof localStorage !== 'undefined' ? localStorage : null);

export function recordRescue(convId, info, store = defaultStore()) {
  if (!store || !convId || !info || !info.from || !info.to || norm(info.from) === norm(info.to)) return;
  const map = readMap(store);
  map[convId] = { from: String(info.from), to: String(info.to), reason: String(info.reason || '').slice(0, 200), at: Date.now() };
  const ids = Object.keys(map);
  if (ids.length > 60) ids.sort((a, b) => map[a].at - map[b].at).slice(0, ids.length - 60).forEach((id) => { delete map[id]; });
  writeMap(store, map);
}

/** The move to show for this chat, only while the chat is still set to the model that could not run. */
export function rescueFor(convId, selectedModel, store = defaultStore()) {
  if (!store || !convId) return null;
  const r = readMap(store)[convId];
  return r && norm(r.from) === norm(selectedModel) ? r : null;
}

/** A finished turn that ran on the chosen model again clears the move. */
export function clearIfRan(convId, modelRan, store = defaultStore()) {
  if (!store || !convId || !modelRan) return false;
  const map = readMap(store);
  if (!map[convId] || norm(map[convId].from) !== norm(modelRan)) return false;
  delete map[convId];
  writeMap(store, map);
  return true;
}

export function rescueTitle(r) {
  return `${r.from} could not run${r.reason ? ` (${r.reason})` : ''}, so this chat continued on ${r.to}. Sign in to ${r.from}'s account again, or pick another model.`;
}
