'use strict';
// Window dragging for the Tauri build.
//
// Electron drags the window from any area whose CSS says `-webkit-app-region: drag` (and not from areas that say
// `no-drag`). WKWebView and WebKitGTK ignore that property: it is dropped from the CSSOM and getComputedStyle never
// reports it. So this script reads the app's stylesheets as text, collects the drag and no-drag selectors, and on
// a left mouse-down walks up from the target: the nearest element that matches one of them decides. A drag region
// starts the native window drag in Rust (`window_drag`); a double-click on one toggles maximize, as the title bar
// of a native window does. Stylesheets added later (lazy-loaded chunks, Vite's dev <style> tags) are picked up.

const RULE = /([^{}]+)\{([^{}]*)\}/g;
const REGION = /(?:-webkit-)?app-region\s*:\s*(no-drag|drag)/i;
// Pseudo-elements and state pseudo-classes cannot match an event target; strip them so `.a::after` means `.a`.
const PSEUDO = /::?(?:before|after|hover|active|focus|focus-visible|focus-within|placeholder|selection|-webkit-[a-z-]+)\b/gi;

const drag = new Set();
const noDrag = new Set();
const seen = new WeakSet();

function addCss(text) {
  if (!text || !/app-region/i.test(text)) return;
  const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
  RULE.lastIndex = 0;
  let m;
  while ((m = RULE.exec(css))) {
    const r = REGION.exec(m[2]);
    if (!r) continue;
    const target = r[1].toLowerCase() === 'drag' ? drag : noDrag;
    for (const raw of m[1].split(',')) {
      const sel = raw.trim().replace(PSEUDO, '').trim();
      if (!sel || sel.startsWith('@')) continue;
      try { document.createDocumentFragment().querySelector(sel); target.add(sel); } catch { /* not a valid selector */ }
    }
  }
}

function scanNode(node) {
  if (!node || seen.has(node)) return;
  if (node.tagName === 'STYLE') { seen.add(node); addCss(node.textContent); return; }
  if (node.tagName === 'LINK' && /stylesheet/i.test(node.rel || '') && node.href) {
    seen.add(node);
    fetch(node.href).then((r) => (r.ok ? r.text() : '')).then(addCss).catch(() => {});
  }
}

function scanAll() {
  document.querySelectorAll('style, link[rel~="stylesheet"]').forEach(scanNode);
}

function matchesAny(el, set) {
  for (const sel of set) {
    try { if (el.matches(sel)) return true; } catch { set.delete(sel); }
  }
  return false;
}

// 'drag', 'no-drag' or null for the element under the pointer.
function regionOf(el) {
  for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
    if (matchesAny(n, noDrag)) return 'no-drag';
    if (matchesAny(n, drag)) return 'drag';
  }
  return null;
}

function invoke(op) {
  const t = window.__TAURI_INTERNALS__;
  if (t && typeof t.invoke === 'function') t.invoke('window_drag', { op }).catch(() => {});
}

function onMouseDown(e) {
  if (e.button !== 0 || !drag.size) return;
  if (regionOf(e.target) !== 'drag') return;
  // Electron never hands a drag-region press to the page; do the same so it does not start a text selection.
  e.preventDefault();
  e.stopPropagation();
  invoke(e.detail === 2 ? 'toggle-maximize' : 'start');
}

function install() {
  if (window.__akronDragRegions) return;
  window.__akronDragRegions = { regionOf, drag, noDrag };
  window.addEventListener('mousedown', onMouseDown, true);
  // Never let this helper break the page or the bridge: dragging is a nicety, window.autobot is not.
  const start = () => {
    try {
      scanAll();
      new MutationObserver((list) => {
        for (const rec of list) rec.addedNodes.forEach(scanNode);
      }).observe(document.head || document.documentElement, { childList: true, subtree: true });
    } catch { /* no DOM to watch */ }
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
}

module.exports = { install, addCss, regionOf, _sets: { drag, noDrag } };
