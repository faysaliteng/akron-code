'use strict';
// verify_ui — "does this page look right?" without screenshots in the main
// agent's context (Gemini audit, module 3).
//
// A UI check used to be a loop of browser_screenshot calls on the turn's own
// model: every picture (~1,500 tokens) stayed in the conversation and was sent
// again on every later step, on a frontier model. This tool loads the page in a
// hidden window at the sizes asked for, answers the cheap questions itself
// (did it load, is it blank, which console errors), and only then shows the
// pictures to the cheapest vision model on the same subscription, which returns
// a few lines. The main agent gets the verdict, never the images.

const fs = require('fs');
const os = require('os');
const path = require('path');

const SIZES = {
  desktop: { width: 1280, height: 800 },
  tablet: { width: 820, height: 1180 },
  phone: { width: 390, height: 844 },
};
// Same-account cheap models that can see images.
const VISION_RE = /(haiku|sonnet|opus|fable|gemini|gpt-|grok|qwen.*vl|glm-[\d.]+v|kimi-k3|llava|vision)/i;

/** An http(s) URL, a localhost address or a file path → a URL a window can load (no credential check). */
function resolveTarget(input, cwd) {
  const s = String(input || '').trim();
  if (!s) return '';
  if (/^(https?|file):\/\//i.test(s)) return s;
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/|$)/i.test(s)) return 'http://' + s;
  let p = s;
  if (p === '~' || p.startsWith('~/')) p = path.join(os.homedir(), p.slice(1));
  if (!path.isAbsolute(p)) p = path.resolve(cwd || process.cwd(), p);
  return require('url').pathToFileURL(p).href;
}

// Hunt 43: a file: target is a picture of that file handed to a model, so a key store (~/.autobot/secrets.json,
// ~/.ssh keys, …) is refused here exactly as the agent's read tools refuse it. A file URL that cannot be parsed
// is refused too.
function isCredentialTarget(url, winSec) {
  if (!/^file:/i.test(String(url || ''))) return false;
  try {
    const p = require('url').fileURLToPath(String(url));
    const ws = winSec || require('./window-security');
    return ws.isBlockedCredentialTarget(p);
  } catch (_) { return true; }
}

// Hunt 58 (d9): an http(s) target on a cloud metadata service (the link-local address, metadata.google.internal, …) holds
// the machine's instance credentials; a picture of it went to a vision model. Refused like docs-index refuses it.
// localhost and intranet pages stay allowed: checking the user's own dev server is what this tool is for.
function metadataTarget(url, docsIndex) {
  let u;
  try { u = new URL(String(url || '')); } catch (_) { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  try { return (docsIndex || require('./docs-index')).metadataHost(u.hostname); } catch (_) { return true; }
}

// Old check folders are removed: every call left its screenshots in the temp folder, which grew without bound.
const KEEP_DIR_MS = 60 * 60 * 1000;
const KEEP_DIRS = 20;
function pruneOldCaptureDirs({ root = os.tmpdir(), now = Date.now(), keepMs = KEEP_DIR_MS, keep = KEEP_DIRS } = {}) {
  let removed = 0;
  try {
    const dirs = fs.readdirSync(root).filter((n) => n.startsWith('akron-verify-ui-')).map((n) => {
      const full = path.join(root, n);
      try { const st = fs.lstatSync(full); return st.isDirectory() ? { full, at: st.mtimeMs } : null; } catch (_) { return null; }
    }).filter(Boolean).sort((a, b) => b.at - a.at);
    dirs.forEach((d, i) => {
      if (i >= keep || now - d.at > keepMs) { try { fs.rmSync(d.full, { recursive: true, force: true }); removed += 1; } catch (_) {} }
    });
  } catch (_) {}
  return removed;
}

/** resolveTarget, but '' for a protected credential file. */
function targetUrl(input, cwd) {
  const u = resolveTarget(input, cwd);
  return u && isCredentialTarget(u) ? '' : u;
}

// The throwaway session gets the same guards as the in-app browser: every file: load (the page, a frame, a
// fetch, a `goto` step) passes the credential check, and no page gets camera, microphone, location or devices.
function guardCaptureSession(ses, { winSec, net } = {}) {
  if (!ses) return;
  const ws = winSec || require('./window-security');
  let n = net;
  if (n === undefined) { try { n = require('electron').net; } catch (_) { n = null; } }
  try { if (n && typeof n.fetch === 'function') ws.guardSessionFileLoads(ses, n); } catch (_) {}
  try { ws.guardSessionPermissions(ses); } catch (_) {}
}

function pickSizes(sizes) {
  const list = (Array.isArray(sizes) ? sizes : (typeof sizes === 'string' ? sizes.split(/[,\s]+/) : []))
    .map((x) => String(x || '').toLowerCase().trim()).filter((x) => SIZES[x]);
  return list.length ? [...new Set(list)].slice(0, 3) : ['desktop', 'phone'];
}

// ---- Multi-step flows (Gemini audit module 3) -------------------------------------
// A step list runs in the hidden window before the screenshot: click, type, press,
// select, check, wait, goto. Typing uses the element's own value setter and fires
// input/change, so React, Vue and plain forms all see it.
const STEP_ACTIONS = new Set(['click', 'type', 'press', 'select', 'check', 'wait', 'goto']);
function normSteps(steps) {
  return (Array.isArray(steps) ? steps : []).slice(0, 20).map((st) => ({
    action: String((st && st.action) || '').toLowerCase(),
    selector: String((st && (st.selector || st.target)) || '').slice(0, 300),
    text: st && st.text != null ? String(st.text).slice(0, 2000) : (st && st.value != null ? String(st.value).slice(0, 2000) : ''),
    key: String((st && st.key) || 'Enter').slice(0, 20),
    ms: Math.max(0, Math.min(10000, Number(st && st.ms) || 0)),
    url: String((st && st.url) || '').slice(0, 2000),
  })).filter((st) => STEP_ACTIONS.has(st.action));
}
function stepScript(st) {
  const sel = JSON.stringify(st.selector);
  const find = `const el = document.querySelector(${sel}); if (!el) return { ok: false, error: 'no element matches ' + ${sel} }; el.scrollIntoView({ block: 'center' });`;
  switch (st.action) {
    case 'click': return `(() => { ${find} el.click(); return { ok: true }; })()`;
    case 'type': return `(() => { ${find} el.focus(); const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : (el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype); const d = Object.getOwnPropertyDescriptor(proto, 'value'); if (d && d.set && !el.isContentEditable) d.set.call(el, ${JSON.stringify(st.text)}); else el.textContent = ${JSON.stringify(st.text)}; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); return { ok: true }; })()`;
    case 'select': return `(() => { ${find} el.value = ${JSON.stringify(st.text)}; el.dispatchEvent(new Event('change', { bubbles: true })); return { ok: el.value === ${JSON.stringify(st.text)}, error: 'no option ' + ${JSON.stringify(st.text)} }; })()`;
    case 'check': return `(() => { ${find} if (!el.checked) el.click(); return { ok: !!el.checked }; })()`;
    case 'press': return `(() => { const el = ${st.selector ? `document.querySelector(${sel})` : 'document.activeElement'} || document.body; const k = ${JSON.stringify(st.key)}; const go = el.dispatchEvent(new KeyboardEvent('keydown', { key: k, code: k, bubbles: true, cancelable: true })); el.dispatchEvent(new KeyboardEvent('keyup', { key: k, code: k, bubbles: true })); if (go && k === 'Enter' && el.form && el.tagName !== 'TEXTAREA') { if (el.form.requestSubmit) el.form.requestSubmit(); else el.form.submit(); } return { ok: true }; })()`;
    case 'wait': return st.selector ? `(async () => { const t0 = Date.now(); while (Date.now() - t0 < ${st.ms || 5000}) { if (document.querySelector(${sel})) return { ok: true }; await new Promise((r) => setTimeout(r, 100)); } return { ok: false, error: 'nothing matched ' + ${sel} + ' within ${st.ms || 5000} ms' }; })()` : `new Promise((r) => setTimeout(() => r({ ok: true }), ${st.ms || 500}))`;
    default: return '({ ok: true })';
  }
}
async function runSteps(wc, steps, baseUrl) {
  const results = [];
  for (let i = 0; i < steps.length; i += 1) {
    const st = steps[i];
    let r = { ok: true };
    try {
      if (st.action === 'goto') await wc.loadURL(new URL(st.url, baseUrl).toString());
      else r = await wc.executeJavaScript(stepScript(st), true) || { ok: true };
    } catch (e) { r = { ok: false, error: String((e && e.message) || e).slice(0, 200) }; }
    results.push({ n: i + 1, action: st.action, selector: st.selector, ok: r.ok !== false, error: r.ok === false ? String(r.error || 'failed') : '' });
    if (r.ok === false) break; // later steps depend on this one
    await new Promise((res) => setTimeout(res, st.action === 'wait' ? 50 : 350));
  }
  return results;
}

/**
 * Load the page once per size in a hidden window and take a JPEG of each.
 * Facts about the page come back with the pictures so a blank page or a crash
 * is caught without any model.
 */
async function capture({ url, sizes, waitMs = 900, timeoutMs = 20000, BrowserWindow, outDir, steps = [], winSec, net }) {
  const BW = BrowserWindow || require('electron').BrowserWindow;
  if (!outDir) pruneOldCaptureDirs();
  const dir = outDir || fs.mkdtempSync(path.join(os.tmpdir(), 'akron-verify-ui-'));
  const shots = [];
  const consoleErrors = [];
  const failedRequests = [];
  let stepResults = [];
  let loadError = '';
  let facts = { title: '', textChars: 0, elements: 0 };
  const flow = normSteps(steps);
  const seen = new Set(); // a call that fails at every size is listed once
  for (const name of pickSizes(sizes)) {
    const sz = SIZES[name];
    // A private, throwaway session per check: no cookies from the user's browsing,
    // and its network log holds only this page's requests.
    const partition = 'verify-ui-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
    const win = new BW({
      show: false,
      width: sz.width,
      height: sz.height,
      useContentSize: true,
      webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, partition },
    });
    try {
      const wc = win.webContents;
      guardCaptureSession(wc.session, { winSec, net }); // before the first load
      // d9: a checked page opens no windows of its own.
      try { if (typeof wc.setWindowOpenHandler === 'function') wc.setWindowOpenHandler(() => ({ action: 'deny' })); } catch (_) {}
      try {
        const wr = wc.session && wc.session.webRequest;
        // d9: no request of the page (a frame, a fetch, a `goto` step) reaches a cloud metadata address.
        if (wr && wr.onBeforeRequest) wr.onBeforeRequest({ urls: ['<all_urls>'] }, (d, cb) => cb({ cancel: metadataTarget(d.url) }));
        const note = (d, what) => {
          const k = `${d.method} ${d.url} ${what}`;
          if (seen.has(k) || failedRequests.length >= 12 || /^(data|blob|devtools|chrome-extension):/.test(d.url) || /\/favicon\.ico(\?|$)/.test(d.url)) return;
          seen.add(k);
          failedRequests.push({ size: name, method: d.method, url: String(d.url).slice(0, 200), what: d.resourceType && d.resourceType !== 'other' ? `${what} (${d.resourceType})` : what });
        };
        if (wr && wr.onCompleted) wr.onCompleted({ urls: ['<all_urls>'] }, (d) => { if (Number(d.statusCode) >= 400) note(d, String(d.statusCode)); });
        if (wr && wr.onErrorOccurred) wr.onErrorOccurred({ urls: ['<all_urls>'] }, (d) => { if (d.error !== 'net::ERR_ABORTED') note(d, d.error); });
      } catch (_) {}
      wc.on('console-message', (e, lvl, msg) => {
        // Electron 35+ passes one event object ({ level: 'error', message }); older ones (event, 3, message).
        const level = e && e.level !== undefined ? e.level : lvl;
        const message = e && e.message !== undefined ? e.message : msg;
        if ((level === 'error' || Number(level) >= 3) && consoleErrors.length < 12) consoleErrors.push(String(message || '').slice(0, 300));
      });
      wc.on('did-fail-load', (_e, code, desc, failedUrl, isMain) => {
        if (isMain !== false && Number(code) !== -3) loadError = `${desc || 'load failed'} (${code}) at ${failedUrl || url}`;
      });
      await Promise.race([
        win.loadURL(url).catch((e) => { if (!loadError) loadError = String((e && e.message) || e); }),
        new Promise((resolve) => setTimeout(resolve, timeoutMs)),
      ]);
      if (loadError) break;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
      if (flow.length) {
        const r = await runSteps(wc, flow, url);
        if (!stepResults.length || r.some((x) => !x.ok)) stepResults = r.map((x) => ({ ...x, size: name }));
        await new Promise((resolve) => setTimeout(resolve, Math.min(waitMs, 600)));
      }
      try {
        facts = await wc.executeJavaScript(`(() => ({ title: document.title || '', textChars: (document.body && document.body.innerText || '').trim().length, elements: document.querySelectorAll('body *').length }))()`, true);
      } catch (_) {}
      const img = await wc.capturePage();
      const sized = img.getSize().width > 1024 ? img.resize({ width: 1024 }) : img;
      const file = path.join(dir, `${name}.jpg`);
      fs.writeFileSync(file, sized.toJPEG(70));
      shots.push({ size: name, width: sz.width, height: sz.height, file, dataUrl: 'data:image/jpeg;base64,' + sized.toJPEG(70).toString('base64') });
    } finally {
      let ses = null;
      try { ses = win.webContents.session; } catch (_) {}
      try { win.destroy(); } catch (_) {}
      if (ses) { ses.clearStorageData().catch(() => {}); ses.clearCache().catch(() => {}); }
    }
  }
  return { shots, consoleErrors, failedRequests, steps: stepResults, loadError, facts, dir };
}

/** One close-up of the failure: the area the model pointed at, from that size's screenshot. */
function cropFailure(cap, where, { nativeImage } = {}) {
  try {
    const shot = (cap.shots || []).find((x) => where && x.size === where.size) || (cap.shots || [])[0];
    if (!shot) return '';
    const NI = nativeImage || require('electron').nativeImage;
    const img = NI.createFromPath(shot.file);
    const { width, height } = img.getSize();
    if (!width || !height) return '';
    const f = (v, d) => (Number.isFinite(Number(v)) ? Math.max(0, Math.min(1, Number(v))) : d);
    let x = f(where && where.x, 0); let y = f(where && where.y, 0); let w = f(where && where.w, 1); let h = f(where && where.h, 0.5);
    const pad = 0.04;
    x = Math.max(0, x - pad); y = Math.max(0, y - pad); w = Math.min(1 - x, w + 2 * pad); h = Math.min(1 - y, h + 2 * pad);
    const rect = { x: Math.round(x * width), y: Math.round(y * height), width: Math.max(16, Math.round(w * width)), height: Math.max(16, Math.round(h * height)) };
    rect.width = Math.min(rect.width, width - rect.x); rect.height = Math.min(rect.height, height - rect.y);
    const out = path.join(cap.dir, 'failure.jpg');
    fs.writeFileSync(out, img.crop(rect).toJPEG(80));
    return out;
  } catch (_) { return ''; }
}

/** The cheapest model on the turn's own subscription that can see images. */
function visionProvider(provider) {
  if (!provider || !provider.model || String(provider.model).toLowerCase() === 'auto') return null;
  let fast = null;
  try { fast = require('./orch-router').selectFastConversationalModel(provider); } catch (_) {}
  if (fast && fast.model && VISION_RE.test(fast.model)) return { ...fast, _disableThinking: true };
  return VISION_RE.test(String(provider.model)) ? { ...provider, _disableThinking: true } : null;
}

/**
 * Up to three vision models to try, cheapest same-account first: the turn's own
 * provider, then (for a CLI calling through the bridge, or in Auto mode) the
 * selected model and the enabled pool from settings. A row that fails (no
 * credit, signed out) is skipped for the next one, so only a subscription that
 * answers is used.
 */
function visionCandidates(primary, store) {
  const rows = [primary];
  try {
    const st = store || require('./store');
    const s = st.getSettings() || {};
    rows.push(s.provider);
    const orch = st.getOrchestrator();
    for (const p of (orch && Array.isArray(orch.providers) ? orch.providers : [])) if (p && p.enabled !== false) rows.push(p);
  } catch (_) {}
  const out = [];
  const seen = new Set();
  for (const r of rows) {
    const v = visionProvider(r);
    if (!v) continue;
    const k = `${v.oauthProvider || v.baseURL || ''}|${v.model}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(v);
    if (out.length >= 3) break;
  }
  return out;
}

function verdictPrompt(expect, shots, facts, viaFiles) {
  const lines = [
    'You check whether a web page looks right. Be strict and brief.',
    `Expected: ${String(expect || 'a complete, readable page with no broken layout, overlapping text, cut-off content or empty areas where content should be').slice(0, 1200)}`,
    `Page title: ${facts.title || '(none)'}; visible text: ${facts.textChars} characters.`,
    viaFiles
      ? `Look at these screenshots with the Read tool: ${shots.map((s) => `${s.file} (${s.size}, ${s.width}px wide)`).join('; ')}.`
      : `Screenshots attached: ${shots.map((s) => `${s.size} (${s.width}px wide)`).join(', ')}.`,
    'Look closely at floating things (chat bubbles, cookie bars, sticky headers, toasts) and at every screen edge: anything covering or cutting off text or a button is an issue, even if small.',
    ...(facts.steps && facts.steps.length ? [`The page was used first: ${facts.steps.map((s) => `${s.n}. ${s.action}${s.selector ? ' ' + s.selector : ''}${s.ok ? '' : ` FAILED (${s.error})`}`).join('; ')}. Judge the screen as it is after these steps.`] : []),
    ...(facts.failedRequests && facts.failedRequests.length ? [`Failed network calls: ${facts.failedRequests.map((r) => `${r.method} ${r.url} → ${r.what}`).join('; ')}. If the page needs one of these (its API, a script, a stylesheet, an image it shows), pass is false.`] : []),
    'Reply with JSON only: {"pass": true|false, "summary": "<one sentence>", "issues": ["<short, concrete: what, where, at which size>"], "where": {"size": "desktop|tablet|phone", "x": 0-1, "y": 0-1, "w": 0-1, "h": 0-1}}. pass is false if anything expected is missing or broken. "where" is the box (fractions of that screenshot) around the main problem; leave it out when pass is true.',
  ];
  return lines.join('\n');
}

function parseVerdict(text) {
  const s = String(text || '');
  const m = s.match(/\{[\s\S]*\}/);
  if (m) {
    try {
      const j = JSON.parse(m[0]);
      return {
        pass: j.pass === true,
        summary: String(j.summary || '').slice(0, 300),
        issues: (Array.isArray(j.issues) ? j.issues : []).map((x) => String(x || '').slice(0, 240)).filter(Boolean).slice(0, 8),
        where: j.where && typeof j.where === 'object' ? { size: String(j.where.size || ''), x: Number(j.where.x), y: Number(j.where.y), w: Number(j.where.w), h: Number(j.where.h) } : null,
      };
    } catch (_) {}
  }
  return null; // not a verdict (an error text, a refusal): the caller tries the next model
}

function report(v) {
  const out = [`UI check: ${v.pass ? 'PASS' : 'FAIL'}${v.summary ? ' — ' + v.summary : ''}`];
  for (const i of v.issues || []) out.push(`- ${i}`);
  if (v.steps && v.steps.length) out.push(`Steps: ${v.steps.map((s) => `${s.n} ${s.action}${s.selector ? ' ' + s.selector : ''} ${s.ok ? 'ok' : `FAILED${s.size ? ' at ' + s.size : ''} (${s.error})`}`).join('; ')}`);
  if (v.failedRequests && v.failedRequests.length) out.push(`Failed network calls (${v.failedRequests.length}): ${v.failedRequests.slice(0, 5).map((r) => `${r.method} ${r.url} → ${r.what}`).join(' | ')}`);
  if (v.consoleErrors && v.consoleErrors.length) out.push(`Console errors (${v.consoleErrors.length}): ${v.consoleErrors.slice(0, 4).join(' | ')}`);
  if (v.failureShot) out.push(`Failure close-up: ${v.failureShot}`);
  if (v.model) out.push(`Checked by ${v.model} at ${v.sizes.join(', ')}.`);
  if (v.dir) out.push(`Screenshots: ${v.dir} (open one only if you must see it).`);
  return out.join('\n');
}

/**
 * Run the check. Everything external is injectable for tests:
 * captureFn(opts) → capture result; ask(prompt, shots, provider) → model text.
 */
async function verifyUi(args = {}, deps = {}) {
  const url = resolveTarget(args.url || args.path || args.file, deps.cwd || args.cwd);
  if (!url) return 'Error: url required (an http(s) address, localhost:PORT, or a file path).';
  if (isCredentialTarget(url, deps.winSec)) return 'Error: this file holds a key, a token or a password; Akron Code keeps it private and will not load or show it.';
  if (metadataTarget(url)) return 'Error: this address is a cloud metadata service (it holds the machine\'s credentials); Akron Code will not load or show it.';
  const sizes = pickSizes(args.sizes || args.size);
  const cap = await (deps.captureFn || capture)({ url, sizes, waitMs: Number(args.waitMs) || undefined, BrowserWindow: deps.BrowserWindow, steps: args.steps });
  cap.failedRequests = cap.failedRequests || []; cap.steps = cap.steps || [];
  const extra = { consoleErrors: cap.consoleErrors, failedRequests: cap.failedRequests, steps: cap.steps };
  if (cap.loadError) return report({ pass: false, summary: `the page did not load: ${cap.loadError}`, issues: [], ...extra, sizes, dir: '' });
  if (!cap.shots.length) return report({ pass: false, summary: 'no screenshot could be taken', issues: [], consoleErrors: cap.consoleErrors, sizes, dir: cap.dir });
  if ((cap.facts.textChars || 0) === 0 && (cap.facts.elements || 0) < 3) {
    return report({ pass: false, summary: 'the page is blank (no visible text and almost no elements)', issues: [], ...extra, sizes, dir: cap.dir });
  }
  const candidates = deps.candidates || visionCandidates(deps.provider, deps.store);
  if (!candidates.length) {
    return report({ pass: cap.consoleErrors.length === 0 && cap.failedRequests.length === 0 && cap.steps.every((x) => x.ok), summary: `loaded with ${cap.facts.textChars} characters of text; no vision model on your subscriptions, so the look was not judged`, issues: [], ...extra, sizes, dir: cap.dir });
  }
  let lastErr = '';
  for (const prov of candidates) {
    let text = '';
    try {
      text = await (deps.ask || askModel)({ provider: prov, shots: cap.shots, facts: { ...cap.facts, steps: cap.steps, failedRequests: cap.failedRequests }, expect: args.expect || args.goal || '', dir: cap.dir, signal: deps.signal });
    } catch (e) {
      lastErr = String((e && e.message) || e).slice(0, 200);
      if (deps.signal && deps.signal.aborted) break;
      continue;
    }
    if (!String(text || '').trim()) { lastErr = `${prov.model} gave no answer`; continue; }
    const v = parseVerdict(text);
    if (!v) { lastErr = `${prov.model}: ${String(text).replace(/\s+/g, ' ').trim().slice(0, 160)}`; continue; }
    // A failed step fails the check even if the screen looks fine.
    const stepFail = cap.steps.find((x) => !x.ok);
    const pass = v.pass && !stepFail;
    const failureShot = pass ? '' : (deps.cropFn || cropFailure)(cap, v.where, { nativeImage: deps.nativeImage });
    return report({ ...v, pass, summary: stepFail && v.pass ? `step ${stepFail.n} failed: ${stepFail.error}` : v.summary, ...extra, model: prov.model, sizes, dir: cap.dir, failureShot });
  }
  return report({ pass: false, summary: `the vision check failed: ${lastErr || 'no model answered'}`, issues: [], ...extra, sizes, dir: cap.dir });
}

/** Ask the vision model. CLI subscriptions read the files; API models get the images inline. */
async function askModel({ provider, shots, facts, expect, dir, signal }, { llm = require('./llm'), cli = require('./cli-runner'), lane = require('./helper-lane') } = {}) {
  if (cli.isCliProvider(provider)) {
    let text = '';
    let usage = null; let served = '';
    try {
      const out = await llm.runAgent({
        provider,
        messages: [{ role: 'user', content: verdictPrompt(expect, shots, facts, true) }],
        cwd: dir,
        maxSteps: 6,
        workerTurn: 'planner', // read-only tools; short instructions
        permissionMode: 'auto',
        useMemory: false,
        signal,
        emit: (evt) => {
          if (!evt) return;
          if (evt.type === 'delta' && evt.text && !evt.thinking) text += evt.text;
          // The run's own totals (not live ticks, not a sub-run's): what this check cost.
          else if ((evt.type === 'usage' || evt.type === 'done') && evt.usage && !evt.live && !evt.subrun) { usage = evt.usage; served = evt.model || served; }
        },
      });
      const last = Array.isArray(out) ? [...out].reverse().find((m) => m && m.role === 'assistant' && typeof m.content === 'string' && m.content.trim()) : null;
      return text || (last ? last.content : '');
    } finally {
      // Item 72 (b): through a subscription CLI the check is an agent run, not a chatOnce, so it was never in the
      // side-call ledger (round on 1.7.51, 5 Dec). Meter it here like every other side call (numbers only).
      try { lane.ledger.record({ feature: 'verify-ui', model: String(served || (provider && provider.model) || ''), usage }); } catch (_) {}
    }
  }
  const r = await llm.chatOnce({
    provider,
    feature: 'verify-ui', // item 72: metered; images are never cut
    maxTokens: 400,
    signal,
    messages: [{ role: 'user', content: [{ type: 'text', text: verdictPrompt(expect, shots, facts, false) }, ...shots.map((s) => ({ type: 'image_url', image_url: { url: s.dataUrl } }))] }],
  });
  return r && r.content;
}

const TOOL_DEF = {
  name: 'verify_ui',
  description: 'Check that a web page or local HTML file looks right and works WITHOUT putting screenshots in your context. Loads it in a hidden window at desktop and phone sizes (or the sizes you pass), can first run a flow of steps (type, click, wait, …), reports load failures, blank pages, failed steps, failed network calls and console errors, and has the cheapest vision model on this subscription judge the screenshots against `expect`. Returns a few lines: PASS/FAIL, issues, and on failure the path of one cropped close-up. Use this instead of browser_screenshot loops when you need to know whether a UI is right.',
  parameters: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'http(s) URL, localhost:PORT, or a path to an .html file' },
      expect: { type: 'string', description: 'What should be visible or true, e.g. "login form centred, header with logo, no overlapping text on phone"' },
      sizes: { type: 'array', items: { type: 'string', enum: ['desktop', 'tablet', 'phone'] }, description: 'Default: desktop and phone' },
      waitMs: { type: 'number', description: 'Extra wait after load for animations or data (default 900)' },
      steps: { type: 'array', description: 'Use the page before judging it, in order: {"action":"type","selector":"#email","text":"a@b.c"}, {"action":"click","selector":"button[type=submit]"}, {"action":"wait","selector":".dashboard"} (or {"action":"wait","ms":800}), {"action":"press","key":"Enter"}, {"action":"select","selector":"#plan","text":"pro"}, {"action":"check","selector":"#terms"}, {"action":"goto","url":"/settings"}. A step whose element is missing fails the check.', items: { type: 'object' } },
    },
    required: ['url'],
  },
};

module.exports = { metadataTarget, pruneOldCaptureDirs, verifyUi, askModel, capture, cropFailure, normSteps, stepScript, runSteps, targetUrl, resolveTarget, isCredentialTarget, guardCaptureSession, pickSizes, visionProvider, visionCandidates, verdictPrompt, parseVerdict, report, TOOL_DEF, SIZES };
