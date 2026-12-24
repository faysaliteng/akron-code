'use strict';
// Built-in Browser controller.
//
// The Browser pane in the renderer hosts one or more Electron <webview>s. The
// renderer drives the visible UI (omnibox, back/forward/reload, tabs,
// find-in-page) through the webview DOM API directly. This module keeps a
// reference to the ACTIVE guest WebContents so that (a) the agent tools in
// tools.js can control the same browser, (b) main-process handlers can query
// it, and (c) any model can drive the pane even when it has never been opened
// (ensureGuest asks the renderer to mount the pane and waits for registration).
// It mirrors the capability surface of Claude Desktop's browser relay locally.
let webContents = null;
try {
  if (process.versions && process.versions.electron) ({ webContents } = require('electron'));
} catch (_) {
  webContents = null;
}
const path = require('path');
const os = require('os');
const fs = require('fs');

let guest = null;        // active <webview> guest WebContents
let currentId = null;
let ensurePaneFn = null; // () => void — broadcasts "open the browser pane" to renderers
let tabCommandFn = null; // (cmd) => void — broadcasts a tab command to renderers
let tabsState = { tabs: [], activeId: null };

function setEnsurePane(fn) { ensurePaneFn = typeof fn === 'function' ? fn : null; }
function setTabCommand(fn) { tabCommandFn = typeof fn === 'function' ? fn : null; }

// URL Allow/Deny rules from the settings; null when no rule is set or the URL is allowed.
function ruleVerdict(u) {
  try {
    const s = require('./store').getSettings() || {};
    if (s.browserAllowUrls || s.browserDenyUrls) {
      const verdict = require('./browser-rules').evaluateBrowserUrlRule(u, {
        allowList: s.browserAllowUrls,
        denyList: s.browserDenyUrls,
      });
      if (!verdict.allowed) return verdict;
    }
  } catch (_) {}
  return null;
}

const guardedGuests = new WeakSet();
// Page-initiated navigations and redirects of the agent's guest must obey the same rules as loadURL.
function guardNavigation(wc) {
  if (!wc || guardedGuests.has(wc) || typeof wc.on !== 'function') return;
  guardedGuests.add(wc);
  const check = (ev, url) => {
    if (!/^https?:/i.test(String(url || ''))) return;
    if (ruleVerdict(String(url))) { try { ev.preventDefault(); } catch (_) {} }
  };
  wc.on('will-navigate', check);
  wc.on('will-redirect', check);
}

// `sender` is the webContents that sent the IPC: only a <webview> guest hosted by THAT renderer may
// become the agent's browser. Any other id (the main window, another window's guest) is refused, since
// executeJS/click/type would then run in a page with the full window.autobot API.
function register(id, sender) {
  if (!webContents) return false;
  const n = Number(id);
  if (!Number.isFinite(n)) return false;
  const wc = webContents.fromId(n);
  if (!wc) return false;
  try {
    if (typeof wc.getType !== 'function' || wc.getType() !== 'webview') return false;
    if (!sender || wc.hostWebContents !== sender) return false;
  } catch (_) { return false; }
  guest = wc;
  currentId = wc.id;
  guardNavigation(wc);
  return true;
}

function unregister(id) {
  const n = Number(id);
  if (guest && (id == null || guest.id === n)) { guest = null; currentId = null; }
  if (currentId === n) currentId = null;
  return true;
}

function getGuest() {
  if (guest && guest.isDestroyed()) { guest = null; currentId = null; }
  return guest;
}

function hasGuest() {
  return !!getGuest();
}

// Ask every renderer to open the Browser pane, then wait for a guest to
// register. Returns the guest WebContents or null on timeout.
async function ensureGuest(timeoutMs = 5000) {
  let g = getGuest();
  if (g) return g;
  // No renderer can mount a pane (headless / no window): fail fast rather than
  // blocking the agent loop for the full timeout on every browser tool call.
  if (!ensurePaneFn) return null;
  try { ensurePaneFn(); } catch (e) { /* ignore */ }
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    await new Promise((r) => setTimeout(r, 100));
    g = getGuest();
    if (g) return g;
  }
  return null;
}

// Turn a local path (absolute, ~-relative, relative-to-cwd) into a file:// URL,
// and — critically — resolve a DIRECTORY to the page inside it. Opening a folder
// in a webview shows a blank/blocked listing, which made a generated website
// look like it "was never made". Claude Desktop always lands on the entry page.
function localFileUrl(input, cwd) {
  const raw = String(input || '').trim();
  if (!raw) return null;
  let p = null;

  if (raw.startsWith('~')) {
    p = path.join(os.homedir(), raw.slice(1).replace(/^[/\\]+/, ''));
  } else if (/^file:\/\//i.test(raw)) {
    try { p = require('url').fileURLToPath(raw); } catch (_) { return null; }
  } else if (path.isAbsolute(raw)) {
    p = raw;
  } else {
    // Relative: only treat it as a local path when it actually exists in the
    // project folder, otherwise it is a bare hostname like "example.com".
    const cand = path.resolve(cwd || process.cwd(), raw);
    if (fs.existsSync(cand)) p = cand;
  }
  if (!p) return null;
  try { p = decodeURIComponent(p); } catch (_) {}

  let st = null;
  try { st = fs.statSync(p); } catch (_) { return null; }
  if (st.isDirectory()) {
    const candidates = ['index.html', 'index.htm', 'Index.html', 'README.html'];
    let found = null;
    for (const c of candidates) {
      const f = path.join(p, c);
      if (fs.existsSync(f)) { found = f; break; }
    }
    if (!found) {
      try {
        const html = fs.readdirSync(p).filter((f) => /\.(html?|svg)$/i.test(f)).sort()[0];
        if (html) found = path.join(p, html);
      } catch (_) {}
    }
    if (!found) return null;
    p = found;
  }
  try { return require('url').pathToFileURL(p).href; } catch (_) { return null; }
}

function normalizeUrlRaw(url, cwd) {
  url = String(url || '').trim();
  if (!url) return null;
  const local = localFileUrl(url, cwd);
  if (local) return local;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(url)) url = 'https://' + url;
  return url;
}

// The user typed or clicked this address (omnibox, a link in the app): the file it opens, and the folder it sits in,
// stay open to the browser pane for this session even while the agent drives it (see fileLoadPolicy below).
function normalizeUrl(url, cwd) {
  const u = normalizeUrlRaw(url, cwd);
  try { grantUserFile(u); } catch (_) {}
  return u;
}

// ---- Hunt 42: which local files the agent may open in the built-in browser ----
// browser_open / browser_navigate turned any absolute or ~ path into a file:// page the agent then read with
// browser_read / browser_js / browser_screenshot, past the read-path rules the Read tool obeys (only the key store
// was refused). Now an agent-opened file must pass the Read tool's own check (sandbox.isReadAllowed: credential
// store, sandbox deny/allow lists) and the Read deny rules, AND lie inside the project folder, a permitted
// additional directory, Akron's artifact/preview folders, or a file/folder the user opened in the pane.
// Once the agent has used the browser, the same check guards every file: load in the web view sessions (frames,
// images, embeds, page-initiated navigations), through window-security's file protocol handler.
const agentFiles = { engaged: false, workspaces: new Set(), grantedDirs: new Set(), grantedFiles: new Set() };

function realPathOf(p) {
  const r = path.resolve(String(p));
  try { return (fs.realpathSync.native || fs.realpathSync)(r); } catch (_) { return r; }
}
function sameOrInside(root, target) {
  const fold = (s) => (process.platform === 'linux' ? s : s.toLowerCase());
  const rel = path.relative(fold(root), fold(target));
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel));
}
function isFsRoot(p) { const r = path.resolve(String(p)); return path.dirname(r) === r; }
function usableWorkspace(cwd) {
  if (!cwd) return null;
  let w = String(cwd);
  if (w === '~' || w.startsWith('~/') || w.startsWith('~\\')) w = path.join(os.homedir(), w.slice(1));
  w = path.resolve(w);
  // A filesystem root is never a project folder: it would open every file on the disk.
  return isFsRoot(w) ? null : w;
}
function appFileRoots() {
  const home = process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot');
  return [path.join(home, 'artifacts')];
}
function isAppPreviewDir(target) {
  // preview-deploy.js stages a site in <tmp>/akron-preview-XXXX.
  return [path.resolve(os.tmpdir()), realPathOf(os.tmpdir())].some((tmp) => {
    if (!sameOrInside(tmp, target)) return false;
    const first = path.relative(tmp, target).split(path.sep)[0] || '';
    return /^akron-preview-/.test(first);
  });
}
const _permsCache = new Map(); // workspace -> { at, perms }
function readPermissions(ws) {
  const key = ws || '';
  const hit = _permsCache.get(key);
  if (hit && Date.now() - hit.at < 2000) return hit.perms;
  const perms = require('./permissions').loadPermissions(ws || null);
  _permsCache.set(key, { at: Date.now(), perms });
  return perms;
}

// null when the agent may open `filePath` in the built-in browser, else the reason it may not.
function localFileVerdict(filePath, workspaces) {
  const p = path.resolve(String(filePath || ''));
  const wsList = [...new Set((Array.isArray(workspaces) ? workspaces : [workspaces]).map(usableWorkspace).filter(Boolean))];
  try {
    const rd = require('./sandbox').isReadAllowed(p);
    if (rd !== true) return (rd && rd.reason) || 'read denied';
  } catch (_) { return 'the read check could not run'; }
  const roots = [];
  try {
    for (const ws of wsList.length ? wsList : [null]) {
      const perms = readPermissions(ws);
      const d = require('./permissions').denyMatch(perms, 'Read', { file_path: p }, { cwd: ws });
      if (d) return d.reason || 'denied by a Read rule';
      for (const extra of (perms && perms.additionalDirectories) || []) {
        let e = String(extra || '').trim();
        if (!e) continue;
        if (e === '~' || e.startsWith('~/')) e = path.join(os.homedir(), e.slice(1));
        const abs = path.resolve(ws || os.homedir(), e);
        if (!isFsRoot(abs)) roots.push(abs);
      }
    }
  } catch (_) { return 'the permission rules could not be read'; }
  roots.push(...wsList, ...appFileRoots());
  const real = realPathOf(p);
  // Both the path as written and where its links lead must be inside the same kind of place.
  const inRoots = (t) => roots.some((r) => sameOrInside(r, t) || sameOrInside(realPathOf(r), t));
  const granted = (t) => agentFiles.grantedFiles.has(t) || [...agentFiles.grantedDirs].some((d) => sameOrInside(d, t));
  const ok = (t) => inRoots(t) || granted(t) || isAppPreviewDir(t);
  if (ok(p) && ok(real)) return null;
  return `it is outside the project folder${wsList.length ? ` (${wsList[0]})` : ''}`;
}

function localFileRefusal(filePath, why) {
  return `${filePath} was not opened: ${why}. The built-in browser opens local files only from the project folder and Akron's artifact and preview folders. To look at another file, use read_file, which asks under the usual read permissions.`;
}

// Mark that the agent is driving the built-in browser from this project folder.
function noteAgentWorkspace(cwd) {
  agentFiles.engaged = true;
  const w = usableWorkspace(cwd);
  if (w) agentFiles.workspaces.add(w);
}

// The closest ancestor of `dir` (itself included) holding .git or package.json: the page's project, so its
// ../assets resolve. Never a filesystem root, the home folder or anything above it; null when there is none.
function nearestProjectRoot(dir) {
  const homes = [path.resolve(os.homedir()), realPathOf(os.homedir())];
  let d = path.resolve(String(dir));
  for (let i = 0; i < 40; i++) {
    if (isFsRoot(d) || homes.some((h) => sameOrInside(d, h))) return null; // reached home (or above it)
    if (fs.existsSync(path.join(d, '.git')) || fs.existsSync(path.join(d, 'package.json'))) return d;
    d = path.dirname(d);
  }
  return null;
}

function grantUserFile(u) {
  if (!u || !/^file:/i.test(String(u))) return;
  const asWritten = path.resolve(require('url').fileURLToPath(String(u)));
  for (const p of new Set([asWritten, realPathOf(asWritten)])) {
    agentFiles.grantedFiles.add(p);
    const dir = path.dirname(p);
    // The page's own folder (its css, images, sibling pages); never a whole disk or the home folder itself.
    const home = [path.resolve(os.homedir()), realPathOf(os.homedir())];
    if (!isFsRoot(dir) && !home.includes(path.resolve(dir))) {
      // The page's project (so ../assets and sibling folders load), else its own folder.
      agentFiles.grantedDirs.add(nearestProjectRoot(dir) || dir);
    }
  }
}

// The agent's address -> { ok, url } or { ok: false, error }. Local paths and file: URLs go through localFileVerdict.
function resolveAgentUrl(url, cwd) {
  const ws = usableWorkspace(cwd);
  const u = normalizeUrlRaw(url, ws || undefined);
  if (!u) return { ok: false, error: 'URL required' };
  let proto = '';
  try { proto = new URL(u).protocol.toLowerCase(); } catch (_) { proto = (/^([a-z][a-z0-9+.-]*):/i.exec(u) || [, ''])[1].toLowerCase() + ':'; }
  if (proto === 'view-source:' || proto === 'filesystem:') return { ok: false, error: `${u} was not opened: the agent cannot open ${proto} addresses.` };
  if (proto !== 'file:') return { ok: true, url: u };
  let p = '';
  try { p = require('url').fileURLToPath(u); } catch (_) { return { ok: false, error: `${u} was not opened: it is not a local file address Akron can check.` }; }
  const why = localFileVerdict(p, [ws, ...agentFiles.workspaces]);
  return why ? { ok: false, error: localFileRefusal(p, why) } : { ok: true, url: u };
}

// window-security's file: handler asks this for every file load in the web view sessions. Until the agent has used
// the built-in browser nothing changes for the user; after that, a file load must pass the same check.
function fileLoadPolicy(filePath) {
  if (!agentFiles.engaged) return null;
  const why = localFileVerdict(filePath, [...agentFiles.workspaces]);
  return why ? localFileRefusal(filePath, why) : null;
}
try { require('./window-security').setFileLoadPolicy(fileLoadPolicy); } catch (_) {}

// Resolve once the guest stops loading (or the timeout elapses). Used so the
// agent never reads a half-loaded page.
function waitForLoad(g, timeoutMs = 20000) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { g.removeListener('did-stop-loading', finish); } catch (e) {}
      try { g.removeListener('did-fail-load', finish); } catch (e) {}
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    try {
      g.once('did-stop-loading', finish);
      g.once('did-fail-load', finish);
    } catch (e) { finish(); }
  });
}

const VAULT_URL_BLOCK = { ok: false, error: 'Blocked: this URL contains a value the vault filled into a page (a login or card detail). It was not opened.' };
// opts.agent: the agent asked for this address (browser_open / browser_navigate / replays / fallbacks). Its local
// files must pass localFileVerdict (hunt 42); the user's own loads (the IPC from the app) are unchanged.
async function loadURL(url, cwd, opts = {}) {
  // A URL carrying a value the vault filled into a page would hand it to whatever server the URL points at.
  try { if (require('./browser-bot-v2').urlLeaksVault(url)) return { ...VAULT_URL_BLOCK }; } catch (_) {}
  let agentUrl = null;
  if (opts && opts.agent) {
    noteAgentWorkspace(cwd);
    const r = resolveAgentUrl(url, cwd);
    if (!r.ok) return { ok: false, error: r.error };
    agentUrl = r.url;
  }
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open (could not be opened automatically)' };
  const u = agentUrl || normalizeUrl(url, cwd);
  if (!u) return { ok: false, error: 'URL required' };
  try { if (require('./browser-bot-v2').urlLeaksVault(u)) return { ...VAULT_URL_BLOCK }; } catch (_) {}
  const verdict = ruleVerdict(u);
  if (verdict) return { ok: false, error: verdict.reason || 'Blocked by Browser URL rules' };
  const loaded = waitForLoad(g);
  let failed = '';
  try { await g.loadURL(u); } catch (e) {
    // An aborted navigation rejects too (a download, a page that redirects at once): that is not a failure.
    const why = String((e && (e.code || e.message)) || '');
    if (/^ERR_/.test(why) && !/^ERR_(ABORTED|FAILED)$/.test(why)) failed = why;
  }
  await loaded;
  if (failed) return { ok: false, error: `${u} could not be loaded (${failed}).` };
  let finalUrl = u;
  try { finalUrl = g.getURL() || u; } catch (e) {}
  return { ok: true, url: finalUrl };
}

async function goBack() {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  if (!g.canGoBack()) return { ok: false, error: 'Cannot go back' };
  const loaded = waitForLoad(g);
  g.goBack();
  await loaded;
  return { ok: true, url: getURL() };
}

async function goForward() {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  if (!g.canGoForward()) return { ok: false, error: 'Cannot go forward' };
  const loaded = waitForLoad(g);
  g.goForward();
  await loaded;
  return { ok: true, url: getURL() };
}

async function reload() {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  const loaded = waitForLoad(g);
  g.reload();
  await loaded;
  return { ok: true };
}

async function stop() {
  const g = getGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  try { g.stop(); } catch (e) {}
  return { ok: true };
}

function getURL() { const g = getGuest(); try { return g ? g.getURL() : ''; } catch (e) { return ''; } }
function getTitle() { const g = getGuest(); try { return g ? g.getTitle() : ''; } catch (e) { return ''; } }

// A page snippet can return a promise that never settles (an await on an event
// that never fires, a navigation mid-flight). Race it so a hung page never
// freezes the agent loop, and always hand back a reason the model can act on.
function jsWithTimeout(g, code, userGesture, ms) {
  const limit = Number(ms) || 15000;
  let timer = null;
  const guard = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`page script did not settle within ${Math.round(limit / 1000)}s`)), limit);
  });
  return Promise.race([g.executeJavaScript(String(code), !!userGesture), guard])
    .finally(() => clearTimeout(timer));
}

// Model-facing page JS (browser_js) returns through here: any value the vault filled into this pane is
// replaced by "[vault value hidden]". Internal callers that never hand the result to the model pass
// { raw: true } (checkout probe), and the vault fill script returns only field names.
async function executeJS(code, userGesture, opts = {}) {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  try {
    let result = await jsWithTimeout(g, code, userGesture, 15000);
    if (!(opts && opts.raw)) {
      let origin = null;
      try { origin = new URL(getURL()).origin; } catch (_) {}
      result = require('./browser-bot-v2').scrubVaultValues(result, { key: 'app', origin });
    }
    return { ok: true, result };
  } catch (e) {
    // A page script can throw the value it read (throw new Error(input.value)); scrub the message like a result.
    let msg = e && e.message;
    if (!(opts && opts.raw)) {
      try {
        let origin = null;
        try { origin = new URL(getURL()).origin; } catch (_) {}
        msg = require('./browser-bot-v2').scrubVaultValues(String(msg == null ? '' : msg), { key: 'app', origin });
      } catch (_) {}
    }
    return { ok: false, error: msg };
  }
}

// Read the current page as structured text (what the agent "sees").
async function read() {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  try {
    const snapshot = await jsWithTimeout(g, `(function () {
      ${require('./browser-bot-v2').pageHelpersJs()}
      const links = Array.from(document.querySelectorAll('a[href]')).map(a => a.innerText.trim() + ' -> ' + a.href).filter(x => x).slice(0, 200);
      const buttons = Array.from(document.querySelectorAll('button, input[type=submit], [role=button]')).map(b => (b.innerText || b.value || b.getAttribute('aria-label') || '').trim()).filter(x => x).slice(0, 100);
      const inputs = Array.from(document.querySelectorAll('input, textarea, select')).map(i => ({
        tag: i.tagName.toLowerCase(),
        name: i.name || '',
        type: i.type || '',
        id: i.id || '',
        placeholder: i.placeholder || ''
      })).slice(0, 60);
      const hints = akronGateHints();
      return {
        hints,
        title: document.title,
        url: location.href,
        text: (document.body ? document.body.innerText : '').slice(0, 60000),
        links, buttons, inputs
      };
    })()`);
    return { ok: true, url: getURL(), ...snapshot };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function resolveRefSelector(selectorOrRef) {
  const s = String(selectorOrRef || '').trim();
  if (/^@?e\d+$/i.test(s)) {
    const tag = s.startsWith('@') ? s : '@' + s;
    return `[data-akron-ref="${tag}"]`;
  }
  return s;
}

async function snapshotAx(options = {}) {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  const v2 = require('./browser-bot-v2');
  try {
    const raw = await jsWithTimeout(g, v2.buildAxCollectScript(options), false);
    const snap = v2.buildCompactAxSnapshot(raw && raw.nodes, { title: raw && raw.title, url: (raw && raw.url) || getURL() });
    let som = null;
    if (options.som || (options.somFallback !== false && snap.sparseAx)) {
      try {
        som = await jsWithTimeout(g, v2.buildSomOverlayScript('show'), false);
      } catch (_) {}
    }
    const hints = (raw && raw.hints) || {};
    const gate = v2.detectHumanGate({
      url: snap.url, title: snap.title, text: raw && raw.textSummary,
      frames: hints.frames, inputs: hints.inputs,
      hasTotp: options.hasTotp != null ? !!options.hasTotp : v2.vaultHasTotp(snap.url),
    });
    // The page's readable text (innerText, capped in the collector) rides along for readers such as SwoopDive's web view.
    return { ...snap, som, gate, text: (raw && raw.textSummary) || '' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function clearSomOverlay() {
  const g = getGuest();
  if (!g) return { ok: false };
  const v2 = require('./browser-bot-v2');
  try { return await jsWithTimeout(g, v2.buildSomOverlayScript('clear'), false); } catch (_) { return { ok: false }; }
}

async function click(selector, index) {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  const resolved = resolveRefSelector(selector);
  const i = Number(index) || 0;
  try {
    const r = await jsWithTimeout(g, `(function () {
      ${require('./browser-bot-v2').pageHelpersJs()}
      const els = document.querySelectorAll(${JSON.stringify(resolved)});
      const el = els[${i}];
      if (!el) return { found: false };
      el.scrollIntoView({ block: 'center' });
      el.click();
      const secret = akronIsSecret(el);
      return { found: true, tag: el.tagName, text: (el.innerText || (secret ? '' : el.value) || '').slice(0, 200) };
    })()`, true);
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function type(selector, text) {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  const resolved = resolveRefSelector(selector);
  try {
    const r = await jsWithTimeout(g, `(function () {
      ${require('./browser-bot-v2').pageHelpersJs()}
      const el = document.querySelector(${JSON.stringify(resolved)});
      if (!el) return { found: false };
      el.focus();
      // Native prototype setter, so React/Vue controlled inputs see the change (a plain el.value = is reverted).
      const tagU = String(el.tagName || '').toUpperCase();
      const isText = tagU === 'INPUT' || tagU === 'TEXTAREA';
      const text = ${JSON.stringify(text)};
      if (el.isContentEditable && !isText) {
        // contenteditable: real text insertion so editors (Gmail, Notion, Slack) see it.
        const before = el.textContent;
        try {
          const sel = window.getSelection && window.getSelection();
          if (sel && document.createRange) { const rg = document.createRange(); rg.selectNodeContents(el); rg.collapse(false); sel.removeAllRanges(); sel.addRange(rg); }
        } catch (e) {}
        let ok = false;
        try { ok = document.execCommand('insertText', false, text); } catch (e) {}
        if (!ok || el.textContent === before) el.textContent = (before || '') + text;
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
        return { found: true };
      }
      if (!isText) return { found: true, unsupported: true, tag: tagU };
      // Native prototype setter, so React/Vue controlled inputs see the change (a plain el.value = is reverted).
      const proto = tagU === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const nativeSet = proto && Object.getOwnPropertyDescriptor(proto, 'value') && Object.getOwnPropertyDescriptor(proto, 'value').set;
      // A secret field stays redacted even after a show-password toggle changes its type.
      if (akronIsSecret(el)) akronMarkSecret(el);
      if (nativeSet) nativeSet.call(el, text); else el.value = text;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      return { found: true };
    })()`, true);
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

async function press(key) {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  try {
    await jsWithTimeout(g, `(function () {
      const el = document.activeElement || document.body;
      const key = ${JSON.stringify(key)};
      const enter = /^(enter|return|numpadenter)$/i.test(key);
      const ev = (type) => new KeyboardEvent(type, enter ? { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true } : { key, bubbles: true, cancelable: true });
      let go = el.dispatchEvent(ev('keydown'));
      if (enter) {
        go = go && el.dispatchEvent(ev('keypress'));
        // A script's key event does not do what the real key does: submit the form, or press the focused button or link.
        const tag = String(el.tagName || '').toUpperCase();
        const type = String(el.type || '').toLowerCase();
        if (go && (tag === 'BUTTON' || tag === 'A' || (tag === 'INPUT' && /^(submit|button|image|reset)$/.test(type)))) el.click();
        else if (go && tag === 'INPUT' && el.form) {
          const submit = Array.from(el.form.elements || []).find((x) => x.type === 'submit');
          if (!submit) el.form.requestSubmit();
          else if (!submit.disabled) submit.click();
        }
      }
      el.dispatchEvent(ev('keyup'));
    })()`, true);
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Hover: dispatch the full mouseover/mouseenter/mousemove chain so CSS :hover
// menus and JS tooltips open.
async function hover(selector, index) {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  const resolved = resolveRefSelector(selector);
  const i = Number(index) || 0;
  try {
    const r = await jsWithTimeout(g, `(function () {
      const el = document.querySelectorAll(${JSON.stringify(resolved)})[${i}];
      if (!el) return { found: false };
      el.scrollIntoView({ block: 'center' });
      const rect = el.getBoundingClientRect();
      const opts = { bubbles: true, cancelable: true, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      ['mouseover', 'mouseenter', 'mousemove'].forEach((t) => el.dispatchEvent(new MouseEvent(t, opts)));
      return { found: true, tag: el.tagName, text: (el.innerText || '').slice(0, 200) };
    })()`, true);
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Select an <option> in a <select> by value or visible label.
async function select(selector, value) {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  const resolved = resolveRefSelector(selector);
  try {
    const r = await jsWithTimeout(g, `(function () {
      ${require('./browser-bot-v2').pageHelpersJs()}
      const el = document.querySelector(${JSON.stringify(resolved)});
      if (!el) return { found: false };
      const want = ${JSON.stringify(String(value == null ? '' : value))};
      const opts = Array.from(el.options || []);
      const lc = (x) => String(x == null ? '' : x).trim().toLowerCase();
      const w = lc(want);
      let pick = opts.find((o) => o.value === want || String(o.text).trim() === want);
      if (!pick && /^\\d+$/.test(want) && Number(want) < opts.length) pick = opts[Number(want)];
      if (!pick) pick = opts.find((o) => lc(o.value) === w || lc(o.text) === w);
      if (!pick && w) { const sub = opts.filter((o) => lc(o.text).includes(w) || lc(o.value).includes(w)); if (sub.length === 1) pick = sub[0]; }
      if (!pick) return { found: true, matched: false, options: opts.slice(0, 30).map((o) => String(o.text).trim()) };
      el.value = pick.value;
      if (el.selectedIndex !== opts.indexOf(pick)) el.selectedIndex = opts.indexOf(pick);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
      const secret = akronIsSecret(el);
      return { found: true, matched: true, value: secret ? '[redacted]' : el.value };
    })()`, true);
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Scroll the page (or a selector) by a pixel delta.
async function scroll(direction, amount, selector) {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  const resolved = selector ? resolveRefSelector(selector) : '';
  const dir = String(direction || 'down').toLowerCase();
  const amt = Number(amount) || 600;
  const dx = dir === 'left' ? -amt : dir === 'right' ? amt : 0;
  const dy = dir === 'up' ? -amt : dir === 'down' ? amt : 0;
  try {
    const r = await jsWithTimeout(g, `(function () {
      const target = ${resolved ? `document.querySelector(${JSON.stringify(resolved)})` : 'null'};
      const el = target || window;
      if (target) {
        target.scrollBy({ top: ${dy}, left: ${dx}, behavior: 'instant' });
        return { found: true, scrollTop: target.scrollTop, scrollLeft: target.scrollLeft };
      }
      window.scrollBy(${dx}, ${dy});
      return { found: true, scrollY: window.scrollY, scrollX: window.scrollX };
    })()`);
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// Poll until an element matching the selector exists (or times out).
async function waitFor(selector, timeoutMs) {
  const g = await ensureGuest();
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  const limit = Math.min(Math.max(Number(timeoutMs) || 5000, 250), 30000);
  const start = Date.now();
  while (Date.now() - start < limit) {
    try {
      const found = await jsWithTimeout(g, `!!document.querySelector(${JSON.stringify(resolveRefSelector(selector))})`, false);
      if (found) return { ok: true, found: true, waited: Date.now() - start };
    } catch (e) { /* page may be navigating */ }
    await new Promise((r) => setTimeout(r, 150));
  }
  return { ok: true, found: false, waited: Date.now() - start };
}

// Capture a PNG of the visible viewport and save it to a temp file. Returns the
// path (the agent can Read it) plus dimensions.
// Hunt 53: the webContents `id` only when it is a <webview> guest hosted by `sender` (register()'s rule); null otherwise.
function ownedGuestById(id, sender) {
  if (!webContents || id == null) return null;
  const n = Number(id);
  if (!Number.isFinite(n)) return null;
  let wc = null;
  try { wc = webContents.fromId(n); } catch (_) { return null; }
  if (!wc || (typeof wc.isDestroyed === 'function' && wc.isDestroyed())) return null;
  try {
    if (typeof wc.getType !== 'function' || wc.getType() !== 'webview') return null;
    if (!sender || wc.hostWebContents !== sender) return null;
  } catch (_) { return null; }
  return wc;
}

async function screenshot(fullPage, webContentsId, sender) {
  let g = null;
  if (webContentsId != null) {
    // Hunt 53 fix: an id names a webview the sender hosts, or the call is refused (it used to accept any
    // webContents, the main window included, and a full-page capture changed that window's device emulation).
    g = ownedGuestById(webContentsId, sender);
    if (!g) return { ok: false, error: 'That browser view does not belong to this window' };
  } else {
    g = await ensureGuest();
  }
  if (!g) return { ok: false, error: 'Browser pane is not open' };
  try {
    if (fullPage) {
      // Scroll-to-fit capture: measure the document and emulate a tall viewport.
      try {
        const h = await jsWithTimeout(g, 'Math.max(document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0)', false);
        if (h && h > 0) {
          const width = g.getOwnerBrowserWindow() ? g.getOwnerBrowserWindow().getContentSize()[0] : 1280;
          const dev = await jsWithTimeout(g, 'window.devicePixelRatio || 1', false);
          await g.setVisualZoomLevelLimits(1, 1).catch(() => {});
          let img;
          // Both calls return nothing (no promise to catch); the emulation must end whatever happens, or the
          // pane keeps showing the page at this size.
          try {
            g.enableDeviceEmulation({
              screenPosition: 'desktop',
              screenSize: { width, height: Math.min(h, 20000) },
              viewSize: { width, height: Math.min(h, 20000) },
              deviceScaleFactor: dev || 1,
              viewPosition: { x: 0, y: 0 },
            });
            await new Promise((r) => setTimeout(r, 250));
            img = await g.capturePage();
          } finally { try { g.disableDeviceEmulation(); } catch (_) {} }
          const file = path.join(os.tmpdir(), 'akronbot-shot-' + Date.now() + '.png');
          fs.writeFileSync(file, img.toPNG());
          const sz = img.getSize();
          return { ok: true, path: file, dataUrl: img.toDataURL(), width: sz.width, height: sz.height };
        }
      } catch (e) { /* fall through to viewport capture */ }
    }
    const img = await g.capturePage();
    const file = path.join(os.tmpdir(), 'akronbot-shot-' + Date.now() + '.png');
    fs.writeFileSync(file, img.toPNG());
    const sz = img.getSize();
    return { ok: true, path: file, dataUrl: img.toDataURL(), width: sz.width, height: sz.height };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

// ---- Tabs (state is owned by the renderer; commands are broadcast to it) ----
function syncTabs(state) {
  if (state && typeof state === 'object') tabsState = { tabs: state.tabs || [], activeId: state.activeId || null };
  return { ok: true };
}

function listTabs() {
  return { ok: true, tabs: tabsState.tabs, activeId: tabsState.activeId };
}

function sendTabCommand(cmd) {
  if (!tabCommandFn) return { ok: false, error: 'No browser pane attached' };
  try { tabCommandFn(cmd); } catch (e) { return { ok: false, error: e.message }; }
  return { ok: true };
}

// ---- Phase 1: Inspect Element overlay + capture + DevTools ----
const INSPECT_CLEANUP_SCRIPT = `(function () {
  try {
    if (typeof window.__AKRON_INSPECT_CLEANUP__ === 'function') {
      window.__AKRON_INSPECT_CLEANUP__();
      return { ok: true, cleaned: true };
    }
    const root = document.getElementById('__akron_inspect_root__');
    if (root) root.remove();
    return { ok: true, cleaned: false };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
})()`;

// Every message the overlay sends carries this inspect session's random secret
// (`__AKRON_INSPECT__:<secret>:<json>`): a page that logs its own `__AKRON_INSPECT__:` line cannot
// forge a picked element (its HTML and text go into the chat) or end Inspect mode.
const INSPECT_INJECT_SCRIPT = `(function () {
  const TAG = '__AKRON_INSPECT__:' + '__AKRON_INSPECT_SECRET__' + ':';
  if (typeof window.__AKRON_INSPECT_CLEANUP__ === 'function') {
    window.__AKRON_INSPECT_CLEANUP__();
  }
  const ROOT_ID = '__akron_inspect_root__';
  const root = document.createElement('div');
  root.id = ROOT_ID;
  root.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483646;';

  const box = document.createElement('div');
  box.id = '__akron_inspect_box__';
  box.style.cssText = 'position:fixed;display:none;border:2px solid #10b981;background:rgba(16,185,129,0.12);border-radius:4px;box-shadow:0 0 0 1px rgba(0,0,0,0.35);pointer-events:none;transition:all 40ms linear;';

  const tip = document.createElement('div');
  tip.id = '__akron_inspect_tip__';
  tip.style.cssText = 'position:fixed;display:none;padding:3px 8px;border-radius:5px;background:#0f172a;color:#a7f3d0;border:1px solid #10b981;font:600 11px/1.35 ui-monospace,SFMono-Regular,Menlo,monospace;white-space:nowrap;pointer-events:none;box-shadow:0 4px 14px rgba(0,0,0,0.45);';

  root.appendChild(box);
  root.appendChild(tip);
  (document.documentElement || document.body).appendChild(root);

  function cssEscape(str) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(str);
    return String(str).replace(/[^A-Za-z0-9_-]/g, '\\\\$&');
  }

  function buildSelector(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) return '#' + cssEscape(el.id);
    const parts = [];
    let cur = el;
    let depth = 0;
    while (cur && cur.nodeType === 1 && depth < 5) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift('#' + cssEscape(cur.id));
        break;
      }
      const cls = typeof cur.className === 'string'
        ? cur.className.trim().split(/\\s+/).filter((c) => c && !c.startsWith('__akron_')).slice(0, 2)
        : [];
      if (cls.length) part += '.' + cls.map(cssEscape).join('.');
      if (cur.parentElement) {
        const sibs = Array.from(cur.parentElement.children).filter((s) => s.tagName === cur.tagName);
        if (sibs.length > 1) part += ':nth-of-type(' + (sibs.indexOf(cur) + 1) + ')';
      }
      parts.unshift(part);
      if (cur.tagName === 'BODY' || cur.tagName === 'HTML') break;
      cur = cur.parentElement;
      depth++;
    }
    return parts.join(' > ');
  }

  function tagLabelOf(el, r) {
    const tag = el.tagName.toLowerCase();
    const id = el.id ? '#' + el.id : '';
    const cls = typeof el.className === 'string'
      ? el.className.trim().split(/\\s+/).filter((c) => c && !c.startsWith('__akron_')).slice(0, 2).map((c) => '.' + c).join('')
      : '';
    return tag + id + cls + ' · ' + Math.round(r.width) + '×' + Math.round(r.height);
  }

  let hovered = null;
  function updateHighlight(target) {
    if (!target || target.nodeType !== 1 || (target.id && target.id.startsWith('__akron_inspect_'))) return;
    hovered = target;
    const r = target.getBoundingClientRect();
    box.style.display = 'block';
    box.style.left = Math.round(r.left) + 'px';
    box.style.top = Math.round(r.top) + 'px';
    box.style.width = Math.max(2, Math.round(r.width)) + 'px';
    box.style.height = Math.max(2, Math.round(r.height)) + 'px';

    const label = tagLabelOf(target, r);
    tip.textContent = label;
    tip.style.display = 'block';
    const topPos = r.top >= 28 ? r.top - 26 : Math.min(window.innerHeight - 26, r.bottom + 6);
    const leftPos = Math.max(4, Math.min(window.innerWidth - 260, r.left));
    tip.style.top = Math.round(topPos) + 'px';
    tip.style.left = Math.round(leftPos) + 'px';
  }

  function pickComputedStyles(el) {
    const cs = window.getComputedStyle ? window.getComputedStyle(el) : null;
    if (!cs) return {};
    const keys = ['display', 'position', 'color', 'backgroundColor', 'fontSize', 'fontFamily', 'fontWeight', 'padding', 'margin', 'borderRadius'];
    const out = {};
    for (const k of keys) {
      if (cs[k] != null && cs[k] !== '') out[k] = String(cs[k]);
    }
    return out;
  }

  function onMouseMove(e) {
    const target = document.elementFromPoint(e.clientX, e.clientY) || e.target;
    updateHighlight(target);
  }

  function blockEvent(e) {
    e.preventDefault();
    e.stopPropagation();
    if (typeof e.stopImmediatePropagation === 'function') e.stopImmediatePropagation();
  }

  function onClickCapture(e) {
    blockEvent(e);
    const target = (e.target && e.target.nodeType === 1 && !(e.target.id || '').startsWith('__akron_inspect_'))
      ? e.target
      : (document.elementFromPoint(e.clientX, e.clientY) || hovered);
    if (!target || target.nodeType !== 1) return;
    const r = target.getBoundingClientRect();
    const payload = {
      type: 'select',
      url: location.href,
      title: document.title || '',
      tagLabel: tagLabelOf(target, r),
      tagName: target.tagName.toLowerCase(),
      selector: buildSelector(target),
      outerHTML: String(target.outerHTML || '').slice(0, 2400),
      innerText: String(target.innerText || target.textContent || '').trim().slice(0, 400),
      computedStyles: pickComputedStyles(target),
      rect: {
        x: Math.max(0, Math.round(r.left)),
        y: Math.max(0, Math.round(r.top)),
        width: Math.max(1, Math.round(r.width)),
        height: Math.max(1, Math.round(r.height)),
        dpr: window.devicePixelRatio || 1,
      },
    };
    window.__AKRON_INSPECT_LAST__ = payload;
    console.debug(TAG + JSON.stringify(payload));
  }

  function onKeyDown(e) {
    if (e.key === 'Escape') {
      blockEvent(e);
      console.debug(TAG + '{"type":"exit"}');
      if (typeof window.__AKRON_INSPECT_CLEANUP__ === 'function') window.__AKRON_INSPECT_CLEANUP__();
    }
  }

  document.addEventListener('mousemove', onMouseMove, true);
  document.addEventListener('mouseover', onMouseMove, true);
  document.addEventListener('pointerdown', blockEvent, true);
  document.addEventListener('mousedown', blockEvent, true);
  document.addEventListener('click', onClickCapture, true);
  document.addEventListener('keydown', onKeyDown, true);

  window.__AKRON_INSPECT_CLEANUP__ = function () {
    document.removeEventListener('mousemove', onMouseMove, true);
    document.removeEventListener('mouseover', onMouseMove, true);
    document.removeEventListener('pointerdown', blockEvent, true);
    document.removeEventListener('mousedown', blockEvent, true);
    document.removeEventListener('click', onClickCapture, true);
    document.removeEventListener('keydown', onKeyDown, true);
    try { root.remove(); } catch (_) {}
    try { delete window.__AKRON_INSPECT_CLEANUP__; } catch (_) { window.__AKRON_INSPECT_CLEANUP__ = undefined; }
  };

  return { ok: true, injected: true };
})()`;

function resolveGuestById(webContentsId) {
  if (webContents && webContentsId != null && Number.isFinite(Number(webContentsId))) {
    const wc = webContents.fromId(Number(webContentsId));
    if (wc && !wc.isDestroyed()) return wc;
  }
  return getGuest();
}

// One secret per guest while Inspect mode is on (kept across a reload's re-injection, new next time).
const inspectSecrets = new Map();
function inspectSecretFor(wc, enabled) {
  const key = wc && wc.id;
  if (!enabled) { inspectSecrets.delete(key); return ''; }
  let secret = inspectSecrets.get(key);
  if (!secret) {
    secret = require('crypto').randomBytes(16).toString('hex');
    inspectSecrets.set(key, secret);
    try { if (wc.once) wc.once('destroyed', () => inspectSecrets.delete(key)); } catch (_) {}
  }
  return secret;
}
function inspectInjectScript(secret) {
  if (!/^[0-9a-f]{32}$/.test(String(secret || ''))) throw new Error('bad inspect secret');
  return INSPECT_INJECT_SCRIPT.replace('__AKRON_INSPECT_SECRET__', secret);
}

async function setInspectMode(webContentsId, enabled) {
  const wc = resolveGuestById(webContentsId);
  if (!wc) return { ok: false, error: 'Browser pane is not open' };
  try {
    const secret = inspectSecretFor(wc, !!enabled);
    const script = enabled ? inspectInjectScript(secret) : INSPECT_CLEANUP_SCRIPT;
    const res = await jsWithTimeout(wc, script, false, 5000);
    // The pane accepts only overlay messages that carry this secret.
    return { ok: true, enabled: !!enabled, result: res, ...(enabled ? { secret } : {}) };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

async function captureElementRect(webContentsId, rect) {
  const wc = resolveGuestById(webContentsId);
  if (!wc) return { ok: false, error: 'Browser pane is not open' };
  try {
    const img = rect
      ? await wc.capturePage({
          x: Math.max(0, Math.round(Number(rect.x) || 0)),
          y: Math.max(0, Math.round(Number(rect.y) || 0)),
          width: Math.max(1, Math.min(2400, Math.round(Number(rect.width) || 100))),
          height: Math.max(1, Math.min(2400, Math.round(Number(rect.height) || 60))),
        })
      : await wc.capturePage();
    const sz = img.getSize();
    return { ok: true, dataUrl: img.toDataURL(), width: sz.width, height: sz.height };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

async function toggleDevTools(webContentsId) {
  const wc = resolveGuestById(webContentsId);
  if (!wc) return { ok: false, error: 'Browser pane is not open' };
  try {
    const opened = wc.isDevToolsOpened();
    if (opened) wc.closeDevTools();
    else wc.openDevTools({ mode: 'detach' });
    return { ok: true, opened: !opened };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
}

module.exports = {
  setEnsurePane, setTabCommand,
  register, unregister, ruleVerdict, getGuest, hasGuest, ensureGuest,
  loadURL, goBack, goForward, reload, stop,
  getURL, getTitle, executeJS, read, snapshotAx, clearSomOverlay, resolveRefSelector, click, type, press,
  hover, select, scroll, waitFor, screenshot,
  syncTabs, listTabs, sendTabCommand,
  normalizeUrl, localFileUrl,
  resolveAgentUrl, noteAgentWorkspace, localFileVerdict, fileLoadPolicy,
  _agentFiles: agentFiles,
  _nearestProjectRoot: nearestProjectRoot,
  INSPECT_INJECT_SCRIPT, INSPECT_CLEANUP_SCRIPT, inspectInjectScript,
  setInspectMode, captureElementRect, toggleDevTools,
  _setWebContentsForTests: (wc) => { webContents = wc; },
};
