// Whole-UI translation. Most of Akron's UI text is written inline in the
// components, so a keyed t() could only ever cover a fraction of it. This
// layer translates what is on screen instead: every text node and title /
// placeholder / aria-label / alt attribute whose text exactly matches a string
// from the UI catalog (src/locales/en.json, built by
// scripts/extract-ui-strings.js) is swapped for the chosen language's
// translation (src/locales/<code>.json), and kept translated as React
// re-renders. Chat content, code, editors, terminals and anything the user
// types are never touched. Switching back to English restores the originals.

import { setAppLocale } from './utils/intl.js';

// Vite rewrites this call at build time. A plain esbuild/CommonJS bundle (node tests that load a component which
// imports tf) has no import.meta.glob: there the catalogs are simply not loaded and text stays English (hunt 59).
let loaders = {};
try { loaders = import.meta.glob('./locales/*.json'); } catch (_) { loaders = {}; }
const ATTRS = ['title', 'placeholder', 'aria-label', 'alt'];
// Never translate inside these: model/user content, code, editors, inputs.
const SKIP = [
  '.md', 'pre', 'code', 'textarea', 'input', '[contenteditable]', '[contenteditable="true"]',
  '.xterm', '.monaco-editor', '.cm-editor', '.notebook-editor', '.code-diff',
  // The editor's own ground (code, a picture of a file, a table), but not its toolbar, welcome card and buttons: with the
  // whole editor left out, "Save", "Search", "Accept & Save" and the welcome stayed English in every language.
  '.ide-monaco-stage > :not(.ide-editor-welcome):not(.ide-next-edit-pill)', '.ide-crumb', '.ide-crumb-sym',
  '.side-chat-q', '.side-chat-a', '.prompt-suggestion', '.prompt-summary', '.msg-user-text',
  '.proj-conv-title', '.conv-title', '.tool-output', '.tool-args', '[data-no-i18n]', 'script', 'style',
  // Names are never UI text (hunt 57 item 2: the folder "Projects" and a tab "Settings.jsx" turned Arabic):
  // file tree entries, editor tabs, git rows, branch / worktree selects, remotes and worktree cards.
  '.ide-tree-name', '.ide-tab-name', '.ide-git-file', '.ide-git-select', '.ide-git-remote', '.wt-branch', '.wt-folder',
  '.conv-ws-leaf',
].join(',');

let dict = null; // { english: translated } for the active language, null for English
let observer = null;
let locale = 'en';
let pending = null; // the dictionary load in flight for `locale` (main.jsx starts it; App joins it)
const textOrig = new Map(); // Text node -> { en, tr }
const attrOrig = new Map(); // Element -> { [attr]: { en, tr } }

// Inputs keep what the user typed, but their placeholder / title are UI text.
const FIELD = 'input,textarea';
const ATTR_SKIP = SKIP.split(',').filter((x) => !['input', 'textarea', '[contenteditable]', '[contenteditable="true"]'].includes(x)).join(',');

function skipped(el) {
  try { return Boolean(el && el.closest && el.closest(SKIP)); } catch (_) { return false; }
}
function attrSkipped(el) {
  try { return Boolean(el && el.closest && el.closest(ATTR_SKIP)); } catch (_) { return false; }
}

function lookup(raw) {
  if (!dict || !raw) return null;
  const key = raw.replace(/\s+/g, ' ').trim();
  if (!key) return null;
  const tr = Object.prototype.hasOwnProperty.call(dict, key) ? dict[key] : null;
  if (typeof tr !== 'string' || !tr || tr === key) return null;
  // Keep the node's own leading / trailing whitespace (fragments glued to values).
  const lead = raw.match(/^\s*/)[0];
  const trail = raw.match(/\s*$/)[0];
  return lead + tr + trail;
}

function doText(node) {
  const v = node.nodeValue;
  const rec = textOrig.get(node);
  if (rec && v === rec.tr) return; // our own write
  if (!dict) return;
  if (skipped(node.parentElement)) return;
  const tr = lookup(v);
  if (tr) {
    textOrig.set(node, { en: v, tr });
    node.nodeValue = tr;
  } else if (rec) {
    textOrig.delete(node); // React put new (untranslatable) text here
  }
}

function doAttrs(el) {
  if (!dict || attrSkipped(el)) return;
  for (const a of ATTRS) {
    if (!el.hasAttribute(a)) continue;
    const v = el.getAttribute(a);
    const recs = attrOrig.get(el) || {};
    if (recs[a] && v === recs[a].tr) continue;
    const tr = lookup(v);
    if (tr) {
      recs[a] = { en: v, tr };
      attrOrig.set(el, recs);
      el.setAttribute(a, tr);
    }
  }
}

function walk(root) {
  if (!root) return;
  if (root.nodeType === 3) { doText(root); return; }
  if (root.nodeType !== 1 && root.nodeType !== 11) return;
  if (root.nodeType === 1) { doAttrs(root); if (skipped(root)) return; }
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    acceptNode(n) {
      if (n.nodeType === 1 && n.matches && n.matches(SKIP)) {
        if (n.matches(FIELD)) doAttrs(n);
        return NodeFilter.FILTER_REJECT;
      }
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let n = tw.nextNode();
  while (n) {
    if (n.nodeType === 3) doText(n); else doAttrs(n);
    n = tw.nextNode();
  }
}

function restoreAll() {
  for (const [node, rec] of textOrig) { if (node.isConnected && node.nodeValue === rec.tr) node.nodeValue = rec.en; }
  for (const [el, recs] of attrOrig) {
    if (!el.isConnected) continue;
    for (const a of Object.keys(recs)) if (el.getAttribute(a) === recs[a].tr) el.setAttribute(a, recs[a].en);
  }
  textOrig.clear();
  attrOrig.clear();
}

function prune() {
  for (const node of textOrig.keys()) if (!node.isConnected) textOrig.delete(node);
  for (const el of attrOrig.keys()) if (!el.isConnected) attrOrig.delete(el);
}

function startObserver() {
  if (observer || typeof MutationObserver === 'undefined') return;
  let ticks = 0;
  observer = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'characterData') doText(m.target);
      else if (m.type === 'attributes') doAttrs(m.target);
      else for (const n of m.addedNodes) walk(n);
    }
    if (++ticks % 500 === 0) prune();
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRS });
}

/** Switch the whole UI to `code` ('en' restores the original English). */
export async function setUiLocale(code) {
  const next = code || 'en';
  // Formatters (src/utils/intl.js) and the inline plural / relative-time helpers read the same locale.
  setAppLocale(next);
  try { if (typeof document !== 'undefined' && document.documentElement) document.documentElement.lang = next; } catch (_) {}
  if (next === locale && (dict || next === 'en')) return;
  if (next === locale && pending) return pending; // the same language is already loading: do not start it twice
  locale = next;
  restoreAll();
  // Drop the old dictionary right away: while the new one loads, the observer sees the restored English text and
  // must not translate it back into the previous language (fr -> ar used to stay French).
  dict = null;
  if (next === 'en') return;
  const load = loaders[`./locales/${next}.json`];
  if (!load) { dict = null; return; }
  pending = (async () => {
    try {
      const mod = await load();
      if (locale !== next) return; // switched again meanwhile
      dict = mod.default || mod;
    } catch (_) { dict = null; return; }
    startObserver();
    walk(document.body);
  })();
  try { await pending; } finally { if (locale === next) pending = null; }
}

/** The language the UI is in right now ('en' until setUiLocale ran). */
export function getUiLocale() { return locale; }

/**
 * A sentence with values in it, translated: `tf('{name} is read-only. Save anyway?', { name })` looks
 * the template up as one en.json string (so each language keeps its own word order) and then fills
 * the `{name}` slots. Templates built with `${}` never matched the catalog (hunt 57 item 7).
 * In English, or when a language has no entry, the English template is filled.
 */
export function tf(template, vars) {
  const tpl = String(template || '');
  const tr = dict && Object.prototype.hasOwnProperty.call(dict, tpl) && typeof dict[tpl] === 'string' && dict[tpl] ? dict[tpl] : tpl;
  return fillTemplate(tr, vars);
}

export function fillTemplate(tpl, vars) {
  const v = vars || {};
  return String(tpl).replace(/\{(\w+)\}/g, (m, k) => (Object.prototype.hasOwnProperty.call(v, k) && v[k] != null ? String(v[k]) : m));
}

export const _test = {
  lookup: (d, s) => { dict = d; try { return lookup(s); } finally { dict = null; } },
  tf: (d, tpl, vars) => { dict = d; try { return tf(tpl, vars); } finally { dict = null; } },
  SKIP,
};
