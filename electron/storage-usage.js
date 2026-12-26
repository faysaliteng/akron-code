'use strict';
// Settings → Storage: how much disk Akron uses, by kind, with safe clean-ups.
//
// Two roots: ~/.autobot (Akron's own data) and Electron's userData folder
// (Application Support/Akron Code on macOS: CLI runtimes,
// Chromium caches). Sizes are summed with lstat and never follow symlinks,
// so a runtime's `current` link is not counted twice.
//
// Clean-ups only touch things that are safe to lose: Chromium's HTTP/code
// cache, files left by interrupted installs, old log reports and previous CLI
// versions kept for rollback. Chats, sessions, checkpoints and settings are
// shown, never removed here.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

async function sizeOf(p, budget = { left: 400000 }) {
  let st;
  try { st = await fsp.lstat(p); } catch (_) { return { bytes: 0, files: 0, exists: false }; }
  if (!st.isDirectory()) return { bytes: st.isSymbolicLink() ? 0 : st.size, files: st.isFile() ? 1 : 0, exists: true };
  let bytes = 0;
  let files = 0;
  const stack = [p];
  while (stack.length && budget.left > 0) {
    const dir = stack.pop();
    let ents = [];
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { continue; }
    for (const e of ents) {
      budget.left -= 1;
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { stack.push(full); continue; }
      try { const s = await fsp.lstat(full); bytes += s.size; files += 1; } catch (_) { /* vanished */ }
    }
  }
  return { bytes, files, exists: true, partial: budget.left <= 0 };
}

async function listDirs(p) {
  try { return (await fsp.readdir(p, { withFileTypes: true })).filter((e) => e.isDirectory() && !e.isSymbolicLink()).map((e) => e.name); } catch (_) { return []; }
}

async function removeIfExists(p) {
  try { await fsp.rm(p, { recursive: true, force: true }); return true; } catch (_) { return false; }
}

/**
 * @param {object} o
 * @param {string} [o.home]
 * @param {string} o.userData  Electron app.getPath('userData')
 * @param {() => object} [o.getSession]  Electron session.defaultSession (for clearCache)
 * @param {() => number} [o.now]
 */
function createStorageUsage(o = {}) {
  const home = o.home || os.homedir();
  const autobot = path.join(home, '.autobot');
  const ud = o.userData || '';
  const now = typeof o.now === 'function' ? o.now : () => Date.now();
  const runtimesDir = ud ? path.join(ud, 'runtimes') : '';
  const leftoverDirs = [runtimesDir && path.join(runtimesDir, '.tmp')].filter(Boolean);

  const A = (rel, label) => ({ path: path.join(autobot, rel), label });
  const U = (rel, label) => (ud ? { path: path.join(ud, rel), label } : null);

  // One home per folder; anything not listed lands in "Other Akron data".
  const GROUPS = [
    {
      id: 'chats', label: 'Chats & agent history', color: 'blue', folder: autobot,
      note: 'Conversations, sessions, checkpoints, chat images and agent run records. Never removed here.',
      items: [
        A('akron.db', 'Chat database'), A('akron.db.wal.jsonl', 'Chat database journal'), A('sessions', 'Sessions'),
        A('spills', 'Long tool outputs'), A('checkpoints', 'Checkpoints'), A('structured', 'Compacted history'),
        A('teams', 'Teams'), A('agent-runs', 'Agent run records'), A('agents', 'Agents'), A('indexes', 'Code indexes'),
        A('media-cache', 'Chat images & screenshots'),
      ],
    },
    {
      id: 'runtimes', label: 'CLI runtimes', color: 'orange', folder: runtimesDir,
      note: 'Claude Code, Codex, Gemini, Antigravity, Grok, Kimi, Copilot and Cursor CLIs. The version in use stays; earlier ones are kept for rollback.',
      dynamic: 'runtimes',
      items: [A('runtimes', 'Older CLI copies (~/.autobot/runtimes)')],
    },
    {
      id: 'tools', label: 'IDE tools', color: 'teal', folder: autobot,
      note: 'REA, the IDE’s own extensions, and Git, Python, Node.js, the video tools and language servers fetched for a job. Those can be removed in Runtimes & Updates.',
      items: [U('rea', 'REA (reverse engineering)'), A('parts', 'Fetched tools (Git, Python, Node.js…)'), A('ide-extensions', 'IDE extensions'), A('extensions', 'Akron extensions')].filter(Boolean),
      exclude: leftoverDirs,
    },
    {
      id: 'browser', label: 'Browser data', color: 'purple', folder: autobot,
      note: 'The Browser Bot’s own browser profile and the in-app browser’s sign-ins and site data.',
      items: [A('browser-bot-profile-brave', 'Browser Bot profile'), U('Partitions', 'In-app browser data')].filter(Boolean),
    },
    {
      id: 'caches', label: 'Caches, logs & leftovers', color: 'gray', folder: ud || autobot, cleanable: true,
      note: 'Safe to clear: Akron rebuilds caches as needed. Leftovers are files from installs that were interrupted.',
      items: [
        U('Cache', 'Web cache'), U('Code Cache', 'Script cache'), U('GPUCache', 'GPU cache'),
        U('DawnWebGPUCache', 'WebGPU cache'), U('DawnGraphiteCache', 'Graphics cache'),
        A('logs', 'Logs'), A('doctor', 'Doctor reports'),
        ...leftoverDirs.map((p) => ({ path: p, label: 'Interrupted CLI installs', leftover: true })),
      ].filter(Boolean),
    },
  ];

  async function runtimeItems() {
    if (!runtimesDir) return [];
    const out = [];
    for (const id of await listDirs(runtimesDir)) {
      if (id === '.tmp') continue;
      const dir = path.join(runtimesDir, id);
      const cur = await currentVersion(dir);
      const versions = (await listDirs(dir)).filter((n) => /^\d/.test(n));
      out.push({ path: dir, label: id, versions: versions.length, current: cur, previous: versions.filter((v) => cur && v !== cur) });
    }
    return out;
  }

  async function currentVersion(dir) {
    try { const t = (await fsp.readFile(path.join(dir, 'current.ptr'), 'utf8')).trim(); if (t) return t; } catch (_) { /* no ptr */ }
    try { return path.basename(await fsp.readlink(path.join(dir, 'current'))); } catch (_) { return ''; }
  }

  async function scan() {
    const budget = { left: 600000 };
    const groups = [];
    const counted = new Set();
    for (const g of GROUPS) {
      const items = [...g.items];
      if (g.dynamic === 'runtimes') items.unshift(...(await runtimeItems()));
      const rows = [];
      let bytes = 0;
      for (const it of items) {
        const s = await sizeOf(it.path, budget);
        let b = s.bytes;
        for (const ex of g.exclude || []) if (ex.startsWith(it.path + path.sep)) b -= (await sizeOf(ex, budget)).bytes;
        counted.add(it.path);
        if (!s.exists) continue;
        b = Math.max(0, b);
        bytes += b;
        rows.push({ label: it.label, path: it.path, bytes: b, files: s.files, leftover: !!it.leftover, versions: it.versions, current: it.current, previous: it.previous });
      }
      rows.sort((a, b) => b.bytes - a.bytes);
      groups.push({ id: g.id, label: g.label, color: g.color, note: g.note, cleanable: !!g.cleanable, bytes, items: rows });
    }
    // Everything else under ~/.autobot (settings, memory, MCP registry, …).
    let other = 0;
    try {
      for (const e of await fsp.readdir(autobot, { withFileTypes: true })) {
        const p = path.join(autobot, e.name);
        if (counted.has(p)) continue;
        other += (await sizeOf(p, budget)).bytes;
      }
    } catch (_) { /* no ~/.autobot */ }
    groups.push({ id: 'other', label: 'Other Akron data', color: 'slate', note: 'Settings, memory, MCP and plugin registries, workflows. Never removed here.', cleanable: false, bytes: other, items: [] });
    const total = groups.reduce((n, g) => n + g.bytes, 0);
    const leftovers = groups.find((g) => g.id === 'caches').items.filter((i) => i.leftover).reduce((n, i) => n + i.bytes, 0);
    const previousRuntimes = groups.find((g) => g.id === 'runtimes').items.reduce((n, i) => n + ((i.previous && i.previous.length) ? 1 : 0), 0);
    return { ok: true, total, groups, leftovers, previousRuntimes, scannedAt: now(), partial: budget.left <= 0, roots: { autobot, userData: ud } };
  }

  /** Remove entries in the install temp folders older than `minAgeMs` (never one that may still be in use). */
  async function sweepLeftovers(minAgeMs = HOUR) {
    let freed = 0;
    let removed = 0;
    for (const dir of leftoverDirs) {
      let ents = [];
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { continue; }
      for (const e of ents) {
        const p = path.join(dir, e.name);
        let st;
        try { st = await fsp.lstat(p); } catch (_) { continue; }
        if (now() - st.mtimeMs < minAgeMs) continue;
        const s = await sizeOf(p);
        if (await removeIfExists(p)) { freed += s.bytes; removed += 1; }
      }
    }
    return { freed, removed };
  }

  async function sweepOldLogs(maxAgeMs = 14 * DAY) {
    let freed = 0;
    for (const dir of [path.join(autobot, 'logs', 'reports'), path.join(autobot, 'doctor')]) {
      let ents = [];
      try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (_) { continue; }
      for (const e of ents) {
        const p = path.join(dir, e.name);
        let st;
        try { st = await fsp.lstat(p); } catch (_) { continue; }
        if (now() - st.mtimeMs < maxAgeMs) continue;
        const s = await sizeOf(p);
        if (await removeIfExists(p)) freed += s.bytes;
      }
    }
    return { freed };
  }

  async function removePreviousRuntimes() {
    let freed = 0;
    let removed = 0;
    for (const it of await runtimeItems()) {
      if (!it.current) continue; // can't tell which one is in use: leave it alone
      for (const v of it.previous) {
        const p = path.join(it.path, v);
        const s = await sizeOf(p);
        if (await removeIfExists(p)) { freed += s.bytes; removed += 1; }
      }
    }
    return { freed, removed };
  }

  async function clean(what) {
    if (what === 'caches') {
      let before = 0;
      const ses = typeof o.getSession === 'function' ? o.getSession() : null;
      const cacheDirs = ['Cache', 'Code Cache'].map((n) => ud && path.join(ud, n)).filter(Boolean);
      for (const d of cacheDirs) before += (await sizeOf(d)).bytes;
      if (ses) {
        try { await ses.clearCache(); } catch (_) { /* ignore */ }
        try { if (typeof ses.clearCodeCaches === 'function') await ses.clearCodeCaches({}); } catch (_) { /* ignore */ }
      }
      let after = 0;
      for (const d of cacheDirs) after += (await sizeOf(d)).bytes;
      const left = await sweepLeftovers(HOUR);
      const logs = await sweepOldLogs();
      return { ok: true, freed: Math.max(0, before - after) + left.freed + logs.freed };
    }
    if (what === 'leftovers') { const r = await sweepLeftovers(HOUR); return { ok: true, freed: r.freed, removed: r.removed }; }
    if (what === 'previous-runtimes') { const r = await removePreviousRuntimes(); return { ok: true, freed: r.freed, removed: r.removed }; }
    return { ok: false, error: 'Unknown clean-up' };
  }

  /** Only folders this module reports can be opened. */
  async function folderFor(target) {
    const g = GROUPS.find((x) => x.id === target);
    if (g && g.folder) return g.folder;
    if (target === 'root') return autobot;
    const res = await scan();
    for (const grp of res.groups) for (const it of grp.items) if (it.path === target) return it.path;
    return '';
  }

  return { scan, clean, sweepLeftovers, folderFor, _groups: GROUPS };
}

module.exports = { createStorageUsage, sizeOf, HOUR, DAY };
