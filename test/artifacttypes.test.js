'use strict';
require('./helpers/seal-home'); // sealed temp home (never the owner's real files)
// Tests for the two kinds of page artifact (electron/artifacttypes.js): `design`
// and `slides`, each with a sign, an icon, a colour, its capabilities and its
// switches, so that a refactor cannot silently drop one of them.

const t = require('../electron/artifacttypes');

let passed = 0;
let failed = 0;
const failures = [];
function ok(name, cond, detail) {
  if (cond) { passed++; console.log('  ok   ' + name); }
  else { failed++; failures.push(name + (detail ? ' — ' + detail : '')); console.log('  FAIL ' + name + (detail ? ' — ' + detail : '')); }
}

// ── identity ─────────────────────────────────────────────
const design = t.manifest('design', {});
ok('design schemaVersion 1', design.schemaVersion === 1);
ok('design key', design.key === 'design');
ok('design title', design.title === 'Design');
ok('design contract 1', design.contract === '1');
ok('design favicon 🎨', design.favicon === '\u{1F3A8}');
ok('design icon Palette', design.icon === 'Palette');
ok('design tint violet', design.tint === 'violet');
ok('design description says what it is', /side by side/.test(design.description));
ok('design flags: 10 keys', design.capabilities.flags.keys.length === 10);
ok('design flag design_themes', design.capabilities.flags.keys.includes('design_themes'));
ok('design db rule write admin', design.capabilities.db.rules[0].write === 'admin');
ok('design comments composerOnly', design.capabilities.comments.composerOnly === true);
ok('design comments customAnchors', design.capabilities.comments.customAnchors === true);
ok('design user scope profile', design.capabilities.user.scopes.includes('profile'));
ok('design has no mcp capability', design.capabilities.mcp === undefined);

const slides = t.manifest('slides', {});
ok('slides favicon 📽️', slides.favicon === '\u{1F4FD}\uFE0F');
ok('slides icon Slides', slides.icon === 'Slides');
ok('slides tint yellow', slides.tint === 'yellow');
ok('slides description says what it is', /in slides, wide or 4:3/.test(slides.description));
ok('slides flags: 8 keys', slides.capabilities.flags.keys.length === 8);
ok('slides flag slides_to_google', slides.capabilities.flags.keys.includes('slides_to_google'));
ok('slides db notes rule read admin', slides.capabilities.db.rules.some((r) => r.path === 'notes' && r.read === 'admin'));
ok('slides mcp server Google Drive', slides.capabilities.mcp.servers[0].server === 'Google Drive');
ok('slides mcp tools', slides.capabilities.mcp.servers[0].tools.join(',') === 'create_file,gdrive_upload');

// ── language resolution + aliases ────────────────────────────────────────────
ok('keyFor design', t.keyFor('design') === 'design');
ok('keyFor Design (case)', t.keyFor('  Design ') === 'design');
ok('alias canvas → design', t.keyFor('canvas') === 'design');
ok('alias artboard → design', t.keyFor('artboard') === 'design');
ok('alias deck → slides', t.keyFor('deck') === 'slides');
ok('alias presentation → slides', t.keyFor('presentation') === 'slides');
ok('non-canvas → null', t.keyFor('html') === null);
ok('empty → null', t.keyFor('') === null);
ok('manifest for unknown → null', t.manifest('javascript', {}) === null);

// ── flags: default on, local override off ────────────────────────────────────
const f1 = t.resolveFlags('design', {});
ok('flags default true', Object.values(f1).every((v) => v === true));
const f2 = t.resolveFlags('design', { design_themes: false });
ok('flags override off', f2.design_themes === false);
ok('flags leave others on', f2.design_steady_fade === true);
const f3 = t.resolveFlags('design', { not_a_flag: false });
ok('unknown flags ignored', !('not_a_flag' in f3));
ok('resolveFlags unknown type → {}', Object.keys(t.resolveFlags('nope', {})).length === 0);

// ── a choice saved under a name of 1.9.0 or older is kept, once under its new name ──
ok('nothing to rename → null', t.renameFlags({ design_themes: false }) === null && t.renameFlags(null) === null);
ok('old names are renamed, other keys stay', JSON.stringify(t.renameFlags({ slides_theme_tab: false, mine: 1 })) === '{"mine":1,"slides_themes":false}');
ok('a choice under the new name wins', JSON.stringify(t.renameFlags({ design_theme_tab: false, design_themes: true })) === '{"design_themes":true}');
ok('an old choice counts before it is saved anew', t.resolveFlags('slides', { slides_theme_tab: false }).slides_themes === false);

// ── capabilities: honest implemented verdicts ────────────────────────────────
const rc = t.resolveCapabilities('design', {});
ok('downloads enabled', rc.capabilities.downloads.enabled === true);
ok('artifact enabled', rc.capabilities.artifact.enabled === true);
ok('comments enabled', rc.capabilities.comments.enabled === true);
ok('assets enabled', rc.capabilities.assets.enabled === true);
ok('db enabled', rc.capabilities.db.enabled === true);
ok('room not implemented', rc.capabilities.room.enabled === false && /not part of Akron/.test(rc.capabilities.room.reason));
ok('paste not implemented', rc.capabilities.paste.enabled === false);
ok('user needs a profile', rc.capabilities.user.enabled === false);

const rcUser = t.resolveCapabilities('design', { profile: { name: 'Alex' } });
ok('user enabled with a profile', rcUser.capabilities.user.enabled === true);
ok('user profile surfaced', rcUser.capabilities.user.profile.name === 'Alex');
ok('user scope profile kept', rcUser.capabilities.user.declared.scopes.includes('profile'));

// ── mcp capability: needs a connected server exposing a declared tool ────────
const mcpNone = t.resolveCapabilities('slides', {});
ok('mcp off with no servers', mcpNone.capabilities.mcp.enabled === false);
ok('mcp reason present', /no connected server/.test(mcpNone.capabilities.mcp.reason || ''));
ok('mcp entry not connected', mcpNone.capabilities.mcp.servers[0].connected === false);

const mcpPartial = t.resolveCapabilities('slides', { installed: [{ name: 'Google Drive', tools: ['search_files', 'read_file'] }] });
ok('mcp partial: connected but no declared tool', mcpPartial.capabilities.mcp.servers[0].connected === true);
ok('mcp partial: still disabled', mcpPartial.capabilities.mcp.enabled === false);

const mcpOk = t.resolveCapabilities('slides', { installed: [{ name: 'Google Drive', tools: ['create_file', 'gdrive_upload'] }] });
ok('mcp ok: enabled', mcpOk.capabilities.mcp.enabled === true);
ok('mcp ok: matched tools', mcpOk.capabilities.mcp.servers[0].matched.join(',') === 'create_file,gdrive_upload');

const mcpId = t.resolveCapabilities('slides', { installed: [{ id: 'google-drive', name: '', tools: ['gdrive_upload'] }] });
ok('mcp matches by id too', mcpId.capabilities.mcp.enabled === true);

// ── uiMeta: what the renderer consumes ──────────────────────────────────────
const ui = t.uiMeta('design', {});
ok('uiMeta key', ui.key === 'design');
ok('uiMeta favicon', ui.favicon === '\u{1F3A8}');
ok('uiMeta tint colour', /^#[0-9a-f]{6}$/i.test(ui.tintColor));
ok('uiMeta themes on', ui.themes === true);
const uiOff = t.uiMeta('design', { flags: { design_themes: false } });
ok('uiMeta themes off', uiOff.themes === false);
ok('uiMeta null for html', t.uiMeta('html', {}) === null);

// ── window title + favicon data URL ────────────────────────────────────────
ok('windowTitle with name', t.windowTitle('design', 'Landing') === 'Landing — Design');
ok('windowTitle empty name', t.windowTitle('slides', '') === 'Slides');
ok('windowTitle non-canvas', t.windowTitle('html', 'page.html') === 'page.html');
const fav = t.faviconDataUri('design');
ok('faviconDataUri svg', /^data:image\/svg\+xml/.test(fav));
ok('faviconDataUri carries the emoji', decodeURIComponent(fav).includes('\u{1F3A8}'));
ok('faviconDataUri empty for html', t.faviconDataUri('html') === '');

// documentTitle: the one rule shared by the canvas document and the window tab.
ok('documentTitle prefers parsed name', t.documentTitle('design', '', 'Landing — Design') === 'Landing — Design');
ok('documentTitle treats a type name as no name', t.documentTitle('design', 'Design', 'Landing — Design') === 'Landing — Design');
ok('documentTitle names a caller label', t.documentTitle('slides', 'Q3 deck', '') === 'Q3 deck — Slides');
ok('documentTitle strips a duplicated type suffix', t.documentTitle('slides', 'Q3 deck — Slides', '') === 'Q3 deck — Slides');
ok('documentTitle falls back to the type title', t.documentTitle('slides', '', '') === 'Slides');
ok('documentTitle is type-name safe for unknown types', t.documentTitle('html', 'page.html', '') === 'page.html');

// ── list() ──────────────────────────────────────────────────────────────────
const all = t.list();
ok('list has 2 types', all.length === 2);
ok('list titles', all.map((x) => x.title).sort().join(',') === 'Design,Slides');
ok('list keeps favicon', all.every((x) => x.favicon && x.contract === '1'));

// ── purity: mutating a returned manifest must not poison the registry ───────
const m1 = t.manifest('design', {});
m1.capabilities.flags.keys.push('bogus');
m1.title = 'Hacked';
const m2 = t.manifest('design', {});
ok('registry not poisoned by title edit', m2.title === 'Design');
ok('registry not poisoned by flag edit', !m2.capabilities.flags.keys.includes('bogus'));

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { failures.forEach((f) => console.log(' - ' + f)); process.exit(1); }
