// Item 66: what reaches a teammate's chat without you asking: its check-in results (from the inbox
// electron/teammate-checkins.js keeps) and the "Memory updated" line after a turn where it changed
// its own MEMORY.md (electron/teammate-memory.js). Pure helpers; App.jsx wires them.

/** A check-in result as a message in the teammate's chat. */
export function checkinMessage(entry, id) {
  const e = entry && typeof entry === 'object' ? entry : {};
  const m = {
    id: id || `ci-${String(e.id || Date.now())}`,
    role: 'assistant',
    content: String(e.text || ''),
    ts: Number(e.at) || Date.now(),
    checkin: { entryId: String(e.id || ''), at: Number(e.at) || 0, ok: e.ok !== false, automationId: String(e.automationId || ''), runConvId: String(e.runConvId || '') },
  };
  if (e.memoryLine) m.memoryNote = String(e.memoryLine);
  return m;
}

/**
 * Add check-in messages to the chat `convId`. Each inbox entry lands once. `unread` marks the chat
 * (the sidebar shows the dot until you open it). Returns the new list (or the same one if nothing changed).
 */
export function addCheckins(convs, convId, entries, { unread = true, makeId } = {}) {
  const list = Array.isArray(convs) ? convs : [];
  const items = (Array.isArray(entries) ? entries : []).filter((e) => e && e.kind === 'checkin');
  if (!items.length) return list;
  let changed = false;
  const next = list.map((c) => {
    if (!c || c.id !== convId) return c;
    const have = new Set((c.messages || []).map((m) => m && m.checkin && m.checkin.entryId).filter(Boolean));
    const add = items.filter((e) => !have.has(String(e.id || ''))).sort((a, b) => (a.at || 0) - (b.at || 0));
    if (!add.length) return c;
    changed = true;
    const msgs = add.map((e, i) => checkinMessage(e, makeId ? makeId(e, i) : undefined));
    return { ...c, messages: [...(c.messages || []), ...msgs], ts: Math.max(Number(c.ts) || 0, ...msgs.map((m) => m.ts)), ...(unread ? { unread: true } : {}) };
  });
  return changed ? next : list;
}

const textOf = (m) => {
  if (!m) return '';
  if (typeof m.content === 'string') return m.content;
  if (Array.isArray(m.content)) return m.content.map((p) => (p && typeof p.text === 'string' ? p.text : '')).join('\n');
  return '';
};

/** The text of the chat's last assistant message (what the teammate just said). */
export function lastAssistantText(conv) {
  const ms = (conv && Array.isArray(conv.messages)) ? conv.messages : [];
  for (let i = ms.length - 1; i >= 0; i -= 1) {
    const m = ms[i];
    if (m && m.role === 'assistant' && !m.checkin) return textOf(m);
    if (m && m.role === 'user') return '';
  }
  return '';
}

/**
 * After a teammate's turn: `res` is teammates:turnDone's answer ({ clean, memoryLines }). The last
 * assistant message loses its ```memory block and shows "Memory updated: …" under it.
 */
export function applyTurnMemory(convs, convId, res) {
  const list = Array.isArray(convs) ? convs : [];
  const r = res && typeof res === 'object' ? res : {};
  const note = (Array.isArray(r.memoryLines) ? r.memoryLines : []).filter(Boolean).join(' ');
  const clean = typeof r.clean === 'string' ? r.clean : null;
  if (!note && clean == null) return list;
  let changed = false;
  const next = list.map((c) => {
    if (!c || c.id !== convId || !Array.isArray(c.messages)) return c;
    let idx = -1;
    for (let i = c.messages.length - 1; i >= 0; i -= 1) {
      const m = c.messages[i];
      if (m && m.role === 'user') break;
      if (m && m.role === 'assistant' && !m.checkin) { idx = i; break; }
    }
    if (idx < 0) return c;
    const m = c.messages[idx];
    const patch = {};
    if (clean != null && typeof m.content === 'string' && clean !== m.content) patch.content = clean;
    if (note && m.memoryNote !== note) patch.memoryNote = note;
    if (!Object.keys(patch).length) return c;
    changed = true;
    const messages = c.messages.slice();
    messages[idx] = { ...m, ...patch };
    return { ...c, messages };
  });
  return changed ? next : list;
}

function shortAgo(t, now) {
  const s = Math.max(0, Math.round((now - (Number(t) || 0)) / 1000));
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const hhmm = (d) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;

/** "today 9:00", "tomorrow 9:00", "Mon 9:00". */
export function whenNext(at, now = Date.now()) {
  if (!at) return '';
  const d = new Date(Number(at));
  const n = new Date(now);
  const day0 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
  const diff = Math.floor((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - day0) / 86400000);
  if (diff <= 0) return `today ${hhmm(d)}`;
  if (diff === 1) return `tomorrow ${hhmm(d)}`;
  if (diff < 7) return `${DAYS[d.getDay()]} ${hhmm(d)}`;
  return `${d.getDate()}/${d.getMonth() + 1} ${hhmm(d)}`;
}

/**
 * The check-in lines for a teammate in the list: { last, result, next, failed }.
 * last: "Checked in 2h ago", result: the first line of what it reported, next: "Next check-in tomorrow 9:00".
 */
export function checkinLines(t, now = Date.now()) {
  const out = { last: '', result: '', next: '', failed: false };
  if (!t) return out;
  const lc = t.lastCheckin;
  if (lc && lc.at) {
    out.last = `Checked in ${shortAgo(lc.at, now)}`;
    out.result = String(lc.line || '');
    out.failed = lc.ok === false;
  }
  if (t.checkin && t.checkin !== 'off') {
    if (t.paused) out.next = 'Check-in paused';
    else if (t.nextCheckinAt) out.next = `Next check-in ${whenNext(t.nextCheckinAt, now)}`;
  }
  return out;
}
