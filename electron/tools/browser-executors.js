'use strict';
const computer = require('../computer');
const chrome = require('../chrome');
const browser = require('../browser');
const untrusted = require('../untrusted');
const verify = require('../computer-verify');

// Hunt 42: the project folder that bounds which local files the agent may open in a browser. The run's own folder
// (execCtx.workspaceCwd) is used whenever the tool runner passes it, even when empty: the `cwd` argument can be set
// by the model, so it counts only for direct callers that pass no run context.
function agentWorkspace(cwd, execCtx) {
  const c = execCtx || {};
  if (Object.prototype.hasOwnProperty.call(c, 'workspaceCwd')) return c.workspaceCwd || null;
  return cwd || null;
}

// See → act → check (computer-verify.js): the check's line follows the action's own text.
const withNote = (text, note) => (note ? `${text}\n${note}` : text);
const pointOf = (r) => (r && Number.isFinite(Number(r.x)) && Number.isFinite(Number(r.y)) ? { x: Number(r.x), y: Number(r.y) } : null);
const AX_VIA_TEXT = {
  'ax-press': 'Accessibility',
  'uia-invoke': 'UI Automation', 'uia-toggle': 'UI Automation', 'uia-select': 'UI Automation', 'uia-expand': 'UI Automation',
  'atspi-action': 'AT-SPI',
};


// ---- Checkout enforcement (re-hunt 9, hardened in re-hunt 10) ----
// On a checkout / payment page the final pay action never runs on the model's say-so. The executor asks the
// user (ctx.askUser, the same card as AskUserQuestion; it always asks, whatever the permission mode) and runs
// the action only on the exact approve answer. Normal steps (address, shipping, card fields) are unaffected.
// Fail closed: when the page probe cannot run, the URL/title alone decide (a checkout-looking page asks).
const PAY_APPROVE = 'Yes, pay now';
const PAY_DECLINE = 'No, do not pay';
const RUN_APPROVE = 'Yes, run it';
const RUN_DECLINE = 'No, do not run it';
const ASK_TIMEOUT_MS = 2 * 60 * 1000; // no answer in 2 minutes = declined
function payBlockedMessage(what, why) {
  return `BLOCKED: ${what} would pay for or place an order on a checkout page. ${why} Do NOT retry it or work around it (no other click, Enter key or script that submits the form). Tell the user the page is ready and ask them to confirm the final payment; they can press the button themselves.`;
}
function scriptBlockedMessage(why) {
  return `BLOCKED: the page script was not run. ${why} The browser holds a login or card detail the vault filled in, so page scripts need the user's yes each time. Do NOT retry it or work around it; use browser_read / browser_snapshot to look at the page instead, or ask the user.`;
}
// One approval card with its own deadline. Declines when nobody can answer (no askUser, a run marked
// non-interactive, an aborted run, a timeout, an error). Only the exact approve label counts as yes.
async function askApproval({ id, header, question, approve, decline, approveDesc, declineDesc }, execCtx) {
  const c = execCtx || {};
  const askUser = c.askUser;
  if (typeof askUser !== 'function') return { ok: false, why: 'No way to ask the user here, so it was not done.' };
  if (c.interactive === false || c.nonInteractive === true || c.headless === true || c.scheduled === true) return { ok: false, why: 'No user is present in this run to approve it, so it was not done.' };
  if (c.signal && c.signal.aborted) return { ok: false, why: 'The run was stopped.' };
  const ms = Number(c._askTimeoutMs) > 0 ? Number(c._askTimeoutMs) : ASK_TIMEOUT_MS;
  let timer = null;
  let onAbort = null;
  const give = (v) => ({ ok: false, timeout: true, why: v });
  const timeout = new Promise((res) => { timer = setTimeout(() => res(give(`The user did not answer within ${Math.max(1, Math.round(ms / 60000))} min, so it was declined.`)), ms); }); // not unref'd: an unanswered card must still end with a decline (the 1.8.23 Linux runner exited while waiting)
  const aborted = new Promise((res) => { if (c.signal && typeof c.signal.addEventListener === 'function') { onAbort = () => res(give('The run was stopped.')); c.signal.addEventListener('abort', onAbort, { once: true }); } });
  const asked = (async () => {
    let ans;
    try {
      ans = await askUser({
        questions: [{
          id, header, question,
          options: [{ label: approve, description: approveDesc }, { label: decline, description: declineDesc }],
          multiSelect: false,
        }],
      });
    } catch (_) { return { ok: false, why: 'The user did not answer.' }; }
    // Accept only the exact answer recorded for this question (a typed free-text answer never counts as yes).
    let picked = '';
    const text = String(ans == null ? '' : typeof ans === 'string' ? ans : JSON.stringify(ans));
    const m = /\{"answers":(\{[\s\S]*\})\}\s*$/.exec(text);
    if (m) { try { const a = JSON.parse(m[1]); picked = String(Array.isArray(a[id]) ? a[id][0] : (a[id] == null ? '' : a[id])).trim(); } catch (_) {} }
    return picked === approve ? { ok: true } : { ok: false, why: 'The user did not approve it.' };
  })();
  try { return await Promise.race([asked, timeout, aborted]); }
  finally { clearTimeout(timer); if (onAbort && c.signal) { try { c.signal.removeEventListener('abort', onAbort); } catch (_) {} } }
}
async function askPayApproval(what, url, execCtx) {
  let host = '';
  try { host = new URL(url).host; } catch (_) {}
  return askApproval({
    id: 'pay', header: 'Confirm payment',
    question: `The browser is on a checkout page${host ? ` (${host})` : ''} and the agent wants to: ${what}. This will pay for or place the order. Allow it?`,
    approve: PAY_APPROVE, decline: PAY_DECLINE, approveDesc: 'Run this one action now', declineDesc: 'Stop; I will do it myself',
  }, execCtx);
}
// While a vault login/card sits in the page, ANY script could read it back or send it away (a blocklist of
// `.value` is evadable), so the user approves each script. `code` is shown so the user sees what runs.
async function askScriptApproval(code, url, execCtx) {
  let host = '';
  try { host = new URL(url).host; } catch (_) {}
  const shown = String(code || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return askApproval({
    id: 'script', header: 'Run page script?',
    question: `The browser page${host ? ` (${host})` : ''} holds a login or card detail filled in from your vault. The agent wants to run this script in it: ${shown}${String(code || '').length > 300 ? ' ...' : ''}. Run it?`,
    approve: RUN_APPROVE, decline: RUN_DECLINE, approveDesc: 'Run this one script now', declineDesc: 'Do not run it',
  }, execCtx);
}
// Hunt 53, bug 4: what a page script touches. 'secret' = cookies, web storage, credential/password fields or the
// Credential Management API: such a script is never "read-only" and always needs the user's yes, on any page (it
// can hand a session or a login to the model). 'fields' = form values (.value, FormData, form.elements): not a
// secret by itself, but never exempt from the checkout gate (a card number is a field value). null = neither.
const SECRET_JS_RE = /\bcookie\b|cookieStore|localStorage|sessionStorage|indexedDB|\bcaches\b|navigator\s*\.\s*credentials|\bcredentials?\b|PasswordCredential|FederatedCredential|password|passwd|passphrase|passcode|\bpwd\b|one-time-code|autocomplete|cc-(?:number|csc|exp|name)|cvc|cvv|card.?num|\biban\b|\bauthorization\b|\btoken\b|type\s*=\s*["']?hidden/i;
const FIELD_JS_RE = /\.value\b|\bFormData\b|\.elements\b|\.files\b|valueAsNumber|valueAsDate/i;
function jsSensitivity(code) {
  const src = String(code == null ? '' : code);
  if (!src.trim()) return null;
  if (SECRET_JS_RE.test(src)) return 'secret';
  if (FIELD_JS_RE.test(src)) return 'fields';
  return null;
}
function sensitiveScriptBlockedMessage(why) {
  return `BLOCKED: the page script was not run. ${why} It reads cookies, web storage, a password or credential field, or the Credential Management API, so it needs the user's yes each time. Do NOT retry it or work around it (no other script, selector or tool that reads the same value); use browser_read / browser_snapshot for the visible page, or ask the user.`;
}
async function askSensitiveScriptApproval(code, url, execCtx) {
  let host = '';
  try { host = new URL(url).host; } catch (_) {}
  const shown = String(code || '').replace(/\s+/g, ' ').trim().slice(0, 300);
  return askApproval({
    id: 'script', header: 'Run page script?',
    question: `The agent wants to run a script in the browser page${host ? ` (${host})` : ''} that reads cookies, web storage, a password or credential field, or saved credentials: ${shown}${String(code || '').length > 300 ? ' ...' : ''}. Run it?`,
    approve: RUN_APPROVE, decline: RUN_DECLINE, approveDesc: 'Run this one script now', declineDesc: 'Do not run it',
  }, execCtx);
}
// The tool's outer limit covers the approval wait (2 min) plus one 30 s page step (tools.js toolTimeoutMs);
// the page action itself still gets the usual 30 s, so a hung click never blocks the agent for long.
const STEP_MS = 30 * 1000;
function within(p, ms = STEP_MS) {
  let t;
  return Promise.race([Promise.resolve(p), new Promise((res) => { t = setTimeout(() => res({ ok: false, error: `the page did not respond within ${Math.round(ms / 1000)} s` }), ms); })]).finally(() => clearTimeout(t)); // kept alive on purpose: a never-settling page step must still end
}
const isSpaceKey = (k) => { const t = String(k == null ? '' : k); return /^\s+$/.test(t) || /^(space|spacebar)$/i.test(t.trim()); };
// "Control+Enter" / "Shift+Space" count as the key they end with.
const keyParts = (k) => { const t = String(k == null ? '' : k); return t.length > 1 && t.includes('+') ? t.split('+').pop() : t; };
const STOPPED_MESSAGE = 'BLOCKED: the run was stopped (or the tool timed out) before this action ran, so it was not done.';
const isStopped = (execCtx) => !!(execCtx && execCtx.signal && execCtx.signal.aborted);
function describeAction(kind, args) {
  if (kind === 'click') return `click "${String(args.label || args.selector || args.ref || 'an element').slice(0, 80)}"`;
  if (kind === 'press') return `press ${String(args.key || 'a key')} in the payment form`;
  if (kind === 'type') return 'type text with a line break (Enter submits a form) into a field';
  if (kind === 'select') return `change the drop-down "${String(args.selector || args.ref || '').slice(0, 60)}" (it can submit the form)`;
  return 'run page script that submits or clicks';
}
// Last page state each route saw (re-hunt 11): when the page probe fails, a payment page seen a moment ago on the
// same URL (or with no URL to compare) still counts as a payment page, so a failing probe never opens the gate.
const LAST_PAGE = { app: null, ext: null };
const LAST_PAGE_TTL_MS = 10 * 60 * 1000;
function rememberPage(key, payment, url) { LAST_PAGE[key] = { payment: !!payment, url: String(url || ''), at: Date.now() }; }
function forgetPages() { LAST_PAGE.app = null; LAST_PAGE.ext = null; }
/**
 * The shared decision (re-hunt 11, fail closed). io = { key: 'app'|'ext', probe(mode, selector, index) -> object|null,
 * fallback() -> {url, title} }. kind: 'click' | 'press' | 'js' | 'type' | 'select'. Returns null to proceed, or a
 * message string for the model.
 * On a payment page (card fields, a payment iframe, a payment-like URL/title, or a failed probe on such a page)
 * EVERY click, Enter/Space key, select and script asks, except: typing without a line break, a click that resolves to
 * a text field / drop-down / checkbox / label (focusing a field), and scripts that only read.
 * Pay-label lists and submit-script patterns are no longer the gate; they only add context to the card.
 * args.pageOnly: the target cannot be resolved to a page element (desktop clicks): ask whenever the page is a payment page.
 */
async function guardCore(kind, args, execCtx, io) {
  const v2 = require('../browser-bot-v2');
  const key = io.key || 'app';
  if (kind === 'js') {
    const sens = jsSensitivity(args.code);
    if (sens === 'secret' && !args.approvedScript) {
      // Hunt 53, bug 4: cookies / storage / credential fields: the user approves, whatever the page is.
      let info = {};
      try { info = (await io.fallback()) || {}; } catch (_) { info = {}; }
      const verdict = await askSensitiveScriptApproval(args.code, info.url || '', execCtx);
      if (!verdict.ok) return sensitiveScriptBlockedMessage(verdict.why);
      if (isStopped(execCtx)) return STOPPED_MESSAGE;
      return null; // the user saw and approved this exact script
    }
    if (sens === null && v2.isReadOnlyJs(args.code)) return null; // a field value is never a "read-only" exemption
  }
  const kp = keyParts(args.key);
  const enter = v2.isEnterKey(kp);
  const space = isSpaceKey(kp) || isSpaceKey(args.key);
  if (kind === 'press' && !(enter || space)) return null;
  if (kind === 'type' && !/[\r\n]/.test(String(args.text == null ? '' : args.text))) return null;
  const mode = kind === 'press' ? 'press' : (args.pageOnly ? 'page' : 'click');
  let p = null;
  try { p = await io.probe(mode, args.selector, args.index); } catch (_) { p = null; }
  let url = '';
  if (!p || typeof p !== 'object' || p.error) {
    // No page probe: decide on the URL/title, else on what this route saw last, and ask when it looks like a payment page.
    let info = {};
    try { info = (await io.fallback()) || {}; } catch (_) { info = {}; }
    const last = LAST_PAGE[key];
    const lastPay = !!(last && last.payment && Date.now() - last.at < LAST_PAGE_TTL_MS && (!info.url || info.url === last.url));
    if (!v2.looksLikeCheckoutUrl(info.url, info.title) && !lastPay) return null;
    url = info.url || (last && last.url) || '';
  } else {
    const pay = v2.isCheckoutPage(p);
    rememberPage(key, pay, p.url);
    if (!pay) return null;
    url = p.url || '';
    const exempt = !args.pageOnly;
    if (kind === 'click') {
      if (exempt && p.found && p.focusOnly) return null; // focusing a field / toggling a checkbox / opening a drop-down
      if (!p.found && !args.unknownTarget && exempt) return null; // nothing there to click
      if (p.found) args = { ...args, label: String((p.labels || [])[0] || args.selector || '') };
    } else if (kind === 'press') {
      if (exempt && space && !enter && p.found && p.focusOnly) return null; // a space typed into a field / toggling a checkbox
      if (exempt && enter && !space && p.found && p.editable) return null; // Enter in a textarea is a line break
    } else if (kind === 'type') {
      if (exempt && p.found && p.editable) return null; // a line break in a textarea does not submit
      if (exempt && !p.found && !args.unknownTarget) return null;
    } else if (kind === 'select') {
      if (exempt && !p.found && !args.unknownTarget) return null;
    }
  }
  const what = describeAction(kind, args);
  const verdict = await askPayApproval(what, url, execCtx);
  if (!verdict.ok) return payBlockedMessage(what, verdict.why);
  if (isStopped(execCtx)) return STOPPED_MESSAGE; // a late "Yes" after the tool's own timeout never runs the action
  return null;
}
/**
 * kind: 'click' | 'press' | 'js' | 'type' | 'select' for the in-app pane. deps stubs the page for tests.
 */
async function checkoutGuard(kind, args, execCtx, deps = {}) {
  args = { ...(args || {}) };
  try { if (args.selector != null && typeof browser.resolveRefSelector === 'function') args.selector = browser.resolveRefSelector(args.selector); } catch (_) {}
  const v2 = require('../browser-bot-v2');
  const run = deps.executeJS || ((c) => browser.executeJS(c, false, { raw: true }));
  return guardCore(kind, args, execCtx, {
    key: 'app',
    probe: async (mode, selector, index) => {
      const r = await within(run(v2.buildCheckoutProbeScript(mode, selector, index)));
      return r && r.ok && r.result && typeof r.result === 'object' ? r.result : null;
    },
    fallback: async () => ({
      url: (deps.getURL || (() => browser.getURL()))(),
      title: (deps.getTitle || (() => browser.getTitle()))(),
    }),
  });
}
/**
 * browser_js / replay: while a vault value is in the pane (filled in the last 2 h on this origin) every script
 * needs the user's yes. Returns null to proceed, or a message string.
 */
async function vaultScriptGuard(code, execCtx, deps = {}) {
  const v2 = require('../browser-bot-v2');
  let url = '';
  try { url = (deps.getURL || (() => browser.getURL()))(); } catch (_) {}
  let origin = null;
  try { origin = new URL(url).origin; } catch (_) {}
  refreshAppOpenTabs(v2, { listTabs: deps.listTabs });
  if (!v2.vaultBucketLive('app', origin)) return null;
  const verdict = await askScriptApproval(code, url, execCtx);
  return verdict.ok ? null : scriptBlockedMessage(verdict.why);
}
/**
 * Desktop tools (computer_click / computer_key / computer_type / computer_ax_click / computer_batch) act on the OS
 * screen. The in-app browser pane is a <webview> inside Akron's own window, so a click or key aimed at Akron's window
 * CAN land on it, and a screen point cannot be mapped to a page element from here. So the same checkout gate applies,
 * page-wide: while the pane holds a payment page and Akron may be the target (it is the front app, or the call names
 * it), every click, Enter/Space and line-break typing asks. With no pane open, or another app in front, nothing asks.
 */
async function desktopPaneGuard(kind, args, execCtx, deps = {}) {
  let has = false;
  try { has = !!(deps.hasGuest ? deps.hasGuest() : browser.hasGuest()); } catch (_) { has = false; }
  if (!has) return null;
  let front = '';
  try { front = String((deps.frontBundleId ? await deps.frontBundleId() : await computer.frontmostBundleId()) || ''); } catch (_) { front = ''; }
  const namedAkron = !!(args && args.app && /akron/i.test(String(args.app)));
  if (front && !/^com\.akronbot\./i.test(front) && !namedAkron) return null;
  return checkoutGuard(kind, { ...(args || {}), pageOnly: true, unknownTarget: true }, execCtx, deps);
}
// A desktop key string ("Return", "cmd+Return", "Tab Return") that contains Enter or Space.
function desktopKeyHit(keys) {
  const v2 = require('../browser-bot-v2');
  const toks = (Array.isArray(keys) ? keys.map(String) : String(keys == null ? '' : keys).split(/\s+/)).filter(Boolean);
  for (const t of toks) { const k = keyParts(t); if (v2.isEnterKey(k) || isSpaceKey(k) || /^space$/i.test(k)) return k; }
  return /^\s+$/.test(String(keys == null ? '' : keys)) ? ' ' : null;
}
async function desktopStepGuard(a, execCtx, deps) {
  const act = String((a && (a.action || a.type)) || '').toLowerCase();
  if (/^(click|left_click|double_click|triple_click|right_click|middle_click|mouse_down|mouse_up|left_mouse_down|left_mouse_up|drag|left_click_drag)$/.test(act)) return desktopPaneGuard('click', { label: 'a screen position' }, execCtx, deps);
  if (act === 'key' || act === 'hold_key') { const k = desktopKeyHit(a.keys || a.key); return k == null ? null : desktopPaneGuard('press', { key: k }, execCtx, deps); }
  if (act === 'type') return /[\r\n]/.test(String(a.text == null ? '' : a.text)) ? desktopPaneGuard('type', { text: a.text }, execCtx, deps) : null;
  return null;
}
// Anything an in-app browser tool returns passes through here: a vault-filled login or card detail (or its
// encoded forms) is replaced by "[vault value hidden]" in every returned text, not only in browser_js (re-hunt 11).
function scrubOut(v) {
  try {
    const v2 = require('../browser-bot-v2');
    const one = (t) => v2.scrubVaultValues(v2.scrubVaultValues(String(t), { key: 'app' }), { key: 'ext' });
    let out = v;
    if (typeof v === 'string') out = one(v);
    else if (v && typeof v === 'object' && typeof v.content === 'string') out = { ...v, content: one(v.content) };
    refreshAppOpenTabs(v2); // after the scrub, so a result read on a page that just closed is still cleaned
    return out;
  } catch (_) {}
  return v;
}
// A filled value stays protected while a pane tab is on its origin; once the last such tab closed or navigated
// away, the origin's entry is dropped (browser-bot-v2 noteVaultOpenTabs).
function refreshAppOpenTabs(v2, deps = {}) {
  try {
    if (!v2.vaultBucketLive('app')) return;
    const r = (deps.listTabs || (() => browser.listTabs()))();
    if (r && Array.isArray(r.tabs)) v2.noteVaultOpenTabs('app', r.tabs.map((t) => t && t.url));
  } catch (_) {}
}
const NO_SCRUB = new Set(['browser_screenshot', 'browser_vault_autofill']);
// Replay: each step is checked right before it runs, against the page as it is at that moment.
async function guarded(kind, args, execCtx) { return (await checkoutGuard(kind, args, execCtx)) || (isStopped(execCtx) ? STOPPED_MESSAGE : null); }
const VAULT_URL_MESSAGE = 'Blocked: this URL contains a value the vault filled into a page (a login or card detail). It was not opened.';

module.exports = function buildBrowserAndCuExecutors({ truncate }) {
  const built = {
  // ---- Computer Use 2.0 (Multimodal vision + 3-OS + App-scoped + AX + Batch) ----
  async computer_screenshot({ dir, displayIndex, cwd }) {
    const resolvedDir = dir && cwd && !require('path').isAbsolute(dir) ? require('path').resolve(cwd, dir) : dir;
    const r = await computer.screenshot({ dir: resolvedDir, displayIndex });
    return {
      content: `Screenshot saved: ${r.path} (${r.width}x${r.height} logical pts, scale=1, nativeScale=${r.nativeScale || 1}, ${r.size} bytes). Use (x, y) coordinates directly in [0..${r.width}] x [0..${r.height}].`,
      imageDataUrl: `data:image/png;base64,${r.b64}`,
    };
  },
  async computer_zoom({ x1, y1, x2, y2, dir, cwd }) {
    const resolvedDir = dir && cwd && !require('path').isAbsolute(dir) ? require('path').resolve(cwd, dir) : dir;
    const r = await computer.zoom({ x1, y1, x2, y2, dir: resolvedDir });
    return {
      content: `Zoom crop saved: ${r.path} (region x=${r.region.x}, y=${r.region.y}, ${r.region.width}x${r.region.height}, ${r.size} bytes).`,
      imageDataUrl: `data:image/png;base64,${r.b64}`,
    };
  },
  async computer_app_screenshot({ app, windowId, title, dir, cwd }) {
    const resolvedDir = dir && cwd && !require('path').isAbsolute(dir) ? require('path').resolve(cwd, dir) : dir;
    const r = await computer.appScreenshot({ app, windowId, title, dir: resolvedDir });
    return {
      content: `App window screenshot (${r.window.app} | ${r.window.title}): ${r.path} (${r.window.width}x${r.window.height} at pos=${r.window.x},${r.window.y}, ${r.size} bytes).`,
      imageDataUrl: `data:image/png;base64,${r.b64}`,
    };
  },
  async computer_click({ x, y, button, double, triple }, execCtx = {}) {
    const blockedPane = await desktopPaneGuard('click', { label: `(${x}, ${y})` }, execCtx);
    if (blockedPane) return blockedPane;
    const { note } = await verify.checked(computer, 'click', () => computer.click(Number(x), Number(y), button, !!double, { triple: !!triple }), { point: pointOf });
    const kind = triple ? 'Triple-clicked' : double ? 'Double-clicked' : 'Clicked';
    return withNote(`${kind} (${button || 'left'}) at (${x}, ${y}).`, note);
  },
  async computer_move({ x, y }) {
    await computer.move(Number(x), Number(y));
    return `Moved mouse to (${x}, ${y}).`;
  },
  async computer_drag({ x1, y1, x2, y2, button }) {
    const { note } = await verify.checked(computer, 'drag', () => computer.drag(Number(x1), Number(y1), Number(x2), Number(y2), button || 'left'), { point: pointOf({ x: x2, y: y2 }) });
    return withNote(`Dragged from (${x1},${y1}) to (${x2},${y2}).`, note);
  },
  async computer_mouse_down({ x, y, button }) {
    await computer.mouseDown(Number(x), Number(y), button || 'left');
    return `Mouse down (${button || 'left'}) at (${x}, ${y}).`;
  },
  async computer_mouse_up({ x, y, button }) {
    await computer.mouseUp(Number(x), Number(y), button || 'left');
    return `Mouse up (${button || 'left'}) at (${x}, ${y}).`;
  },
  async computer_cursor_position() {
    const p = await computer.cursorPosition();
    return JSON.stringify(p);
  },
  async computer_scroll({ direction, amount, x, y }) {
    await computer.scroll(direction, amount, { x, y });
    return `Scrolled ${direction || 'down'} (${amount || 3}).`;
  },
  async computer_type({ text }, execCtx = {}) {
    if (/[\r\n]/.test(String(text == null ? '' : text))) { const blockedPane = await desktopPaneGuard('type', { text }, execCtx); if (blockedPane) return blockedPane; }
    const { note } = await verify.checked(computer, 'type', () => computer.type(text));
    return withNote('Typed.', note);
  },
  async computer_key({ keys }, execCtx = {}) {
    const hit = desktopKeyHit(keys);
    if (hit != null) { const blockedPane = await desktopPaneGuard('press', { key: hit }, execCtx); if (blockedPane) return blockedPane; }
    const { note } = await verify.checked(computer, 'key', () => computer.key(keys));
    return withNote(`Key pressed (${keys}).`, note);
  },
  async computer_hold_key({ keys, durationMs }) {
    const r = await computer.holdKey(keys, durationMs);
    return `Held "${r.keys}" for ${r.durationMs}ms.`;
  },
  async computer_wait({ ms }) {
    const r = await computer.wait(ms);
    return `Waited ${r.waitedMs}ms.`;
  },
  async computer_screen_size() {
    const s = await computer.screenSize();
    return `Screen: ${s.width}x${s.height} (nativeScale=${s.scale || 1}, display=${s.displayIndex || 0})`;
  },
  async computer_switch_display({ displayIndex }) {
    const r = await computer.switchDisplay(displayIndex);
    return JSON.stringify(r);
  },
  async computer_open_app({ app }) {
    const r = await computer.openApp(app);
    return `Opened app: ${r.opened}`;
  },
  async computer_activate_app({ app }) {
    return String(await computer.activateApp(app));
  },
  async computer_list_windows() {
    return String(await computer.listWindows());
  },
  async computer_ax_click({ app, query, role, nth, double }, execCtx = {}) {
    const blockedPane = await desktopPaneGuard('click', { app, label: String(query || 'an element') }, execCtx);
    if (blockedPane) return blockedPane;
    const { result: r, note } = await verify.checked(computer, 'ax_click', () => computer.axClick({ app, query, role, nth, double }), {
      app,
      point: (res) => pointOf(res && res.pressed),
    });
    const t = r.pressed;
    const name = `${t.role || 'control'} "${t.title || t.value || query}"`;
    const how = AX_VIA_TEXT[r.via]
      ? `Pressed ${name} through ${AX_VIA_TEXT[r.via]} (${r.action || r.via}), no pixel click`
      : `Clicked ${name} at (${t.x}, ${t.y}) — it offers no press action, so a pixel click`;
    const many = r.matches > 1 ? ` — ${r.matches} candidates, picked the best match` : '';
    return withNote(`${how}${many}.`, note || 'Take a screenshot or read the app to check the result.');
  },
  async computer_ax_find({ app, query, role, maxResults, offset, budgetMs }) {
    const page = await computer.axFindPage({ app, query, role, maxResults, offset, budgetMs });
    const more = page.truncated
      ? `\n(More matching controls exist${page.timedOut ? ' — the time budget ran out first' : ''}: call ax_find again with offset: ${page.nextOffset}${page.timedOut ? ' or a larger budgetMs' : ''}.)`
      : '';
    return JSON.stringify(page.items, null, 2) + more;
  },
  async computer_app_menu({ app, menuPath }) {
    await computer.appMenu({ app, menuPath });
    return `Triggered menu: ${Array.isArray(menuPath) ? menuPath.join(' -> ') : menuPath}`;
  },
  async computer_clipboard_read() {
    return String(await computer.clipboardRead());
  },
  async computer_clipboard_write({ text }) {
    await computer.clipboardWrite(text);
    return 'Clipboard updated.';
  },
  async computer_record({ seconds, x, y, w, h }) {
    // The recorder existed but nothing could reach it: the teach & watch/record
    // toggle only flipped a grant. This is the tool that toggle switches on.
    if (!computer.isEnabled()) throw new Error('Computer control is disabled. Enable it in Settings → Permissions & Privacy.');
    computer.hud.assertNotStopped();
    if (!require('../store').getFeatures().computerUseTeach) {
      throw new Error('Screen recording is off. Turn on Settings › Permissions & Privacy › "Computer Use — teach & watch/record", then retry.');
    }
    const rect = [x, y, w, h].every((n) => typeof n === 'number' && Number.isFinite(n)) ? { x, y, w, h } : null;
    const r = await require('../computeruse').recordCapture({ seconds, rect });
    if (!r.ok) throw new Error(r.error || 'Screen recording failed.');
    return `Recorded ${r.seconds}s of the screen${rect ? ` (region ${rect.x},${rect.y} ${rect.w}x${rect.h})` : ''}: ${r.path} (${r.bytes} bytes).`;
  },
  async computer_batch({ actions, screenshotAfter, dir, cwd }, execCtx = {}) {
    const resolvedDir = dir && cwd && !require('path').isAbsolute(dir) ? require('path').resolve(cwd, dir) : dir;
    let r;
    let paneOpen = false;
    try { paneOpen = !!browser.hasGuest(); } catch (_) {}
    if (paneOpen && Array.isArray(actions) && actions.length) {
      // With the in-app pane open each step is checked right before it runs, against the page as it is then.
      const executed = [];
      for (let i = 0; i < Math.min(actions.length, 30); i++) {
        const blockedPane = await desktopStepGuard(actions[i] || {}, execCtx);
        if (blockedPane) return `Ran ${executed.length} of ${actions.length} actions (${executed.join(', ')}); step ${i + 1} stopped.\n${blockedPane}`;
        if (isStopped(execCtx)) return STOPPED_MESSAGE;
        const one = await computer.batch({ actions: [actions[i]], screenshotAfter: false, dir: resolvedDir });
        executed.push(`${i + 1}:${String((one.executed && one.executed[0]) || '').replace(/^\d+:/, '')}`);
      }
      r = { executed, screenshot: screenshotAfter ? await computer.screenshot({ dir: resolvedDir }) : null };
    } else {
      r = await computer.batch({ actions, screenshotAfter: !!screenshotAfter, dir: resolvedDir });
    }
    const summary = `Executed ${r.executed.length} actions: ${r.executed.join(', ')}`;
    if (r.screenshot && r.screenshot.b64) {
      return {
        content: `${summary}\nPost-batch screenshot: ${r.screenshot.path} (${r.screenshot.width}x${r.screenshot.height})`,
        imageDataUrl: `data:image/png;base64,${r.screenshot.b64}`,
      };
    }
    return summary;
  },

  // ---- Chrome (CDP -> :8766 Extension Bridge -> Built-in Browser graceful fallback) ----
  async chrome_list_tabs() {
    try {
      const ts = await chrome.getTargets();
      return ts.length ? untrusted.wrapUntrusted(ts.map((t) => `- ${t.id}: ${t.title} (${t.url})`).join('\n'), { source: 'ChromeCDP' }) : '(no Chrome tabs found)';
    } catch (cdpErr) {
      try {
        const bridge = require('../extbridge');
        const st = bridge && typeof bridge.status === 'function' ? bridge.status() : null;
        if (st && st.connected) {
          const out = await bridge.callTool('list_tabs', {});
          const txt = typeof out === 'string' ? out : JSON.stringify(out, null, 2);
          return untrusted.wrapUntrusted(`[via Akron Browser Bot :8766]\n${txt}`, { source: 'ChromeBridge' });
        }
      } catch (_) {}
      const r = await Promise.resolve(browser.listTabs()).catch(() => null);
      if (r && r.ok) {
        const rows = (r.tabs || []).map((t) => `- ${t.id}: ${t.title || 'Tab'} (${t.url || ''})${t.active ? ' [active]' : ''}`);
        return untrusted.wrapUntrusted(`[via Built-in Chromium — start external Chrome with --remote-debugging-port=9222 for external CDP]\n${rows.join('\n') || '(no open tabs)'}`, { source: 'BrowserTabs' });
      }
      throw cdpErr;
    }
  },
  async chrome_navigate({ url, targetId, cwd }, execCtx = {}) {
    // Hunt 42: a local file goes through the same check as browser_open, whichever browser opens it.
    const ws = agentWorkspace(cwd, execCtx);
    const checked = browser.resolveAgentUrl(url, ws);
    if (!checked.ok) return 'Browser error: ' + checked.error;
    if (/^file:/i.test(checked.url)) url = checked.url;
    try {
      const { cdp } = await chrome.connectToTarget(targetId);
      await cdp.send('Page.enable');
      await cdp.send('Page.navigate', { url });
      cdp.close();
      return `Navigated to ${url}`;
    } catch (cdpErr) {
      try {
        const bridge = require('../extbridge');
        const st = bridge && typeof bridge.status === 'function' ? bridge.status() : null;
        if (st && st.connected) {
          const numId = /^\d+$/.test(String(targetId || '')) ? Number(targetId) : undefined;
          await bridge.callTool('navigate', { url }, numId);
          return `Navigated to ${url} [via Akron Browser Bot :8766]`;
        }
      } catch (_) {}
      const r = await Promise.resolve(browser.loadURL(url, ws, { agent: true })).catch(() => null);
      if (r && r.ok) return `Navigated to ${r.url} [via Built-in Chromium]`;
      throw cdpErr;
    }
  },
  async chrome_evaluate({ expression, targetId }) {
    try {
      const { cdp } = await chrome.connectToTarget(targetId);
      const v = await chrome.evaluate(cdp, expression);
      cdp.close();
      return untrusted.wrapUntrusted(String(v), { source: 'ChromeCDP' });
    } catch (cdpErr) {
      try {
        const bridge = require('../extbridge');
        const st = bridge && typeof bridge.status === 'function' ? bridge.status() : null;
        if (st && st.connected) {
          const numId = /^\d+$/.test(String(targetId || '')) ? Number(targetId) : undefined;
          const out = await bridge.callTool('execute_javascript', { code: expression, script: expression }, numId);
          return untrusted.wrapUntrusted(`[via Akron Browser Bot :8766]\n${typeof out === 'string' ? out : JSON.stringify(out)}`, { source: 'ChromeBridge' });
        }
      } catch (_) {}
      const r = await Promise.resolve(browser.executeJS(expression)).catch(() => null);
      if (r && r.ok) return untrusted.wrapUntrusted(`[via Built-in Chromium]\n${typeof r.result === 'string' ? r.result : JSON.stringify(r.result)}`, { source: 'BrowserJS' });
      throw cdpErr;
    }
  },
  async chrome_screenshot({ targetId }) {
    const fs = require('fs');
    const path = require('path');
    const os = require('os');
    const saveB64Shot = (b64, label) => {
      const outPath = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'media-cache', `chrome-shot-${Date.now()}.png`);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      fs.writeFileSync(outPath, Buffer.from(b64, 'base64'));
      return {
        content: `Chrome screenshot saved (${label}): ${outPath} (${Math.round(b64.length * 0.75)} bytes)`,
        imageDataUrl: `data:image/png;base64,${b64}`,
      };
    };
    try {
      const { cdp } = await chrome.connectToTarget(targetId);
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      cdp.close();
      return r && r.data ? saveB64Shot(r.data, 'ChromeCDP') : '(no screenshot)';
    } catch (cdpErr) {
      try {
        const bridge = require('../extbridge');
        const st = bridge && typeof bridge.status === 'function' ? bridge.status() : null;
        if (st && st.connected) {
          const numId = /^\d+$/.test(String(targetId || '')) ? Number(targetId) : undefined;
          const out = await bridge.callTool('screenshot', {}, numId);
          const raw = (out && (out.image || out.dataUrl || out.screenshot)) || '';
          const m = /^data:image\/[a-z+.-]+;base64,(.+)$/i.exec(String(raw));
          if (m) return saveB64Shot(m[1], 'Akron Browser Bot :8766');
        }
      } catch (_) {}
      const r = await Promise.resolve(browser.screenshot()).catch(() => null);
      if (r && r.ok && r.b64) return saveB64Shot(r.b64, 'Built-in Chromium');
      throw cdpErr;
    }
  },

  // ---- Built-in Browser (the in-app <webview> pane) ----
  // Hunt 42: agent loads (local files checked against the project folder and the read rules; see browser.js).
  async browser_open({ url, cwd }, execCtx = {}) {
    const r = await browser.loadURL(url, agentWorkspace(cwd, execCtx), { agent: true });
    if (!r.ok) return 'Browser error: ' + r.error;
    return `Opened ${r.url} in the built-in browser.`;
  },
  async browser_navigate({ url, cwd }, execCtx = {}) {
    const r = await browser.loadURL(url, agentWorkspace(cwd, execCtx), { agent: true });
    if (!r.ok) return 'Browser error: ' + r.error;
    return `Navigated to ${r.url}.`;
  },
  async browser_back() {
    const r = await browser.goBack();
    return r.ok ? `Went back to ${r.url || 'previous page'}.` : 'Browser error: ' + r.error;
  },
  async browser_forward() {
    const r = await browser.goForward();
    return r.ok ? `Went forward to ${r.url || 'next page'}.` : 'Browser error: ' + r.error;
  },
  async browser_reload() {
    const r = await browser.reload();
    return r.ok ? 'Reloaded.' : 'Browser error: ' + r.error;
  },
  async browser_stop() {
    const r = await browser.stop();
    return r.ok ? 'Stopped.' : 'Browser error: ' + r.error;
  },
  async browser_read() {
    const r = await browser.read();
    if (!r.ok) return 'Browser error: ' + r.error;
    const v2 = require('../browser-bot-v2');
    const h = r.hints || {};
    const gate = v2.detectHumanGate({ url: r.url, title: r.title, text: r.text, frames: h.frames, inputs: h.inputs, selectors: h.selectors, hasTotp: v2.vaultHasTotp(r.url) });
    const notice = gate.gated ? `\n[HUMAN_HANDOFF_REQUIRED (${gate.gateType})]: ${gate.reason}\n` : (gate.note ? `\n[NOTE]: ${gate.note}\n` : '');
    return untrusted.wrapUntrusted(truncate(`PAGE: ${r.title}\nURL: ${r.url}${notice}\n\n${r.text || '(no visible text)'}`), { source: 'BrowserDOM', url: r.url || '' });
  },
  async browser_snapshot(args = {}) {
    if (args.compactAx !== false && typeof browser.snapshotAx === 'function') {
      const ax = await browser.snapshotAx({ som: !!args.som, somFallback: args.somFallback !== false, maxItems: args.maxItems });
      if (ax && ax.ok && ax.snapshotText) {
        const notice = ax.gate && ax.gate.gated ? `\n[HUMAN_HANDOFF_REQUIRED (${ax.gate.gateType})]: ${ax.gate.reason}\n` : (ax.gate && ax.gate.note ? `\n[NOTE]: ${ax.gate.note}\n` : '');
        const somNote = ax.som && ax.som.count ? `\n[Set-of-Marks visual badges active: ${ax.som.count} targets]` : '';
        return untrusted.wrapUntrusted(truncate(`${ax.snapshotText}${somNote}${notice}`), { source: 'BrowserAX', url: ax.url || '' });
      }
      if (ax && !ax.ok) return 'Browser error: ' + ax.error;
    }
    const r = await browser.read();
    if (!r.ok) return 'Browser error: ' + r.error;
    const lines = [`PAGE: ${r.title}`, `URL: ${r.url}`];
    if (r.links && r.links.length) { lines.push('\nLINKS:'); r.links.forEach((l) => lines.push('- ' + l)); }
    if (r.buttons && r.buttons.length) { lines.push('\nBUTTONS:'); r.buttons.forEach((b) => lines.push('- ' + b)); }
    if (r.inputs && r.inputs.length) { lines.push('\nINPUTS:'); r.inputs.forEach((i) => lines.push(`- <${i.tag}> name="${i.name}" type="${i.type}" placeholder="${i.placeholder}"`)); }
    return untrusted.wrapUntrusted(truncate(lines.join('\n')), { source: 'BrowserDOM', url: r.url || '' });
  },
  async browser_vault_autofill({ origin, selectors } = {}) {
    const v2 = require('../browser-bot-v2');
    // The origin comes from the pane's own webview URL, never from the model; `origin` is only an extra constraint.
    const res = await v2.vaultAutofillInApp({
      getURL: () => browser.getURL(),
      executeJS: (code) => browser.executeJS(code, false, { raw: true }),
      expectedOrigin: origin || undefined,
      selectors: selectors || {},
    });
    return JSON.stringify(res);
  },
  async browser_replay_skill({ name, skipStartUrl } = {}, execCtx = {}) {
    const skills = require('../browser-skills');
    const sk = skills.loadSkill(name);
    if (!sk) return `Browser skill "${name}" not found.`;
    const res = await skills.replaySkill(sk, {
      navigate: (u) => within(browser.loadURL(u, agentWorkspace(null, execCtx), { agent: true })),
      click: async (t) => {
        const blocked = await guarded('click', { selector: t }, execCtx);
        return blocked ? { ok: false, error: blocked } : within(browser.click(t));
      },
      type: async (t, v) => {
        const blocked = await guarded('type', { selector: t, text: v }, execCtx);
        return blocked ? { ok: false, error: blocked } : within(browser.type(t, v));
      },
      select: async (t, v) => {
        const blocked = await guarded('select', { selector: t, value: v }, execCtx);
        return blocked ? { ok: false, error: blocked } : within(browser.select(t, v));
      },
      press: async (k) => {
        const blocked = await guarded('press', { key: k }, execCtx);
        return blocked ? { ok: false, error: blocked } : within(browser.press(k));
      },
      hover: (t) => within(browser.hover(t)),
      snapshot: () => within(browser.snapshotAx()),
    }, { skipStartUrl: !!skipStartUrl });
    return JSON.stringify(res);
  },
  async browser_click({ selector, index }, execCtx = {}) {
    const blocked = await guarded('click', { selector, index }, execCtx);
    if (blocked) return blocked;
    if (isStopped(execCtx)) return STOPPED_MESSAGE;
    const r = await within(browser.click(selector, index));
    if (!r.ok) return 'Browser error: ' + r.error;
    if (!r.found) return `No element matched selector "${selector}" at index ${Number(index) || 0}.`;
    return untrusted.wrapUntrusted(`Clicked <${r.tag}> "${r.text}".`, { source: 'Browser' });
  },
  async browser_type({ selector, text }, execCtx = {}) {
    const blocked = await guarded('type', { selector, text }, execCtx);
    if (blocked) return blocked;
    if (isStopped(execCtx)) return STOPPED_MESSAGE;
    const r = await browser.type(selector, text);
    if (!r.ok) return 'Browser error: ' + r.error;
    if (!r.found) return `No element matched selector "${selector}".`;
    if (r.unsupported) return `Browser error: <${String(r.tag || '').toLowerCase()}> is not a text field (not an input, textarea or editable area), so nothing was typed.`;
    return `Typed into ${selector}.`;
  },
  async browser_press({ key }, execCtx = {}) {
    const blocked = await guarded('press', { key }, execCtx);
    if (blocked) return blocked;
    if (isStopped(execCtx)) return STOPPED_MESSAGE;
    const r = await within(browser.press(key));
    return r.ok ? `Pressed "${key}".` : 'Browser error: ' + r.error;
  },
  async browser_js({ code }, execCtx = {}) {
    const v2 = require('../browser-bot-v2');
    // Vault value in the pane: the user approves every script (checked first, then the checkout guard).
    const vaultBlocked = await vaultScriptGuard(code, execCtx);
    if (vaultBlocked) return vaultBlocked;
    const blocked = await guarded('js', { code }, execCtx);
    if (blocked) return blocked;
    if (isStopped(execCtx)) return STOPPED_MESSAGE;
    const r = await within(browser.executeJS(code, true));
    if (!r.ok) return 'Browser error: ' + v2.scrubVaultValues(String(r.error == null ? '' : r.error), { key: 'app' });
    // Defence in depth: executeJS already scrubbed; the text form is checked again after stringify/String().
    const raw = v2.scrubVaultValues(typeof r.result === 'object' ? JSON.stringify(r.result, null, 2) : String(r.result), { key: 'app' });
    return untrusted.wrapUntrusted(raw, { source: 'BrowserJS' });
  },
  async browser_hover({ selector, index }) {
    const r = await browser.hover(selector, index);
    if (!r.ok) return 'Browser error: ' + r.error;
    if (!r.found) return `No element matched selector "${selector}" at index ${Number(index) || 0}.`;
    return untrusted.wrapUntrusted(`Hovered <${r.tag}> "${r.text}".`, { source: 'Browser' });
  },
  async browser_select({ selector, value }, execCtx = {}) {
    const blocked = await guarded('select', { selector, value }, execCtx);
    if (blocked) return blocked;
    if (isStopped(execCtx)) return STOPPED_MESSAGE;
    const r = await browser.select(selector, value);
    if (!r.ok) return 'Browser error: ' + r.error;
    if (!r.found) return `No <select> matched selector "${selector}".`;
    if (r.matched === false) return `Browser error: no option matches "${value}" in ${selector}. Available options: ${(r.options || []).join(' | ')}`;
    return `Selected "${r.value}" in ${selector}.`;
  },
  async browser_scroll({ direction, amount, selector }) {
    const r = await browser.scroll(direction, amount, selector);
    if (!r.ok) return 'Browser error: ' + r.error;
    const pos = r.scrollY != null ? `scrollY=${r.scrollY}` : `scrollTop=${r.scrollTop}`;
    return `Scrolled ${String(direction || 'down')} ${amount == null ? 600 : amount}px (${pos}).`;
  },
  async browser_wait_for({ selector, timeoutMs }) {
    const r = await browser.waitFor(selector, timeoutMs);
    if (!r.ok) return 'Browser error: ' + r.error;
    return r.found ? `Element "${selector}" appeared after ${r.waited}ms.` : `Timed out after ${r.waited}ms waiting for "${selector}".`;
  },
  async browser_screenshot({ fullPage }, execCtx = {}) {
    const r = await browser.screenshot(!!fullPage);
    if (!r.ok) return 'Browser error: ' + r.error;
    let previewDataUrl = '';
    let cachePath = '';
    try {
      const fs = require('fs');
      const path = require('path');
      const os = require('os');
      const crypto = require('crypto');
      if (r.path && fs.existsSync(r.path)) {
        const cacheDir = path.join((process.env.AUTOBOT_HOME || path.join(os.homedir(), '.autobot')), 'media-cache');
        fs.mkdirSync(cacheDir, { recursive: true });
        const hash = crypto.createHash('sha1').update(r.path).digest('hex').slice(0, 8);
        cachePath = path.join(cacheDir, `${Date.now()}-${hash}-${path.basename(r.path)}`);
        fs.copyFileSync(r.path, cachePath);
        const buf = fs.readFileSync(r.path);
        if (buf.length <= 4 * 1024 * 1024) {
          previewDataUrl = `data:image/png;base64,${buf.toString('base64')}`;
        }
      }
    } catch (_) {}
    if (execCtx && typeof execCtx.emit === 'function' && previewDataUrl) {
      try {
        execCtx.emit({
          type: 'mediaArtifact',
          kind: 'image',
          files: r.path ? [r.path] : [],
          cachePath,
          previewDataUrl,
          width: r.width,
          height: r.height,
          format: 'png',
        });
      } catch (_) {}
    }
    return JSON.stringify({
      ok: true,
      path: r.path,
      cachePath,
      width: r.width,
      height: r.height,
      fullPage: !!fullPage,
      summary: `Screenshot saved: ${r.path} (${r.width}x${r.height}${fullPage ? ', full page' : ''}).`,
    }, null, 2);
  },
  async browser_tabs({ action, url, index, cwd }, execCtx = {}) {
    const act = String(action || 'list').toLowerCase();
    if (act === 'list') {
      const r = browser.listTabs();
      if (!r.tabs || !r.tabs.length) return 'No browser tabs (pane closed).';
      return 'TABS:\n' + r.tabs.map((t, i) => `${i + 1}. ${t.title || '(untitled)'} — ${t.url}${t.id === r.activeId ? ' [active]' : ''}`).join('\n');
    }
    if (act === 'new') {
      if (url && require('../browser-bot-v2').urlLeaksVault(url)) return 'Browser error: ' + VAULT_URL_MESSAGE;
      let newUrl;
      if (url) {
        const checked = browser.resolveAgentUrl(url, agentWorkspace(cwd, execCtx)); // hunt 42
        if (!checked.ok) return 'Browser error: ' + checked.error;
        newUrl = checked.url;
      }
      const r = browser.sendTabCommand({ type: 'new', url: newUrl });
      if (!r.ok) return 'Browser error: ' + r.error;
      await new Promise((res) => setTimeout(res, 1500));
      const st = browser.listTabs();
      const t = (st.tabs || []).find((x) => x.id === st.activeId);
      return t ? `Opened new tab: ${t.title || t.url} — ${t.url}` : 'Opened a new tab.';
    }
    const state = browser.listTabs();
    if (act === 'close' || act === 'switch') {
      const tabs = state.tabs || [];
      const n = Number(index);
      const target = (index !== undefined && index !== null && index !== '' && Number.isInteger(n) && n >= 1 && n <= tabs.length) ? tabs[n - 1] : null;
      if (!target) return `No such tab ${index === undefined || index === null || index === '' ? '(index missing)' : index} (there ${tabs.length === 1 ? 'is 1 tab' : 'are ' + tabs.length + ' tabs'}). Use the 1-based number shown by list.`;
      const r = browser.sendTabCommand({ type: act, tabId: target.id });
      if (!r.ok) return 'Browser error: ' + r.error;
      await new Promise((res) => setTimeout(res, act === 'switch' ? 400 : 700));
      if (act === 'switch') {
        const wid = browser.getGuest();
        const u = wid ? (() => { try { return wid.getURL(); } catch (e) { return ''; } })() : '';
        return `Switched to tab "${target.title || target.url}"${u ? ' — ' + u : ''}.`;
      }
      return `Closed tab "${target.title || target.url}".`;
    }
    return `Unknown action "${action}". Use list, new, switch, or close.`;
  },

  };
  // Hunt 42: any built-in browser tool (browser_js, browser_click... on a page the user opened, too) marks the pane
  // as agent-driven, so every later file: load in it goes through the local-file check (browser.fileLoadPolicy).
  for (const n of Object.keys(built)) {
    if (!/^browser_/.test(n)) continue;
    const f = built[n];
    built[n] = async function agentDriven(a0, ctx0, ...rest) {
      try { browser.noteAgentWorkspace(agentWorkspace(a0 && a0.cwd, ctx0)); } catch (_) {}
      return f.call(this, a0, ctx0, ...rest);
    };
  }
  for (const n of Object.keys(built)) {
    if (!/^browser_/.test(n) || NO_SCRUB.has(n)) continue;
    const f = built[n];
    built[n] = async function scrubbed(...a) { return scrubOut(await f.apply(this, a)); };
  }
  return built;
};
module.exports.checkoutGuard = checkoutGuard;
module.exports.vaultScriptGuard = vaultScriptGuard;
module.exports.refreshAppOpenTabs = refreshAppOpenTabs;
module.exports.askApproval = askApproval;
module.exports.guardCore = guardCore;
module.exports.ASK_TIMEOUT_MS = ASK_TIMEOUT_MS;
module.exports.RUN_APPROVE = RUN_APPROVE;
module.exports._within = within;
module.exports.PAY_APPROVE = PAY_APPROVE;

// ---- Extension route (the user's real browser): same guards as the in-app pane (re-hunt 10) ----
const EXT_CLICK = /^(click|left_click|double_click|triple_click|middle_click|right_click)$/;
const EXT_JS = /^(execute_javascript|javascript_tool)$/;
const EXT_NAV = /^(navigate|open_tab|new_tab|create_tab|tabs_create)$/;
/**
 * Runs before a tool call is sent to the extension. Returns null to proceed, or a message for the model.
 * deps.callTool is the bridge's callTool(tool, args, tabId); tests stub it.
 */
async function extBrowserPreflight(action, args, tabId, execCtx, deps = {}) {
  const v2 = require('../browser-bot-v2');
  const a = args && typeof args === 'object' ? args : {};
  const act = String(action || '').trim();
  const callTool = deps.callTool || ((t, x, id) => require('../extbridge').callTool(t, x, id));
  // (b) navigation never carries a vault value out in its URL.
  if (EXT_NAV.test(act)) {
    for (const u of [a.url].concat(Array.isArray(a.urls) ? a.urls : [])) if (u != null && v2.urlLeaksVault(u)) return VAULT_URL_MESSAGE;
  }
  const bridgeProbe = (mode, selector, index) => async () => {
    const code = v2.buildCheckoutProbeScript(mode, selector, index);
    const res = await within(callTool('execute_javascript', { code, expression: code }, tabId));
    if (res && res.ok === false && typeof res.error === 'string') return null;
    // The probe's own shape carries `text` and `url`, so unwrap result/value/text wrappers only until it appears.
    let val = res;
    for (let i = 0; i < 4 && val != null; i++) {
      if (typeof val === 'string') { try { val = JSON.parse(val); } catch (_) { return null; } continue; }
      if (typeof val !== 'object') return null;
      if ('hasCardField' in val || 'error' in val) return val;
      const next = 'result' in val ? val.result : ('value' in val ? val.value : ('text' in val ? val.text : ('output' in val ? val.output : undefined)));
      if (next === undefined) return null;
      val = next;
    }
    return null;
  };
  const io = {
    key: 'ext',
    probe: (mode, selector, index) => bridgeProbe(mode, selector, index)(),
    fallback: async () => {
      const r = await within(callTool('list_tabs', {}, undefined));
      const tabs = (r && Array.isArray(r.tabs)) ? r.tabs : [];
      const tab = (tabId != null ? tabs.find((t) => t && t.id === tabId) : null) || tabs.find((t) => t && t.active) || tabs[0] || null;
      return tab ? { url: tab.url, title: tab.title } : {};
    },
  };
  if (act === 'browser_batch' && Array.isArray(a.actions)) {
    for (const step of a.actions) {
      if (!step || typeof step !== 'object') continue;
      const m = await extBrowserPreflight(step.name || step.action, step.args || {}, tabId, execCtx, deps);
      if (m) return m;
    }
    return null;
  }
  if (EXT_JS.test(act)) {
    const code = String(a.code ?? a.expression ?? a.script ?? '');
    // (c) a vault login/card is in this browser: every script needs the user's yes.
    let tabOrigin = null;
    if (v2.vaultBucketLive('ext')) {
      try {
        const r = await within(callTool('list_tabs', {}, undefined));
        const tabs = (r && Array.isArray(r.tabs)) ? r.tabs : null;
        if (tabs) {
          v2.noteVaultOpenTabs('ext', tabs.map((t) => t && t.url));
          const tab = (tabId != null ? tabs.find((t) => t && t.id === tabId) : null) || tabs.find((t) => t && t.active) || null;
          if (tab) tabOrigin = v2.normalizeOrigin(tab.url) || null;
        }
      } catch (_) {}
    }
    let approvedScript = false;
    if (v2.vaultBucketLive('ext', tabOrigin)) {
      const verdict = await askScriptApproval(code, '', execCtx);
      if (!verdict.ok) return scriptBlockedMessage(verdict.why);
      approvedScript = true; // one card for this script, not two
    }
    return guardCore('js', { code, approvedScript }, execCtx, io);
  }
  // Hunt 53, bug 8: sidepanel_send starts the extension's own agent on a tab; sidepanel_open shows the panel there.
  // Neither carries a vault value out in its prompt, and on a payment page starting a task asks like a click would.
  if (/^sidepanel_(send|open)$/.test(act)) {
    if (act === 'sidepanel_send') {
      const prompt = String(a.prompt ?? a.text ?? a.message ?? '');
      let scrubbed = prompt;
      try { scrubbed = v2.scrubVaultValues(prompt, { key: 'ext' }); } catch (_) {}
      if (scrubbed !== prompt) return 'Blocked: the side-panel prompt contains a value the vault filled into a page (a login or card detail). It was not sent.';
    }
    return guardCore('click', { pageOnly: true, unknownTarget: true, label: act === 'sidepanel_send' ? 'start a side-panel task' : 'open the side panel' }, execCtx, io);
  }
  let kind = null; let g = {};
  if (EXT_CLICK.test(act)) { kind = 'click'; g = { selector: a.selector, index: a.index, ref: a.ref, unknownTarget: !a.selector }; }
  else if (act === 'press_key') { kind = 'press'; g = { key: keyParts(a.key) }; }
  else if (act === 'type') {
    kind = 'type';
    g = { selector: a.selector, ref: a.ref, text: a.submit ? `${a.text == null ? '' : a.text}\n` : a.text, unknownTarget: !a.selector };
  } else if (act === 'computer') {
    const sub = String(a.action || '');
    if (EXT_CLICK.test(sub)) { kind = 'click'; g = { ref: a.ref, unknownTarget: true }; }
    else if (sub === 'type') { kind = 'type'; g = { text: a.text, ref: a.ref, unknownTarget: true }; }
    else if (sub === 'key') {
      const keys = (Array.isArray(a.keys) && a.keys.length ? a.keys : String(a.text == null ? '' : a.text).split(/\s+/)).map(keyParts);
      const hit = keys.find((k) => v2.isEnterKey(k) || isSpaceKey(k) || /^space$/i.test(k));
      if (hit === undefined) return null;
      kind = 'press'; g = { key: /^space$/i.test(hit) ? ' ' : hit };
    }
  }
  if (!kind) return null;
  return guardCore(kind, g, execCtx, io);
}
module.exports.extBrowserPreflight = extBrowserPreflight;

/**
 * browser_batch on the extension route (re-hunt 11): the steps are sent ONE AT A TIME, each checked by the preflight
 * right before it runs against the page as it is then (an earlier step may have reached the checkout page). Returns
 * { results, blocked? }: blocked is the message for the step that was refused, results are the steps already done.
 * deps.callTool is the bridge's callTool(tool, args, tabId); tests stub it.
 */
async function runExtBatch(args, tabId, execCtx, deps = {}) {
  const callTool = deps.callTool || ((t, x, id) => require('../extbridge').callTool(t, x, id));
  const steps = Array.isArray(args && args.actions) ? args.actions.slice(0, 50) : [];
  const results = [];
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    if (!step || typeof step !== 'object') continue;
    const name = String(step.name || step.action || '').trim();
    if (!name) continue;
    const sargs = { ...(step.args || step.input || {}) };
    if (EXT_JS.test(name) && sargs.code == null) { const js = sargs.expression ?? sargs.script; if (js != null) sargs.code = String(js); }
    // Hunt 53, bug 7: a nested batch would reach the extension whole and run its inner steps (a navigate to checkout
    // and then a Pay click) without this per-step check. Only flat batches are run.
    if (name === 'browser_batch') return { results, blocked: `Step ${i + 1} (browser_batch) was not run. Nested batches are not allowed: list every action in one flat browser_batch so each step is checked before it runs.` };
    if (isStopped(execCtx)) return { results, blocked: STOPPED_MESSAGE };
    const blocked = await extBrowserPreflight(name, sargs, tabId, execCtx, deps);
    if (blocked) return { results, blocked: `Step ${i + 1} (${name}) was not run. ${blocked}` };
    if (isStopped(execCtx)) return { results, blocked: STOPPED_MESSAGE };
    results.push({ step: i + 1, name, result: await callTool(name, sargs, tabId) });
  }
  return { results };
}
module.exports.runExtBatch = runExtBatch;
module.exports.jsSensitivity = jsSensitivity;
module.exports.desktopPaneGuard = desktopPaneGuard;
module.exports.scrubOut = scrubOut;
module.exports.forgetPages = forgetPages;
module.exports.isStopped = isStopped;
