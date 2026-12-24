'use strict';
/**
 * SwoopDive's web surface: a web page in Akron's own Browser pane is one more thing the agent can
 * see and act on, in the same plan and the same run as native apps. The page is read as a DOM
 * accessibility snapshot (electron/browser.js snapshotAx → browser-bot-v2 buildCompactAxSnapshot:
 * refs @e1…, roles, names, values, boxes), never as a screenshot, and actions go to the DOM
 * (click / type / press / scroll on the ref), never to the mouse. Password fields come back as
 * `secret` and the gate hands them over as it does for AXSecureTextField.
 *
 * The snapshot has the same shape as a native one (elements with ids, `resolve`, `marks`, `render`),
 * so the planner, the gate and the overlay do not care which surface a view came from. `app` names
 * the surface: `{ name: 'Akron Browser', bundleId: 'akron.browser', kind: 'web', url, title }`.
 */

const APP = { name: 'Akron Browser', bundleId: 'akron.browser', pid: 0, kind: 'web' };
const MAX_PAGE_TEXT = 1500;
const CLICKABLE = new Set(['button', 'link', 'a', 'checkbox', 'radio', 'menuitem', 'tab', 'option', 'switch', 'img', 'summary', 'submit']);

function kindOf(fp) {
  const r = String(fp.role || fp.tag || 'control');
  if (r === 'a' || r === 'link') return 'link';
  if (r === 'input' || r === 'textbox' || r === 'textarea' || r === 'searchbox' || r === 'combobox') return fp.secret ? 'password field' : 'field';
  if (r === 'select' || r === 'listbox') return 'popup';
  return r;
}
function fpKey(fp) { return `${String(fp.role || fp.tag || '').toLowerCase()}|${String(fp.name || '').toLowerCase().slice(0, 80)}|${fp.type || ''}|${fp.nameAttr || fp.id || fp.testId || ''}`; }

/** The compact snapshot → SwoopDive's snapshot shape. Pure; exported for tests. */
function buildWebSnapshot(compact, { now = Date.now, maxElements = 150 } = {}) {
  const refs = Array.isArray(compact && compact.refs) ? compact.refs : [];
  const elements = [];
  for (const fp of refs) {
    if (elements.length >= maxElements) break;
    const b = fp.bbox || { x: 0, y: 0, w: 0, h: 0 };
    const id = String(fp.bareRef || String(fp.ref || '').replace(/^@/, '') || `e${elements.length + 1}`).toLowerCase();
    elements.push({
      id, ref: fp.ref || `@${id}`, index: elements.length, role: String(fp.role || fp.tag || 'control'), kind: kindOf(fp),
      label: String(fp.name || fp.placeholder || fp.ariaLabel || '').slice(0, 60), value: fp.secret ? '' : String(fp.value || '').slice(0, 60),
      placeholder: String(fp.placeholder || ''), href: String(fp.href || ''), enabled: !fp.disabled, focused: false, secure: !!fp.secret, checked: fp.checked,
      frame: { x: Number(b.x) || 0, y: Number(b.y) || 0, w: Number(b.w) || 0, h: Number(b.h) || 0 }, center: { x: Math.round((Number(b.x) || 0) + (Number(b.w) || 0) / 2), y: Math.round((Number(b.y) || 0) + (Number(b.h) || 0) / 2) },
      windowIndex: 0, fp: fpKey(fp), selector: fp.selector || '',
    });
  }
  const byId = new Map(elements.map((e) => [e.id, e]));
  const url = String((compact && compact.url) || ''), title = String((compact && compact.title) || '');
  // The page's readable text (headings, paragraphs), so a reading task is answered from the page and not from
  // its controls alone. Capped; it sits inside the planner's untrusted screen fence like everything else.
  const pageText = String((compact && (compact.text || compact.textSummary)) || '').replace(/\s+/g, ' ').trim().slice(0, MAX_PAGE_TEXT);
  const snapshot = {
    snap: 'web-' + Math.random().toString(36).slice(2, 8), at: now(), surface: 'web',
    app: { ...APP, url, title }, focusedWindow: title, windows: [{ n: 1, title, frame: { x: 0, y: 0, w: 0, h: 0 } }],
    elements, secureFrames: [], focus: null, focusKnown: null,
    stats: { nodes: refs.length, inspected: refs.length, timedOut: false, truncated: refs.length > elements.length, treeIncomplete: false, sparse: !!(compact && compact.sparseAx) },
    gate: compact && compact.gate ? compact.gate : null,
    resolve(id) { return byId.get(String(id || '').trim().toLowerCase().replace(/^@/, '')) || null; },
    marks() { return []; }, // the page is inside Akron's own window: no screen overlay for its elements
    render() {
      const head = `Web page: ${JSON.stringify(title || '(untitled)')} ${url}`;
      const lines = elements.map((e) => `[${e.id}] ${e.kind}${e.label ? ' ' + JSON.stringify(e.label) : ''}${e.value ? ' val=' + JSON.stringify(e.value) : ''}${e.secure ? ' (password: never typed by SwoopDive)' : ''}${typeof e.checked === 'boolean' ? (e.checked ? ' checked' : ' unchecked') : ''}${!e.enabled ? ' disabled' : ''}${e.href ? ' → ' + e.href.slice(0, 60) : ''}`);
      return [head, ...lines, ...(pageText ? [`Page text: ${pageText}`] : [])].join('\n');
    },
  };
  return snapshot;
}

/** The diff of two web snapshots by fingerprint (the native twin lives in ax-snapshot). */
function diffWeb(prev, next) {
  if (!prev || !next) return { any: !prev !== !next, added: [], removed: [], changed: [], focusMoved: false, navigated: false };
  const navigated = prev.app.url !== next.app.url;
  // Twins (two fields without a name) are counted, or each look would find the value of the one changed into that of the other.
  const keyed = (els) => { const m = new Map(); for (const e of els) { let k = 1; while (m.has(`${e.fp}#${k}`)) k++; m.set(`${e.fp}#${k}`, e); } return m; };
  const a = keyed(prev.elements), b = keyed(next.elements);
  const added = [...b].filter(([k]) => !a.has(k)).map(([, e]) => e), removed = [...a].filter(([k]) => !b.has(k)).map(([, e]) => e);
  const changed = [...b].filter(([k, e]) => a.has(k) && ['value', 'checked', 'enabled'].some((x) => a.get(k)[x] !== e[x])).map(([, e]) => e);
  return { any: navigated || added.length > 0 || removed.length > 0 || changed.length > 0, added, removed, changed, focusMoved: false, navigated };
}

/**
 * @param {object} o.browser the host's browser adapter: { snapshotAx(opts), click, type, press, scroll, loadURL(url, cwd, opts), getURL, getTitle, hasGuest }
 *   (Akron passes its Browser pane, electron/browser.js). Without one the web surface reports `available() === false`.
 */
function createWebSurface({ browser = null, now = Date.now, cwd = '' } = {}) {
  const b = browser || null;
  let last = null;
  function available() { return !!(b && typeof b.snapshotAx === 'function'); }
  function hasPage() { try { return !!(b && b.hasGuest && b.hasGuest()); } catch (_) { return false; } }
  async function see({ maxItems = 150 } = {}) {
    if (!available()) throw Object.assign(new Error('The Browser pane is not available.'), { code: 'no_browser' });
    const compact = await b.snapshotAx({ maxItems, somFallback: false, includeText: true }); // the page's readable text too (capped in buildWebSnapshot)
    if (!compact || compact.ok === false) throw Object.assign(new Error((compact && compact.error) || 'The page could not be read.'), { code: 'web_snapshot' });
    const snapshot = buildWebSnapshot(compact, { now });
    const diff = diffWeb(last, snapshot);
    last = snapshot;
    return { snapshot, text: snapshot.render(), marks: [], diff, surface: 'web' };
  }
  async function goto(url) {
    if (!available()) throw Object.assign(new Error('The Browser pane is not available.'), { code: 'no_browser' });
    const u = String(url || '').trim();
    if (!/^https?:\/\//i.test(u)) throw Object.assign(new Error('goto takes an http(s) address.'), { code: 'bad_url' });
    const r = await b.loadURL(u, cwd, { agent: true });
    if (r && r.ok === false) throw Object.assign(new Error(r.error || 'The page did not load.'), { code: 'nav' });
    return r || { ok: true };
  }
  /** One planner command on the page. Returns `{ ok, via }` or throws with a code. */
  async function act(c, el) {
    if (!available()) throw Object.assign(new Error('The Browser pane is not available.'), { code: 'no_browser' });
    const ref = el ? (el.ref || '@' + el.id) : null;
    let r = null;
    switch (c.cmd) {
      case 'press': case 'click': case 'double':
        if (!ref) throw Object.assign(new Error('a web click needs an element id'), { code: 'no_ref' });
        r = await b.click(ref, 0);
        if (c.cmd === 'double') r = await b.click(ref, 0);
        break;
      case 'right': throw Object.assign(new Error('context menus are not available on a web page'), { code: 'unsupported' });
      case 'type': {
        const text = String(c.text || '');
        const body = text.replace(/\n$/, '');
        if (ref) r = await b.type(ref, body); else r = await b.press ? { ok: false, error: 'type on a page needs an element id' } : null;
        if (r && r.ok !== false && /\n$/.test(text)) r = await b.press('Enter');
        break;
      }
      case 'key': r = await b.press(String(c.combo || '').replace(/^(return)$/i, 'Enter').replace(/^esc$/i, 'Escape')); break;
      case 'scroll': r = await b.scroll(c.direction, (Number(c.amount) || 3) * 120, el && el.selector ? el.selector : undefined); break;
      case 'goto': r = await goto(c.url); break;
      default: throw Object.assign(new Error(`${c.cmd} is not a web action`), { code: 'unsupported' });
    }
    if (r && r.ok === false) throw Object.assign(new Error(r.error || `${c.cmd} failed on the page`), { code: r.code || 'web_action' });
    return { ok: true, via: 'dom' };
  }
  function page() { try { return { url: b && b.getURL ? b.getURL() : '', title: b && b.getTitle ? b.getTitle() : '' }; } catch (_) { return { url: '', title: '' }; } }
  return { available, hasPage, see, act, goto, page, last: () => last, APP };
}

module.exports = { createWebSurface, buildWebSnapshot, diffWeb, WEB_APP: APP };
