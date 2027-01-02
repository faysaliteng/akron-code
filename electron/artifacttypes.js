'use strict';
// Akron Code: the two kinds of page that the assistant can build as a whole
// document, `design` (boards on one canvas) and `slides` (a deck to page
// through).
//
// Each kind says its name, its description, its sign and colour, what its page
// may use (`capabilities`) and the switches a person can turn off. For every
// capability the answer `enabled` is worked out from what this app really has:
// one that is missing here says `enabled: false` with the reason.
//
// Everything is pure: no Electron, no fs. Callers pass the current settings and
// the connected MCP servers in, so this is unit-testable in isolation.

// The number of this description. It goes up when a field changes its meaning.
const CONTRACT = '1';

const TYPES = {
  design: {
    schemaVersion: 1,
    key: 'design',
    title: 'Design',
    description: 'One wide board for everything you want to look at first: pages of a site, app screens, sketches, posters, ads, cards. Every piece is a working page of its own, and they lie side by side.',
    contract: CONTRACT,
    favicon: '\u{1F3A8}', // 🎨
    icon: 'Palette',
    tint: 'violet',
    capabilities: {
      downloads: {},
      artifact: {},
      comments: { composerOnly: true, customAnchors: true },
      room: {},
      db: { rules: [{ path: '', write: 'admin' }] },
      assets: {},
      user: { scopes: ['profile'] },
      paste: {},
      flags: {
        keys: [
          'toolbar_below',
          'page_icons',
          'page_inspector',
          'design_board_links',
          'design_ask_before_paste',
          'design_steady_fade',
          'design_first_page_first',
          'design_read_when_ready',
          'design_scripts_last',
          'design_themes',
        ],
      },
    },
    aliases: ['canvas', 'artboard', 'artboards', 'wireframe', 'mockup', 'design-canvas'],
  },
  slides: {
    schemaVersion: 1,
    key: 'slides',
    title: 'Slides',
    description: 'A talk in slides, wide or 4:3: show it full screen, page through it, save it as a file.',
    contract: CONTRACT,
    favicon: '\u{1F4FD}\uFE0F', // 📽️
    icon: 'Slides',
    tint: 'yellow',
    capabilities: {
      downloads: {},
      artifact: {},
      comments: { composerOnly: true, customAnchors: true },
      room: {},
      db: { rules: [{ path: '', write: 'admin' }, { path: 'notes', read: 'admin', write: 'admin' }] },
      assets: {},
      user: { scopes: ['profile'] },
      mcp: { servers: [{ server: 'Google Drive', tools: ['create_file', 'gdrive_upload'] }] },
      flags: {
        keys: [
          'toolbar_below',
          'page_icons',
          'page_inspector',
          'slides_read_when_ready',
          'slides_by_phone',
          'slides_to_google',
          'slides_from_decks',
          'slides_themes',
        ],
      },
    },
    aliases: ['deck', 'presentation', 'presentations', 'ppt', 'deck-canvas'],
  },
};

// The switches had other names up to 1.9.0. A choice saved under an old name is
// written under the new one the first time it is read (renameFlags).
const OLD_FLAGS = {
  appifact_bottom_toolbar: 'toolbar_below',
  appifact_icon_set: 'page_icons',
  appifact_inspector_v1: 'page_inspector',
  design_artboards_at_address: 'design_board_links',
  design_cross_canvas_paste_confirm: 'design_ask_before_paste',
  design_fixed_fade_wait: 'design_steady_fade',
  design_index_read_first: 'design_first_page_first',
  design_no_early_reads: 'design_read_when_ready',
  design_no_script_preload: 'design_scripts_last',
  design_theme_tab: 'design_themes',
  slides_no_early_reads: 'slides_read_when_ready',
  slides_phone_remote: 'slides_by_phone',
  slides_send_to_google_slides: 'slides_to_google',
  slides_source_decks: 'slides_from_decks',
  slides_theme_tab: 'slides_themes',
};

// Accent per tint name — used by the renderer for the artifact tab dot and the
// type badge. Kept here so the UI never hard-codes a colour per type.
const TINTS = {
  violet: { color: '#8b7bf5', ink: '#efeaff' },
  yellow: { color: '#e0b64a', ink: '#2a2313' },
  emerald: { color: '#10b981', ink: '#06211a' },
  green: { color: '#4f9a6a', ink: '#eaf7ef' },
};

// Which surface implements which capability, and how. `implemented` is a fact
// about this codebase.
const CAPABILITY_SURFACES = {
  downloads: { implemented: true, note: 'Export HTML / MD, Save .html per artboard, Print to PDF' },
  artifact: { implemented: true, note: 'Opens in its own window, embeds in chat and in the Artifacts panel' },
  comments: { implemented: true, note: 'Composer-only pins with custom x/y anchors, persisted per artifact' },
  room: { implemented: false, note: 'collaboration rooms are not part of Akron Code' },
  db: { implemented: true, note: 'Edits persist locally under ~/.autobot/artifact-edits.json (local owner is admin)' },
  assets: { implemented: true, note: 'Artboard/slide HTML renders in a sandboxed iframe' },
  user: { implemented: true, note: 'local account profile (name + initials) is exposed to the frame' },
  paste: { implemented: false, note: 'cross-canvas paste is not implemented' },
  mcp: { implemented: true, note: 'Slides → Google Drive via a connected MCP server (create_file / gdrive_upload)' },
};

const norm = (language) => String(language == null ? '' : language).trim().toLowerCase();

// Deep copy so a caller that mutates a returned manifest cannot poison the
// registry for the next caller.
function clone(v) {
  return typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v));
}

/** Resolve an artifact language to its type key: 'design' | 'slides' | null. */
function keyFor(language) {
  const l = norm(language);
  if (!l) return null;
  if (TYPES[l]) return l;
  for (const key of Object.keys(TYPES)) {
    if ((TYPES[key].aliases || []).includes(l)) return key;
  }
  return null;
}

/**
 * The saved switches with their names of today. Returns null when no old name
 * is there, else the new object to save. A choice already saved under the new
 * name wins over the old one.
 */
function renameFlags(saved) {
  const src = saved && typeof saved === 'object' ? saved : {};
  const old = Object.keys(OLD_FLAGS).filter((name) => Object.prototype.hasOwnProperty.call(src, name));
  if (!old.length) return null;
  const out = { ...src };
  for (const name of old) {
    if (out[OLD_FLAGS[name]] === undefined) out[OLD_FLAGS[name]] = src[name];
    delete out[name];
  }
  return out;
}

/**
 * Resolve every declared switch to a boolean. All are on; a person may turn one
 * off in `~/.autobot/settings.json` under `flags`.
 */
function resolveFlags(key, overrides) {
  const t = TYPES[key];
  if (!t) return {};
  const src = renameFlags(overrides) || (overrides && typeof overrides === 'object' ? overrides : {});
  const out = {};
  for (const name of t.capabilities.flags.keys) {
    out[name] = src[name] === undefined ? true : Boolean(src[name]);
  }
  return out;
}

/**
 * Decide whether the MCP capability is usable right now. `installed` is a list
 * of `{ name, tools: string[] }` for connected servers. A server entry from the
 * manifest is available when a connected server matches its name and exposes at
 * least one of the declared tools.
 */
function resolveMcp(declared, installed) {
  const servers = (declared && declared.servers) || [];
  const list = Array.isArray(installed) ? installed : [];
  // Compare loose names: "Google Drive", "google-drive" and "gdrive" style ids
  // all reduce to the same slug, so a server id is matched as well as a label.
  const slug = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]+/g, '');
  const resolved = servers.map((s) => {
    const target = slug(s.server);
    const hit = target && list.find((m) => {
      if (!m) return false;
      const name = slug(m.name);
      const id = slug(m.id);
      return (name && (name === target || name.includes(target))) || (id && (id === target || id.includes(target)));
    });
    const have = (hit && Array.isArray(hit.tools) ? hit.tools : []).map((x) => String(x));
    const matched = (s.tools || []).filter((t) => have.includes(t));
    return {
      server: s.server,
      tools: s.tools || [],
      connected: Boolean(hit),
      matched,
      available: Boolean(hit) && matched.length > 0,
    };
  });
  return { servers: resolved, available: resolved.some((s) => s.available) };
}

/**
 * Build the capability report for a type.
 * ctx: { flags, installed, profile }
 */
function resolveCapabilities(key, ctx) {
  const t = TYPES[key];
  if (!t) return null;
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  const flags = resolveFlags(key, c.flags);
  const out = {};
  for (const name of Object.keys(t.capabilities)) {
    if (name === 'flags') continue;
    const surface = CAPABILITY_SURFACES[name] || { implemented: false, note: 'not implemented' };
    const declared = clone(t.capabilities[name]);
    const entry = { declared, implemented: Boolean(surface.implemented), note: surface.note, enabled: Boolean(surface.implemented) };
    if (name === 'mcp') {
      const mcp = resolveMcp(declared, c.installed);
      entry.servers = mcp.servers;
      entry.enabled = Boolean(surface.implemented) && mcp.available;
      if (!mcp.available) entry.reason = 'no connected server exposes the declared tools';
    }
    if (name === 'user') {
      const who = c.profile && typeof c.profile === 'object' ? c.profile : null;
      entry.profile = who ? { name: String(who.name || ''), avatar: String(who.avatar || '') } : null;
      entry.enabled = Boolean(who && (who.name || who.avatar));
      if (!entry.enabled) entry.reason = 'no local profile configured';
    }
    if (!entry.enabled && !entry.reason) entry.reason = surface.note;
    out[name] = entry;
  }
  return { flags, capabilities: out };
}

/** The whole description of a kind, with its switches and capabilities worked out. */
function manifest(language, ctx) {
  const key = keyFor(language);
  if (!key) return null;
  const t = TYPES[key];
  const resolved = resolveCapabilities(key, ctx);
  const tint = TINTS[t.tint] || TINTS.emerald;
  return {
    schemaVersion: t.schemaVersion,
    key: t.key,
    title: t.title,
    description: t.description,
    contract: t.contract,
    favicon: t.favicon,
    icon: t.icon,
    tint: t.tint,
    tintColor: tint.color,
    tintInk: tint.ink,
    capabilities: clone(t.capabilities),
    resolved,
  };
}

/**
 * The small shape the renderer needs for a tab / header: no capability report,
 * just identity plus the one flag that changes the surface.
 */
function uiMeta(language, ctx) {
  const m = manifest(language, ctx);
  if (!m) return null;
  return {
    key: m.key,
    title: m.title,
    description: m.description,
    favicon: m.favicon,
    icon: m.icon,
    tint: m.tint,
    tintColor: m.tintColor,
    tintInk: m.tintInk,
    contract: m.contract,
    themes: Boolean(m.resolved.flags[`${m.key}_themes`]),
    mcp: m.resolved.capabilities.mcp ? m.resolved.capabilities.mcp.servers : [],
  };
}

/** Window / document title for a canvas artifact: "Landing — Design". */
function windowTitle(language, name) {
  const m = uiMeta(language);
  const base = String(name == null ? '' : name).trim();
  if (!m) return base || 'Artifact';
  // A caller that only knows the frame type (the artifacts list passes the type
  // title when there is no label) would otherwise produce "Design — Design".
  if (!base || base.toLowerCase() === m.title.toLowerCase()) return m.title;
  return `${base} — ${m.title}`;
}

/**
 * The single title rule shared by a canvas document and its window/tab strip.
 * `name` is whatever the calling surface knows (often nothing), `parsedTitle`
 * is what the canvas builder derived from the content. A name that is merely
 * the frame type counts as no name, and a builder that already appended the
 * type title is stripped first, so "Design" + "Landing — Design" resolve to
 * "Landing — Design" rather than "Design — Design" or a bare "Design".
 */
function documentTitle(language, name, parsedTitle) {
  const m = uiMeta(language);
  const base = String(name == null ? '' : name).trim();
  const derived = String(parsedTitle == null ? '' : parsedTitle).trim();
  if (!m) return base || derived || 'Artifact';
  const strip = (s) => {
    const esc = m.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return String(s).replace(new RegExp('\\s*[—–-]\\s*' + esc + '$', 'i'), '').trim();
  };
  const given = base && base.toLowerCase() !== m.title.toLowerCase() ? base : '';
  const chosen = strip(given || derived);
  return chosen && chosen.toLowerCase() !== m.title.toLowerCase() ? `${chosen} — ${m.title}` : m.title;
}

/**
 * A data: URL favicon for the type emoji, so an artifact window shows 🎨 / 📽️
 * in its tab strip.
 */
function faviconDataUri(language) {
  const m = uiMeta(language);
  if (!m) return '';
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">` +
    `<text x="32" y="46" font-size="46" text-anchor="middle" font-family="Apple Color Emoji,'Segoe UI Emoji','Noto Color Emoji',sans-serif">${m.favicon}</text></svg>`;
  return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
}

/** Convenience for the Artifact tool's own manifest (list of supported types). */
function list() {
  return Object.keys(TYPES).map((k) => {
    const t = TYPES[k];
    return { key: t.key, title: t.title, description: t.description, favicon: t.favicon, tint: t.tint, contract: t.contract };
  });
}

module.exports = {
  CONTRACT,
  TYPES,
  TINTS,
  CAPABILITY_SURFACES,
  keyFor,
  renameFlags,
  resolveFlags,
  resolveMcp,
  resolveCapabilities,
  manifest,
  uiMeta,
  windowTitle,
  documentTitle,
  faviconDataUri,
  list,
};
