// Renderer side of the chat archive (electron/chat-archive.js): compacted
// messages go to disk, uncapped, so a chat's whole history can always be shown
// again and restored in one click.

const api = () => (typeof window !== 'undefined' ? window.autobot : null);

/** Save messages that compaction removed. True when they are safely on disk. */
export async function archiveMessages(convId, msgs) {
  const a = api();
  if (!convId || !Array.isArray(msgs) || !msgs.length || !a || !a.archiveAppend) return false;
  try { const r = await a.archiveAppend(convId, msgs); return Boolean(r && r.ok); } catch (_) { return false; }
}

/** Every archived message of a conversation, oldest first (disk + older in-chat copies). */
export async function loadArchive(conv) {
  const legacy = (conv && Array.isArray(conv.archivedMessages)) ? conv.archivedMessages : [];
  let disk = [];
  const a = api();
  if (conv && conv.id && a && a.archiveLoad) {
    try { const r = await a.archiveLoad(conv.id); if (r && Array.isArray(r.messages)) disk = r.messages; } catch (_) {}
  }
  const seen = new Set();
  const out = [];
  for (const m of [...legacy, ...disk]) {
    if (!m) continue;
    if (m.id) { if (seen.has(m.id)) continue; seen.add(m.id); }
    out.push(m);
  }
  return out;
}

export async function clearArchive(convId) {
  const a = api();
  if (convId && a && a.archiveClear) { try { await a.archiveClear(convId); } catch (_) {} }
}

/**
 * The conversation with its archived history put back in front of the current
 * messages and the compaction summaries dropped: the chat as it was.
 */
export function restoreArchived(conv, archived) {
  const live = (conv.messages || []).filter((m) => m && !m.compactedDigest);
  const old = (archived || []).filter((m) => m && !m.compactedDigest);
  const ids = new Set(live.map((m) => m.id).filter(Boolean));
  return { ...conv, messages: [...old.filter((m) => !m.id || !ids.has(m.id)), ...live], archivedMessages: [], archivedCount: 0, compactedAt: null };
}

/**
 * After a compaction: put the removed messages (and any older in-chat copies)
 * on disk, then drop the in-chat copies so the chats entry stays small.
 */
export function persistArchive(conv, head, setConvs) {
  const id = conv && conv.id;
  const all = [...((conv && conv.archivedMessages) || []), ...(head || [])];
  archiveMessages(id, all).then((ok) => {
    if (ok && setConvs) setConvs((cs) => cs.map((c) => (c.id === id ? { ...c, archivedMessages: [], archivedCount: (c.archivedCount || 0) + (head || []).length } : c)));
  });
}
