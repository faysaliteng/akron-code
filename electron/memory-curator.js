'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const AREAS = ['about', 'preferences', 'people', 'routines', 'lessons'];
const DEFAULT_STORE = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'curated-memory.json');

const API_PREFIX_RE = new RegExp(
  '(?:' +
    ['sk', 'ant'].join('-') + '|' +
    ['sk', 'proj'].join('-') + '|' +
    ['sk', 'live'].join('-') + '|' +
    ['sk', 'test'].join('-') + '|' +
    '(?:sk|rk)_(?:live|test)_' + '|' +
    ['gh', 'p_'].join('') + '|' +
    ['gh', 'o_'].join('') + '|' +
    ['A', 'Iza'].join('') +
  ')[A-Za-z0-9_-]{8,}',
  'i'
);

const PRIVATE_KEY_RE = new RegExp('-----BEGIN [A-Z ]*PRIVATE KEY-----', 'i');

function defaultState() {
  return { enabled: false, autoCurate: false, entries: [], updatedAt: 0, lastAutoAt: 0, lastAuto: null, autoCursor: 0, autoSeen: {} };
}

function isGoodEntry(e) {
  return !!e && typeof e === 'object' && !Array.isArray(e) && typeof e.id === 'string' && typeof e.content === 'string';
}

function backupCorrupt(fp) {
  try {
    const dir = path.dirname(fp); const base = path.basename(fp) + '.corrupt-';
    const cur = fs.readFileSync(fp, 'utf8');
    for (const n of fs.readdirSync(dir)) {
      if (n.startsWith(base)) { try { if (fs.readFileSync(path.join(dir, n), 'utf8') === cur) return; } catch (_) {} }
    }
  } catch (_) {}
  try { fs.copyFileSync(fp, `${fp}.corrupt-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`); } catch (_) {}
}

function loadState(storePath = DEFAULT_STORE) {
  const fp = storePath || DEFAULT_STORE;
  let raw = null;
  try {
    if (fs.existsSync(fp)) raw = fs.readFileSync(fp, 'utf8');
  } catch (_) { return defaultState(); }
  if (raw === null) return defaultState();
  let parsed;
  try { parsed = JSON.parse(raw); } catch (_) { parsed = undefined; }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    // Never let a later save silently overwrite an unreadable store: keep a copy first.
    if (raw.trim()) backupCorrupt(fp);
    return defaultState();
  }
  return {
    enabled: parsed.enabled !== false,
    autoCurate: Boolean(parsed.autoCurate),
    entries: Array.isArray(parsed.entries) ? parsed.entries.filter(isGoodEntry) : [],
    updatedAt: Number(parsed.updatedAt) || 0,
    lastAutoAt: Number(parsed.lastAutoAt) || 0,
    lastAuto: parsed.lastAuto && typeof parsed.lastAuto === 'object' ? parsed.lastAuto : null,
    autoCursor: Number(parsed.autoCursor) || 0,
    autoSeen: parsed.autoSeen && typeof parsed.autoSeen === 'object' && !Array.isArray(parsed.autoSeen) ? parsed.autoSeen : {},
  };
}

function saveState(state, storePath = DEFAULT_STORE) {
  const fp = storePath || DEFAULT_STORE;
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const next = { ...state, updatedAt: Date.now() };
  const text = JSON.stringify(next, null, 2) + '\n';
  let durable = null;
  try { durable = require('./secret-fields').writeFileDurable; } catch (_) {}
  if (typeof durable === 'function') durable(fp, text);
  else {
    const tmp = `${fp}.tmp.${process.pid}.${Math.random().toString(36).slice(2, 6)}`;
    const fd = fs.openSync(tmp, 'w', 0o600);
    try { fs.writeSync(fd, text, 0, 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(tmp, fp);
  }
  try { fs.chmodSync(fp, 0o600); } catch (_) {}
  return next;
}

function setAutoCurate(enabled, storePath = DEFAULT_STORE) {
  const st = loadState(storePath);
  st.autoCurate = Boolean(enabled);
  if (st.autoCurate) st.enabled = true;
  return saveState(st, storePath);
}

function stripUntrustedFromUserText(text) {
  let s = String(text || '');
  s = s.replace(/<untrusted\b[^>]*>[\s\S]*?<\/untrusted>/gi, ' ');
  s = s.replace(/<tool_use>[\s\S]*?<\/tool_use>/gi, ' ');
  s = s.replace(/<tool_result>[\s\S]*?<\/tool_result>/gi, ' ');
  return s.replace(/\s+/g, ' ').trim();
}

function extractUserOnlyMessages(convs = []) {
  const out = [];
  for (const c of Array.isArray(convs) ? convs : []) {
    if (!c) continue;
    const convId = c.id || '';
    const msgs = Array.isArray(c.messages) ? c.messages : [];
    for (const m of msgs) {
      if (!m || m.role !== 'user') continue;
      const raw = typeof m.content === 'string'
        ? m.content
        : Array.isArray(m.content)
          ? m.content.map((b) => (typeof b === 'string' ? b : (b && b.text) || '')).join(' ')
          : '';
      const clean = stripUntrustedFromUserText(raw);
      if (clean.length >= 6) {
        out.push({
          convId,
          msgId: m.id || '',
          text: clean,
          ts: m.ts || Date.now(),
        });
      }
    }
  }
  return out;
}

function normWs(s) {
  return String(s || '').replace(/\s+/g, ' ').trim();
}

function verifyVerbatimQuote(quote, userText) {
  const q = normWs(quote);
  const t = normWs(userText);
  if (!q || q.length < 6 || !t) return false;
  return t.includes(q);
}

function isSensitiveContent(text) {
  const s = String(text || '');
  if (!s) return false;
  if (API_PREFIX_RE.test(s) || PRIVATE_KEY_RE.test(s)) return true;
  // Hunt 58: the full token list shared with the skill extractor (AKIA…, xox?-, github_pat_, glpat-, npm_, hf_,
  // JWTs, Stripe sk_live_…). A key the curator kept would be injected into every later prompt.
  try { if (require('./skill-extractor').containsKeyToken(s)) return true; } catch (_) {}
  if (/\b\d{3}-\d{2}-\d{4}\b/.test(s)) return true; // SSN
  if (/\b(?:password|passwd|secret_key|private_key|api[_ ]?key|bearer\s+[a-z0-9._-]{10,}|credit\s*card|cvv)\b/i.test(s)) return true;
  if (/\b(?:diagnosed\s+with|prescription\s+for|medical\s+record|ssn)\b/i.test(s)) return true;
  return false;
}

function heuristicExtractFacts(userMessages, existingActive = []) {
  const facts = [];
  const patterns = [
    { area: 'preferences', re: /\b(?:i\s+(?:always|usually|strongly)?\s*prefer|please\s+always|never\s+use|always\s+use|keep\s+my)\b[^.!?\n]{6,140}[.!?]?/i },
    { area: 'about', re: /\b(?:my\s+name\s+is|i\s+work\s+(?:at|on)|i\s+am\s+(?:a|an|building))\b[^.!?\n]{4,140}[.!?]?/i },
    { area: 'people', re: /\b(?:my\s+(?:teammate|colleague|manager|cofounder|partner)\s+[A-Z][a-z]+)\b[^.!?\n]{4,140}[.!?]?/i },
    { area: 'routines', re: /\b(?:every\s+(?:morning|day|week|monday|friday)|my\s+daily\s+routine)\b[^.!?\n]{5,140}[.!?]?/i },
    { area: 'lessons', re: /\b(?:remember\s+that|lesson\s+learned|do\s+not\s+forget\s+to)\b[^.!?\n]{5,140}[.!?]?/i },
  ];

  for (const um of userMessages) {
    const sentences = um.text.split(/(?<=[.!?])\s+|\n+/).map((x) => x.trim()).filter(Boolean);
    for (const sent of sentences) {
      for (const p of patterns) {
        if (p.re.test(sent) && sent.length >= 10 && sent.length <= 220) {
          const supersedes = existingActive
            .filter((e) => e.area === p.area && e.content.toLowerCase() !== sent.toLowerCase() && (
              (p.area === 'about' && /my name is/i.test(sent) && /my name is/i.test(e.content)) ||
              (p.area === 'preferences' && /prefer|always use/i.test(sent) && e.content.slice(0, 14).toLowerCase() === sent.slice(0, 14).toLowerCase())
            ))
            .map((e) => e.id);
          facts.push({
            area: p.area,
            content: sent,
            quote: sent,
            convId: um.convId,
            sourceMsgId: um.msgId,
            replaces: supersedes,
          });
          break;
        }
      }
    }
  }
  return facts;
}

let curateChain = Promise.resolve();
function curateFromConversations(opts = {}) {
  const run = curateChain.then(() => curateFromConversationsInner(opts));
  curateChain = run.catch(() => {});
  return run;
}

async function curateFromConversationsInner({
  convs = [],
  storePath = DEFAULT_STORE,
  chatFn = null,
  provider = null,
} = {}) {
  const state = loadState(storePath);
  const userMsgs = extractUserOnlyMessages(convs);
  if (!userMsgs.length) return { ok: true, added: 0, archived: 0, rejected: 0, entries: state.entries };

  const activeExisting = state.entries.filter((e) => !e.archived);
  let candidates = [];

  if (typeof chatFn === 'function' || (provider && (provider.apiKey || provider.oauthAccount || provider.baseUrl || provider.provider === 'ollama'))) {
    const invoke = chatFn || require('./helper-lane').chatFnFor('memory-curate');
    const prompt = [
      'Extract durable user memories from ONLY the USER MESSAGES below.',
      'Rules:',
      '1. Classify area cleanly: about | preferences | people | routines | lessons.',
      '2. Every fact MUST copy a verbatim substring quote from the cited sourceMsgId message.',
      '3. NEVER include passwords, API keys, secrets, SSNs, or medical info.',
      '4. If a new fact obsoletes an existing entry, list its id in "replaces": ["..."].',
      'Return strict JSON: {"facts":[{"area":"preferences","content":"...","quote":"exact verbatim quote","convId":"...","sourceMsgId":"...","replaces":[]}]}',
      '',
      'EXISTING ACTIVE ENTRIES:',
      JSON.stringify(activeExisting.slice(0, 30).map((e) => ({ id: e.id, area: e.area, content: e.content }))),
      '',
      'USER MESSAGES:',
      JSON.stringify(userMsgs.slice(-40)),
    ].join('\n');

    try {
      const res = await invoke({ provider, messages: [{ role: 'user', content: prompt }], maxTokens: 1600 });
      const txt = String((res && res.content) || '').trim();
      const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(txt);
      const cand = fence ? fence[1].trim() : txt;
      const start = cand.indexOf('{');
      const end = cand.lastIndexOf('}');
      const parsed = JSON.parse(start >= 0 && end > start ? cand.slice(start, end + 1) : cand);
      if (Array.isArray(parsed.facts)) candidates = parsed.facts;
    } catch (_) {
      candidates = heuristicExtractFacts(userMsgs, activeExisting);
    }
  } else {
    candidates = heuristicExtractFacts(userMsgs, activeExisting);
  }

  let added = 0;
  let archived = 0;
  let rejected = 0;
  // The model call above can take seconds: apply this run's changes to a FRESH read so edits and
  // deletes made meanwhile (Memory page, another run) are not undone.
  const fresh = loadState(storePath);
  state.entries = fresh.entries;
  Object.assign(state, { enabled: fresh.enabled, autoCurate: fresh.autoCurate, lastAutoAt: fresh.lastAutoAt, lastAuto: fresh.lastAuto });

  for (const c of candidates) {
    if (!c || !c.content || !c.quote) { rejected++; continue; }
    const area = AREAS.includes(String(c.area || '').toLowerCase()) ? String(c.area).toLowerCase() : 'lessons';
    const content = normWs(c.content);
    const quote = normWs(c.quote);
    if (isSensitiveContent(content) || isSensitiveContent(quote)) { rejected++; continue; }

    // Verify quote against the cited user message (or any user message cleanly — NEVER assistant/untrusted)
    const cited = c.sourceMsgId
      ? userMsgs.find((u) => u.msgId === c.sourceMsgId && (!c.convId || u.convId === c.convId))
      : null;
    const matchedMsg = cited && verifyVerbatimQuote(quote, cited.text)
      ? cited
      : userMsgs.find((u) => verifyVerbatimQuote(quote, u.text));

    if (!matchedMsg) {
      rejected++;
      continue;
    }

    const dup = state.entries.find((e) => !e.archived && normWs(e.content).toLowerCase() === content.toLowerCase());
    if (dup) continue;

    const id = 'mem_' + crypto.createHash('sha256').update(`${area}:${content}:${quote}`).digest('hex').slice(0, 12);
    if (Array.isArray(c.replaces) && c.replaces.length) {
      for (const oldId of c.replaces) {
        const old = state.entries.find((e) => e.id === oldId && !e.archived);
        if (old) {
          old.archived = true;
          old.replacedBy = id;
          old.updatedAt = Date.now();
          archived++;
        }
      }
    }

    state.entries.unshift({
      id,
      area,
      content,
      quote,
      convId: matchedMsg.convId,
      sourceMsgId: matchedMsg.msgId,
      archived: false,
      replacedBy: null,
      ts: matchedMsg.ts || Date.now(),
      updatedAt: Date.now(),
    });
    added++;
  }

  saveState(state, storePath);
  return { ok: true, added, archived, rejected, entries: state.entries, state };
}

function updateCuratedEntry(id, patch = {}, storePath = DEFAULT_STORE) {
  const st = loadState(storePath);
  const idx = st.entries.findIndex((e) => e.id === id);
  if (idx < 0) return { ok: false, error: 'Entry not found' };
  const nextArea = patch.area && AREAS.includes(patch.area) ? patch.area : st.entries[idx].area;
  const nextContent = patch.content != null ? normWs(patch.content) : st.entries[idx].content;
  if (isSensitiveContent(nextContent)) return { ok: false, error: 'Sensitive credentials/PII cannot be stored in curated memory' };
  st.entries[idx] = { ...st.entries[idx], area: nextArea, content: nextContent, updatedAt: Date.now() };
  saveState(st, storePath);
  return { ok: true, entry: st.entries[idx], state: st };
}

function deleteCuratedEntry(id, storePath = DEFAULT_STORE) {
  const st = loadState(storePath);
  const prev = st.entries.length;
  st.entries = st.entries.filter((e) => e.id !== id);
  saveState(st, storePath);
  return { ok: true, removed: st.entries.length !== prev, state: st };
}

function formatCuratedPromptBlock(storePath = DEFAULT_STORE) {
  const st = loadState(storePath);
  const active = st.entries.filter((e) => !e.archived);
  if (!active.length) return '';
  return '# Curated User Memory (quote-verified)\n' +
    active.slice(0, 40).map((e) => `- [${e.area}] ${e.content}`).join('\n');
}

// Item 46e: Auto-Curate in the background. When the switch is on, at most every 6 hours, read the
// user's own messages from chats updated since the last run (the first run looks back 7 days, at
// most 20 chats), curate them like Curate Now (quote-checked, replacing what they obsolete), and
// prune notes that were replaced more than 90 days ago.
const AUTO_EVERY_MS = 6 * 3600 * 1000;
const AUTO_BATCH = 20; // chats read per automatic run
const FIRST_LOOKBACK_MS = 7 * 24 * 3600 * 1000;
const PRUNE_AFTER_MS = 90 * 24 * 3600 * 1000;

function autoCurateStatus(storePath = DEFAULT_STORE, now = Date.now()) {
  const st = loadState(storePath);
  return { on: st.autoCurate, lastAutoAt: st.lastAutoAt || 0, lastAuto: st.lastAuto, nextAt: st.autoCurate ? Math.max(now, (st.lastAutoAt || 0) + AUTO_EVERY_MS) : null };
}

async function runAutoCurate({ listConvs, getConv, provider = null, chatFn = null, now = Date.now(), storePath = DEFAULT_STORE, force = false } = {}) {
  const st = loadState(storePath);
  if (!st.autoCurate) return { ok: true, skipped: 'off' };
  if (!force && st.lastAutoAt && now - st.lastAutoAt < AUTO_EVERY_MS) return { ok: true, skipped: 'not due', nextAt: st.lastAutoAt + AUTO_EVERY_MS };
  // Hunt 58: the read position is its own cursor, advanced only by a run that succeeded and only over the chats it
  // actually read. `lastAutoAt` (when the last run happened) used to double as the cursor, so a failed run, or a
  // run that read only 20 of more changed chats, skipped those messages for good.
  const cursor = st.autoCursor || st.lastAutoAt || now - FIRST_LOOKBACK_MS;
  const seen = { ...(st.autoSeen || {}) }; // chat id -> updated_at already read (a run that hit the batch cap)
  const sinceFor = (id) => Math.max(cursor, Number(seen[id]) || 0);
  let res = { ok: true, added: 0, archived: 0, rejected: 0 };
  let used = 0;
  const read = []; // [chat id, updated_at] of every chat this run read
  let more = false;
  let pendingMax = 0;
  try {
    const rows = (await listConvs({ limit: 300 })) || [];
    // Oldest change first, so a capped batch never jumps over an earlier chat.
    const pending = rows.filter((r) => r && !r.archived && Number(r.updated_at) > sinceFor(r.id))
      .sort((a, b) => Number(a.updated_at) - Number(b.updated_at));
    pendingMax = pending.reduce((m, r) => Math.max(m, Number(r.updated_at) || 0), 0);
    const batch = pending.slice(0, AUTO_BATCH);
    more = pending.length > batch.length;
    const convs = [];
    for (const r of batch) {
      const since = sinceFor(r.id);
      const c = await getConv(r.id);
      read.push([r.id, Number(r.updated_at) || 0]);
      if (!c || !Array.isArray(c.messages)) continue;
      const messages = c.messages.filter((m) => m && (!m.ts || Number(m.ts) > since));
      if (messages.some((m) => m.role === 'user')) convs.push({ ...c, messages });
    }
    used = convs.length;
    if (used) res = await curateFromConversations({ convs, provider, chatFn, storePath });
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }
  const st2 = loadState(storePath);
  if (res.ok !== false) {
    if (!more) {
      st2.autoCursor = Math.max(cursor, pendingMax);
      st2.autoSeen = {};
    } else {
      const next = { ...seen };
      for (const [id, at] of read) next[id] = Math.max(Number(next[id]) || 0, at);
      for (const k of Object.keys(next)) if (!(Number(next[k]) > cursor)) delete next[k];
      st2.autoCursor = cursor;
      st2.autoSeen = next;
    }
  } else {
    st2.autoCursor = cursor; // stays where it was (and no longer falls back to lastAutoAt, set just below)
    st2.autoSeen = seen;
  }
  const before = st2.entries.length;
  st2.entries = st2.entries.filter((e) => !(e && e.archived && Number(e.updatedAt || e.ts || 0) < now - PRUNE_AFTER_MS));
  st2.lastAutoAt = now;
  st2.lastAuto = { at: now, chats: used, added: res.added || 0, archived: res.archived || 0, rejected: res.rejected || 0, pruned: before - st2.entries.length, error: res.ok === false ? clipErr(res.error) : '' };
  const saved = saveState(st2, storePath);
  return { ...res, chats: used, more, pruned: st2.lastAuto.pruned, state: saved };
}

function clipErr(s) { const t = String(s || ''); return t.length > 200 ? t.slice(0, 199) + '…' : t; }

module.exports = {
  runAutoCurate,
  autoCurateStatus,
  AUTO_EVERY_MS,
  AREAS,
  loadState,
  saveState,
  setAutoCurate,
  stripUntrustedFromUserText,
  extractUserOnlyMessages,
  verifyVerbatimQuote,
  isSensitiveContent,
  curateFromConversations,
  updateCuratedEntry,
  deleteCuratedEntry,
  formatCuratedPromptBlock,
};
