'use strict';
// Second half of the features IPC handlers (split from ipc-features.js on 2 Dec
// 2026, audit claim 12: no file over 3,000 lines). Same ctx, registered by
// registerFeaturesIpc at its end; returns what the first half calls back into.
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const connectorRuntime = require('../connector-runtime');
const { pathToFileURL } = require('url');

// Hunt 42 fix: a real file URL ('#', '?', '%' and Windows drive paths survive), not 'file://' + encodeURI(path).
function localFileUrl(p) { return pathToFileURL(p).href; }
// Hunt 42 fix: '.ico' is image/x-icon (there is no image/ico); jpg is image/jpeg, svg is image/svg+xml.
const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp' };
function imageMime(ext) { return IMAGE_MIME[String(ext || '').toLowerCase()] || 'application/octet-stream'; }

/**
 * The headers for a provider's GET {base}/models. The host decides whether the key goes as Anthropic's x-api-key
 * alone (re-hunt 41); everyone else gets a Bearer header. Hunt 42 fix: Anthropic-compatible gateways on other hosts
 * (https://api.z.ai/api/anthropic, https://api.minimax.io/anthropic) want x-api-key too, so a base whose path has an
 * /anthropic segment (or `anthropicStyle`) gets x-api-key and anthropic-version as well as Bearer, all to the same host.
 */
function modelsProbeHeaders(baseURL, apiKey, { anthropicStyle = false } = {}) {
  const headers = { Accept: 'application/json' };
  let host = '';
  let pathname = '';
  try { const u = new URL(baseURL); host = u.hostname.toLowerCase(); pathname = u.pathname; } catch (_) {}
  if (apiKey) {
    if (host === 'anthropic.com' || host.endsWith('.anthropic.com')) {
      headers['x-api-key'] = apiKey;
      headers['anthropic-version'] = '2023-06-01';
    } else {
      headers.Authorization = 'Bearer ' + apiKey;
      if (anthropicStyle || /\/anthropic(?:\/|$)/i.test(pathname)) {
        headers['x-api-key'] = apiKey;
        headers['anthropic-version'] = '2023-06-01';
      }
    }
  }
  if (host === 'openrouter.ai' || host.endsWith('.openrouter.ai')) {
    headers['HTTP-Referer'] = 'https://akronlogic.com';
    headers['X-Title'] = 'Akron Code';
  }
  return headers;
}


/** The cookies of a Netscape cookies.txt. "#HttpOnly_" before the domain marks an HttpOnly cookie (most sign-ins), not a comment. */
function parseCookiesTxt(text) {
  const out = [];
  for (const raw of String(text || '').split(/\r?\n/)) {
    const httpOnly = raw.startsWith('#HttpOnly_');
    const line = httpOnly ? raw.slice('#HttpOnly_'.length) : raw;
    if (!line || line.startsWith('#')) continue;
    const f = line.split('\t');
    if (f.length < 7) continue;
    const [domain, , cpath, secure, expires, name, value] = f;
    out.push({ domain, cpath: cpath || '/', secure: secure === 'TRUE', httpOnly, expires, name, value });
  }
  return out;
}

module.exports = function registerFeaturesIpc2(ctx) {
  const {
    runs,
    app, ipcMain, shell, dialog, BrowserWindow, session,
    store, workspace, mcp, mcpStatus, autoConnectMcp, shells, git, pluginsDir, scheduler, sandbox,
    secretstore, search, sessionDb, environments, depManager, updater, browser,
    gdrive, runAgent, providertransport, providerOauth, permGate, questionGate, pendingQuestions, windows,
    winFor, cwdFor, winTitleBarOverlay, applyFeatures, runtimePathPrefix, getRuntimes,
    hydrateProvider, freellmFallbackApiKey, broadcast, mainWindow, oneLine,
    humanizeLLMError, rea, mcpoauth, freellm, poolNoticeDeduper, sessionlog, paths, describeConnectError,
  } = ctx;

// How much of each subscription's limit is used, from the CLIs' own rate-limit events (plan-usage.js).
// Item 84 F4: every provider with an account gets a row (plan-usage-more.js): Z.ai's and Moonshot's
// own figures from the keys the owner gave Akron, and for the rest where their limits are. F8: Kimi
// Code keys, Copilot (GitHub's billing API) and Grok's own usage command too.
ipcMain.handle('autobot:planUsage', () => {
  const pu = require('../plan-usage');
  const more = require('../plan-usage-more');
  let providers = [];
  try {
    const po = require('../provider-oauth');
    providers = po.status().providers || [];
    more.refreshKeyed({ keys: () => po.usageKeys(), record: pu.recordEntry });
    // 84 F8: Grok's own `grok usage --json`, and GitHub's billing usage through the GitHub CLI.
    const signed = (id) => providers.some((p) => p && p.id === id && (p.accounts || []).some((a) => a && !a.needsSignIn));
    more.refreshCliUsage({ record: pu.recordEntry, grok: signed('grok'), copilot: signed('copilot'), haveCopilotToken: () => po.usageKeys().some((k) => k.provider === 'copilot'), changed: pu.notifyChanged });
  } catch (_) {}
  const rows = pu.displayOrder(pu.list()); // 84 F13: one fixed order, not freshest first
  let ledger = [];
  try { ledger = require('../limit-ledger').list(); } catch (_) {}
  return [...rows, ...more.infoRows({ providers, rows, ledger })];
});
// 84 F12: new figures reach the status bar and the Plan usage card at once, not at their next 30 s ask.
require('../plan-usage').onChange(() => {
  for (const w of BrowserWindow.getAllWindows()) {
    try { if (!w.isDestroyed()) w.webContents.send('autobot:planUsageChanged'); } catch (_) {}
  }
});
// Item 50: the status bar's memory figure (all of Akron's processes, from Electron's own metrics).
ipcMain.handle('autobot:appMemory', () => {
  try {
    const kb = app.getAppMetrics().reduce((n, m) => n + ((m.memory && m.memory.workingSetSize) || 0), 0);
    return { ok: true, bytes: kb * 1024 };
  } catch (e) { return { ok: false, bytes: 0 }; }
});

// Item 69: the status bar's Ports segment (dev servers by project, stop one) and Help → Restart Akron.
require('./ipc-statusbar')({ ipcMain, app });
// Phase 7: "Your server" — pairing, keys, Run on server, pushed automations, encrypted session sync.
require('./ipc-cloud')({ ipcMain, app, broadcast });

// A background agent's result is about to be sent to its chat as a turn: still due? (task-notify.js)
ipcMain.handle('autobot:taskNotifyDue', (_e, taskId) => require('../task-notify').stillDue(taskId));

// File attachments: pick one or many files, read text content for inline
// inclusion (binary files carry name/size only, surfaced to the model as metadata).
const TEXT_EXT = /\.(txt|md|markdown|json|js|mjs|cjs|ts|tsx|jsx|py|rb|go|rs|java|c|cpp|h|hpp|cs|php|html|css|scss|less|xml|yaml|yml|toml|ini|sh|bash|zsh|fish|sql|log|csv|tsv|svg|vue|svelte|graphql|gql|prisma|env|conf|gitignore|dockerfile)$/i;
const IMAGE_EXT = /\.(png|jpe?g|gif|webp|bmp|avif|ico|tiff?)$/i;
const IMAGE_MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif', ico: 'image/x-icon', tif: 'image/tiff', tiff: 'image/tiff' };
const MAX_INLINE_BYTES = 200 * 1024; // 200 KB inline text cap
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // 8 MB image cap (data-URL inline for vision)
ipcMain.handle('autobot:pickFiles', async (event) => {
  const r = await dialog.showOpenDialog(winFor(event), { properties: ['openFile', 'multiSelections'] });
  if (r.canceled || !r.filePaths.length) return [];
  const docStudio = require('../doc-studio');
  return Promise.all(r.filePaths.map(async (fp) => {
    const name = path.basename(fp);
    let stat = null;
    try { stat = fs.statSync(fp); } catch (_) {}
    const size = stat ? stat.size : 0;
    let content = null;
    let isText = false;
    let isImage = false;
    let dataUrl = null;
    let extractedFormat = '';
    let error = '';
    const ext = (name.split('.').pop() || '').toLowerCase();
    if (IMAGE_EXT.test(name)) {
      isImage = true;
      if (size <= MAX_IMAGE_BYTES) {
        try {
          const buf = fs.readFileSync(fp);
          // Hunt 53: only jpeg/png/gif/webp under 4.5 MB of base64 go to the model (bmp/avif/ico/tiff and a
          // big file made the provider reject every later turn): convert / downscale here, or say why not.
          const norm = require('../image-normalize').normalizeImageForProviders(buf, IMAGE_MIME[ext] || 'image/png', require('electron').nativeImage);
          if (norm.ok) dataUrl = 'data:' + norm.mime + ';base64,' + norm.buffer.toString('base64');
          else error = `${name}: ${norm.error}`;
        } catch (e) { error = `${name}: could not be read (${(e && e.message) || e})`; }
      } else {
        error = `${name}: ${(size / 1048576).toFixed(1)} MB is over the 8 MB attachment limit. Crop it or save a smaller copy and attach that.`;
      }
    } else if (docStudio.isExtractableAttachment(name) && size <= 25 * 1024 * 1024) {
      try {
        const extRes = await docStudio.extractAttachmentFile({ path: fp, name });
        if (extRes && extRes.content) {
          content = extRes.content;
          isText = true;
          extractedFormat = extRes.format || ext;
        }
      } catch (_) {}
    } else if (TEXT_EXT.test(name) && size <= MAX_INLINE_BYTES) {
      try {
        const buf = fs.readFileSync(fp);
        if (!buf.includes(0)) { content = buf.toString('utf8'); isText = true; }
      } catch (_) {}
    }
    return { name, path: fp, size, isText, isImage, dataUrl, content, extractedFormat, ...(error ? { error } : {}) };
  }));
});

ipcMain.handle('autobot:extractAttachment', async (_event, payload) => {
  try {
    const docStudio = require('../doc-studio');
    const p = payload || {};
    let buf = null;
    if (Array.isArray(p.buffer) || Buffer.isBuffer(p.buffer)) buf = Buffer.from(p.buffer);
    else if (p.buffer instanceof ArrayBuffer || ArrayBuffer.isView(p.buffer)) buf = ArrayBuffer.isView(p.buffer) ? Buffer.from(p.buffer.buffer, p.buffer.byteOffset, p.buffer.byteLength) : Buffer.from(p.buffer);
    if (buf && buf.length > 25 * 1024 * 1024) return { ok: false, error: 'file is larger than 25 MB' };
    const res = await docStudio.extractAttachmentFile({ path: p.path || '', name: p.name || '', buffer: buf });
    return res || { ok: false };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

ipcMain.handle('autobot:studioInspect', async (_event, payload) => {
  try {
    const p = payload || {};
    const targetRaw = String(p.path || '').trim();
    if (!targetRaw) return { ok: false, error: 'path required' };
    let absPath = path.isAbsolute(targetRaw) ? path.normalize(targetRaw) : path.resolve(p.cwd || workspace.scratch(), targetRaw);
    if (!fs.existsSync(absPath)) {
      if (p.cachePath && fs.existsSync(p.cachePath)) {
        absPath = p.cachePath;
      } else {
        try {
          const cacheDir = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'media-cache');
          const leaf = path.basename(targetRaw);
          if (leaf && fs.existsSync(cacheDir)) {
            const match = fs.readdirSync(cacheDir).filter((f) => f.endsWith('-' + leaf)).sort().pop();
            if (match) absPath = path.join(cacheDir, match);
          }
        } catch (_) {}
      }
    }
    if (!fs.existsSync(absPath)) return { ok: false, error: `File not found: ${absPath}` };
    const stat = fs.statSync(absPath);
    const ext = path.extname(absPath).toLowerCase().slice(1);
    const mediaGen = require('../media-gen');
    const docStudio = require('../doc-studio');
    if (/\.(png|jpe?g|webp|gif|svg|ico|bmp)$/i.test(absPath)) {
      const dataUrl = stat.size <= 8 * 1024 * 1024
        ? `data:${imageMime(ext)};base64,${fs.readFileSync(absPath).toString('base64')}`
        : '';
      return { ok: true, kind: 'image', path: absPath, name: path.basename(absPath), size: stat.size, ext, dataUrl, fileUrl: localFileUrl(absPath) };
    }
    if (/\.(mp4|webm|mov)$/i.test(absPath)) {
      const meta = await mediaGen.probeVideo(absPath).catch(() => ({}));
      return { ok: true, kind: 'video', path: absPath, name: path.basename(absPath), size: stat.size, ext, fileUrl: localFileUrl(absPath), ...meta };
    }
    if (/\.(mp3|wav|ogg|m4a|flac)$/i.test(absPath)) {
      return { ok: true, kind: 'audio', path: absPath, name: path.basename(absPath), size: stat.size, ext, fileUrl: localFileUrl(absPath) };
    }
    if (docStudio.isDocumentPath(absPath) || /\.(csv|tsv)$/i.test(absPath)) {
      const doc = await docStudio.readDocument(absPath, { cwd: p.cwd || path.dirname(absPath) });
      return { ok: true, kind: 'document', path: absPath, name: path.basename(absPath), size: stat.size, ext, fileUrl: localFileUrl(absPath), ...doc };
    }
    return { ok: true, kind: 'file', path: absPath, name: path.basename(absPath), size: stat.size, ext };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

// Hunt 53: where Studio may write or open folders: the conversation's project folder (never the home folder or the
// drive root), the scratch workspace, Akron's data folder and the Downloads folder, all compared with links resolved.
function studioRoots(cwd) {
  const home = path.resolve(os.homedir());
  const roots = [];
  const add = (d) => { if (!d) return; const r = path.resolve(String(d)); if (r === home || r === path.parse(r).root) return; roots.push(r); };
  add(cwd);
  try { add(workspace.scratch()); } catch (_) {}
  add(process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot'));
  try { add(app && typeof app.getPath === 'function' ? app.getPath('downloads') : ''); } catch (_) {}
  return roots;
}
function studioInsideRoots(target, cwd) {
  const t = path.resolve(String(target || ''));
  const realT = sandbox.realpathOrResolved(t);
  const inside = (r, x) => { const rel = path.relative(r, x); return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel)); };
  return studioRoots(cwd).some((r) => inside(r, t) && inside(sandbox.realpathOrResolved(r), realT));
}
function isDirectoryPath(p) { try { return fs.statSync(p).isDirectory(); } catch (_) { return false; } }
// macOS bundles are folders that openPath launches.
function isAppBundlePath(p) { return /\.(app|bundle|framework|prefpane|plugin|action|workflow|xpc|appex|qlgenerator|saver|kext)$/i.test(String(p).replace(/[\/\\]+$/, '')); }

ipcMain.handle('autobot:studioAction', async (event, payload) => {
  try {
    const p = payload || {};
    const action = String(p.action || '');
    let srcPath = String(p.path || '').trim();
    if (srcPath && !fs.existsSync(srcPath) && p.cachePath && fs.existsSync(p.cachePath)) {
      srcPath = p.cachePath;
    }
    const cwd = p.cwd || (srcPath ? path.dirname(srcPath) : workspace.scratch());
    const mediaGen = require('../media-gen');
    const docStudio = require('../doc-studio');
    if (action === 'reveal') {
      // Hunt 53 fix: a file is shown in its folder (never opened). Without one, only a real directory inside the
      // project or data folders is opened; openPath on a page-chosen .app or script path would launch it.
      if (srcPath && fs.existsSync(srcPath)) { shell.showItemInFolder(srcPath); return { ok: true }; }
      const dir = String(cwd || '');
      if (!dir || !isDirectoryPath(dir)) return { ok: false, error: 'Nothing to reveal.' };
      if (isAppBundlePath(dir) || !studioInsideRoots(dir, p.cwd)) return { ok: false, error: 'This folder is outside the project and cannot be opened from here.' };
      shell.openPath(dir);
      return { ok: true };
    }
    if (action === 'reveal_library') {
      const libDir = mediaGen.resolveLibraryDir ? mediaGen.resolveLibraryDir() : path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'media-library');
      fs.mkdirSync(libDir, { recursive: true });
      shell.openPath(libDir);
      return { ok: true, path: libDir };
    }
    if (action === 'copy_image') {
      const { clipboard, nativeImage } = require('electron');
      let img = srcPath && fs.existsSync(srcPath) ? nativeImage.createFromPath(srcPath) : null;
      if ((!img || img.isEmpty()) && srcPath && fs.existsSync(srcPath)) {
        try {
          const decoded = await mediaGen.decodeImageBuffer(srcPath);
          if (decoded && decoded.width > 0 && decoded.height > 0 && decoded.data) {
            const { PNG } = require('pngjs');
            const png = new PNG({ width: decoded.width, height: decoded.height });
            decoded.data.copy(png.data);
            img = nativeImage.createFromBuffer(PNG.sync.write(png));
          }
        } catch (_) {}
      }
      if (!img || img.isEmpty()) {
        if (p.dataUrl && typeof p.dataUrl === 'string' && p.dataUrl.startsWith('data:image/')) {
          img = nativeImage.createFromDataURL(p.dataUrl);
        }
      }
      if (!img || img.isEmpty()) return { ok: false, error: 'Could not decode image for clipboard' };
      clipboard.writeImage(img);
      return { ok: true, copied: true };
    }
    if (action === 'saveAs') {
      const ext = path.extname(srcPath).slice(1) || '*';
      const r = await dialog.showSaveDialog(winFor(event), {
        title: 'Save As…',
        defaultPath: path.basename(srcPath),
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }, { name: 'All Files', extensions: ['*'] }],
      });
      if (r.canceled || !r.filePath) return { ok: true, canceled: true };
      fs.copyFileSync(srcPath, r.filePath);
      return { ok: true, path: r.filePath };
    }
    if (action === 'resize') {
      return await mediaGen.editImage({ input_path: srcPath, operation: 'resize', width: Number(p.width) || 800, height: p.height ? Number(p.height) : undefined, cwd }, { store, provider: store.getSettings().provider || {}, orchestrator: store.getOrchestrator(), cwd });
    }
    if (action === 'remove_background' || action === 'upscale' || action === 'ai_edit') {
      return await mediaGen.editImage({ input_path: srcPath, operation: action, instruction: p.instruction || '', model: p.model || '', cwd }, { store, provider: store.getSettings().provider || {}, orchestrator: store.getOrchestrator(), cwd });
    }
    if (action === 'to_gif' || action === 'extract_frames' || action === 'extract_audio') {
      return await mediaGen.editVideo({ input_path: srcPath, operation: action, cwd });
    }
    if (action === 'extract_archive') {
      // Hunt 53 fix: the page chooses destDir, so it gets the same guards as autobot:writeFile (credential store,
      // sandbox write rules, protected targets) and must be inside the project or the app's data/downloads folders,
      // compared with links resolved; extractArchive then refuses entries whose parent is a link leading outside.
      const destDir = paths.resolvePath(String(p.destDir || path.join(path.dirname(srcPath), path.basename(srcPath, path.extname(srcPath)))), cwd);
      const winSec = require('../window-security');
      if (winSec.isBlockedCredentialTarget(destDir, sandbox)) return { ok: false, error: 'modification of Akron credential store is blocked' };
      const wr = sandbox.isWriteAllowed(destDir);
      if (wr && wr.allowed === false) return { ok: false, error: wr.reason || 'write not allowed by the sandbox policy' };
      const why = require('../ipc-confirm').protectedWriteReason(destDir);
      if (why) return { ok: false, error: why };
      if (!studioInsideRoots(destDir, p.cwd)) return { ok: false, error: 'The archive can only be extracted inside the project folder.' };
      return docStudio.extractArchive(srcPath, destDir);
    }
    if (action === 'export_pdf') {
      const doc = await docStudio.readDocument(srcPath, { cwd });
      const outPdf = srcPath.replace(/\.[^.]+$/, '') + '.pdf';
      return await docStudio.generateDocument({ format: 'pdf', output_path: outPdf, title: path.basename(srcPath), markdown: doc.markdown || doc.text || '', cwd });
    }
    return { ok: false, error: `Unknown studioAction: ${action}` };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

function buildMediaKeysSnapshot() {
  const router = require('../orch-router');
  const settings = store.getSettings ? (store.getSettings() || {}) : {};
  const pKeys = (settings && settings.providerKeys) || {};
  let flProvs = {};
  try {
    const fl = require('../freellm').loadConfig();
    if (fl && fl.providers) flProvs = fl.providers;
  } catch (_) {}

  const findInUrlKeys = (matchers) => {
    for (const [u, v] of Object.entries(pKeys)) {
      if (v && String(v).trim() && matchers.some((rx) => rx.test(String(u)))) return String(v).trim();
    }
    return '';
  };

  const hint = (v) => (v ? '••••' + String(v).slice(-4) : '');
  const specs = router.MEDIA_PROVIDER_KEYS || [];
  const providers = specs.map((spec) => {
    let val = '';
    let source = '';
    const sVal = secretstore.get(spec.id);
    if (sVal && String(sVal).trim()) {
      val = String(sVal).trim();
      source = 'secretstore';
    } else if (process.env[spec.id] && String(process.env[spec.id]).trim()) {
      val = String(process.env[spec.id]).trim();
      source = 'env';
    } else if (spec.id === 'GEMINI_API_KEY') {
      const sAlt = secretstore.get('GOOGLE_API_KEY') || process.env.GOOGLE_API_KEY || findInUrlKeys([/generativelanguage\.googleapis\.com/i, /ai\.google/i]);
      const flAlt = (flProvs.gemini && (flProvs.gemini.apiKey || flProvs.gemini.key)) || (flProvs.google && (flProvs.google.apiKey || flProvs.google.key)) || '';
      if (sAlt) { val = String(sAlt).trim(); source = 'configured'; }
      else if (flAlt) { val = String(flAlt).trim(); source = 'freellm'; }
    } else if (spec.id === 'OPENAI_API_KEY') {
      const alt = findInUrlKeys([/api\.openai\.com/i]);
      if (alt) { val = alt; source = 'providerKeys'; }
    } else if (spec.id === 'XAI_API_KEY') {
      const sAlt = findInUrlKeys([/api\.x\.ai/i, /grok\.com/i]);
      const flAlt = (flProvs.xai && flProvs.xai.apiKey) || (flProvs.grok && flProvs.grok.apiKey) || '';
      if (sAlt) { val = String(sAlt).trim(); source = 'providerKeys'; }
      else if (flAlt) { val = String(flAlt).trim(); source = 'freellm'; }
    } else if (spec.id === 'FAL_KEY') {
      const alt = secretstore.get('FAL_API_KEY') || process.env.FAL_API_KEY || findInUrlKeys([/fal\.run|fal\.ai/i]);
      if (alt) { val = String(alt).trim(); source = 'configured'; }
    } else if (spec.id === 'REPLICATE_API_TOKEN') {
      const alt = secretstore.get('REPLICATE_API_KEY') || process.env.REPLICATE_API_KEY || findInUrlKeys([/api\.replicate\.com/i]);
      if (alt) { val = String(alt).trim(); source = 'configured'; }
    } else if (spec.id === 'TOGETHER_API_KEY') {
      const sAlt = findInUrlKeys([/api\.together\.xyz/i]);
      const flAlt = (flProvs.together && flProvs.together.apiKey) || '';
      if (sAlt) { val = String(sAlt).trim(); source = 'providerKeys'; }
      else if (flAlt) { val = String(flAlt).trim(); source = 'freellm'; }
    } else if (spec.id === 'NVIDIA_API_KEY') {
      const sAlt = findInUrlKeys([/nvidia\.com/i]);
      const flAlt = (flProvs.nvidia && (flProvs.nvidia.apiKey || flProvs.nvidia.key)) || '';
      if (sAlt) { val = String(sAlt).trim(); source = 'providerKeys'; }
      else if (flAlt) { val = String(flAlt).trim(); source = 'freellm'; }
    } else if (spec.id === 'CLOUDFLARE_API_TOKEN') {
      const sAlt = secretstore.get('CLOUDFLARE_API_KEY') || process.env.CLOUDFLARE_API_KEY;
      const flAlt = (flProvs.cloudflare && flProvs.cloudflare.apiKey) || '';
      if (sAlt) { val = String(sAlt).trim(); source = 'configured'; }
      else if (flAlt) { val = String(flAlt).trim(); source = 'freellm'; }
    }

    let extraValue = '';
    if (spec.extraField && spec.extraField.id) {
      extraValue = String(
        secretstore.get(spec.extraField.id)
        || process.env[spec.extraField.id]
        || (spec.id === 'CLOUDFLARE_API_TOKEN' && flProvs.cloudflare && (flProvs.cloudflare.accountId || flProvs.cloudflare.account_id))
        || ''
      ).trim();
    }

    return {
      ...spec,
      hasKey: Boolean(val) && (!spec.extraField || Boolean(extraValue)),
      rawKeySet: Boolean(val),
      keyHint: hint(val),
      source,
      extraValue,
    };
  });

  return { ok: true, providers };
}

ipcMain.handle('autobot:mediaKeysGet', () => {
  try {
    return buildMediaKeysSnapshot();
  } catch (e) {
    return { ok: false, providers: [], error: (e && e.message) || String(e) };
  }
});

ipcMain.handle('autobot:mediaKeysSave', (_event, payload = {}) => {
  try {
    const router = require('../orch-router');
    const keys = (payload && payload.keys && typeof payload.keys === 'object') ? payload.keys : {};
    const clearKeys = Array.isArray(payload && payload.clearKeys) ? payload.clearKeys : [];
    for (const [k, v] of Object.entries(keys)) {
      const id = String(k || '').trim();
      if (!id) continue;
      if (typeof v === 'string') {
        const clean = v.trim();
        if (clean && !clean.startsWith('••••')) {
          secretstore.set(id, clean);
        }
      }
    }
    for (const rawId of clearKeys) {
      const id = String(rawId || '').trim();
      if (!id) continue;
      secretstore.del(id);
      if (id === 'GEMINI_API_KEY') secretstore.del('GOOGLE_API_KEY');
      if (id === 'FAL_KEY') secretstore.del('FAL_API_KEY');
      if (id === 'REPLICATE_API_TOKEN') secretstore.del('REPLICATE_API_KEY');
      if (id === 'CLOUDFLARE_API_TOKEN') secretstore.del('CLOUDFLARE_API_KEY');
    }
    const snap = buildMediaKeysSnapshot();
    const catalog = router.listMediaStudioCatalog({
      store,
      provider: (store.getSettings && store.getSettings().provider) || {},
      orchestrator: store.getOrchestrator(),
    });
    return { ...snap, catalog };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

ipcMain.handle('autobot:mediaStudioCatalog', async (_event, payload) => {
  try {
    const p = payload || {};
    const mediaGen = require('../media-gen');
    const router = require('../orch-router');
    const catalog = router.listMediaStudioCatalog({
      store,
      provider: p.provider || store.getSettings().provider || {},
      orchestrator: store.getOrchestrator(),
    });
    const library = mediaGen.listMediaLibrary({ cwd: p.cwd || '', kind: p.kind || 'all', limit: 150 });
    return {
      ok: true,
      ...catalog,
      library,
      libraryDir: mediaGen.resolveLibraryDir(),
    };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

// Magic wand in the composer: rewrite the prompt with a cheap model (DeepSeek key → TokenRouter → current chain).
ipcMain.handle('autobot:enhancePrompt', async (_event, payload) => {
  try {
    const p = payload || {};
    const settings = store.getSettings ? (store.getSettings() || {}) : {};
    return await require('../prompt-enhance').enhancePrompt({
      text: p.text,
      llm: require('../llm'),
      router: require('../orch-router'),
      settings,
      secretstore,
      provider: p.provider || settings.provider || {},
      orchestrator: store.getOrchestrator(),
      buildProviderChain: require('../ide/ai-inline').buildProviderChain,
    });
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

// Live check of every studio model with the keys/URLs the generator uses (free calls only).
ipcMain.handle('autobot:mediaVerifyModels', async (_event, payload) => {
  try {
    const p = payload || {};
    const router = require('../orch-router');
    const opts = { store, provider: p.provider || store.getSettings().provider || {}, orchestrator: store.getOrchestrator() };
    const catalog = router.listMediaStudioCatalog(opts);
    const verified = await require('../media-verify').verifyCatalog({
      catalog,
      imageChain: router.resolveMediaChain({ ...opts, kind: 'image' }),
      videoChain: router.resolveMediaChain({ ...opts, kind: 'video' }),
      force: !!p.force,
    });
    return { ok: true, ...verified };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

ipcMain.handle('autobot:mediaStudioGenerate', async (_event, payload) => {
  try {
    const p = payload || {};
    const mediaGen = require('../media-gen');
    const router = require('../orch-router');
    const cwd = p.cwd || workspace.scratch();
    const ctx = { store, provider: p.provider || store.getSettings().provider || {}, orchestrator: store.getOrchestrator(), cwd };
    if (p.model && String(p.model).toLowerCase() !== 'auto') {
      const cat = router.listMediaStudioCatalog({ store, provider: ctx.provider, orchestrator: ctx.orchestrator });
      const list = p.kind === 'video' ? cat.videoModels : cat.imageModels;
      const entry = (list || []).find((m) => m.id === p.model);
      if (entry && entry.available === false) {
        return {
          ok: false,
          needsApiKey: true,
          configKeyId: entry.configKeyId || '',
          error: `${entry.label} requires ${entry.requiredKeyLabel || 'an API key'} — click Configure to add your API key in Settings.`,
        };
      }
    }
    if (p.kind === 'video') {
      return await mediaGen.generateVideo({
        prompt: p.prompt || 'Akron Motion Studio',
        model: p.model || '',
        aspect_ratio: p.aspect_ratio || '16:9',
        duration_sec: Number(p.duration_sec) || 3,
        format: p.format || 'mp4',
        image_path: p.image_path || '',
        cwd,
      }, ctx);
    }
    if (p.kind === 'edit_image' && p.input_path) {
      return await mediaGen.editImage({
        input_path: p.input_path,
        operation: p.operation || 'ai_edit',
        instruction: p.prompt || p.instruction || '',
        model: p.model || '',
        style: p.style || '',
        cwd,
      }, ctx);
    }
    return await mediaGen.generateImage({
      prompt: p.prompt || '',
      model: p.model || '',
      style: p.style || '',
      aspect_ratio: p.aspect_ratio || '16:9',
      format: p.format || 'png',
      count: Number(p.count) || 1,
      cwd,
    }, ctx);
  } catch (e) {
    return {
      ok: false,
      error: (e && e.message) || String(e),
      ...(e && e.needsApiKey ? { needsApiKey: true, configKeyId: e.configKeyId || '' } : {}),
    };
  }
});

ipcMain.handle('autobot:mediaStudioDelete', async (_event, payload) => {
  try {
    const p = payload || {};
    const mediaGen = require('../media-gen');
    return mediaGen.deleteMediaLibraryItem({ id: p.id || '', path: p.path || '' });
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  }
});

// Generic save-to-file (conversation export/share writes land here; all content
// formatting happens in the renderer). Returns the chosen path or null on cancel.
ipcMain.handle('autobot:saveFile', async (event, { defaultName, content, filters }) => {
  try {
    const r = await dialog.showSaveDialog(winFor(event), {
      title: 'Export',
      defaultPath: defaultName || 'export.txt',
      filters: filters || [{ name: 'All Files', extensions: ['*'] }],
    });
    if (r.canceled || !r.filePath) return { ok: true, path: null };
    // Exports leave the app (shared, synced folders): keys, tokens and typed secrets are masked, and the file is the user's only.
    // Hunt 53: a conversation export also gets its archived (compacted-away) messages back, loses base64
    // attachment payloads and shows the home folder as `~` (chat-archive.exportContent).
    const body = require('../chat-archive').exportContent(content, { defaultName });
    fs.writeFileSync(r.filePath, require('../secret-scrub').scrubSecrets(body), { encoding: 'utf8', mode: 0o600 });
    return { ok: true, path: r.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// "Apply to file" (Claude Code parity): write a code block straight into the
// conversation's project folder (or an absolute/`~`/relative path) with no dialog.
// Re-hunt 33: files that run code or deploy when the project is built, so a write to one is never silent.
function isSensitiveApplyTarget(target) {
  const norm = String(target).replace(/\\/g, '/');
  const base = path.basename(norm);
  return /^(package\.json|package-lock\.json|Makefile|GNUmakefile|Jenkinsfile|Dockerfile|\.gitlab-ci\.yml|\.npmrc|\.env(\..*)?)$/i.test(base)
    || /\.(sh|bash|zsh|command|bat|cmd|ps1)$/i.test(base)
    || /(^|\/)\.(github|circleci)\//i.test(norm);
}
ipcMain.handle('autobot:writeFile', async (event, { file, content, cwd }) => {
  try {
    const winSec = require('../window-security');
    if (!winSec.isTrustedRendererEvent(event)) return { ok: false, error: 'Untrusted renderer origin' };
    if (!file) return { ok: false, error: 'filename required' };
    const target = paths.resolvePath(file, cwd || workspace.scratch());
    if (winSec.isBlockedCredentialTarget(target, sandbox)) return { ok: false, error: 'modification of Akron credential store is blocked' };
    // Re-hunt 8: page script can call this handler too, so it never writes where a write runs code later (shell
    // start-up files, login items, Git hooks/config, Akron's own settings, trust, hooks and server files), and it
    // follows the sandbox's write rules like the agent's own Write tool.
    const wr = sandbox.isWriteAllowed(target);
    if (wr && wr.allowed === false) return { ok: false, error: wr.reason || 'write not allowed by the sandbox policy' };
    const why = require('../ipc-confirm').protectedWriteReason(target);
    if (why) return { ok: false, error: why };
    // Re-hunt 33: the Apply button (and any page script) writes with no card, so a target outside the project folder
    // or a build/CI/script/env file asks through a native box the page cannot click first.
    const root = path.resolve(cwd || workspace.scratch());
    // Re-hunt 41: compared with links resolved too (the nearest existing parent for a new file), so a link in
    // the project (`docs -> ~/Documents`) cannot carry the write outside with no card.
    const realTarget = sandbox.realpathOrResolved(target);
    const realRoot = sandbox.realpathOrResolved(root);
    const outsideOf = (r, t) => { const rel = path.relative(r, t); return rel === '' || rel.startsWith('..') || path.isAbsolute(rel); };
    const outside = outsideOf(root, target) || outsideOf(realRoot, realTarget);
    if (outside || isSensitiveApplyTarget(target) || isSensitiveApplyTarget(realTarget)) {
      const lines = [`Write ${String(content ?? '').length} characters to:`, realTarget !== target ? `${target} (really ${realTarget})` : target, outside ? 'This file is outside the project folder.' : 'This file can run code or change builds and deploys.'];
      if (!(await require('../ipc-confirm').confirm(event, { lines }))) return { ok: false, error: 'Cancelled: the file was not written.', declined: true };
    }
    const dir = path.dirname(target);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(target, String(content ?? ''), 'utf8');
    return { ok: true, path: target };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Item 46i: read answers aloud with the system voice on every platform (voice-io.js:
// `say`, PowerShell System.Speech, spd-say/espeak-ng/espeak). speak() resolves when
// reading ends, so voice mode knows when to listen again; stopSpeak ends it at once.
const voiceIo = require('../voice-io');
const speaker = voiceIo.createSpeaker();
ipcMain.handle('autobot:speak', (e, text) => speaker.speak(text));
ipcMain.handle('autobot:stopSpeak', () => speaker.stop());
ipcMain.handle('autobot:voiceStatus', () => ({ speak: speaker.status(), whisperCpp: !!voiceIo.findWhisperCpp() }));
try { app.on('before-quit', () => speaker.stop()); } catch (_) {}

// Open a URL in the user's default browser (upgrade links, OAuth/SSO portals).
ipcMain.handle('autobot:openExternal', (e, url) => {
  try {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url)) return { ok: false, error: 'invalid url' };
    Promise.resolve(shell.openExternal(url)).catch(() => {});
    return { ok: true };
  } catch (err) { return { ok: false, error: err.message }; }
});

// MCP
ipcMain.handle('autobot:mcpConnect', async (e, cfg) => {
  try {
    // Re-hunt 8: the window cannot start an arbitrary command. A config equal to a saved server connects as before.
    {
      const ic = require('../ipc-confirm');
      let saved = {};
      try { saved = require('../claudeconfig').loadMcpServers(null).servers || {}; } catch (_) { saved = {}; }
      const hit = ic.mcpResolveSaved(cfg, saved);
      if (hit) cfg = ic.mcpSavedConnectConfig(cfg, hit); // connect with the SAVED definition, never the window's object
      else if (!(await ic.confirm(e, { lines: ic.mcpLines(cfg) }))) return { ok: false, error: 'Cancelled: the server was not started.', declined: true };
    }
    const info = await mcp.connect(cfg);
    // stash full defs for agent tool exposure
    const entry = mcp.servers.get(info.serverId);
    entry.fullTools = info.tools || [];
    return { ok: true, serverId: info.serverId, tools: info.tools };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});
ipcMain.handle('autobot:mcpListTools', (e, serverId) => mcp.listTools(serverId));
ipcMain.handle('autobot:mcpCallTool', async (e, serverId, name, args) => {
  try {
    const result = await mcp.callTool(serverId, name, args);
    // Hunt 44: a tool that answered isError failed; the window gets ok:false with its text (and the result).
    if (result && typeof result === 'object' && result.isError) return { ok: false, error: String(result.content || 'the MCP tool reported an error'), result };
    return { ok: true, result };
  } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:mcpDisconnect', (e, serverId) => { mcp.disconnect(serverId); return { ok: true }; });
ipcMain.handle('autobot:mcpStatus', () => mcpStatus());
ipcMain.handle('autobot:mcpConfig', async (e, cwd) => {
  try {
    const dir = cwdFor(cwd);
    if (typeof autoConnectMcp === 'function') {
      await autoConnectMcp(dir, { budgetMs: 8000, wantRea: false }).catch(() => {}); // a slow server keeps starting; the page refreshes its status. REA starts with the first turn that asks for it
    }
    const c = require('../claudeconfig').loadMcpServers(dir);
    return { servers: Object.keys(c.servers || {}), sources: c.sources || [], imported: c.imported || {}, status: mcpStatus() };
  } catch (_) { return { servers: [], sources: [], status: [] }; }
});

// MCP resources
ipcMain.handle('autobot:mcpListResources', async (e, serverId) => {
  try { return { ok: true, resources: await mcp.listResources(serverId) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:mcpReadResource', async (e, serverId, uri) => {
  try { return { ok: true, content: await mcp.readResource(serverId, uri) }; }
  catch (err) { return { ok: false, error: err.message }; }
});

// Interactive question / plan-mode answers
ipcMain.handle('autobot:answerQuestion', async (e, id, answer) => {
  if (questionGate && typeof questionGate.answer === 'function') {
    const r = questionGate.answer(id, answer);
    if (r && r.ok) return r;
  }
  const resolve = pendingQuestions.get(id);
  if (resolve) {
    pendingQuestions.delete(id);
    resolve(answer);
    return { ok: true };
  }
  return { ok: false, error: 'question not found (timed out?)' };
});

// B8 permission prompts (approve/deny/scope/feedback for a mutating tool call).
ipcMain.handle('autobot:answerPermission', async (e, id, payload) => {
  return permGate.answer(id, payload);
});

// Notebooks
ipcMain.handle('autobot:listNotebooks', () => store.listNotebooks());
ipcMain.handle('autobot:getNotebook', (e, name) => store.getNotebook(name));
// A name that is not a plain file name is refused (store.notebookFile), and the page shows why.
ipcMain.handle('autobot:saveNotebook', (e, name, cells) => {
  try { return { ok: true, ...store.writeNotebook(name, cells) }; } catch (err) { return { ok: false, error: err.message }; }
});
// Delete moves the notebook to the Trash, so a wrong click can be undone; plain removal only where there is no Trash.
ipcMain.handle('autobot:deleteNotebook', async (e, name) => {
  const file = store.notebookFile(name);
  if (!file) return { ok: false, error: store.NOTEBOOK_NAME_RULE };
  if (!fs.existsSync(file)) return { ok: true, trashed: false };
  try {
    if (shell && typeof shell.trashItem === 'function') { await shell.trashItem(file); return { ok: true, trashed: true }; }
  } catch (_) { /* no Trash here: remove it */ }
  store.deleteNotebook(name);
  return { ok: true, trashed: false };
});

// Background shells / terminal
ipcMain.handle('autobot:shellStart', async (e, opts) => {
  // Interactive shells re-run rc files, so hand them the runtime dirs to
  // re-prepend once that has happened.
  let pathPrefix = '';
  try { pathPrefix = await runtimePathPrefix(); } catch (_) { /* ignore */ }
  try { return shells.start({ ...(opts || {}), pathPrefix }); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:shellRun', async (e, id, command, opts) => {
  try { return { ok: true, output: await shells.run(id, command, opts || {}) }; }
  catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:shellWrite', (e, id, data) => {
  try { return shells.write(id, data); } catch (err) { return { ok: false, error: err.message }; }
});
ipcMain.handle('autobot:shellRead', (e, id) => { try { return shells.read(id); } catch (_) { return ''; } });
ipcMain.handle('autobot:shellList', async () => { try { return await shells.list(); } catch (_) { return []; } });
ipcMain.handle('autobot:shellKill', (e, id) => { try { return shells.kill(id); } catch (_) { return false; } });

// Repo-aware "Claude Code" mode (B8): git introspection, worktrees + unified diff.
ipcMain.handle('autobot:gitInfo', async (e, cwd) => git.gitInfo(cwd));
ipcMain.handle('autobot:worktreeList', async (e, cwd) => git.listWorktrees(cwd));
ipcMain.handle('autobot:worktreeAdd', async (e, cwd, branch, targetDir) => git.addWorktree(cwd, branch, targetDir));
// A forced remove loses uncommitted work: refuse a worktree with changes or commits on no branch / remote unless the
// caller passes { force: true } AND the owner says yes in a native box (re-hunt 21).
ipcMain.handle('autobot:worktreeRemove', async (e, cwd, targetDir, opts) => {
  try {
    if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
    const c = await require('../worktree-safety').checkWorktree(String(targetDir || ''));
    if (c.ok && c.primary) return { ok: false, error: 'This is the main checkout; it is never removed.' };
    if (c.ok && !c.safe) {
      const reason = (c.reasons || []).join('; ') || 'it has work that is not saved elsewhere';
      if (!(opts && opts.force === true)) return { ok: false, needsConfirm: true, reason, check: c };
      const lines = [`Remove worktree ${c.path}`, ...(c.reasons || []), 'This cannot be undone.'];
      if (!(await require('../ipc-confirm').confirm(e, { lines }))) return { ok: false, needsConfirm: true, declined: true, reason: 'Cancelled: the worktree was not removed.' };
    } else if (!c.ok && require('fs').existsSync(require('path').resolve(String(targetDir || '')))) {
      return { ok: false, error: c.error || 'Could not check the worktree.' };
    }
    return await git.removeWorktree(cwd, targetDir);
  } catch (err) { return { ok: false, error: String((err && err.message) || err) }; }
});
ipcMain.handle('autobot:serverInfo', async () => {
  const st = (await require('../extbridge').status()) || {}; // status() is async
  return {
    running: !!st.running,
    shared: !!st.shared,
    port: st.port || 8766,
    url: `http://127.0.0.1:${st.port || 8766}`,
    wsUrl: `ws://127.0.0.1:${st.port || 8766}`,
    platform: process.platform,
    arch: process.arch,
    pid: process.pid,
    extensionConnected: !!st.extensionConnected,
    connectedClients: st.connectedClients || 0,
  };
});
const GIT_RUN_READONLY = new Set(['diff', 'status', 'log', 'show', 'rev-parse', 'ls-files']);
ipcMain.handle('autobot:gitRun', async (e, cwd, args) => {
  try {
    // No shell: `'git ' + args.join(' ')` ran `;`, `$()` and backticks in a file or branch name as commands
    // (hunt, 12 Dec 2026). Each argument goes to git as it is; an option-looking value cannot become a
    // command, and `-c`/`--exec`-style options that run programs are refused.
    if (!winSec.isTrustedRendererEvent(e)) return { ok: false, stderr: 'Untrusted renderer origin' };
    if (!Array.isArray(args) || !args.length) return { ok: false, stderr: 'git arguments must be a list' };
    // Re-hunt, 12 Dec 2026: a blocklist cannot cover git (aliases, `config core.fsmonitor`, `rebase -x`,
    // `diff --output=~/.zshrc`, a cloned repo's diff.external). Only read-only subcommands, no writing
    // options, and repo-config programs switched off for this call.
    const list = args.map(String);
    const sub = list[0];
    if (!GIT_RUN_READONLY.has(sub)) return { ok: false, stderr: `git ${sub} is not allowed here.` };
    if (list.slice(1).some((a) => /^(--output|--ext-diff|--textconv|--open-files-in-pager|-O|--exec|--upload-pack|--receive-pack|--config-env|-c)(=|$)|^-O./.test(a))) return { ok: false, stderr: 'That git option is not allowed here.' };
    // git-safe: fsmonitor, pager, hooks, diff/textconv drivers and the repository's filter/merge drivers all off.
    const finalArgs = require('../git-safe').safeGitArgs(list, { cwd: cwd || process.cwd() });
    const { execFile } = require('child_process');
    const out = await new Promise((resolve) => {
      execFile('git', finalArgs, { cwd: cwd || process.cwd(), timeout: 15000, maxBuffer: 8 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
        resolve({ ok: !err, stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
    });
    return out;
  } catch (err) { return { ok: false, stderr: err.message }; }
});
ipcMain.handle('autobot:diff', async (e, oldText, newText, label) => git.unifiedDiff(oldText, newText, label));

// ---- Execution Environments (This Computer · SSH Host · Remote Server) ----
function broadcastEnvChanged(state) {
  const s = state || environments.getState();
  for (const w of windows) {
    if (w && !w.isDestroyed()) {
      try { w.webContents.send('autobot:envChanged', s); } catch (_) {}
    }
  }
}
ipcMain.handle('autobot:envGetState', () => environments.getStateReady()); // never blocks on wsl.exe (hunt 65)
ipcMain.handle('autobot:envSetActive', (e, spec) => {
  const res = environments.setActive(spec || { kind: 'local' });
  if (res && res.ok) broadcastEnvChanged(res.state);
  return res;
});
ipcMain.handle('autobot:envSaveSsh', (e, profile) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  const res = environments.saveSshProfile(profile || {});
  if (res && res.ok) broadcastEnvChanged(res.state);
  return res;
});
ipcMain.handle('autobot:envDeleteSsh', (e, id) => {
  const res = environments.deleteSshProfile(id);
  if (res && res.ok) broadcastEnvChanged(res.state);
  return res;
});
ipcMain.handle('autobot:envTestSsh', (e, profileOrId) => environments.testSsh(profileOrId));
ipcMain.handle('autobot:envSaveRemote', (e, profile) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  const res = environments.saveRemoteProfile(profile || {});
  if (res && res.ok) broadcastEnvChanged(res.state);
  return res;
});
ipcMain.handle('autobot:envDeleteRemote', (e, id) => {
  const res = environments.deleteRemoteProfile(id);
  if (res && res.ok) broadcastEnvChanged(res.state);
  return res;
});
ipcMain.handle('autobot:envTestRemote', (e, profileOrId) => environments.testRemote(profileOrId));
ipcMain.handle('autobot:envToggleHostServer', async (e, enabled, opts) => {
  // Re-hunt 28: only the app's own window may start the host server, and turning the feature on asks like setFeatures does.
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  if (enabled) {
    try {
      const ic = require('../ipc-confirm');
      const loose = ic.featureLoosenings(store.getFeatures(), { remoteControl: true, remoteServerEnabled: true });
      if (loose.length && !(await ic.confirm(e, { lines: loose }))) return { ok: false, declined: true, error: 'Declined' };
    } catch (_) { return { ok: false, declined: true, error: 'Declined' }; }
  }
  const res = await environments.toggleHostServer(!!enabled, opts || {});
  try {
    const features = store.setFeatures({
      remoteControl: !!(res && res.running),
      remoteServerEnabled: !!(res && res.running),
    });
    if (typeof applyFeatures === 'function') applyFeatures(features);
    if (typeof broadcast === 'function') broadcast({ type: 'features', features });
  } catch (_) {}
  broadcastEnvChanged(res && res.state);
  return res;
});
ipcMain.handle('autobot:envGetHostToken', (e) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return '';
  return environments.getHostServerToken();
});

// ---- Phase 3: Built-in Dependencies, LSP Auto-Install & GitHub Releases Auto-Updater ----
ipcMain.handle('autobot:depsStatus', () => depManager.getDependenciesStatus());
ipcMain.handle('autobot:depsInstallLsp', (e, id) => depManager.installLspServer(id, {
  onProgress: (evt) => {
    try { e.sender.send('autobot:event', { type: 'dep-lsp', ...evt }); } catch (_) {}
  },
}));
ipcMain.handle('autobot:listGitPlugins', () => ({
  ok: true,
  plugins: typeof pluginsDir.listGitPlugins === 'function' ? pluginsDir.listGitPlugins() : [],
}));
ipcMain.handle('autobot:installGitPlugin', (_e, payload) => {
  if (typeof pluginsDir.installGitPlugin !== 'function') return { ok: false, error: 'Git plugin installer unavailable' };
  // The renderer may not pick install folders or set command-bearing config (hunt, 12 Dec 2026).
  const safe = typeof pluginsDir.sanitizeRendererInstall === 'function' ? pluginsDir.sanitizeRendererInstall(payload || {}) : null;
  if (!safe) return { ok: false, error: 'Git plugin installer unavailable' };
  if (safe.ok === false) return safe;
  return pluginsDir.installGitPlugin(safe);
});
ipcMain.handle('autobot:uninstallGitPlugin', (_e, id) => pluginsDir.uninstallGitPlugin(String(id || '')));
// Featured repo packs (Customizations → Marketplace → Featured packs).
ipcMain.handle('autobot:repoPacksList', () => ({ ok: true, packs: pluginsDir.listFeaturedPacks() }));
ipcMain.handle('autobot:repoPackInstall', (_e, id) => pluginsDir.installFeaturedPack(String(id || '')));
ipcMain.handle('autobot:repoPackUninstall', (_e, id) => pluginsDir.uninstallGitPlugin(String(id || '')));
// Item 58: the project system (electron/projects-store.js).
{
  const P = () => require('../projects-store');
  ipcMain.handle('projects:list', () => ({ ok: true, projects: P().list(), groups: P().groups() }));
  ipcMain.handle('projects:addFolder', (_e, dir, opts) => P().addFolder(String(dir || ''), opts || {}));
  ipcMain.handle('projects:clone', (_e, url, parent, name) => P().cloneRepo(String(url || ''), String(parent || ''), String(name || '')));
  ipcMain.handle('projects:create', (_e, name, parent) => P().createNew(String(name || ''), String(parent || '')));
  ipcMain.handle('projects:setHidden', (_e, id, hidden) => P().setHidden(String(id || ''), Boolean(hidden)));
  ipcMain.handle('projects:rename', (_e, id, name) => P().rename(String(id || ''), String(name || '')));
  ipcMain.handle('projects:setGroup', (_e, id, group) => P().setGroup(String(id || ''), String(group || '')));
  ipcMain.handle('projects:setSettings', async (e, id, settings) => {
    id = String(id || '');
    const ic = require('../ipc-confirm');
    const lines = ic.projectSettingsLines((P().list() || []).find((p) => p.id === id), settings, () => { try { return require('../store').getSettings().permissionMode; } catch (_) { return 'auto'; } });
    if (lines.length && !(await ic.confirm(e, { lines }))) return { ok: false, error: 'Cancelled: the project settings were not saved.', declined: true };
    return P().setSettings(id, settings || {});
  });
  ipcMain.handle('projects:reorder', (_e, ids) => P().reorder(Array.isArray(ids) ? ids.map(String) : []));
  ipcMain.handle('projects:remove', (_e, id) => P().remove(String(id || '')));
  ipcMain.handle('projects:existing', (_e, paths) => ({ ok: true, paths: P().existing(Array.isArray(paths) ? paths.map(String) : []) }));
  // Item 58 (a): New workspace… (electron/project-workspaces.js): a worktree from a branch, an issue or a PR.
  const PWS = () => require('../project-workspaces');
  ipcMain.handle('projects:workspaceSources', (_e, id) => PWS().sources(String(id || '')));
  ipcMain.handle('projects:newWorkspace', (_e, id, opts) => PWS().createWorkspace(String(id || ''), opts && typeof opts === 'object' ? opts : {}));
  // Item 66: Teammates (electron/teammates.js). A check-in is a read-only scheduled
  // task (plan mode) in Akron's Automations, kept in step with the teammate.
  const T = () => require('../teammates');
  const withDirective = (t) => (t ? { ...t, directive: T().directiveFor(t) } : t);
  const syncCheckin = (t) => {
    if (!t || !scheduler) return t;
    const cron = T().CHECKINS[t.checkin] || '';
    const want = Boolean(cron) && !t.paused;
    try {
      if (!want) {
        if (t.automationId) { try { scheduler.remove(t.automationId); } catch (_) {} return (T().update(t.id, { automationId: '' }).teammate) || t; }
        return t;
      }
      const task = { title: `${t.name}: check-in`, description: `Teammate ${t.name} looks around and reports; read only.`, prompt: `${T().directiveFor(t)}\n\n${T().checkinPrompt(t)}`, cadence: 'cron', cron, cwd: t.folder || '', permissionMode: 'plan', durable: true, enabled: true, maxSteps: 12, notifyMode: 'all' };
      if (t.automationId) {
        const r = scheduler.update(t.automationId, task);
        if (r && r.ok !== false) return t;
      }
      const c = scheduler.create(task);
      const id = c && (c.id || (c.task && c.task.id));
      return id ? ((T().update(t.id, { automationId: id }).teammate) || t) : t;
    } catch (_) { return t; }
  };
  const W = () => require('../teammate-work');
  try { require('../teammate-events').bind((evt) => { try { broadcast(evt); } catch (_) {} }); } catch (_) {}
  try { W().stopLeftoverWorkers(); } catch (_) {} // workers cut off when the app last closed (hunt 61)
  // The panel and sidebar row read counts and the last line; the chat carries the open items too.
  // Item 66: the next check-in comes from the automation itself (its next run time).
  const nextCheckinAt = (t) => {
    if (!t || !t.automationId || t.paused || !scheduler || typeof scheduler.list !== 'function') return null;
    try { const a = scheduler.list().find((x) => x && x.id === t.automationId); return (a && a.nextRunAt) || null; } catch (_) { return null; }
  };
  const withWork = (t) => (t ? { ...withDirective(t), work: W().summary(t.id), nextCheckinAt: nextCheckinAt(t) } : t);
  ipcMain.handle('teammates:list', () => ({ ok: true, teammates: T().list().map(withWork) }));
  ipcMain.handle('teammates:items', (_e, id, opts) => ({ ok: true, items: W().listItems(String(id || ''), { includeDone: !(opts && opts.includeDone === false) }), summary: W().summary(String(id || '')) }));
  ipcMain.handle('teammates:activity', (_e, id, opts) => ({ ok: true, events: W().activity(String(id || ''), { n: opts && Number.isInteger(opts.n) ? opts.n : null, limit: (opts && opts.limit) || 200 }).map((e) => ({ ...e, line: W().describe(e) })) }));
  ipcMain.handle('teammates:itemAdd', (_e, id, fields) => { const r = W().addItem(String(id || ''), { ...(fields || {}), by: 'you' }); if (r.ok) require('../teammate-events').emit(id); return r; });
  ipcMain.handle('teammates:itemMove', (_e, id, n, status, reason) => { const r = W().moveItem(String(id || ''), Number(n), String(status || ''), { reason: String(reason || '') }); if (r.ok) require('../teammate-events').emit(id); return r; });
  ipcMain.handle('teammates:itemComment', (_e, id, n, text) => { const r = W().comment(String(id || ''), Number(n), { text, who: 'you' }); if (r.ok) require('../teammate-events').emit(id); return r; });
  // The answer is the user's own words; the window sends `message` to the teammate's home chat.
  ipcMain.handle('teammates:answer', (_e, id, n, text) => { const r = W().answer(String(id || ''), Number(n), text); if (r.ok) require('../teammate-events').emit(id, { kind: 'answered', n: Number(n) }); return r; });
  ipcMain.handle('teammates:worked', (_e, id, ms, convId) => W().worked(String(id || ''), { ms, convId }));
  // A worker chat (teammate_worker) ended its turn: record it on the item and refresh the panels.
  ipcMain.handle('teammates:workerDone', (_e, id, n, info) => {
    const i = info && typeof info === 'object' ? info : {};
    const state = ['done', 'failed', 'stopped'].includes(i.state) ? i.state : 'done';
    const r = W().workerUpdate(String(id || ''), Number(n), { workerId: String(i.workerId || ''), state, summary: String(i.summary || ''), ms: Number(i.ms) || 0, convId: String(i.convId || '') });
    if (r.ok) require('../teammate-events').emit(String(id || ''), { kind: 'worker-' + state, n: Number(n) });
    return r;
  });
  ipcMain.handle('teammates:create', (_e, input) => { const r = T().create(input || {}); return r.ok ? { ok: true, teammate: withWork(syncCheckin(r.teammate)) } : r; });
  ipcMain.handle('teammates:update', (_e, id, fields) => { const r = T().update(String(id || ''), fields || {}); return r.ok ? { ok: true, teammate: withWork(syncCheckin(r.teammate)) } : r; });
  ipcMain.handle('teammates:setPaused', (_e, id, paused) => { const r = T().setPaused(String(id || ''), paused); return r.ok ? { ok: true, teammate: withWork(syncCheckin(r.teammate)) } : r; });
  ipcMain.handle('teammates:remember', (_e, id, line) => T().remember(String(id || ''), line));
  // Item 66: check-in results waiting for the teammate's chat (electron/teammate-checkins.js), and
  // the end of a teammate's turn: its ```memory blocks are applied and the chat shows what changed.
  ipcMain.handle('teammates:takeInbox', (_e, id) => ({ ok: true, items: require('../teammate-checkins').takeInbox(String(id || '')) }));
  ipcMain.handle('teammates:turnDone', (_e, id, info) => {
    const i = info && typeof info === 'object' ? info : {};
    const M = require('../teammate-memory');
    const r = M.applyReply(String(id || ''), String(i.text || ''), { source: 'reply' });
    const since = Number(i.since) || (Date.now() - 10 * 60 * 1000);
    const lines = M.updatesSince(String(id || ''), since).filter((e) => e.source === 'tool' || e.source === 'reply').map((e) => e.line).filter(Boolean).reverse();
    if (r.found && !r.changed && r.line) lines.push(r.line);
    return { ok: true, found: r.found, clean: r.found ? r.clean : null, memoryLines: [...new Set(lines)] };
  });
  ipcMain.handle('teammates:remove', (_e, id) => {
    const t = T().get(String(id || ''));
    if (t && t.automationId && scheduler) { try { scheduler.remove(t.automationId); } catch (_) {} }
    return T().remove(String(id || ''));
  });
}
// Item 52: Claude Code plugin marketplaces (electron/plugin-marketplaces.js).
ipcMain.handle('autobot:marketplaces', () => { const m = require('../plugin-marketplaces'); return { ok: true, official: m.OFFICIAL, orca: m.ORCA_CATALOGS, marketplaces: m.listMarketplaces() }; });
ipcMain.handle('autobot:marketplaceAdd', (_e, spec) => require('../plugin-marketplaces').addMarketplace(String(spec || '')));
ipcMain.handle('autobot:marketplaceRefresh', (_e, id) => require('../plugin-marketplaces').refreshMarketplace(String(id || '')));
ipcMain.handle('autobot:marketplaceRemove', (_e, id) => require('../plugin-marketplaces').removeMarketplace(String(id || '')));
ipcMain.handle('autobot:marketplacePlugins', (_e, id, opts) => require('../plugin-marketplaces').marketplacePlugins(String(id || ''), opts || {}));
ipcMain.handle('autobot:marketplaceInstall', (_e, id, name, opts) => require('../plugin-marketplaces').installFromMarketplace(String(id || ''), String(name || ''), { confirmOverwrite: !!(opts && opts.confirmOverwrite === true) }));
ipcMain.handle('autobot:marketplaceCheckUpdates', (_e, id) => require('../plugin-marketplaces').checkMarketplaceUpdates(String(id || '')));
ipcMain.handle('autobot:marketplaceUpdate', (_e, id, name) => require('../plugin-marketplaces').updateFromMarketplace(String(id || ''), String(name || '')));
// Roadmap Phase 11: ratings and reviews of marketplace plugins (electron/plugin-reviews.js, akroncode.dev).
ipcMain.handle('reviews:summary', (_e, kind, keys) => require('../plugin-reviews').summary(String(kind || ''), Array.isArray(keys) ? keys.slice(0, 100) : []));
ipcMain.handle('reviews:list', (_e, kind, key, page) => require('../plugin-reviews').list(String(kind || ''), String(key || ''), Number(page) || 1));
ipcMain.handle('reviews:save', (_e, kind, key, rating, body) => require('../plugin-reviews').save(String(kind || ''), String(key || ''), Number(rating), String(body == null ? '' : body).slice(0, 4000)));
ipcMain.handle('reviews:remove', (_e, kind, key) => require('../plugin-reviews').remove(String(kind || ''), String(key || '')));
// Item 53: Orca plugins (electron/orca-plugins.js): data parts only; catalogs go through the marketplaces above.
ipcMain.handle('orca:list', () => ({ ok: true, plugins: require('../orca-plugins').list(), catalogs: require('../plugin-marketplaces').ORCA_CATALOGS }));
ipcMain.handle('orca:installRepo', (_e, spec, subdir, opts) => require('../orca-plugins').installFromRepo(String(spec || ''), { subdir: String(subdir || ''), confirmOverwrite: !!(opts && opts.confirmOverwrite === true) }));
ipcMain.handle('orca:remove', (_e, key) => require('../orca-plugins').remove(String(key || '')));
ipcMain.handle('orca:appearance', () => require('../orca-plugins').appearance());
ipcMain.handle('autobot:repoPackSetOptional', (_e, id, patch) => pluginsDir.setRepoPackOptional(String(id || ''), patch || {}));
// Workflow templates never clone or run anything: they add a manual-run automation.
ipcMain.handle('autobot:repoPackAddWorkflow', (_e, payload = {}) => {
  const folder = String((payload && payload.folder) || '').trim();
  if (!folder) return { ok: false, error: 'Choose a folder first' };
  const pack = require('../repo-packs-catalog').BY_ID.get(String(payload.id || ''));
  if (!pack || pack.kind !== 'workflow') return { ok: false, error: 'Not a workflow template' };
  const prompt = require('../swarm-presets').autoresearchPrompt(folder, { experiments: payload.experiments });
  return scheduler.create({
    name: `${pack.name}: ${path.basename(folder)}`,
    description: `Workflow template from ${pack.url} (manual run only)`,
    prompt,
    cwd: folder,
    triggers: [{ type: 'manual' }],
    cadence: 'manual',
    maxSteps: 80,
    permissionMode: 'default',
    notifyOnCompletion: true,
  });
});
ipcMain.handle('autobot:checkPluginAndDepUpdates', async (e, opts = {}) => {
  const apply = !(opts && opts.apply === false);
  const lsp = typeof depManager.checkAndUpdateInstalledLsps === 'function'
    ? await depManager.checkAndUpdateInstalledLsps({
        apply,
        onProgress: (evt) => { try { e.sender.send('autobot:event', { type: 'dep-lsp', ...evt }); } catch (_) {} },
      }).catch((err) => ({ ok: false, error: oneLine(err) }))
    : { ok: true, checkedCount: 0, updatedCount: 0, updatesAvailable: 0, results: [] };
  const gitPlugins = typeof pluginsDir.updateAllGitPlugins === 'function'
    ? await pluginsDir.updateAllGitPlugins({ checkOnly: !apply }).catch((err) => ({ ok: false, error: oneLine(err) }))
    : { ok: true, checkedCount: 0, updatedCount: 0, updatesAvailable: 0, results: [] };
  let runtimes = null;
  if (opts && opts.includeRuntimes && typeof getRuntimes === 'function') {
    try {
      const rt = getRuntimes();
      if (rt) runtimes = apply ? await rt.updateAll() : await rt.checkAll();
    } catch (err) {
      runtimes = { ok: false, error: oneLine(err) };
    }
  }
  return {
    ok: true,
    lsp,
    gitPlugins,
    runtimes,
    status: depManager.getDependenciesStatus(),
  };
});
// 46v: the main process owns the update: the renderer can ask to check, download and apply, but the feed, the
// file, its checksum list and the folder all come from main's own check, and only the file main itself verified
// (signed checksum list + matching SHA-256) can be applied.
let lastUpdateCheck = null;
let lastVerifiedUpdatePath = ''; let lastVerifiedUpdateSha = ''; let lastVerifiedUpdateVersion = '';
// Hunt 45: a caller that names no channel (Settings' Check, the sign-in screen) gets the saved release channel.
const savedUpdateChannel = () => (String((store.getSettings() || {}).updateChannel || '').toLowerCase() === 'prerelease' ? 'prerelease' : 'stable');
const pickUpdateChannel = (opts) => {
  const asked = opts && opts.channel ? String(opts.channel).toLowerCase() : '';
  return asked ? (asked === 'prerelease' ? 'prerelease' : 'stable') : savedUpdateChannel();
};
ipcMain.handle('autobot:updateCheck', async (e, opts) => {
  const channel = pickUpdateChannel(opts);
  const r = await updater.checkForUpdates({ currentVersion: app.getVersion(), channel });
  lastUpdateCheck = r && r.ok ? r : null;
  // Hunt 60 r22: a re-check after the download keeps the verified file (Install used to fail with "Only an update
  // this app downloaded and verified can be installed"); it is dropped only when the check names another version
  // (or no update at all). A failed check (offline) says nothing about the file, so it stays too.
  if (r && r.ok && (!r.updateAvailable || String(r.latestVersion || '') !== lastVerifiedUpdateVersion)) {
    lastVerifiedUpdatePath = ''; lastVerifiedUpdateSha = ''; lastVerifiedUpdateVersion = '';
  }
  return r;
});
// One download at a time: a second call while one runs gets the same promise (two writers would share one .part file).
let updateDownloadInFlight = null;
ipcMain.handle('autobot:updateDownload', (e) => {
  if (updateDownloadInFlight) return updateDownloadInFlight;
  const p = (async () => {
  const chk = lastUpdateCheck || await updater.checkForUpdates({ currentVersion: app.getVersion(), channel: savedUpdateChannel() });
  if (chk && chk.ok && chk.updateAvailable && !chk.asset && chk.noBuildForCpu) return { ok: false, error: chk.message };
  if (!chk || !chk.ok || !chk.updateAvailable || !chk.asset) return { ok: false, error: 'No update to download — check for updates first.' };
  const r = await updater.downloadAndVerifyUpdate({
    asset: chk.asset,
    sumsUrl: chk.sumsUrl,
    currentVersion: app.getVersion(),
    expectVersion: chk.latestVersion,
    channel: chk.channel,
    onProgress: (prog) => {
      try { e.sender.send('autobot:event', { type: 'app-update-progress', ...prog }); } catch (_) {}
    },
  });
  const good = r && r.ok && r.verified && r.signed;
  lastVerifiedUpdatePath = good ? r.path : ''; lastVerifiedUpdateSha = good ? r.sha256 : '';
  lastVerifiedUpdateVersion = good ? String(chk.latestVersion || '') : '';
  return r;
  })();
  updateDownloadInFlight = p;
  const clear = () => { if (updateDownloadInFlight === p) updateDownloadInFlight = null; };
  p.then(clear, clear);
  return p;
});
// The file is hashed again (on a private copy) right before it is opened, and the record is used once.
ipcMain.handle('autobot:updateApply', async (e, stagedPath, applyOpts) => {
  // Hunt 45: a source run (npm start) has no app bundle of its own: process.execPath is Electron's, and the swap
  // would replace that, so it never installs.
  if (!app.isPackaged) return { ok: false, error: 'Updates install only in the installed Akron Code app, not in a development run.' };
  if (!lastVerifiedUpdatePath || stagedPath !== lastVerifiedUpdatePath) return { ok: false, error: 'Only an update this app downloaded and verified can be installed.' };
  // Quitting kills chats, swarms and background commands: ask first unless the user chose "Install now". The verified
  // record is kept so the user can install after the work finishes.
  const force = !!(applyOpts && applyOpts.force === true);
  const running = updater.countRunningWork();
  if (running > 0 && !force) return { ok: false, busy: true, running };
  const file = lastVerifiedUpdatePath; const sha = lastVerifiedUpdateSha;
  lastVerifiedUpdatePath = ''; lastVerifiedUpdateSha = ''; lastVerifiedUpdateVersion = '';
  await require('../own-packages').keep(); // packages added to the Python or Node inside the app, which is replaced now
  return updater.applyUpdate(file, {
    expectSha256: sha,
    appBundlePath: process.platform === 'darwin' ? path.resolve(process.execPath, '..', '..', '..') : undefined,
    quitApp: () => { try { setTimeout(() => app.quit(), 450); } catch (_) {} },
  });
});

// ---- Paradev (Superset) Raw API Subscription Bridge ----
ipcMain.handle('autobot:paradevStatus', async (e, opts = {}) => {
  try { return await require('../paradev-client').getStatus(opts || {}); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:paradevSaveConfig', async (e, payload = {}) => {
  try {
    const pv = require('../paradev-client');
    const saved = pv.saveConfig(payload || {});
    if (saved && saved.configured) pv.ensureParadevMcpConnected(mcp, { force: true }).catch(() => {});
    return saved;
  } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:paradevTranscribe', async (e, payload = {}) => {
  try { return await require('../paradev-client').transcribeAudio(payload || {}); } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:paradevWorkspaces', async (e, payload = {}) => {
  try {
    const pv = require('../paradev-client');
    const act = String((payload && payload.action) || 'list').toLowerCase();
    if (act === 'create') return await pv.createWorkspace(payload);
    if (act === 'delete') return await pv.deleteWorkspace(payload.workspaceId);
    if (act === 'get') return await pv.getWorkspace(payload.workspaceId);
    return await pv.listWorkspaces(payload || {});
  } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:paradevTasks', async (e, payload = {}) => {
  try {
    const pv = require('../paradev-client');
    const act = String((payload && payload.action) || 'list').toLowerCase();
    if (act === 'create') return await pv.createTask(payload);
    if (act === 'update') return await pv.updateTask(payload);
    if (act === 'delete') return await pv.deleteTask(payload);
    if (act === 'statuses') return await pv.listTaskStatuses(payload || {});
    return await pv.listTasks(payload || {});
  } catch (err) { return { ok: false, error: oneLine(err) }; }
});
ipcMain.handle('autobot:paradevAddMcp', async () => {
  try {
    const pv = require('../paradev-client');
    const presets = pv.getMcpServerPresets();
    const added = [];
    for (const srv of presets) {
      try {
        const info = await mcp.connect(srv);
        const entry = mcp.servers.get(info.serverId);
        if (entry) entry.fullTools = info.tools || [];
        added.push(srv.name);
      } catch (_) {}
    }
    return { ok: true, added, status: mcpStatus() };
  } catch (err) { return { ok: false, error: oneLine(err) }; }
});

// The one background update check (runs once shortly after startup, then every 4h). Hunt 45: main.js had a second
// one; together they announced the same version every 4 hours forever, and this one ignored the release channel.
// Each version is now announced once (update-announced.json under the data folder), on the saved channel.
if (!process.env.AKRON_COLD_BOOT_CHECK && process.env.NODE_ENV !== 'test') {
  let updNotify = null;
  const _updSched = updater.createUpdateScheduler({
    intervalMs: 4 * 60 * 60 * 1000,
    getOptions: () => ({ currentVersion: app.getVersion(), channel: savedUpdateChannel() }),
    // It ignored the "automatic update checks" setting: turning it off did not stop checks.
    shouldRun: () => (store.getSettings() || {}).autoUpdateScheduler !== false && require('../net-policy').allowed('updateCheck'),
    announced: updater.announcedVersionStore ? updater.announcedVersionStore() : null,
    // Hunt 46: true only when a window got the event or the OS notification was shown (the scheduler marks the
    // version announced only then), and a click on the notification brings the app forward and opens Settings.
    onUpdateAvailable: (info) => {
      let reached = 0;
      for (const w of windows) {
        try { if (w && !w.isDestroyed()) { w.webContents.send('autobot:event', { type: 'app-update-available', ...info }); reached++; } } catch (_) {}
      }
      let shown = false;
      try {
        updNotify = updNotify || require('../notifications').createNotificationService({
          isPackaged: () => app.isPackaged,
          getWindows: () => Array.from(windows),
          ...updater.updateNotifyWindowHooks({ windows, app }),
        });
        const r = updNotify.notify({ kind: 'update', title: `Akron Code v${info.latestVersion} available`, body: 'Open Settings → Runtimes & Updates to install.' });
        shown = Boolean(r && r.shown);
      } catch (_) {}
      return reached > 0 || shown;
    },
  });
  const _tUpd = setTimeout(() => { _updSched.runOnce().catch(() => {}); _updSched.start(); }, 18000);
  if (_tUpd && typeof _tUpd.unref === 'function') _tUpd.unref();
}
ipcMain.handle('autobot:tokenBudget', (e, payload = {}) => {
  try { return require('../token-budget').analyzeCustomizationBudget(payload); } catch (err) { return { error: err.message, items: [] }; }
});
ipcMain.handle('autobot:setPreventSleep', (e, enabled) => require('../app-system').setPreventSleep(enabled));
ipcMain.handle('autobot:browserRulesCheck', (e, payload = {}) => require('../browser-rules').evaluateBrowserUrlRule(payload.url, payload));
ipcMain.handle('autobot:generateDiagnostics', (e, payload = {}) => require('../diagnostics').generateDiagnosticBundle({
  appVersion: app.getVersion(),
  ...(payload || {}),
}));
{
  const dbg = require('../debug-logger');
  dbg.setAppVersion(app.getVersion());
  dbg.record('info', 'app', 'startup', { version: app.getVersion(), platform: process.platform, arch: process.arch });
  const _tPrune = setTimeout(() => { try { dbg.pruneRuntimeDirs(); } catch (_) {} }, 12000);
  if (_tPrune && typeof _tPrune.unref === 'function') _tPrune.unref();
  ipcMain.handle('autobot:debugLogGet', (_e, limit = 120) => ({
    ok: true,
    config: dbg.getConfig(),
    entries: dbg.tail(limit),
    logPath: dbg.logFilePath(),
  }));
  ipcMain.handle('autobot:debugLogSetConfig', (_e, patch = {}) => ({
    ok: true,
    config: dbg.setConfig(patch || {}),
  }));
  ipcMain.handle('autobot:debugLogClear', () => dbg.clear());
  ipcMain.handle('autobot:debugLogSendReport', async (_e, payload = {}) => dbg.sendReportNow(payload || {}));
}

// Built-in Browser (renderer <webview> registers its guest WebContents; the
// agent tools in tools.js control it through the same controller).
// If an agent tool needs the browser and the pane is closed, ask every renderer
// to mount it. The renderer opens the pane; its <webview> registers the guest
// WebContents; ensureGuest() then resolves.
browser.setEnsurePane(() => {
  for (const w of windows) {
    if (w && !w.isDestroyed()) w.webContents.send('autobot:browserEnsure');
  }
});
// Tab state lives in the renderer; forward agent tab commands there.
browser.setTabCommand((cmd) => {
  for (const w of windows) {
    if (w && !w.isDestroyed()) w.webContents.send('autobot:browserTabsCommand', cmd);
  }
});

ipcMain.handle('autobot:browserRegister', (e, webContentsId) => browser.register(webContentsId, e.sender));
ipcMain.handle('autobot:browserUnregister', (e, webContentsId) => browser.unregister(webContentsId));
ipcMain.handle('autobot:browserLoadURL', (e, url, cwd) => browser.loadURL(url, cwd));
// Resolve a typed/pasted path or folder to a real page URL (folder → index.html)
// so the omnibox behaves like Example's browser instead of landing on a directory.
ipcMain.handle('autobot:resolveUrl', (e, url, cwd) => browser.normalizeUrl(url, cwd));
ipcMain.handle('autobot:browserGoBack', () => browser.goBack());
ipcMain.handle('autobot:browserGoForward', () => browser.goForward());
ipcMain.handle('autobot:browserReload', () => browser.reload());
ipcMain.handle('autobot:browserStop', () => browser.stop());
ipcMain.handle('autobot:browserGetURL', () => browser.getURL());
ipcMain.handle('autobot:browserGetTitle', () => browser.getTitle());
ipcMain.handle('autobot:browserRead', () => browser.read());
ipcMain.handle('autobot:browserEval', (e, code, userGesture) => browser.executeJS(code, userGesture));
ipcMain.handle('autobot:browserClick', (e, selector, index) => browser.click(selector, index));
ipcMain.handle('autobot:browserType', (e, selector, text) => browser.type(selector, text));
ipcMain.handle('autobot:browserPress', (e, key) => browser.press(key));
ipcMain.handle('autobot:browserHover', (e, selector, index) => browser.hover(selector, index));
ipcMain.handle('autobot:browserSelect', (e, selector, value) => browser.select(selector, value));
ipcMain.handle('autobot:browserScroll', (e, direction, amount, selector) => browser.scroll(direction, amount, selector));
ipcMain.handle('autobot:browserWaitFor', (e, selector, timeoutMs) => browser.waitFor(selector, timeoutMs));
// Hunt 53 fix: an explicit id must be a <webview> hosted by the sender (as register() requires), never the main
// window or another window, whose device emulation a full-page capture would otherwise change.
ipcMain.handle('autobot:browserScreenshot', (e, fullPage, webContentsId) => browser.screenshot(fullPage, webContentsId, e && e.sender));
ipcMain.handle('autobot:browserSyncTabs', (e, state) => browser.syncTabs(state));
ipcMain.handle('autobot:browserListTabs', () => browser.listTabs());


// ---- Built-in browser ··· menu (Claude-app parity) ----
// Each item here maps to something that actually happens. "Open in Brave" checks
// that Brave is installed first — if it is not, the renderer is told so and shows
// "Open in default browser" instead of failing silently.
ipcMain.handle('autobot:browserOpenExternal', async (e, url, profile) => {
  if (!url) return { ok: false, error: 'No URL' };
  // 46v: a page in the in-app browser asks for this, so only web and mail links leave (never file:, editor or
  // settings schemes), and Brave is started through the same check, not around it.
  if (!require('../window-security').isSafeExternalUrl(url)) return { ok: false, error: 'This link type cannot be opened outside Akron Code.' };
  const brave = path.join('/Applications', 'Brave Browser.app');
  if (profile === 'brave') {
    if (!fs.existsSync(brave)) return { ok: false, error: 'Brave Browser is not installed', fallback: 'default' };
    const { spawn } = require('child_process');
    try { spawn('/usr/bin/open', ['-b', 'com.brave.Browser', url], { detached: true, stdio: 'ignore' }).unref(); return { ok: true, app: 'Brave Browser' }; }
    catch (err) { return { ok: false, error: String(err && err.message || err), fallback: 'default' }; }
  }
  try { await shell.openExternal(url); return { ok: true, app: 'default browser' }; }
  catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});

ipcMain.handle('autobot:browserSaveScreenshot', async (e, suggestedName) => {
  const shot = await browser.screenshot(false);
  if (!shot || !shot.ok) return shot || { ok: false, error: 'Could not capture the page' };
  const win = BrowserWindow.getFocusedWindow() || [...windows][0];
  const res = await dialog.showSaveDialog(win, {
    title: 'Save screenshot',
    defaultPath: path.join(app.getPath('desktop'), (suggestedName || 'screenshot') + '.png'),
    filters: [{ name: 'PNG image', extensions: ['png'] }],
  });
  if (res.canceled || !res.filePath) return { ok: false, canceled: true };
  try { fs.copyFileSync(shot.path, res.filePath); return { ok: true, path: res.filePath }; }
  catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});

ipcMain.handle('autobot:browserOpenFile', async () => {
  const win = BrowserWindow.getFocusedWindow() || [...windows][0];
  const res = await dialog.showOpenDialog(win, {
    title: 'Open HTML file',
    properties: ['openFile'],
    filters: [{ name: 'Web page', extensions: ['html', 'htm', 'xhtml', 'svg'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
  const file = res.filePaths[0];
  return { ok: true, url: localFileUrl(file), path: file };
});

// Netscape cookies.txt → Chromium cookie store for the browser partition.
ipcMain.handle('autobot:browserImportCookies', async (e, partition) => {
  const win = BrowserWindow.getFocusedWindow() || [...windows][0];
  const res = await dialog.showOpenDialog(win, {
    title: 'Import cookies (Netscape cookies.txt)',
    properties: ['openFile'],
    filters: [{ name: 'Cookies file', extensions: ['txt'] }, { name: 'All files', extensions: ['*'] }],
  });
  if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
  let text;
  try { text = fs.readFileSync(res.filePaths[0], 'utf8'); } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
  const ses = session.fromPartition(partition || 'persist:autobot');
  let added = 0, failed = 0;
  for (const { domain, cpath, secure, httpOnly, expires, name, value } of parseCookiesTxt(text)) {
    const url = (secure ? 'https://' : 'http://') + domain.replace(/^\./, '') + cpath;
    try {
      await ses.cookies.set({
        url, name, value,
        domain: domain.startsWith('.') ? domain : undefined,
        path: cpath,
        secure,
        httpOnly,
        expirationDate: Number(expires) > 0 ? Number(expires) : undefined,
      });
      added += 1;
    } catch (_) { failed += 1; }
  }
  return { ok: true, added, failed, file: res.filePaths[0] };
});

ipcMain.handle('autobot:browserClearData', async (e, partition) => {
  const ses = session.fromPartition(partition || 'persist:autobot');
  try {
    await ses.clearStorageData();
    await ses.clearCache().catch(() => {});
    return { ok: true };
  } catch (err) { return { ok: false, error: String(err && err.message || err) }; }
});

// Dev-server detection for the browser pane ("Dev server found … [Run]").
const devserver = require('../devserver');
// Hunt 58 (d2): only the app's own window may ask (detect reads the folder's package.json and the port owners;
// start runs its npm script). Start also refuses a folder no conversation may work in (the home folder itself,
// the top of the disk, system folders, key stores, Akron's data folder): workspace.refusedWorkspaceDir is that rule.
// project-trust's isFolderTrusted was not used: it means "has an MCP server, hooks, permission rules or a dev
// container approved", which a plain project never has, so it would refuse every ordinary Run click.
const devServerCwd = (cwd) => (typeof cwd === 'string' ? cwd : '');
ipcMain.handle('autobot:devServerDetect', (e, cwd) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  return devserver.detect(devServerCwd(cwd));
});

// ~/.autobot/SWARM.md — instructions for the Swarm supervisor and workers.
ipcMain.handle('autobot:swarmRules', (_e, payload = {}) => {
  try {
    const sr = require('../swarm-rules');
    if (payload.action === 'set') return sr.writeSwarmRules(payload.text);
    if (payload.action === 'reset') return sr.writeSwarmRules(null);
    const text = sr.readSwarmRules();
    return { ok: true, file: sr.swarmFile(), text, isDefault: text === sr.DEFAULT_SWARM_MD };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

// ~/.autobot/PICKER.md — the model picker's own instructions.
ipcMain.handle('autobot:pickerRules', (_e, payload = {}) => {
  try {
    const ap = require('../model-autopick');
    if (payload.action === 'set') return ap.writePickerRules(payload.text);
    if (payload.action === 'reset') return ap.writePickerRules(null);
    const text = ap.readPickerRules();
    return { ok: true, file: ap.pickerFile(), text, isDefault: text === ap.DEFAULT_PICKER_MD };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});

// Orchestrator & Swarm → Pick best models (live test). Pings the strongest few
// models per account through the agent's own adapter, then proposes the
// supervisor and tiers (DeepSeek V4.1 refines when its key is saved). Returns a
// preview; the renderer applies it only when the user presses Apply.
ipcMain.handle('autobot:orchestratorAutoPick', async (e, payload = {}) => {
  try {
    const { normalizeProvider } = require('../llm');
    const autopick = require('../model-autopick');
    const orch = payload.orchestrator || store.getOrchestrator();
    const ping = async (row) => {
      let p;
      try { p = normalizeProvider(await hydrateProvider(normalizeProvider(row))); require('../org-policy').assertProviderAllowed(p); } catch (err) { return { ok: false, error: err.message }; }
      if (p.transport) {
        const msg = await providertransport.chatCompletion(p, [{ role: 'user', content: 'Reply with the single word: ok' }], [], () => {}, null, 16);
        try { require('../helper-lane').ledger.record({ feature: 'provider-test', model: p.model, usage: msg && msg.usage }); } catch (_) {}
        const text = typeof msg.content === 'string' ? msg.content : (Array.isArray(msg.content) ? msg.content.map((x) => (x && x.text) || '').join('') : '');
        return text ? { ok: true } : { ok: false, error: 'empty reply' };
      }
      const res = await fetch(require('../local-router-url').routeLocal(String(p.baseURL || '').replace(/\/*$/, '/') + 'chat/completions'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(p.apiKey ? { authorization: 'Bearer ' + p.apiKey } : {}) },
        body: JSON.stringify({ model: p.model, messages: [{ role: 'user', content: 'Reply with the single word: ok' }], max_tokens: 5, stream: false }),
      });
      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}: ${(await res.text()).slice(0, 140)}` };
    };
    // Item 46p: ranking uses a key of the user's own when there is one: the Auto-Switch Brain's source
    // (DeepSeek, OpenRouter Free, FreeLLMAPI or a connected model), else a DeepSeek key saved earlier.
    // With none, akroncode.dev ranks (Pro only); any other account gets the built-in ranking.
    const tr = require('../task-router');
    const own = rankingAsk(tr, orch);
    const ask = own ? own.ask : null;
    const rank = !ask && managedRouterOn() ? (req) => require('../license').rank(req) : null;
    const out = await autopick.autopick({
      rows: (orch && orch.providers) || [],
      preset: String(payload.preset || 'balanced'),
      ping, ask, rank, askLabel: own ? own.label : '',
      rules: autopick.readPickerRules(),
      onProgress: (evt) => { try { e.sender.send('autobot:autopickProgress', evt); } catch (_) {} },
    });
    // Remembered for 2 h: Auto never makes a model that just failed the live test the Swarm supervisor.
    try { require('fs').writeFileSync(require('path').join((process.env.AUTOBOT_HOME || require('path').join(require('os').homedir(), '.autobot')), 'model-autopick-last.json'), JSON.stringify({ at: Date.now(), results: out.results.map((x) => ({ model: x.model, account: x.account, ok: x.ok, ms: x.ms })) })); } catch (_) {}
    return { ...out, next: autopick.applyToOrchestrator(orch, out) };
  } catch (err) {
    return { ok: false, error: String((err && err.message) || err) };
  }
});
ipcMain.handle('autobot:devServerStart', (e, cwd) => {
  if (!require('../window-security').isTrustedRendererEvent(e)) return { ok: false, error: 'Untrusted renderer origin' };
  const dir = devServerCwd(cwd);
  let why = '';
  try { why = dir ? require('../workspace').refusedWorkspaceDir(require('path').resolve(dir)) : ''; } catch (_) { why = 'a folder that could not be checked'; }
  if (why) return { ok: false, error: `A dev server is not started in ${why}.` };
  return devserver.start(dir);
});

ipcMain.handle('autobot:migrationScan', (e, payload = {}) => {
  try { const imp = require('../importer'); return imp.publicScan(imp.scanExternalConfigs({ cwd: cwdFor(payload.cwd) })); }
  catch (err) { return { ok: false, error: err.message, items: [] }; }
});
ipcMain.handle('autobot:migrationApply', (e, payload = {}) => {
  // Item 46h: re-scan here and import the chosen ids, so MCP env values never travel to the renderer.
  try { return require('../importer').importSelected({ cwd: cwdFor(payload.cwd), selectedIds: payload.selectedIds }); }
  catch (err) { return { ok: false, error: err.message }; }
});

/**
 * Item 46p: the Auto-Switch Brain's own-key source as a prompt -> text function for Pick best models,
 * or null when the user has no key of their own. Keys stay in this process.
 */
function rankingAsk(tr, orch) {
  const settings = (store.getSettings && store.getSettings()) || {};
  let cfg = null;
  try { cfg = tr.resolveAutoRouterConfig({ settings, secretstore, orchestrator: orch, env: process.env }); } catch (_) { cfg = null; }
  if (cfg && cfg.hasKey && cfg.source === 'selected_model' && cfg.routerProvider) {
    const row = cfg.routerProvider;
    return {
      label: cfg.label || 'your router model',
      ask: async (prompt) => (await tr.callSelectedRouterModel({ row, messages: [{ role: 'user', content: prompt }], maxTokens: 1500, timeoutMs: 30000, hydrateProvider })).content,
    };
  }
  // A FreeLLMAPI source with no token counts only when the user chose it (its local router may be off).
  if (cfg && cfg.hasKey && cfg.source !== 'selected_model' && (cfg.apiKey || (settings.autoSwitch && settings.autoSwitch.source === 'freellmapi'))) {
    return {
      label: cfg.source === 'deepseek_api' ? 'DeepSeek V4.1 (your key)' : cfg.source === 'freellmapi' ? 'FreeLLMAPI (your key)' : 'OpenRouter (your key)',
      ask: async (prompt) => {
        const r = await tr.callDeepSeekCompletions({
          apiKey: cfg.apiKey, source: cfg.source, baseURL: cfg.baseURL, fallbackBaseURL: cfg.fallbackBaseURL, model: cfg.model,
          fallbackModels: cfg.fallbackModels, extraHeaders: cfg.extraHeaders, messages: [{ role: 'user', content: prompt }], maxTokens: 1500, timeoutMs: 30000, feature: 'model-autopick',
        });
        return r && r.content;
      },
    };
  }
  const dsKey = secretstore.get('autobot.autoswitch.deepseek_key') || secretstore.get('deepseek-router:apiKey') || '';
  if (!dsKey) return null;
  return {
    label: 'DeepSeek V4.1 (your key)',
    ask: async (prompt) => {
      const r = await tr.callDeepSeekCompletions({
        apiKey: dsKey, baseURL: tr.DEFAULT_AUTO_ROUTER_CONFIG.baseURL, model: tr.DEFAULT_AUTO_ROUTER_CONFIG.model,
        fallbackModels: ['deepseek-v4-pro'], messages: [{ role: 'user', content: prompt }], maxTokens: 1500, timeoutMs: 30000, feature: 'model-autopick',
      });
      return r && r.content;
    },
  };
}

// Dedicated DeepSeek V4.1 Flash Auto-Switch Dispatcher Brain config (3 Sources + Telemetry)
function buildAutoRouterSnapshot(tr, settings) {
  const s = settings || {};
  const sw = s.autoSwitch || {};
  const ar = s.autoRouter || {};
  const source = tr.AUTO_SWITCH_SOURCES[sw.source] ? sw.source : 'openrouter_free';
  const orKey = secretstore.get('autobot.autoswitch.openrouter_key') || '';
  const dsKey = secretstore.get('autobot.autoswitch.deepseek_key') || secretstore.get('deepseek-router:apiKey') || '';
  const flKey = secretstore.get('autobot.autoswitch.freellm_key') || '';
  const hint = (k) => (k ? '••••' + String(k).slice(-4) : '');
  const routerModel = tr.sanitizeRouterModelRow(sw.routerModel);
  const activeKey = source === 'openrouter_free' ? orKey : (source === 'deepseek_api' ? dsKey : (source === 'freellmapi' ? flKey : ''));
  const spec = tr.AUTO_SWITCH_SOURCES[source];
  const hasKey = source === 'selected_model' ? Boolean(routerModel) : Boolean(activeKey || (source === 'freellmapi'));
  return {
    ok: true,
    source,
    defaultForNewSessions: Boolean(sw.defaultForNewSessions),
    hasKey,
    keyHint: hint(activeKey),
    model: source === 'selected_model' ? ((routerModel && routerModel.model) || '') : (source === 'deepseek_api' ? (ar.model || spec.model) : spec.model),
    baseURL: (source === 'deepseek_api' ? (ar.baseURL || spec.baseURL) : spec.baseURL),
    routerModel,
    sources: {
      openrouter_free: { hasKey: Boolean(orKey), keyHint: hint(orKey), model: tr.AUTO_SWITCH_SOURCES.openrouter_free.model, baseURL: tr.AUTO_SWITCH_SOURCES.openrouter_free.baseURL },
      deepseek_api: { hasKey: Boolean(dsKey), keyHint: hint(dsKey), model: ar.model || tr.AUTO_SWITCH_SOURCES.deepseek_api.model, baseURL: ar.baseURL || tr.AUTO_SWITCH_SOURCES.deepseek_api.baseURL },
      freellmapi: { hasKey: true, customKeySet: Boolean(flKey), keyHint: hint(flKey), model: tr.AUTO_SWITCH_SOURCES.freellmapi.model, baseURL: tr.AUTO_SWITCH_SOURCES.freellmapi.baseURL },
      selected_model: { hasKey: Boolean(routerModel), keyHint: '', model: (routerModel && routerModel.model) || '', routerModel },
    },
    telemetry: tr.getDispatcherTelemetry(),
    managed: !hasKey && managedRouterOn(),
    // Item 46p: signed in, but Akron's routing model is Pro only, so Auto needs a key of the user's own.
    paidOnly: !hasKey && serverKeyPaidOnly(),
  };
}
function managedRouterOn() {
  // Plans v2 (item 46u): Akron's routing key is Pro only, so the picker only says "Routing by Akron" then.
  // Item 46p: and not after akroncode.dev answered router_paid_only (the licence cache may lag a plan change).
  try {
    const lic = require('../license');
    const st = lic.status();
    return lic.routerAvailable() && (!st.gate || st.serverKey === true) && !lic.serverKeyRefused() && require('../net-policy').allowed('managedRouter');
  } catch (_) { return false; }
}
function serverKeyPaidOnly() {
  try {
    const lic = require('../license');
    if (!lic.routerAvailable()) return false;
    const st = lic.status();
    if (lic.serverKeyRefused()) return true;
    // Hunt 60 r22: a Pro licence that cannot be confirmed right now is not shown the "part of Pro" upsell.
    return Boolean(st.gate && st.serverKey !== true && !(typeof lic.proUnconfirmed === 'function' && lic.proUnconfirmed()));
  } catch (_) { return false; }
}

ipcMain.handle('autobot:autoRouterGet', () => {
  try {
    const tr = require('../task-router');
    const settings = store.getSettings ? store.getSettings() : {};
    return buildAutoRouterSnapshot(tr, settings);
  } catch (err) {
    return { ok: false, source: 'openrouter_free', hasKey: false, keyHint: '', model: 'deepseek/deepseek-v4.1-flash:free', baseURL: 'https://openrouter.ai/api/v1', error: err.message };
  }
});

ipcMain.handle('autobot:autoRouterSave', (e, payload = {}) => {
  try {
    const tr = require('../task-router');
    const settings = store.getSettings ? store.getSettings() : {};
    const prevSw = (settings && settings.autoSwitch) || {};
    const prevAr = (settings && settings.autoRouter) || {};
    const source = tr.AUTO_SWITCH_SOURCES[payload.source] ? payload.source : (prevSw.source || 'openrouter_free');
    const spec = tr.AUTO_SWITCH_SOURCES[source];

    if (typeof payload.apiKey === 'string' && spec.secretKey) {
      const k = payload.apiKey.trim();
      if (k && !k.startsWith('••••')) {
        secretstore.set(spec.secretKey, k);
        if (source === 'deepseek_api') secretstore.set('deepseek-router:apiKey', k);
      }
    }

    const defaultForNewSessions = payload.defaultForNewSessions !== undefined
      ? Boolean(payload.defaultForNewSessions)
      : Boolean(prevSw.defaultForNewSessions);

    const dsModel = source === 'deepseek_api'
      ? (String(payload.model || prevAr.model || 'deepseek-v4-flash').trim() || 'deepseek-v4-flash')
      : (prevAr.model || 'deepseek-v4-flash');
    const dsBase = source === 'deepseek_api'
      ? (String(payload.baseURL || prevAr.baseURL || 'https://api.deepseek.com/v1').trim().replace(/\/+$/, '') || 'https://api.deepseek.com/v1')
      : (prevAr.baseURL || 'https://api.deepseek.com/v1');

    const dsKeyNow = secretstore.get('autobot.autoswitch.deepseek_key') || secretstore.get('deepseek-router:apiKey') || '';
    // The router model is stored by identity only; its credentials stay where they are.
    const routerModel = payload.routerModel !== undefined ? tr.sanitizeRouterModelRow(payload.routerModel) : tr.sanitizeRouterModelRow(prevSw.routerModel);
    const autoSwitch = { source, defaultForNewSessions, ...(routerModel ? { routerModel } : {}) };
    const nextSettings = store.setSettings({
      autoSwitch,
      autoRouter: {
        hasKey: Boolean(dsKeyNow),
        keyHint: dsKeyNow ? '••••' + String(dsKeyNow).slice(-4) : '',
        model: dsModel,
        baseURL: dsBase,
      },
    });
    return buildAutoRouterSnapshot(tr, nextSettings);
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('autobot:autoRouterClear', (e, payload = {}) => {
  try {
    const tr = require('../task-router');
    const settings = store.getSettings ? store.getSettings() : {};
    const prevSw = (settings && settings.autoSwitch) || {};
    const prevAr = (settings && settings.autoRouter) || {};
    const source = tr.AUTO_SWITCH_SOURCES[payload.source] ? payload.source : (prevSw.source || 'openrouter_free');
    const spec = tr.AUTO_SWITCH_SOURCES[source];

    if (spec.secretKey) secretstore.del(spec.secretKey);
    if (source === 'deepseek_api' || !payload.source) {
      secretstore.del('deepseek-router:apiKey');
    }
    const dsKeyNow = secretstore.get('autobot.autoswitch.deepseek_key') || secretstore.get('deepseek-router:apiKey') || '';
    const nextSettings = store.setSettings({
      // Clearing the "selected model" source forgets the choice (there is no key).
      autoSwitch: { source, defaultForNewSessions: Boolean(prevSw.defaultForNewSessions), ...(source !== 'selected_model' && prevSw.routerModel ? { routerModel: prevSw.routerModel } : {}) },
      autoRouter: {
        hasKey: Boolean(dsKeyNow),
        keyHint: dsKeyNow ? '••••' + String(dsKeyNow).slice(-4) : '',
        model: prevAr.model || 'deepseek-v4-flash',
        baseURL: prevAr.baseURL || 'https://api.deepseek.com/v1',
      },
    });
    return buildAutoRouterSnapshot(tr, nextSettings);
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('autobot:autoRouterTest', async (e, payload = {}) => {
  try {
    const tr = require('../task-router');
    const settings = store.getSettings ? store.getSettings() : {};
    const prevSw = (settings && settings.autoSwitch) || {};
    const prevAr = (settings && settings.autoRouter) || {};
    const source = tr.AUTO_SWITCH_SOURCES[payload.source] ? payload.source : (prevSw.source || 'openrouter_free');
    const spec = tr.AUTO_SWITCH_SOURCES[source];

    if (source === 'selected_model') {
      const choice = payload.routerModel !== undefined ? payload.routerModel : prevSw.routerModel;
      const cfg = tr.resolveAutoRouterConfig({ autoRouterConfig: { source, routerModel: choice }, orchestrator: store.getOrchestrator ? store.getOrchestrator() : null, provider: settings && settings.provider, env: {} });
      if (!cfg.hasKey) return { ok: false, source, sourceLabel: spec.label, error: 'Pick a connected model first.', latencyMs: 0, telemetry: tr.getDispatcherTelemetry() };
      const t0 = Date.now();
      try {
        // An explicit test may include a cold CLI start; turns keep the 3.5s budget.
        const res = await tr.callSelectedRouterModel({ row: cfg.routerProvider, messages: [{ role: 'user', content: 'Reply with OK' }], maxTokens: 16, timeoutMs: 30000 });
        return { ok: true, source, sourceLabel: cfg.label, latencyMs: Math.max(1, Date.now() - t0), modelUsed: res.modelUsed, reply: String(res.content || '').trim().slice(0, 40), telemetry: tr.getDispatcherTelemetry() };
      } catch (err) {
        return { ok: false, source, sourceLabel: cfg.label, latencyMs: Date.now() - t0, error: String((err && err.message) || err), telemetry: tr.getDispatcherTelemetry() };
      }
    }
    const passedKey = (typeof payload.apiKey === 'string' && !payload.apiKey.startsWith('••••')) ? payload.apiKey.trim() : '';
    const storedKey = secretstore.get(spec.secretKey) || (spec.legacySecretKey ? secretstore.get(spec.legacySecretKey) : '') || '';
    const apiKey = passedKey || storedKey || '';
    const model = source === 'deepseek_api'
      ? (String(payload.model || prevAr.model || spec.model).trim() || spec.model)
      : spec.model;
    const baseURL = source === 'deepseek_api'
      ? (String(payload.baseURL || prevAr.baseURL || spec.baseURL).trim() || spec.baseURL)
      : spec.baseURL;
    // A stored key is sent only to the saved or default address, never to a new one from the window (hunt, 12 Dec 2026).
    const nb = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
    if (!passedKey && apiKey && ![prevAr.baseURL, spec.baseURL].some((u) => u && nb(u) === nb(baseURL))) {
      return { ok: false, source, sourceLabel: spec.label, error: 'Type the API key to test a new address (the saved key is only sent to the saved one).', latencyMs: 0, telemetry: tr.getDispatcherTelemetry() };
    }
    return await tr.pingDeepSeekDispatcher({ apiKey, source, baseURL, model });
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ---- Orchestrator Paid & Custom API-Key Providers Manager ----
function buildOrchPaidProvidersSnapshot() {
  const orchRouter = require('../orch-router');
  const settings = store.getSettings ? (store.getSettings() || {}) : {};
  const savedList = Array.isArray(settings.orchPaidProviders) ? settings.orchPaidProviders : [];
  const savedById = new Map();
  for (const item of savedList) {
    if (item && item.id) savedById.set(String(item.id), item);
  }
  const merged = [];
  const seen = new Set();
  for (const preset of orchRouter.ORCH_PAID_API_PRESETS) {
    seen.add(preset.id);
    const saved = savedById.get(preset.id);
    const baseURL = String((saved && saved.baseURL) || preset.baseURL || '').trim();
    const models = (saved && Array.isArray(saved.models) && saved.models.length)
      ? saved.models
      : preset.models;
    const key = orchRouter.resolvePaidProviderApiKey({ orchProviderId: preset.id, baseURL }, { settings, secretstore });
    merged.push({
      id: preset.id,
      name: (saved && saved.name) || preset.name,
      baseURL,
      docsUrl: preset.docsUrl || '',
      editableBaseUrl: true,
      custom: false,
      models: models.map((m) => ({
        id: String(m.id || m.model || m).trim(),
        label: String(m.label || m.id || m.model || m).trim(),
        tier: m.tier || 'heavy',
        contextWindow: Number(m.contextWindow) || 0,
      })).filter((m) => m.id),
      hasKey: Boolean(key),
      keyHint: key ? '••••' + String(key).slice(-4) : '',
    });
  }
  for (const saved of savedList) {
    if (!saved || !saved.id || seen.has(saved.id)) continue;
    seen.add(saved.id);
    const baseURL = String(saved.baseURL || '').trim();
    const key = orchRouter.resolvePaidProviderApiKey({ orchProviderId: saved.id, baseURL }, { settings, secretstore });
    merged.push({
      id: String(saved.id),
      name: String(saved.name || saved.id),
      baseURL,
      docsUrl: saved.docsUrl || '',
      editableBaseUrl: true,
      custom: true,
      models: (Array.isArray(saved.models) ? saved.models : []).map((m) => ({
        id: String(m.id || m.model || m).trim(),
        label: String(m.label || m.id || m.model || m).trim(),
        tier: m.tier || 'heavy',
        contextWindow: Number(m.contextWindow) || 0,
      })).filter((m) => m.id),
      hasKey: Boolean(key),
      keyHint: key ? '••••' + String(key).slice(-4) : '',
    });
  }
  const coveredBases = new Set(merged.map((p) => orchRouter.normBase(p.baseURL || '')).filter(Boolean));
  const addDetectedEndpoint = (rawBase, rawModel, rawName) => {
    const nb = orchRouter.normBase(rawBase || '');
    if (!nb || !/^https?:\/\//i.test(nb) || coveredBases.has(nb)) return;
    const key = orchRouter.resolvePaidProviderApiKey({ baseURL: nb }, { settings, secretstore });
    if (!key && !/^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(nb)) return;
    coveredBases.add(nb);
    let hostLabel = rawName || nb;
    try { hostLabel = rawName || new URL(nb).host; } catch (_) {}
    const slug = 'detected-' + nb.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 36);
    merged.push({
      id: slug,
      name: String(hostLabel),
      baseURL: nb,
      docsUrl: '',
      editableBaseUrl: true,
      custom: true,
      detectedFromSettings: true,
      models: rawModel ? [{ id: String(rawModel).trim(), label: String(rawModel).trim(), tier: 'heavy', contextWindow: 0 }] : [],
      hasKey: Boolean(key),
      keyHint: key ? '••••' + String(key).slice(-4) : '',
    });
  };
  if (settings.provider && settings.provider.baseURL && !settings.provider.oauthProvider) {
    addDetectedEndpoint(settings.provider.baseURL, settings.provider.model, '');
  }
  if (settings.autoRouter && settings.autoRouter.baseURL) {
    addDetectedEndpoint(settings.autoRouter.baseURL, settings.autoRouter.model, 'Auto Router API');
  }
  if (settings.providerKeys && typeof settings.providerKeys === 'object') {
    for (const [rawBase, val] of Object.entries(settings.providerKeys)) {
      if (val && String(val).trim()) addDetectedEndpoint(rawBase, '', '');
    }
  }
  return { ok: true, providers: merged };
}

function makeOrchRowId(baseURL, model) {
  const nb = require('../orch-router').normBase(baseURL);
  return 'gw|' + nb + '|' + String(model || '').trim();
}

ipcMain.handle('autobot:orchPaidProvidersGet', () => {
  try {
    return buildOrchPaidProvidersSnapshot();
  } catch (err) {
    return { ok: false, providers: [], error: oneLine(err) };
  }
});

ipcMain.handle('autobot:orchPaidProviderSave', async (e, payload = {}) => {
  try {
    const orchRouter = require('../orch-router');
    const idRaw = String(payload.id || '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-|-$/g, '');
    const settings = store.getSettings ? (store.getSettings() || {}) : {};
    const savedList = Array.isArray(settings.orchPaidProviders) ? settings.orchPaidProviders.slice() : [];
    // A NEW custom provider (payload.custom) never takes a built-in preset's id or a saved one's: it
    // would have replaced that provider's address and key. The clash is renamed, and savedId says how.
    const id = payload.custom === true
      ? orchRouter.customPaidProviderId(idRaw, savedList.map((p) => p && p.id))
      : (idRaw || ('custom-' + Date.now().toString(36)));
    const preset = orchRouter.ORCH_PAID_API_PRESETS.find((p) => p.id === id);
    const existingIdx = savedList.findIndex((p) => p && p.id === id);
    const existing = existingIdx >= 0 ? savedList[existingIdx] : null;

    const name = String(payload.name || (existing && existing.name) || (preset && preset.name) || id).trim();
    const baseURL = String(payload.baseURL || (existing && existing.baseURL) || (preset && preset.baseURL) || '').trim().replace(/\/+$/, '');
    if (!baseURL || !/^https?:\/\//i.test(baseURL)) {
      return { ok: false, error: 'Valid Base URL starting with http:// or https:// is required' };
    }
    const nb = orchRouter.normBase(baseURL);

    let models = Array.isArray(payload.models)
      ? payload.models
      : ((existing && Array.isArray(existing.models) && existing.models.length) ? existing.models : (preset ? preset.models : []));
    models = models.map((m) => ({
      id: String(m.id || m.model || m).trim(),
      label: String(m.label || m.id || m.model || m).trim(),
      tier: ['small', 'heavy', 'critical'].includes(m.tier) ? m.tier : 'heavy',
      contextWindow: Number(m.contextWindow) || 0,
    })).filter((m) => m.id);

    const nextKeysMap = { ...(settings.providerKeys || {}) };
    const isZaiProvider = id === 'zai_coding' || /api\.z\.ai\/api\/coding/i.test(baseURL);
    // Re-hunt 41: a saved key belongs to the host it was typed for. A new base URL without a newly
    // typed key must not carry the stored key to the new host (a window could otherwise point the
    // row at any server and have Akron send it the key). The old host's own slot stays.
    let keyDropped = false;
    const typedKey = typeof payload.apiKey === 'string' && payload.apiKey.trim() && !payload.apiKey.trim().startsWith('••••');
    if (existing && existing.baseURL && orchRouter.normBase(existing.baseURL) !== nb && !typedKey && !payload.clearKey) {
      try { if (secretstore.get && secretstore.get('autobot.orch_api_key.' + id)) keyDropped = true; } catch (_) {}
      try { secretstore.del('autobot.orch_api_key.' + id); } catch (_) {}
    }
    if (payload.clearKey) {
      try { secretstore.del('autobot.orch_api_key.' + id); } catch (_) {}
      try { secretstore.del('autobot.orch_base_key.' + nb); } catch (_) {}
      if (isZaiProvider && providerOauth && typeof providerOauth.removeAccount === 'function') {
        try { providerOauth.removeAccount('zai', 'coding-plan'); } catch (_) {}
      }
      for (const k of Object.keys(nextKeysMap)) {
        if (orchRouter.normBase(k) === nb) delete nextKeysMap[k];
      }
      if (existing && existing.baseURL) {
        const oldNb = orchRouter.normBase(existing.baseURL);
        if (oldNb && oldNb !== nb) {
          try { secretstore.del('autobot.orch_base_key.' + oldNb); } catch (_) {}
        }
      }
    } else if (typeof payload.apiKey === 'string') {
      const k = payload.apiKey.trim();
      if (k && !k.startsWith('••••')) {
        secretstore.set('autobot.orch_api_key.' + id, k);
        secretstore.set('autobot.orch_base_key.' + nb, k);
        nextKeysMap[nb] = k;
        if (isZaiProvider && providerOauth && typeof providerOauth.addBearer === 'function') {
          try { await providerOauth.addBearer('zai:coding-plan', k, { label: 'Z.ai Coding Plan Key' }); } catch (_) {}
        }
      }
    }

    const record = {
      id,
      name,
      baseURL,
      custom: !preset,
      models,
    };
    if (existingIdx >= 0) savedList[existingIdx] = record;
    else savedList.push(record);
    store.setSettings({ orchPaidProviders: savedList, providerKeys: nextKeysMap });

    let orchestrator = store.getOrchestrator ? (store.getOrchestrator() || { enabled: false, providers: [], activeIndex: -1 }) : null;
    if (orchestrator && payload.clearKey) {
      const filtered = (orchestrator.providers || []).filter((r) => !(r && !r.oauthProvider && (r.orchProviderId === id || orchRouter.normBase(r.baseURL) === nb)));
      let ai = Number(orchestrator.activeIndex);
      if (!filtered.length) ai = -1;
      else if (!Number.isFinite(ai) || ai < 0 || ai >= filtered.length) ai = 0;
      orchestrator = store.setOrchestrator({ ...orchestrator, providers: filtered, activeIndex: ai });
      poolNoticeDeduper.reset();
    } else if (orchestrator && Array.isArray(payload.autoAddModels) && payload.autoAddModels.length) {
      const cur = Array.isArray(orchestrator.providers) ? orchestrator.providers.slice() : [];
      for (const m of payload.autoAddModels) {
        const mid = String(m.id || m.model || m).trim();
        if (!mid) continue;
        const rowId = makeOrchRowId(baseURL, mid);
        if (cur.some((r) => r && (r.id === rowId || (!r.oauthProvider && orchRouter.normBase(r.baseURL) === nb && r.model === mid)))) {
          continue;
        }
        cur.push({
          id: rowId,
          name: name + ' · ' + (m.label || mid),
          baseURL,
          apiKey: '',
          orchProviderId: id,
          model: mid,
          tier: ['small', 'heavy', 'critical'].includes(m.tier) ? m.tier : 'heavy',
          oauth: false,
          oauthProvider: '',
          transport: '',
          contextWindow: Number(m.contextWindow) || 0,
        });
      }
      const ai = Number(orchestrator.activeIndex) >= 0 && Number(orchestrator.activeIndex) < cur.length ? orchestrator.activeIndex : (cur.length ? 0 : -1);
      orchestrator = store.setOrchestrator({ ...orchestrator, enabled: true, providers: cur, activeIndex: ai });
      poolNoticeDeduper.reset();
    }

    const snap = buildOrchPaidProvidersSnapshot();
    return { ...snap, orchestrator, savedId: id, ...(keyDropped ? { keyDropped: true, notice: 'The base URL changed, so the saved key was removed: type the key for the new address.' } : {}) };
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});

ipcMain.handle('autobot:orchPaidProviderDelete', (e, payload = {}) => {
  try {
    const orchRouter = require('../orch-router');
    const id = String(payload.id || '').trim();
    if (!id) return { ok: false, error: 'Provider id is required' };
    const settings = store.getSettings ? (store.getSettings() || {}) : {};
    const savedList = Array.isArray(settings.orchPaidProviders) ? settings.orchPaidProviders : [];
    const target = savedList.find((p) => p && p.id === id);
    const nb = target && target.baseURL ? orchRouter.normBase(target.baseURL) : '';
    try { secretstore.del('autobot.orch_api_key.' + id); } catch (_) {}
    if (nb) try { secretstore.del('autobot.orch_base_key.' + nb); } catch (_) {}
    const nextList = savedList.filter((p) => p && p.id !== id);
    const nextKeysMap = { ...(settings.providerKeys || {}) };
    if (nb) {
      for (const k of Object.keys(nextKeysMap)) {
        if (orchRouter.normBase(k) === nb) delete nextKeysMap[k];
      }
    }
    store.setSettings({ orchPaidProviders: nextList, providerKeys: nextKeysMap });

    let orchestrator = store.getOrchestrator ? (store.getOrchestrator() || { enabled: false, providers: [], activeIndex: -1 }) : null;
    if (orchestrator) {
      const filtered = (orchestrator.providers || []).filter((r) => !(r && !r.oauthProvider && (r.orchProviderId === id || (nb && orchRouter.normBase(r.baseURL) === nb))));
      let ai = Number(orchestrator.activeIndex);
      if (!filtered.length) ai = -1;
      else if (!Number.isFinite(ai) || ai < 0 || ai >= filtered.length) ai = 0;
      orchestrator = store.setOrchestrator({ ...orchestrator, providers: filtered, activeIndex: ai });
      poolNoticeDeduper.reset();
    }
    return { ...buildOrchPaidProvidersSnapshot(), orchestrator };
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});

async function probeProviderModelsEndpoint(baseURL, apiKey, timeoutMs = 8000) {
  const headers = modelsProbeHeaders(baseURL, apiKey);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let data = null;
  try {
    // No redirects: a key header must never follow a redirect to another host (re-hunt 41).
    const resp = await fetch(baseURL + '/models', { headers, signal: ctrl.signal, redirect: 'manual' });
    if (resp.status >= 300 && resp.status < 400) return { ok: false, error: `The server redirects (HTTP ${resp.status}${resp.headers.get('location') ? ' to ' + String(resp.headers.get('location')).slice(0, 120) : ''}): use that address as the base URL.`, models: [] };
    const text = await resp.text();
    if (!resp.ok) return { ok: false, error: `HTTP ${resp.status}: ${text.slice(0, 160)}`, models: [] };
    data = JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
  const rawArr = Array.isArray(data && data.data) ? data.data : (Array.isArray(data && data.models) ? data.models : []);
  const inferTier = (mid) => {
    const s = String(mid || '').toLowerCase();
    if (/(haiku|flash|(?<!ge)mini|nano|8b|7b|air|instant|lite)/.test(s)) return 'small'; // not every "gemini" is a "mini"
    if (/(opus|reasoner|thinking|kimi-k2\.5|r1\b|o[134]\b|pro|ultra|480b|glm-5|gpt-5|grok-4|large)/.test(s)) return 'critical';
    return 'heavy';
  };
  const seenM = new Set();
  const models = [];
  for (const item of rawArr) {
    const mid = String((item && (item.id || item.name || item.model)) || item || '').trim();
    if (!mid || seenM.has(mid)) continue;
    if (/(embed|embedding|whisper|tts|moderation|rerank)/i.test(mid)) continue;
    seenM.add(mid);
    models.push({
      id: mid,
      label: String((item && (item.display_name || item.name)) || mid).trim(),
      tier: inferTier(mid),
      contextWindow: Number(item && (item.context_length || item.contextWindow || item.max_context_length)) || 0,
    });
    if (models.length >= 200) break;
  }
  return { ok: true, models };
}

ipcMain.handle('autobot:orchPaidProviderFetchModels', async (e, payload = {}) => {
  try {
    const orchRouter = require('../orch-router');
    const id = String(payload.id || '').trim();
    const settings = store.getSettings ? (store.getSettings() || {}) : {};
    const savedList = Array.isArray(settings.orchPaidProviders) ? settings.orchPaidProviders : [];
    const existing = savedList.find((p) => p && p.id === id);
    const preset = orchRouter.ORCH_PAID_API_PRESETS.find((p) => p.id === id);
    const baseURL = String(payload.baseURL || (existing && existing.baseURL) || (preset && preset.baseURL) || '').trim().replace(/\/+$/, '');
    if (!baseURL || !/^https?:\/\//i.test(baseURL)) {
      return { ok: false, error: 'Valid Base URL is required before fetching models' };
    }
    const draftKey = (typeof payload.apiKey === 'string' && !payload.apiKey.startsWith('••••')) ? payload.apiKey.trim() : '';
    // The saved key goes only to the address it was saved for (or the preset's). A window-chosen baseURL
    // got the stored key sent to it, and was then saved as the provider's address (hunt, 12 Dec 2026).
    const nb = (u) => String(u || '').trim().replace(/\/+$/, '').toLowerCase();
    const knownBase = [existing && existing.baseURL, preset && preset.baseURL].some((u) => u && nb(u) === nb(baseURL));
    if (!draftKey && !knownBase && payload.baseURL) return { ok: false, error: 'Type the API key for this new address (the saved key is only sent to the address it was saved for).' };
    const apiKey = draftKey || orchRouter.resolvePaidProviderApiKey({ orchProviderId: id, baseURL }, { settings, secretstore });
    if (!apiKey && !/^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(baseURL)) {
      return { ok: false, error: 'Enter or save an API key first to fetch models' };
    }
    const res = await probeProviderModelsEndpoint(baseURL, apiKey, 8000);
    if (!res.ok) return { ok: false, error: res.error };
    const models = res.models;
    if (models.length && id) {
      const nextList = savedList.slice();
      const rec = {
        id,
        name: String(payload.name || (existing && existing.name) || (preset && preset.name) || id),
        baseURL,
        custom: !preset,
        models,
      };
      const idx = nextList.findIndex((p) => p && p.id === id);
      if (idx >= 0) nextList[idx] = rec;
      else nextList.push(rec);
      store.setSettings({ orchPaidProviders: nextList });
    }
    return { ...buildOrchPaidProvidersSnapshot(), models, fetchedCount: models.length };
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});

ipcMain.handle('autobot:orchAutoDetectModels', async () => {
  try {
    const orchRouter = require('../orch-router');
    const cliRunner = require('../cli-runner');
    const modelCatalog = require('../model-catalog');
    const settings = store.getSettings ? (store.getSettings() || {}) : {};
    const savedList = Array.isArray(settings.orchPaidProviders) ? settings.orchPaidProviders.slice() : [];
    const snap = buildOrchPaidProvidersSnapshot();
    const candidates = (snap.providers || []).filter((p) => p && p.baseURL && (p.hasKey || /^https?:\/\/(localhost|127\.0\.0\.1)\b/i.test(p.baseURL)));
    const probed = [];
    let dirty = false;

    if (providerOauth && typeof providerOauth.syncCliAccounts === 'function') {
      try { await providerOauth.syncCliAccounts(); } catch (_) {}
    }
    const subProviders = ((providerOauth && typeof providerOauth.status === 'function' ? providerOauth.status() : null)?.providers || [])
      .filter((pv) => pv && pv.signedIn && (pv.transport === 'cli' || pv.id === 'zai'));

    await Promise.all([
      ...candidates.map(async (p) => {
        try {
          const apiKey = orchRouter.resolvePaidProviderApiKey({ orchProviderId: p.id, baseURL: p.baseURL }, { settings, secretstore });
          const res = await probeProviderModelsEndpoint(p.baseURL, apiKey, 5000);
          if (res.ok && res.models.length) {
            const rec = { id: p.id, name: p.name, baseURL: p.baseURL, custom: Boolean(p.custom), models: res.models };
            const idx = savedList.findIndex((x) => x && x.id === p.id);
            if (idx >= 0) savedList[idx] = rec;
            else savedList.push(rec);
            dirty = true;
            probed.push({ id: p.id, name: p.name, count: res.models.length });
          } else {
            probed.push({ id: p.id, name: p.name, count: p.models.length, error: res.error || '' });
          }
        } catch (err) {
          probed.push({ id: p.id, name: p.name, count: p.models.length, error: oneLine(err) });
        }
      }),
      ...subProviders.map(async (pv) => {
        try {
          let merged = Array.isArray(pv.models) ? [...pv.models] : [];
          if (pv.transport === 'cli') {
            const resolved = await cliRunner.resolveCliBinary({ cliKind: pv.id, cliId: pv.cliId, cliBin: pv.bin }).catch(() => ({ bin: '' }));
            const live = (resolved && resolved.bin && typeof cliRunner.probeCliModels === 'function')
              ? await cliRunner.probeCliModels(pv.id, resolved.bin).catch(() => [])
              : [];
            if (live.length) {
              merged = [...live];
              if (Array.isArray(pv.models)) {
                const seenIds = new Set(live.map((m) => String((m && m.id) || '').toLowerCase()));
                for (const pm of pv.models) {
                  if (pm && pm.id && !seenIds.has(String(pm.id).toLowerCase())) merged.push({ ...pm });
                }
              }
            }
          }
          if (merged.length && modelCatalog && typeof modelCatalog.register === 'function') {
            modelCatalog.register(pv.id, merged);
          }
          probed.push({ id: pv.id, name: pv.label || pv.id, count: merged.length });
        } catch (err) {
          probed.push({ id: pv.id, name: pv.label || pv.id, count: (pv.models && pv.models.length) || 0, error: oneLine(err) });
        }
      }),
    ]);

    if (dirty) store.setSettings({ orchPaidProviders: savedList });
    try { if (typeof broadcast === 'function') broadcast({ type: 'model-catalog-updated' }); } catch (_) {}
    return { ...buildOrchPaidProvidersSnapshot(), probed };
  } catch (err) {
    return { ok: false, providers: [], probed: [], error: oneLine(err) };
  }
});

// ---- AGENTS.md Global & Workspace Editor ----
ipcMain.handle('autobot:agentsMdGet', (_e, cwd) => {
  try {
    return require('../memory').getAgentsMdState(cwd || '');
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});

ipcMain.handle('autobot:agentsMdSave', (_e, payload = {}) => {
  try {
    return require('../memory').saveAgentsMd(payload || {});
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});

ipcMain.handle('autobot:agentsMdReset', (_e, payload = {}) => {
  try {
    return require('../memory').resetAgentsMd(payload || {});
  } catch (err) {
    return { ok: false, error: oneLine(err) };
  }
});

// Akron Doctor (auto-heal) + Reset settings: electron/self-heal.js, electron/settings-reset.js.
try { require('./ipc-self-heal')(ctx); } catch (e) { console.error('self-heal ipc failed:', e && e.message); }
// SSH / VPS hosts (host keys, remote folder browser) + Akron Desktop VM live view.
try { require('./ipc-ssh-vm')(ctx); } catch (e) { console.error('ssh-vm ipc failed:', e && e.message); }
// Security & Audit drawer + Swarm Team & Routing board: electron/audit-stream.js, electron/swarm-routing.js.
try { require('./ipc-security-routing')(ctx); } catch (e) { console.error('security-routing ipc failed:', e && e.message); }
// The board's Stop / Resume for one swarm worker, and resuming a stopped swarm: electron/swarm-control.js.
try { require('./ipc-swarm-control')(ctx); } catch (e) { console.error('swarm-control ipc failed:', e && e.message); }
// Linear: Settings → Git → Linear and the "assign to Akron" agent (electron/linear-agent.js).
try { require('./ipc-linear')(ctx); } catch (e) { console.error('linear ipc failed:', e && e.message); }


return { broadcastEnvChanged };
};
// Pure helpers, exported for tests (hunt 42).
module.exports.modelsProbeHeaders = modelsProbeHeaders;
module.exports.localFileUrl = localFileUrl;
module.exports.parseCookiesTxt = parseCookiesTxt;
module.exports.imageMime = imageMime;
