'use strict';
// Gates for renderer -> main IPC calls that could silently weaken safety (re-hunt 8). Script running in a
// compromised main window can call any exposed IPC handler, so a handler that LOOSENS safety (turns the sandbox
// off, widens the network policy, moves to a more permissive mode, adds allow rules, approves a folder's hooks)
// first asks through a native dialog drawn by the main process, which page script cannot click. Tightening
// changes go through without a question. The dialog is injectable so tests never open a window.
const fs = require('fs');
const os = require('os');
const path = require('path');
const sameFile = require('./same-file');

// ---------------------------------------------------------------- native confirmation

const TEXT = {
  en: { swoopdiveTitle: 'SwoopDive asks', swoopdive: 'SwoopDive is about to do something that needs your approval. Allow it?', title: 'Confirm a safety change', message: 'This would turn off or loosen a safety setting. Allow it?', trust: "Allow this folder's project items?", allow: 'Allow', cancel: 'Cancel' },
  de: { swoopdiveTitle: 'SwoopDive fragt', swoopdive: 'SwoopDive möchte etwas tun, das Ihre Zustimmung braucht. Erlauben?', title: 'Sicherheitsänderung bestätigen', message: 'Damit würde eine Sicherheitseinstellung abgeschaltet oder gelockert. Erlauben?', trust: 'Projekt-Elemente dieses Ordners erlauben?', allow: 'Erlauben', cancel: 'Abbrechen' },
  es: { swoopdiveTitle: 'SwoopDive pregunta', swoopdive: 'SwoopDive va a hacer algo que necesita tu aprobación. ¿Permitirlo?', title: 'Confirmar un cambio de seguridad', message: 'Esto desactivaría o relajaría un ajuste de seguridad. ¿Permitirlo?', trust: '¿Permitir los elementos del proyecto de esta carpeta?', allow: 'Permitir', cancel: 'Cancelar' },
  fr: { swoopdiveTitle: 'SwoopDive demande', swoopdive: 'SwoopDive va faire quelque chose qui demande votre accord. Autoriser ?', title: 'Confirmer une modification de sécurité', message: 'Cela désactiverait ou assouplirait un réglage de sécurité. Autoriser ?', trust: 'Autoriser les éléments de projet de ce dossier ?', allow: 'Autoriser', cancel: 'Annuler' },
  hi: { swoopdiveTitle: 'SwoopDive पूछता है', swoopdive: 'SwoopDive कुछ ऐसा करने वाला है जिसके लिए आपकी मंज़ूरी चाहिए। अनुमति दें?', title: 'सुरक्षा बदलाव की पुष्टि करें', message: 'इससे कोई सुरक्षा सेटिंग बंद या ढीली हो जाएगी। अनुमति दें?', trust: 'इस फ़ोल्डर के प्रोजेक्ट आइटम की अनुमति दें?', allow: 'अनुमति दें', cancel: 'रद्द करें' },
  bn: { swoopdiveTitle: 'SwoopDive জিজ্ঞাসা করছে', swoopdive: 'SwoopDive এমন কিছু করতে যাচ্ছে যার জন্য আপনার অনুমোদন দরকার। অনুমতি দেবেন?', title: 'নিরাপত্তা পরিবর্তন নিশ্চিত করুন', message: 'এতে একটি নিরাপত্তা সেটিং বন্ধ বা শিথিল হবে। অনুমতি দেবেন?', trust: 'এই ফোল্ডারের প্রকল্পের আইটেমগুলিকে অনুমতি দেবেন?', allow: 'অনুমতি দিন', cancel: 'বাতিল' },
  ar: { swoopdiveTitle: 'SwoopDive يسأل', swoopdive: 'SwoopDive على وشك القيام بشيء يحتاج إلى موافقتك. هل تسمح؟', title: 'تأكيد تغيير أمني', message: 'سيؤدي هذا إلى إيقاف إعداد أمني أو تخفيفه. هل تسمح به؟', trust: 'هل تسمح بعناصر المشروع في هذا المجلد؟', allow: 'سماح', cancel: 'إلغاء' },
  'zh-CN': { swoopdiveTitle: 'SwoopDive 请求确认', swoopdive: 'SwoopDive 将执行需要您批准的操作。是否允许？', title: '确认安全更改', message: '这会关闭或放宽某项安全设置。是否允许?', trust: '允许此文件夹中的项目内容?', allow: '允许', cancel: '取消' },
};
function strings() {
  let loc = 'en';
  try { loc = String(require('electron').app.getLocale() || 'en'); } catch (_) { /* tests and plain Node: English */ }
  if (TEXT[loc]) return TEXT[loc];
  const base = loc.split(/[-_]/)[0].toLowerCase();
  if (base === 'zh') return TEXT['zh-CN'];
  return TEXT[base] || TEXT.en;
}

const DETAIL_LIMIT = 4000;
/** Dangerous-first order: a removed deny rule, then a looser permission mode, then everything else (order kept). */
const dangerRank = (l) => (/no longer blocks|emptied \(/.test(l) ? 0 : /^(Default permission mode|Permission mode)/.test(l) ? 1 : 2);
/** The dialog's detail text: lines sorted most dangerous first and fitted to `limit`. Never drops a change silently: it
 *  ends with "N more changes not shown", and a single line that does not fit is cut with a "… (N more characters)" marker. */
function buildDetail(lines, limit = DETAIL_LIMIT) {
  const all = lines.map((l) => noInvisible(l));
  const sorted = all.map((l, i) => [l, i]).sort((x, y) => dangerRank(x[0]) - dangerRank(y[0]) || x[1] - y[1]).map((x) => x[0]);
  const out = [];
  let used = 0;
  for (let i = 0; i < sorted.length; i++) {
    const left = sorted.length - i - 1;
    const footer = left ? `\n${left} more changes not shown \u2014 review in Settings` : '';
    const room = limit - used - (out.length ? 1 : 0);
    let l = sorted[i];
    if (l.length + footer.length <= room) { out.push(l); used += l.length + (out.length > 1 ? 1 : 0); continue; }
    // This line (plus the note for the rest) does not fit: show what fits only if nothing is shown yet.
    const notShown = sorted.length - i;
    if (!out.length) { l = clip(l, Math.max(200, limit - 120)); out.push(l); const rest = notShown - 1; return rest ? `${l}\n${rest} more changes not shown \u2014 review in Settings` : l; }
    return `${out.join('\n')}\n${notShown} more changes not shown \u2014 review in Settings`;
  }
  return out.join('\n');
}

let dialogOverride = null;
/** Tests: replace the native box. fn({ title, message, detail, buttons }) -> true to allow (or { response }). */
function setDialog(fn) { dialogOverride = typeof fn === 'function' ? fn : null; }

/**
 * Ask in a native main-process box. Default button is Cancel. Returns true only on the Allow button.
 * `kind` is 'safety' (default) or 'trust'. `lines` are the exact changes, one per line.
 */
async function confirm(event, { kind = 'safety', lines = [], signal = null } = {}) {
  const t = strings();
  const opts = {
    type: kind === 'swoopdive' ? 'question' : 'warning',
    title: kind === 'swoopdive' ? t.swoopdiveTitle : t.title,
    message: kind === 'trust' ? t.trust : kind === 'swoopdive' ? t.swoopdive : t.message,
    detail: buildDetail(lines),
    buttons: [t.cancel, t.allow],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  // Hunt 45: an AbortSignal closes the box as if Cancel was chosen (Electron; not for a parentless box on macOS,
  // where the caller ignores the late answer instead). Without a sender the box has no parent window.
  if (signal && typeof signal.addEventListener === 'function') {
    if (signal.aborted) return false;
    opts.signal = signal;
  }
  try {
    if (dialogOverride) {
      const r = await dialogOverride({ ...opts, kind, lines: lines.slice() });
      return r === true || (r && typeof r === 'object' && r.response === 1);
    }
    const { dialog, BrowserWindow } = require('electron');
    let win = null;
    try { win = event && event.sender ? BrowserWindow.fromWebContents(event.sender) : null; } catch (_) { win = null; }
    const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
    return !!r && r.response === 1;
  } catch (_) {
    return false; // when in doubt, do not loosen
  }
}

// ---------------------------------------------------------------- what a settings patch loosens

const MODE_RANK = { plan: 0, planMode: 0, manual: 1, default: 1, ask: 1, acceptEdits: 2, auto: 3, bypass: 4, bypassPermissions: 4, yolo: 4 };
const modeRank = (m, dflt) => (m === undefined || m === null || m === '' ? dflt : (Object.prototype.hasOwnProperty.call(MODE_RANK, m) ? MODE_RANK[m] : 4));
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const list = (v) => (Array.isArray(v) ? v.map(String) : (typeof v === 'string' && v.trim() ? [v.trim()] : []));
const added = (a, b) => list(b).filter((x) => !list(a).includes(x));
const removed = (a, b) => list(a).filter((x) => !list(b).includes(x));
const get = (o, p) => p.split('.').reduce((x, k) => (isObj(x) ? x[k] : undefined), o);

// Booleans where `true` is the safe value (turning them false loosens) and where `false` is safe.
const SAFE_WHEN_TRUE = ['sandbox.enabled', 'sandbox.failIfUnavailable', 'sandbox.filesystem.allowManagedReadPathsOnly', 'sandbox.network.allowManagedDomainsOnly',
  'autoReview', 'browserBotConfirmPay', 'browserBotConfirmPayment', 'confirmPayClicks', 'confirmPurchases', 'confirmBeforePay', 'requireApproval', 'trustFolders'];
const SAFE_WHEN_FALSE = ['network.allowAllUnixSockets', 'sandbox.credentials.allowPlaintextInject', 'autoApproveAgentTools', 'skipPermissions', 'dangerouslySkipPermissions', 'allowAllTools'];
const ALLOW_LISTS = ['network.allowedDomains', 'sandbox.network.allowedDomains', 'network.allowUnixSockets', 'network.allowMachLookup', 'sandbox.filesystem.allowRead', 'sandbox.filesystem.allowWrite', 'permissions.allow', 'permissions.additionalDirectories'];
// Lists where EMPTY means "no restriction" (sandbox.js: an empty allow-list allows everything): emptying one loosens,
// and giving an empty one its first entry tightens (no prompt). Adding to a non-empty one loosens like any allow-list.
const EMPTY_MEANS_OPEN = ['network.allowedDomains', 'sandbox.network.allowedDomains', 'sandbox.filesystem.allowRead', 'sandbox.filesystem.allowWrite'];
const DENY_LISTS = ['network.deniedDomains', 'sandbox.network.deniedDomains', 'sandbox.filesystem.denyRead', 'sandbox.filesystem.denyWrite', 'permissions.deny', 'permissions.ask'];

// The value the app really uses when a key is missing, null or '' (sandbox.js DEFAULTS: every sandbox protection is
// off until set; every other protection in the list is on; permission mode falls back to 'auto').
const isBlank = (v) => v === undefined || v === null || v === '';
const effectiveOn = (o, k) => { const v = get(o, k); return isBlank(v) ? !k.startsWith('sandbox.') : !!v; };
const effectiveOff = (o, k) => { const v = get(o, k); return isBlank(v) ? false : !!v; };

/** What store.setSettings(patch) saves: a TOP-LEVEL merge, so a patched object replaces the saved one whole. */
function mergeSettings(cur, patch) { return { ...(isObj(cur) ? cur : {}), ...(isObj(patch) ? patch : {}) }; }

/** Human-readable list of what going from settings `cur` to `next` loosens (empty when it only tightens or is neutral).
 *  Both sides are compared by their EFFECTIVE value, so a missing, null or '' key in `next` counts as its default
 *  (setSettings({ sandbox: {} }) drops a saved { enabled: true } and the sandbox is off). Pass the FULL settings
 *  `next` would leave behind (see mergeSettings): a key absent from it counts as removed. */
const LINE_CAP = 300;
function loosenings(cur, next) {
  const out = [];
  cur = isObj(cur) ? cur : {};
  next = isObj(next) ? next : {};
  const mode = (o) => [o.permissionMode, get(o, 'permissions.defaultMode')];
  const [cm, cd] = mode(cur);
  const [nm, nd] = mode(next);
  if (modeRank(nm, 3) > modeRank(cm, 3)) out.push(`Permission mode: ${cm || 'auto'} -> ${nm}`);
  if (modeRank(nd, 3) > modeRank(cd, 3)) out.push(`Default permission mode: ${cd || 'auto'} -> ${nd}`);
  for (const k of SAFE_WHEN_TRUE) if (effectiveOn(cur, k) && !effectiveOn(next, k)) out.push(`${k}: on -> off`);
  for (const k of SAFE_WHEN_FALSE) if (!effectiveOff(cur, k) && effectiveOff(next, k)) out.push(`${k}: off -> on`);
  for (const k of ALLOW_LISTS) {
    const before = list(get(cur, k)); const after = list(get(next, k));
    if (EMPTY_MEANS_OPEN.includes(k)) {
      if (before.length && !after.length) { out.push(`${k}: emptied (an empty list allows everything)`); continue; }
      if (!before.length) continue; // the first entry on an empty list restricts: nothing is loosened
    }
    const a = added(before, after); if (a.length) out.push(`${k}: allows ${a.join(', ')}`);
  }
  for (const k of DENY_LISTS) { const r = removed(get(cur, k), get(next, k)); if (r.length) out.push(`${k}: no longer blocks ${r.join(', ')}`); }
  return out.map((l) => clip(l, LINE_CAP));
}

const EXPOSING_FEATURES = [
  ['remoteControl', 'opens the host and phone surface'],
  ['remoteServerEnabled', 'starts the host server a phone or another machine can reach'],
  ['bridges', 'starts the local bridge other tools connect to'],
  ['chrome', 'lets Akron drive a browser over its debug port'],
  ['buddy', 'allows device control'],
  ['extensions', 'runs extension code in a worker host'],
  ['developerMode', 'turns on developer-only consent shortcuts'],
  ['trustedFolders', 'pre-approves shell commands and file access in trusted folders'],
];

/** What store.setFeatures(patch) loosens (features.json is also a top-level merge). Effective values: autoReview is on
 *  unless exactly false, localOnly only when exactly true, autoApproveAgentTools off unless truthy, a net_<id> switch
 *  falls back to that connection's own default. */
function featureLoosenings(cur, patch) {
  const out = [];
  cur = isObj(cur) ? cur : {};
  let coerce = (o) => o;
  try { coerce = require('./store').coerceFeatures || coerce; } catch (_) { /* store unavailable: compare raw */ }
  cur = coerce(cur);
  const next = mergeSettings(cur, coerce(isObj(patch) ? patch : {})); // like setFeatures: coerce the patch first, so an unknown word keeps the saved value
  if (!cur.autoApproveAgentTools && next.autoApproveAgentTools) out.push('autoApproveAgentTools: off -> on (computer use and self-made tools run without asking)');
  if (cur.autoReview !== false && next.autoReview === false) out.push('autoReview: on -> off (risky actions are no longer reviewed first)');
  if (cur.localOnly === true && next.localOnly !== true) out.push('localOnly: on -> off (optional connections may reach the network again)');
  // Features that open the machine to a phone, another host, a browser debug port, device control or extra code.
  const truthy = (v) => !!v;
  for (const [k, why] of EXPOSING_FEATURES) {
    if (!truthy(cur[k]) && truthy(next[k])) out.push(`${k}: off -> on (${why})`);
  }
  let defs = [];
  try { defs = require('./net-policy').CONNECTIONS || []; } catch (_) { /* no defaults known */ }
  for (const c of defs) {
    const key = 'net_' + c.id;
    const on = (o) => (typeof o[key] === 'boolean' ? o[key] : c.def === true);
    if (!on(cur) && on(next)) out.push(`${key}: off -> on (${c.label})`);
  }
  return out;
}

/** Turn "cur -> next" (a full replacement) into a patch featureLoosenings understands: keys gone from next are undefined. */
function replacementPatch(cur, next) {
  const patch = { ...(isObj(next) ? next : {}) };
  for (const k of Object.keys(isObj(cur) ? cur : {})) if (!(k in patch)) patch[k] = undefined;
  return patch;
}

/** True when `requested` is a more permissive permission mode than `saved` (a missing mode is 'auto'). */
function modeLoosens(saved, requested) { return modeRank(requested, 3) > modeRank(saved, 3); }

const SCRIPT_PREVIEW = 600;
/** The dialog line for a setup script: invisible characters dropped, blank lines and long runs of spaces collapsed (so padding
 *  cannot push the payload out of view), cut at 600 characters with "… (N more characters, M more lines)" and a plain warning. */
function setupScriptLine(script) {
  const norm = noInvisible(script).replace(/\r\n?/g, '\n').replace(/[ \t]{3,}/g, ' ').replace(/(\n[ \t]*)+\n/g, '\n').trim();
  if (norm.length <= SCRIPT_PREVIEW) return `Setup script for new workspaces of this project (it runs shell commands):\n${norm}`;
  const shown = norm.slice(0, SCRIPT_PREVIEW);
  const rest = norm.slice(SCRIPT_PREVIEW);
  const moreLines = (rest.match(/\n/g) || []).length + (shown.endsWith('\n') ? 0 : 0);
  return `Setup script for new workspaces of this project (it runs shell commands). WARNING: the script is longer than this preview; only the first ${SCRIPT_PREVIEW} of ${norm.length} characters are shown and ALL of it will run:\n${shown}\n\u2026 (${rest.length} more characters, ${moreLines} more lines)`;
}

/** Lines to confirm before projects:setSettings saves: a new/changed setup script (it runs in new workspaces), changed
 *  env, or a per-project permission mode looser than the saved one (or, with none saved, the global mode). [] = no ask. */
function projectSettingsLines(project, incoming, globalMode) {
  const cur = (project && project.settings) || {};
  const src = isObj(incoming) ? incoming : {};
  const lines = [];
  if ('setupScript' in src) {
    const next = String(src.setupScript == null ? '' : src.setupScript);
    if (next.trim() && next !== String(cur.setupScript || '')) lines.push(setupScriptLine(next));
  }
  if ('env' in src && isObj(src.env)) {
    const pick = (o) => strMap(Object.fromEntries(Object.entries(isObj(o) ? o : {}).filter(([k]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k))));
    if (pick(src.env) !== pick(cur.env)) {
      const ents = Object.entries(src.env);
      lines.push(`Environment variables for this project's workspaces: ${ents.slice(0, 20).map(([k, v]) => `${flat(k, 40)}=${flat(v, 100)}`).join(', ') || '(none)'}${ents.length > 20 ? ` (and ${ents.length - 20} more)` : ''}`);
    }
  }
  if ('permissions' in src && src.permissions) {
    const base = cur.permissions || (typeof globalMode === 'function' ? globalMode() : globalMode) || 'auto';
    if (modeLoosens(base, String(src.permissions))) lines.push(`Permission mode "${src.permissions}" for new chats of this project, which is more permissive than "${base}".`);
  }
  return lines;
}

// ---------------------------------------------------------------- MCP servers the window may start

// Characters that draw nothing or reorder what is drawn: bidi controls, zero-width and other invisible format characters.
const INVISIBLE = /[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u206f\ufeff\ufff9-\ufffb]/g;
const noInvisible = (v) => String(v == null ? '' : v).replace(INVISIBLE, '');
/** Cut `s` to `n` characters and, when something was cut, say how much ("… (N more characters)"). Never cuts silently. */
function clip(s, n) {
  s = String(s);
  if (s.length <= n) return s;
  let end = n;
  const c = s.charCodeAt(end - 1);
  if (c >= 0xd800 && c <= 0xdbff) end -= 1; // do not split a surrogate pair
  return `${s.slice(0, end)}\u2026 (${s.length - end} more characters)`;
}
const flat = (v, n = 200) => clip(noInvisible(v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim(), n);
const strMap = (o) => JSON.stringify(Object.entries(isObj(o) ? o : {}).map(([k, v]) => [String(k), String(v)]).sort((a, b) => (a[0] < b[0] ? -1 : 1)));
const MCP_FREE_KEYS = new Set(['name', 'serverId', 'initTimeoutMs']);
const stable = (v) => (Array.isArray(v) ? `[${v.map(stable).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}` : JSON.stringify(v === undefined ? null : v));
const mcpTransport = (c) => String(c.transport || c.type || (c.url != null ? 'http' : 'stdio')).toLowerCase();
/** The saved server a window config stands for -> { name, def } or null. Every field the window sent (except its
 *  name, serverId and init timeout) must equal the saved definition, unknown keys included; a field the window left
 *  out is simply taken from the saved one. Callers connect with `def`, never with the window's own object. */
function mcpResolveSaved(cfg, servers) {
  if (!isObj(cfg) || !isObj(servers)) return null;
  const keys = Object.keys(cfg).filter((k) => !MCP_FREE_KEYS.has(k) && cfg[k] !== undefined);
  for (const [name, def] of Object.entries(servers)) {
    if (!isObj(def) || (def.url == null && !def.command)) continue;
    if (def.url != null && def.command) continue; // ambiguous saved entry: always ask
    if (cfg.url == null && !cfg.command) continue;
    if (mcpTransport(cfg) !== mcpTransport(def)) continue;
    let same = true;
    for (const k of keys) {
      if (k === 'transport' || k === 'type') continue; // compared above (stdio is implied by a command)
      if (k === 'headers' || k === 'env') { if (strMap(cfg[k]) !== strMap(def[k])) { same = false; break; } continue; }
      if (k === 'args') { if (stable(Array.isArray(cfg.args) ? cfg.args.map(String) : null) !== stable(Array.isArray(def.args) ? def.args.map(String) : [])) { same = false; break; } continue; }
      if (k === 'url' || k === 'command' || k === 'cwd') { if (String(cfg[k]) !== String(def[k] == null ? '' : def[k])) { same = false; break; } continue; }
      if (stable(cfg[k]) !== stable(def[k])) { same = false; break; }
    }
    if (!same) continue;
    // The window must name what it connects to: a url or command of its own that equals the saved one.
    if (def.url != null ? String(cfg.url) !== String(def.url) : String(cfg.command || '') !== String(def.command)) continue;
    return { name, def };
  }
  return null;
}
function mcpMatchesSaved(cfg, servers) { return !!mcpResolveSaved(cfg, servers); }
/** The config to hand to mcp.connect for a saved match: the SAVED definition, plus the window's name/serverId/timeout. */
function mcpSavedConnectConfig(cfg, hit) {
  const out = { ...hit.def, name: (isObj(cfg) && cfg.name) || hit.name, transport: mcpTransport(hit.def) };
  delete out.type;
  if (isObj(cfg) && cfg.serverId != null) out.serverId = cfg.serverId;
  if (isObj(cfg) && Number.isFinite(cfg.initTimeoutMs)) out.initTimeoutMs = cfg.initTimeoutMs;
  return out;
}
const PLAIN_ARG = /^[\w@%+=:,./~-]+$/;
/** One argument as the user must read it: plain tokens as they are, anything else JSON-quoted (so spaces, quotes and
 *  control characters are visible), cut with a marker at 500 characters. */
function quoteArg(x) {
  const t = noInvisible(x);
  if (PLAIN_ARG.test(t) && t.length <= 500) return t;
  const head = t.slice(0, 500);
  const more = t.length - head.length;
  return JSON.stringify(head).replace(/[\u2028\u2029]/g, (ch) => '\\u' + ch.charCodeAt(0).toString(16)) + (more ? ` \u2026 (${more} more characters)` : '');
}
/** Lines naming where a URL really goes: the parsed host (and user name, which can imitate a host) first, then the full URL. */
function urlLines(label, url) {
  const raw = noInvisible(url).trim();
  let who = 'not a valid address';
  try {
    const u = new URL(raw);
    let user = u.username;
    try { user = decodeURIComponent(u.username); } catch (_) { /* malformed %-escape: show it as sent */ }
    who = `${u.host || '(none)'}${u.username ? ` (user name given: ${flat(user, 100)})` : ''}`;
  } catch (_) { /* leave "not a valid address" */ }
  const full = clip(JSON.stringify(raw).slice(1, -1), 2000);
  return [`Connects to host: ${flat(who, 300)}`, `${label}${full}`];
}
function mcpLines(cfg) {
  const c = isObj(cfg) ? cfg : {};
  if (c.url != null && !c.command) return ['An MCP server at this address would be connected:', ...urlLines('', c.url)];
  const args = (Array.isArray(c.args) ? c.args : []).map(quoteArg).join(' ');
  const env = Object.entries(isObj(c.env) ? c.env : {}).slice(0, 20).map(([k, v]) => `${flat(k, 40)}=${flat(quoteArg(v), 600)}`).join(', ');
  return ['This command would be started on your computer as an MCP server:', clip(`${noInvisible(c.command || '')} ${args}`.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim(), 2000), ...(c.cwd ? [`In the folder: ${flat(c.cwd, 500)}`] : []), ...(c.url != null ? ['Also given an address:', ...urlLines('', c.url)] : []), ...(env ? [`With environment variables: ${env}`] : [])];
}

// ---------------------------------------------------------------- write targets that are always refused

const CASE_INSENSITIVE = process.platform === 'darwin' || process.platform === 'win32';
function realish(p, depth = 0) {
  let cur = path.resolve(String(p));
  // A dangling link (its target does not exist yet) cannot be realpath'd: follow it by hand.
  try {
    if (depth < 8 && fs.lstatSync(cur).isSymbolicLink()) return realish(path.resolve(path.dirname(cur), fs.readlinkSync(cur)), depth + 1);
  } catch (_) { /* not a link, or missing */ }
  const rest = [];
  for (let i = 0; i < 64; i++) {
    try { return path.join(fs.realpathSync(cur), ...rest.reverse()); } catch (_) { /* climb to an existing parent */ }
    const up = path.dirname(cur);
    if (up === cur) break;
    rest.push(path.basename(cur));
    cur = up;
  }
  return path.resolve(String(p));
}
const norm = (p) => { const s = String(p).replace(/\\/g, '/'); return process.platform === 'darwin' ? sameFile.foldLetters(s) : CASE_INSENSITIVE ? s.toLowerCase() : s; };

const HOME_FILES = ['.zshrc', '.zshenv', '.zprofile', '.zlogin', '.zlogout', '.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile', '.cshrc', '.tcshrc', '.kshrc', '.config/fish/config.fish', '.claude.json', '.claude/settings.json', '.claude/settings.local.json',
  '.gitconfig', '.config/git/config', '.config/git/attributes', '.config/git/ignore', '.bash_aliases', '.npmrc', '.pypirc', '.netrc', '.docker/config.json',
  // Config files that name a program the tool runs (hunt 58): AWS credential_process, kubeconfig exec plugins,
  // GitHub CLI aliases ("!" shell aliases) and its credential/host settings.
  '.aws/config', '.aws/credentials', '.kube/config', '.config/gh/hosts.yml', '.config/gh/config.yml'];
const HOME_DIRS = ['.config/fish/conf.d', '.config/fish/functions', 'Library/LaunchAgents', 'Library/LaunchDaemons', '.config/systemd', '.config/autostart', '.claude/hooks', '.ssh'];
const ABS_DIRS = ['/Library/LaunchAgents', '/Library/LaunchDaemons', '/etc/systemd', '/etc/cron.d', '/etc/profile.d'];
const AKRON_FILES = ['settings.json', 'settings.local.json', 'features.json', 'orchestrator.json', 'hooks.json', 'project-trust.json', 'extra-folders.json', 'managed-settings.json', 'mcp.json', 'mcp-servers.json', '.mcp.json', 'claude_desktop_config.json'];
const AKRON_DIRS = ['hooks', 'custom-tools'];

/** '' when the write is fine, else the reason it is always refused from the app window. */
// Windows quietly ignores trailing dots and spaces on every path segment and treats "name::$DATA" / "name:stream" as
// the same file: fold those away before comparing.
function foldWinTricks(p) {
  let s = String(p).replace(/\\/g, '/');
  s = s.replace(/::\$[A-Za-z_]+/gi, '');
  const drive = /^[A-Za-z]:/.test(s) ? s.slice(0, 2) : '';
  const body = s.slice(drive.length).split('/').map((seg) => { const i = seg.indexOf(':'); return (i > 0 ? seg.slice(0, i) : seg).replace(/[. ]+$/, (m) => (/^\.+$/.test(seg) ? m : '')); });
  return drive + body.join('/');
}
/** Every name under which the lists above may know the target, and `linked`: it is a second name of a file in one of those
 *  folders or of a hook or the config of a repository around it (same-file.js). Throws when that cannot be told. */
function allNames(target) {
  const memo = new Map();
  const written = path.resolve(String(target)); const real = realish(target);
  if (sameFile.hidesName(written, memo)) throw new Error('it does not say which file it is');
  const homeDir = os.homedir(); const akronDir = process.env.AUTOBOT_HOME || path.join(homeDir, '.autobot');
  const files = [...HOME_FILES.map((f) => path.join(homeDir, f)), ...AKRON_FILES.map((f) => path.join(akronDir, f))];
  const dirs = [...HOME_DIRS.map((d) => path.join(homeDir, d)), ...AKRON_DIRS.map((d) => path.join(akronDir, d)), ...ABS_DIRS];
  const byId = sameFile.known([...files, ...dirs].flatMap((x) => [path.resolve(x), realish(x)]), memo);
  const forms = [written, real, sameFile.spelled(real)];
  const here = sameFile.look(written, memo);
  return {
    names: [...new Set([...forms, ...forms.flatMap((f) => sameFile.otherNames(f, byId, memo))])],
    linked: sameFile.hasSecondName(here) && sameFile.isLinkedTo(here, dirs, sameFile.gitsAround(written, real)),
  };
}

let platformOverride = null;
function _setPlatform(p) { platformOverride = p || null; }
function protectedWriteReason(target) {
  try {
    const raw = String(target);
    const win = (platformOverride || process.platform) === 'win32';
    if (/^[\\/]{2}[?.][\\/]/.test(raw)) return 'device and extended-length (\\\\?\\, \\\\.\\) paths cannot be written from the app window';
    if (win && /[^:\\/]:[^\\/]/.test(raw.replace(/^[A-Za-z]:/, ''))) return 'alternate data streams cannot be written from the app window';
    target = win ? foldWinTricks(raw) : raw;
    const home = norm(realish(os.homedir()));
    const akron = norm(realish(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')));
    const homes = [home, norm(path.resolve(os.homedir()))];
    const { names, linked } = allNames(target);
    for (const t of names.map(norm)) {
      const base = t.split('/').pop();
      if (/\/\.git\/(?:.*\/)?hooks(\/|$)/.test(t) || /\/\.git\/hooks$/.test(t)) return 'Git hooks run commands, so they cannot be written from the app window';
      if (/\/\.git\/(?:modules\/.+\/)?config$/.test(t) || /\.git\/config\.worktree$/.test(t)) return 'the Git config can run programs, so it cannot be written from the app window';
      for (const h of homes) {
        if (HOME_FILES.some((f) => t === `${h}/${norm(f)}`)) return `a shell or tool start-up file (${base}) cannot be written from the app window`;
        if (t.startsWith(`${h}/.ssh/`)) return 'the SSH folder cannot be written from the app window';
        if (HOME_DIRS.some((d) => t.startsWith(`${h}/${norm(d)}/`) || t === `${h}/${norm(d)}`)) return 'a start-up or login-item folder cannot be written from the app window';
      }
      if (ABS_DIRS.some((d) => t.startsWith(`${norm(d)}/`))) return 'a system start-up folder cannot be written from the app window';
      if (/\/microsoft\/windows\/start menu\/programs\/startup\//i.test(t)) return 'the Windows Startup folder cannot be written from the app window';
      if (/(^|\/)(windowspowershell|powershell)\/[^/]*profile[^/]*\.ps1$/i.test(t) || /\/\.config\/powershell\/[^/]*profile[^/]*\.ps1$/i.test(t)) return 'a PowerShell profile cannot be written from the app window';
      if (t.startsWith(`${akron}/`) || t === akron) {
        const rel = t.slice(akron.length + 1);
        if (AKRON_FILES.some((f) => rel === norm(f)) || AKRON_DIRS.some((d) => rel === norm(d) || rel.startsWith(`${norm(d)}/`))) return "Akron's own settings, trust, hooks and server files cannot be written from the app window";
      }
    }
    if (linked) return 'the same file has a second name among the start-up files, hooks or settings, so it cannot be written from the app window';
  } catch (_) {
    return 'this path could not be checked';
  }
  return '';
}

module.exports = { setupScriptLine, buildDetail, clip, flat, quoteArg, urlLines, confirm, setDialog, loosenings, featureLoosenings, mergeSettings, replacementPatch, modeLoosens, modeRank, mcpMatchesSaved, mcpResolveSaved, mcpSavedConnectConfig, mcpLines, protectedWriteReason, _setPlatform, projectSettingsLines, strings, TEXT };
